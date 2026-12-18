// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { execFile, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import { parseSizeToBytes as parseDockerHumanSize } from "./docker-build-cache.js";
import {
  isContainerRunning,
  parseContainerRows,
  parseImageRefs,
  parseNetworkRows,
  parseVolumeRows,
  readDockerListings,
} from "./docker-listings.js";
import { FliskError } from "./errors.js";
import { formatBytes } from "./formatting.js";
import {
  countArtifacts,
  type DockerRun,
  listActiveContainerNames,
  listProjectArtifacts,
  type ProjectArtifacts,
  type PurgeResult,
  removeProjectArtifacts,
  sharedInfraImageRefs,
} from "./project-purge.js";
import {
  folderHoldsProject,
  forgetProject,
  isRecordStale,
  type ProjectRecord,
  readProjectRecords,
} from "./project-registry.js";

export type CommandRunner = (command: string, args: string[]) => string | Promise<string>;

const execFilePromise = promisify(execFile);

/** Docker reports unavailable sizes as `N/A` (sometimes `n/a` or `-`). */
const UNAVAILABLE_SIZE = /^(n\/?a|-)$/i;

const defaultRun: CommandRunner = async (command, args) => {
  const { stdout } = await execFilePromise(command, args, {
    encoding: "utf-8",
    windowsHide: true,
  });
  return stdout;
};

const defaultDockerSync: DockerRun = (args) =>
  execFileSync("docker", args, {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

/**
 * Picks the size token to parse from a `docker ps` Size field.
 * When `preferVirtual` is true, uses the `(virtual …)` value when present; otherwise the writable layer.
 */
function extractContainerSizeTarget(sizeStr: string, preferVirtual: boolean): string {
  if (!sizeStr) return "";
  if (preferVirtual) {
    const virtualMatch = /virtual\s+([0-9.]+\s*[A-Za-z]+)/i.exec(sizeStr);
    if (virtualMatch?.[1]) return virtualMatch[1].trim();
  }
  return sizeStr.split(/\s*\(/)[0]?.trim() ?? "";
}

function parseExtractedSize(target: string): number {
  if (!target || UNAVAILABLE_SIZE.test(target)) return 0;
  return parseDockerHumanSize(target);
}

export interface StaleProject {
  name: string;
  recordedPath: string;
  containers: string[];
  volumes: string[];
  networks: string[];
  /** Golden layer tags and service images (`repository:tag`), found for projects recorded by `flisk up`. */
  images: string[];
  /**
   * True for a project `flisk up` recorded, whose objects were matched by their exact names. Only these can be pruned:
   * the others are any Compose project whose folder is gone, which need not be Flisk's.
   */
  recorded: boolean;
  /** True when at least one container belonging to this project is currently running. */
  running: boolean;
  containerCount: number;
  volumeCount: number;
  networkCount: number;
  imageCount: number;
  /**
   * Sum of this project's container, volume and image sizes in bytes, or `null` when the project
   * owns volumes/images but Docker could not report their sizes (#199).
   */
  estimatedSizeBytes: number | null;
  /** `formatBytes(estimatedSizeBytes)`, or `"unknown"` when `estimatedSizeBytes` is `null`. */
  estimatedSize: string;
  cleanupCommand: string;
}

export interface StaleProjectsReport {
  /** A listing failed, so callers must not present this as a complete Docker inventory. */
  dockerQueryFailed?: boolean;
  staleProjects: StaleProject[];
  totalContainers: number;
  totalVolumes: number;
  totalNetworks: number;
  totalImages: number;
  totalProjects: number;
  /** Sum of entry sizes, or `null` when any entry's size is unknown (#199). */
  totalSizeBytes: number | null;
  totalSize: string;
}

/** `docker system df -v --format '{{json .}}'`: per-volume and per-image sizes for the stale report (#199). */
export const SYSTEM_DF_VERBOSE_JSON_ARGS: readonly string[] = [
  "system",
  "df",
  "-v",
  "--format",
  "{{json .}}",
];

/**
 * Parses Docker human sizes with SI units for MB/GB (via {@link parseDockerHumanSize}).
 * Prefers the container virtual size when present (writable + image layers).
 */
export function parseSizeToBytes(sizeStr: string): number {
  return parseExtractedSize(extractContainerSizeTarget(sizeStr, true));
}

/**
 * Writable container layer only (the size before `(virtual …)`).
 * Use when image sizes are already counted separately so layers are not double-counted.
 */
export function parseContainerWritableSizeToBytes(sizeStr: string): number {
  return parseExtractedSize(extractContainerSizeTarget(sizeStr, false));
}

/**
 * Parses a `docker system df -v` volume/image Size field.
 * Returns `null` when Docker reports the size as unavailable (`N/A`, `-`, or blank).
 */
export function parseDfReportedSizeToBytes(sizeStr: string): number | null {
  const trimmed = sizeStr.trim();
  if (!trimmed || UNAVAILABLE_SIZE.test(trimmed)) return null;
  return parseDockerHumanSize(trimmed);
}

export function formatEstimatedSize(bytes: number | null): string {
  return bytes === null ? "unknown" : formatBytes(bytes);
}

/**
 * Parses `docker system df -v --format '{{json .}}'` into per-volume and per-image byte maps.
 * Image keys match `repository:tag` as listed by `docker images --format '{{.Repository}}:{{.Tag}}'`.
 * Map values are `null` when Docker reported an unavailable size for that row.
 */
export function parseSystemDfVerboseSizes(output: string): {
  volumeBytes: Map<string, number | null>;
  imageBytes: Map<string, number | null>;
} {
  const volumeBytes = new Map<string, number | null>();
  const imageBytes = new Map<string, number | null>();
  const trimmed = output.trim();
  if (!trimmed) return { volumeBytes, imageBytes };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { volumeBytes, imageBytes };
  }
  if (!parsed || typeof parsed !== "object") return { volumeBytes, imageBytes };
  const data = parsed as {
    Volumes?: Array<{ Name?: string; Size?: string }>;
    Images?: Array<{ Repository?: string; Tag?: string; Size?: string }>;
  };
  for (const volume of data.Volumes ?? []) {
    const name = volume.Name?.trim();
    if (!name) continue;
    volumeBytes.set(name, parseDfReportedSizeToBytes(volume.Size ?? ""));
  }
  for (const image of data.Images ?? []) {
    const repository = (image.Repository ?? "").trim();
    const tag = (image.Tag ?? "").trim();
    if (!repository || repository === "<none>") continue;
    const ref = tag && tag !== "<none>" ? `${repository}:${tag}` : repository;
    imageBytes.set(ref, parseDfReportedSizeToBytes(image.Size ?? ""));
  }
  return { volumeBytes, imageBytes };
}

/** Sums mapped sizes; `null` if any name is missing from the map or has an unavailable size. */
function sumKnownSizes(names: string[], sizes: Map<string, number | null>): number | null {
  let total = 0;
  for (const name of names) {
    if (!sizes.has(name)) return null;
    const value = sizes.get(name);
    if (value === null || value === undefined) return null;
    total += value;
  }
  return total;
}

export function extractProjectRootFromWorkingDir(workingDir: string): string {
  const norm = workingDir.replace(/\\/g, "/");
  const fliskOutIdx = norm.indexOf("/.flisk/.flisk-out");
  if (fliskOutIdx > 0) {
    return norm.slice(0, fliskOutIdx);
  }
  const autoIdx = norm.lastIndexOf("/.autogenerated");
  if (autoIdx > 0) {
    const beforeAuto = norm.slice(0, autoIdx);
    const servicesIdx = beforeAuto.indexOf("/services/");
    if (servicesIdx > 0) {
      return beforeAuto.slice(0, servicesIdx);
    }
    return beforeAuto;
  }
  return norm;
}

export function isPathStale(
  path: string,
  pathChecker: (p: string) => boolean = existsSync,
): boolean {
  if (!path) return false;
  if (pathChecker(path)) return false;
  const root = extractProjectRootFromWorkingDir(path);
  if (pathChecker(root)) return false;
  return true;
}

/**
 * Discovers projects whose recorded directory no longer exists on disk, but whose Docker containers,
 * volumes, or networks remain (#3119).
 *
 * The four independent listings are read once, together, and shared with the recorded-project purge scan.
 * Strictly read-only: never deletes any Docker resource or file.
 */
interface ProjectEntry {
  name: string;
  recordedPath: string;
  containers: string[];
  volumes: string[];
  networks: string[];
  images: string[];
}

export async function findStaleProjects(options?: {
  commandRunner?: CommandRunner;
  pathChecker?: (p: string) => boolean;
  /** Projects recorded by `flisk up` (default: ~/.flisk/projects). */
  records?: ProjectRecord[];
  /** Whether a folder still holds the project (default: reads its .flisk/project.json). */
  holds?: (root: string, name: string) => boolean;
}): Promise<StaleProjectsReport> {
  const runner = options?.commandRunner ?? defaultRun;

  const dockerOutputCache = new Map<string, Promise<string>>();
  const cachedDocker = (args: string[]): Promise<string> => {
    const key = JSON.stringify(args);
    let pending = dockerOutputCache.get(key);
    if (!pending) {
      // A runner may throw synchronously; turn that into a rejection the callers already catch.
      pending = Promise.resolve().then(() => runner("docker", args));
      dockerOutputCache.set(key, pending);
    }
    return pending;
  };

  const pathChecker = options?.pathChecker ?? existsSync;
  const records = options?.records ?? readProjectRecords();
  const holds = options?.holds ?? folderHoldsProject;

  const listings = await readDockerListings((args) => cachedDocker(args));
  const containerRows = parseContainerRows(listings.containers);
  const volumeRows = parseVolumeRows(listings.volumes);
  const networkRows = parseNetworkRows(listings.networks);
  const imageRefs = parseImageRefs(listings.images);

  // Only recorded projects whose folders are gone read ancestor listings, so skip those calls otherwise.
  const staleRecords = records.filter((record) => isRecordStale(record, holds));

  // Shared images still need their ancestor check, but never a second copy of the four listings.
  const ancestorOutputs = new Map<string, string>();
  const ancestorRefs = staleRecords.length > 0 ? [...new Set(sharedInfraImageRefs(imageRefs))] : [];
  await Promise.all(
    ancestorRefs.map(async (ref) => {
      const args = ["ps", "-a", "--filter", `ancestor=${ref}`, "--format", "{{.Names}}"];
      ancestorOutputs.set(JSON.stringify(args), await cachedDocker(args).catch(() => ""));
    }),
  );
  const ancestorDocker: DockerRun = (args) => {
    const output = ancestorOutputs.get(JSON.stringify(args));
    if (output === undefined) {
      throw new FliskError(`Unexpected Docker call: ${args.join(" ")}`, [
        "Retry `flisk projects --stale`, or run `flisk doctor` to verify Docker access.",
      ]);
    }
    return output;
  };

  const projectsByName = new Map<string, ProjectEntry>();
  // Docker objects already attributed to a recorded project, so the label scans below do not list them twice.
  const claimed = new Set<string>();

  const getOrCreate = (name: string, recordedPath: string) => {
    let p = projectsByName.get(name);
    if (!p) {
      p = {
        name,
        recordedPath,
        containers: [],
        volumes: [],
        networks: [],
        images: [],
      };
      projectsByName.set(name, p);
    }
    if (!p.recordedPath && recordedPath) {
      p.recordedPath = recordedPath;
    }
    return p;
  };

  // 0. Projects recorded by `flisk up` whose folders are all gone. Volumes carry no folder, so after `flisk down` (no
  // containers left) this is the only way to tell a deleted project's database volume from a stopped project's.
  const knownNames = records.map((record) => record.name);
  // Kept apart from projectsByName so the label scans below can never add a non-Flisk object to a project --prune deletes.
  const recordedEntries: ProjectEntry[] = [];
  for (const record of staleRecords) {
    const found = listProjectArtifacts(
      record.name,
      { stacks: record.stacks, knownNames, roots: record.roots },
      ancestorDocker,
      listings,
    );
    recordedEntries.push({
      name: record.name,
      recordedPath: record.roots[record.roots.length - 1] ?? "",
      containers: found.containers,
      volumes: found.volumes,
      networks: found.networks,
      images: found.images,
    });
    for (const name of [...found.containers, ...found.volumes, ...found.networks])
      claimed.add(name);
  }

  // Track currently running container names once so both recorded and unrecorded entries can tell
  // active stacks apart from stopped leftovers (#198).
  const runningContainers = new Set(
    containerRows
      .filter((row) => isContainerRunning(row.state))
      .map((row) => row.names || row.id || "container"),
  );

  // Raw `docker ps` Size fields keyed by container name (parsed when summing).
  const containerSizeByName = new Map<string, string>();
  for (const row of containerRows) {
    const label = row.names || row.id;
    if (!label || !row.size) continue;
    containerSizeByName.set(label, row.size.trim());
  }

  // 1. Containers
  for (const { id, names, composeProject, composeDir, fliskProject, fliskDir } of containerRows) {
    const workingDir = fliskDir || composeDir;
    const projectName = fliskProject || composeProject;
    if (!workingDir && !projectName) continue;
    if (claimed.has(names)) continue;

    const recordedPath = workingDir ? extractProjectRootFromWorkingDir(workingDir.trim()) : "";
    if (workingDir && isPathStale(workingDir.trim(), pathChecker)) {
      const projKey = projectName || recordedPath;
      const entry = getOrCreate(projKey, recordedPath);
      const containerLabel = names || id || "container";
      if (!entry.containers.includes(containerLabel)) {
        entry.containers.push(containerLabel);
      }
    }
  }

  // 2. Volumes
  for (const { name: volName, composeProject, composeDir, fliskProject, fliskDir } of volumeRows) {
    if (claimed.has(volName)) continue;
    const workingDir = fliskDir || composeDir;
    const projectName = fliskProject || composeProject;

    if (workingDir && isPathStale(workingDir.trim(), pathChecker)) {
      const recordedPath = extractProjectRootFromWorkingDir(workingDir.trim());
      const projKey = projectName || recordedPath;
      const entry = getOrCreate(projKey, recordedPath);
      if (!entry.volumes.includes(volName)) {
        entry.volumes.push(volName);
      }
    } else if (projectName && projectsByName.has(projectName)) {
      const entry = projectsByName.get(projectName);
      if (entry && !entry.volumes.includes(volName)) {
        entry.volumes.push(volName);
      }
    }
  }

  // 3. Networks
  for (const { name: netName, composeProject, composeDir, fliskProject, fliskDir } of networkRows) {
    if (claimed.has(netName)) continue;
    const workingDir = fliskDir || composeDir;
    const projectName = fliskProject || composeProject;

    if (workingDir && isPathStale(workingDir.trim(), pathChecker)) {
      const recordedPath = extractProjectRootFromWorkingDir(workingDir.trim());
      const projKey = projectName || recordedPath;
      const entry = getOrCreate(projKey, recordedPath);
      if (!entry.networks.includes(netName)) {
        entry.networks.push(netName);
      }
    } else if (projectName && projectsByName.has(projectName)) {
      const entry = projectsByName.get(projectName);
      if (entry && !entry.networks.includes(netName)) {
        entry.networks.push(netName);
      }
    }
  }

  const staleProjects: StaleProject[] = [];
  let totalContainers = 0;
  let totalVolumes = 0;
  let totalNetworks = 0;
  let totalImages = 0;
  let totalSizeBytes: number | null = 0;
  let sizeUnknown = false;

  const entries = [
    ...recordedEntries.map((entry) => ({ entry, recorded: true })),
    ...[...projectsByName.values()].map((entry) => ({ entry, recorded: false })),
  ].sort((a, b) => a.entry.name.localeCompare(b.entry.name));

  // Volume and image sizes need `docker system df -v`; skip the call when nothing owns either.
  const needsDiskSizes = entries.some(
    ({ entry }) => entry.volumes.length > 0 || entry.images.length > 0,
  );
  let volumeBytes: Map<string, number | null> | null = null;
  let imageBytes: Map<string, number | null> | null = null;
  if (needsDiskSizes) {
    try {
      const dfOutput = await cachedDocker([...SYSTEM_DF_VERBOSE_JSON_ARGS]);
      const parsed = parseSystemDfVerboseSizes(dfOutput);
      volumeBytes = parsed.volumeBytes;
      imageBytes = parsed.imageBytes;
    } catch {
      volumeBytes = null;
      imageBytes = null;
    }
  }

  for (const { entry: p, recorded } of entries) {
    // Unrecorded Compose projects only matter if Docker still holds leftovers; recorded entries whose
    // folders are gone are always stale so `--stale` surfaces them and `--prune` forgets the registry file.
    // When a Docker listing failed, an empty inventory proves nothing: keep the record rather than offer to forget it.
    if (countArtifacts(p) === 0 && (!recorded || listings.failed)) {
      continue;
    }
    totalContainers += p.containers.length;
    totalVolumes += p.volumes.length;
    totalNetworks += p.networks.length;
    totalImages += p.images.length;

    const ownsVolumesOrImages = p.volumes.length > 0 || p.images.length > 0;
    let estimatedSizeBytes: number | null = 0;
    if (ownsVolumesOrImages && (volumeBytes === null || imageBytes === null)) {
      // Volumes/images exist but Docker could not report sizes: never claim "0 B" (#199).
      estimatedSizeBytes = null;
      sizeUnknown = true;
    } else {
      // When images are counted from df, use writable container sizes only — virtual already
      // includes the image's read-only layers and would double-count.
      const countingImagesSeparately = Boolean(imageBytes && p.images.length > 0);
      let bytes = 0;
      for (const name of p.containers) {
        const raw = containerSizeByName.get(name);
        if (!raw) continue;
        bytes += countingImagesSeparately
          ? parseContainerWritableSizeToBytes(raw)
          : parseSizeToBytes(raw);
      }
      if (volumeBytes && p.volumes.length > 0) {
        const volumeTotal = sumKnownSizes(p.volumes, volumeBytes);
        if (volumeTotal === null) {
          estimatedSizeBytes = null;
          sizeUnknown = true;
        } else {
          bytes += volumeTotal;
        }
      }
      if (estimatedSizeBytes !== null && imageBytes && p.images.length > 0) {
        const imageTotal = sumKnownSizes(p.images, imageBytes);
        if (imageTotal === null) {
          estimatedSizeBytes = null;
          sizeUnknown = true;
        } else {
          bytes += imageTotal;
        }
      }
      if (estimatedSizeBytes !== null) {
        estimatedSizeBytes = bytes;
        if (totalSizeBytes !== null) {
          totalSizeBytes += bytes;
        }
      }
    }

    const running = p.containers.some((name) => runningContainers.has(name));
    staleProjects.push({
      name: p.name,
      recordedPath: p.recordedPath,
      containers: p.containers,
      volumes: p.volumes,
      networks: p.networks,
      images: p.images,
      recorded,
      running,
      containerCount: p.containers.length,
      volumeCount: p.volumes.length,
      networkCount: p.networks.length,
      imageCount: p.images.length,
      estimatedSizeBytes,
      estimatedSize: formatEstimatedSize(estimatedSizeBytes),
      // Never point a project with running containers at `--prune`: the folder may only have been
      // moved or renamed while the stack is still up (#198). Otherwise `--prune` only deletes Flisk
      // recorded projects, and another Compose project gets its own `docker compose down` command.
      cleanupCommand: running
        ? ""
        : recorded
          ? "flisk projects --stale --prune"
          : `docker compose -p ${p.name} down`,
    });
  }

  if (sizeUnknown) {
    totalSizeBytes = null;
  }

  return {
    ...(listings.failed ? { dockerQueryFailed: true } : {}),
    staleProjects,
    totalContainers,
    totalVolumes,
    totalNetworks,
    totalImages,
    totalProjects: staleProjects.length,
    totalSizeBytes,
    totalSize: formatEstimatedSize(totalSizeBytes),
  };
}

export interface PrunedStaleProject {
  name: string;
  removed: ProjectArtifacts;
  kept: PurgeResult["kept"];
  /** Why the `flisk up` record could not be deleted, when it could not. */
  recordError?: string;
}

/**
 * Deletes what {@link findStaleProjects} listed for each stopped stale project `flisk up` recorded: containers, then
 * volumes, networks and images. Projects with running containers are excluded by default unless `force` is true (#198);
 * unrecorded ones are left alone and named in `skipped`. A project whose objects were all removed is also dropped from
 * the `flisk up` record, so it is not reported again.
 */
export function pruneStaleProjects(
  staleProjects: StaleProject[],
  options: { docker?: DockerRun; forget?: (name: string) => void; force?: boolean } = {},
): { projects: PrunedStaleProject[]; skipped: string[]; skippedRunning: string[] } {
  const forget = options.forget ?? ((name: string) => forgetProject(name));
  const force = Boolean(options.force);
  const projects: PrunedStaleProject[] = [];
  const skippedRunning: string[] = [];
  // Re-check live container states right before pruning so a stack started after `--stale` ran
  // (e.g. while reading the prompt) cannot be force-removed and lose its volumes (#198).
  const needLiveCheck =
    !force &&
    staleProjects.some((stale) => stale.recorded && !stale.running && stale.containers.length > 0);
  const liveActiveContainers = needLiveCheck
    ? listActiveContainerNames(options.docker)
    : new Set<string>();
  for (const project of staleProjects.filter((stale) => stale.recorded)) {
    const isActiveNow =
      project.running || project.containers.some((name) => liveActiveContainers.has(name));
    if (isActiveNow && !force) {
      skippedRunning.push(project.name);
      continue;
    }
    const result = removeProjectArtifacts(
      {
        containers: project.containers,
        volumes: project.volumes,
        networks: project.networks,
        images: project.images,
      },
      options.docker,
      { forceContainers: force },
    );
    let recordError: string | undefined;
    if (result.kept.length === 0) {
      try {
        forget(project.name);
      } catch (error) {
        recordError = error instanceof Error ? error.message : String(error);
      }
    }
    projects.push({
      name: project.name,
      removed: result.removed,
      kept: result.kept,
      ...(recordError ? { recordError } : {}),
    });
  }
  return {
    projects,
    skipped: staleProjects.filter((stale) => !stale.recorded).map((stale) => stale.name),
    skippedRunning,
  };
}

/**
 * Removes the images of recorded projects whose folders are all gone, so a deleted project does not hold its images
 * until someone runs `flisk projects --stale --prune`. Images only: a build brings them back, a volume it cannot.
 * `docker image rm` refuses an image a container still uses. Never throws.
 */
export function removeStaleProjectImages(
  options: {
    docker?: DockerRun;
    records?: ProjectRecord[];
    holds?: (root: string, name: string) => boolean;
  } = {},
): string[] {
  try {
    const records = options.records ?? readProjectRecords();
    const stale = records.filter((record) =>
      isRecordStale(record, options.holds ?? folderHoldsProject),
    );
    // Folder checks only: a machine with no deleted project makes no Docker call.
    if (stale.length === 0) return [];
    const docker = options.docker ?? defaultDockerSync;
    const listings = {
      containers: "",
      volumes: "",
      networks: "",
      images: docker(["images", "--format", "{{.Repository}}:{{.Tag}}"]),
    };
    const knownNames = records.map((record) => record.name);
    const found = stale.flatMap(
      (record) =>
        listProjectArtifacts(
          record.name,
          { stacks: record.stacks, knownNames, roots: record.roots },
          () => "",
          listings,
        ).images,
    );
    // An image shared by every project is never one deleted project's to remove.
    const shared = new Set(sharedInfraImageRefs(found));
    const images = [...new Set(found)].filter((ref) => !shared.has(ref));
    return removeProjectArtifacts({ containers: [], volumes: [], networks: [], images }, docker)
      .removed.images;
  } catch {
    return [];
  }
}
