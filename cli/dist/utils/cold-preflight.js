// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { checkDockerCompose, checkDockerRuntime, checkDockerVersions, checkTilt, DOCTOR_FIXES, } from "../commands/doctor.js";
import { BUN_FLOOR_LABEL, bunMeetsFloor } from "./bun-floor.js";
import { projectNeedsBun } from "./bun-requirement.js";
import { isDatabaseCapabilityEnabled, isGatewayEnabled } from "./capabilities.js";
import { readyNextStep } from "./cli-command.js";
import { checkColimaAsync } from "./colima.js";
import { toComposeProjectName } from "./compose-project-name.js";
import { checkNatsBroker } from "./doctor-wiring.js";
import { execAsync, execFileAsync } from "./exec-async.js";
import { cacheExecAsync, createAsyncCommandCache, createHostCommandCache, fetchSharedDockerPs, } from "./host-command-cache.js";
import { describeHostPortPlan, getHostPortPlan, hostPortPlanFix } from "./host-port-config.js";
import { bunInstallCommand } from "./install-commands.js";
import { isNativeProject } from "./native-service.js";
import { findProjectRoot } from "./paths.js";
import { readProjectNameOrUndefined } from "./project-reader.js";
import { serviceManifestTypoNotes } from "./service-manifest.js";
import { discoverResourcesFromRoot } from "./services.js";
import { findOnPath } from "./which.js";
/** Checks a project of `command` services needs: no container runtime, no Tilt, no gateway or database ports. */
export const NATIVE_CHECK_IDS = ["node", "bun"];
function blockingCheckIds(scope) {
    if (scope === "scaffold")
        return SCAFFOLD_CHECK_IDS;
    if (scope === "native")
        return NATIVE_CHECK_IDS;
    return MACHINE_CHECK_IDS;
}
/** Checks that only the local runtime (starting a stack) needs. */
export const RUNTIME_CHECK_IDS = ["docker", "compose", "tilt"];
/**
 * Checks that writing project configuration needs. Bun is not one: the services may be Node, Python or a
 * `command` of your own (#1230). A caller that runs Bun itself asks for it with `requireBun`.
 */
export const SCAFFOLD_CHECK_IDS = ["node", "ports"];
/** Every check that blocks a cold start, in report order. */
export const MACHINE_CHECK_IDS = [
    "node",
    ...RUNTIME_CHECK_IDS,
    "bun",
    "ports",
];
/** Converts a doctor check result into the preflight's compact display item. */
function item(id, result) {
    return {
        id,
        ok: result.didPass || Boolean(result.isSkipped),
        message: result.message,
        fix: result.fix,
    };
}
/** Returns whether a Node version is below the CLI's 22.12 minimum. */
export function nodeTooOld(version) {
    const [major = 0, minor = 0] = String(version)
        .split(".")
        .map((part) => Number.parseInt(part, 10));
    return (!Number.isFinite(major) || !Number.isFinite(minor) || major < 22 || (major === 22 && minor < 12));
}
async function safeCheck(id, check, fallback) {
    try {
        return item(id, await check());
    }
    catch {
        return { id, ok: false, message: fallback };
    }
}
/** Requires a Docker engine and Compose version check to complete successfully. */
export function requireVerifiedDockerVersions(result) {
    if (!result.isSkipped)
        return result;
    return {
        ...result,
        didPass: false,
        isSkipped: false,
        message: `Could not verify Docker Engine/Compose minimum versions: ${result.message}`,
        fix: result.fix ?? "Start Docker and ensure Docker Engine 25+ and Compose 2.20.2+ are installed.",
    };
}
export function usesPrisma(projectRoot) {
    try {
        return discoverResourcesFromRoot(projectRoot).some((resource) => {
            return resource.config?.featuresEnabled?.includes("prisma") ?? false;
        });
    }
    catch {
        return false;
    }
}
async function hostPortsItem(root, scope, opts, deps) {
    const caps = {
        gateway: isGatewayEnabled(root, opts),
        database: isDatabaseCapabilityEnabled(root, opts),
    };
    try {
        // The daemon listing is shared with the Docker check; join it before planning.
        if (deps)
            await deps.dockerReady;
        // Scaffolding must not talk to Docker at all, so the port plan is planned
        // from the host ports alone.
        const plan = await getHostPortPlan(root, {
            ...(scope === "scaffold" ? { inspectDocker: false } : {}),
            ...(deps ? { commandCache: deps.commandCache } : {}),
            database: caps.database,
            gateway: caps.gateway,
        });
        return {
            id: "ports",
            ok: true,
            message: describeHostPortPlan(plan, caps),
        };
    }
    catch (error) {
        return {
            id: "ports",
            ok: false,
            message: error instanceof Error ? error.message : String(error),
            fix: hostPortPlanFix(caps),
        };
    }
}
async function prismaPostgresHealthy(root, docker) {
    try {
        const name = readProjectNameOrUndefined(root);
        const projectName = name ? toComposeProjectName(name).toLowerCase() : "";
        if (!projectName)
            return false;
        const { stdout } = await execFileAsync(docker, [
            "ps",
            "--filter",
            `label=com.docker.compose.project=${projectName}`,
            "--filter",
            "label=com.docker.compose.service=postgres",
            "--filter",
            "health=healthy",
            "--format",
            "{{.Names}}",
        ], { encoding: "utf-8", timeout: 3000 });
        return String(stdout).trim().length > 0;
    }
    catch {
        /* Docker unavailable is already represented by the machine checks. */
        return false;
    }
}
export async function runColdPreflight(opts = {}) {
    const cwd = opts.cwd ?? process.cwd();
    const projectRoot = findProjectRoot(cwd);
    const inProject = Boolean(projectRoot);
    const resources = projectRoot ? discoverResourcesFromRoot(projectRoot) : [];
    // A project whose services all declare `command` runs them as local processes (#2231): Docker, Compose, Tilt, the
    // gateway/database host ports and the container wiring checks do not apply, so they are not run or reported.
    const isNative = isNativeProject(resources);
    const scope = isNative ? "native" : (opts.scope ?? "runtime");
    const items = [];
    // A misspelled service.json key (comand for command) hides `command`: the service then reads as a
    // Docker service, so a container-runtime failure names the typo instead of only blaming Docker.
    const typoNotes = serviceManifestTypoNotes(resources);
    const nameTypos = (item) => item.ok || typoNotes.length === 0
        ? item
        : { ...item, message: `${item.message}\n  ${typoNotes.join("\n  ")}` };
    const nodeVersion = process.versions.node;
    items.push({
        id: "node",
        ok: !nodeTooOld(nodeVersion),
        message: nodeVersion,
        fix: nodeTooOld(nodeVersion)
            ? `Install Node.js 22.12+ (current: ${nodeVersion}). https://nodejs.org`
            : undefined,
    });
    // Every cache is local to this invocation. A second command (or process) always
    // probes the machine again; only the concurrent probes inside this run share work.
    const hostCommandCache = createHostCommandCache();
    const cachedExec = cacheExecAsync(execAsync, createAsyncCommandCache());
    const dockerReady = scope === "runtime"
        ? fetchSharedDockerPs(hostCommandCache).catch(() => undefined)
        : Promise.resolve();
    // Start all independent probes before awaiting any of them. They are assembled
    // below in the original report order, so the rendered output is byte-for-byte
    // the same as when these checks ran one after another.
    const colimaResult = scope === "runtime" ? checkColimaAsync() : Promise.resolve(undefined);
    const dockerResult = scope === "runtime"
        ? dockerReady.then(() => safeCheck("docker", () => checkDockerRuntime(hostCommandCache), "Docker daemon is not running"))
        : Promise.resolve(undefined);
    const composeResult = scope === "runtime"
        ? safeCheck("compose", async () => {
            // Both checks invoke `docker compose version --short`; the per-run
            // cached exec makes that the single call instead of two.
            const [compose, versions] = await Promise.all([
                checkDockerCompose(cachedExec),
                checkDockerVersions(cachedExec),
            ]);
            if (!compose.didPass)
                return compose;
            return requireVerifiedDockerVersions(versions);
        }, "Docker Engine or Compose version check failed")
        : Promise.resolve(undefined);
    const tiltResult = scope === "runtime"
        ? safeCheck("tilt", checkTilt, "Tilt CLI not found")
        : Promise.resolve(undefined);
    // Outside a project Bun stays required: `flisk project` is about to create services that need it.
    const bunNeeded = projectRoot ? projectNeedsBun(resources) : true;
    const bunPath = bunNeeded ? findOnPath("bun") : undefined;
    const bunVersion = bunPath
        ? // A cold start of bun can pass 3s on a busy machine; a timeout there reads as "not installed".
            execFileAsync(bunPath, ["--version"], { encoding: "utf-8", timeout: 10_000 })
                .then(({ stdout }) => String(stdout).trim())
                .catch(() => undefined)
        : Promise.resolve(undefined);
    // The host port plan places the gateway and Postgres, which only the container runtime starts.
    const portsResult = scope !== "native"
        ? hostPortsItem(projectRoot ?? cwd, scope, opts, {
            commandCache: hostCommandCache,
            dockerReady,
        })
        : Promise.resolve(undefined);
    // Project wiring (NATS, Prisma database) describes a running stack, so it is
    // only probed for the runtime scope.
    const wiringRoot = scope === "runtime" ? projectRoot : null;
    const natsResult = wiringRoot
        ? safeCheck("nats", () => checkNatsBroker(wiringRoot), "NATS broker check failed")
        : Promise.resolve(undefined);
    const prismaNeeded = wiringRoot
        ? isDatabaseCapabilityEnabled(wiringRoot, opts) && usesPrisma(wiringRoot)
        : false;
    const prismaHealthy = prismaNeeded && wiringRoot
        ? prismaPostgresHealthy(wiringRoot, findOnPath("docker") ?? "docker")
        : Promise.resolve(false);
    const [colima, docker, compose, tilt, version, ports, nats, dbUp] = await Promise.all([
        colimaResult,
        dockerResult,
        composeResult,
        tiltResult,
        bunVersion,
        portsResult,
        natsResult,
        prismaHealthy,
    ]);
    if (scope === "runtime") {
        // Docker on Colima is only useful when the VM is up: a stopped VM looks like a broken
        // Docker daemon, and the port publishing silently stops working.
        if (colima?.isColima) {
            items.push(nameTypos({
                id: "colima",
                ok: colima.running,
                message: colima.running
                    ? `Colima VM is running${colima.arch ? ` (${colima.arch})` : ""}`
                    : (colima.problem ?? "The Colima VM is not running"),
                fix: colima.running ? undefined : colima.fix,
            }));
        }
        if (docker)
            items.push(nameTypos(docker));
        if (compose)
            items.push(compose);
        if (tilt)
            items.push(tilt);
    }
    const bun = version !== undefined && bunMeetsFloor(version);
    items.push(bunNeeded
        ? {
            id: "bun",
            ok: bun,
            message: bun
                ? `Bun ${BUN_FLOOR_LABEL} is available on PATH`
                : `Bun ${BUN_FLOOR_LABEL} not found on PATH`,
            fix: bun ? undefined : bunInstallCommand,
        }
        : { id: "bun", ok: true, message: "Bun not needed: no generated JS services" });
    if (ports)
        items.push(ports);
    if (nats && !nats.ok)
        items.push(nats);
    if (prismaNeeded && !dbUp)
        items.push({
            id: "prisma",
            ok: false,
            message: "A Prisma resource is configured, but the project Postgres service is not healthy",
            fix: "Run `flisk up` to start the bundled Postgres, then check `flisk doctor`.",
        });
    const failures = items.filter((check) => !check.ok).slice(0, 8);
    const blockingIds = blockingCheckIds(scope);
    const machineFailed = failures.some((check) => blockingIds.includes(check.id));
    const bunFailed = failures.some((check) => check.id === "bun");
    let header = "";
    if (failures.length > 0) {
        if (!machineFailed) {
            header = "Machine is ready. Project wiring is not.";
        }
        else if (scope === "native") {
            header = "Cannot start the local processes. Fix the machine checks below.";
        }
        else if (scope === "scaffold") {
            header = "Project setup blocked. Fix the machine checks below.";
        }
        else if (docker?.ok === false) {
            header = `${docker.message}. Flisk cannot start containers.`;
        }
        else {
            header = bunFailed
                ? `Cold start blocked. Bun ${BUN_FLOOR_LABEL} must be installed on PATH. Fix the machine checks below.`
                : "Cold start blocked. Fix the machine checks below.";
        }
    }
    let footer = "";
    if (failures.length === 0) {
        footer = inProject
            ? "Environment ready for Flisk"
            : `This machine is ready for Flisk.\n${readyNextStep()}`;
    }
    return {
        ok: failures.length === 0,
        inProject,
        scope,
        items: failures,
        dockerRunning: scope === "runtime" ? docker?.ok === true : undefined,
        header,
        footer,
    };
}
/** Formats only failed preflight checks and the applicable readiness message. */
export function formatColdPreflight(result, options = {}) {
    const lines = [result.header];
    for (const check of result.items) {
        lines.push(`FAIL ${check.id.padEnd(7)} ${check.message}`);
        if (check.fix)
            lines.push(`  ${check.fix}`);
    }
    if (result.footer && (options.includeSuccessFooter ?? true))
        lines.push(result.footer);
    return lines.filter(Boolean).join("\n");
}
/**
 * Exits before machine-dependent command work when any machine check fails. Returns `"running"` when this
 * preflight has just confirmed the Docker daemon answers, so the caller can skip its own `docker ps` (#861).
 * Returns undefined when Docker was not checked (non-runtime scope) or did not pass.
 */
export async function assertMachineReadyOrExit(opts = {}) {
    const result = await runColdPreflight({ scope: opts.scope });
    const blockingIds = blockingCheckIds(result.scope);
    const bunBlocks = Boolean(opts.requireBun) && result.items.some((check) => check.id === "bun");
    const machineFailure = result.items.some((check) => blockingIds.includes(check.id));
    if (machineFailure || bunBlocks) {
        const header = bunBlocks
            ? `Project setup blocked. Bun ${BUN_FLOOR_LABEL} must be installed on PATH.\nFix the machine checks below.`
            : result.header;
        console.error(formatColdPreflight({ ...result, header }));
        // What to run once the machine checks pass; the caller knows its own next step.
        for (const hint of opts.hints ?? [])
            console.error(`→ ${hint}`);
        process.exit(1);
    }
    return result.dockerRunning ? "running" : undefined;
}
/**
 * Reports which runtime executables are installed.
 *
 * It only looks at `PATH`: no Docker daemon is contacted, so a machine without
 * Docker still gets a usable answer.
 */
export function detectRuntimePrerequisites(find = findOnPath) {
    return {
        hasDockerCli: Boolean(find("docker")),
        hasTiltCli: Boolean(find("tilt")),
        hasBunCli: Boolean(find("bun")),
    };
}
/**
 * Builds the next-step lines shown after project setup.
 *
 * Docker and Tilt are only needed to start the stack, so a missing runtime is
 * reported as a hint instead of a failure.
 */
export function formatRuntimeNextSteps(status) {
    const lines = [];
    if (!status.hasBunCli) {
        lines.push(`Bun is not installed. Services on Bun (the default for new JavaScript services) need it: ${bunInstallCommand}`);
    }
    if (!status.hasDockerCli) {
        lines.push(`Docker is not installed. ${DOCTOR_FIXES.dockerMissing}`);
    }
    if (!status.hasTiltCli) {
        lines.push(`Tilt is not installed. ${DOCTOR_FIXES.tiltMissing}`);
    }
    lines.push("Docker and Tilt are only needed to start the stack: start them, then run `flisk doctor` (readiness) and `flisk up`.");
    return lines;
}
