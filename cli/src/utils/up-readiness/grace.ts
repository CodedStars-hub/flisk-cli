// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT

import type { ReadinessResult } from "./evaluate.js";

/** How long `flisk up` keeps waiting on a container that built but is failing at runtime before it reports a failure. */
export const DEFAULT_FAILURE_GRACE_MS = 120_000;

/**
 * True while every failure is a runtime one (the container is running; its health check fails) and each of them began
 * less than `graceMs` ago. `failingSince` holds when each resource started failing, so a container that turns unhealthy
 * late gets its own full window instead of inheriting an earlier container's. A database on its first start initialises its data directory and fails its health check
 * for a while: `flisk up` used to print "db failed" and stop waiting, and a few minutes later every container was healthy.
 * A build error never recovers by itself, so it still ends the wait at once.
 */
export function withinFailureGrace(
  result: ReadinessResult,
  failingSince: ReadonlyMap<string, number>,
  now: number,
  graceMs: number,
): boolean {
  if (result.failures.length === 0) return false;
  return result.failures.every((failure) => {
    const since = failingSince.get(failure.name);
    return (
      failure.runtime === true &&
      failure.final !== true &&
      since !== undefined &&
      now - since < graceMs
    );
  });
}

/** Records when each currently failing resource started failing and forgets the ones that recovered. */
export function trackFailingSince(
  failingSince: Map<string, number>,
  failures: ReadinessResult["failures"],
  now: number,
): void {
  const current = new Set(failures.map((failure) => failure.name));
  for (const name of [...failingSince.keys()]) {
    if (!current.has(name)) failingSince.delete(name);
  }
  for (const name of current) {
    if (!failingSince.has(name)) failingSince.set(name, now);
  }
}

/** FLISK_UP_FAILURE_GRACE_MS when it is a finite, non-negative number; otherwise the default. */
export function failureGraceFromEnv(value: string | undefined): number {
  const parsed = value === undefined || value.trim() === "" ? Number.NaN : Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_FAILURE_GRACE_MS;
}

/** How long `flisk up` waits for readiness without progress: 15 minutes. */
export const DEFAULT_READY_TIMEOUT_MS = 900_000;

/**
 * FLISK_UP_READY_TIMEOUT_MS when it is a finite, positive number of milliseconds; otherwise the default. `15m` would
 * otherwise be NaN (a wait that never ends) and an empty value 0 (a timeout on the first poll).
 */
export function readyTimeoutFromEnv(value: string | undefined): number {
  return configuredReadyTimeoutFromEnv(value) ?? DEFAULT_READY_TIMEOUT_MS;
}

/**
 * FLISK_UP_READY_TIMEOUT_MS when it is set to a finite, positive number of milliseconds; otherwise undefined.
 * The local-process runtime has its own 60s default, so it must only take the variable when it is actually set:
 * the 15-minute container default above would silently replace that 60s.
 */
export function configuredReadyTimeoutFromEnv(value: string | undefined): number | undefined {
  const parsed = value === undefined || value.trim() === "" ? Number.NaN : Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * The local-process readiness timeout: an explicit `--wait-timeout` (already in milliseconds) wins over
 * FLISK_UP_READY_TIMEOUT_MS, as on the container path. Undefined when neither is given, so the native
 * supervisor keeps its 60s default.
 */
export function nativeReadyTimeoutMs(
  waitTimeoutMs: number | undefined,
  envValue: string | undefined,
): number | undefined {
  return waitTimeoutMs ?? configuredReadyTimeoutFromEnv(envValue);
}
