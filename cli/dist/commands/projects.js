// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { existsSync } from "node:fs";
import { join } from "node:path";
import chalk from "chalk";
import { Command } from "commander";
import { projectNeedsContainerFiles } from "../generator/template-engine.js";
import { attachNoPositionalHint } from "../utils/command-helpers.js";
import { MASTER_CONFIG_FILES } from "../utils/constants.js";
import { createDiscoveryContext } from "../utils/discovery-context.js";
import { findRunningFliskProjects } from "../utils/down-cleanup.js";
import { DockerNotRespondingError, errorFactories, FliskError, requireProjectRoot, runCommand, } from "../utils/errors.js";
import { formatBytes, formatCount } from "../utils/formatting.js";
import { createMachineEnvelope, writeMachineError } from "../utils/machine-output.js";
import { findProjectRoot } from "../utils/paths.js";
import { readProjectJson } from "../utils/project-reader.js";
import { addProjectOption } from "../utils/project-resolution.js";
import { promptConfirm } from "../utils/prompt.js";
import { discoverResourcesFromRoot } from "../utils/services.js";
import { findStaleProjects, pruneStaleProjects, } from "../utils/stale-projects.js";
function hasDockerObjects(project) {
    return (project.containerCount > 0 ||
        project.volumeCount > 0 ||
        project.networkCount > 0 ||
        project.imageCount > 0);
}
/**
 * Formats one stale-project block for `--stale` text output. Projects with running containers omit
 * any `--prune` hint so moved/active stacks are never pointed at a destructive cleanup command.
 */
function printStaleProjectEntry(proj) {
    console.log(chalk.bold(`• ${proj.name}`));
    if (proj.recordedPath) {
        console.log(chalk.gray(`  Recorded Path:  ${proj.recordedPath} (${proj.running ? "missing" : "deleted"})`));
    }
    console.log(chalk.gray(`  running: ${proj.running ? "true" : "false"}`));
    if (!hasDockerObjects(proj)) {
        console.log(chalk.gray("  Docker objects: none (registry record only)"));
    }
    const counts = [
        ["Containers:", proj.containerCount, "container"],
        ["Volumes:   ", proj.volumeCount, "volume"],
        ["Networks:  ", proj.networkCount, "network"],
        ["Images:    ", proj.imageCount, "image"],
    ];
    for (const [label, count, noun] of counts) {
        if (count > 0) {
            console.log(chalk.gray(`  ${label}     ${formatCount(count, noun)}`));
        }
    }
    if (proj.estimatedSizeBytes === null) {
        console.log(chalk.gray("  Estimated Size: unknown"));
    }
    else if (proj.estimatedSizeBytes > 0) {
        console.log(chalk.gray(`  Estimated Size: ${proj.estimatedSize}`));
    }
    if (proj.running) {
        console.log(chalk.yellow("  Note:           Containers are still running; excluded from --prune by default."));
        console.log();
    }
    else {
        console.log(chalk.cyan(`  Cleanup:        ${proj.cleanupCommand}\n`));
    }
}
/** Sums known entry sizes; `null` when any entry's size is unknown (#199). */
function sumEstimatedBytes(projects) {
    let sum = 0;
    for (const proj of projects) {
        if (proj.estimatedSizeBytes === null)
            return null;
        sum += proj.estimatedSizeBytes;
    }
    return sum;
}
function formatSectionSize(bytes) {
    return bytes === null ? "unknown" : formatBytes(bytes);
}
function printStaleSection(heading, projects) {
    if (projects.length === 0)
        return;
    console.log(chalk.yellow(heading));
    for (const proj of projects) {
        printStaleProjectEntry(proj);
    }
}
/**
 * Whether --prune may go ahead. It deletes database volumes on the whole machine, so it lists the
 * volumes and asks first when Docker leftovers would be removed; a run that cannot ask (--json, no
 * terminal) needs --yes. Projects with running containers are excluded unless `force` is set (#198).
 * Forgetting registry-only records whose folders are already gone removes only `~/.flisk/projects/<name>.json`
 * pointers, so no prompt is needed.
 */
async function confirmPrune(staleProjects, options) {
    const deletable = staleProjects.filter((project) => project.recorded && (!project.running || options.force));
    const deletableWithDocker = deletable.filter(hasDockerObjects);
    if (deletableWithDocker.length === 0 || options.yes)
        return true;
    const volumesToDelete = deletableWithDocker.flatMap((project) => project.volumes);
    if (options.json || !process.stdin.isTTY) {
        throw new FliskError("flisk projects --stale --prune deletes database volumes and needs confirmation", [
            ...(volumesToDelete.length > 0
                ? [`Volumes that would be deleted: ${volumesToDelete.join(", ")}`]
                : []),
            "See what it would delete: flisk projects --stale",
            "Then delete it without a prompt: flisk projects --stale --prune --yes",
        ]);
    }
    for (const project of deletableWithDocker) {
        console.log(chalk.bold(`• ${project.name}`) +
            chalk.gray(` (${formatCount(project.volumeCount, "volume")}, ${formatCount(project.networkCount, "network")}, ${formatCount(project.imageCount, "image")}, ${formatCount(project.containerCount, "container")})`));
        if (project.volumes.length > 0) {
            console.log(chalk.gray(`  Volumes to delete: ${project.volumes.join(", ")}`));
        }
    }
    let confirmed = false;
    try {
        confirmed = await promptConfirm({
            message: `Delete everything these ${formatCount(deletableWithDocker.length, "project")} left in Docker, database data included?`,
            initial: false,
        });
    }
    catch {
        confirmed = false;
    }
    if (!confirmed)
        console.log(chalk.gray("Nothing deleted."));
    return confirmed;
}
export const projectsCommand = addProjectOption(attachNoPositionalHint(new Command("projects").option("-y, --yes", "With --prune: delete without asking", false)), "projects")
    .description("Show project information and configuration status. Outside a project it lists the Flisk projects running on this machine and exits 0. --check exits 1 when there is no project or it is incomplete; with --stale it exits 0 when no stale projects are found")
    .alias("info")
    .option("--check", "Check if project is properly configured", false)
    .option("--stale", "List stale projects whose directory is gone but Docker resources remain", false)
    .option("--prune", "With --stale: delete the containers, volumes (database data), networks and images those stopped projects left", false)
    .option("--force", "With --stale --prune: include stale projects that still have running containers", false)
    .option("--json", "Output a versioned JSON response")
    .addHelpText("after", "\nExamples:\n  flisk projects\n  flisk projects --check\n  flisk projects --stale\n  flisk projects --json")
    .action(async (options) => {
    const action = async () => {
        if (options.prune && !options.stale) {
            throw new FliskError("--prune only works with --stale", [
                "List what stale projects left: flisk projects --stale",
                "Then delete it: flisk projects --stale --prune",
            ]);
        }
        if (options.stale) {
            const report = await findStaleProjects();
            if (report.dockerQueryFailed) {
                throw new DockerNotRespondingError("Could not check for stale projects: Docker could not be queried.", [
                    "Check that Docker is running and its current context is reachable",
                    "Verify with: docker ps",
                ]);
            }
            if (options.prune) {
                const force = Boolean(options.force);
                if (!(await confirmPrune(report.staleProjects, { ...options, force })))
                    return;
                const pruned = pruneStaleProjects(report.staleProjects, { force });
                const skippedRunning = pruned.skippedRunning ?? [];
                if (options.json) {
                    console.log(JSON.stringify(createMachineEnvelope(pruned)));
                }
                else if (pruned.projects.length === 0 &&
                    pruned.skipped.length === 0 &&
                    skippedRunning.length === 0) {
                    console.log(chalk.green("✓ No stale projects found; nothing to delete."));
                }
                else {
                    for (const project of pruned.projects) {
                        console.log(chalk.bold(`• ${project.name}`));
                        const removed = Object.entries(project.removed).filter(([, names]) => names.length > 0);
                        if (removed.length === 0 && project.kept.length === 0 && !project.recordError) {
                            console.log(chalk.gray("  Removed registry record (no Docker leftovers)"));
                        }
                        for (const [kind, names] of removed) {
                            console.log(chalk.gray(`  Removed ${kind}: ${names.join(", ")}`));
                        }
                        if (project.recordError) {
                            console.log(chalk.yellow(`  Could not remove the registry record: ${project.recordError}`));
                        }
                        for (const kept of project.kept) {
                            console.log(chalk.yellow(`  Kept ${kept.name}: ${kept.reason}`));
                        }
                    }
                }
                if (!options.json && skippedRunning.length > 0) {
                    console.log(chalk.yellow(`Excluded from --prune because containers are still running (pass --force to include): ${skippedRunning.join(", ")}`));
                }
                if (!options.json && pruned.skipped.length > 0) {
                    console.log(chalk.yellow(`Left alone, not recorded by flisk up (they may not be Flisk's): ${pruned.skipped.join(", ")}`));
                }
                if (pruned.projects.some((project) => project.kept.length > 0))
                    process.exitCode = 1;
                return;
            }
            if (options.json) {
                console.log(JSON.stringify(createMachineEnvelope({
                    staleProjects: report.staleProjects,
                    totalContainers: report.totalContainers,
                    totalVolumes: report.totalVolumes,
                    totalNetworks: report.totalNetworks,
                    totalImages: report.totalImages,
                    totalProjects: report.totalProjects,
                    totalSize: report.totalSize,
                    totalSizeBytes: report.totalSizeBytes,
                })));
                if (options.check) {
                    process.exitCode = report.totalProjects === 0 ? 0 : 1;
                }
                return;
            }
            console.log(chalk.blue("Stale Projects Discovery\n"));
            if (report.totalProjects === 0) {
                console.log(chalk.green("✓ No stale projects found."));
                console.log(chalk.gray("All active Docker containers and volumes correspond to existing project directories.\n"));
                if (options.check) {
                    process.exitCode = 0;
                }
                return;
            }
            const stoppedProjects = report.staleProjects.filter((proj) => !proj.running);
            const runningProjects = report.staleProjects.filter((proj) => proj.running);
            const stoppedSize = formatSectionSize(sumEstimatedBytes(stoppedProjects));
            const runningBytes = sumEstimatedBytes(runningProjects);
            console.log(chalk.yellow(`Found ${formatCount(report.totalProjects, "stale project")} (${report.totalSize} total space used):\n`));
            printStaleSection(`Stopped (${formatCount(stoppedProjects.length, "project")}, ${stoppedSize}):\n`, stoppedProjects);
            printStaleSection(`Directory missing, containers still running (${formatCount(runningProjects.length, "project")}${runningBytes === null ? ", unknown size" : runningBytes > 0 ? `, ${formatBytes(runningBytes)}` : ""}):\n`, runningProjects);
            console.log(chalk.gray("Stopped projects show how to remove leftovers (--prune deletes stopped projects Flisk recorded, database volumes included). Running projects are excluded from --prune unless --force is passed.\n"));
            if (options.check) {
                process.exitCode = 1;
            }
            return;
        }
        const root = findProjectRoot();
        if (!root && !options.check) {
            const projects = (await findRunningFliskProjects()).map((path) => {
                const stacks = new Set(discoverResourcesFromRoot(path)
                    .map((resource) => resource.stack)
                    .filter(Boolean));
                return { path, stackCount: stacks.size, state: "running" };
            });
            if (options.json)
                console.log(JSON.stringify(createMachineEnvelope({ projects })));
            else if (!projects.length)
                console.log("Not in a Flisk project; no Flisk projects are running on this machine. Run `flisk project --yes` to create one.");
            else {
                console.log(`Not in a Flisk project; ${projects.length} ${projects.length === 1 ? "project is" : "projects are"} running on this machine:`);
                for (const project of projects)
                    console.log(`${project.path}\t${project.stackCount} stacks\t${project.state}`);
            }
            return;
        }
        const projectRoot = root ?? (options.json ? undefined : requireProjectRoot());
        if (!projectRoot) {
            throw errorFactories.notInProject();
        }
        readProjectJson(projectRoot, { rejectInvalid: true });
        const outDir = join(projectRoot, ".flisk", ".flisk-out");
        // A local-process project never gets the Tilt master configs (#4434): `flisk up` runs its services on the
        // host, so asking for them would report a project as unconfigured over files it must never have.
        const needsMasterConfigs = projectNeedsContainerFiles(projectRoot);
        const missing = needsMasterConfigs
            ? MASTER_CONFIG_FILES.filter((file) => !existsSync(join(outDir, file)))
            : [];
        if (options.json) {
            const discovery = createDiscoveryContext();
            console.log(JSON.stringify(createMachineEnvelope({
                projectRoot,
                configured: missing.length === 0,
                missingFiles: missing,
                resources: discovery.resources.length,
                stacks: discovery.stackNames,
                unassignedResources: discovery.unassignedResources.length,
            })));
            if (options.check) {
                process.exitCode = missing.length === 0 ? 0 : 1;
            }
            return;
        }
        console.log(chalk.blue("Project Information\n"));
        console.log(chalk.bold("Project Root:"));
        console.log(chalk.gray(`  ${projectRoot}`));
        console.log();
        console.log(chalk.bold("Master Configuration:"));
        if (!needsMasterConfigs) {
            console.log(chalk.gray("  Not used: this project runs its services as local processes (no Tilt)"));
        }
        else {
            // One source of truth for the check mark: the file is on disk.
            for (const file of MASTER_CONFIG_FILES) {
                const exists = !missing.includes(file);
                if (exists) {
                    console.log(chalk.green(`  ✓ ${file}`));
                }
                else {
                    console.log(chalk.red(`  ✗ ${file} (missing)`));
                }
            }
        }
        console.log();
        const discovery = createDiscoveryContext();
        console.log(chalk.bold("Project Stats:"));
        console.log(chalk.gray(`  Resources: ${discovery.resources.length}`));
        console.log(chalk.gray(`  Stacks:    ${discovery.stackNames.length}`));
        if (discovery.unassignedResources.length > 0) {
            console.log(chalk.yellow(`  ⚠ Unassigned: ${formatCount(discovery.unassignedResources.length, "resource")}`));
        }
        console.log();
        if (discovery.stackNames.length > 0) {
            console.log(chalk.bold("Stacks:"));
            for (const name of discovery.stackNames) {
                const count = discovery.resourcesByStack.get(name)?.length || 0;
                console.log(chalk.gray(`  ${name} (${formatCount(count, "resource")})`));
            }
            console.log();
        }
        if (missing.length > 0) {
            console.log(chalk.yellow("Project not fully configured!"));
            console.log(chalk.gray('Run "flisk project" to create master config files.\n'));
        }
        else {
            console.log(chalk.gray("Quick commands:"));
            console.log(chalk.gray("  flisk resource    - Create a new resource"));
            console.log(chalk.gray("  flisk stack       - Organize resources into stacks"));
            console.log(chalk.gray("  flisk up <stack>  - Start a stack"));
        }
        if (options.check) {
            process.exit(missing.length === 0 ? 0 : 1);
        }
    };
    if (options.json) {
        try {
            await action();
        }
        catch (error) {
            writeMachineError(error);
        }
        return;
    }
    await runCommand(action);
});
