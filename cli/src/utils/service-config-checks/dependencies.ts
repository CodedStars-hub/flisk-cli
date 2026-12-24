// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import type { CheckResult, DiscoveredResource } from "../../types/index.js";
import {
  declaredDependsOn,
  dependencyEdges,
  dependsOnOf,
  unnamedEntries,
} from "../dependency-graph.js";
import { formatCount } from "../formatting.js";
import { isNativeProject } from "../native-service.js";
import { findProjectRoot } from "../paths.js";
import { applyServiceLocalOverrides } from "../service-local-overrides.js";
import { discoverResourcesFromRoot } from "../services.js";
import { knownDependsonNames } from "../shared-platform-postgres.js";
import { filePath } from "./shared.js";

/** Each cycle once, as service names starting from the alphabetically first, ending where it started. */
function findDependencyCycles(resources: DiscoveredResource[]): string[][] {
  const edges = dependencyEdges(resources);
  const cycles = new Map<string, string[]>();
  const state = new Map<string, "visiting" | "done">();
  const stack: string[] = [];

  const visit = (name: string): void => {
    state.set(name, "visiting");
    stack.push(name);
    for (const dep of edges.get(name) ?? []) {
      if (state.get(dep) === "visiting") {
        const loop = stack.slice(stack.indexOf(dep));
        const start = loop.indexOf([...loop].sort((a, b) => a.localeCompare(b))[0] ?? dep);
        const ordered = [...loop.slice(start), ...loop.slice(0, start)];
        cycles.set(ordered.join(">"), [...ordered, ordered[0] ?? dep]);
      } else if (!state.has(dep)) {
        visit(dep);
      }
    }
    stack.pop();
    state.set(name, "done");
  };

  for (const name of [...edges.keys()].sort((a, b) => a.localeCompare(b))) {
    if (!state.has(name)) visit(name);
  }
  return [...cycles.values()];
}

/** A dependsOn that is not a list of service names cannot be followed, so say so instead of failing later. */
export function checkDependsOnShape(
  projectRoot = findProjectRoot() ?? process.cwd(),
  resources: DiscoveredResource[] = discoverResourcesFromRoot(projectRoot),
): CheckResult {
  const problems = resources.flatMap((resource) =>
    declaredDependsOn(resource.config) === null
      ? [
          `${filePath(projectRoot, resource)} dependsOn ${JSON.stringify(resource.config?.dependsOn)}: expected an array of service names`,
        ]
      : [],
  );
  if (problems.length === 0) {
    return {
      name: "dependsOn",
      didPass: true,
      message: "Every dependsOn is a list of service names",
    };
  }
  return {
    name: "dependsOn",
    didPass: false,
    message: `${formatCount(problems.length, "invalid dependsOn", "invalid dependsOn")}:\n    ${problems.join("\n    ")}`,
    fix: 'Write "dependsOn" as an array of service names, for example ["postgres", "api"]',
  };
}

/** Services that wait on each other can never both start. A dependsOn name that is not a service is left to the unknown-name check below. */
export function checkCircularDependencies(
  projectRoot = findProjectRoot() ?? process.cwd(),
  resources: DiscoveredResource[] = discoverResourcesFromRoot(projectRoot),
): CheckResult {
  const byName = new Map(resources.map((r) => [r.name, r]));
  const cycles = findDependencyCycles(resources);

  if (cycles.length === 0) {
    return {
      name: "Circular dependencies",
      didPass: true,
      message: "No service depends on itself through dependsOn",
    };
  }
  const lines = cycles.map((cycle) => {
    const first = byName.get(cycle[0] ?? "");
    const next = cycle[1] ?? "";
    return `${first ? filePath(projectRoot, first) : cycle[0]} dependsOn "${next}": circular dependency ${cycle.join(" -> ")}`;
  });
  return {
    name: "Circular dependencies",
    didPass: false,
    message: `${cycles.length} ${cycles.length === 1 ? "circular dependency" : "circular dependencies"}:\n    ${lines.join("\n    ")}`,
    fix: 'Remove one "dependsOn" entry in each cycle so the services no longer wait on each other, or move what they share into a third service',
  };
}

/**
 * A dependsOn that names nothing — no service, no stack, no project-declared infra, no shared Postgres — is
 * a typo `flisk up` would silently ignore and the Tiltfile would drop, so refuse it here instead of at
 * startup. Unlike the shared-Postgres evaluation's unknown-name list, this does not depend on the database
 * capability being enabled, so `config verify` and `up --dry-run` agree about it on every project (#339).
 * A self-dependency is a real service name, so it stays a cycle for checkCircularDependencies.
 */
export function checkUnknownDependsOn(
  projectRoot = findProjectRoot() ?? process.cwd(),
  resources: DiscoveredResource[] = discoverResourcesFromRoot(projectRoot),
): CheckResult {
  const unknown = unnamedEntries(resources, knownDependsonNames(projectRoot, resources));
  if (unknown.length === 0) {
    return {
      name: "Unknown dependsOn",
      didPass: true,
      message: "Every dependsOn names a service, stack or shared Postgres",
    };
  }
  const byName = new Map(resources.map((r) => [r.name, r]));
  const lines = unknown.map(({ resource, name }) => {
    const owner = byName.get(resource);
    return `${owner ? filePath(projectRoot, owner) : resource} dependsOn "${name}": no service named ${name}`;
  });
  const native = isNativeProject(resources);
  const owners = new Set(unknown.map((entry) => entry.resource));
  const candidates = native
    ? resources.filter((r) => r.config?.enabled !== false && !owners.has(r.name)).map((r) => r.name)
    : [...knownDependsonNames(projectRoot, resources)];
  const valid = [...new Set(candidates)].sort((a, b) => a.localeCompare(b));
  return {
    name: "Unknown dependsOn",
    didPass: false,
    message: `${formatCount(unknown.length, "unknown dependsOn", "unknown dependsOn")}:\n    ${lines.join("\n    ")}`,
    fix:
      valid.length > 0
        ? `Change each name to one of: ${valid.join(", ")}`
        : "Remove the unknown dependsOn entry or add the missing service",
  };
}

/**
 * Local runtime only: an enabled service cannot start while a service it dependsOn is disabled, in service.json or
 * service.local.json. The Docker runtime starts such a dependent without it, so this must not fail there.
 */
export function checkDisabledDependsOn(
  projectRoot = findProjectRoot() ?? process.cwd(),
  resources: DiscoveredResource[] = discoverResourcesFromRoot(projectRoot),
): CheckResult {
  const local = isNativeProject(resources)
    ? applyServiceLocalOverrides(resources, { skipInvalidFiles: true }).resources
    : [];
  const byName = new Map(local.map((r) => [r.name, r]));
  const problems: string[] = [];
  for (const resource of local) {
    if (resource.config?.enabled === false) continue;
    for (const dep of dependsOnOf(resource.config)) {
      if (byName.get(dep)?.config?.enabled === false) {
        problems.push(
          `${filePath(projectRoot, resource)} dependsOn "${dep}": "${dep}" is disabled (enabled: false)`,
        );
      }
    }
  }
  if (problems.length === 0) {
    return {
      name: "Disabled dependsOn",
      didPass: true,
      message: "No service depends on a disabled service",
    };
  }
  return {
    name: "Disabled dependsOn",
    didPass: false,
    message: `${formatCount(problems.length, "disabled dependsOn", "disabled dependsOn")}:\n    ${problems.join("\n    ")}`,
    fix: "Enable each disabled dependency or remove it from dependsOn",
  };
}
