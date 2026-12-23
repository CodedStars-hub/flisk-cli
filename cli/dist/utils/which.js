// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { existsSync } from "node:fs";
import { delimiter, extname, join } from "node:path";
import { isWindows, pathLookups } from "./platform.js";
/**
 * Paths `findOnPath` has found, keyed by command, PATH, PATHEXT and platform. Doctor and exec helpers ask
 * for the same few names (`docker`, `tilt`, `bun`) many times per run, so a found program is scanned for
 * once. A PATH change makes a new key. A hit is re-checked with one `existsSync` before it is returned, so
 * a program uninstalled during the process is rescanned rather than returned as a stale path. Misses are
 * not cached: `doctor --fix` installs a tool and then checks for it in the same process, so a cached miss
 * would hide the install.
 *
 * A hit is not re-checked against earlier PATH directories, so a program installed into an earlier directory
 * after a hit is not seen until `clearFindOnPathCache` runs. Checking those directories on every hit would
 * stat them all again, which is what the cache exists to avoid.
 */
const findOnPathCache = new Map();
/** Forgets every cached hit, so the next lookup scans PATH again. Call it after installing programs. */
export function clearFindOnPathCache() {
    findOnPathCache.clear();
}
export function findOnPath(command, pathEnv = process.env.PATH ?? process.env.Path ?? "", platform = process.platform) {
    const pathExt = process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM";
    const key = [platform, pathEnv, pathExt, command].join("\0");
    const cached = findOnPathCache.get(key);
    if (cached !== undefined && existsSync(cached))
        return cached;
    findOnPathCache.delete(key);
    const found = scanPath(command, pathEnv, platform, pathExt);
    if (found !== null)
        findOnPathCache.set(key, found);
    return found;
}
function scanPath(command, pathEnv, platform, pathExt) {
    const windows = platform === "win32";
    const names = pathLookups(command, windows);
    if (windows && !extname(command)) {
        for (const extension of pathExt.split(";")) {
            const suffix = extension.toLowerCase();
            if (suffix && !names.includes(`${command}${suffix}`))
                names.push(`${command}${suffix}`);
        }
    }
    for (const dir of pathEnv.split(delimiter)) {
        if (!dir)
            continue;
        for (const name of names) {
            const candidate = join(dir, name);
            if (existsSync(candidate))
                return candidate;
        }
    }
    return null;
}
/**
 * The JavaScript package managers a generated package.json can install and run through, most common
 * first. `bun run` covers the `node` calls and `#!/usr/bin/env node` bins inside scripts itself, so a
 * machine with only Bun needs nothing else; npm, pnpm and yarn are Node programs.
 */
export const JS_PACKAGE_MANAGERS = ["npm", "bun", "pnpm", "yarn"];
/**
 * The package manager a scaffolded package.json installs and runs with: the first one on this
 * machine, npm when none is found (the missing-program check then reports it, as before).
 */
export function localPackageManager(onPath = (program) => findOnPath(program) !== null) {
    return JS_PACKAGE_MANAGERS.find((manager) => onPath(manager)) ?? "npm";
}
export function findAllOnPath(command) {
    const pathEnv = process.env.PATH ?? process.env.Path ?? "";
    const windows = isWindows();
    const names = pathLookups(command, windows);
    if (windows && !extname(command)) {
        for (const extension of (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";")) {
            const suffix = extension.toLowerCase();
            if (suffix && !names.includes(`${command}${suffix}`))
                names.push(`${command}${suffix}`);
        }
    }
    const found = [];
    const seen = new Set();
    for (const dir of pathEnv.split(delimiter)) {
        if (!dir)
            continue;
        for (const name of names) {
            const candidate = join(dir, name);
            if (!existsSync(candidate))
                continue;
            const key = windows ? candidate.toLowerCase() : candidate;
            if (!seen.has(key)) {
                seen.add(key);
                found.push(candidate);
            }
        }
    }
    return found;
}
