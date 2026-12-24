// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { cliInvocation } from "../../utils/cli-invocation.js";
import { DEFAULT_MCP_CLI_TIMEOUT_MS } from "../../utils/container-restart.js";
import type { McpToolResult } from "../server.js";
import { projectPath } from "./shared.js";

export type RunFlisk = (
  args: string[],
  options?: { timeoutMs?: number; cwd?: string; signal?: AbortSignal },
) => Promise<FliskRun>;

export interface FliskRun {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Stops a child and everything it started (flisk starts docker and tilt). On POSIX the child leads its own process group
 * (spawned `detached`), so the signal goes to the whole group; elsewhere only the direct child can be signalled.
 * `onCleanupFailure` is called when the tree may still be running (Windows taskkill failed); the direct child is still
 * signalled in that case, so the caller's close still arrives.
 */
export function killProcessTree(
  child: ChildProcess,
  onCleanupFailure?: (error: Error) => void,
): void {
  if (child.pid !== undefined && process.platform === "win32") {
    // Windows has no process groups: taskkill /T walks the child's descendants (docker, tilt) and /F forces them down.
    // A missing or failing taskkill reports asynchronously, through the callback, not as a thrown error.
    const pid = child.pid;
    execFile("taskkill", ["/pid", String(pid), "/T", "/F"], (error) => {
      // A child that already exited makes taskkill report "not found": nothing is left running, so that is no failure.
      if (!error || child.exitCode != null || child.signalCode != null) return;
      const signalled = child.kill("SIGTERM");
      onCleanupFailure?.(
        new Error(
          `taskkill could not stop process ${pid} and its children (${error.message})` +
            (signalled ? "" : "; the process could not be signalled either"),
        ),
      );
    });
    return;
  } else if (child.pid !== undefined) {
    try {
      process.kill(-child.pid, "SIGTERM");
      escalateIfSurvives(child);
      return;
    } catch {
      // The group is already gone; the direct child may still be signalled below.
    }
  }
  child.kill("SIGTERM");
  escalateIfSurvives(child);
}

/** How long a SIGTERMed child gets to exit before its group is killed outright. */
export const KILL_GRACE_MS = 5000;

/**
 * A child that ignores SIGTERM would keep the call waiting for its close forever. After the grace period, the group
 * gets SIGKILL even when the direct child has already exited: a grandchild that ignores SIGTERM can still hold the
 * call's stdio pipes, and then the close never arrives. The timer is unref'd so it never keeps the process alive by itself.
 */
function escalateIfSurvives(child: ChildProcess): void {
  const timer = setTimeout(() => {
    if (child.pid !== undefined && process.platform !== "win32") {
      try {
        process.kill(-child.pid, "SIGKILL");
        return;
      } catch {
        // The group is gone; fall through to the direct child.
      }
    }
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }, KILL_GRACE_MS);
  timer.unref();
}

/** Runs this same CLI (`flisk <args>`) so every tool behaves exactly like its command. */
export const runFliskCli: RunFlisk = (args, options = {}) =>
  new Promise((resolve, reject) => {
    const [command, ...prefix] = cliInvocation();
    const child = spawn(command, [...prefix, ...args], {
      cwd: options.cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, NO_COLOR: "1" },
      detached: process.platform !== "win32",
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    // A cleanup failure means the tree may still be running, so the call fails now rather than waiting for a close
    // that may never come. A cancelled call has no reply, so its rejection is dropped by the server.
    const cleanupFailed = (error: Error) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      reject(error);
    };
    const stop = () => killProcessTree(child, cleanupFailed);
    const timer = setTimeout(stop, options.timeoutMs ?? DEFAULT_MCP_CLI_TIMEOUT_MS);
    // A cancelled or abandoned call kills its child so no flisk, docker or tilt process outlives the request.
    // A cancelled call has no reply to wait for, so on POSIX it settles now: the group is signalled and SIGKILL follows if it
    // survives. On Windows the taskkill result arrives later, so the call settles on close or on a cleanup failure instead.
    const abort = () => {
      stop();
      if (process.platform === "win32") return;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      reject(new Error("flisk run was cancelled"));
    };
    if (options.signal?.aborted) abort();
    options.signal?.addEventListener("abort", abort, { once: true });
    child.once("error", (error) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      reject(error);
    });
    child.once("close", (exitCode) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      resolve({ exitCode, stdout, stderr });
    });
  });

type Envelope = {
  data?: { ok?: boolean } | null;
  errors?: unknown[];
  ok?: boolean;
};

function parseObject(text: string): Envelope | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Envelope)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Turn a command's `--json` stdout into a tool result. A parseable envelope with errors, or `ok: false` (in `data`, or at
 * the top level for `runtime --check-assets --json`, which prints no envelope), is an error result.
 */
export function toToolResult(run: FliskRun): McpToolResult {
  const lines = run.stdout.trim().split("\n");
  // The envelope ends stdout, on one line or pretty-printed from a "{" at column 0 (`projects`, `networks`); anything
  // before it is incidental output. Nested lines of a pretty-printed envelope are indented, so they never start one.
  let envelope: Envelope | undefined;
  for (let i = lines.length - 1; i >= 0 && !envelope; i--) {
    if (lines[i]?.startsWith("{")) envelope = parseObject(lines.slice(i).join("\n"));
  }
  // Otherwise the last JSON line, when something was printed after it.
  const lastLine = lines.filter((line) => line.trim().startsWith("{")).pop();
  envelope ??= lastLine === undefined ? undefined : parseObject(lastLine);
  if (!lastLine) {
    return {
      data: {
        errors: [
          {
            code: "NO_JSON",
            message: run.stderr.trim() || `flisk exited with code ${run.exitCode}`,
          },
        ],
      },
      isError: true,
    };
  }
  if (!envelope) {
    return {
      data: { errors: [{ code: "BAD_JSON", message: lastLine.slice(0, 200) }] },
      isError: true,
    };
  }
  const failed =
    (envelope.errors?.length ?? 0) > 0 || envelope.data?.ok === false || envelope.ok === false;
  return { data: envelope, isError: failed };
}

/**
 * Turn the output of a command that has no `--json` (the scaffolding commands) into a tool result: its text output, and an
 * error result when it exits non-zero. Failures are printed to stderr, so it is returned too.
 */
export function toTextResult(run: FliskRun): McpToolResult {
  const stderr = run.stderr.trim();
  return {
    data: {
      exitCode: run.exitCode,
      output: run.stdout.trim(),
      ...(stderr ? { stderr } : {}),
    },
    isError: run.exitCode !== 0,
  };
}

/**
 * The generic handler for a table row whose tool maps to one `flisk` command with a `--json` envelope: build the
 * arguments, run the CLI through the injected runner and convert its output. Per family, not per tool.
 */
export const viaCli =
  (build: (args: Record<string, unknown>) => string[], options: { timeoutMs?: number } = {}) =>
  ({ run }: { run: RunFlisk }) =>
  async (args: Record<string, unknown>, signal?: AbortSignal) =>
    toToolResult(
      await run(build(args), {
        cwd: projectPath(args.projectPath),
        ...options,
        signal,
      }),
    );

/** For a command without `--json`: returns its text output. */
export const viaCliText =
  (build: (args: Record<string, unknown>) => string[], options: { timeoutMs?: number } = {}) =>
  ({ run }: { run: RunFlisk }) =>
  async (args: Record<string, unknown>, signal?: AbortSignal) =>
    toTextResult(
      await run(build(args), {
        cwd: projectPath(args.projectPath),
        ...options,
        signal,
      }),
    );
