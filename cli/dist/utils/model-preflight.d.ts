import type { DiscoveredResource } from "../types/index.js";
export declare const DEFAULT_MODEL_PULL_RETRIES = 3;
export declare const DEFAULT_MODEL_PULL_DELAY_MS = 5000;
export declare const DEFAULT_MODEL_PULL_CONCURRENCY = 3;
/** One deadline for all pulls of a run, not one per attempt. */
export declare const DEFAULT_MODEL_PULL_DEADLINE_MS = 600000;
export interface ModelPullExecResult {
    status: number | null;
    stdout?: string;
    stderr?: string;
    error?: Error;
}
export type ModelPullExec = (command: string, args: string[], timeoutMs?: number) => ModelPullExecResult | Promise<ModelPullExecResult>;
export type ModelPullSleep = (ms: number) => Promise<void>;
export interface ModelPullOptions {
    maxAttempts?: number;
    retryDelayMs?: number;
    /** Pulls running at the same time in `runModelPreflight` (default 3). */
    concurrency?: number;
    /** Total time for all pulls and retries in ms (default 600000). */
    deadlineMs?: number;
    /** Absolute `Date.now()` time after which no attempt starts; set by `runModelPreflight`. */
    deadlineAt?: number;
    exec?: ModelPullExec;
    sleep?: ModelPullSleep;
    lookupEnv?: (name: string) => string | undefined;
    onAttempt?: (info: {
        model: string;
        attempt: number;
        maxAttempts: number;
    }) => void;
    onRetry?: (info: {
        model: string;
        attempt: number;
        maxAttempts: number;
        delayMs: number;
        error: string;
    }) => void;
    onSuccess?: (info: {
        model: string;
        attempt: number;
    }) => void;
}
export type ModelPullResult = {
    ok: true;
    model: string;
    attempts: number;
} | {
    ok: false;
    model: string;
    attempts: number;
    error: string;
};
export type ModelPreflightResult = {
    ok: true;
    pulled: string[];
} | {
    ok: false;
    failedModel: string;
    attempts: number;
    error: string;
};
/**
 * Resolves a model reference from service.json, evaluating Compose variable expansions
 * such as `${NAME}`, `${NAME:-default}`, or `${NAME-default}` against the environment lookup.
 */
export declare function resolveModelReference(rawModel: string, lookupEnv?: (name: string) => string | undefined): string;
/**
 * Collects and deduplicates required model names across the given services.
 * Deduplication preserves first-seen order and skips empty or non-string model entries.
 */
export declare function collectRequiredModels(resources: readonly DiscoveredResource[], lookupEnv?: (name: string) => string | undefined): string[];
/**
 * Pulls a single model using Docker Model Runner with bounded retries.
 * Retries up to maxAttempts (default 3) with retryDelayMs (default 5000ms) between failures.
 * Returns immediately without delay upon success.
 */
export declare function pullModelWithRetries(model: string, options?: ModelPullOptions): Promise<ModelPullResult>;
/**
 * Lists the models Docker Model Runner already holds, using one `docker model list --json`.
 * Returns an empty set when the command fails or prints something unexpected, so the
 * caller then pulls every model as before.
 */
export declare function listLocalModels(exec?: ModelPullExec): Promise<Set<string>>;
/**
 * Runs preflight pulls for all given models, skipping models already present locally.
 * Up to `concurrency` pulls run at once and all attempts share one deadline. After a
 * failure no new pull starts; the first failing model in list order is reported.
 */
export declare function runModelPreflight(models: readonly string[], options?: ModelPullOptions): Promise<ModelPreflightResult>;
