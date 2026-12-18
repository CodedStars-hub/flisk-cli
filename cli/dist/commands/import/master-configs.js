// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { isTiltfileOrchestration, readProjectConfig } from "../../generator/project-config.js";
import { generateMasterConfigs } from "../../generator/template-engine.js";
import { PROJECT_JSON } from "../../utils/constants.js";
/**
 * Generates `.flisk/.flisk-out/` master configs and runtime template assets after a
 * non-dry-run Compose import so `flisk project --check`, `flisk config verify`, and
 * `flisk doctor` pass immediately without requiring a separate `flisk project` run (#537).
 */
export async function generateImportedMasterConfigs(dir, options = {}) {
    if (options.dryRun)
        return false;
    const projectRoot = resolve(dir);
    if (!existsSync(join(projectRoot, ".flisk", PROJECT_JSON)))
        return false;
    try {
        readProjectConfig(projectRoot);
    }
    catch {
        // Partial fixtures in unit tests or malformed pre-existing files cannot drive generation.
        return false;
    }
    if (isTiltfileOrchestration(projectRoot))
        return false;
    await generateMasterConfigs(projectRoot, { quiet: true });
    if (!options.quiet) {
        console.log("flisk import: generated master configs (.flisk/.flisk-out)");
    }
    return true;
}
