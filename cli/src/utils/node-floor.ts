// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import type { CheckResult } from "../types/index.js";

/** The oldest Node.js that runs the CLI. `cli/bin/flisk.js` repeats it, because it runs before any other file loads. */
export const NODE_FLOOR_LABEL = "20.9";
const [FLOOR_MAJOR = 0, FLOOR_MINOR = 0] = NODE_FLOOR_LABEL.split(".").map(Number);

/** The oldest Node.js line that still gets security fixes from its makers. */
const OLDEST_MAINTAINED_MAJOR = 22;

/** Returns whether a Node version is below the CLI's minimum. */
export function nodeTooOld(version: string): boolean {
  const [major = 0, minor = 0] = String(version)
    .split(".")
    .map((part) => Number.parseInt(part, 10));
  return (
    !Number.isFinite(major) ||
    !Number.isFinite(minor) ||
    major < FLOOR_MAJOR ||
    (major === FLOOR_MAJOR && minor < FLOOR_MINOR)
  );
}

/**
 * Warns when the CLI runs on a Node.js line that no longer gets security fixes (docs/design/adr-node-20.md).
 * It never blocks readiness, because everything works there; `--strict` escalates it to a failure.
 */
export function checkNodeVersion(
  options: { version?: string; strict?: boolean } = {},
): CheckResult {
  const version = options.version ?? process.versions.node;
  if (Number.parseInt(version, 10) >= OLDEST_MAINTAINED_MAJOR) {
    return { name: "Node.js", didPass: true, message: `Node.js ${version}` };
  }
  const result: CheckResult = {
    name: "Node.js",
    didPass: false,
    message: `Node.js ${version} works with Flisk but no longer gets security fixes`,
    fix: `Install Node.js ${OLDEST_MAINTAINED_MAJOR} or newer: https://nodejs.org/\n  Verify: node --version`,
  };
  if (!options.strict) result.isWarning = true;
  return result;
}
