// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PROJECT_ENV_FILE_VAR } from "../env-selection.js";
import { parseEnv } from "../env-validator.js";
import { generateEntries } from "../generated-secrets.js";
import { isPlainObject } from "../is-plain-object.js";
import { findProjectRoot } from "../paths.js";
import { discoverResourcesFromRoot } from "../services.js";
import { filePath } from "./shared.js";
const UNRESOLVED_VAR_PATTERN = /\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:-|-)([^}]*))?\}/g;
const CHECKED_MANIFEST_KEYS = new Set(["image", "command", "args"]);
const CHECKED_CONTAINER_KEYS = new Set(["command", "entrypoint"]);
function readProjectEnvValues(projectRoot, env) {
    const envFile = env[PROJECT_ENV_FILE_VAR] || join(projectRoot, ".env");
    try {
        return existsSync(envFile) ? parseEnv(readFileSync(envFile, "utf-8")) : new Map();
    }
    catch {
        return new Map();
    }
}
function collectPlaceholders(node, found, definedVars, allowDefault) {
    if (typeof node === "string") {
        if (!node.includes("$"))
            return;
        for (const match of node.matchAll(UNRESOLVED_VAR_PATTERN)) {
            const name = match[1];
            const op = match[2];
            if (!name || definedVars.has(name) || (allowDefault && op !== undefined))
                continue;
            found.add(match[0]);
        }
        return;
    }
    if (Array.isArray(node)) {
        for (const item of node)
            collectPlaceholders(item, found, definedVars, allowDefault);
        return;
    }
    if (isPlainObject(node)) {
        for (const value of Object.values(node)) {
            collectPlaceholders(value, found, definedVars, allowDefault);
        }
    }
}
/**
 * Flags literal `${VAR}` / `${VAR:-default}` placeholders left in `service.json` or `job.json`
 * (`image`, `command`, `args`, `container.command`, `container.entrypoint`) when the referenced
 * variable is not set in `.env` or `secrets.generate` (#589). Escaped `$$` literals and `env`
 * references (handled by `unsetEnvReferences`) are preserved.
 */
export function checkUnresolvedPlaceholders(projectRoot = findProjectRoot() ?? process.cwd(), resources = discoverResourcesFromRoot(projectRoot), env = process.env) {
    const fileValues = readProjectEnvValues(projectRoot, env);
    const envDefined = new Set();
    for (const [name, value] of fileValues) {
        if (value.trim())
            envDefined.add(name);
    }
    const problems = [];
    for (const resource of resources) {
        const found = new Set();
        const config = resource.config;
        if (isPlainObject(config)) {
            const definedVars = new Set(envDefined);
            for (const name of generateEntries(config).keys()) {
                definedVars.add(name);
            }
            for (const [key, value] of Object.entries(config)) {
                if (CHECKED_MANIFEST_KEYS.has(key)) {
                    collectPlaceholders(value, found, definedVars, key !== "image");
                }
                else if (key === "container" && isPlainObject(value)) {
                    for (const [ck, cv] of Object.entries(value)) {
                        if (CHECKED_CONTAINER_KEYS.has(ck)) {
                            collectPlaceholders(cv, found, definedVars, true);
                        }
                    }
                }
            }
        }
        if (found.size > 0) {
            problems.push(`${filePath(projectRoot, resource)}: unresolved ${[...found].join(", ")}`);
        }
    }
    if (problems.length === 0) {
        return {
            name: "Unresolved Placeholders",
            didPass: true,
            // biome-ignore lint/suspicious/noTemplateCurlyInString: literal ${VAR} label in user message
            message: "No unresolved ${VAR} placeholders in service manifests",
        };
    }
    return {
        name: "Unresolved Placeholders",
        didPass: false,
        message: `Unresolved environment placeholder(s) in manifest:\n    ${problems.join("\n    ")}`,
        // biome-ignore lint/suspicious/noTemplateCurlyInString: literal ${VAR} hint in fix message
        fix: "Set the missing variable(s) in .env or replace the ${VAR} placeholder in service.json",
    };
}
