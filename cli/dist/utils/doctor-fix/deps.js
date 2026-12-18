// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { execFile, execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statfsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, sep } from "node:path";
import { promisify } from "node:util";
import { checkColimaAsync, nativeLimaPath } from "../colima.js";
import { isColimaDiskBloated, readColimaDisk, runColimaTrim } from "../colima-disk.js";
import { eventsTiltPids, findOrphanedComposeEventsWatchers, listComposeEventsWatchers, stillComposeEventsWatcher, watcherIdentity, } from "../compose-events-watchers.js";
import { findProjectTiltUpPids } from "../down-cleanup.js";
import { FliskError } from "../errors.js";
import { tiltGetUiResources } from "../up-readiness.js";
import { findAllOnPath, findOnPath } from "../which.js";
const execFilePromise = promisify(execFile);
const DOCKER_TIMEOUT_MS = 15_000;
const runDocker = async (args) => {
    const { stdout } = await execFilePromise("docker", args, {
        encoding: "utf-8",
        timeout: DOCKER_TIMEOUT_MS,
        windowsHide: true,
    });
    return stdout;
};
/** Whether the Docker daemon answers right now. */
function dockerAnswers() {
    try {
        execFileSync(findOnPath("docker") ?? "docker", ["info", "--format", "{{.ServerVersion}}"], {
            encoding: "utf-8",
            timeout: 15_000,
            stdio: ["ignore", "pipe", "ignore"],
        });
        return true;
    }
    catch {
        return false;
    }
}
function firstLine(error) {
    const stderr = String(error.stderr ?? error).trim();
    return stderr.split(/\r?\n/)[0] ?? "";
}
const STALE_TILT_MIN_AGE_S = 120;
/** `ps -o etime=` ("[[dd-]hh:]mm:ss") in seconds. */
export function parseElapsed(etime) {
    const match = /^\s*(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)\s*$/.exec(etime);
    if (!match)
        return null;
    const [, days = "0", hours = "0", minutes = "0", seconds = "0"] = match;
    return ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds);
}
/**
 * Whether any of `ports` answers as a Tilt UI. A busy Tilt can miss one request, and a wrong "stale" ends in a kill,
 * so a port gets a second try before it counts as silent.
 */
export async function anyTiltAnswers(ports, probe = tiltGetUiResources, attempts = 2, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))) {
    for (let attempt = 0; attempt < attempts; attempt++) {
        if (attempt > 0)
            await wait(1000);
        for (const port of ports) {
            if ((await probe(port)) !== null)
                return true;
        }
    }
    return false;
}
async function tiltProcessStatus(pid) {
    if (process.platform === "win32")
        return "unknown";
    try {
        const { stdout: etime } = await execFilePromise("ps", ["-p", String(pid), "-o", "etime="], {
            encoding: "utf-8",
            timeout: 5000,
        });
        const age = parseElapsed(etime);
        // A Tilt that is still starting has not bound its port yet.
        if (age === null || age < STALE_TILT_MIN_AGE_S)
            return "unknown";
        const { stdout } = await execFilePromise("lsof", ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-Fn"], { encoding: "utf-8", timeout: 5000 });
        const ports = [...stdout.matchAll(/^n.*:(\d+)$/gm)].map((m) => Number(m[1]));
        return (await anyTiltAnswers(ports)) ? "healthy" : "stale";
    }
    catch {
        // No lsof, or the process is gone: do not guess.
        return "unknown";
    }
}
export function createDockerFixDeps(run = runDocker) {
    return {
        colima: runColima,
        colimaStatus: () => checkColimaAsync(),
        async colimaDiskBloat() {
            const report = await readColimaDisk();
            return report && isColimaDiskBloated(report) ? report : null;
        },
        dockerAnswers,
        async listNetworks() {
            const names = (await run(["network", "ls", "--format", "{{.Name}}"]))
                .split(/\r?\n/)
                .map((line) => line.trim())
                .filter(Boolean);
            // One inspect per network: another process (a doctor probe, `flisk down`) can remove one mid-listing, and a
            // batched inspect would then fail for all of them.
            const inspected = await Promise.all(names.map(async (name) => {
                try {
                    const count = await run([
                        "network",
                        "inspect",
                        "--format",
                        "{{len .Containers}}",
                        name,
                    ]);
                    return { name, containers: Number(count.trim()) || 0 };
                }
                catch (error) {
                    if (/no such network|not found/i.test(String(error)))
                        return null;
                    throw error;
                }
            }));
            return inspected.filter((network) => network !== null);
        },
        async removeNetwork(name) {
            try {
                await run(["network", "rm", name]);
            }
            catch (error) {
                throw new FliskError(firstLine(error), [
                    `See what still uses it with: docker network inspect ${name}`,
                    `Remove it by hand with: docker network rm ${name}`,
                ]);
            }
        },
        freeDiskGib() {
            try {
                const stats = statfsSync(homedir());
                return (Number(stats.bavail) * Number(stats.bsize)) / 1024 ** 3;
            }
            catch {
                return null;
            }
        },
        async reclaimable() {
            let buildCache = null;
            try {
                const df = await run(["system", "df", "--format", "{{.Type}}\t{{.Reclaimable}}"]);
                for (const line of df.split(/\r?\n/)) {
                    const [type, size] = line.split("\t");
                    // "1.531GB" or "1.5GB (39%)"; the percentage is of the whole, not useful here.
                    if (type === "Build Cache" && size)
                        buildCache = size
                            .trim()
                            .replace(/\([^()]*\)$/, "")
                            .trim();
                }
            }
            catch {
                // Leave unknown.
            }
            let danglingImages = 0;
            try {
                const ids = await run(["images", "-q", "-f", "dangling=true"]);
                danglingImages = ids.split(/\r?\n/).filter(Boolean).length;
            }
            catch {
                // Leave zero.
            }
            return { buildCache, danglingImages };
        },
        async prune(kind) {
            try {
                // Never `volume prune`, never `-a`: only the build cache and untagged images.
                await run(kind === "builder" ? ["builder", "prune", "-f"] : ["image", "prune", "-f"]);
            }
            catch (error) {
                throw new FliskError(firstLine(error), [
                    `Run it by hand: docker ${kind === "builder" ? "builder" : "image"} prune -f`,
                    "Check the container engine with: flisk doctor",
                ]);
            }
        },
        trimColima: runColimaTrim,
        async composeEventOrphans() {
            const watchers = listComposeEventsWatchers();
            if (watchers === null)
                return null;
            let runningProjects = null;
            try {
                runningProjects = new Set((await run(["ps", "--format", '{{.Label "com.docker.compose.project"}}']))
                    .split(/\r?\n/)
                    .map((line) => line.trim())
                    .filter(Boolean));
            }
            catch {
                // Docker cannot be asked: nothing proves an orphan then, so the scan reports null.
            }
            return findOrphanedComposeEventsWatchers({
                watchers,
                runningProjects,
                tiltPids: eventsTiltPids,
            });
        },
        async tiltStatus(pid) {
            return tiltProcessStatus(pid);
        },
        stopProcess(pid) {
            process.kill(pid, "SIGTERM");
        },
        async stopComposeWatcher(pid, identity) {
            // The pid came from a scan that may be minutes old; it can belong to an unrelated process now.
            if (!stillComposeEventsWatcher(pid)) {
                throw new FliskError(`pid ${pid} is no longer a "docker compose events" watcher`, [
                    "Run flisk doctor again so it scans the live watchers",
                ]);
            }
            // A project may have started while the repair waited for confirmation, and the pid may now be another stream:
            // scan again and require the same watcher to be orphaned by the same rules as at plan time.
            const orphans = (await this.composeEventOrphans?.()) ?? null;
            const stillOrphaned = orphans?.some((orphan) => orphan.pid === pid && (identity === undefined || watcherIdentity(orphan) === identity));
            if (!stillOrphaned) {
                throw new FliskError(`pid ${pid} is no longer an orphaned "docker compose events" watcher`, ["Run flisk doctor again so it scans the live watchers"]);
            }
            process.kill(pid, "SIGTERM");
        },
        isProcessAlive(pid) {
            try {
                process.kill(pid, 0);
                return true;
            }
            catch (error) {
                // EPERM means the process exists but belongs to someone else.
                return error.code === "EPERM";
            }
        },
    };
}
export const dockerFixDeps = createDockerFixDeps();
/** Starts or restarts Colima, with a native limactl first on PATH when one is installed. */
export async function runColima(action, run = execFilePromise, findNativeLima = nativeLimaPath, hasFile = existsSync) {
    if (action === "native-lima") {
        let nativeDir = findNativeLima();
        if (!nativeDir) {
            // No native limactl on PATH: reinstall Lima through the native Homebrew, which pulls a native build on Apple Silicon.
            const brewBin = hasFile("/opt/homebrew/bin/brew") ? "/opt/homebrew/bin/brew" : "brew";
            await run(brewBin, ["reinstall", "lima"], {
                encoding: "utf-8",
                timeout: 300_000,
            });
            nativeDir = findNativeLima();
            if (!nativeDir) {
                throw new FliskError("brew reinstall lima did not provide a native limactl", [
                    "Reinstall Lima with the arm64 Homebrew in /opt/homebrew: brew reinstall lima",
                    "Check the container engine with: flisk doctor",
                ]);
            }
        }
        const env = nativeDir
            ? { ...process.env, PATH: `${nativeDir}:${process.env.PATH ?? ""}` }
            : process.env;
        await run("colima", ["start"], { encoding: "utf-8", timeout: 300_000, env });
        return;
    }
    const nativeDir = findNativeLima();
    const env = nativeDir
        ? { ...process.env, PATH: `${nativeDir}:${process.env.PATH ?? ""}` }
        : process.env;
    await run("colima", [action], { encoding: "utf-8", timeout: 300_000, env });
}
const NPM_PACKAGE_NAME = "@flisk-sh/flisk";
const SHIM_EXTENSIONS = new Set([".cmd", ".bat", ".ps1"]);
/** Each `flisk --version` start is a full CLI process, so only this many run at once. */
const VERSION_READ_CONCURRENCY = 4;
function isShim(path) {
    return SHIM_EXTENSIONS.has(extname(path).toLowerCase());
}
/** An npm install's own entries: its shims and the extensionless bin, never a program with its own extension. */
function isNpmEntry(path) {
    return isShim(path) || extname(path) === "";
}
/** The version in an installed `@flisk-sh/flisk` package.json, or null when the file is not that package. */
function readPackageVersion(file) {
    try {
        const pkg = JSON.parse(readFileSync(file, "utf-8"));
        return pkg.name === NPM_PACKAGE_NAME && typeof pkg.version === "string" ? pkg.version : null;
    }
    catch {
        return null;
    }
}
/**
 * An npm global install's version, read from disk without starting it: the package sits beside a Windows
 * `flisk.cmd` shim, or above the real file a Unix bin symlink points to.
 */
function readNpmInstallVersion(path) {
    // Only an npm entry (a shim or an extensionless bin) belongs to the package beside it; an independent `.exe` does not.
    const candidates = isNpmEntry(path)
        ? [join(dirname(path), "node_modules", NPM_PACKAGE_NAME, "package.json")]
        : [];
    const real = realpathOrSelf(path);
    // Only a symlink (the Unix bin link) leads up into the package; a shim is never walked up from.
    if (!isShim(path) && real !== path) {
        let dir = dirname(real);
        for (let depth = 0; depth < 4; depth++) {
            candidates.push(join(dir, "package.json"));
            const parent = dirname(dir);
            if (parent === dir)
                break;
            dir = parent;
        }
    }
    for (const file of candidates) {
        const version = readPackageVersion(file);
        if (version)
            return version;
    }
    return null;
}
function realpathOrSelf(path) {
    try {
        return realpathSync(path);
    }
    catch {
        return path;
    }
}
async function readFliskVersion(path) {
    const fromPackage = readNpmInstallVersion(path);
    if (fromPackage)
        return fromPackage;
    // A `.cmd`/`.ps1` shim is a wrapper script, not a program that execFile can start without a shell.
    if (isShim(path))
        return null;
    try {
        const { stdout } = await execFilePromise(path, ["--version"], {
            encoding: "utf-8",
            timeout: 5000,
            windowsHide: true,
        });
        return stdout.trim().split(/\r?\n/)[0] || null;
    }
    catch {
        return null;
    }
}
/** Every distinct `flisk` on PATH (symlinks to one binary count once), in PATH order. */
export async function findFliskInstalls(paths = findAllOnPath("flisk"), readVersion = readFliskVersion) {
    // An npm global install puts `flisk` and its `flisk.cmd` / `flisk.ps1` shims side by side: one install, not two.
    // Only npm entries share a group; an independent `flisk.exe` stays its own install.
    const groupOf = (path) => isNpmEntry(path)
        ? `${dirname(path)}${sep}${basename(path, extname(path)).toLowerCase()}`
        : path;
    const shimGroups = new Set(paths.filter(isShim).map(groupOf));
    // Keep the program (no shim extension) from a shim group, since the shim itself is never started.
    const program = new Map();
    for (const path of paths) {
        const group = groupOf(path);
        if (!shimGroups.has(group))
            continue;
        const kept = program.get(group);
        if (kept === undefined || (isShim(kept) && !isShim(path)))
            program.set(group, path);
    }
    const seenReal = new Set();
    const seenGroups = new Set();
    const unique = [];
    for (const path of paths) {
        const group = groupOf(path);
        let chosen = path;
        if (shimGroups.has(group)) {
            if (seenGroups.has(group))
                continue;
            seenGroups.add(group);
            chosen = program.get(group) ?? path;
        }
        const real = realpathOrSelf(chosen);
        if (seenReal.has(real))
            continue;
        seenReal.add(real);
        unique.push(chosen);
    }
    return mapWithConcurrency(unique, VERSION_READ_CONCURRENCY, async (path) => ({
        path,
        version: await readVersion(path),
    }));
}
/** `map` with at most `limit` calls in flight; results keep the input order. */
async function mapWithConcurrency(items, limit, fn) {
    const results = new Array(items.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) {
            const index = next++;
            results[index] = await fn(items[index]);
        }
    });
    await Promise.all(workers);
    return results;
}
/** Two `flisk` binaries can disagree (a dashboard or MCP client may launch the older one), so say which is which. */
export async function checkDuplicateFliskInstalls(installs) {
    const found = installs ?? (await findFliskInstalls());
    if (found.length <= 1) {
        return { name: "Flisk installs", didPass: true, message: "One flisk install on PATH" };
    }
    const list = found.map((i) => `${i.path} (${i.version ?? "version unknown"})`).join(", ");
    const versions = new Set(found.map((i) => i.version));
    return {
        name: "Flisk installs",
        didPass: false,
        isWarning: true,
        message: `${found.length} flisk installs on PATH${versions.size > 1 ? " with different versions" : ""}: ${list}`,
        fix: "Keep one: remove the others, or run flisk upgrade. The first on PATH is the one your shell runs; tools that launch /usr/local/bin/flisk directly may use another",
    };
}
/**
 * PIDs of `tilt up` processes for this project. The process list shows the Tiltfile path as it was typed at launch,
 * which may or may not be the symlink-resolved path, so both spellings are looked up.
 */
export function projectTiltPids(projectRoot, find = findProjectTiltUpPids) {
    const roots = new Set([projectRoot]);
    try {
        roots.add(realpathSync(projectRoot));
    }
    catch {
        // Keep the path as given.
    }
    const pids = new Set();
    for (const root of roots) {
        for (const pid of find(join(root, ".flisk", ".flisk-out", "Tiltfile")))
            pids.add(pid);
    }
    return [...pids];
}
