/** Runs doctor checks, skips container checks once the runtime failed, and orders and summarises results. */
import chalk from "chalk";
import type { CheckResult } from "../types/index.js";
import { CONTAINER_RUNTIME_CHECK } from "./constants.js";
import { skippedCheck } from "./doctor-check-result.js";
import { timeDoctorCheck } from "./doctor-report.js";
import type { ExecAsync } from "./exec-async.js";

/** Failures are shown before passing statuses, with a 5432 conflict first. */
export function orderDoctorResults(results: CheckResult[]): CheckResult[] {
  const failures = results.filter(
    (result) => result.didPass === false && !result.isSkipped && !result.isWarning,
  );
  const remaining = results.filter(
    (result) => result.didPass === true || Boolean(result.isSkipped) || Boolean(result.isWarning),
  );
  failures.sort((left, right) => {
    const rank = (result: CheckResult) => {
      if (result.name === "Host Ports" && /\b5432\b/.test(result.message)) return 0;
      if (result.name === "Host Ports") return 1;
      if (result.name === "Ingress Ports") return 2;
      return 3;
    };
    return rank(left) - rank(right);
  });
  return [...failures, ...remaining];
}

export function getDoctorOutcomeMessage(
  inProject: boolean,
  allPassed: boolean,
  warningCount = 0,
): string {
  if (!allPassed) return "Doctor failed. Fix the items above, then run: flisk doctor";
  // A warning never blocks, but a bare "Doctor passed" under a list of commands reads as a contradiction (#126).
  const passed =
    warningCount > 0
      ? `Doctor passed with ${warningCount} warning${warningCount === 1 ? "" : "s"}`
      : "Doctor passed";
  return `${passed}. Next: ${inProject ? "flisk up" : "flisk project example"}`;
}

/**
 * The final line of a human doctor run: ✓ for a clean pass, ✗ for a failure, and a yellow ⚠ for a pass with
 * warnings, so warnings never turn the verdict red or green (#126).
 */
export function doctorVerdictLine(
  inProject: boolean,
  allPassed: boolean,
  warningCount = 0,
): string {
  const outcome = getDoctorOutcomeMessage(inProject, allPassed, warningCount);
  if (!allPassed) return `${chalk.red(chalk.bold("✗"))} ${outcome}`;
  if (warningCount > 0) return `${chalk.yellow(chalk.bold("⚠"))} ${chalk.yellow(outcome)}`;
  return `${chalk.green(chalk.bold("✓"))} ${outcome}`;
}

/** How many checks of a run are non-blocking warnings (skipped checks are not warnings). */
export function countDoctorWarnings(results: readonly CheckResult[]): number {
  return results.filter(
    (result) => result.isWarning && !result.isSkipped && result.didPass !== null,
  ).length;
}

export type DoctorCheckFn = ((exec?: ExecAsync) => CheckResult | Promise<CheckResult>) & {
  requiresContainerRuntime?: boolean;
  checkName?: string;
  /** Display name used by progress output; resolved per check when not set explicitly. */
  progressName?: string;
};

/** Human name for a check function's JS name: `checkDockerVersions` becomes `Docker Versions`. */
export function prettyCheckFunctionName(fnName: string | undefined): string | undefined {
  if (!fnName) return undefined;
  const stripped = fnName.replace(/^check/, "");
  if (!stripped || !/^[A-Z]/.test(stripped)) return undefined;
  return stripped.replace(/([a-z0-9])([A-Z])/g, "$1 $2");
}

/** The name progress output and skip messages use for a check before its result is known. */
export function doctorCheckName(check: DoctorCheckFn): string {
  if (check.progressName) return check.progressName;
  if (check.checkName) return check.checkName;
  const mapped = check.name ? CONTAINER_CHECK_NAMES_MAP[check.name] : undefined;
  if (mapped) return mapped;
  return prettyCheckFunctionName(check.name) ?? "Doctor check";
}

/** Attaches the display name progress output and skip messages should use for a check. */
export function namedCheck(
  checkName: string,
  check: () => CheckResult | Promise<CheckResult>,
): DoctorCheckFn {
  const wrapped: DoctorCheckFn = () => check();
  wrapped.checkName = checkName;
  return wrapped;
}

/** Per-check lifecycle events; a stuck check is the one that started but never finished. */
export interface DoctorCheckProgress {
  onCheckStart?: (check: DoctorCheckFn) => void;
  onCheckFinish?: (check: DoctorCheckFn, result?: CheckResult) => void;
}

export const CONTAINER_CHECK_NAMES_MAP: Record<string, string> = {
  checkDockerOperatingSystem: "Docker OS",
  checkDockerCompose: "Docker Compose",
  checkDockerVersions: "Docker Versions",
  checkDockerNetworkCapacity: "Docker Network Pool",
  checkContainerResourceHealth: "Container Resource Health",
  checkCrashLoopingContainers: "Crash-looping containers",
  checkTiltResourceHealth: "Tilt Resources",
  checkServiceHealth: "Service Health",
  checkServiceSmoke: "Service Smoke",
  checkAdvertisedEndpoints: "Advertised Endpoints",
  checkDockerBuildCache: "Docker Build Cache",
  checkDockerFileSharing: "Docker File Sharing",
};

export const CONTAINER_DEPENDENT_CHECK_NAMES = new Set([
  "Docker OS",
  "Docker Compose",
  "Docker Versions",
  "Docker Network Pool",
  "Compose event watchers",
  "Container Resource Health",
  "Crash-looping containers",
  "Tilt Resources",
  "Service Health",
  "Service Smoke",
  "Advertised Endpoints",
  "Docker Build Cache",
  "Colima Disk",
  "Docker File Sharing",
  ...Object.keys(CONTAINER_CHECK_NAMES_MAP),
]);

export function isContainerDependentCheck(check: DoctorCheckFn): boolean {
  if (check.requiresContainerRuntime) return true;
  if (check.checkName && CONTAINER_DEPENDENT_CHECK_NAMES.has(check.checkName)) return true;
  if (check.name && CONTAINER_DEPENDENT_CHECK_NAMES.has(check.name)) return true;
  return false;
}

export function requiresContainerRuntime(
  checkName: string,
  check: () => CheckResult | Promise<CheckResult>,
): DoctorCheckFn {
  const wrapped: DoctorCheckFn = () => check();
  wrapped.requiresContainerRuntime = true;
  wrapped.checkName = checkName;
  return wrapped;
}

/** The synthetic result used when a container-dependent check cannot run because Docker is down. */
function skippedContainerCheck(check: DoctorCheckFn): CheckResult {
  let checkName = check.checkName;
  if (checkName === undefined) {
    const mappedName = check.name ? CONTAINER_CHECK_NAMES_MAP[check.name] : undefined;
    if (mappedName) {
      checkName = mappedName;
    } else if (check.name && check.name !== "check" && check.name !== "fn") {
      checkName = check.name;
    } else {
      checkName = "Container check";
    }
  }
  return skippedCheck(checkName, `Docker not running - skipped ${checkName} check`);
}

type SettledCheck = PromiseSettledResult<CheckResult>;

function recordSettled(
  settled: SettledCheck[],
  indices: number[],
  slots: Array<SettledCheck | undefined>,
): void {
  settled.forEach((result, position) => {
    slots[indices[position]] = result;
  });
}

export async function runChecks(
  checks: DoctorCheckFn[],
  options: { all?: boolean; containerRuntimeFailed?: boolean } & DoctorCheckProgress = {},
): Promise<CheckResult[]> {
  const runtimeFailedAtStart = Boolean(options.containerRuntimeFailed);
  // Progress fires as each check settles, not after allSettled: a check that never finishes must
  // stay visibly pending instead of stalling the run silently.
  const runOne = (check: DoctorCheckFn) => {
    options.onCheckStart?.(check);
    return timeDoctorCheck(check).then(
      (result) => {
        options.onCheckFinish?.(check, result);
        return result;
      },
      (reason: unknown) => {
        options.onCheckFinish?.(check);
        throw reason;
      },
    );
  };

  // Stopping at the first failure is inherently ordered: later checks must not even start, so
  // keep this path sequential (plain `flisk doctor`).
  if (!options.all) {
    const results: CheckResult[] = [];
    let containerRuntimeFailed = runtimeFailedAtStart;
    for (const check of checks) {
      if (containerRuntimeFailed && isContainerDependentCheck(check)) {
        results.push(skippedContainerCheck(check));
        continue;
      }
      const result = await runOne(check);
      results.push(result);
      if (result.name === CONTAINER_RUNTIME_CHECK && result.didPass === false) {
        containerRuntimeFailed = true;
      }
      if (result.didPass === false && !result.isSkipped && !result.isWarning) break;
    }
    return results;
  }

  // `--all` runs every check, so checks that do not need the container-runtime result can start
  // together. A check that needs Docker is deferred until the runtime result is known, unless it
  // sits before the runtime check (where the sequential version ran it before learning the result)
  // or Docker was already known to be down. Results are written back by original index, so output
  // order is unchanged regardless of which probe settles first.
  const slots: Array<SettledCheck | undefined> = new Array(checks.length);
  const independent: number[] = [];
  const dependent: number[] = [];
  checks.forEach((check, index) => {
    (isContainerDependentCheck(check) ? dependent : independent).push(index);
  });

  recordSettled(
    await Promise.allSettled(independent.map((index) => runOne(checks[index]))),
    independent,
    slots,
  );

  const runtimeIndex = independent.find(
    (index) =>
      slots[index]?.status === "fulfilled" && slots[index].value.name === CONTAINER_RUNTIME_CHECK,
  );
  const runtimeFailed =
    runtimeFailedAtStart ||
    (runtimeIndex !== undefined &&
      slots[runtimeIndex]?.status === "fulfilled" &&
      slots[runtimeIndex].value.didPass === false);
  const runnableDependent = dependent.filter(
    (index) =>
      !runtimeFailedAtStart &&
      (runtimeIndex === undefined || index < runtimeIndex || !runtimeFailed),
  );

  recordSettled(
    await Promise.allSettled(runnableDependent.map((index) => runOne(checks[index]))),
    runnableDependent,
    slots,
  );

  return checks.map((check, index) => {
    const settled = slots[index];
    // A rejected probe is still a failure, not a silent omission: rethrow it in check order.
    if (settled === undefined) return skippedContainerCheck(check);
    if (settled.status === "fulfilled") return settled.value;
    throw settled.reason;
  });
}

export function formatDoctorSummary(results: CheckResult[]): string {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let warned = 0;
  for (const result of results) {
    if (result.isSkipped || result.didPass === null) {
      skipped++;
    } else if (result.isWarning) {
      warned++;
    } else if (result.didPass) {
      passed++;
    } else {
      failed++;
    }
  }
  if (warned > 0) {
    return `${passed} passed, ${warned} warned, ${failed} failed, ${skipped} skipped`;
  }
  return `${passed} passed, ${failed} failed, ${skipped} skipped`;
}
