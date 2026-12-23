// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { spawn } from "node:child_process";
export const DEFAULT_MODEL_PULL_RETRIES = 3;
export const DEFAULT_MODEL_PULL_DELAY_MS = 5000;
export const DEFAULT_MODEL_PULL_CONCURRENCY = 3;
/** One deadline for all pulls of a run, not one per attempt. */
export const DEFAULT_MODEL_PULL_DEADLINE_MS = 600_000;
/**
 * Resolves a model reference from service.json, evaluating Compose variable expansions
 * such as `${NAME}`, `${NAME:-default}`, or `${NAME-default}` against the environment lookup.
 */
export function resolveModelReference(rawModel, lookupEnv = (name) => process.env[name]) {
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
export function collectRequiredModels(resources, lookupEnv = (name) => process.env[name]) {
    const models = new Set();
    for (const resource of resources) {
        const serviceModels = resource.config?.models;
        if (!Array.isArray(serviceModels))
            continue;
        for (const entry of serviceModels) {
            if (!entry || typeof entry.model !== "string")
                continue;
            const resolved = resolveModelReference(entry.model, lookupEnv);
            if (resolved) {
                models.add(resolved);
            }
        }
    }
    return [...models];
}
function defaultExec(command, args, timeoutMs = DEFAULT_MODEL_PULL_DEADLINE_MS) {
    return new Promise((resolve) => {
        let stdout = "";
        let stderr = "";
        let settled = false;
        const finish = (result) => {
            if (settled)
                return;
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
        child.stdout?.setEncoding("utf-8").on("data", (chunk) => {
            stdout += chunk;
        });
        child.stderr?.setEncoding("utf-8").on("data", (chunk) => {
            stderr += chunk;
        });
        child.on("error", (error) => finish({ status: null, stdout, stderr, error }));
        child.on("close", (status) => finish({ status, stdout, stderr }));
    });
}
function defaultSleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
/**
 * Pulls a single model using Docker Model Runner with bounded retries.
 * Retries up to maxAttempts (default 3) with retryDelayMs (default 5000ms) between failures.
 * Returns immediately without delay upon success.
 */
export async function pullModelWithRetries(model, options = {}) {
    const maxAttempts = options.maxAttempts ?? DEFAULT_MODEL_PULL_RETRIES;
    const retryDelayMs = options.retryDelayMs ?? DEFAULT_MODEL_PULL_DELAY_MS;
    const exec = options.exec ?? defaultExec;
    const sleep = options.sleep ?? defaultSleep;
    let lastError = "";
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const remaining = options.deadlineAt === undefined ? undefined : options.deadlineAt - Date.now();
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
        }
        catch (err) {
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
function normalizeModelName(name) {
    let n = name.trim().toLowerCase();
    for (const prefix of ["index.docker.io/", "docker.io/"]) {
        if (n.startsWith(prefix))
            n = n.slice(prefix.length);
    }
    const lastSlash = n.lastIndexOf("/");
    return n.indexOf(":", lastSlash + 1) === -1 ? `${n}:latest` : n;
}
/**
 * Lists the models Docker Model Runner already holds, using one `docker model list --json`.
 * Returns an empty set when the command fails or prints something unexpected, so the
 * caller then pulls every model as before.
 */
export async function listLocalModels(exec = defaultExec) {
    const local = new Set();
    try {
        const res = await exec("docker", ["model", "list", "--json"], 60_000);
        if (res.status !== 0 || res.error)
            return local;
        const parsed = JSON.parse(res.stdout ?? "");
        if (!Array.isArray(parsed))
            return local;
        for (const item of parsed) {
            const tags = item?.tags;
            if (!Array.isArray(tags))
                continue;
            for (const tag of tags)
                if (typeof tag === "string")
                    local.add(normalizeModelName(tag));
        }
    }
    catch {
        // Unreadable output: fall back to pulling.
    }
    return local;
}
/**
 * Runs preflight pulls for all given models, skipping models already present locally.
 * Up to `concurrency` pulls run at once and all attempts share one deadline. After a
 * failure no new pull starts; the first failing model in list order is reported.
 */
export async function runModelPreflight(models, options = {}) {
    const local = models.length > 0 ? await listLocalModels(options.exec) : new Set();
    const missing = models.filter((model) => !local.has(normalizeModelName(model)));
    const deadlineAt = options.deadlineAt ?? Date.now() + (options.deadlineMs ?? DEFAULT_MODEL_PULL_DEADLINE_MS);
    const limit = Math.max(1, Math.floor(options.concurrency ?? DEFAULT_MODEL_PULL_CONCURRENCY));
    const results = new Array(missing.length);
    let next = 0;
    let didFail = false;
    const worker = async () => {
        while (!didFail && next < missing.length) {
            const index = next++;
            const res = await pullModelWithRetries(missing[index], { ...options, deadlineAt });
            results[index] = res;
            if (!res.ok)
                didFail = true;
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
