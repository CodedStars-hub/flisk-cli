// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { spawn } from "node:child_process";
import type { DiscoveredResource } from "../types/index.js";

export const DEFAULT_MODEL_PULL_RETRIES = 3;
export const DEFAULT_MODEL_PULL_DELAY_MS = 5000;
export const DEFAULT_MODEL_PULL_CONCURRENCY = 3;
/** One deadline for all pulls of a run, not one per attempt. */
export const DEFAULT_MODEL_PULL_DEADLINE_MS = 600_000;

export interface ModelPullExecResult {
  status: number | null;
  stdout?: string;
  stderr?: string;
  error?: Error;
}

export type ModelPullExec = (
  command: string,
  args: string[],
  timeoutMs?: number,
) => ModelPullExecResult | Promise<ModelPullExecResult>;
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
  onAttempt?: (info: { model: string; attempt: number; maxAttempts: number }) => void;
  onRetry?: (info: {
    model: string;
    attempt: number;
    maxAttempts: number;
    delayMs: number;
    error: string;
  }) => void;
  onSuccess?: (info: { model: string; attempt: number }) => void;
}

export type ModelPullResult =
  | { ok: true; model: string; attempts: number }
  | { ok: false; model: string; attempts: number; error: string };

export type ModelPreflightResult =
  | { ok: true; pulled: string[] }
  | { ok: false; failedModel: string; attempts: number; error: string };

/**
 * Resolves a model reference from service.json, evaluating Compose variable expansions
 * such as `${NAME}`, `${NAME:-default}`, or `${NAME-default}` against the environment lookup.
 */
export function resolveModelReference(
  rawModel: string,
  lookupEnv: (name: string) => string | undefined = (name) => process.env[name],
): string {
  const trimmed = rawModel.trim();
  if (!trimmed.startsWith("${") || !trimmed.endsWith("}")) {
    return trimmed;
  }
  const inner = trimmed.slice(2, -1);
  const colonDash = inner.indexOf(":-");
  if (colonDash !== -1) {
    const varName = inner.slice(0, colonDash);
    const fallback = inner.slice(colonDash + 2);
    const val = lookupEnv(varName);
    return val !== undefined && val.trim() !== "" ? val.trim() : fallback.trim();
  }
  const dash = inner.indexOf("-");
  if (dash !== -1) {
    const varName = inner.slice(0, dash);
    const fallback = inner.slice(dash + 1);
    const val = lookupEnv(varName);
    return val !== undefined ? val.trim() : fallback.trim();
  }
  const val = lookupEnv(inner);
  return val ? val.trim() : "";
}

/**
 * Collects and deduplicates required model names across the given services.
 * Deduplication preserves first-seen order and skips empty or non-string model entries.
 */
export function collectRequiredModels(
  resources: readonly DiscoveredResource[],
  lookupEnv: (name: string) => string | undefined = (name) => process.env[name],
): string[] {
  const models = new Set<string>();
  for (const resource of resources) {
    const serviceModels = (
      resource.config as { models?: Array<{ name?: string; model?: string }> } | undefined
    )?.models;
    if (!Array.isArray(serviceModels)) continue;
    for (const entry of serviceModels) {
      if (!entry || typeof entry.model !== "string") continue;
      const resolved = resolveModelReference(entry.model, lookupEnv);
      if (resolved) {
        models.add(resolved);
      }
    }
  }
  return [...models];
}

function defaultExec(
  command: string,
  args: string[],
  timeoutMs = DEFAULT_MODEL_PULL_DEADLINE_MS,
): Promise<ModelPullExecResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (result: ModelPullExecResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => {
      child.kill();
      finish({
        status: null,
        stdout,
        stderr,
        error: new Error(`${command} ${args.slice(0, 2).join(" ")} timed out after ${timeoutMs}ms`),
      });
    }, timeoutMs);
    child.stdout?.setEncoding("utf-8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.setEncoding("utf-8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => finish({ status: null, stdout, stderr, error }));
    child.on("close", (status) => finish({ status, stdout, stderr }));
  });
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Pulls a single model using Docker Model Runner with bounded retries.
 * Retries up to maxAttempts (default 3) with retryDelayMs (default 5000ms) between failures.
 * Returns immediately without delay upon success.
 */
export async function pullModelWithRetries(
  model: string,
  options: ModelPullOptions = {},
): Promise<ModelPullResult> {
  const maxAttempts = options.maxAttempts ?? DEFAULT_MODEL_PULL_RETRIES;
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_MODEL_PULL_DELAY_MS;
  const exec = options.exec ?? defaultExec;
  const sleep = options.sleep ?? defaultSleep;

  let lastError = "";

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const remaining =
      options.deadlineAt === undefined ? undefined : options.deadlineAt - Date.now();
    if (remaining !== undefined && remaining <= 0) {
      lastError = `${lastError ? `${lastError}; ` : ""}model pull deadline reached`;
      return { ok: false, model, attempts: attempt - 1, error: lastError };
    }
    options.onAttempt?.({ model, attempt, maxAttempts });
    try {
      const pullArgs = ["model", "pull", model];
      const res = await (remaining === undefined
        ? exec("docker", pullArgs)
        : exec("docker", pullArgs, remaining));
      if (res.status === 0 && !res.error) {
        options.onSuccess?.({ model, attempt });
        return { ok: true, model, attempts: attempt };
      }
      const rawError = (res.stderr || res.stdout || res.error?.message || "").trim();
      lastError = rawError || `docker model pull exited with code ${res.status ?? "unknown"}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }

    if (attempt < maxAttempts) {
      options.onRetry?.({
        model,
        attempt,
        maxAttempts,
        delayMs: retryDelayMs,
        error: lastError,
      });
      await sleep(retryDelayMs);
    }
  }

  return { ok: false, model, attempts: maxAttempts, error: lastError };
}

function normalizeModelName(name: string): string {
  let n = name.trim().toLowerCase();
  for (const prefix of ["index.docker.io/", "docker.io/"]) {
    if (n.startsWith(prefix)) n = n.slice(prefix.length);
  }
  const lastSlash = n.lastIndexOf("/");
  return n.indexOf(":", lastSlash + 1) === -1 ? `${n}:latest` : n;
}

/**
 * Lists the models Docker Model Runner already holds, using one `docker model list --json`.
 * Returns an empty set when the command fails or prints something unexpected, so the
 * caller then pulls every model as before.
 */
export async function listLocalModels(exec: ModelPullExec = defaultExec): Promise<Set<string>> {
  const local = new Set<string>();
  try {
    const res = await exec("docker", ["model", "list", "--json"], 60_000);
    if (res.status !== 0 || res.error) return local;
    const parsed: unknown = JSON.parse(res.stdout ?? "");
    if (!Array.isArray(parsed)) return local;
    for (const item of parsed) {
      const tags = (item as { tags?: unknown } | null)?.tags;
      if (!Array.isArray(tags)) continue;
      for (const tag of tags) if (typeof tag === "string") local.add(normalizeModelName(tag));
    }
  } catch {
    // Unreadable output: fall back to pulling.
  }
  return local;
}

/**
 * Runs preflight pulls for all given models, skipping models already present locally.
 * Up to `concurrency` pulls run at once and all attempts share one deadline. After a
 * failure no new pull starts; the first failing model in list order is reported.
 */
export async function runModelPreflight(
  models: readonly string[],
  options: ModelPullOptions = {},
): Promise<ModelPreflightResult> {
  const local = models.length > 0 ? await listLocalModels(options.exec) : new Set<string>();
  const missing = models.filter((model) => !local.has(normalizeModelName(model)));
  const deadlineAt =
    options.deadlineAt ?? Date.now() + (options.deadlineMs ?? DEFAULT_MODEL_PULL_DEADLINE_MS);
  const limit = Math.max(1, Math.floor(options.concurrency ?? DEFAULT_MODEL_PULL_CONCURRENCY));
  const results: Array<ModelPullResult | undefined> = new Array(missing.length);
  let next = 0;
  let didFail = false;
  const worker = async (): Promise<void> => {
    while (!didFail && next < missing.length) {
      const index = next++;
      const res = await pullModelWithRetries(missing[index] as string, { ...options, deadlineAt });
      results[index] = res;
      if (!res.ok) didFail = true;
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, missing.length) }, worker));
  const failure = results.find((r) => r && !r.ok);
  if (failure && !failure.ok) {
    return {
      ok: false,
      failedModel: failure.model,
      attempts: failure.attempts,
      error: failure.error,
    };
  }
  return { ok: true, pulled: [...missing] };
}
