// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { execFile, spawn } from "node:child_process";
import { closeSync, fstatSync, openSync, readSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OUTPUT_WITHHELD, projectSecretValues, redactLogLines, redactProjectText, } from "./secret-redaction.js";
import { lastLines } from "./startup-logs.js";
import { formatWaitFailures } from "./startup-report-format.js";
import { unhealthyWaitServiceNames } from "./up-wait-health.js";
/** Seconds `flisk up --wait` waits for a healthy stack when `--wait-timeout` is not given. */
export const DEFAULT_WAIT_TIMEOUT_SECONDS = 1800;
const LOG_TAIL_CHARS = 2000;
const POLL_MS = 250;
/** Lines of each unhealthy service's log a failed `flisk up --wait` prints, and the most it prints in all. */
export const UNHEALTHY_LINES_PER_SERVICE = 5;
export const UNHEALTHY_LINES_TOTAL = 20;
/** The one-line verdict of an unhealthy service: the blocker "is not healthy (why)", a dependent "not started, waiting for". */
export function unhealthyHeadline(tail) {
    if (tail.didStart === false && tail.status !== "error") {
        return `not started${tail.reason ? `, ${tail.reason}` : ""}`;
    }
    return `not healthy${tail.reason ? ` (${tail.reason})` : ""}`;
}
/**
 * The lines `flisk logs --unhealthy --json` returned, grouped by service: every unhealthy service it named (with
 * its reason, and whether it ever started, so a dependent waiting on a down dependency is not blamed for the
 * outage), then any other service that has lines. Each keeps the last `perService` lines, and no more than
 * `total` lines print over all of them (a service past that keeps its name with no lines, so it is still named).
 */
export function unhealthyLogTails(lines, options = {}) {
    const { unhealthy = [], perService = UNHEALTHY_LINES_PER_SERVICE, total = UNHEALTHY_LINES_TOTAL, } = options;
    const byService = new Map();
    for (const line of lines) {
        if (!line.resource)
            continue;
        // One log entry can hold several lines (a traceback), so the caps count the lines that are printed.
        const texts = line.text
            .split(/\r?\n/)
            .map((text) => text.trimEnd())
            .filter((text) => text.trim());
        if (texts.length === 0)
            continue;
        const kept = byService.get(line.resource) ?? [];
        kept.push(...texts);
        byService.set(line.resource, kept);
    }
    const ordered = [];
    const named = new Set();
    for (const entry of unhealthy) {
        if (named.has(entry.name))
            continue;
        named.add(entry.name);
        ordered.push({ ...entry, lines: byService.get(entry.name) ?? [] });
    }
    for (const [name, kept] of byService) {
        if (named.has(name))
            continue;
        // `<service>-healthy` is Tilt's own wait job for a service. Its log is the wait script, not the service's output,
        // so it is left out when the service itself is listed and its lines say why.
        const base = name.endsWith("-healthy") ? name.slice(0, -"-healthy".length) : "";
        if (base && (byService.has(base) || named.has(base)))
            continue;
        ordered.push({ name, lines: kept });
    }
    let left = total;
    return ordered.map((tail) => {
        const kept = tail.lines.slice(-perService).slice(0, Math.max(0, left));
        left -= kept.length;
        return { ...tail, lines: kept };
    });
}
/** The human lines for those tails, under the failure message: each service, its lines, and how to see more. */
export function formatUnhealthyLogTails(tails) {
    return tails.flatMap((tail) => [
        `  ${tail.name}: ${unhealthyHeadline(tail)}`,
        ...tail.lines.map((line) => `    ${line}`),
        `    (${tail.lines.length > 0 ? `${lastLines(tail.lines.length)} of: ` : "no output yet; see: "}flisk logs --service ${tail.name})`,
    ]);
}
/**
 * Runs `flisk logs --unhealthy --json` the same way `flisk up --wait` runs `flisk up`, so the lookup (Tilt or local
 * processes, and secret redaction) is the one `flisk logs` does. Resolves to null when it cannot run or says nothing.
 */
export function fetchUnhealthyReport(invocation, cwd, timeoutMs = 20_000) {
    const [command, ...prefix] = invocation();
    return new Promise((resolve) => {
        execFile(command, [...prefix, "logs", "--unhealthy", "--json"], {
            cwd,
            timeout: timeoutMs,
            maxBuffer: 4 * 1024 * 1024,
            env: { ...process.env, NO_COLOR: "1" },
        }, (_error, stdout) => {
            const line = resultLine(String(stdout ?? ""));
            if (!line)
                return resolve(null);
            try {
                const parsed = JSON.parse(line);
                const found = parsed.data?.lines;
                if (!Array.isArray(found))
                    return resolve(null);
                const lines = found.map((entry) => ({
                    resource: entry.resource ?? null,
                    text: String(entry.text ?? ""),
                }));
                const unhealthy = (Array.isArray(parsed.data?.unhealthy) ? parsed.data.unhealthy : []).flatMap((entry) => typeof entry.name === "string" && entry.name
                    ? [
                        {
                            name: entry.name,
                            ...(entry.status === "error" || entry.status === "pending"
                                ? { status: entry.status }
                                : {}),
                            ...(typeof entry.reason === "string" && entry.reason
                                ? { reason: entry.reason }
                                : {}),
                            ...(typeof entry.didStart === "boolean" ? { didStart: entry.didStart } : {}),
                        },
                    ]
                    : []);
                // `flisk logs` already masked these; masking again keeps a failed wait safe if that child is an older flisk. The
                // entries are masked together, one private key guard per service, so a key split over entries is masked whole.
                const secrets = projectSecretValues(cwd);
                resolve({
                    lines: secrets === null
                        ? lines.map((line) => ({ ...line, text: OUTPUT_WITHHELD }))
                        : redactLogLines(lines, secrets),
                    unhealthy,
                });
            }
            catch {
                resolve(null);
            }
        });
    });
}
/**
 * The lines `flisk up --wait` prints for a failed `flisk up --json` result: each failure with its fix and, under it,
 * its service's log lines, then any other unhealthy service. A result with no service failures (an env file refused,
 * drift) keeps its error messages first, so the log lines never hide why `flisk up` stopped.
 */
export function failedWaitMessages(result, unhealthy) {
    const failures = result.data?.failures ?? [];
    const lines = formatWaitFailures(withUnhealthyLogs(failures, unhealthy));
    const messages = failures.length > 0
        ? lines
        : [...(result.errors ?? []).map((error) => error.message ?? ""), ...lines];
    return messages.filter(Boolean);
}
/**
 * The `flisk up --json` result with each failure that names an unhealthy service given its log lines as `logs`, and
 * any other unhealthy service added as a failure of its own.
 */
export function withUnhealthyLogs(failures, tails) {
    const byName = new Map(tails.map((tail) => [tail.name, tail.lines]));
    const out = failures.map((failure) => byName.has(failure.name) ? { ...failure, logs: byName.get(failure.name) } : failure);
    const named = new Set(failures.map((failure) => failure.name));
    for (const tail of tails) {
        if (!named.has(tail.name))
            out.push({ name: tail.name, message: unhealthyHeadline(tail), logs: tail.lines });
    }
    return out;
}
/**
 * The `flisk up --json` result line with the wait report added: `data.services` as one entry per service
 * (`healthy`, `unhealthy` or `exited`, with `reason` when it is not healthy) and `data.unhealthy` naming
 * the non-healthy ones (#3102). A result with no `data` object is returned unchanged.
 */
export function withServiceHealthReport(json, services) {
    try {
        const parsed = JSON.parse(json);
        if (!parsed.data)
            return json;
        parsed.data.services = services;
        parsed.data.unhealthy = unhealthyWaitServiceNames(services);
        return JSON.stringify(parsed);
    }
    catch {
        return json;
    }
}
/**
 * The arguments of the detached child: the caller's own, without `--wait`, asking for one JSON result.
 * `--wait-timeout` is forwarded: the child is the run that actually waits for readiness, so its container
 * readiness wait and its local-process ready timeout both cap at the value the caller gave (#809).
 */
export function detachedUpArgs(argv) {
    const out = [];
    for (const arg of argv) {
        if (arg === "--wait")
            continue;
        out.push(arg);
    }
    if (!out.includes("--json"))
        out.push("--json");
    return out;
}
/** Parses a wait timeout: a whole number of seconds from 1 to 21600 (6 hours), or the default when omitted. */
export function parseTimeoutSeconds(value, flag) {
    if (value === undefined)
        return { ok: true, seconds: DEFAULT_WAIT_TIMEOUT_SECONDS };
    const seconds = typeof value === "number" ? value : Number(String(value));
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 21_600) {
        return {
            ok: false,
            message: `${flag} must be a whole number of seconds from 1 to 21600`,
        };
    }
    return { ok: true, seconds };
}
/** Parses `--wait-timeout` with the same rule every other wait timeout uses. */
export function parseWaitTimeout(value) {
    return parseTimeoutSeconds(value, "--wait-timeout");
}
/**
 * The last LOG_TAIL_CHARS of a log, masked before it is cut: cutting first could keep the end of a secret without its start,
 * and the shortened value would no longer match.
 */
export function logTailOf(log, cwd) {
    return redactProjectText(log, cwd).slice(-LOG_TAIL_CHARS);
}
function resultLine(log) {
    return log
        .split("\n")
        .filter((line) => line.startsWith('{"schemaVersion"'))
        .pop();
}
/**
 * Starts the stack detached and waits for the JSON result `flisk up --json` prints when the stack is ready or the
 * command fails. The stack keeps running afterwards, also on a timeout (`flisk down` stops it).
 */
export async function upAndWait(argv, timeoutSeconds, deps, cwd) {
    const logFile = deps.logFile();
    const child = deps.spawnUp(detachedUpArgs(argv), logFile, cwd);
    let exited;
    let spawnError;
    child.once("exit", (code) => {
        exited = code;
    });
    child.once("error", (error) => {
        spawnError = error;
    });
    // Keep raw bytes for mask-before-cut diagnostics, but only scan new lines while polling.
    const chunks = [];
    let offset = 0;
    let pending = Buffer.alloc(0);
    const deadline = deps.now() + timeoutSeconds * 1000;
    for (;;) {
        if (spawnError)
            return { kind: "spawn-error", message: spawnError.message };
        const chunk = deps.readLog(logFile, offset);
        let line;
        if (chunk.length) {
            chunks.push(chunk);
            offset += chunk.length;
            // Keep an unfinished line as bytes: a write may stop inside a UTF-8 character.
            const bytes = pending.length ? Buffer.concat([pending, chunk]) : chunk;
            pending = bytes.subarray(bytes.lastIndexOf(10) + 1);
            line = resultLine(bytes.toString());
        }
        if (line) {
            try {
                const parsed = JSON.parse(line);
                const failed = (parsed.errors?.length ?? 0) > 0 || parsed.data?.ok === false;
                child.unref();
                if (!failed) {
                    try {
                        rmSync(logFile, { force: true });
                    }
                    catch {
                        // A cleanup failure must not turn a healthy stack into a failed startup.
                    }
                }
                return { kind: failed ? "failed" : "ready", json: line };
            }
            catch {
                // A complete result need not end in a newline, but partial JSON can still grow.
                if (line !== pending.toString() || exited !== undefined || deps.now() >= deadline) {
                    child.unref();
                    return { kind: "failed", json: line };
                }
            }
        }
        if (exited !== undefined) {
            return {
                kind: "exited",
                exitCode: exited,
                logTail: logTailOf(Buffer.concat(chunks).toString(), cwd),
            };
        }
        if (deps.now() >= deadline) {
            child.unref();
            return {
                kind: "timeout",
                logTail: logTailOf(Buffer.concat(chunks).toString(), cwd),
                logFile,
            };
        }
        await deps.sleep(POLL_MS);
    }
}
export const defaultUpWaitDeps = (invocation) => ({
    spawnUp(args, logFile, cwd) {
        const fd = openSync(logFile, "a", 0o600);
        const [command, ...prefix] = invocation();
        const child = spawn(command, [...prefix, ...args], {
            cwd,
            detached: true,
            stdio: ["ignore", fd, fd],
            env: { ...process.env, NO_COLOR: "1" },
        });
        closeSync(fd);
        return child;
    },
    readLog(logFile, offset) {
        try {
            const fd = openSync(logFile, "r");
            try {
                const remaining = fstatSync(fd).size - offset;
                if (remaining <= 0)
                    return Buffer.alloc(0);
                const buffer = Buffer.alloc(remaining);
                const count = readSync(fd, buffer, 0, remaining, offset);
                return buffer.subarray(0, count);
            }
            finally {
                closeSync(fd);
            }
        }
        catch {
            return Buffer.alloc(0);
        }
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    logFile: () => join(tmpdir(), `flisk-up-wait-${Date.now()}.log`),
});
