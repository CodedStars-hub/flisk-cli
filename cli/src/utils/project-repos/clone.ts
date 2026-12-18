// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { readProjectConfig } from "../../generator/template-engine.js";
import type { RepoConfig } from "../../types/index.js";
import { errorFactories, FliskError } from "../errors.js";
import { JsonCommandError } from "../json-command.js";
import { redactRepoUrl, validateRepoDir, validateRepoList, validateRepoUrl } from "./validate.js";

export { redactRepoUrl };

const execFilePromise = promisify(execFile);
const GIT_TIMEOUT_MS = 120_000;
const REPO_CLONE_CONCURRENCY = 4;

export type GitRunner = (args: string[], options?: { cwd?: string }) => Promise<string>;

export const defaultGitRunner: GitRunner = async (args, options) => {
  const { stdout } = await execFilePromise("git", args, {
    cwd: options?.cwd,
    encoding: "utf-8",
    timeout: GIT_TIMEOUT_MS,
    windowsHide: true,
  });
  return stdout;
};

export interface CloneRepoResult {
  url: string;
  dir: string;
  cloned: boolean;
  skipped: boolean;
  failed: boolean;
  reason?: string;
}

function firstLine(error: unknown): string {
  const stderr = String((error as { stderr?: Buffer | string }).stderr ?? error).trim();
  return stderr.split(/\r?\n/)[0] ?? "";
}

/**
 * Collects the ancestors of `targetPath` that do not exist yet, from the outermost to the innermost.
 * These are exactly the directories this clone attempt may create, so a failed attempt can remove
 * them without touching a parent folder that was already present.
 */
function missingAncestors(targetPath: string, projectRoot: string): string[] {
  const missing: string[] = [];
  const root = resolve(projectRoot);
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  let current = dirname(targetPath);
  while (current !== root && current.startsWith(prefix)) {
    if (existsSync(current)) break;
    missing.unshift(current);
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return missing;
}

/** Removes empty directories created by this clone attempt, leaving pre-existing parents intact. */
function cleanupCreatedParents(paths: string[]): void {
  // Remove the deepest directory first, so each parent is empty when the loop reaches it.
  for (const path of [...paths].reverse()) {
    try {
      rmdirSync(path);
    } catch {
      // Keep the clone error as the failure; a directory that is no longer empty is left in place.
    }
  }
}

/** How the destination of a configured repository stands on disk. */
export type RepoDestinationState = "cloned" | "missing" | "not a git repo";

/**
 * Classifies a configured repository destination the same way `repos clone` decides: clone leaves
 * any existing destination untouched, and a destination counts as cloned only when it holds a
 * `.git` entry. A folder without `.git` is "not a git repo" and `repos clone` will skip it.
 */
export function classifyRepoDestination(targetPath: string): RepoDestinationState {
  if (!existsSync(targetPath)) return "missing";
  return existsSync(join(targetPath, ".git")) ? "cloned" : "not a git repo";
}

/**
 * Clones a single repository if its destination directory does not already exist.
 * Leaves existing directories untouched.
 * A failed attempt passes the parent folders it created to `cleanupParents`; a caller that runs
 * several clones at once uses it to postpone the removal until they have all finished.
 */
export async function cloneRepo(
  repo: RepoConfig,
  projectRoot: string,
  runner: GitRunner = defaultGitRunner,
  cleanupParents: (paths: string[]) => void = cleanupCreatedParents,
): Promise<CloneRepoResult> {
  const dirValidation = validateRepoDir(repo.dir, projectRoot);
  if (!dirValidation.valid || !dirValidation.targetPath) {
    throw new FliskError(`Invalid repository destination "${repo.dir}": ${dirValidation.reason}`, [
      "Specify a path relative to the project root, such as services/shop/orders-api",
    ]);
  }
  const redactedUrl = redactRepoUrl(repo.url);
  const urlValidation = validateRepoUrl(repo.url);
  if (!urlValidation.valid) {
    throw new FliskError(`Invalid repository URL "${redactedUrl}": ${urlValidation.reason}`, [
      "Specify a valid git clone URL, such as git@github.com:org/repo.git or https://github.com/org/repo.git",
    ]);
  }

  const targetPath = dirValidation.targetPath;
  if (classifyRepoDestination(targetPath) !== "missing") {
    if (!statSync(targetPath).isDirectory()) {
      throw new FliskError(
        `Cannot clone "${redactedUrl}": "${repo.dir}" exists and is not a directory`,
        ["Move or remove the file, then run flisk repos clone again"],
      );
    }
    return {
      url: redactedUrl,
      dir: repo.dir,
      cloned: false,
      skipped: true,
      failed: false,
      reason: "destination directory already exists",
    };
  }

  const createdParents = missingAncestors(targetPath, projectRoot);

  try {
    mkdirSync(dirname(targetPath), { recursive: true });
  } catch (error) {
    cleanupParents(createdParents);
    throw new FliskError(
      `Failed to create the parent directory for "${redactRepoUrl(repo.url)}" at "${repo.dir}": ${(error as Error).message}`,
      ["Check that the parent path is writable and is not a file"],
    );
  }

  // Clone into a sibling temp directory and rename it into place, so a concurrent clone of the same
  // destination is never removed by this process, and a failed clone leaves nothing at targetPath.
  const tempPath = `${targetPath}.flisk-clone-${process.pid}-${Date.now()}`;
  const gitArgs = [
    "clone",
    "--quiet",
    ...(repo.branch ? ["--branch", repo.branch] : []),
    "--",
    repo.url,
    tempPath,
  ];

  try {
    await runner(gitArgs, { cwd: projectRoot });
  } catch (error) {
    rmSync(tempPath, { recursive: true, force: true });
    cleanupParents(createdParents);
    const hint = redactRepoUrl(firstLine(error));
    throw new FliskError(
      `Failed to clone repository "${redactRepoUrl(repo.url)}" into "${repo.dir}": ${hint || "git clone failed"}`,
      [
        "Verify your Git network access and authentication (SSH keys or personal access tokens)",
        `Try cloning manually to inspect details: git clone ${redactRepoUrl(repo.url)} ${repo.dir}`,
      ],
    );
  }

  if (existsSync(targetPath)) {
    // Another process created the destination while this clone ran; keep its copy.
    rmSync(tempPath, { recursive: true, force: true });
    return {
      url: redactedUrl,
      dir: repo.dir,
      cloned: false,
      skipped: true,
      failed: false,
      reason: "destination directory already exists",
    };
  }
  renameSync(tempPath, targetPath);
  return {
    url: redactedUrl,
    dir: repo.dir,
    cloned: true,
    skipped: false,
    failed: false,
  };
}

/** One decision of a clone plan: the repository would be cloned, or its existing folder kept. */
export interface RepoClonePlanEntry {
  url: string;
  dir: string;
  branch?: string;
  action: "clone" | "keep";
  reason?: string;
}

/**
 * Reports what `flisk repos clone` would do, without creating a folder or starting git (#4256).
 * It runs the same validation as a real clone and reads only the filesystem to decide which
 * destinations are missing, so `--dry-run` fails on the same bad configuration a real run fails on.
 */
export function planRepoClones(projectRoot: string, repos?: RepoConfig[]): RepoClonePlanEntry[] {
  const repoList = repos ?? readProjectConfig(projectRoot).repos ?? [];
  if (repoList.length === 0) return [];

  const listValidation = validateRepoList(repoList, projectRoot);
  if (!listValidation.valid) {
    throw new FliskError(`Invalid repos configuration in project: ${listValidation.reason}`, [
      "Review the repos entry in .flisk/project.json",
    ]);
  }

  return repoList.map((repo) => {
    const dirValidation = validateRepoDir(repo.dir, projectRoot);
    if (!dirValidation.valid || !dirValidation.targetPath) {
      throw new FliskError(
        `Invalid repository destination "${repo.dir}": ${dirValidation.reason}`,
        ["Specify a path relative to the project root, such as services/shop/orders-api"],
      );
    }
    const redactedUrl = redactRepoUrl(repo.url);
    const urlValidation = validateRepoUrl(repo.url);
    if (!urlValidation.valid) {
      throw new FliskError(`Invalid repository URL "${redactedUrl}": ${urlValidation.reason}`, [
        "Specify a valid git clone URL, such as git@github.com:org/repo.git or https://github.com/org/repo.git",
      ]);
    }

    const identity = {
      url: redactedUrl,
      dir: repo.dir,
      ...(repo.branch ? { branch: repo.branch } : {}),
    };
    const targetPath = dirValidation.targetPath;
    if (classifyRepoDestination(targetPath) === "missing") {
      return { ...identity, action: "clone" as const };
    }
    if (!statSync(targetPath).isDirectory()) {
      throw new FliskError(
        `Cannot clone "${redactRepoUrl(repo.url)}": "${repo.dir}" exists and is not a directory`,
        ["Move or remove the file, then run flisk repos clone again"],
      );
    }
    return {
      ...identity,
      action: "keep" as const,
      reason: "destination directory already exists",
    };
  });
}

/**
 * Clones all missing repositories configured in the project.
 * A repository that fails is recorded in its result (`failed: true`) instead of
 * aborting the loop, so every configured repository is attempted and reported.
 */
export async function cloneMissingRepos(
  projectRoot: string,
  repos?: RepoConfig[],
  runner: GitRunner = defaultGitRunner,
): Promise<CloneRepoResult[]> {
  const repoList = repos ?? readProjectConfig(projectRoot).repos ?? [];
  if (repoList.length === 0) return [];

  const listValidation = validateRepoList(repoList, projectRoot);
  if (!listValidation.valid) {
    throw new FliskError(`Invalid repos configuration in project: ${listValidation.reason}`, [
      "Review the repos entry in .flisk/project.json",
    ]);
  }

  const results: CloneRepoResult[] = [];
  // Repositories can share a parent folder, so none is removed while a clone may still be using it.
  const failedParents: string[] = [];
  const cloneOne = async (repo: RepoConfig): Promise<CloneRepoResult> => {
    try {
      return await cloneRepo(repo, projectRoot, runner, (paths) => failedParents.push(...paths));
    } catch (error) {
      return {
        url: redactRepoUrl(repo.url),
        dir: repo.dir,
        cloned: false,
        skipped: false,
        failed: true,
        reason: redactRepoUrl(error instanceof Error ? error.message : String(error)),
      };
    }
  };
  // Batch the clones so network round trips overlap, but stay polite to the remote. allSettled
  // waits for every clone in a batch, so in-flight clones finish and clean up even on failure.
  for (let index = 0; index < repoList.length; index += REPO_CLONE_CONCURRENCY) {
    const chunk = repoList.slice(index, index + REPO_CLONE_CONCURRENCY);
    const settled = await Promise.allSettled(chunk.map((repo) => cloneOne(repo)));
    for (const outcome of settled) {
      if (outcome.status === "rejected") {
        throw outcome.reason;
      }
      results.push(outcome.value);
    }
  }
  // A child path is longer than its parent, so shortest first here means deepest removed first.
  cleanupCreatedParents(failedParents.sort((a, b) => a.length - b.length));
  return results;
}

/**
 * Resolves the `[dir...]` arguments of `flisk repos clone` to configured entries: no argument
 * selects every repository, and an unknown `dir` fails before anything is cloned, with the
 * valid dirs listed like the other "unknown name, here are the valid ones" errors (#4969).
 */
export function selectConfiguredRepos(
  repos: readonly RepoConfig[],
  dirs: readonly string[],
): RepoConfig[] {
  if (dirs.length === 0) return [...repos];
  const validDirs = repos.map((repo) => repo.dir);
  const unknown = dirs.filter((dir) => !validDirs.includes(dir));
  if (unknown.length > 0) {
    const error = errorFactories.unknownRepoDirs(unknown, validDirs);
    throw new JsonCommandError("UNKNOWN_REPO", error.message, error.suggestions, error.exitCode);
  }
  const requested = new Set(dirs);
  return repos.filter((repo) => requested.has(repo.dir));
}
