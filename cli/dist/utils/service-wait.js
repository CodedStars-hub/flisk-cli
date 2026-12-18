import { formatCount } from "./formatting.js";
import { strictNotReady } from "./service-readiness.js";
import { findUnknownServices } from "./up-only.js";
const DEFAULT_INTERVAL_MS = 500;
/**
 * How long log collection may run after a snapshot timeout. The deadline has already expired and the snapshot
 * provider has stopped answering, so a stalled log lookup gets this small grace instead of holding the timeout
 * answer for its own full fetch timeout.
 */
const LOG_TAIL_GRACE_MS = 1_000;
function selectedResources(resources, requested) {
    if (requested.length === 0)
        return [...resources];
    const names = new Set(requested);
    return resources.filter((resource) => names.has(resource.name));
}
function failuresOf(snapshot, selected) {
    const names = new Set(selected.map((resource) => resource.name));
    const found = new Map();
    for (const failure of snapshot.readiness?.failures ?? []) {
        if (!names.has(failure.name) && failure.name !== "(Tiltfile)")
            continue;
        found.set(failure.name, failure.message || "not ready");
    }
    for (const resource of selected) {
        const state = snapshot.states[resource.name];
        if (state?.status === "error" && !found.has(resource.name)) {
            found.set(resource.name, state.reason || "failed");
        }
    }
    return [...found].map(([name, message]) => ({ name, message }));
}
function statesOf(snapshot, selected, failures) {
    const services = selected.map((resource) => {
        const state = snapshot.states[resource.name] ?? { status: "unknown" };
        return { name: resource.name, ...state };
    });
    for (const failure of failures) {
        if (!services.some((service) => service.name === failure.name)) {
            services.push({ name: failure.name, status: "error", reason: failure.message });
        }
    }
    for (const service of services) {
        const failure = failures.find((entry) => entry.name === service.name);
        if (failure && service.status === "error" && !service.reason)
            service.reason = failure.message;
    }
    return services;
}
function healthyHeadline(services) {
    const healthy = services.filter((service) => service.status === "ready").length;
    if (healthy !== services.length) {
        return `${healthy} of ${formatCount(services.length, "service")} are healthy.`;
    }
    return healthy === 1 ? "1 service is healthy." : `All ${healthy} services are healthy.`;
}
function outcome(state, snapshot, selected, failures, unhealthy, timeoutSeconds, unknown = [], snapshotTimedOut = false) {
    const services = statesOf(snapshot, selected, failures);
    const message = state === "ready"
        ? healthyHeadline(services)
        : state === "failed"
            ? `${formatCount(failures.length, "service")} failed: ${failures.map((failure) => failure.name).join(", ")}`
            : state === "timeout"
                ? `Timed out after ${timeoutSeconds}s waiting for ${formatCount(unhealthy.length, "service")}: ${unhealthy.join(", ")}${snapshotTimedOut ? " (snapshot timed out)" : ""}`
                : `Unknown service ${unknown.join(", ")}.`;
    return {
        state,
        ready: state === "ready",
        services,
        unhealthy: [...unhealthy],
        failures: [...failures],
        ...(unknown.length > 0 ? { unknown: [...unknown] } : {}),
        message,
    };
}
async function withLogs(result, fetchLogTails, graceMs) {
    if (result.ready || !fetchLogTails || result.unhealthy.length === 0)
        return result;
    const lookup = (async () => {
        try {
            return await fetchLogTails(result.unhealthy);
        }
        catch {
            // A log lookup must not hide the readiness answer.
            return null;
        }
    })();
    let tails;
    if (graceMs === undefined) {
        tails = await lookup;
    }
    else {
        let timer;
        try {
            tails = await Promise.race([
                lookup,
                new Promise((resolve) => {
                    timer = setTimeout(() => resolve(null), graceMs);
                }),
            ]);
        }
        finally {
            clearTimeout(timer);
        }
    }
    if (!tails)
        return result;
    const byName = new Map(tails.map((tail) => [tail.name, tail.lines]));
    const services = result.services.map((service) => {
        const lines = byName.get(service.name);
        return lines === undefined ? service : { ...service, logs: lines };
    });
    return { ...result, services };
}
/**
 * One snapshot, cut off at the wait deadline. A snapshot that never settles (a Tilt request or a health probe that
 * stops answering) must not hold the wait past `--timeout`, so it races the time left and resolves `null` when the
 * deadline wins. A snapshot that has already settled still wins at an expired deadline, so a ready answer is not
 * thrown away. The losing snapshot keeps running in the background; its late answer is ignored.
 */
async function snapshotBeforeDeadline(snapshot, deadline, now) {
    let timer;
    try {
        return await Promise.race([
            Promise.resolve(snapshot()),
            new Promise((resolve) => {
                timer = setTimeout(() => resolve(null), Math.max(0, deadline - now()));
            }),
        ]);
    }
    finally {
        clearTimeout(timer);
    }
}
/**
 * Waits until the selected services are ready, using a snapshot provider backed by the same readiness evaluation as
 * `up --wait` and `status`. It only reads: the caller's snapshot and log lookup decide where the state comes from.
 */
export async function waitForServices(resources, requested, timeoutSeconds, deps) {
    const unknown = findUnknownServices([...requested], [...resources]);
    if (unknown.length > 0) {
        return outcome("unknown-service", { states: {} }, [], [], [], timeoutSeconds, unknown);
    }
    const selected = selectedResources(resources, requested);
    const now = deps.now ?? Date.now;
    const sleep = deps.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
    const intervalMs = deps.intervalMs ?? DEFAULT_INTERVAL_MS;
    const deadline = now() + timeoutSeconds * 1000;
    let last = { states: {} };
    let lastUnhealthy = null;
    for (;;) {
        const snapshot = await snapshotBeforeDeadline(deps.snapshot, deadline, now);
        if (snapshot === null) {
            return withLogs(outcome("timeout", last, selected, [], lastUnhealthy && lastUnhealthy.length > 0
                ? lastUnhealthy
                : selected.map((resource) => resource.name), timeoutSeconds, [], true), deps.fetchLogTails, LOG_TAIL_GRACE_MS);
        }
        last = snapshot;
        const failures = failuresOf(last, selected);
        const notReady = strictNotReady(selected, last.states);
        // `up --only` leaves the other services stopped: they are not healthy, so they are not ready.
        const stopped = selected
            .map((resource) => resource.name)
            .filter((name) => last.states[name]?.status === "stopped" &&
            (requested.length > 0 || !deps.mayBeStopped?.has(name)));
        const unhealthy = [
            ...new Set([...failures.map((failure) => failure.name), ...(notReady ?? []), ...stopped]),
        ];
        lastUnhealthy = unhealthy;
        const ready = failures.length === 0 &&
            notReady !== null &&
            unhealthy.length === 0 &&
            last.readiness?.ready !== false;
        if (ready)
            return outcome("ready", last, selected, failures, unhealthy, timeoutSeconds);
        if (failures.length > 0) {
            return withLogs(outcome("failed", last, selected, failures, unhealthy, timeoutSeconds), deps.fetchLogTails);
        }
        if (last.readiness?.timedOut === true || last.settled === true) {
            return withLogs(outcome("timeout", last, selected, failures, unhealthy.length > 0 ? unhealthy : selected.map((resource) => resource.name), timeoutSeconds), deps.fetchLogTails);
        }
        if (now() >= deadline) {
            return withLogs(outcome("timeout", last, selected, failures, unhealthy.length > 0 ? unhealthy : selected.map((resource) => resource.name), timeoutSeconds), deps.fetchLogTails);
        }
        await sleep(Math.min(intervalMs, Math.max(0, deadline - now())));
    }
}
