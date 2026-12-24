// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { type ChildProcess, spawn } from "node:child_process";
import { connect } from "node:net";
import { commandProgram } from "../native-service.js";
import { findOnPath } from "../which.js";
import type { NativeServicePlan } from "./plan.js";

/**
 * The readiness seam of the native runtime: how a local process proves it is up (its health URL, its port,
 * a `healthCheck.command`, or just staying alive), plus the process-liveness checks the rest of the runtime
 * shares. `up`, `status` and `--wait` all read readiness through `waitForServiceReady`.
 */

/** How long `waitForServiceReady` polls before it reports a service not ready. */
export const DEFAULT_READY_TIMEOUT_MS = 60_000;
const ALIVE_GRACE_MS = 1_000;
/** How long one run of a `healthCheck.command` may take before it counts as a failed probe. */
const READINESS_COMMAND_TIMEOUT_MS = 10_000;
/**
 * How long one readiness port probe may wait (#873). Readiness polls every 250 ms, so the
 * 1000 ms default made a not-yet-listening service add a full second to every tick and
 * ready was noticed up to about 1.2 s late. Only `probeServiceReady` uses this; other
 * `isPortListening` callers keep the default.
 */
const READINESS_PORT_PROBE_TIMEOUT_MS = 200;

export function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/** True while the process exists (a zombie or another user's process counts as existing). */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** True while the process has neither exited nor been ended by a signal (Node leaves `exitCode` null in the second case). */
export function isChildRunning(child: ChildProcess | undefined): boolean {
  return child !== undefined && child.exitCode === null && child.signalCode === null;
}

/**
 * True when something accepts TCP connections on localhost:port. The probe ends the socket
 * cleanly after connecting: an immediate destroy can make a server that has already written a
 * greeting log a connection reset, which looks like a failure to the person running `flisk up`.
 */
export function isPortListening(port: number, timeoutMs = 1_000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: "localhost", port });
    let settled = false;
    const finish = (listening: boolean, graceful: boolean) => {
      if (settled) return;
      settled = true;
      if (graceful && !socket.destroyed) {
        socket.end();
        // Drain anything the server sent so its write finishes before we let go of the socket.
        socket.resume();
        socket.once("close", () => socket.destroy());
      } else {
        socket.destroy();
      }
      resolve(listening);
    };
    socket.setTimeout(timeoutMs, () => finish(false, false));
    socket.once("connect", () => finish(true, true));
    socket.once("error", () => finish(false, false));
  });
}

async function healthCheckStatus(
  url: string,
  onFailedStatus?: (status: number) => void,
): Promise<number | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(2_000), redirect: "manual" });
    await response.body?.cancel();
    if (response.status >= 400) onFailedStatus?.(response.status);
    return response.status < 400 ? response.status : null;
  } catch {
    return null;
  }
}

/**
 * The single readiness probe used while starting, restarting or waiting for a local process.
 * When the plan has an HTTP health URL the first probe is a real HTTP GET, so an HTTP server
 * never sees a bare connect that it would log as a reset. TCP and command checks keep their
 * own probe. This is shared by `up`, `status` and `--wait` through `waitForServiceReady`.
 */
export async function probeServiceReady(
  plan: Pick<NativeServicePlan, "healthUrl" | "port" | "healthCheckDisabled"> &
    Partial<Pick<NativeServicePlan, "readiness" | "cwd" | "env">>,
  onFailedStatus?: (status: number) => void,
  probePort: (port: number, timeoutMs: number) => Promise<boolean> = isPortListening,
): Promise<number | null> {
  const readiness = plan.healthCheckDisabled ? undefined : plan.readiness;
  if (readiness?.kind === "port") {
    return (await probePort(readiness.port, READINESS_PORT_PROBE_TIMEOUT_MS)) ? 0 : null;
  }
  if (readiness?.kind === "command") {
    return (await readinessCommandPasses(readiness.command, plan)) ? 0 : null;
  }
  if (plan.healthUrl) return healthCheckStatus(plan.healthUrl, onFailedStatus);
  return plan.port !== undefined && (await probePort(plan.port, READINESS_PORT_PROBE_TIMEOUT_MS))
    ? 0
    : null;
}

/** Polls a plan's readiness signal until it passes, `isAlive` turns false, or the timeout passes. */
export async function waitForServiceReady(
  plan: Pick<NativeServicePlan, "healthUrl" | "port" | "healthCheckDisabled"> &
    Partial<Pick<NativeServicePlan, "readiness" | "cwd" | "env">>,
  options: {
    isAlive: () => boolean;
    timeoutMs?: number;
    intervalMs?: number;
    onStatus?: (status: number) => void;
    onFailedStatus?: (status: number) => void;
    /** True once the service has finished on its own terms (a one-shot that exited 0): ready without a probe. */
    isFinished?: () => boolean;
  },
): Promise<boolean> {
  const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_READY_TIMEOUT_MS);
  const interval = options.intervalMs ?? 250;
  const readiness = plan.healthCheckDisabled ? undefined : plan.readiness;
  if (!readiness && (plan.healthCheckDisabled || (!plan.healthUrl && plan.port === undefined))) {
    await sleep(ALIVE_GRACE_MS);
    return options.isAlive();
  }
  while (Date.now() < deadline) {
    if (options.isFinished?.()) return true;
    if (!options.isAlive()) return false;
    const status = await probeServiceReady(plan, options.onFailedStatus);
    if (status !== null) {
      if (status > 0) options.onStatus?.(status);
      return true;
    }
    // A probe that was pending while a one-shot exited 0 must not turn into a timeout.
    if (options.isFinished?.()) return true;
    await sleep(interval);
  }
  // The deadline can pass while the last probe is pending: recheck completion before reporting a timeout.
  return options.isFinished?.() === true;
}

/** What a service that never became ready was waiting for. */
export function notReadyReason(plan: NativeServicePlan, lastFailedStatus?: number): string {
  if (plan.readiness?.kind === "port") return `nothing listening on port ${plan.readiness.port}`;
  if (plan.readiness?.kind === "command") {
    return `healthCheck.command never exited 0: ${plan.readiness.command.join(" ")}`;
  }
  if (plan.healthUrl) {
    return lastFailedStatus === undefined
      ? `no answer from ${plan.healthUrl}`
      : `${plan.healthUrl} returned HTTP ${lastFailedStatus}`;
  }
  if (plan.port !== undefined) return `nothing listening on port ${plan.port}`;
  return "the process exited before it was ready";
}

/**
 * Whether a program is on the PATH the service itself runs with (its own `PATH` from service.json or the .env, else
 * this process's). The shell that runs the command looks there, not in the flisk process's PATH (#116).
 */
export function serviceOnPath(plan: Pick<NativeServicePlan, "env">): (program: string) => boolean {
  const pathEnv = plan.env.PATH ?? plan.env.Path ?? process.env.PATH ?? process.env.Path ?? "";
  return (program) => findOnPath(program, pathEnv) !== null;
}

/**
 * Why a service that gave up never became ready. Exit code 127 is the shell's "command not found": name the
 * program the service runs so the person sees what to install instead of a generic "kept exiting" (#4678).
 * A `"restart": "no"` service ran once and stopped, so its reason names how it ended instead (#5120).
 */
export function missingProgramReason(
  plan: NativeServicePlan,
  lastExitCode: number | null,
  onPath: (program: string) => boolean = serviceOnPath(plan),
): string {
  if (lastExitCode === 127) {
    const program = commandProgram(plan.command);
    // A program that is on PATH is not the missing one: the shell ran it, and a tool it started (`vite` for `bun run dev`) was not found.
    if (program && !onPath(program)) return `runs ${program}, which is not installed`;
    if (program) return "a command it runs was not found; see its output above";
  }
  if (!plan.restart) {
    return lastExitCode === null
      ? `stopped by a signal; not restarting ("restart": "no")`
      : `exited with code ${lastExitCode}; not restarting ("restart": "no")`;
  }
  return "kept exiting; see its output above";
}

/** The "command not found" clause for an exit note, empty when the command does not name a single program. */
export function missingProgramNote(
  plan: NativeServicePlan,
  onPath: (program: string) => boolean = serviceOnPath(plan),
): string {
  const program = commandProgram(plan.command);
  if (!program) return "";
  return onPath(program)
    ? `: ${plan.name} ran ${program}, and a command it runs was not found; see its output above`
    : `: ${plan.name} runs ${program}, which is not installed`;
}

/** Why a service's first start reported not-ready. */
export function startFailureReason(
  plan: NativeServicePlan,
  gaveUp: boolean,
  lastExitCode: number | null,
  readyTimeoutMs?: number,
  lastFailedStatus?: number,
): string {
  if (plan.job) return "the job did not exit 0; see its output above";
  if (gaveUp) return missingProgramReason(plan, lastExitCode);
  return `not ready after ${Math.round((readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS) / 1000)}s (${notReadyReason(plan, lastFailedStatus)})`;
}

/** Runs a `healthCheck.command` once from the service folder with its env; true when it exits 0. */
function readinessCommandPasses(
  command: readonly string[],
  plan: Partial<Pick<NativeServicePlan, "cwd" | "env">>,
): Promise<boolean> {
  const [file, ...args] = command;
  if (!file) return Promise.resolve(false);
  return new Promise((resolve) => {
    const child = spawn(file, args, {
      cwd: plan.cwd,
      env: { ...process.env, ...(plan.env ?? {}) },
      stdio: "ignore",
      windowsHide: true,
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), READINESS_COMMAND_TIMEOUT_MS);
    child.once("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}

/** Why a ready service was reported unhealthy after its periodic re-probes kept failing (#4692). */
export function reprobeFailureReason(plan: NativeServicePlan, failures: number): string {
  if (plan.readiness?.kind === "port") {
    return `nothing listening on port ${plan.readiness.port} (${failures} consecutive probes)`;
  }
  if (plan.readiness?.kind === "command") {
    return `healthCheck.command never exited 0: ${plan.readiness.command.join(" ")} (${failures} consecutive probes)`;
  }
  if (plan.healthUrl) {
    const path = new URL(plan.healthUrl).pathname;
    return `GET ${path} failed ${failures} consecutive probes`;
  }
  return `nothing listening on port ${plan.port} (${failures} consecutive probes)`;
}
