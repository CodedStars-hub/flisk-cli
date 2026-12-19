// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT

import { type SpawnOptions, spawn } from "node:child_process";
import fs from "node:fs";
import path, { basename, dirname } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { Command } from "commander";
import { installAgentSkills } from "../../utils/agent-skills.js";
import { clearDiscoveryCache } from "../../utils/discovery-context.js";
import { FliskError } from "../../utils/errors.js";
import { ensureGitignore } from "../../utils/file-helpers.js";
import {
  discardEmptyEnvFile,
  secureEnvFileForImport,
  tightenEnvFileMode,
} from "../../utils/generated-secrets.js";
import { JsonCommandError, runJsonCommand } from "../../utils/json-command.js";
import { nativeWindowsImportNotice } from "../../utils/native-windows.js";
import { packageRunnerError } from "../../utils/npx-invocation.js";
import { findProjectRoot, getPackageVersion } from "../../utils/paths.js";
import { syncImportedBuildContexts } from "./build-contexts.js";
import {
  skippedSecretPlaceholderFindings,
  syncImportedEnvPlaceholders,
  unresolvedEnvPlaceholderFindings,
} from "./env-interpolation.js";
import { buildForwardedImportArgs, importInvocation, TILTFILE_IMPORTER } from "./invocation.js";
import { generateImportedMasterConfigs } from "./master-configs.js";
import { type ImportPlannedService, type ImportPlanSkip, parseImportPlan } from "./plan.js";
import { syncImportedPortRanges } from "./port-ranges.js";
import {
  type SkippedImportSource,
  skippedImportSources,
  skippedSourcesNotice,
} from "./skipped-sources.js";
import {
  formatCoverageBlock,
  importCoverageSummary,
  importedFiles,
  missingBuildTargetErrors,
  missingComposeIncludeTargets,
} from "./summary.js";
import { checkCoreVersion } from "./version-gate.js";

type SpawnFn = (command: string, args: string[], options: SpawnOptions) => ReturnType<typeof spawn>;

/**
 * Secures the `.env` the importer is about to write (#120) before the child starts: an existing
 * file is tightened to 0600, a missing one is created empty at 0600. A dry run writes nothing, so
 * nothing is secured, and a Tiltfile import writes no `.env`, so it is skipped too. Returns what
 * to discard when the run is over, so a pre-created file does not linger when the importer wrote
 * nothing to it.
 */
function secureImportEnvFile(args: string[]): { dir: string; created: boolean } | null {
  if (args.includes("--dry-run")) return null;
  const dir = importDirArg(args);
  if (!dir) return null;
  const secured = secureEnvFileForImport(dir);
  if (!secured) return null;
  return { dir, created: secured.created };
}

/** Removes a pre-secured `.env` that is still empty now that the run is over. */
function discardImportEnvFile(secured: { dir: string; created: boolean } | null): void {
  if (secured?.created) discardEmptyEnvFile(secured.dir);
}

/**
 * The directory `flisk import` ran on: the first argument that is not a flag, or "." when none
 * is. A `tiltfile` import has no Compose file to read, so it gets no directory.
 */
export function importDirArg(forwardedArgs: string[]): string | null {
  if (forwardedArgs[0] === TILTFILE_IMPORTER) return null;
  return forwardedArgs.find((arg) => !arg.startsWith("-")) ?? ".";
}

/**
 * The line that names the folder an import writes into (#538). The importer writes `.flisk/project.json`,
 * `AGENTS.md` and `services/<dir>/...` into the directory it reads, so a run from inside a project on another
 * directory used to read as a change to the open project. The line gives the absolute target, and names the open
 * project when it is a different folder; null when the target is the current folder, which needs no disambiguation.
 */
export function importTargetNotice(
  dir: string,
  options: { cwd?: string; openProjectRoot?: string | null } = {},
): string | null {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const target = path.resolve(cwd, dir);
  if (target === cwd) return null;
  const openRoot = options.openProjectRoot ? path.resolve(options.openProjectRoot) : null;
  if (openRoot !== null && openRoot !== target) {
    return `-> Import target: ${target}; the project at ${openRoot} is not changed`;
  }
  return `-> Import target: ${target}`;
}

// A path the importer reports, relative to the folder it writes into: `write:     services/x/service.json  [create]`,
// `  wrote services/x/service.json` and the `  x   create  services/x/service.json` table row.
const REPORTED_PATH =
  /^(\s*(?:write:\s+|wrote\s+|\S+\s+(?:create|update|skip|unchanged|overwrite)\s+))((?:\.flisk|services)\/\S*)/;

/**
 * Qualifies a path the importer prints with the folder it wrote into (#538). The importer reports paths relative to that
 * folder, so with a target that is not the current folder `services/api/service.json` reads as a file of the open project.
 * Display only: the parsers read the importer's own output.
 */
export function qualifyImportLine(line: string, target: string | null): string {
  if (!target) return line;
  const match = REPORTED_PATH.exec(line);
  if (!match) return line;
  return `${match[1]}${path.join(target, match[2])}${line.slice(match[0].length)}`;
}

/** The absolute folder an import writes into when it is not the current folder, else null. */
function qualifyingTarget(args: string[]): string | null {
  const dir = importDirArg(args);
  if (!dir) return null;
  const target = path.resolve(dir);
  return target === path.resolve(process.cwd()) ? null : target;
}

/**
 * The summary of what an import dropped, approximated or skipped by design (#3108), printed as
 * one block when there is anything to say. The importer prints these as plan notes; the summary
 * also reads the Compose file for the `networks` collapse the importer does not name.
 */
function printCoverageBlock(forwardedArgs: string[], importerStdout: string): void {
  const dir = importDirArg(forwardedArgs);
  const block = formatCoverageBlock(importCoverageSummary(importerStdout, dir ? { dir } : {}));
  if (block) console.log(`\n${block}`);
}

/**
 * Runs flisk-import with the caller's terminal and resolves to its exit code. stdout is piped and
 * passed through, so the coverage summary can be printed after the importer's own output.
 */
export function runImport(
  args: string[],
  spawnFn: SpawnFn = spawn,
  getVersionFn: () => string = getPackageVersion,
): Promise<number> {
  const check = checkCoreVersion(getVersionFn(), args);
  if (!check.ok) {
    console.error(check.message);
    return Promise.resolve(1);
  }
  const invocation = importInvocation(args);
  const envFile = secureImportEnvFile(args);
  return new Promise((resolve) => {
    const child = spawnFn(invocation.command, invocation.args, {
      stdio: ["inherit", "pipe", "inherit"],
      shell: false,
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    });
    let stdout = "";
    const target = qualifyingTarget(args);
    const decoder = new StringDecoder("utf8");
    let pendingLine = "";
    let isMidLine = false;
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      if (!target) {
        process.stdout.write(chunk);
        return;
      }
      const lines = (pendingLine + decoder.write(chunk)).split("\n");
      pendingLine = lines.pop() ?? "";
      for (const line of lines) {
        process.stdout.write(`${isMidLine ? line : qualifyImportLine(line, target)}\n`);
        isMidLine = false;
      }
      // The importer's (Y/n) question has no newline and must show at once. Only an indented line can still turn out to
      // be a reported path, so anything else is written through.
      if (pendingLine && (isMidLine || !/^\s/.test(pendingLine))) {
        process.stdout.write(pendingLine);
        pendingLine = "";
        isMidLine = true;
      }
    });
    child.on("error", (err) => {
      console.error(packageRunnerError("flisk import", err.message));
      discardImportEnvFile(envFile);
      resolve(127);
    });
    child.on("close", (code) => {
      if (pendingLine) process.stdout.write(qualifyImportLine(pendingLine, target));
      discardImportEnvFile(envFile);
      if (code === 0) {
        printCoverageBlock(args, stdout);
        // A Compose port range the importer rewrote to a single 127.0.0.1 port (#156): remove
        // the rewritten mapping from the service.json files it wrote, so `flisk export compose`
        // does not publish it. A dry run wrote nothing, so there is nothing to repair.
        const dir = importDirArg(args);
        if (dir && !args.includes("--dry-run")) {
          const services = parseImportPlan(stdout).services;
          syncImportedPortRanges(services, dir, importedFiles(stdout));
          // A build context the importer claimed with a Dockerfile that is not on disk (#184):
          // strip the dangling build fields from the service.json files it wrote.
          syncImportedBuildContexts(services, dir);
          const envSync = syncImportedEnvPlaceholders(services, dir);
          if (envSync.skippedSecrets.length > 0) {
            for (const entry of envSync.skippedSecrets) {
              console.warn(
                `Note: ${entry.service}: secret placeholder(s) ${entry.variables.map((v) => `\${${v}}`).join(", ")} in ${entry.path} kept as .env reference(s) (not written to service.json)`,
              );
            }
          }
          if (envSync.unresolved.length > 0) {
            for (const entry of envSync.unresolved) {
              console.warn(
                `Warning: ${entry.service}: unresolved placeholder(s) ${entry.variables.map((v) => `\${${v}}`).join(", ")} in ${entry.path} (not set in .env)`,
              );
            }
          }
          // The importer writes the .env it builds from Compose environment values as 0644
          // (#120): tighten it to 0600 like the rest of Flisk writes it.
          tightenEnvFileMode(dir);
        }
      }
      resolve(code ?? 1);
    });
  });
}

/** What flisk-import printed and how it exited, for `flisk import --json`. */
export interface ImportRun {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/**
 * Runs flisk-import with its output piped instead of the caller's terminal and no stdin, so it can never prompt, and
 * resolves to what it printed and its exit code. A refusal of the core version gate or a missing package runner is a run too.
 */
export function runImportCaptured(
  args: string[],
  spawnFn: SpawnFn = spawn,
  getVersionFn: () => string = getPackageVersion,
): Promise<ImportRun> {
  const check = checkCoreVersion(getVersionFn(), args);
  if (!check.ok) {
    return Promise.resolve({ exitCode: 1, stdout: "", stderr: check.message ?? "" });
  }
  const invocation = importInvocation(args);
  const envFile = secureImportEnvFile(args);
  return new Promise((resolve) => {
    const child = spawnFn(invocation.command, invocation.args, {
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (err) => {
      discardImportEnvFile(envFile);
      resolve({
        exitCode: 127,
        stdout,
        stderr: packageRunnerError("flisk import", err.message),
      });
    });
    child.on("close", (code) => {
      discardImportEnvFile(envFile);
      resolve({ exitCode: code ?? 1, stdout, stderr });
    });
  });
}

/** The structured part of an import report: the importer's plan, parsed out of its printed text. */
interface ImportPlanFields {
  services: ImportPlannedService[];
  /** Sources the import left out: the importer's own skips, plus sibling Procfiles it does not read (#5033). */
  skipped: ImportPlanSkip[];
  planned: string[];
}

/**
 * What `flisk import --json` reports. `written` lists the service.json files the importer says it wrote; `services`,
 * `skipped` and `planned` are the importer's plan as fields, so a caller does not parse `output`.
 */
export interface ImportReport extends ImportPlanFields {
  dir: string;
  dryRun: boolean;
  force: boolean;
  written: string[];
  output: string;
  /** The dropped / approximated / by-design summary (#3108), present when it has an entry. */
  coverage?: ReturnType<typeof importCoverageSummary>;
}

/**
 * What `flisk import tiltfile --json` reports. `path` is the path argument as given (`Tiltfile` when omitted); `written`
 * lists the files the importer says it wrote (`.flisk/project.json`). `services` is empty: a Tiltfile registers
 * orchestration instead of mapping services.
 */
export interface TiltfileImportReport extends ImportPlanFields {
  path: string;
  dryRun: boolean;
  force: boolean;
  written: string[];
  output: string;
}

/** A sibling Procfile the importer does not read, as an entry of `skipped`. */
function procfileSkip(source: SkippedImportSource): ImportPlanSkip {
  return {
    source: source.file,
    detector: "procfile",
    reason: "not imported; flisk import reads only the root Compose file",
    processes: source.processes,
  };
}

/** The report of a successful run, read from the forwarded arguments and the importer's "  wrote <path>" lines. */
export function importReport(
  forwardedArgs: string[],
  run: ImportRun,
  skipped: SkippedImportSource[] = [],
): ImportReport | TiltfileImportReport {
  const isTiltfile = forwardedArgs[0] === TILTFILE_IMPORTER;
  const positional = (isTiltfile ? forwardedArgs.slice(1) : forwardedArgs).find(
    (arg) => !arg.startsWith("-"),
  );
  const plan = parseImportPlan(run.stdout);
  const common = {
    dryRun: forwardedArgs.includes("--dry-run"),
    force: forwardedArgs.includes("--force"),
    written: [...run.stdout.matchAll(/^[ \t]+wrote (\S.*)$/gm)].map((match) => match[1].trim()),
    ...plan,
    output: run.stdout.trim(),
  };
  return isTiltfile
    ? { path: positional ?? "Tiltfile", ...common }
    : {
        dir: positional ?? ".",
        ...common,
        skipped: [...plan.skipped, ...skipped.map(procfileSkip)],
      };
}

/**
 * The error of a failed run: the importer's "Error: ..." line (or whatever it printed last) and its "-> ..." hints. The
 * importer prints "Nothing to import: ..." on stdout, so stdout is read when stderr says nothing.
 */
export function importFailure(run: ImportRun, commandName = "flisk import"): JsonCommandError {
  const lines = (text: string) =>
    text
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  const errLines = lines(run.stderr);
  const hints = errLines
    .filter((line) => line.startsWith("->"))
    .map((line) => line.slice(2).trim());
  const errorLine = errLines.find((line) => line.startsWith("Error:"));
  const message =
    errorLine?.replace(/^Error:\s*/, "") ??
    (errLines.filter((line) => !line.startsWith("->")).join(" ") ||
      lines(run.stdout).pop() ||
      `flisk-import exited with code ${run.exitCode}`);
  const fallback =
    run.exitCode === 127
      ? "Install Node.js (npx) or Bun (bunx), then run the command again"
      : `Run \`${commandName} --dry-run\` to see the plan without writing anything`;
  const suggestions = hints.length > 0 ? hints : [fallback];
  return new JsonCommandError("IMPORT_FAILED", message, suggestions, run.exitCode);
}

export interface ImportOptions {
  yes?: boolean;
  force?: boolean;
  dryRun?: boolean;
  json?: boolean;
  agentSkills?: boolean;
}

export function resolveImportOptions(options: ImportOptions = {}, cmd?: Command): ImportOptions {
  const parentOpts = (cmd?.parent?.opts() ?? {}) as ImportOptions;
  const cmdOpts = (cmd?.opts() ?? {}) as ImportOptions;
  return {
    yes: Boolean(options.yes || cmdOpts.yes || parentOpts.yes),
    force: Boolean(options.force || cmdOpts.force || parentOpts.force),
    dryRun: Boolean(options.dryRun || cmdOpts.dryRun || parentOpts.dryRun),
    json: Boolean(options.json || cmdOpts.json || parentOpts.json),
    agentSkills:
      options.agentSkills !== false &&
      cmdOpts.agentSkills !== false &&
      parentOpts.agentSkills !== false,
  };
}

/**
 * Adds the Flisk block `flisk project` writes (generated output, node_modules, secrets) to an imported project's
 * .gitignore, so a first `git add -A` does not stage `.flisk/.flisk-out/` or `.autogenerated/` (#124). Idempotent:
 * entries already present are not written again. Nothing is written for a dry run or a directory that is not an
 * imported project.
 */
export function ensureImportGitignore(dir: string, options: { dryRun?: boolean } = {}): string[] {
  if (options.dryRun) return [];
  const projectRoot = path.resolve(dir);
  if (!fs.existsSync(path.join(projectRoot, ".flisk", "project.json"))) return [];
  return ensureGitignore(projectRoot);
}

/**
 * After a successful Compose import, write the same AGENTS.md and Flisk agent skills `flisk project`
 * writes, so a coding agent opened in the imported project knows to run it with `flisk up` (#3213).
 * Skipped on a dry run, with --no-agent-skills, or when the run left no `.flisk/project.json` (nothing
 * was imported). Never overwrites: when AGENTS.md already exists, one stderr line suggests adding the
 * Flisk section instead. A failure here is a warning, not an exit. Returns the paths written.
 */
export function installImportAgentSkills(
  dir: string,
  options: { agentSkills?: boolean; dryRun?: boolean; quiet?: boolean } = {},
): string[] {
  if (options.agentSkills === false || options.dryRun) return [];
  const projectRoot = path.resolve(dir);
  if (!fs.existsSync(path.join(projectRoot, ".flisk", "project.json"))) return [];
  const hadAgentsMd = fs.existsSync(path.join(projectRoot, "AGENTS.md"));
  // Name the folder in the messages when it is not the current one (#538).
  const isElsewhere = projectRoot !== path.resolve(process.cwd());
  const named = (file: string) => (isElsewhere ? path.join(projectRoot, file) : file);
  try {
    const written = installAgentSkills(projectRoot);
    // Under --json stderr stays empty on success: the files are the only trace.
    if (options.quiet) return written;
    if (hadAgentsMd) {
      console.error(
        `flisk import: ${named("AGENTS.md")} already exists and was left unchanged; add the Flisk section ` +
          "(to run this project: `flisk up`; when something fails: `flisk doctor --json`)",
      );
    } else if (written.length > 0) {
      console.error(
        `flisk import: wrote ${named("AGENTS.md")} and the Flisk agent skills (${named(".agents/skills")}, ${named(".claude/skills")})`,
      );
    }
    return written;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.error(`flisk import: could not add the agent skills: ${reason}`);
    return [];
  }
}

/**
 * Preserves a Compose `command` on a service that also has `build:` (#3060).
 * In Compose, a service can define both `build:` and `command:`. Flisk maps container
 * runtime arguments to `container.command` so the Compose generator passes it through.
 */
export function carryOverBuildCommand(
  manifest: Record<string, unknown>,
  command?: string | string[],
): Record<string, unknown> {
  const rawCommand = command ?? manifest.command;
  if (!rawCommand) return manifest;

  const commandList = Array.isArray(rawCommand)
    ? rawCommand.map(String)
    : typeof rawCommand === "string" && rawCommand.trim() !== ""
      ? (rawCommand.trim().match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? []).map((token) =>
          (token.startsWith('"') && token.endsWith('"')) ||
          (token.startsWith("'") && token.endsWith("'"))
            ? token.slice(1, -1)
            : token,
        )
      : undefined;

  if (!commandList || commandList.length === 0) return manifest;

  const hasBuild =
    manifest.build !== undefined ||
    manifest.buildContext !== undefined ||
    manifest.dockerfile !== undefined;

  if (hasBuild || manifest.image) {
    const existingContainer =
      manifest.container &&
      typeof manifest.container === "object" &&
      !Array.isArray(manifest.container)
        ? (manifest.container as Record<string, unknown>)
        : {};

    const updated: Record<string, unknown> = {
      ...manifest,
      container: {
        ...existingContainer,
        command: commandList,
      },
    };

    if ("command" in updated) {
      delete updated.command;
    }

    return updated;
  }

  return manifest;
}

/**
 * Normalizes any written service.json files where build and command were declared,
 * ensuring container.command is populated.
 */
export function syncImportedManifestCommands(writtenPaths: string[]): void {
  for (const relativePath of writtenPaths) {
    try {
      if (!relativePath.endsWith("service.json")) continue;
      if (!fs.existsSync(relativePath)) continue;
      const content = fs.readFileSync(relativePath, "utf-8");
      const parsed = JSON.parse(content);
      if (parsed && typeof parsed === "object") {
        const updated = carryOverBuildCommand(parsed as Record<string, unknown>);
        if (JSON.stringify(updated) !== JSON.stringify(parsed)) {
          fs.writeFileSync(relativePath, `${JSON.stringify(updated, null, 2)}\n`, "utf-8");
        }
      }
    } catch {
      // Best-effort post-processing; ignore unreadable files
    }
  }
}

/**
 * Compose file names a `flisk import <file>` argument is allowed to name; the file stands for its parent directory,
 * the habit `docker compose -f file.yml` trains.
 */
const COMPOSE_FILE_NAMES = new Set([
  "docker-compose.yml",
  "docker-compose.yaml",
  "compose.yml",
  "compose.yaml",
]);

/**
 * How the import's positional directory argument checks out before the importer runs: `ok` to forward as given,
 * `rewrite` to pass the Compose file's parent directory instead, or `error` to refuse with a hint.
 */
export type ImportDirCheck =
  | { status: "ok" }
  | { status: "rewrite"; index: number; dir: string }
  | { status: "error"; message: string; suggestion: string };

/**
 * Checks the directory argument before the importer runs, which answers every non-directory with the same
 * "is not a directory" line. A missing path is told apart (`<path> does not exist`), a Compose file is honoured as
 * its parent directory, and any other file is refused with the directory to pass instead. The tiltfile positional
 * is a file on purpose and is never checked.
 */
export function checkImportDirArg(
  args: string[],
  commandName = "flisk import",
  statFn: (path: string) => { isDirectory(): boolean } | undefined = (path) =>
    fs.statSync(path, { throwIfNoEntry: false }),
): ImportDirCheck {
  if (args[0] === TILTFILE_IMPORTER) return { status: "ok" };
  let composeSeen = false;
  for (const [index, arg] of args.entries()) {
    if (!composeSeen && arg === "compose") {
      composeSeen = true;
      continue;
    }
    if (arg.startsWith("-")) continue;
    let stat: { isDirectory(): boolean } | undefined;
    try {
      stat = statFn(arg);
    } catch {
      // An unreadable entry (permissions, a dangling link) is the importer's error to report.
      return { status: "ok" };
    }
    if (!stat) {
      return {
        status: "error",
        message: `${arg} does not exist`,
        suggestion: `Run \`${commandName}\` in the directory that holds docker-compose.yml (or compose.yaml)`,
      };
    }
    if (stat.isDirectory()) return { status: "ok" };
    const parent = dirname(arg) || ".";
    if (COMPOSE_FILE_NAMES.has(basename(arg))) {
      return { status: "rewrite", index, dir: parent };
    }
    return {
      status: "error",
      message: `${arg} is a file, not a directory`,
      suggestion: `Pass the directory that holds it: ${commandName} ${parent}`,
    };
  }
  return { status: "ok" };
}

/**
 * Runs `flisk import` (and its `compose` / `tiltfile` subcommands). With `--json` the importer runs captured and never
 * prompts; otherwise it inherits the terminal, and a run that would write is refused when there is no terminal to ask in.
 * Sets `process.exitCode` to the importer's exit code, or 1 for a refusal.
 */
export async function executeImport(
  args: string[],
  options: ImportOptions = {},
  commandName = "flisk import",
): Promise<void> {
  // Suppress the human Windows notice under `--json` so stderr stays empty on success.
  if (!options.json) {
    const windowsNotice = nativeWindowsImportNotice(
      process.platform,
      process.env.FLISK_ALLOW_NATIVE_WINDOWS,
    );
    if (windowsNotice) console.error(windowsNotice);
  }
  const dirCheck = checkImportDirArg(args, commandName);
  if (dirCheck.status === "rewrite") {
    console.error(
      `-> ${args[dirCheck.index]} is a Compose file; importing its directory ${dirCheck.dir}`,
    );
  }
  const effectiveArgs =
    dirCheck.status === "rewrite"
      ? args.map((arg, index) => (index === dirCheck.index ? dirCheck.dir : arg))
      : args;
  if (options.json) {
    await runJsonCommand("IMPORT_FAILED", commandName, async () => {
      if (dirCheck.status === "error") {
        throw new JsonCommandError("IMPORT_FAILED", dirCheck.message, [dirCheck.suggestion], 1);
      }
      const targetDir = importDirArg(effectiveArgs);
      if (targetDir) {
        const missingIncludes = missingComposeIncludeTargets(targetDir);
        if (missingIncludes.length > 0) {
          throw new JsonCommandError(
            "IMPORT_FAILED",
            `Compose include target not found: ${missingIncludes.join(", ")}`,
            ["Create the included Compose file(s) or remove the missing include entries."],
            1,
          );
        }
        const targetErrors = missingBuildTargetErrors(targetDir);
        if (targetErrors.length > 0) {
          throw new JsonCommandError(
            "IMPORT_FAILED",
            targetErrors.join("; "),
            ["Use a stage name defined with `FROM ... AS <target>` in the Dockerfile."],
            1,
          );
        }
      }
      // Without a terminal the importer cannot ask, so --json writes without a prompt, like --yes.
      const forwardedArgs = buildForwardedImportArgs(effectiveArgs, { ...options, yes: true });
      const run = await runImportCaptured(forwardedArgs);
      // The importer writes manifests one by one, so even a failed run may have written some.
      clearDiscoveryCache();
      if (run.exitCode !== 0) throw importFailure(run, commandName);
      // Keep the human report solely in `data.output` so stderr stays empty on success under `--json`.
      const report = importReport(forwardedArgs, run, skippedImportSources(forwardedArgs));
      if ("dir" in report) {
        const dir = importDirArg(forwardedArgs);
        const coverage = importCoverageSummary(run.stdout, dir ? { dir } : {});
        if (coverage.dropped.length || coverage.approximated.length || coverage.byDesign.length) {
          report.coverage = coverage;
        }
      }
      syncImportedManifestCommands(report.written);
      // A dry run wrote nothing, so there is nothing to repair.
      if ("dir" in report && !report.dryRun) {
        syncImportedPortRanges(report.services, report.dir, importedFiles(run.stdout));
        syncImportedBuildContexts(report.services, report.dir);
        const envSync = syncImportedEnvPlaceholders(report.services, report.dir);
        if (envSync.unresolved.length > 0 || envSync.skippedSecrets.length > 0) {
          const unresolvedFindings = unresolvedEnvPlaceholderFindings(envSync.unresolved);
          const secretFindings = skippedSecretPlaceholderFindings(envSync.skippedSecrets);
          report.coverage = {
            dropped: [...(report.coverage?.dropped ?? []), ...unresolvedFindings],
            approximated: report.coverage?.approximated ?? [],
            byDesign: [...(report.coverage?.byDesign ?? []), ...secretFindings],
          };
        }
        // The importer writes the .env it builds from Compose environment values as 0644
        // (#120): tighten it to 0600 like the rest of Flisk writes it.
        tightenEnvFileMode(report.dir);
        await generateImportedMasterConfigs(report.dir, {
          dryRun: report.dryRun,
          quiet: true,
        });
      }
      if ("dir" in report) {
        installImportAgentSkills(report.dir, {
          agentSkills: options.agentSkills,
          dryRun: report.dryRun,
          quiet: true,
        });
        ensureImportGitignore(report.dir, { dryRun: report.dryRun });
      }
      return { data: report };
    });
    return;
  }
  if (dirCheck.status === "error") {
    new FliskError(dirCheck.message, [dirCheck.suggestion]).display();
    process.exitCode = 1;
    return;
  }
  const targetDir = importDirArg(effectiveArgs);
  if (targetDir) {
    const missingIncludes = missingComposeIncludeTargets(targetDir);
    if (missingIncludes.length > 0) {
      console.error(`Error: Compose include target not found: ${missingIncludes.join(", ")}`);
      process.exitCode = 1;
      return;
    }
    const targetErrors = missingBuildTargetErrors(targetDir);
    if (targetErrors.length > 0) {
      console.error(`Error: ${targetErrors.join("; ")}`);
      process.exitCode = 1;
      return;
    }
  }
  const forwardedArgs = buildForwardedImportArgs(effectiveArgs, options);
  const refusal = nonInteractiveRefusal(forwardedArgs, commandName);
  if (refusal) {
    console.error(refusal);
    process.exitCode = 1;
    return;
  }
  // Name the folder the importer writes into, and the project that stays untouched when it is another one (#538).
  const noticeDir = importDirArg(forwardedArgs);
  const targetNotice = noticeDir
    ? importTargetNotice(noticeDir, { openProjectRoot: findProjectRoot() ?? null })
    : null;
  if (targetNotice) console.error(targetNotice);
  process.exitCode = await runImport(forwardedArgs);
  // A partial failure may still have written manifests, so clear whatever the exit code.
  clearDiscoveryCache();
  // The importer reads the root Compose file alone; name the Procfiles it left behind (#5033).
  const skipped = skippedImportSources(forwardedArgs);
  if (skipped.length > 0) console.error(skippedSourcesNotice(skipped));
  if (process.exitCode === 0 && forwardedArgs[0] !== TILTFILE_IMPORTER) {
    const dir = forwardedArgs.find((arg) => !arg.startsWith("-")) ?? ".";
    const isDryRun = forwardedArgs.includes("--dry-run");
    await generateImportedMasterConfigs(dir, { dryRun: isDryRun });
    installImportAgentSkills(dir, {
      agentSkills: options.agentSkills,
      dryRun: isDryRun,
    });
    ensureImportGitignore(dir, { dryRun: isDryRun });
  }
}

/**
 * Without a terminal the importer cannot ask its (Y/n) question: it wrote nothing and exited 0, which a coding agent or CI
 * job reads as success. A run that would write, with no `--yes` and no stdin TTY, is refused with exit 1 before it starts.
 */
export function nonInteractiveRefusal(
  forwardedArgs: string[],
  commandName = "flisk import",
  isTTY: boolean = Boolean(process.stdin.isTTY),
): string | null {
  if (isTTY) return null;
  const answersItself = ["--yes", "--dry-run", "--help", "-h"].some((flag) =>
    forwardedArgs.includes(flag),
  );
  if (answersItself) return null;
  return [
    `${commandName}: no terminal to confirm the import, so nothing was written.`,
    `-> Preview first: ${commandName} --dry-run`,
    `-> Then write without a prompt: ${commandName} --yes (or --json)`,
  ].join("\n");
}
