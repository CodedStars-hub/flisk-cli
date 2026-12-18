// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { parseEnv } from "../../utils/env-validator.js";
import { isPlainObject } from "../../utils/is-plain-object.js";
import type { ImportPlannedWrite } from "./plan.js";
import type { CoverageFinding } from "./summary.js";

export type ReadImportFile = (path: string) => string | null;

const defaultReadFile: ReadImportFile = (path) =>
  existsSync(path) ? readFileSync(path, "utf-8") : null;

export interface PlannedServiceEnvWrite {
  name: string;
  write?: { path: string; action?: ImportPlannedWrite["action"] };
}

export interface UnresolvedImportEnv {
  service: string;
  path: string;
  variables: string[];
}

export interface SyncEnvPlaceholdersResult {
  repaired: string[];
  unresolved: UnresolvedImportEnv[];
  skippedSecrets: UnresolvedImportEnv[];
}

// Matches `$$` (escaped dollar in Compose) or `${VAR}`, `${VAR:-default}`, `${VAR-default}`.
const COMPOSE_VAR_PATTERN = /\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:-|-)([^}]*))?\}/g;
const SECRET_VAR_PATTERN = /(?:PASSWORD|PASSWD|TOKEN|SECRET|KEY|CREDENTIAL|PASSPHRASE|PRIVATE)/i;

/** Returns true when an env key or variable name looks like a secret that must stay in `.env`. */
export function isSecretEnvName(name: string): boolean {
  return SECRET_VAR_PATTERN.test(name);
}

/** Parses a `.env` file into key-value pairs using Flisk's Compose-compatible `.env` parser. */
export function parseDotEnv(content: string): Record<string, string> {
  return Object.fromEntries(parseEnv(content));
}

/**
 * Loads `.env` from `dir` (if present). Never reads `process.env`, so the importing user's
 * shell environment is not baked into committed `service.json` files.
 */
export function loadImportEnv(
  dir: string,
  options: { readFile?: ReadImportFile } = {},
): Record<string, string> {
  const readFile = options.readFile ?? defaultReadFile;
  const dotEnvPath = join(dir, ".env");
  const dotEnvContent = readFile(dotEnvPath);
  return dotEnvContent ? parseDotEnv(dotEnvContent) : {};
}

/**
 * Interpolates `${VAR}`, `${VAR:-default}`, and `${VAR-default}` in `input` using `env` (from `.env`).
 * Escaped `$$` is preserved as `$$` so downstream Compose/runtime handling and validation do not
 * mistake it for a live placeholder. Secret-looking placeholders are left untouched so their values
 * stay in `.env` and are recorded in `skippedSecrets` when `.env` defines them (or `unresolved`
 * when missing without a default).
 */
export function interpolateComposeVars(
  input: string,
  env: Record<string, string | undefined>,
  options: { forceSecret?: boolean } = {},
): { value: string; unresolved: string[]; skippedSecrets: string[] } {
  const unresolved: string[] = [];
  const skippedSecrets: string[] = [];
  const seenUnresolved = new Set<string>();
  const seenSecrets = new Set<string>();
  const recordUnresolved = (name: string) => {
    if (!seenUnresolved.has(name)) {
      seenUnresolved.add(name);
      unresolved.push(name);
    }
  };
  const recordSecret = (name: string) => {
    if (!seenSecrets.has(name)) {
      seenSecrets.add(name);
      skippedSecrets.push(name);
    }
  };

  const value = input.replace(
    COMPOSE_VAR_PATTERN,
    (match, name: string | undefined, op: string | undefined, fallback: string | undefined) => {
      if (!name) return "$$";
      const envVal = env[name];
      if (options.forceSecret || isSecretEnvName(name)) {
        if (envVal !== undefined || op !== undefined) recordSecret(name);
        else recordUnresolved(name);
        return match;
      }
      if (op === ":-") {
        if (envVal !== undefined && envVal !== "") return envVal;
        return fallback ?? "";
      }
      if (op === "-") {
        if (envVal !== undefined) return envVal;
        return fallback ?? "";
      }
      if (envVal !== undefined) return envVal;
      recordUnresolved(name);
      return match;
    },
  );
  return { value, unresolved, skippedSecrets };
}

const INTERPOLATED_MANIFEST_KEYS = new Set(["image", "env", "command", "args"]);
const INTERPOLATED_CONTAINER_KEYS = new Set(["command", "entrypoint"]);

/** Recursively resolves non-secret `${VAR}` placeholders in a parsed `service.json` manifest. */
export function resolveManifestPlaceholders(
  manifest: unknown,
  env: Record<string, string | undefined>,
): { resolved: unknown; unresolved: string[]; skippedSecrets: string[]; changed: boolean } {
  const unresolved: string[] = [];
  const skippedSecrets: string[] = [];
  const seenUnresolved = new Set<string>();
  const seenSecrets = new Set<string>();
  let changed = false;

  const visit = (node: unknown, forceSecret = false): unknown => {
    if (typeof node === "string") {
      if (!node.includes("$")) return node;
      const res = interpolateComposeVars(node, env, { forceSecret });
      for (const name of res.unresolved) {
        if (!seenUnresolved.has(name)) {
          seenUnresolved.add(name);
          unresolved.push(name);
        }
      }
      for (const name of res.skippedSecrets) {
        if (!seenSecrets.has(name)) {
          seenSecrets.add(name);
          skippedSecrets.push(name);
        }
      }
      if (res.value !== node) changed = true;
      return res.value;
    }
    if (Array.isArray(node)) {
      return node.map((item) => visit(item, forceSecret));
    }
    if (isPlainObject(node)) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node)) {
        out[k] = visit(v, forceSecret);
      }
      return out;
    }
    return node;
  };

  if (!isPlainObject(manifest)) {
    return { resolved: manifest, unresolved, skippedSecrets, changed };
  }
  const resolved: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(manifest)) {
    if (k === "env" && isPlainObject(v)) {
      const envOut: Record<string, unknown> = {};
      for (const [envKey, envVal] of Object.entries(v)) {
        envOut[envKey] = visit(envVal, isSecretEnvName(envKey));
      }
      resolved[k] = envOut;
    } else if (k === "container" && isPlainObject(v)) {
      const containerOut: Record<string, unknown> = {};
      for (const [ck, cv] of Object.entries(v)) {
        containerOut[ck] = INTERPOLATED_CONTAINER_KEYS.has(ck) ? visit(cv) : cv;
      }
      resolved[k] = containerOut;
    } else {
      resolved[k] = INTERPOLATED_MANIFEST_KEYS.has(k) ? visit(v) : v;
    }
  }
  return { resolved, unresolved, skippedSecrets, changed };
}

function resolveWritePath(
  writePath: string,
  dir: string,
  readFile: ReadImportFile,
): { targetPath: string; content: string | null } {
  const direct = readFile(writePath);
  if (direct !== null || isAbsolute(writePath)) {
    return { targetPath: writePath, content: direct };
  }
  const joined = join(dir, writePath);
  return { targetPath: joined, content: readFile(joined) };
}

/**
 * Resolves non-secret `${VAR}` and `${VAR:-default}` placeholders in imported `service.json` files
 * using `.env` in `dir` (#589). Files kept as-is (`exists-kept`) are left untouched. Secret-looking
 * placeholders stay as `${VAR}` references so secrets remain in `.env`.
 */
export function syncImportedEnvPlaceholders(
  services: PlannedServiceEnvWrite[],
  dir: string,
  options: {
    readFile?: ReadImportFile;
    writeFile?: (path: string, content: string) => void;
  } = {},
): SyncEnvPlaceholdersResult {
  const readFile = options.readFile ?? defaultReadFile;
  const writeFile = options.writeFile ?? ((path, content) => writeFileSync(path, content, "utf-8"));
  const env = loadImportEnv(dir, { readFile });
  const repaired: string[] = [];
  const unresolved: UnresolvedImportEnv[] = [];
  const skippedSecrets: UnresolvedImportEnv[] = [];

  for (const planned of services) {
    const writePath = planned.write?.path;
    if (!writePath || planned.write?.action === "exists-kept") continue;
    try {
      const { targetPath, content } = resolveWritePath(writePath, dir, readFile);
      if (!content) continue;
      const manifest: unknown = JSON.parse(content);
      if (!isPlainObject(manifest)) continue;
      const result = resolveManifestPlaceholders(manifest, env);
      if (result.unresolved.length > 0) {
        unresolved.push({
          service: planned.name,
          path: writePath,
          variables: result.unresolved,
        });
      }
      if (result.skippedSecrets.length > 0) {
        skippedSecrets.push({
          service: planned.name,
          path: writePath,
          variables: result.skippedSecrets,
        });
      }
      if (!result.changed) continue;
      writeFile(targetPath, `${JSON.stringify(result.resolved, null, 2)}\n`);
      repaired.push(writePath);
    } catch {
      // Best-effort post-processing; ignore unreadable or invalid JSON files.
    }
  }

  return { repaired, unresolved, skippedSecrets };
}

/**
 * Returns coverage findings for any `${VAR}` placeholders that remain unresolved in written
 * `service.json` files after `.env` interpolation.
 */
export function unresolvedEnvPlaceholderFindings(
  unresolved: UnresolvedImportEnv[],
): CoverageFinding[] {
  return unresolved.map((entry) => ({
    label: `${entry.service}: unresolved placeholder(s) ${entry.variables.map((v) => `\${${v}}`).join(", ")} (not set in .env)`,
    anchor: "cov-env-interpolation",
  }));
}

/**
 * Returns coverage findings for secret-looking placeholders that were kept as `${VAR}` references
 * instead of copying their `.env` values into `service.json`.
 */
export function skippedSecretPlaceholderFindings(
  skippedSecrets: UnresolvedImportEnv[],
): CoverageFinding[] {
  return skippedSecrets.map((entry) => ({
    label: `${entry.service}: secret placeholder(s) ${entry.variables.map((v) => `\${${v}}`).join(", ")} kept as .env reference(s) (not written to service.json)`,
    anchor: "cov-env-interpolation",
  }));
}
