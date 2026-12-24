// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { clearMigratorOutputs } from "../migrator-output.js";
import { removeNativeContainers } from "../native-container.js";
import { bootTimeMs, type ProcessStartTimeReader, processStartTime } from "../process-identity.js";
import {
  DEFAULT_READY_TIMEOUT_MS,
  isChildRunning,
  isProcessAlive,
  notReadyReason,
  sleep,
  waitForServiceReady,
} from "./ready.js";
import {
  isQuietAfterStartupError,
  STARTUP_ERROR_QUIET_MS,
  STARTUP_ERROR_REASON,
} from "./startup-error.js";
import { nativeControlDir, nativeRunStatePath, readNativeRunState } from "./state.js";
import type { RunningService } from "./types.js";

/**
 * Steering a native run: how a service.json command line becomes a process, how a process group is signalled
 * and stopped, how `flisk down` ends a run another process supervises, and the file-based channel through
 * which `flisk restart` asks the supervisor to restart one service. All of it is safe to call from a process
 * other than the supervising `flisk up`.
 */

/** How long a stopped process gets after SIGTERM before SIGKILL. */
export const STOP_TIMEOUT_MS = 5_000;

/**
 * How a service.json `command` line is run: the platform shell, invoked the way Node's `shell: true` does it (`/bin/sh -c`,
 * or `%ComSpec% /d /s /c "<line>"` on Windows), spelled out so the call does not hand an opaque flag to spawn.
 */
export function shellInvocation(
  command: string,
  platform: NodeJS.Platform = process.platform,
  comSpec: string | undefined = process.env.ComSpec,
): { file: string; args: string[]; windowsVerbatimArguments: boolean } {
  if (platform === "win32") {
    return {
      file: comSpec || "cmd.exe",
      args: ["/d", "/s", "/c", `"${command}"`],
      windowsVerbatimArguments: true,
    };
  }
  return { file: "/bin/sh", args: ["-c", command], windowsVerbatimArguments: false };
}

/** Ends a process and every process it started, with `taskkill /T /F`: Windows has no process groups to signal. */
function killWindowsTree(pid: number): void {
  // S4036: taskkill.exe ships in System32, so resolve it at a fixed, system-owned path instead of a PATH search.
  const taskkill = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
  try {
    execFileSync(taskkill, ["/pid", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
  } catch {
    // Already gone.
  }
}

/**
 * Signals a service's whole process group (the shell and what it started), falling back to the process alone. On Windows a
 * kill reaches only the shell (cmd.exe) and leaves the service it started running, so the whole process tree is ended instead.
 */
export function signalGroup(
  pid: number,
  signal: NodeJS.Signals,
  platform: NodeJS.Platform = process.platform,
  killTree: (pid: number) => void = killWindowsTree,
): void {
  if (platform === "win32") {
    killTree(pid);
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // Already gone.
    }
  }
}

/**
 * True while the process runs. A zombie (exited, not yet reaped by its parent) counts as gone: its services are stopped and
 * nothing is left to signal. `kill(pid, 0)` still succeeds for a zombie, so its state is read as well: from /proc on Linux,
 * from `ps` where there is no /proc (macOS). A state that cannot be read counts as running.
 */
export function isLiveProcess(pid: number): boolean {
  if (!isProcessAlive(pid)) return false;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    // The state follows the command name, which is wrapped in parentheses and may contain spaces.
    const state = stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3);
    return state !== "Z" && state !== "X";
  } catch {
    if (process.platform === "win32") return true;
  }
  try {
    const state = execFileSync("/bin/ps", ["-o", "stat=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return !state.startsWith("Z");
  } catch {
    // ps exits 1 when the process went away in the meantime.
    return isProcessAlive(pid);
  }
}

/**
 * Waits until `isLive` reports the process gone. A service is waited on until the kernel has reaped it (`isProcessAlive`), so
 * nothing is still present under its pid when the stop returns. A supervisor that is not our child may stay a zombie, so
 * `terminateSupervisorProcess` passes `isLiveProcess`, which counts a zombie as gone.
 */
async function waitForExit(
  pid: number,
  timeoutMs: number,
  isLive: (pid: number) => boolean = isProcessAlive,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isLive(pid)) return true;
    await sleep(100);
  }
  return !isLive(pid);
}

/** SIGTERM to the process group, SIGKILL after the timeout. */
export async function stopProcessGroup(
  pid: number,
  timeoutMs = STOP_TIMEOUT_MS,
  canSignal: () => Promise<boolean> = async () => true,
): Promise<void> {
  if (!(await canSignal())) return;
  signalGroup(pid, "SIGTERM");
  if (!(await waitForExit(pid, timeoutMs)) && (await canSignal())) signalGroup(pid, "SIGKILL");
}

/** What `stopNativeRun` uses to look at and stop processes; tests pass a fake process table. */
export interface NativeStopDeps {
  isAlive: (pid: number) => boolean;
  startTimeOf: ProcessStartTimeReader;
  bootTimeMs: () => number;
  /** SIGTERM to the supervising `flisk up`, then wait for it to stop its services. Resolves true when it exited in time. */
  terminateSupervisor: (pid: number, timeoutMs: number) => Promise<boolean>;
  /** SIGKILL to a supervising `flisk up` that is still alive after `terminateSupervisor`. */
  killSupervisor: (pid: number) => void;
  /** SIGTERM, then SIGKILL, to a service's process group (its process tree on Windows). */
  stopGroup: (pid: number, startTime: string) => Promise<void>;
}

/**
 * Asks the supervising `flisk up` to stop, then waits for it to be gone. On POSIX that is a SIGTERM, which the supervisor
 * answers by stopping its services in order. Windows has no such signal: `process.kill` ends the process at once, and with it
 * the shells (cmd.exe) of its services, whose pipes close, but not the processes those shells started, which then run on with
 * no parent to find them by. So on Windows the supervisor's whole process tree is ended, services included.
 */
export async function terminateSupervisorProcess(
  pid: number,
  timeoutMs: number,
  platform: NodeJS.Platform = process.platform,
  killTree: (pid: number) => void = killWindowsTree,
): Promise<boolean> {
  if (platform === "win32") {
    killTree(pid);
  } else {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Gone between the check and the signal.
    }
  }
  return waitForExit(pid, timeoutMs, isLiveProcess);
}

/** SIGKILL to a supervisor that did not exit on SIGTERM; its services are stopped by the caller, not by it. */
function killSupervisorProcess(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Gone between the check and the signal.
  }
}

const defaultStopDeps: NativeStopDeps = {
  isAlive: isLiveProcess,
  startTimeOf: (pid) => processStartTime(pid),
  bootTimeMs,
  terminateSupervisor: (pid, timeoutMs) => terminateSupervisorProcess(pid, timeoutMs),
  killSupervisor: killSupervisorProcess,
  stopGroup: (pid, startTime) =>
    stopProcessGroup(pid, STOP_TIMEOUT_MS, async () => (await processStartTime(pid)) === startTime),
};

export interface NativeStopResult {
  wasRunning: boolean;
  services: string[];
  supervisorPid?: number;
  /** The record named only processes that are gone or are no longer Flisk's (a reboot, or pids reused since): nothing was signalled. */
  stale?: boolean;
  /** Live processes on record that could not be proven to be Flisk's (a run.json from before start times were saved): not signalled. */
  unverified?: Array<{ name: string; pid: number }>;
  /** The supervising `flisk up` was still alive after SIGKILL: no service is signalled (`services` is empty) and the run record is kept. */
  supervisorSurvived?: boolean;
}

/**
 * Stops the native run recorded for this project: asks the supervising `flisk up` to stop its services, then stops any service
 * process still alive (a supervisor killed with SIGKILL cannot stop them itself). Returns the services that were stopped.
 *
 * A pid is signalled only while it still has the start time recorded when Flisk started it. After a reboot, a power loss or a
 * `kill -9` the record outlives its processes and the OS gives their pids to unrelated ones, which must never be killed (#3960).
 */
export async function stopNativeRun(
  projectRoot: string,
  options: { timeoutMs?: number; deps?: Partial<NativeStopDeps> } = {},
): Promise<NativeStopResult> {
  const state = readNativeRunState(projectRoot);
  if (!state) return { wasRunning: false, services: [] };
  const deps = { ...defaultStopDeps, ...options.deps };
  const timeoutMs = options.timeoutMs ?? STOP_TIMEOUT_MS * 2;
  const forget = () => {
    // A `docker run` killed before it passed the stop on leaves its container running; containers are found by name, not pid.
    if (Object.values(state.services).some((service) => service.container)) {
      removeNativeContainers(projectRoot);
    }
    rmSync(nativeRunStatePath(projectRoot), { force: true });
    clearMigratorOutputs(projectRoot);
  };

  // Every process of a run recorded before the last boot is gone, whatever now holds its pids.
  const startedAt = Date.parse(state.startedAt);
  if (Number.isFinite(startedAt) && startedAt < deps.bootTimeMs()) {
    forget();
    return { wasRunning: false, stale: true, services: [] };
  }

  const unverified: Array<{ name: string; pid: number }> = [];
  let ours = 0;
  let reused = 0;
  /** True only for a live pid whose start time still equals the one recorded when Flisk started it. */
  const isOurs = async (name: string, pid: number, recorded: string | undefined) => {
    if (!deps.isAlive(pid)) return false;
    if (recorded === undefined) {
      unverified.push({ name, pid });
      return false;
    }
    const current = await deps.startTimeOf(pid);
    if (current === undefined) {
      unverified.push({ name, pid });
      return false;
    }
    if (current !== undefined && current === recorded) {
      ours += 1;
      return true;
    }
    reused += 1;
    return false;
  };

  // Identify the services before asking the supervisor to stop them, so the result also includes those it stops itself.
  const checks = await Promise.all(
    Object.entries(state.services).map(async ([name, service]) =>
      service.pid !== undefined && (await isOurs(name, service.pid, service.startTime))
        ? { name, pid: service.pid, startTime: service.startTime as string }
        : undefined,
    ),
  );
  let supervisorSurvived = false;
  if (state.pid !== process.pid && (await isOurs("flisk up", state.pid, state.pidStartTime))) {
    const exited = await deps.terminateSupervisor(state.pid, timeoutMs);
    // A supervisor that ignored SIGTERM is killed, after its identity is checked again, so the stop cannot hit a reused pid.
    if (
      !exited &&
      deps.isAlive(state.pid) &&
      (await deps.startTimeOf(state.pid)) === state.pidStartTime
    ) {
      deps.killSupervisor(state.pid);
      const deadline = Date.now() + timeoutMs;
      while (deps.isAlive(state.pid) && Date.now() < deadline) await sleep(100);
      supervisorSurvived = deps.isAlive(state.pid);
    }
  }
  // A supervisor that survived SIGKILL still owns its services and may restart them, so nothing is signalled and the record is kept.
  if (supervisorSurvived) {
    return {
      wasRunning: ours > 0,
      services: [],
      supervisorPid: state.pid,
      ...(unverified.length > 0 ? { unverified } : {}),
      supervisorSurvived: true,
    };
  }
  // The supervisor already stopped dependents first when it could; what is left has no order on record, so stop it together.
  await Promise.all(
    checks.map(async (service) => {
      if (
        service &&
        deps.isAlive(service.pid) &&
        (await deps.startTimeOf(service.pid)) === service.startTime
      ) {
        await deps.stopGroup(service.pid, service.startTime);
      }
    }),
  );
  // A supervisor that survived SIGKILL keeps its record, so a later `down` can try again.
  if (!supervisorSurvived) forget();
  if (ours === 0 && reused > 0 && unverified.length === 0) {
    return { wasRunning: false, stale: true, services: [] };
  }
  return {
    wasRunning: ours > 0,
    services: checks.filter((service) => service !== undefined).map((service) => service.name),
    supervisorPid: state.pid,
    ...(unverified.length > 0 ? { unverified } : {}),
    ...(supervisorSurvived ? { supervisorSurvived: true } : {}),
  };
}

export interface NativeRestartResult {
  /** `restarting`: accepted, not decided yet. */
  state: "restarting" | "ready" | "failed" | "timeout";
  pid?: number;
  reason?: string;
  /** Epoch ms before which log lines belong to an earlier start (set with a failure, for its log tail). */
  logsSince?: number;
}

/**
 * Asks the `flisk up` that supervises this project's local processes to restart one service, and waits for the outcome:
 * `ready`, `failed`, `timeout` (the service is still starting when `waitMs` passes), or `not-running` (no supervisor).
 * `waitMs: 0` returns as soon as the supervisor has accepted the request (`restarting`).
 */
export async function requestNativeRestart(
  projectRoot: string,
  service: string,
  options: { waitMs: number },
): Promise<NativeRestartResult | { state: "not-running"; reason: string }> {
  const run = readNativeRunState(projectRoot);
  if (!run || !isProcessAlive(run.pid)) {
    return { state: "not-running", reason: "no local processes of this project are running" };
  }
  const id = `${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  const dir = nativeControlDir(projectRoot);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, `${id}.req.json`), JSON.stringify({ id, service }));
  const resultPath = join(dir, `${id}.res.json`);
  // Accepting a request takes a poll interval; deciding it takes the readiness check, which has its own timeout.
  const deadline = Date.now() + Math.max(options.waitMs, 0) + 5_000;
  let last: NativeRestartResult | undefined;
  try {
    while (Date.now() < deadline) {
      try {
        last = JSON.parse(readFileSync(resultPath, "utf-8")) as NativeRestartResult;
      } catch {
        last = undefined;
      }
      if (last && (last.state !== "restarting" || options.waitMs === 0)) return last;
      if (last && Date.now() >= deadline - 5_000) {
        return { state: "timeout", reason: "still starting when the wait ended" };
      }
      await sleep(100);
    }
    if (last) return { state: "timeout", reason: "still starting when the wait ended" };
    return {
      state: "failed",
      reason:
        "the supervisor did not answer; it may be busy or not a version that supports restart",
    };
  } finally {
    rmSync(join(dir, `${id}.req.json`), { force: true });
    rmSync(resultPath, { force: true });
  }
}

const CONTROL_POLL_MS = 250;

/** Writes the restart outcome the requester is polling for; a write failure means the requester times out. */
export function writeRestartResult(
  projectRoot: string,
  id: string,
  result: NativeRestartResult,
): void {
  try {
    const dir = nativeControlDir(projectRoot);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, `${id}.res.json`), JSON.stringify(result));
  } catch {
    // The requester times out and reports it; the restart itself still ran.
  }
}

/** One sweep of the control directory: every well-formed `*.req.json` becomes one onRequest call. */
function pollRestartRequests(
  dir: string,
  isStopping: () => boolean,
  onRequest: (service: string, id: string) => void,
): void {
  if (isStopping()) return;
  let files: string[];
  try {
    files = readdirSync(dir).filter((file) => file.endsWith(".req.json"));
  } catch {
    return;
  }
  for (const file of files) {
    const path = join(dir, file);
    let request: { id?: unknown; service?: unknown };
    try {
      request = JSON.parse(readFileSync(path, "utf-8"));
    } catch {
      continue;
    }
    rmSync(path, { force: true });
    if (typeof request.id !== "string" || typeof request.service !== "string") continue;
    onRequest(request.service, request.id);
  }
}

/** Looks for restart requests from `flisk restart` (a separate process) a few times a second while the run is up. */
export function watchRestartRequests(
  dir: string,
  isStopping: () => boolean,
  onRequest: (service: string, id: string) => void,
): NodeJS.Timeout {
  const timer = setInterval(() => pollRestartRequests(dir, isStopping, onRequest), CONTROL_POLL_MS);
  timer.unref();
  return timer;
}

/**
 * The slice of the supervisor that `restartSupervisedService` drives. The supervisor implements it over its
 * private state; keeping the restart flow here means the supervisor-side answer sits beside
 * `requestNativeRestart`, which speaks the other half of the same file protocol.
 */
export interface SupervisorRestartHost {
  projectRoot: string;
  serviceNamed: (name: string) => RunningService | undefined;
  isStopping: () => boolean;
  stopTimeoutMs?: number;
  readyTimeoutMs?: number;
  /** Silence after a startup-error line that fails the wait. Defaults to STARTUP_ERROR_QUIET_MS. */
  startupErrorQuietMs?: number;
  /** Reloads the service's plan and binds its late values; returns why the previous plan was kept, if it was. */
  refreshPlan: (service: RunningService) => string | undefined;
  spawn: (service: RunningService) => void;
  saveState: () => void;
  note: (service: string, message: string) => void;
  /** Called after a service reports ready again so waiting dependents start. */
  resumed: (name: string) => void;
  /** Starts the periodic re-probe of a service that is ready again (#4692). */
  reprobe?: (service: RunningService) => void;
}

/**
 * Stops one service and starts it again from its current plan, then waits for its readiness check. Only this service is
 * touched; dependents keep running and are started again by the usual rules if they exit while it is down. The result is
 * written for the requester: `ready`, `failed` (it exited before it was ready), or `timeout`.
 */
export async function restartSupervisedService(
  host: SupervisorRestartHost,
  name: string,
  id: string,
): Promise<NativeRestartResult> {
  const finish = (result: NativeRestartResult): NativeRestartResult => {
    writeRestartResult(host.projectRoot, id, result);
    return result;
  };
  const service = host.serviceNamed(name);
  if (!service) {
    return finish({ state: "failed", reason: `"${name}" is not part of this run` });
  }
  if (service.plan.container) {
    return finish({
      state: "failed",
      reason: `"${name}" runs as a container (docker run); restart the whole run with up and force`,
    });
  }
  if (service.restarting) {
    return finish({ state: "failed", reason: `"${name}" is already being restarted` });
  }
  service.restarting = true;
  writeRestartResult(host.projectRoot, id, { state: "restarting" });
  const startedAt = Date.now() - 1000;
  try {
    if (service.restartTimer) clearTimeout(service.restartTimer);
    service.restartTimer = undefined;
    const pid = service.child?.pid;
    if (pid && isChildRunning(service.child)) {
      await stopProcessGroup(pid, host.stopTimeoutMs);
    }
    // The fresh plan carries planning-time placeholders for values a migrator produced; bind them now.
    const kept = host.refreshPlan(service);
    if (kept !== undefined) {
      // The refreshed plan cannot be bound (an output that vanished): the kept note is true and the spawn
      // below uses the plan the run started with, not the half-bound refresh.
      host.note(name, `restart kept the previous plan: ${kept}`);
    }
    service.isReady = false;
    service.gaveUp = false;
    service.quickCrashes = 0;
    service.restartTimestamps = [];
    service.crashLooping = false;
    service.lastRestartAt = undefined;
    service.waitingFor = undefined;
    host.note(name, "restarting (requested)");
    host.spawn(service);
  } finally {
    // From here the normal exit handling applies again: a process that dies is retried by the usual policy.
    service.restarting = false;
  }
  const quietError = () =>
    isQuietAfterStartupError(service, host.startupErrorQuietMs ?? STARTUP_ERROR_QUIET_MS);
  let lastFailedStatus: number | undefined;
  const ready = service.plan.job
    ? (await service.exited) === 0 && !host.isStopping()
    : await waitForServiceReady(service.plan, {
        isAlive: () => !host.isStopping() && isChildRunning(service.child) && !quietError(),
        timeoutMs: host.readyTimeoutMs,
        onFailedStatus: (status) => {
          lastFailedStatus = status;
        },
      });
  if (ready) {
    service.isReady = true;
    host.saveState();
    host.note(name, "ready again");
    host.reprobe?.(service);
    host.resumed(name);
    return finish({ state: "ready", pid: service.child?.pid });
  }
  const exited = !isChildRunning(service.child);
  return finish({
    state: exited || quietError() ? "failed" : "timeout",
    reason: exited
      ? service.plan.job
        ? "the job did not exit 0"
        : "exited before it was ready"
      : quietError()
        ? STARTUP_ERROR_REASON
        : `not ready after ${Math.round((host.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS) / 1000)}s (${notReadyReason(service.plan, lastFailedStatus)})`,
    logsSince: startedAt,
  });
}
