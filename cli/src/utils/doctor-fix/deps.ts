// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { execFile, execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statfsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, sep } from "node:path";
import { promisify } from "node:util";
import type { CheckResult } from "../../types/index.js";
import { type ColimaStatus, checkColimaAsync, nativeLimaPath } from "../colima.js";
import { isColimaDiskBloated, readColimaDisk, runColimaTrim } from "../colima-disk.js";
import {
  eventsTiltPids,
  findOrphanedComposeEventsWatchers,
  listComposeEventsWatchers,
  type OrphanedEventsWatcher,
  stillComposeEventsWatcher,
  watcherIdentity,
} from "../compose-events-watchers.js";
import { findProjectTiltUpPids } from "../down-cleanup.js";
import { FliskError } from "../errors.js";
import { tiltGetUiResources } from "../up-readiness.js";
import { findAllOnPath, findOnPath } from "../which.js";

const execFilePromise = promisify(execFile);
const DOCKER_TIMEOUT_MS = 15_000;

export interface DockerNetwork {
  name: string;
  /** Containers attached; a network with any is in use and is never planned for removal. */
  containers: number;
}

/** The Docker calls the fixes need, injectable so tests need no daemon. */
export interface DoctorFixDeps {
  listNetworks(): Promise<DockerNetwork[]>;
  removeNetwork(name: string): Promise<void>;
  isProcessAlive(pid: number): boolean;
  /** Whether a Tilt process serves its UI: `stale` only when it has run a while and nothing it listens on answers. */
  tiltStatus(pid: number): Promise<"healthy" | "stale" | "unknown">;
  stopProcess(pid: number): void;
  /** Free GiB on the disk Docker data lives on (the home directory's), or null when unreadable. */
  freeDiskGib(): number | null;
  /** What `docker builder prune` and `docker image prune` (dangling only) would reclaim. */
  reclaimable(): Promise<{ buildCache: string | null; danglingImages: number }>;
  prune(kind: "builder" | "images"): Promise<void>;
  /**
   * Gives the space Docker freed inside the Colima VM back to the host. Pruning only frees space inside the VM; its disk
   * image keeps its size on the Mac until the free blocks are trimmed (`fstrim`).
   */
  trimColima(): Promise<void>;
  /** Starts, restarts, or repairs (native lima) the Colima VM, with a native limactl first on PATH when there is one. */
  colima(action: "start" | "restart" | "native-lima"): Promise<void>;
  /** The state of the Colima VM behind Docker. */
  colimaStatus(): ColimaStatus | Promise<ColimaStatus>;
  /** Whether the Docker daemon answers right now. */
  dockerAnswers(): boolean;
  /** Colima's disk file on the Mac against Docker's own usage, when the disk file is over 3x what Docker holds. */
  colimaDiskBloat?(): Promise<{ diskFileBytes: number; dockerBytes: number } | null>;
  /**
   * Orphaned Flisk `docker compose ... events --json` watchers: a deleted project directory, or no running
   * container of the Compose project and no `tilt up` owning it. Null when neither the process table nor Docker
   * can be read, because then nothing proves an orphan.
   */
  composeEventOrphans?(): Promise<OrphanedEventsWatcher[] | null>;
  /**
   * Kills a Compose event watcher (SIGTERM) after proving it is still the planned one and still orphaned. Pids are
   * reused and a project can start between the scan and the repair (the confirmation prompt waits); `identity` is the
   * planned watcher's {@link watcherIdentity}. Defaults to `stopProcess` when absent (tests and embedders that
   * already revalidate).
   */
  stopComposeWatcher?(pid: number, identity?: string): Promise<void> | void;
}

type DockerRunner = (args: string[]) => Promise<string>;

const runDocker: DockerRunner = async (args) => {
  const { stdout } = await execFilePromise("docker", args, {
    encoding: "utf-8",
    timeout: DOCKER_TIMEOUT_MS,
    windowsHide: true,
  });
  return stdout;
};

/** Whether the Docker daemon answers right now. */
function dockerAnswers(): boolean {
  try {
    execFileSync(findOnPath("docker") ?? "docker", ["info", "--format", "{{.ServerVersion}}"], {
      encoding: "utf-8",
      timeout: 15_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return true;
  } catch {
    return false;
  }
}

function firstLine(error: unknown): string {
  const stderr = String((error as { stderr?: Buffer | string }).stderr ?? error).trim();
  return stderr.split(/\r?\n/)[0] ?? "";
}

const STALE_TILT_MIN_AGE_S = 120;

/** `ps -o etime=` ("[[dd-]hh:]mm:ss") in seconds. */
export function parseElapsed(etime: string): number | null {
  const match = /^\s*(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)\s*$/.exec(etime);
  if (!match) return null;
  const [, days = "0", hours = "0", minutes = "0", seconds = "0"] = match;
  return ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds);
}

/**
 * Whether any of `ports` answers as a Tilt UI. A busy Tilt can miss one request, and a wrong "stale" ends in a kill,
 * so a port gets a second try before it counts as silent.
 */
export async function anyTiltAnswers(
  ports: number[],
  probe: (port: number) => Promise<string | null> = tiltGetUiResources,
  attempts = 2,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await wait(1000);
    for (const port of ports) {
      if ((await probe(port)) !== null) return true;
    }
  }
  return false;
}

async function tiltProcessStatus(pid: number): Promise<"healthy" | "stale" | "unknown"> {
  if (process.platform === "win32") return "unknown";
  try {
    const { stdout: etime } = await execFilePromise("ps", ["-p", String(pid), "-o", "etime="], {
      encoding: "utf-8",
      timeout: 5000,
    });
    const age = parseElapsed(etime);
    // A Tilt that is still starting has not bound its port yet.
    if (age === null || age < STALE_TILT_MIN_AGE_S) return "unknown";
    const { stdout } = await execFilePromise(
      "lsof",
      ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-Fn"],
      { encoding: "utf-8", timeout: 5000 },
    );
    const ports = [...stdout.matchAll(/^n.*:(\d+)$/gm)].map((m) => Number(m[1]));
    return (await anyTiltAnswers(ports)) ? "healthy" : "stale";
  } catch {
    // No lsof, or the process is gone: do not guess.
    return "unknown";
  }
}

export function createDockerFixDeps(run: DockerRunner = runDocker): DoctorFixDeps {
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
      const inspected = await Promise.all(
        names.map(async (name): Promise<DockerNetwork | null> => {
          try {
            const count = await run([
              "network",
              "inspect",
              "--format",
              "{{len .Containers}}",
              name,
            ]);
            return { name, containers: Number(count.trim()) || 0 };
          } catch (error) {
            if (/no such network|not found/i.test(String(error))) return null;
            throw error;
          }
        }),
      );
      return inspected.filter((network): network is DockerNetwork => network !== null);
    },
    async removeNetwork(name) {
      try {
        await run(["network", "rm", name]);
      } catch (error) {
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
      } catch {
        return null;
      }
    },
    async reclaimable() {
      let buildCache: string | null = null;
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
      } catch {
        // Leave unknown.
      }
      let danglingImages = 0;
      try {
        const ids = await run(["images", "-q", "-f", "dangling=true"]);
        danglingImages = ids.split(/\r?\n/).filter(Boolean).length;
      } catch {
        // Leave zero.
      }
      return { buildCache, danglingImages };
    },
    async prune(kind) {
      try {
        // Never `volume prune`, never `-a`: only the build cache and untagged images.
        await run(kind === "builder" ? ["builder", "prune", "-f"] : ["image", "prune", "-f"]);
      } catch (error) {
        throw new FliskError(firstLine(error), [
          `Run it by hand: docker ${kind === "builder" ? "builder" : "image"} prune -f`,
          "Check the container engine with: flisk doctor",
        ]);
      }
    },
    trimColima: runColimaTrim,
    async composeEventOrphans() {
      const watchers = listComposeEventsWatchers();
      if (watchers === null) return null;
      let runningProjects: Set<string> | null = null;
      try {
        runningProjects = new Set(
          (await run(["ps", "--format", '{{.Label "com.docker.compose.project"}}']))
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean),
        );
      } catch {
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
      const stillOrphaned = orphans?.some(
        (orphan) =>
          orphan.pid === pid && (identity === undefined || watcherIdentity(orphan) === identity),
      );
      if (!stillOrphaned) {
        throw new FliskError(
          `pid ${pid} is no longer an orphaned "docker compose events" watcher`,
          ["Run flisk doctor again so it scans the live watchers"],
        );
      }
      process.kill(pid, "SIGTERM");
    },
    isProcessAlive(pid) {
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        // EPERM means the process exists but belongs to someone else.
        return (error as NodeJS.ErrnoException).code === "EPERM";
      }
    },
  };
}

export const dockerFixDeps = createDockerFixDeps();

export type ColimaRunner = (
  file: string,
  args: string[],
  options: { encoding: "utf-8"; timeout: number; env?: NodeJS.ProcessEnv },
) => Promise<unknown>;

/** Starts or restarts Colima, with a native limactl first on PATH when one is installed. */
export async function runColima(
  action: "start" | "restart" | "native-lima",
  run: ColimaRunner = execFilePromise,
  findNativeLima: () => string | undefined | null = nativeLimaPath,
  hasFile: (path: string) => boolean = existsSync,
): Promise<void> {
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

export interface FliskInstall {
  path: string;
  version: string | null;
}

const NPM_PACKAGE_NAME = "@flisk-sh/flisk";
const SHIM_EXTENSIONS = new Set([".cmd", ".bat", ".ps1"]);
/** Each `flisk --version` start is a full CLI process, so only this many run at once. */
const VERSION_READ_CONCURRENCY = 4;

function isShim(path: string): boolean {
  return SHIM_EXTENSIONS.has(extname(path).toLowerCase());
}

/** An npm install's own entries: its shims and the extensionless bin, never a program with its own extension. */
function isNpmEntry(path: string): boolean {
  return isShim(path) || extname(path) === "";
}

/** The version in an installed `@flisk-sh/flisk` package.json, or null when the file is not that package. */
function readPackageVersion(file: string): string | null {
  try {
    const pkg = JSON.parse(readFileSync(file, "utf-8")) as { name?: unknown; version?: unknown };
    return pkg.name === NPM_PACKAGE_NAME && typeof pkg.version === "string" ? pkg.version : null;
  } catch {
    return null;
  }
}

/**
 * An npm global install's version, read from disk without starting it: the package sits beside a Windows
 * `flisk.cmd` shim, or above the real file a Unix bin symlink points to.
 */
function readNpmInstallVersion(path: string): string | null {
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
      if (parent === dir) break;
      dir = parent;
    }
  }
  for (const file of candidates) {
    const version = readPackageVersion(file);
    if (version) return version;
  }
  return null;
}

function realpathOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

async function readFliskVersion(path: string): Promise<string | null> {
  const fromPackage = readNpmInstallVersion(path);
  if (fromPackage) return fromPackage;
  // A `.cmd`/`.ps1` shim is a wrapper script, not a program that execFile can start without a shell.
  if (isShim(path)) return null;
  try {
    const { stdout } = await execFilePromise(path, ["--version"], {
      encoding: "utf-8",
      timeout: 5000,
      windowsHide: true,
    });
    return stdout.trim().split(/\r?\n/)[0] || null;
  } catch {
    return null;
  }
}

/** Every distinct `flisk` on PATH (symlinks to one binary count once), in PATH order. */
export async function findFliskInstalls(
  paths: string[] = findAllOnPath("flisk"),
  readVersion: (path: string) => Promise<string | null> = readFliskVersion,
): Promise<FliskInstall[]> {
  // An npm global install puts `flisk` and its `flisk.cmd` / `flisk.ps1` shims side by side: one install, not two.
  // Only npm entries share a group; an independent `flisk.exe` stays its own install.
  const groupOf = (path: string): string =>
    isNpmEntry(path)
      ? `${dirname(path)}${sep}${basename(path, extname(path)).toLowerCase()}`
      : path;
  const shimGroups = new Set(paths.filter(isShim).map(groupOf));
  // Keep the program (no shim extension) from a shim group, since the shim itself is never started.
  const program = new Map<string, string>();
  for (const path of paths) {
    const group = groupOf(path);
    if (!shimGroups.has(group)) continue;
    const kept = program.get(group);
    if (kept === undefined || (isShim(kept) && !isShim(path))) program.set(group, path);
  }
  const seenReal = new Set<string>();
  const seenGroups = new Set<string>();
  const unique: string[] = [];
  for (const path of paths) {
    const group = groupOf(path);
    let chosen = path;
    if (shimGroups.has(group)) {
      if (seenGroups.has(group)) continue;
      seenGroups.add(group);
      chosen = program.get(group) ?? path;
    }
    const real = realpathOrSelf(chosen);
    if (seenReal.has(real)) continue;
    seenReal.add(real);
    unique.push(chosen);
  }
  return mapWithConcurrency(unique, VERSION_READ_CONCURRENCY, async (path) => ({
    path,
    version: await readVersion(path),
  }));
}

/** `map` with at most `limit` calls in flight; results keep the input order. */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index] as T);
    }
  });
  await Promise.all(workers);
  return results;
}

/** Two `flisk` binaries can disagree (a dashboard or MCP client may launch the older one), so say which is which. */
export async function checkDuplicateFliskInstalls(installs?: FliskInstall[]): Promise<CheckResult> {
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
export function projectTiltPids(
  projectRoot: string,
  find: (tiltfilePath: string) => number[] = findProjectTiltUpPids,
): number[] {
  const roots = new Set([projectRoot]);
  try {
    roots.add(realpathSync(projectRoot));
  } catch {
    // Keep the path as given.
  }
  const pids = new Set<number>();
  for (const root of roots) {
    for (const pid of find(join(root, ".flisk", ".flisk-out", "Tiltfile"))) pids.add(pid);
  }
  return [...pids];
}
