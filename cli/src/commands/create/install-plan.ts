// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT

/**
 * The `flisk create` install plan: renders and runs the planned `flisk project`/`flisk resource`
 * steps, claims the project folder, then installs and starts what the generators wrote.
 */

import { type StdioOptions, spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, rmdirSync, writeFileSync } from "node:fs";
import { dirname, join, win32 } from "node:path";
import chalk from "chalk";
import { DEFAULT_BACKEND_LANGUAGE, getBackendLanguage } from "../../backend-languages/registry.js";
import type { JsonCommandResult } from "../../types/index.js";
import { arrowSelect, PromptCancelled } from "../../utils/arrow-prompt.js";
import type { CliInvocation } from "../../utils/cli-invocation.js";
import { localBackendInstall } from "../../utils/create-catalog.js";
import {
  asksToStart,
  CREATE_STACK,
  type CreateAnswers,
  type CreateStep,
  describeAnswers,
  describeRequirements,
  LOCAL_BACKEND_DIR,
  LOCAL_FRONTEND_DIR,
  missingPrograms,
} from "../../utils/create-plan.js";
import { FliskError } from "../../utils/errors.js";
import { installServiceDependencies } from "../../utils/one-command.js";
import { isWindows } from "../../utils/platform.js";
import { discoverResourcesWithProblems } from "../../utils/services.js";
import { findAllOnPath, findOnPath, JS_PACKAGE_MANAGERS } from "../../utils/which.js";
import {
  commandFailureTail,
  type GeneratedService,
  installFailureSuggestions,
  localInstallPlan,
  nextSteps,
  recoveryMessage,
  whereToOpen,
} from "./recovery.js";

/** One resource create actually wrote, read back from its service.json. */
export interface CreateJsonResource {
  name: string;
  type: string;
  port?: number;
}

/** The data in create's `--json` envelope, for both a plan and a completed run. */
export interface CreateJsonData {
  name: string;
  projectFolder: string;
  dryRun: boolean;
  commands: string[];
  resources: CreateJsonResource[];
  nextSteps: string[];
}

/** Builds one report from the plan and whatever the run wrote, so both routes share a shape. */
export function createJsonData(
  answers: CreateAnswers,
  projectDir: string,
  steps: CreateStep[],
  resources: CreateJsonResource[],
  next: string[],
  dryRun: boolean,
): CreateJsonData {
  return {
    name: answers.name,
    projectFolder: projectDir,
    dryRun,
    commands: steps.map(renderStep),
    resources,
    nextSteps: next,
  };
}

/** The planned resources of a dry run come from the plan; their ports are only known after writing. */
function plannedResources(steps: CreateStep[]): CreateJsonResource[] {
  return steps.flatMap((step) => {
    if (step.args[0] !== "resource") return [];
    const name = step.args[1];
    const typeIndex = step.args.indexOf("--type");
    const type = typeIndex === -1 ? undefined : step.args[typeIndex + 1];
    return name && type ? [{ name, type }] : [];
  });
}

/** Every service.json create left behind, in a stable order agents can diff. */
export function createdResources(projectDir: string): CreateJsonResource[] {
  return discoverResourcesWithProblems(projectDir)
    .resources.flatMap((resource) =>
      typeof resource.type === "string"
        ? [
            {
              name: resource.name,
              type: resource.type,
              ...(typeof resource.port === "number" ? { port: resource.port } : {}),
            },
          ]
        : [],
    )
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The project folder must not exist, or must be empty, so a create never overwrites anything. */
export function assertFolderIsFree(dir: string): void {
  // lstat, not stat: a link named like the project would send every write somewhere else.
  let entry: ReturnType<typeof lstatSync>;
  try {
    entry = lstatSync(dir);
  } catch (error) {
    // Only "nothing there" means the folder is free; a permission error would otherwise surface later as a raw one.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw new FliskError(`Cannot check ${dir}: ${(error as NodeJS.ErrnoException).message}`, [
      "Check that you can read the parent folder, or pick another place: cd <folder> && flisk create <name>",
    ]);
  }
  if (entry.isSymbolicLink()) {
    throw new FliskError(`${dir} is a link to another place, not a folder.`, [
      "Pick another name: flisk create <name>",
    ]);
  }
  if (!entry.isDirectory()) {
    throw new FliskError(`${dir} already exists and is not a folder.`, [
      "Pick another name: flisk create <name>",
    ]);
  }
  if (readdirSync(dir).length === 0) return;
  throw new FliskError(`The folder ${dir} already exists and is not empty.`, [
    "Pick another name: flisk create <name>",
    "Or remove the folder first.",
  ]);
}

/**
 * Claim the project folder right before anything is written. The earlier check ran before the
 * confirmation, so this re-checks it and creates the folder without `recursive` on the last
 * segment: if another process made it in the meantime, mkdir fails (EEXIST) and create aborts
 * instead of writing into a folder it no longer owns.
 */
/** Returns true when create made the folder, false when it took over an empty folder that was already there. */
export function claimFolder(dir: string): boolean {
  assertFolderIsFree(dir);
  const existed = existsSync(dir);
  // An empty folder the user made is claimed the same way as a new one: rmdir only succeeds while it is still
  // empty, and the mkdir below fails if anything re-creates it, so nothing that appears in between is ever used.
  if (existsSync(dir)) {
    try {
      rmdirSync(dir);
    } catch {
      throw new FliskError(`The folder ${dir} is no longer empty.`, [
        "Something wrote into it while create was starting. Nothing was written by create.",
        "Pick another name: flisk create <name>",
      ]);
    }
  }
  mkdirSync(dirname(dir), { recursive: true });
  try {
    mkdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new FliskError(`The folder ${dir} appeared while create was starting.`, [
        "Nothing was written. Pick another name: flisk create <name>",
      ]);
    }
    throw error;
  }
  return !existed;
}

/** One line per step for the dry run and the failure report. */
export function renderStep(step: CreateStep): string {
  return `flisk ${step.args.join(" ")}`;
}

/**
 * Prints the plan a `--dry-run` would execute and its JSON data, without writing anything.
 * `flisk project` and `flisk resource` run exactly these commands in the real run.
 */
export function dryRunResult(
  answers: CreateAnswers,
  projectDir: string,
  steps: CreateStep[],
  options: { start?: boolean } = {},
): JsonCommandResult {
  console.log(describeAnswers(answers).join("\n"));
  console.log(
    `needs: ${describeRequirements(answers, (program) => findOnPath(program) !== null)}\n`,
  );
  for (const step of steps) {
    const where = step.inProject ? chalk.gray(`(in ./${answers.name})`) : "";
    console.log(`${renderStep(step)} ${where}`.trimEnd());
  }
  if (options.start && !answers.starter) {
    console.log("\nAfter scaffolding:");
    if (answers.runtime === "local") {
      const installs: GeneratedService[] = [];
      if (answers.frontend) {
        installs.push({ dir: LOCAL_FRONTEND_DIR, install: "npm install", run: "" });
      }
      if (answers.backend) {
        const command = localBackendInstall(answers.backend.language);
        if (command) installs.push({ dir: LOCAL_BACKEND_DIR, install: command, run: "" });
      }
      for (const { dir, install } of localInstallPlan(installs)) {
        const program = splitCommand(install)[0];
        const missing = program && !findOnPath(program) ? ` (missing: ${program})` : "";
        const folder = dir === "." ? `./${answers.name}` : `./${answers.name}/${dir}`;
        console.log(`(cd ${folder} && ${install})${missing}`);
      }
      console.log(`(cd ./${answers.name} && flisk up)`);
    } else {
      // The service folders do not exist in a dry run, so they cannot be listed: the real run runs `bun install` in
      // every folder that gets a package.json, in directory order, before `flisk up <stack>`.
      const missing = findOnPath("bun") ? "" : " (missing: bun)";
      console.log(
        `(cd ./${answers.name}/<each service folder with a package.json> && bun install)${missing}`,
      );
      console.log(`(cd ./${answers.name} && flisk up ${CREATE_STACK})`);
    }
  } else if (options.start && answers.starter) {
    console.log("This starter does not start automatically. Follow its README after creation.");
  }
  console.log(chalk.gray("\nDry run: nothing was written."));
  return {
    data: createJsonData(answers, projectDir, steps, plannedResources(steps), [], true),
  };
}

/** Runs one planned command with this CLI, quietly. Returns its output on failure. */
function runStep(
  invocation: CliInvocation,
  step: CreateStep,
  cwd: string,
): { ok: boolean; output: string } {
  const [command, ...prefix] = invocation;
  const result = spawnSync(command, [...prefix, ...step.args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return { ok: result.status === 0, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

/** Most service installs that run at once: enough to overlap slow downloads, not so many they swamp npm's cache and the CPU. */
const MAX_PARALLEL_INSTALLS = 4;

/** How often a slow install says it is still running. */
const PROGRESS_INTERVAL_MS = 10_000;

/** Maps items with at most `limit` calls of `run` in flight; results keep the input order. */
async function mapWithLimit<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * Splits installs into lanes: the lanes run at the same time, the installs inside one lane run in order.
 * Every JavaScript service is a member of the same root workspace, so their installs write one node_modules and
 * one lockfile and must not overlap. Any other program gets a lane of its own.
 */
function installLanes<T extends { program: string }>(plan: readonly T[]): T[][] {
  const sharesWorkspace = ({ program }: T): boolean =>
    (JS_PACKAGE_MANAGERS as readonly string[]).includes(program);
  const workspace = plan.filter(sharesWorkspace);
  const alone = plan.filter((item) => !sharesWorkspace(item)).map((item) => [item]);
  return workspace.length > 0 ? [workspace, ...alone] : alone;
}

/**
 * The file Windows can actually start for a program. npm's folder also holds an extensionless `npm` shell script
 * and `npm.ps1`, which it cannot, so only .exe, .com, .cmd and .bat count. An absolute path is used as it is
 * instead of being looked up on PATH.
 */
function windowsExecutable(program: string): string | null {
  const runnable = /\.(exe|com|cmd|bat)$/i;
  const candidates = win32.isAbsolute(program)
    ? ["", ".exe", ".cmd", ".bat"].map((suffix) => `${program}${suffix}`).filter(existsSync)
    : findAllOnPath(program);
  return candidates.find((candidate) => runnable.test(candidate)) ?? null;
}

/**
 * How to spawn an install command. On Windows npm and friends are .cmd or .bat wrappers, which Node cannot start
 * directly, so cmd.exe runs them. A native executable is started directly with its argument boundaries intact.
 * The program and its arguments come from the generators, never from anything a person typed, and no shell option
 * is involved. That matters for the cmd.exe line: cmd still expands %VAR% inside quotes, and doubling a quote only
 * escapes it for some programs, so do not pass user input through here.
 */
export function installSpawn(
  program: string,
  args: readonly string[],
): { exe: string; args: readonly string[]; verbatim: boolean } {
  if (!isWindows()) return { exe: program, args, verbatim: false };
  const resolved = windowsExecutable(program);
  if (resolved !== null && !/\.(cmd|bat)$/i.test(resolved)) {
    return { exe: resolved, args, verbatim: false };
  }
  const quote = (word: string) =>
    /[\s"&()^|<>%,;=]/.test(word) ? `"${word.replace(/"/g, '""')}"` : word;
  const line = [resolved ?? program, ...args].map(quote).join(" ");
  return { exe: "cmd.exe", args: ["/d", "/s", "/c", `"${line}"`], verbatim: true };
}

/**
 * Runs one service's install without blocking the event loop, so other installs keep going. Resolves with
 * the output on failure; a program that cannot start counts as a failure too.
 */
function runInstall(
  exe: string,
  args: readonly string[],
  cwd: string,
  verbatim = false,
): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    // verbatim: args is already one command line for cmd.exe, so Node must not quote it a second time.
    const child = spawn(exe, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      windowsVerbatimArguments: verbatim,
    });
    // setEncoding decodes across chunk boundaries, so a multi-byte character split between two chunks survives.
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    child.on("error", (error) => resolve({ ok: false, output: `${output}${error.message}` }));
    child.on("close", (code) => resolve({ ok: code === 0, output }));
  });
}

/**
 * Runs every planned step in order, marking each done. The first failure aborts with the recovery
 * message for the half-written project.
 */
export function runPlanSteps(
  invocation: CliInvocation,
  steps: CreateStep[],
  projectDir: string,
  createdFolder: boolean,
): void {
  for (const [index, step] of steps.entries()) {
    process.stdout.write(`  ${step.label}... `);
    const result = runStep(invocation, step, step.inProject ? projectDir : process.cwd());
    if (!result.ok) {
      console.log(chalk.red("failed"));
      console.log(result.output.trimEnd());
      throw new FliskError(
        `"${renderStep(step)}" did not finish.`,
        recoveryMessage(projectDir, steps, index, createdFolder),
      );
    }
    console.log(chalk.green("done"));
  }
}

/** Splits an install command into words, treating "double quotes" as shell syntax: pip gets .[dev], not ".[dev]". */
export function splitCommand(command: string): string[] {
  const words: string[] = [];
  const pattern = /"([^"]*)"|(\S+)/g;
  for (let match = pattern.exec(command); match; match = pattern.exec(command)) {
    words.push(match[1] ?? match[2] ?? "");
  }
  return words;
}

/**
 * Programs that must be installed before --start can run the app. A Bun API needs a package manager and
 * Bun: the generated service starts through `<manager> run dev`, whose script calls `bun run --watch`
 * (#4678). The manager is whichever of npm, bun, pnpm, yarn the machine has, so npm alone missing is not
 * a blocker (#3609).
 */
export function startBlockers(
  answers: CreateAnswers,
  onPath: (program: string) => boolean = (program) => findOnPath(program) !== null,
): string[] {
  return missingPrograms(answers, onPath);
}

/**
 * Writes the project's README with its run commands, next to what the generators left.
 * An existing README is kept: generators may have written one already.
 */
export function writeProjectReadme(
  projectDir: string,
  answers: CreateAnswers,
  services: GeneratedService[],
): void {
  const readme = join(projectDir, "README.md");
  const runtimeHint =
    answers.runtime === "docker"
      ? "Start Docker before running this project."
      : "This project runs as local processes. It does not need Docker.";
  const commands = nextSteps(projectDir, answers, services)
    .slice(1)
    .filter((line) => !/^(Then open|Its README|Open)\b/i.test(line));
  const contents = [
    `# ${answers.name}`,
    "",
    runtimeHint,
    "",
    "## Run the project",
    "",
    "```sh",
    ...commands,
    "flisk status",
    "```",
    "",
  ].join("\n");
  try {
    writeFileSync(readme, contents, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

/**
 * Decides whether to install and start the project now: `--start` says yes, and the local app
 * route alone gets the "install and start now?" ask (#3192) — the Docker route is started with
 * `flisk up app` and a starter points at its own README instead.
 */
export async function resolveStartIntent(
  answers: CreateAnswers,
  interactive: boolean,
  requested: boolean,
): Promise<boolean> {
  if (requested || !interactive || !asksToStart(answers)) return requested;
  // The project is already written: Escape or Ctrl-C here means "not now", never "nothing was written".
  try {
    return (
      (await arrowSelect<"yes" | "no">({
        message: "Start it now?",
        choices: [
          {
            title: "Yes, start it",
            value: "yes",
            hint: "Downloads what it needs, then runs it.",
          },
          { title: "No, I'll do it later", value: "no", hint: "Shows the commands instead." },
        ],
      })) === "yes"
    );
  } catch (error) {
    if (!(error instanceof PromptCancelled)) throw error;
    return false;
  }
}

/**
 * Installs what the generators wrote. A local app installs each service with its own command
 * (npm, pip, go, cargo); a Docker project installs all services through the shared installer.
 */
export async function installServices(
  projectDir: string,
  answers: CreateAnswers,
  services: GeneratedService[],
): Promise<void> {
  const defaultInstall = getBackendLanguage(DEFAULT_BACKEND_LANGUAGE).installHint;

  if (answers.runtime === "local") {
    // Services install at the same time, up to MAX_PARALLEL_INSTALLS at once, except the ones that share the root
    // workspace (see installLanes). Every install is allowed to finish, so a failure never leaves a sibling
    // half-installed; the first failure in plan order is then reported with the service it belongs to.
    const plan = localInstallPlan(services).map((service) => {
      const words = splitCommand(service.install);
      const wanted = words[0] ?? "npm";
      const program =
        wanted === "npm" && !findOnPath("npm") ? (defaultInstall.split(" ")[0] ?? "npm") : wanted;
      return { service, words, program, label: [program, ...words.slice(1)].join(" ") };
    });
    const running = new Set<string>();
    const install = async ({ service, words, program, label }: (typeof plan)[number]) => {
      console.log(`  Installing ${service.dir} (${label})...`);
      running.add(service.dir);
      const { exe, args, verbatim } = installSpawn(program, words.slice(1));
      const run = await runInstall(exe, args, join(projectDir, service.dir), verbatim);
      running.delete(service.dir);
      if (run.ok) console.log(chalk.green(`  ${service.dir} done`));
      else console.log(chalk.red(`  ${service.dir} failed`));
      return { ...run, service, label };
    };
    const finished = new Map<(typeof plan)[number], Awaited<ReturnType<typeof install>>>();
    const startedAt = Date.now();
    // A slow install prints nothing of its own here, so say what is still running.
    const progress = setInterval(() => {
      if (running.size === 0) return;
      const seconds = Math.round((Date.now() - startedAt) / 1000);
      console.log(chalk.gray(`  still installing ${[...running].join(", ")} (${seconds}s)`));
    }, PROGRESS_INTERVAL_MS);
    try {
      await mapWithLimit(installLanes(plan), MAX_PARALLEL_INSTALLS, async (lane) => {
        for (const item of lane) finished.set(item, await install(item));
      });
    } finally {
      clearInterval(progress);
    }
    const results = plan.flatMap((item) => finished.get(item) ?? []);
    for (const run of results) {
      if (run.ok) continue;
      const tail = commandFailureTail(run.output);
      if (tail) console.log(tail);
      throw new FliskError(
        `"${run.label}" did not finish in ${run.service.dir}.`,
        installFailureSuggestions(run.label, tail, answers.name, run.service.dir),
      );
    }
    return;
  }

  process.stdout.write("  Installing dependencies... ");
  const installs = await installServiceDependencies(projectDir);
  const failed = installs.filter((entry) => !entry.ok);
  if (failed.length > 0) {
    console.log(chalk.red("failed"));
    const tail = commandFailureTail(failed.map((entry) => entry.output ?? "").join("\n"));
    if (tail) console.log(tail);
    throw new FliskError(`${failed.length} of ${installs.length} services could not install.`, [
      "The project is created, but the install failed for the reason shown above.",
      `Fix that cause, then run "${defaultInstall}" in ${join(projectDir, failed[0]?.dir ?? "")} and flisk up ${CREATE_STACK} in ${projectDir}.`,
    ]);
  }
  console.log(chalk.green("done"));
}

/**
 * Starts the written project: `flisk up <stack>` for a Docker project, `flisk up` for a local one,
 * after printing where to open it. Under `--json` the child's output goes to stderr so the
 * envelope stays the only stdout line.
 */
export function startProject(
  invocation: CliInvocation,
  projectDir: string,
  answers: CreateAnswers,
  services: GeneratedService[],
  options: { json?: boolean } = {},
): void {
  const open = answers.runtime === "local" ? whereToOpen(services) : undefined;
  if (open) console.log(`\n${chalk.bold(open)}\n`);
  const upArgs = answers.runtime === "docker" ? ["up", CREATE_STACK] : ["up"];
  const [command, ...prefix] = invocation;
  const stdio: StdioOptions = options.json ? ["inherit", 2, 2] : "inherit";
  const up = spawnSync(command, [...prefix, ...upArgs], { cwd: projectDir, stdio });
  if (up.status !== 0) {
    throw new FliskError(`"flisk ${upArgs.join(" ")}" did not finish.`, [
      `The project is created. Run "flisk doctor" in ${projectDir} to see what is missing, then flisk ${upArgs.join(" ")}.`,
    ]);
  }
}
