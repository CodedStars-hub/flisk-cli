import chalk from "chalk";
import { formatFixFirst, rankDoctorFixes } from "./doctor-fix-first.js";
import { formatDoctorSummary, orderDoctorResults } from "./doctor-runner.js";
// Human-readable doctor output: results, repair actions and the "Fix first" list.
export function printFixActions(actions, dryRun, failedCheckCount = 0) {
    if (actions.length === 0) {
        if (failedCheckCount > 0) {
            console.log(`Nothing to repair automatically; ${failedCheckCount} checks need your action\n`);
        }
        else {
            console.log(`${chalk.green("✓")} Nothing to repair\n`);
        }
        return;
    }
    for (const action of actions) {
        let label = chalk.gray("skipped");
        if (action.status === "planned") {
            label = `${chalk.cyan("would run")}`;
        }
        else if (action.status === "applied") {
            label = chalk.green("ran");
        }
        else if (action.status === "failed") {
            label = chalk.red("failed");
        }
        const detail = action.status === "planned" ? "" : ` (${action.reason})`;
        console.log(`${label}: ${action.command}${detail}`);
    }
    if (dryRun)
        console.log(chalk.gray("\nDry run: nothing was changed."));
    console.log("");
}
export function printDoctorResults(list, options = {}) {
    for (const result of orderDoctorResults(list)) {
        if (result.didPass === false && !result.isSkipped && !result.isWarning) {
            console.log(`${chalk.red("✗")} ${result.message}`);
            if (result.fix)
                console.log(`${chalk.blue("ℹ")} Fix: ${result.fix}`);
        }
        else if (result.isWarning) {
            console.log(`${chalk.yellow("⚠")} ${chalk.yellow(result.message)}`);
            if (result.fix)
                console.log(`${chalk.blue("ℹ")} Fix: ${result.fix}`);
        }
        else if (result.isSkipped || result.didPass === null) {
            if (!options.problemsOnly) {
                console.log(`${chalk.gray("○")} ${chalk.gray(result.message)}`);
                if (result.fix)
                    console.log(`${chalk.blue("ℹ")} ${result.fix}`);
            }
        }
        else {
            if (!options.problemsOnly) {
                console.log(`${chalk.green("✓")} ${result.message}`);
            }
        }
    }
}
export function renderDoctorOutput(machineResults, projectResults, inProject, options = {}, allResults) {
    const results = allResults ?? [...machineResults, ...projectResults];
    const printFixFirst = () => {
        // "Fix first" lists only what blocks: a warning under it, next to "Doctor passed", sent people to prune Docker
        // for nothing (#126). Warnings keep their commands, ranked as before, in a list of their own.
        const ranked = rankDoctorFixes(results);
        const warningChecks = new Set(results.filter((result) => result.isWarning).map((result) => result.name));
        const sections = [
            ["Fix first", ranked.filter((fix) => !warningChecks.has(fix.check))],
            ["Warnings", ranked.filter((fix) => warningChecks.has(fix.check))],
        ];
        for (const [heading, fixes] of sections) {
            const lines = formatFixFirst(fixes.map((fix, index) => ({ ...fix, rank: index + 1 })));
            if (lines.length === 0)
                continue;
            console.log(chalk.bold(heading));
            for (const line of lines)
                console.log(line);
            console.log("");
        }
    };
    if (options.all) {
        console.log(chalk.bold("Machine"));
        printDoctorResults(machineResults, options);
        console.log(`\n${chalk.bold("Project")}`);
        if (inProject) {
            if (projectResults.length > 0) {
                printDoctorResults(projectResults, options);
            }
        }
        else if (!options.problemsOnly) {
            console.log(`${chalk.gray("○")} ${chalk.gray("Not in a Flisk project, so project checks were skipped")}`);
        }
        console.log("");
        console.log(formatDoctorSummary(results));
        printFixFirst();
    }
    else {
        printDoctorResults(results, options);
        console.log("");
        if (options.problemsOnly) {
            console.log(formatDoctorSummary(results));
            console.log("");
        }
        printFixFirst();
        const allPassed = results.every((check) => check.didPass === true || Boolean(check.isSkipped) || Boolean(check.isWarning));
        if (allPassed && !inProject && !options.problemsOnly) {
            console.log(`${chalk.gray("○")} ${chalk.gray("Not in a Flisk project, so project checks were skipped")}`);
            console.log("");
        }
    }
}
