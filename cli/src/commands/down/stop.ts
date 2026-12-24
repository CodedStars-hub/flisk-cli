// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import chalk from "chalk";
import { readProjectConfig } from "../../generator/template-engine.js";
import {
  type CheckoutDatabaseDrop,
  dropCheckoutDatabases,
} from "../../utils/checkout-database-purge.js";
import { exportCheckoutEnv } from "../../utils/checkout-id.js";
import { formatBytes, trimColimaAndMeasure } from "../../utils/colima-disk.js";
import { checkoutDatabaseSuffix } from "../../utils/database-name.js";
import { pruneDockerBuildCache } from "../../utils/docker-build-cache.js";
import {
  type ComposeFallbackResult,
  planProjectNetworkPrune,
  projectComposeProjects,
  pruneProjectNetworks,
  stopProjectComposeProjects,
  stopProjectTiltUp,
  waitForTiltUpExit,
} from "../../utils/down-cleanup.js";
import { FliskError, handleTiltFailure } from "../../utils/errors.js";
import { inferNodeProject, inferredStateRoot } from "../../utils/inferred-node-project.js";
import { createJsonEmitter, type JsonError } from "../../utils/json-output.js";
import { type NativeStopResult, stopNativeRun } from "../../utils/native-runtime.js";
import { findProjectRoot } from "../../utils/paths.js";
import {
  findForeignContainerOwners,
  findOtherRecordedFolders,
  purgeOwnerRefusal,
} from "../../utils/project-owner.js";
import {
  countArtifacts,
  type PurgeResult,
  removeProjectArtifacts,
} from "../../utils/project-purge.js";
import { projectNameAt, readProjectRecords } from "../../utils/project-registry.js";
import { promptConfirm } from "../../utils/prompt.js";
import { buildTiltDownArgs, getTiltfilePath, runTilt } from "../../utils/tilt.js";
import { pruneSupersededTiltImages } from "../../utils/tilt-images.js";
import { allStackNames } from "./find.js";
import { describeArtifacts, projectArtifacts } from "./verify.js";

/**
 * The failure `down` reports when a `flisk up` supervisor survived SIGKILL: the run is not stopped, so the JSON result
 * is not ok and the exit status is 1 (set by the caller).
 */
export function supervisorSurvivalError(stopped: NativeStopResult): JsonError {
  return {
    code: "DOWN_FAILED",
    message: `flisk up (pid ${stopped.supervisorPid}) is still running after SIGKILL; the local run is not stopped.`,
    suggestions: ["Stop that process yourself, then run flisk down again."],
  };
}

/** The human summary of a native stop: what stopped, a stale record, and live processes left alone because they were not proven Flisk's. */
export function printNativeStop(stopped: NativeStopResult, scope: "folder" | "project"): void {
  if (stopped.stale) {
    console.log(
      chalk.gray(
        "Stale run record, nothing to stop: its processes are gone or their pids now belong to other programs.",
      ),
    );
  } else if (stopped.supervisorSurvived) {
    console.log(
      chalk.red(
        `Not stopped: flisk up (pid ${stopped.supervisorPid}) is still running after SIGKILL. Its run record is kept; stop that process yourself, then run down again.`,
      ),
    );
  } else if (stopped.wasRunning) {
    console.log(chalk.blue(`Stopped local processes: ${stopped.services.join(", ")}`));
  } else {
    console.log(chalk.gray(`Nothing is running for this ${scope}.`));
  }
  if (stopped.unverified?.length) {
    const list = stopped.unverified.map(({ name, pid }) => `${name} (pid ${pid})`).join(", ");
    console.log(
      chalk.yellow(
        `These processes were not stopped because the run record cannot prove Flisk started them: ${list}. ` +
          "Check them and stop them yourself if they are this project's.",
      ),
    );
  }
}

/**
 * `--purge` and `--prune-networks` remove Docker objects; a project that runs as local processes has none
 * (#3697). Name the flags that were passed instead of silently ignoring them.
 */
export function dockerOnlyFlagsNote(options: {
  purge?: boolean;
  pruneNetworks?: boolean;
}): string | undefined {
  const flags = [
    options.purge ? "--purge" : undefined,
    options.pruneNetworks ? "--prune-networks" : undefined,
  ].filter((flag): flag is string => Boolean(flag));
  if (flags.length === 0) return undefined;
  return `${flags.join(" and ")} ${flags.length === 1 ? "only applies" : "only apply"} to Docker/Tilt projects; nothing was removed from Docker.`;
}

/**
 * A folder that looks like a Node project but has no `.flisk/project.json` still gets its recorded local run stopped
 * with `flisk down`, so the command works before `flisk import`. Returns true when the command was handled here.
 */
export async function stopInferredProject(options: {
  project?: string;
  json?: boolean;
  dryRun?: boolean;
  purge?: boolean;
  pruneNetworks?: boolean;
}): Promise<boolean> {
  const guess = inferNodeProject(process.cwd());
  if (!guess || options.project) return false;
  const emitInferred = options.json ? createJsonEmitter("DOWN_FAILED", "flisk down") : undefined;
  const dockerOnly = dockerOnlyFlagsNote(options);
  const stateRoot = inferredStateRoot(process.cwd());
  if (options.dryRun) {
    emitInferred?.({
      ok: true,
      dryRun: true,
      runtime: "native",
      inferred: true,
      ...(dockerOnly ? { warnings: [dockerOnly] } : {}),
    });
    if (!options.json) {
      console.log(chalk.gray("Dry run - not stopping the local process of this folder"));
      if (dockerOnly) console.log(chalk.gray(dockerOnly));
    }
    return true;
  }
  const stopped = await stopNativeRun(stateRoot);
  const survived = stopped.supervisorSurvived === true;
  if (survived) process.exitCode = 1;
  emitInferred?.(
    {
      ok: !survived,
      runtime: "native",
      idle: !stopped.wasRunning,
      inferred: true,
      stopped: stopped.services,
      ...(stopped.stale ? { stale: true } : {}),
      ...(stopped.unverified?.length ? { unverified: stopped.unverified } : {}),
      ...(dockerOnly ? { warnings: [dockerOnly] } : {}),
    },
    survived ? [supervisorSurvivalError(stopped)] : [],
  );
  if (!options.json) {
    printNativeStop(stopped, "folder");
    if (dockerOnly) console.log(chalk.gray(dockerOnly));
  }
  return true;
}

/**
 * `--purge` deletes the volume, networks and images of the project NAME. Another folder with the same name uses them too
 * (#3961), so refuse while a container or a recorded folder outside this one owns them; the refusal is the exit error.
 */
export function purgeOwnershipRefusal(projectRoot: string): FliskError | undefined {
  const name = projectNameAt(projectRoot);
  if (!name) return undefined;
  const records = readProjectRecords();
  const stacks = [
    ...new Set([
      ...(records.find((record) => record.name === name)?.stacks ?? []),
      ...(allStackNames() ?? []),
    ]),
  ];
  const refusal = purgeOwnerRefusal(
    name,
    findForeignContainerOwners(name, stacks, projectRoot),
    findOtherRecordedFolders(name, projectRoot),
  );
  return refusal ? new FliskError(refusal.message, refusal.suggestions) : undefined;
}

/** What `stopTiltStack` reports back: the `tilt up` pids it stopped and the Compose fallback it ran, if `tilt down` failed. */
export interface TiltStopOutcome {
  stoppedTilt: number[];
  composeFallback?: ComposeFallbackResult & { tiltDownExitCode: number };
}

/**
 * Stop this project's Tilt runtime: end `tilt up` first (it would re-create what `tilt down` removes), run `tilt down`,
 * and when the Tiltfile no longer evaluates (stale after an upgrade, a broken edit) stop the project's Compose projects
 * directly (#2899). `idle` skips the Tilt calls for a project already known down that still has cleanup flags.
 */
export async function stopTiltStack(
  projectRoot: string,
  options: { idle: boolean; json: boolean; verbose: boolean },
): Promise<TiltStopOutcome> {
  const tiltArgs = buildTiltDownArgs({
    focusTargets: allStackNames(),
  });

  // Stop `tilt up` first: `tilt down` does not end it, and a live Tilt re-creates the containers `tilt down` just removed.
  let stoppedTilt: number[] = [];
  if (!options.idle) {
    try {
      const tiltfile = getTiltfilePath();
      stoppedTilt = stopProjectTiltUp(tiltfile);
      if (stoppedTilt.length > 0) await waitForTiltUpExit(tiltfile);
    } catch {
      // Not fatal: the containers are already down.
    }
  }
  if (stoppedTilt.length > 0 && !options.json) {
    console.log(chalk.gray(`Stopped tilt up (pid ${stoppedTilt.join(", ")}).`));
  }

  if (!options.idle && !options.json) console.log(chalk.blue("Stopping all tilt resources..."));

  if (!options.idle && options.verbose && !options.json) {
    console.log(chalk.gray("Running: tilt down -f .flisk/.flisk-out/Tiltfile"));
  }

  if (!options.idle) exportCheckoutEnv(projectRoot);

  // Idle with a purge/prune flag: skip the Tiltfile load and go straight to the cleanup steps.
  const result = options.idle
    ? { exitCode: 0 }
    : await runTilt("down", tiltArgs, {
        verbose: options.verbose && !options.json,
        inheritStdio: !options.json,
      });

  // `tilt down` evaluates the Tiltfile, so a Tiltfile that fails leaves the stack running.
  let composeFallback: (ComposeFallbackResult & { tiltDownExitCode: number }) | undefined;
  if (result.exitCode !== 0) {
    let fallback: ComposeFallbackResult;
    try {
      fallback = stopProjectComposeProjects(projectRoot);
    } catch {
      handleTiltFailure("down", result.exitCode);
    }
    if (fallback.failed.length > 0) {
      for (const failed of fallback.failed) {
        console.error(chalk.red(`Could not stop Compose project ${failed.name}: ${failed.reason}`));
      }
      handleTiltFailure("down", result.exitCode);
    }
    composeFallback = { ...fallback, tiltDownExitCode: result.exitCode };
    if (!options.json) {
      console.log(
        chalk.yellow(
          fallback.stopped.length > 0
            ? `tilt down failed (exit ${result.exitCode}); stopped this project's containers with docker compose down instead: ${fallback.stopped.join(", ")}`
            : `tilt down failed (exit ${result.exitCode}); no containers of this project are left to stop.`,
        ),
      );
    }
  }
  return { stoppedTilt, composeFallback };
}

/**
 * Remove this project's networks that no container uses. `isExplicit` is true when the user passed `--prune-networks`;
 * the run that happens after every `flisk down` stays quiet about networks Docker keeps and about a Docker that cannot
 * be asked.
 */
export function pruneNetworksOrWarn(
  json: boolean,
  isExplicit: boolean,
  networkNames?: readonly string[],
): ReturnType<typeof pruneProjectNetworks> | undefined {
  const root = findProjectRoot();
  if (!root) return undefined;
  try {
    const result = networkNames
      ? pruneProjectNetworks(readProjectConfig(root).project.name, undefined, networkNames)
      : pruneProjectNetworks(readProjectConfig(root).project.name);
    if (!json) {
      if (result.removed.length > 0) {
        console.log(chalk.gray(`Removed networks: ${result.removed.join(", ")}`));
      }
      if (isExplicit) {
        for (const kept of result.kept) {
          console.log(chalk.yellow(`Kept network ${kept.name}: ${kept.reason}`));
        }
      }
    }
    return result;
  } catch (err) {
    if (!json && isExplicit) {
      console.log(chalk.yellow(`Could not remove networks: ${(err as Error).message}`));
    }
    return undefined;
  }
}

/** What `--prune-networks` would remove and keep, for `--dry-run`; undefined when the networks cannot be checked. */
export function planNetworkPruneOrWarn(
  projectRoot: string,
  json: boolean,
): ReturnType<typeof planProjectNetworkPrune> | undefined {
  try {
    // `down` stops this project's stacks before it prunes, so their containers do not keep a network.
    return planProjectNetworkPrune(
      readProjectConfig(projectRoot).project.name,
      undefined,
      projectComposeProjects(projectRoot),
    );
  } catch (err) {
    if (!json) {
      console.log(chalk.yellow(`Could not check networks: ${(err as Error).message}`));
    }
    return undefined;
  }
}

/**
 * Drop this checkout's logical databases from the project's shared Postgres container.
 * Run before `tilt down` so the container is still alive instead of already removed (#984).
 */
export function dropProjectCheckoutDatabases(
  projectRoot: string,
): CheckoutDatabaseDrop | undefined {
  let name: string;
  try {
    name = readProjectConfig(projectRoot).project.name.toLowerCase();
  } catch {
    return undefined;
  }
  return dropCheckoutDatabases(name, checkoutDatabaseSuffix(projectRoot));
}

function didPurgeFail(
  found: NonNullable<ReturnType<typeof projectArtifacts>>,
  result: PurgeResult,
  databases: CheckoutDatabaseDrop,
): boolean {
  if (result.kept.length > 0 || databases.kept.length > 0) return true;
  if (!databases.skipped) return false;
  // When the shared volume is kept for another checkout, dropping this checkout's databases was required.
  if (found.sharedVolumeProtected) return true;
  // For a sole checkout, an absent container is only harmless when no Postgres volume was left behind;
  // any other skip reason (Docker/Postgres error) is a failure.
  return databases.skipped !== "The shared Postgres container does not exist";
}

/** Delete this checkout's databases and this project's Docker volumes, networks and images for `--purge`; undefined when the project name cannot be read. */
export function purgeOrWarn(
  projectRoot: string,
  json: boolean,
  preDroppedDatabases?: CheckoutDatabaseDrop,
): (PurgeResult & { databases?: CheckoutDatabaseDrop; failed: boolean }) | undefined {
  const found = projectArtifacts(projectRoot);
  if (!found) {
    if (!json) console.log(chalk.yellow("Could not read the project name; nothing purged."));
    return undefined;
  }
  const databases =
    preDroppedDatabases ?? dropCheckoutDatabases(found.name, checkoutDatabaseSuffix(projectRoot));
  const result = removeProjectArtifacts(found.artifacts);
  const failed = didPurgeFail(found, result, databases);
  if (!json) {
    if (databases.dropped.length > 0) {
      console.log(
        chalk.gray(
          `Dropped ${found.name} databases of this checkout: ${databases.dropped.join(", ")}`,
        ),
      );
    }
    if (databases.skipped)
      console.log(chalk.yellow(`Could not drop checkout databases: ${databases.skipped}`));
    for (const kept of databases.kept) {
      console.log(chalk.yellow(`Kept database ${kept.name}: ${kept.reason}`));
    }
    const removed = describeArtifacts(result.removed);
    console.log(
      removed.length > 0
        ? chalk.gray(
            `Removed ${countArtifacts(result.removed)} Docker objects of ${found.name}:\n  ${removed.join("\n  ")}`,
          )
        : chalk.gray(`No volumes, networks or images of ${found.name} are left.`),
    );
    for (const kept of result.kept) {
      console.log(chalk.yellow(`Kept ${kept.kind.slice(0, -1)} ${kept.name}: ${kept.reason}`));
    }
    if (failed) {
      console.log(
        chalk.red("Purge failed: some project data or Docker objects could not be removed."),
      );
    }
  }
  return { ...result, databases, failed };
}

/** The `--prune-cache` outcome folded into the JSON emit: reclaimed space, or why the prune was skipped. */
export interface CachePruneResult {
  until: string;
  reclaimed?: string;
  hostReturned?: string;
  skipped?: boolean;
  reason?: string;
}

/**
 * Prune Docker build cache older than `cacheUntil`, with the shared-machine warning and confirmation it needs.
 * The cache is shared across every project on this machine, so a non-terminal run or `--json` skips rather than
 * prompts; after the prune the freed space inside the Colima VM is trimmed back to the Mac where possible.
 */
export async function pruneBuildCacheWithConsent(
  cacheUntil: string,
  options: { json: boolean; yes: boolean },
): Promise<CachePruneResult | undefined> {
  let result: CachePruneResult | undefined;
  let confirmed = Boolean(options.yes);
  if (!confirmed) {
    if (options.json || !process.stdin.isTTY) {
      result = {
        until: cacheUntil,
        skipped: true,
        reason: "confirmation required; run in a terminal or pass --yes",
      };
      if (!options.json) {
        console.log(
          chalk.yellow(
            "Skipping Docker build cache prune: confirmation required; run in a terminal or pass --yes.",
          ),
        );
      }
    } else {
      console.log(
        chalk.yellow(
          "Notice: Docker build cache is shared across all projects on this machine.\nPruning it affects other projects and may increase subsequent build times.",
        ),
      );
      try {
        confirmed = await promptConfirm({
          message: `Prune Docker build cache older than ${cacheUntil}?`,
          initial: false,
        });
      } catch {
        confirmed = false;
      }
      if (!confirmed) {
        result = { until: cacheUntil, skipped: true, reason: "not confirmed" };
        console.log(chalk.gray("Skipped Docker build cache prune."));
      }
    }
  }

  if (confirmed) {
    try {
      const pruned = await pruneDockerBuildCache({ until: cacheUntil });
      result = { until: cacheUntil, reclaimed: pruned.reclaimed };
      if (!options.json) {
        console.log(
          chalk.gray(
            `Pruned Docker build cache: ${pruned.reclaimed} reclaimed (filter: until=${cacheUntil}).`,
          ),
        );
      }
      // Pruning frees space inside the Colima VM only; its disk file keeps its size on the Mac until it is trimmed.
      try {
        const trimmed = await trimColimaAndMeasure();
        if (trimmed) {
          const returned = formatBytes(trimmed.returnedBytes);
          result = { ...result, hostReturned: returned };
          if (!options.json) {
            console.log(chalk.gray(`Trimmed the Colima VM: ${returned} returned to the Mac.`));
          }
        }
      } catch (err) {
        if (!options.json) {
          console.log(
            chalk.yellow(
              `Could not trim the Colima VM: ${err instanceof Error ? err.message : String(err)}. The Mac keeps the freed space until you run: colima ssh -- sudo fstrim -av`,
            ),
          );
        }
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      result = { until: cacheUntil, skipped: true, reason };
      if (!options.json) {
        console.log(chalk.yellow(`Could not prune Docker build cache: ${reason}`));
      }
    }
  }
  return result;
}

/**
 * Tilt tags every build tilt-<hash> and only a running Tilt cleans them up, so superseded builds pile up
 * (a day of rebuilds held 34 GB of images). Untag all but the newest per repo; running images are refused.
 */
export async function pruneTiltImageTags(
  json: boolean,
): Promise<Awaited<ReturnType<typeof pruneSupersededTiltImages>>> {
  const tiltImages = await pruneSupersededTiltImages(1);
  if (tiltImages.removed.length > 0 && !json) {
    console.log(
      chalk.gray(
        `Removed ${tiltImages.removed.length} superseded tilt-* image(s) (up to ${(tiltImages.removedBytes / 1e9).toFixed(1)} GB).`,
      ),
    );
  }
  return tiltImages;
}
