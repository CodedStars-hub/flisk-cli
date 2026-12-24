// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { createServer } from "node:net";
import { FliskError } from "./errors.js";
import { hasLocalListener } from "./port-listener-probe.js";
import { readProjectJson } from "./project-reader.js";
import { trimChar } from "./trim-chars.js";
/** The `reason` a plan gives for the HTTP and HTTPS ports when the gateway capability is off. */
export const GATEWAY_DISABLED_REASON = "gateway capability disabled";
export const DEFAULT_HOST_PORT_RANGES = {
    ingressHttp: { start: 8080, end: 8180 },
    ingressHttps: { start: 8443, end: 8543 },
    postgres: { start: 15432, end: 15532 },
};
const ENV_KEYS = {
    ingressHttp: "FLISK_HTTP_PORT",
    ingressHttps: "FLISK_HTTPS_PORT",
    postgres: "FLISK_POSTGRES_PORT",
};
const REQUESTED_INGRESS_PORTS = { ingressHttp: 80, ingressHttps: 443 };
// Postgres never tries 5432: a local Postgres on 5432 is common, and no URL carries that port.
// Its requested port is the first port of its range (15432 by default), so the fallback notice only
// appears when that default is actually taken (#5510).
const REQUESTED_PORTS = {
    ...REQUESTED_INGRESS_PORTS,
    postgres: DEFAULT_HOST_PORT_RANGES.postgres.start,
};
// Fresh planning probes this many candidate ports at once. A batch costs one probe timeout
// instead of one per port, and the first free port in candidate order still wins.
const FRESH_PROBE_BATCH_SIZE = 8;
// Tried before the fallback range so routed URLs need no port. Postgres keeps
// its range, so it has no entry here.
export const PREFERRED_HOST_PORTS = {
    ingressHttp: REQUESTED_INGRESS_PORTS.ingressHttp,
    ingressHttps: REQUESTED_INGRESS_PORTS.ingressHttps,
};
/**
 * Whether a failed bind on 127.0.0.1 means the port is still free for Docker. Only macOS
 * refuses a non-root bind below 1024 while Docker Desktop publishes it through a privileged
 * helper, and Colima and Lima through their pseudoloopback forwarder. Callers check for a
 * listener first, so a bind error here is never another process.
 */
export function isPrivilegedBindFree(errorCode, platform) {
    return errorCode === "EACCES" && platform === "darwin";
}
const WINDOWS_CONNECT_PROBE_TIMEOUT_MS = 100;
export async function isHostPortAvailable(port, platform = process.platform) {
    // The bind test below is not enough on its own: on macOS and Windows it succeeds on 127.0.0.1 while another process
    // listens on 0.0.0.0 or [::], as most dev servers do. On Windows a refused loopback connect is retried by the TCP stack,
    // so a free port waits out the whole timeout (#873), while a listener answers in about 1 ms: wait only briefly there.
    const listening = platform === "win32"
        ? hasLocalListener(port, WINDOWS_CONNECT_PROBE_TIMEOUT_MS)
        : hasLocalListener(port);
    if (await listening)
        return false;
    return new Promise((resolve) => {
        const server = createServer();
        server.once("error", (error) => {
            resolve(isPrivilegedBindFree(error.code, platform));
        });
        // Docker Desktop and Windows publish these host ports through IPv4 loopback.
        // Match that target instead of probing wildcard binds that may differ by OS.
        server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
    });
}
function parsePort(name, value) {
    const port = Number(value);
    if (!/^\d+$/.test(value.trim()) || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new FliskError(`${name} must be an integer between 1 and 65535 (received ${JSON.stringify(value)})`, ["Provide a valid port number between 1 and 65535"], 1);
    }
    return port;
}
export async function createHostPortPlan(options = {}) {
    const env = options.env ?? process.env;
    const isAvailable = options.isAvailable ?? isHostPortAvailable;
    const explicitFlags = { ingressHttp: false, ingressHttps: false, postgres: false };
    const reasons = { ingressHttp: "", ingressHttps: "", postgres: "" };
    const selected = { explicit: explicitFlags };
    const reserved = new Set();
    const dbEnabled = options.database !== false && options.capabilities?.database !== false;
    const gatewayEnabled = options.gateway !== false && options.capabilities?.gateway !== false;
    const postgresRange = options.ranges?.postgres ?? DEFAULT_HOST_PORT_RANGES.postgres;
    const requestedPorts = { ...REQUESTED_PORTS, postgres: postgresRange.start };
    const keys = [
        ...(gatewayEnabled ? ["ingressHttp", "ingressHttps"] : []),
        ...(dbEnabled ? ["postgres"] : []),
    ];
    const explicitPorts = new Map();
    const explicitOwners = new Map();
    for (const key of keys) {
        const value = env[ENV_KEYS[key]];
        if (!value?.trim())
            continue;
        const port = parsePort(ENV_KEYS[key], value);
        const owner = explicitOwners.get(port);
        if (owner !== undefined) {
            throw new FliskError(`${ENV_KEYS[key]}=${port} conflicts with ${ENV_KEYS[owner]}=${port}.`, ["Assign different host ports or unset one override to use a fallback port"], 1);
        }
        explicitPorts.set(key, port);
        explicitOwners.set(port, key);
    }
    if (!dbEnabled) {
        selected.postgres = requestedPorts.postgres;
        explicitFlags.postgres = false;
        reasons.postgres = "database capability disabled";
    }
    if (!gatewayEnabled) {
        selected.ingressHttp = REQUESTED_PORTS.ingressHttp;
        selected.ingressHttps = REQUESTED_PORTS.ingressHttps;
        reasons.ingressHttp = GATEWAY_DISABLED_REASON;
        reasons.ingressHttps = GATEWAY_DISABLED_REASON;
    }
    const plannedKeys = keys.map((key) => {
        const override = explicitPorts.get(key);
        const explicit = override !== undefined;
        const range = options.ranges?.[key] ?? DEFAULT_HOST_PORT_RANGES[key];
        const preferred = PREFERRED_HOST_PORTS[key];
        const candidates = explicit
            ? [override]
            : [
                ...(preferred === undefined ? [] : [preferred]),
                ...Array.from({ length: range.end - range.start + 1 }, (_, index) => range.start + index),
            ];
        return { key, override, explicit, range, candidates };
    });
    // Each key's first candidate is probed now, so the keys' first probes overlap instead of running one key after another.
    // Every probe is memoized per port, and the decisions below still run in key order, so results are unchanged.
    const probes = new Map();
    const probe = (port) => {
        let pending = probes.get(port);
        if (pending === undefined) {
            pending = isAvailable(port);
            pending.catch(() => undefined);
            probes.set(port, pending);
        }
        return pending;
    };
    const probeNeeded = (port, explicit) => (explicit || !explicitOwners.has(port)) && options.heldPorts?.has(port) !== true;
    for (const planned of plannedKeys) {
        const first = planned.candidates[0];
        if (first !== undefined && probeNeeded(first, planned.explicit))
            probe(first);
    }
    for (const { key, explicit, range, candidates } of plannedKeys) {
        let chosen;
        let held;
        // Probe in small concurrent batches, but decide in candidate order so the first free port wins.
        const needsProbe = (port) => !reserved.has(port) &&
            (explicit || !explicitOwners.has(port)) &&
            options.heldPorts?.has(port) !== true;
        // The first candidate is probed alone, so a free preferred port is probed exactly as before.
        for (let start = 0, size = 1; start < candidates.length && chosen === undefined;) {
            const batch = candidates.slice(start, start + size);
            start += size;
            size = FRESH_PROBE_BATCH_SIZE;
            const free = await Promise.all(batch.map((port) => (needsProbe(port) ? probe(port) : Promise.resolve(false))));
            for (const [index, port] of batch.entries()) {
                if (reserved.has(port))
                    continue;
                if (!explicit && explicitOwners.has(port))
                    continue;
                const owner = options.heldPorts?.get(port);
                if (owner !== undefined) {
                    held = held ?? { port, owner };
                    if (explicit) {
                        throw new FliskError(`${ENV_KEYS[key]}=${port} is already in use by ${owner}. Choose a free host port and retry.`, [
                            "Choose a different free host port or unset the environment variable to use fallback ranges",
                        ], 1);
                    }
                    continue;
                }
                if (free[index]) {
                    chosen = port;
                    break;
                }
                if (explicit) {
                    throw new FliskError(`${ENV_KEYS[key]}=${port} is already in use. Choose a free host port and retry.`, [
                        "Choose a different free host port or unset the environment variable to use fallback ranges",
                    ], 1);
                }
            }
        }
        if (chosen === undefined) {
            throw new FliskError(`No available host port in ${range.start}-${range.end} for ${key}. Set ${ENV_KEYS[key]} to a free port and retry.`, [
                `Free up port range ${range.start}-${range.end} or set ${ENV_KEYS[key]} to an available port`,
            ], 1);
        }
        reserved.add(chosen);
        selected[key] = chosen;
        explicitFlags[key] = explicit;
        reasons[key] =
            (explicit
                ? "explicit override"
                : chosen === requestedPorts[key]
                    ? "requested port is free"
                    : `selected from fallback range ${range.start}-${range.end}`) +
                (held ? ` (${held.port} held by ${held.owner})` : "");
    }
    return {
        ...selected,
        requested: requestedPorts,
        reason: reasons,
    };
}
export function formatHostPortPlan(plan) {
    const parts = [
        ...(plan.reason?.ingressHttp === GATEWAY_DISABLED_REASON
            ? []
            : [`HTTP ${plan.ingressHttp}`, `HTTPS ${plan.ingressHttps}`]),
        ...(plan.reason?.postgres === "database capability disabled"
            ? []
            : [`Postgres ${plan.postgres}`]),
    ];
    return parts.length > 0 ? `Host ports: ${parts.join(", ")}` : "Host ports: none needed";
}
/** The plan with HTTP and HTTPS marked as not needed, for a project whose gateway capability is off. */
export function withoutGatewayPorts(plan) {
    return {
        ...plan,
        ingressHttp: REQUESTED_PORTS.ingressHttp,
        ingressHttps: REQUESTED_PORTS.ingressHttps,
        explicit: { ...plan.explicit, ingressHttp: false, ingressHttps: false },
        reason: {
            ...plan.reason,
            ingressHttp: GATEWAY_DISABLED_REASON,
            ingressHttps: GATEWAY_DISABLED_REASON,
        },
    };
}
/**
 * The name a checkout was started under, when one was given. A plain project has none: its services keep the fixed ports
 * in service.json and a busy port is still an error. A worktree (or an orchestrator) supplies the name either as
 * `FLISK_CHECKOUT_NAME` in the run environment or as `worktree.name` / `checkout.name` in `.flisk/project.json` (#3117).
 * Names are normalised the same way as checkout folder names: lowercase, `[a-z0-9-]`.
 */
export function perCheckoutName(projectRoot, vars = process.env) {
    const json = readProjectJson(projectRoot);
    const worktree = json?.worktree;
    const checkout = json?.checkout;
    const candidates = [vars.FLISK_CHECKOUT_NAME, worktree?.name, checkout?.name];
    for (const candidate of candidates) {
        if (typeof candidate !== "string")
            continue;
        const name = trimChar(candidate
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9-]+/g, "-"), "-");
        if (name)
            return name;
    }
    return undefined;
}
/** How far past a service's declared port to look for a free one when the checkout's port is taken. */
export const CHECKOUT_PORT_MAX_OFFSET = 100;
/** Replace a port in a loopback URL, including a hostname such as `api.shop.localhost:4100`. */
function rewriteLoopbackPort(text, oldPort, newPort) {
    if (text === undefined || oldPort === newPort)
        return text;
    const from = String(oldPort);
    return text.replace(/((?:localhost|127\.0\.0\.1):)([0-9]+)/g, (whole, prefix, port) => (port === from ? `${prefix}${newPort}` : whole));
}
/**
 * Apply previously chosen ports to a fresh plan (a `flisk restart` re-plans from service.json). Synchronous on purpose:
 * `NativeSupervisor`'s reload hook cannot await. No port is probed here; the ports were claimed when the run started.
 */
export function applyChosenNativePorts(plans, chosenPorts, declaredPorts) {
    const byOldPort = new Map();
    for (const plan of plans) {
        const chosen = chosenPorts.get(plan.name);
        const declaredPort = declaredPorts.get(plan.name) ?? plan.port;
        if (chosen === undefined || declaredPort === undefined || chosen === plan.port)
            continue;
        byOldPort.set(declaredPort, chosen);
        plan.port = chosen;
        plan.env.PORT = String(chosen);
        plan.url = rewriteLoopbackPort(plan.url, declaredPort, chosen);
        plan.healthUrl = rewriteLoopbackPort(plan.healthUrl, declaredPort, chosen);
    }
    for (const plan of plans) {
        for (const [key, value] of Object.entries(plan.env)) {
            if (key === "PORT")
                continue;
            let rewritten = value;
            for (const [oldPort, newPort] of byOldPort) {
                rewritten = rewriteLoopbackPort(rewritten, oldPort, newPort) ?? rewritten;
            }
            plan.env[key] = rewritten;
        }
    }
}
/**
 * Remap a local process's declared port at run time when this checkout is running under its own name. The declared port
 * is left alone when it is free; only a busy one moves. Nothing is written to service.json: the new port lives in the
 * plan (and then in `.flisk/native/run.json`), `PORT` is injected into the service, and loopback URLs in its own and its
 * dependents' env are rewritten to the real address. Without a checkout name the plan is untouched, so a single checkout
 * still fails loudly in `runNativeUp`.
 */
export async function remapNativeServicePorts(plans, checkoutName, options = {}) {
    const ports = new Map();
    if (!checkoutName)
        return { ports };
    const isAvailable = options.isAvailable ?? isHostPortAvailable;
    const maxOffset = options.maxOffset ?? CHECKOUT_PORT_MAX_OFFSET;
    const declaredByName = new Map(plans.flatMap((plan) => (plan.port === undefined ? [] : [[plan.name, plan.port]])));
    const declaredPorts = new Set(plans.flatMap((plan) => (plan.port === undefined ? [] : [plan.port])));
    const reserved = new Set([...declaredPorts, ...(options.chosenPorts?.values() ?? [])]);
    for (const plan of plans) {
        if (plan.port === undefined || plan.container)
            continue;
        const declaredPort = plan.port;
        let chosen = options.chosenPorts?.get(plan.name);
        if (chosen === undefined && (await isAvailable(declaredPort)))
            continue;
        if (chosen === undefined) {
            for (let offset = 1; offset <= maxOffset; offset++) {
                const candidate = declaredPort + offset;
                if (candidate > 65535)
                    break;
                if (reserved.has(candidate))
                    continue;
                if (await isAvailable(candidate)) {
                    chosen = candidate;
                    break;
                }
            }
        }
        if (chosen === undefined) {
            throw new FliskError(`No free port for service "${plan.name}" near ${declaredPort} in checkout "${checkoutName}".`, [
                `Free a port between ${declaredPort + 1} and ${Math.min(65535, declaredPort + maxOffset)}`,
                "Stop the other checkout, or give this service a different fixed port in service.json",
            ]);
        }
        reserved.add(chosen);
        ports.set(plan.name, chosen);
    }
    applyChosenNativePorts(plans, ports, declaredByName);
    return { ports };
}
