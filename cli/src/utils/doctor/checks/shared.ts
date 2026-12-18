// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT

import { readProjectNameOrUndefined } from "../../project-reader.js";
import { createDoctorSourceScan } from "../source-scan.js";

/** Filesystem and source-scan helpers shared by the doctor check modules. */

export const EXEC_TIMEOUT_MS = 10_000;
export {
  HEALTH_SOURCE_EXTENSIONS,
  SKIPPED_DIRS,
  SOURCE_EXTENSIONS,
  TEST_DIRECTORY_SEGMENTS,
  TEST_FILE,
} from "../source-scan.js";
export const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*|<!--|#)/;

export function projectName(projectRoot: string): string | undefined {
  return readProjectNameOrUndefined(projectRoot);
}

/** Reads one file with a throwaway scan; checks that run together should share a scan instead (see `source-scan.ts`). */
export function readText(path: string): string | undefined {
  return createDoctorSourceScan().readText(path);
}

/** Lists source files with a throwaway scan; checks that run together should share a scan instead. */
export function listSourceFiles(dir: string): string[] {
  return createDoctorSourceScan().listSourceFiles(dir);
}
