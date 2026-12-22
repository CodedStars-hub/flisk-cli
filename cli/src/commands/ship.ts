// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
/**
 * `flisk ship`: opens ship.flisk.si with this repository filled in, where the user signs in and presses Deploy.
 * It is the only command that leads to anything being put online (docs/design/adr-flisk-ship.md). The CLI itself
 * deploys nothing, uploads nothing and sends no credentials.
 *
 * Beta: the command exists only while FLISK_BETA_SHIP=1 (boot/beta.ts).
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import chalk from "chalk";
import { Command } from "commander";
import type { JsonCommandResult } from "../types/index.js";
import { runCommand } from "../utils/errors.js";
import { showStep } from "../utils/formatting.js";
import { JsonCommandError, runJsonCommand } from "../utils/json-command.js";
import { openUrl } from "../utils/url-actions.js";

export const SHIP_ORIGIN = "https://ship.flisk.si";
const REQUEST_TIMEOUT_MS = 10_000;

/** What GitHub shows someone who is not signed in. `unknown` means GitHub could not be asked. */
export type PublicRepository =
  | { status: "public"; commit: string }
  | { status: "empty" | "not-public" | "unknown" };

export interface ShipDependencies {
  /** Runs git in the current folder and returns trimmed stdout; rejects when git fails. */
  git: (args: string[]) => Promise<string>;
  fetch: typeof fetch;
  open: (url: string) => Promise<boolean>;
}

export interface ShipPlan {
  repository: string;
  url: string;
  warnings: string[];
}

const execFileAsync = promisify(execFile);

const defaultDependencies: ShipDependencies = {
  git: async (args) => (await execFileAsync("git", args)).stdout.trim(),
  fetch: (...args) => fetch(...args),
  open: (url) => openUrl(url),
};

/** `owner/name` of a GitHub remote URL (https, ssh or git@), or null for any other host or shape. */
export function parseGitHubRemote(remote: string): string | null {
  const path =
    /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?(?:www\.)?github\.com(?::\d+)?\/(.+)$/i.exec(
      remote,
    )?.[1] ?? /^(?:[^@/:]+@)?github\.com:(.+)$/i.exec(remote)?.[1];
  const name = path?.replace(/\/$/, "").replace(/\.git$/, "");
  return name && /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/.test(name)
    ? name
    : null;
}

/**
 * Asks GitHub for the repository the way an anonymous `git clone` does, which is how Ship reads it. A plain request
 * is used instead of `git ls-remote`, because git would add the user's own credentials and show a private repository
 * as readable.
 */
export async function readPublicRepository(
  repository: string,
  fetchFn: typeof fetch,
): Promise<PublicRepository> {
  try {
    const response = await fetchFn(
      `https://github.com/${repository}.git/info/refs?service=git-upload-pack`,
      { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
    );
    if (response.status === 401 || response.status === 403 || response.status === 404) {
      await response.body?.cancel();
      return { status: "not-public" };
    }
    if (!response.ok || !response.body) return { status: "unknown" };
    // HEAD is the first ref. A big repository lists thousands more, so stop as soon as it has been read.
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    while (!text.includes("\0")) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    await reader.cancel();
    const commit = /([0-9a-f]{40}|[0-9a-f]{64}) HEAD\0/.exec(text)?.[1];
    if (commit) return { status: "public", commit };
    return { status: text.includes("capabilities^{}") ? "empty" : "unknown" };
  } catch {
    return { status: "unknown" };
  }
}

/** True when Ship refuses visitors because its daily request limit is used up. Any other trouble is left to the browser. */
async function isShipBusy(fetchFn: typeof fetch): Promise<boolean> {
  try {
    const response = await fetchFn(`${SHIP_ORIGIN}/button.svg`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    await response.body?.cancel();
    return response.status === 429;
  } catch {
    return false;
  }
}

async function readRepository(git: ShipDependencies["git"]): Promise<string> {
  try {
    await git(["rev-parse", "--git-dir"]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new JsonCommandError("GIT_NOT_FOUND", "git is not installed or not on PATH", [
        "Install git, then run `flisk ship` again",
      ]);
    }
    throw new JsonCommandError("NOT_A_GIT_REPOSITORY", "This folder is not a git repository", [
      "Ship puts a GitHub repository online, so the project has to be on GitHub first",
      "Run `git init`, commit, and push to a public GitHub repository",
    ]);
  }
  const remote = await git(["remote", "get-url", "origin"]).catch(() => "");
  if (!remote) {
    throw new JsonCommandError("NO_GITHUB_REMOTE", 'This repository has no "origin" remote', [
      "Push it to a public GitHub repository, then run `flisk ship` again",
    ]);
  }
  const repository = parseGitHubRemote(remote);
  if (!repository) {
    // The URL is not printed: it can hold a token.
    throw new JsonCommandError("NO_GITHUB_REMOTE", 'The "origin" remote is not on github.com', [
      "Ship can only read GitHub repositories",
    ]);
  }
  return repository;
}

/** Checks that Ship can read this repository, and collects what the user should know before deploying it. */
export async function planShip({
  git,
  fetch: fetchFn,
}: Pick<ShipDependencies, "git" | "fetch">): Promise<ShipPlan> {
  const repository = await readRepository(git);
  const [published, isBusy, localCommit, changes] = await Promise.all([
    readPublicRepository(repository, fetchFn),
    isShipBusy(fetchFn),
    git(["rev-parse", "--verify", "HEAD"]).catch(() => ""),
    git(["status", "--porcelain"]).catch(() => ""),
  ]);
  if (published.status === "not-public") {
    throw new JsonCommandError(
      "REPOSITORY_NOT_PUBLIC",
      `GitHub does not show ${repository} to the public`,
      [
        "Ship can only read public repositories",
        `If the code may be public, change it at https://github.com/${repository}/settings`,
      ],
    );
  }
  if (published.status === "empty") {
    throw new JsonCommandError("REPOSITORY_EMPTY", `${repository} has no commits on GitHub yet`, [
      "Push your code, then run `flisk ship` again",
    ]);
  }
  if (isBusy) {
    throw new JsonCommandError(
      "SHIP_BUSY",
      "Ship is busy: its request limit for today is reached",
      ["Try again later; the limit resets at 00:00 UTC"],
    );
  }
  const warnings: string[] = [];
  if (published.status !== "public") {
    warnings.push("Could not ask GitHub about this repository. Ship needs it to be public.");
  } else if (published.commit !== localCommit) {
    warnings.push(
      "Your current commit is not the latest one on GitHub's default branch. Ship puts that branch online.",
    );
  }
  if (changes) {
    warnings.push("You have changes that are not committed. They will not go online.");
  }
  return { repository, url: `${SHIP_ORIGIN}/?repo=${repository}`, warnings };
}

async function shipForHumans(
  options: { open: boolean },
  dependencies: ShipDependencies,
): Promise<void> {
  const { repository, url, warnings } = await planShip(dependencies);
  showStep(`Repository: ${repository}`);
  for (const warning of warnings) console.log(chalk.yellow(`Warning: ${warning}`));
  if (!options.open) {
    console.log(`Open this page and press Deploy: ${url}`);
    return;
  }
  console.log(
    (await dependencies.open(url))
      ? `Opened ${url}\nSign in there and press Deploy.`
      : chalk.yellow(`Could not open a browser. Open ${url} yourself and press Deploy.`),
  );
}

async function shipForMachines(dependencies: ShipDependencies): Promise<JsonCommandResult> {
  return { data: { ...(await planShip(dependencies)) } };
}

export function createShipCommand(dependencies: ShipDependencies = defaultDependencies): Command {
  return new Command("ship")
    .description("Put this project's public GitHub repository online with ship.flisk.si (beta)")
    .option("--no-open", "Print the address without opening a browser")
    .option("--json", "Print one JSON envelope on stdout; implies --no-open", false)
    .addHelpText(
      "after",
      "\nOpens ship.flisk.si with your repository filled in. Nothing goes online until you press Deploy there." +
        "\nShip reads the default branch on GitHub, not the files on this computer." +
        "\n\nExamples:\n  flisk ship\n  flisk ship --no-open\n  flisk ship --json",
    )
    .action(async (options: { open: boolean; json: boolean }) => {
      if (options.json) {
        await runJsonCommand("SHIP_FAILED", "flisk ship", () => shipForMachines(dependencies));
        return;
      }
      await runCommand(() => shipForHumans(options, dependencies));
    });
}

export const shipCommand = createShipCommand();
