import type { ImportPlannedWrite } from "./plan.js";
import type { CoverageFinding } from "./summary.js";
export type ReadImportFile = (path: string) => string | null;
export interface PlannedServiceEnvWrite {
    name: string;
    write?: {
        path: string;
        action?: ImportPlannedWrite["action"];
    };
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
/** Returns true when an env key or variable name looks like a secret that must stay in `.env`. */
export declare function isSecretEnvName(name: string): boolean;
/** Parses a `.env` file into key-value pairs using Flisk's Compose-compatible `.env` parser. */
export declare function parseDotEnv(content: string): Record<string, string>;
/**
 * Loads `.env` from `dir` (if present). Never reads `process.env`, so the importing user's
 * shell environment is not baked into committed `service.json` files.
 */
export declare function loadImportEnv(dir: string, options?: {
    readFile?: ReadImportFile;
}): Record<string, string>;
/**
 * Interpolates `${VAR}`, `${VAR:-default}`, and `${VAR-default}` in `input` using `env` (from `.env`).
 * Escaped `$$` is preserved as `$$` so downstream Compose/runtime handling and validation do not
 * mistake it for a live placeholder. Secret-looking placeholders are left untouched so their values
 * stay in `.env` and are recorded in `skippedSecrets` when `.env` defines them (or `unresolved`
 * when missing without a default).
 */
export declare function interpolateComposeVars(input: string, env: Record<string, string | undefined>, options?: {
    forceSecret?: boolean;
}): {
    value: string;
    unresolved: string[];
    skippedSecrets: string[];
};
/** Recursively resolves non-secret `${VAR}` placeholders in a parsed `service.json` manifest. */
export declare function resolveManifestPlaceholders(manifest: unknown, env: Record<string, string | undefined>): {
    resolved: unknown;
    unresolved: string[];
    skippedSecrets: string[];
    changed: boolean;
};
/**
 * Resolves non-secret `${VAR}` and `${VAR:-default}` placeholders in imported `service.json` files
 * using `.env` in `dir` (#589). Files kept as-is (`exists-kept`) are left untouched. Secret-looking
 * placeholders stay as `${VAR}` references so secrets remain in `.env`.
 */
export declare function syncImportedEnvPlaceholders(services: PlannedServiceEnvWrite[], dir: string, options?: {
    readFile?: ReadImportFile;
    writeFile?: (path: string, content: string) => void;
}): SyncEnvPlaceholdersResult;
/**
 * Returns coverage findings for any `${VAR}` placeholders that remain unresolved in written
 * `service.json` files after `.env` interpolation.
 */
export declare function unresolvedEnvPlaceholderFindings(unresolved: UnresolvedImportEnv[]): CoverageFinding[];
/**
 * Returns coverage findings for secret-looking placeholders that were kept as `${VAR}` references
 * instead of copying their `.env` values into `service.json`.
 */
export declare function skippedSecretPlaceholderFindings(skippedSecrets: UnresolvedImportEnv[]): CoverageFinding[];
