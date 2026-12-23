// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import type { DiscoveredResource } from "../types/index.js";
import { FliskError } from "./errors.js";
import { isPlainObject } from "./is-plain-object.js";
import { isNativeContainerService } from "./native-container.js";

/**
 * The minimal service contract (openspec/changes/make-flisk-unopinionated, #2227): a service.json that declares a top-level
 * `command` runs as a local process started by `flisk up`, with no image, no Dockerfile and no generated files.
 *
 * ```json
 * { "appName": "api", "appType": "backend", "command": "node server.js", "port": 4000, "env": { "GREETING": "hi" }, "dependsOn": [] }
 * ```
 *
 * `dev.command` is a different field: it is the dev command inside a generated container (see the Python example) and does not
 * make a service native.
 */

/** Container runtime sources. A service has exactly one runtime source, so `command` excludes both. */
const CONTAINER_SOURCE_FIELDS = ["image", "dockerfile"] as const;

/** What a project's selected services need from the machine to run. */
export type RuntimeMode = "native" | "container";

/** True when the manifest declares a non-empty top-level `command`. */
export function declaresCommand(manifest: Record<string, unknown> | undefined): boolean {
  return typeof manifest?.command === "string" && manifest.command.trim() !== "";
}

/**
 * True when the service declares its own Dockerfile, at the top level or in the
 * `build.dockerfile` spelling. That file owns the image build, so Flisk's
 * generated build steps (and the files they copy, like a frontend's `public/`)
 * do not apply.
 */
export function declaresOwnDockerfile(config: unknown): boolean {
  if (!config || typeof config !== "object") return false;
  const record = config as Record<string, unknown>;
  if (typeof record.dockerfile === "string" && record.dockerfile.trim() !== "") return true;
  const build = record.build;
  if (!build || typeof build !== "object") return false;
  const dockerfile = (build as Record<string, unknown>).dockerfile;
  return typeof dockerfile === "string" && dockerfile.trim() !== "";
}

/** True for a service that runs as a local process (its service.json declares `command`). */
export function isNativeService(resource: DiscoveredResource): boolean {
  return declaresCommand(resource.config);
}

/**
 * True for an SDK: a library registered from an existing package (`flisk resource <name> --type sdk`). It has no process,
 * image or port, so `flisk up` never starts it and it takes no part in the runtime decision.
 */
export function isSdkResource(resource: DiscoveredResource): boolean {
  return (resource.config?.appType ?? resource.type) === "sdk";
}

/**
 * The field a service's non-secret config is read from: `params`, or the deprecated `envVars` when `params` is
 * absent. The generated container env file reads it the same way
 * (runtime/engine/topologies/tilt/resources/orchestrator/generators/env.star).
 */
export function paramsFieldOf(manifest: Record<string, unknown> | undefined): "params" | "envVars" {
  return manifest !== undefined && "params" in manifest ? "params" : "envVars";
}

/**
 * The non-secret config `params` (or `envVars`) declares for a service's environment, as literal strings: no
 * `${VAR}` expansion, which stays `env`'s contract. A malformed block reads as none and is reported by
 * validateNativeServiceFields for a `command` service, by fieldTypeErrors otherwise.
 */
export function paramsOf(manifest: Record<string, unknown> | undefined): Record<string, string> {
  const value = manifest?.[paramsFieldOf(manifest)];
  if (!isPlainObject(value)) return {};
  const params: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) params[key] = String(entry);
  return params;
}

/**
 * Errors in the native part of one service.json: a second runtime source next to `command`, a `command` that is not a string,
 * and an `env` that is not a map of strings. Each error names the service, so a project with many files says which one is wrong.
 * A manifest without `command` returns no errors: the container contract is validated elsewhere and is unchanged.
 */
export function validateNativeServiceFields(manifest: Record<string, unknown>): string[] {
  const name = serviceLabel(manifest);
  const errors: string[] = [];
  if ("command" in manifest && !declaresCommand(manifest)) {
    errors.push(`service ${name}: command must be a non-empty string`);
  }
  if (!declaresCommand(manifest)) return errors;
  const conflicting = CONTAINER_SOURCE_FIELDS.filter(
    (field) => manifest[field] !== undefined && manifest[field] !== "",
  );
  if (conflicting.length > 0) {
    errors.push(
      `service ${name}: declares both command and ${conflicting.join(" and ")}; a service has exactly one runtime source (remove ${conflicting.length === 1 ? "it" : "them"} to run the command locally, or remove command to run in Docker)`,
    );
  }
  // `params` (or `envVars` when `params` is absent) is read into the process environment like `env`, so it
  // follows the same shape. When `params` is present `envVars` is never read, so it is not checked either.
  for (const field of ["env", paramsFieldOf(manifest)] as const) {
    errors.push(...envMapErrors(manifest, field, name));
  }
  return errors;
}

/**
 * `env`, `params` and `envVars` each map environment variable names to string values. Returns the errors for one
 * of those fields of a `command` service's manifest; an absent field is fine.
 */
function envMapErrors(
  manifest: Record<string, unknown>,
  field: "env" | "params" | "envVars",
  name: string,
): string[] {
  const value = manifest[field];
  if (value === undefined) return [];
  if (!isPlainObject(value)) {
    return [`service ${name}: ${field} must be an object of string values`];
  }
  const badKeys = Object.entries(value)
    .filter(([key, entry]) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof entry !== "string")
    .map(([key]) => key);
  if (badKeys.length === 0) return [];
  return [
    `service ${name}: ${field} ${badKeys.join(", ")}: names must be letters, digits or _ (not starting with a digit) and values must be strings`,
  ];
}

/** How an error names a service: its quoted appName, or "(unnamed)". */
export function serviceLabel(manifest: Record<string, unknown>): string {
  const name = manifest.appName;
  return typeof name === "string" && name ? `"${name}"` : "(unnamed)";
}

/**
 * How `flisk up` runs a selection: natively when every selected service declares `command`, or declares `command` or a
 * ready-made `image` with at least one `command` (a mixed run: the images start with `docker run` next to the local processes),
 * and in containers (Docker + Tilt) when none declares `command`. Any other mix (a service built from a Dockerfile next to a
 * local process), or a container selection in a project that also holds native services (Tilt discovers every service.json,
 * not just the selected ones), cannot run: `mixed` lists the native services in the way.
 */
export function resolveRuntimeMode(
  selected: DiscoveredResource[],
  all: DiscoveredResource[] = selected,
): { mode: RuntimeMode; mixed: string[] } {
  const native = all.filter(isNativeService).map((resource) => resource.name);
  const runnable = selected.filter((resource) => !isSdkResource(resource));
  if (
    runnable.some(isNativeService) &&
    runnable.every((resource) => isNativeService(resource) || isNativeContainerService(resource))
  ) {
    return { mode: "native", mixed: [] };
  }
  return { mode: "container", mixed: native };
}

/** The refusal for a selection that mixes native and container services. `typoNotes` names near-miss
 * service.json keys of the services in the error, so a `comand` reads as the cause, not the Dockerfile mix. */
export function formatMixedRuntimeRefusal(
  nativeNames: string[],
  containerNames: string[],
  typoNotes: readonly string[] = [],
  sharedDatabaseNames: readonly string[] = [],
): string {
  if (sharedDatabaseNames.length > 0 && containerNames.length === 0) {
    return [
      `This run mixes services that run as local processes (${nativeNames.join(", ")}) with shared database resource${sharedDatabaseNames.length === 1 ? "" : "s"} (${sharedDatabaseNames.join(", ")}), which require the Docker/Tilt runtime.`,
      "A local-process run can start a standalone container only from a ready-made `image` (for example `flisk resource <name> --type byo --image postgres:17 --port 5432`); a shared `database` resource cannot join it.",
      "Replace the shared database resource with an image-backed `byo` service, run only the local services with `--only`, or remove `command` from the local services to run everything in Docker.",
      ...typoNotes,
    ].join("\n");
  }
  const dbNote =
    sharedDatabaseNames.length > 0
      ? [
          `Shared database resource${sharedDatabaseNames.length === 1 ? "" : "s"} (${sharedDatabaseNames.join(", ")}) also require the Docker/Tilt runtime.`,
        ]
      : [];
  return [
    `This run mixes services that run as local processes (${nativeNames.join(", ")}) with services that run in Docker (${containerNames.join(", ")}).`,
    "A local-process run can start containers only from a ready-made `image` (a database, a cache); a service built from a Dockerfile cannot join it.",
    "Give the Docker services an `image` instead of a Dockerfile, give every service a `command`, or remove `command` from the local services to run everything in Docker.",
    ...dbNote,
    ...typoNotes,
  ].join("\n");
}

/**
 * The refusal for a selection of ready-made images alone in a project with local-process services. The run is not mixed:
 * it contains no local process, and an image starts only next to one (a container run would make Tilt discover the
 * project's `command` services). `nativeNames` names one local service the suggestion can offer to start with the images.
 */
export function formatImageOnlyRuntimeRefusal(imageNames: string[], nativeNames: string[]): string {
  const quoted = imageNames.map((name) => `"${name}"`).join(", ");
  const lines = [
    `${quoted} ${imageNames.length === 1 ? "is a ready-made image" : "are ready-made images"}, and images start only next to a local process in the same run.`,
  ];
  const firstNative = nativeNames[0];
  if (firstNative === undefined) {
    lines.push("Start the selection together with a service that declares a `command`.");
  } else {
    lines.push(`Add a local service: flisk up --only ${[...imageNames, firstNative].join(" ")}`);
  }
  return lines.join("\n");
}

/**
 * True when `flisk up` runs a project as local processes, so Compose, Tilt and the gateway are not used: every service declares
 * `command`, or some do and the rest are ready-made `image` containers (a mixed run, which still needs Docker for those). An
 * empty project is not native.
 */
export function isNativeProject(resources: readonly DiscoveredResource[]): boolean {
  const runnable = resources.filter((resource) => !isSdkResource(resource));
  return (
    runnable.some(isNativeService) &&
    runnable.every((resource) => isNativeService(resource) || isNativeContainerService(resource))
  );
}

/**
 * True when a project runs its services as local processes: at least one service declares a
 * `command` and every other service is a ready-made image container (a mixed run, which still
 * needs Docker for those). An image-only project is not local-runtime: it takes the Docker path,
 * so it keeps the full configuration (#119). Vacuously true when there are no services, so a
 * blank project is local-runtime too. A local-runtime project needs only the `version`, `project`
 * and `discovery` blocks of `.flisk/project.json` (#119).
 */
export function isLocalRuntime(resources: readonly DiscoveredResource[]): boolean {
  return resources.length === 0 || isNativeProject(resources);
}

/** The program a shell command runs first (`node` for `PORT=1 node server.js`), or null when it cannot be told. */
export function commandProgram(command: string): string | null {
  const words = command.trim().split(/\s+/);
  for (const word of words) {
    // Leading VAR=value assignments set the environment of the program, they are not the program.
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) continue;
    if (word === "exec" || word === "env") continue;
    return /^[A-Za-z0-9_./@+-]+$/.test(word) ? word : null;
  }
  return null;
}

/**
 * The refusal for the shared Postgres in a local-process project. It has no ready-made image, so it cannot join a
 * local run, and `flisk up` refuses to mix it with the services that declare `command`. `flisk tool add postgresql` and
 * `flisk resource --type database --framework postgres` both refuse with it, before anything is written or printed as a
 * next step that would fail. `toolId` and `name` build the command to run again once the project runs in Docker.
 */
export function sharedPostgresRefusal(
  title: string,
  toolId: string,
  name: string,
  projectName: string | undefined,
): FliskError {
  const project = projectName ? ` "${projectName}"` : "";
  return new FliskError(
    `${title} cannot be added to this local-process project: the shared Postgres has no ready-made image, so \`flisk up\` would refuse to mix it with the services that run locally. Nothing was written.`,
    [
      "Use a database with a ready-made image instead: flisk tool add mysql --yes (or flisk tool add mongodb --yes).",
      `To switch project${project} to Docker, remove \`command\` from each service.json, or create it again with: flisk create ${projectName ?? "my-app"} --runtime docker --yes`,
      `Then run: flisk tool add ${toolId} ${name}`,
    ],
  );
}
