// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT

import { byCodeUnit } from "./compare.js";
import { parseTiltResourceFailures, summarizeTiltBuildError } from "./doctor-runtime.js";
import {
  effectiveRuntimeStatus,
  isNeverStarted,
  isTiltResourcePending,
} from "./tilt-resource-state.js";
import { type HealthProbeDetail, onlyEnabledResources } from "./up-readiness.js";

export interface StartupReport {
  failed: Array<{ name: string; message: string; probe?: HealthProbeDetail }>;
  /**
   * Depending, directly or through other services, on something that failed. Such a service is not ready even when its
   * own container runs: Tilt starts dependents once a dependency's container runs, before its health check passes.
   */
  blocked: Array<{ name: string; because: string[] }>;
  /** Not ready with nothing failed upstream: still building or starting. */
  starting: string[];
  /** Services whose images were still actively building when timed out. */
  stillBuilding?: string[];
  /** Last log lines for services that timed out. */
  lastLogs?: Record<string, string>;
}

interface Item {
  metadata?: { name?: string };
  status?: {
    updateStatus?: string;
    runtimeStatus?: string;
    composeResourceInfo?: { healthStatus?: string };
    /** Set by Tilt while a resource waits for its resource_deps, e.g. every service waiting on `init-networks`. */
    waiting?: { reason?: string; on?: Array<{ kind?: string; name?: string }> };
    lastDeployTime?: string | null;
    pendingBuildSince?: string | null;
  };
}

/** The resources Tilt says this one is waiting for. */
function waitingOn(item: Item): string[] {
  return (item.status?.waiting?.on ?? [])
    .filter((ref) => (ref.kind ?? "UIResource") === "UIResource" && ref.name)
    .map((ref) => ref.name as string);
}

export function transitiveDependencies(
  name: string,
  dependsOn: Record<string, string[]>,
): Set<string> {
  const seen = new Set<string>();
  const visit = (current: string): void => {
    for (const dep of dependsOn[current] ?? []) {
      if (seen.has(dep)) continue;
      seen.add(dep);
      visit(dep);
    }
  };
  visit(name);
  return seen;
}

function isPending(item: Item): boolean {
  return isTiltResourcePending(
    item.status?.updateStatus ?? "",
    effectiveRuntimeStatus(item.status),
  );
}

/**
 * Shared resources every service needs to start. When one of them fails, nothing still pending can become ready, so
 * the wait ends at the next poll instead of when the last unrelated image build finishes (#4125). An image build is
 * a Tilt resource of its own with no dependencies, so the dependency graph alone never links it to a failed postgres.
 * A resource that is already ready does not need shared infrastructure to start, so it stays ready when postgres
 * stops unless it really depends on postgres (#980).
 */
export const SHARED_INFRASTRUCTURE = ["postgres", "traefik", "golden-layers-build"];

export function buildStartupReport(
  jsonText: string,
  dependsOn: Record<string, string[]>,
  deferred: Set<string> = new Set(),
): StartupReport {
  const enabledJson = onlyEnabledResources(jsonText);
  const failures = parseTiltResourceFailures(enabledJson, deferred).failures;
  const failed = failures.map((failure) => ({
    name: failure.name,
    message: failure.error
      ? summarizeTiltBuildError(failure.error)
      : `${failure.updateStatus}/${failure.runtimeStatus}`,
  }));
  const failedNames = new Set(failed.map((entry) => entry.name));

  const items = (JSON.parse(enabledJson) as { items?: Item[] }).items ?? [];
  // service.json dependsOn, plus what Tilt reports as waited for (shared infrastructure such as init-networks, which no
  // service.json names).
  const deps: Record<string, string[]> = { ...dependsOn };
  for (const item of items) {
    const name = item.metadata?.name;
    if (!name) continue;
    const waits = waitingOn(item);
    if (waits.length > 0) deps[name] = [...new Set([...(deps[name] ?? []), ...waits])];
  }
  const blocked: StartupReport["blocked"] = [];
  const starting: string[] = [];
  const stillBuilding: string[] = [];
  for (const item of items) {
    const name = item.metadata?.name ?? "unknown";
    // A resource Flisk registers but never starts waits on nothing, so it is neither blocked nor starting:
    // parseTiltResourceFailures leaves it out of pendingCount, and this report must agree with it.
    if (
      name === "(Tiltfile)" ||
      failedNames.has(name) ||
      deferred.has(name) ||
      isNeverStarted(item.status)
    )
      continue;
    const pending = isPending(item);
    const because = [
      ...new Set([
        ...[...transitiveDependencies(name, deps)].filter((dep) => failedNames.has(dep)),
        ...(pending ? SHARED_INFRASTRUCTURE.filter((infra) => failedNames.has(infra)) : []),
      ]),
    ].sort(byCodeUnit);
    if (because.length > 0) {
      blocked.push({ name, because });
    } else if (pending) {
      starting.push(name);
      if (item.status?.updateStatus === "in_progress") {
        stillBuilding.push(name);
      }
    }
  }
  return {
    failed,
    blocked,
    starting,
    stillBuilding: stillBuilding.length > 0 ? stillBuilding : undefined,
  };
}

/** A failure exists and everything still pending is blocked by it, so waiting longer cannot help. */
export function isStartupStalled(
  jsonText: string,
  dependsOn: Record<string, string[]>,
  deferred: Set<string> = new Set(),
): boolean {
  const report = buildStartupReport(jsonText, dependsOn, deferred);
  return report.failed.length > 0 && report.starting.length === 0;
}
