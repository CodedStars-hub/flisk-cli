// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import type { DiscoveredResource, ServiceRuntimeState } from "../types/index.js";
import { formatCount } from "./formatting.js";
import { strictNotReady } from "./service-readiness.js";
import { findUnknownServices } from "./up-only.js";
import type { ReadinessResult } from "./up-readiness.js";
import type { UnhealthyLogTail } from "./up-wait.js";

export type ServiceWaitState = "ready" | "failed" | "timeout" | "unknown-service";

/** One service's state in the single envelope `flisk wait --json` prints. */
export interface WaitServiceState extends ServiceRuntimeState {
  name: string;
  /** The last log lines, present for a service that failed or was still starting when the wait ended. */
  logs?: string[];
}

export interface WaitFailure {
  name: string;
  message: string;
}

export interface ServiceWaitOutcome {
  state: ServiceWaitState;
  ready: boolean;
  services: WaitServiceState[];
  /** Failing and still-starting services, in a stable order. */
  unhealthy: string[];
  failures: WaitFailure[];
  /** Names that matched no discovered resource, only when `state` is `unknown-service`. */
  unknown?: string[];
  message: string;
}

/** What one look at the running stack knows. `settled` means another look cannot change the answer. */
export interface ServiceWaitSnapshot {
  states: Record<string, ServiceRuntimeState>;
  /** The same readiness object `up --wait` and `status --json` evaluate. */
  readiness?: ReadinessResult | null;
  settled?: boolean;
}

export interface ServiceWaitDeps {
  snapshot: () => Promise<ServiceWaitSnapshot> | ServiceWaitSnapshot;
  /** The log tails `up --wait` prints, fetched only when the wait ends without being ready. */
  fetchLogTails?: (names: readonly string[]) => Promise<UnhealthyLogTail[]>;
  /** Services a wait for the whole project does not hold for when nothing runs them (deferred ones). */
  mayBeStopped?: ReadonlySet<string>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  intervalMs?: number;
}

const DEFAULT_INTERVAL_MS = 500;
/**
 * How long log collection may run after a snapshot timeout. The deadline has already expired and the snapshot
 * provider has stopped answering, so a stalled log lookup gets this small grace instead of holding the timeout
 * answer for its own full fetch timeout.
 */
const LOG_TAIL_GRACE_MS = 1_000;

function selectedResources(
  resources: readonly DiscoveredResource[],
  requested: readonly string[],
): DiscoveredResource[] {
  if (requested.length === 0) return [...resources];
  const names = new Set(requested);
  return resources.filter((resource) => names.has(resource.name));
}

function failuresOf(
  snapshot: ServiceWaitSnapshot,
  selected: readonly DiscoveredResource[],
): WaitFailure[] {
  const names = new Set(selected.map((resource) => resource.name));
  const found = new Map<string, string>();
  for (const failure of snapshot.readiness?.failures ?? []) {
    if (!names.has(failure.name) && failure.name !== "(Tiltfile)") continue;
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

function statesOf(
  snapshot: ServiceWaitSnapshot,
  selected: readonly DiscoveredResource[],
  failures: readonly WaitFailure[],
): WaitServiceState[] {
  const services = selected.map((resource) => {
    const state = snapshot.states[resource.name] ?? { status: "unknown" as const };
    return { name: resource.name, ...state };
  });
  for (const failure of failures) {
    if (!services.some((service) => service.name === failure.name)) {
      services.push({ name: failure.name, status: "error", reason: failure.message });
    }
  }
  for (const service of services) {
    const failure = failures.find((entry) => entry.name === service.name);
    if (failure && service.status === "error" && !service.reason) service.reason = failure.message;
  }
  return services;
}

function healthyHeadline(services: readonly WaitServiceState[]): string {
  const healthy = services.filter((service) => service.status === "ready").length;
  if (healthy !== services.length) {
    return `${healthy} of ${formatCount(services.length, "service")} are healthy.`;
  }
  return healthy === 1 ? "1 service is healthy." : `All ${healthy} services are healthy.`;
}

function outcome(
  state: ServiceWaitState,
  snapshot: ServiceWaitSnapshot,
  selected: readonly DiscoveredResource[],
  failures: readonly WaitFailure[],
  unhealthy: readonly string[],
  timeoutSeconds: number,
  unknown: readonly string[] = [],
  snapshotTimedOut = false,
): ServiceWaitOutcome {
  const services = statesOf(snapshot, selected, failures);
  const message =
    state === "ready"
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

async function withLogs(
  result: ServiceWaitOutcome,
  fetchLogTails: ServiceWaitDeps["fetchLogTails"],
  graceMs?: number,
): Promise<ServiceWaitOutcome> {
  if (result.ready || !fetchLogTails || result.unhealthy.length === 0) return result;
  const lookup = (async (): Promise<UnhealthyLogTail[] | null> => {
    try {
      return await fetchLogTails(result.unhealthy);
    } catch {
      // A log lookup must not hide the readiness answer.
      return null;
    }
  })();
  let tails: UnhealthyLogTail[] | null;
  if (graceMs === undefined) {
    tails = await lookup;
  } else {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      tails = await Promise.race([
        lookup,
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), graceMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  if (!tails) return result;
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
async function snapshotBeforeDeadline(
  snapshot: ServiceWaitDeps["snapshot"],
  deadline: number,
  now: () => number,
): Promise<ServiceWaitSnapshot | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve(snapshot()),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), Math.max(0, deadline - now()));
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Waits until the selected services are ready, using a snapshot provider backed by the same readiness evaluation as
 * `up --wait` and `status`. It only reads: the caller's snapshot and log lookup decide where the state comes from.
 */
export async function waitForServices(
  resources: readonly DiscoveredResource[],
  requested: readonly string[],
  timeoutSeconds: number,
  deps: ServiceWaitDeps,
): Promise<ServiceWaitOutcome> {
  const unknown = findUnknownServices([...requested], [...resources]);
  if (unknown.length > 0) {
    return outcome("unknown-service", { states: {} }, [], [], [], timeoutSeconds, unknown);
  }

  const selected = selectedResources(resources, requested);
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const intervalMs = deps.intervalMs ?? DEFAULT_INTERVAL_MS;
  const deadline = now() + timeoutSeconds * 1000;
  let last: ServiceWaitSnapshot = { states: {} };
  let lastUnhealthy: string[] | null = null;

  for (;;) {
    const snapshot = await snapshotBeforeDeadline(deps.snapshot, deadline, now);
    if (snapshot === null) {
      return withLogs(
        outcome(
          "timeout",
          last,
          selected,
          [],
          lastUnhealthy && lastUnhealthy.length > 0
            ? lastUnhealthy
            : selected.map((resource) => resource.name),
          timeoutSeconds,
          [],
          true,
        ),
        deps.fetchLogTails,
        LOG_TAIL_GRACE_MS,
      );
    }
    last = snapshot;
    const failures = failuresOf(last, selected);
    const notReady = strictNotReady(selected, last.states);
    // `up --only` leaves the other services stopped: they are not healthy, so they are not ready.
    const stopped = selected
      .map((resource) => resource.name)
      .filter(
        (name) =>
          last.states[name]?.status === "stopped" &&
          (requested.length > 0 || !deps.mayBeStopped?.has(name)),
      );
    const unhealthy = [
      ...new Set([...failures.map((failure) => failure.name), ...(notReady ?? []), ...stopped]),
    ];
    lastUnhealthy = unhealthy;
    const ready =
      failures.length === 0 &&
      notReady !== null &&
      unhealthy.length === 0 &&
      last.readiness?.ready !== false;

    if (ready) return outcome("ready", last, selected, failures, unhealthy, timeoutSeconds);
    if (failures.length > 0) {
      return withLogs(
        outcome("failed", last, selected, failures, unhealthy, timeoutSeconds),
        deps.fetchLogTails,
      );
    }
    if (last.readiness?.timedOut === true || last.settled === true) {
      return withLogs(
        outcome(
          "timeout",
          last,
          selected,
          failures,
          unhealthy.length > 0 ? unhealthy : selected.map((resource) => resource.name),
          timeoutSeconds,
        ),
        deps.fetchLogTails,
      );
    }
    if (now() >= deadline) {
      return withLogs(
        outcome(
          "timeout",
          last,
          selected,
          failures,
          unhealthy.length > 0 ? unhealthy : selected.map((resource) => resource.name),
          timeoutSeconds,
        ),
        deps.fetchLogTails,
      );
    }
    await sleep(Math.min(intervalMs, Math.max(0, deadline - now())));
  }
}
