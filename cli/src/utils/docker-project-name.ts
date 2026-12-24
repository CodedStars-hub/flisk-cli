// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { readProjectConfig } from "../generator/project-config.js";
import { projectNameAt } from "./project-registry.js";

/**
 * The name this checkout's Docker objects carry: `FLISK_PROJECT_NAME` or `.flisk/project.local.json` before the tracked
 * project.json, as the engine and the ownership check of `--purge` read it. The tracked name alone can be another checkout's,
 * and whatever is deleted under it is theirs. Throws, with the reason, when project.json cannot be read.
 */
export function dockerProjectName(projectRoot: string): string {
  return projectNameAt(projectRoot) ?? readProjectConfig(projectRoot).project.name.toLowerCase();
}
