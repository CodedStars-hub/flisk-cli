import type { CheckResult } from "../types/index.js";
import type { ExecAsync } from "./exec-async.js";
/** Failures are shown before passing statuses, with a 5432 conflict first. */
export declare function orderDoctorResults(results: CheckResult[]): CheckResult[];
export declare function getDoctorOutcomeMessage(inProject: boolean, allPassed: boolean, warningCount?: number): string;
/**
 * The final line of a human doctor run: ✓ for a clean pass, ✗ for a failure, and a yellow ⚠ for a pass with
 * warnings, so warnings never turn the verdict red or green (#126).
 */
export declare function doctorVerdictLine(inProject: boolean, allPassed: boolean, warningCount?: number): string;
/** How many checks of a run are non-blocking warnings (skipped checks are not warnings). */
export declare function countDoctorWarnings(results: readonly CheckResult[]): number;
export type DoctorCheckFn = ((exec?: ExecAsync) => CheckResult | Promise<CheckResult>) & {
    requiresContainerRuntime?: boolean;
    checkName?: string;
    /** Display name used by progress output; resolved per check when not set explicitly. */
    progressName?: string;
};
/** Human name for a check function's JS name: `checkDockerVersions` becomes `Docker Versions`. */
export declare function prettyCheckFunctionName(fnName: string | undefined): string | undefined;
/** The name progress output and skip messages use for a check before its result is known. */
export declare function doctorCheckName(check: DoctorCheckFn): string;
/** Attaches the display name progress output and skip messages should use for a check. */
export declare function namedCheck(checkName: string, check: () => CheckResult | Promise<CheckResult>): DoctorCheckFn;
/** Per-check lifecycle events; a stuck check is the one that started but never finished. */
export interface DoctorCheckProgress {
    onCheckStart?: (check: DoctorCheckFn) => void;
    onCheckFinish?: (check: DoctorCheckFn, result?: CheckResult) => void;
}
export declare const CONTAINER_CHECK_NAMES_MAP: Record<string, string>;
export declare const CONTAINER_DEPENDENT_CHECK_NAMES: Set<string>;
export declare function isContainerDependentCheck(check: DoctorCheckFn): boolean;
export declare function requiresContainerRuntime(checkName: string, check: () => CheckResult | Promise<CheckResult>): DoctorCheckFn;
export declare function runChecks(checks: DoctorCheckFn[], options?: {
    all?: boolean;
    containerRuntimeFailed?: boolean;
} & DoctorCheckProgress): Promise<CheckResult[]>;
export declare function formatDoctorSummary(results: CheckResult[]): string;
