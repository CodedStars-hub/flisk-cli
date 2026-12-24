import type { CheckResult } from "../types/index.js";
/** The oldest Node.js that runs the CLI. `cli/bin/flisk.js` repeats it, because it runs before any other file loads. */
export declare const NODE_FLOOR_LABEL = "20.9";
/** Returns whether a Node version is below the CLI's minimum. */
export declare function nodeTooOld(version: string): boolean;
/**
 * Warns when the CLI runs on a Node.js line that no longer gets security fixes (docs/design/adr-node-20.md).
 * It never blocks readiness, because everything works there; `--strict` escalates it to a failure.
 */
export declare function checkNodeVersion(options?: {
    version?: string;
    strict?: boolean;
}): CheckResult;
