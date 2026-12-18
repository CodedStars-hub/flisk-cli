// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  clearDiscoveryCache: vi.fn(),
}));

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawn: (...args: unknown[]) => mocks.spawn(...args),
}));

vi.mock("../../utils/discovery-context.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/discovery-context.js")>()),
  clearDiscoveryCache: (...args: unknown[]) => mocks.clearDiscoveryCache(...args),
}));

import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import {
  createTempDir,
  fakeSpawn,
  npxArgs,
  runCommandInProcess,
} from "../../test-support/index.js";
import { itSelectsPackageRunner } from "../../test-support/runner-selection.js";
import {
  buildForwardedImportArgs,
  carryOverBuildCommand,
  checkCoreVersion,
  compareSemver,
  composeCommand,
  executeImport,
  IMPORT_PACKAGE,
  importCommand,
  importFailure,
  importInvocation,
  importReport,
  importTargetNotice,
  isVersionAtLeast,
  MIN_CORE_VERSION,
  missingBuildContextFindings,
  nonInteractiveRefusal,
  parseSemver,
  qualifyImportLine,
  RECOMMENDED_CORE_VERSION,
  runImport,
  runImportCaptured,
  syncImportedManifestCommands,
} from "../import.js";

describe("flisk import", () => {
  // These runs stand for a person at a terminal; a run without one is refused (see "flisk import without a terminal").
  const stdinTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  beforeAll(() => {
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  });
  afterAll(() => {
    if (stdinTTY) Object.defineProperty(process.stdin, "isTTY", stdinTTY);
    else delete (process.stdin as { isTTY?: boolean }).isTTY;
  });

  it("forwards every argument, including flags, to flisk-import", () => {
    const inv = importInvocation([".", "--dry-run", "--force"], {}, "linux");
    expect(inv).toMatchObject({
      command: "npx",
      args: ["--yes", IMPORT_PACKAGE, ".", "--dry-run", "--force"],
      shell: false,
      windowsVerbatimArguments: false,
    });
  });

  itSelectsPackageRunner(importInvocation, IMPORT_PACKAGE);

  it("runs the importer from npm at an exact version, not from a git branch", () => {
    expect(IMPORT_PACKAGE).toMatch(/^flisk-import@\d+\.\d+\.\d+$/);
  });

  it("advertises only flags the importer has", () => {
    const help = importCommand.registeredArguments.map((a) => a.description).join(" ");
    expect(help).toContain("--dry-run --yes --force");
    expect(help).not.toContain("--only");
    expect(importCommand.description()).not.toMatch(/procfile|dockerfile|package\.json/i);
  });

  it("honours FLISK_IMPORT_PACKAGE and runs npx without a shell on Windows (#4004)", () => {
    const nodeExe = "C:\\Program Files\\nodejs\\node.exe";
    const npxCli = "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npx-cli.js";
    const inv = importInvocation(
      ["C:\\Users\\Jane Smith\\app", "a&b"],
      { FLISK_IMPORT_PACKAGE: "flisk-import@1" },
      "win32",
      { execPath: nodeExe, exists: (p) => p === npxCli },
    );
    expect(inv).toMatchObject({
      command: nodeExe,
      args: [npxCli, "--yes", "flisk-import@1", "C:\\Users\\Jane Smith\\app", "a&b"],
      shell: false,
      windowsVerbatimArguments: false,
    });
  });

  it("falls back to npx.cmd through cmd.exe with quoted arguments when npx-cli.js is missing", () => {
    const inv = importInvocation(["a&b"], {}, "win32", {
      execPath: "C:\\tools\\flisk.exe",
      comSpec: "cmd.exe",
    });
    expect(inv.command).toBe("cmd.exe");
    expect(inv.shell).toBe(false);
    expect(inv.windowsVerbatimArguments).toBe(true);
    expect(inv.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    expect(inv.args[3]).toContain("npx.cmd");
    expect(inv.args[3]).toContain("a^^^&b");
  });

  it("passes the child's exit code through and inherits stdin and stderr", async () => {
    const { calls, spawnFn } = fakeSpawn({ code: 3 });
    expect(await runImport(["x"], spawnFn, () => "1.3.182")).toBe(3);
    expect((calls[0]?.[2] as { stdio: string[] } | undefined)?.stdio).toEqual([
      "inherit",
      "pipe",
      "inherit",
    ]);
  });

  it("reports a missing npx with exit 127", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const { spawnFn } = fakeSpawn({ error: new Error("ENOENT") });
    expect(await runImport([], spawnFn, () => "1.3.182")).toBe(127);
    expect(err).toHaveBeenCalledWith(
      "flisk import: could not run npx or bunx (ENOENT). Install Node.js (npx) or Bun (bunx) and retry.",
    );
    err.mockRestore();
  });

  it("is registered as `import` and prints its own help instead of flisk-import's", () => {
    expect(importCommand.name()).toBe("import");
    expect(importCommand.helpCommand).toBeDefined();
    expect(importCommand.helpOption).toBeDefined();
  });

  it("registers -y/--yes and --force options with the shared convention", () => {
    const yesOpt = importCommand.options.find((o) => o.long === "--yes");
    expect(yesOpt?.short).toBe("-y");
    const forceOpt = importCommand.options.find((o) => o.long === "--force");
    expect(forceOpt).toBeDefined();
    expect(forceOpt?.short).toBe("-f");
  });

  describe("forwarded arguments contract", () => {
    it("forwards parsed options authoritatively without duplicate flags", () => {
      expect(buildForwardedImportArgs(["./services"], { yes: true })).toEqual([
        "./services",
        "--yes",
      ]);
      expect(buildForwardedImportArgs(["./services"], { force: true })).toEqual([
        "./services",
        "--force",
      ]);
      expect(buildForwardedImportArgs(["./services"], { yes: true, force: true })).toEqual([
        "./services",
        "--yes",
        "--force",
      ]);
    });

    it("strips flags placed before or after directory from positional args so flags are forwarded exactly once", () => {
      // Flag before directory
      expect(buildForwardedImportArgs(["--yes", "./services"], { yes: true })).toEqual([
        "./services",
        "--yes",
      ]);
      // Flag after directory
      expect(buildForwardedImportArgs(["./services", "--yes"], { yes: true })).toEqual([
        "./services",
        "--yes",
      ]);
      // Short form -y in positional args normalized by option
      expect(buildForwardedImportArgs(["-y", "./services"], { yes: true })).toEqual([
        "./services",
        "--yes",
      ]);
      // Short form -y alone in args without options
      expect(buildForwardedImportArgs(["./services", "-y"])).toEqual(["./services", "--yes"]);
      // Short form -f alone in args without options
      expect(buildForwardedImportArgs(["./services", "-f"])).toEqual(["./services", "--force"]);
      // Long form --force in args without options
      expect(buildForwardedImportArgs(["--force", "./services"])).toEqual([
        "./services",
        "--force",
      ]);
      // Mixed short and long forms with --force
      expect(
        buildForwardedImportArgs(["-y", "./services", "--force"], { yes: true, force: true }),
      ).toEqual(["./services", "--yes", "--force"]);
      // Mixed flags in args without options
      expect(buildForwardedImportArgs(["-y", "./services", "-f"])).toEqual([
        "./services",
        "--yes",
        "--force",
      ]);
      // Flags after directory
      expect(buildForwardedImportArgs(["./services", "-y", "-f"])).toEqual([
        "./services",
        "--yes",
        "--force",
      ]);
      // Preserves pass-through options like --dry-run
      expect(buildForwardedImportArgs(["--dry-run", "./services", "-y"])).toEqual([
        "--dry-run",
        "./services",
        "--yes",
      ]);
      // Deduplicates multiple occurrences of flags in args
      expect(buildForwardedImportArgs(["-y", "--yes", "./services", "-f", "--force"])).toEqual([
        "./services",
        "--yes",
        "--force",
      ]);
    });

    it("strips the compose subcommand keyword from forwarded positional arguments", () => {
      expect(buildForwardedImportArgs(["compose", "./services"])).toEqual(["./services"]);
      expect(buildForwardedImportArgs(["compose", "./services"], { dryRun: true })).toEqual([
        "./services",
        "--dry-run",
      ]);
      expect(
        buildForwardedImportArgs(["compose", "./services"], { yes: true, force: true }),
      ).toEqual(["./services", "--yes", "--force"]);
      expect(buildForwardedImportArgs(["compose"])).toEqual([]);
      expect(buildForwardedImportArgs(["compose"], { dryRun: true })).toEqual(["--dry-run"]);
      expect(buildForwardedImportArgs(["compose", "-y", "-f", "./services"])).toEqual([
        "./services",
        "--yes",
        "--force",
      ]);
      expect(buildForwardedImportArgs(["compose", "./compose"])).toEqual(["./compose"]);
    });
  });

  describe("importCommand CLI argument parsing and execution", () => {
    it.each([
      { commandArgs: ["--yes", "."], expectedForwarded: [".", "--yes"] },
      { commandArgs: [".", "-y"], expectedForwarded: [".", "--yes"] },
      { commandArgs: ["--force", "."], expectedForwarded: [".", "--force"] },
      { commandArgs: [".", "-f"], expectedForwarded: [".", "--force"] },
      { commandArgs: ["-y", ".", "-f"], expectedForwarded: [".", "--yes", "--force"] },
      { commandArgs: [".", "-y", "-f"], expectedForwarded: [".", "--yes", "--force"] },
      { commandArgs: ["--force", "--yes", "."], expectedForwarded: [".", "--yes", "--force"] },
      { commandArgs: ["compose", "."], expectedForwarded: ["."] },
      { commandArgs: ["compose", "./services"], expectedForwarded: ["./services"] },
      { commandArgs: ["compose", "--yes", "."], expectedForwarded: [".", "--yes"] },
      { commandArgs: ["compose", ".", "-y"], expectedForwarded: [".", "--yes"] },
      { commandArgs: ["compose", "--force", "."], expectedForwarded: [".", "--force"] },
      { commandArgs: ["compose", ".", "-f"], expectedForwarded: [".", "--force"] },
      { commandArgs: ["compose", "-y", ".", "-f"], expectedForwarded: [".", "--yes", "--force"] },
      { commandArgs: ["compose", "--dry-run"], expectedForwarded: ["--dry-run"] },
      {
        commandArgs: ["compose", "./services", "--dry-run"],
        expectedForwarded: ["./services", "--dry-run"],
      },
      {
        commandArgs: ["--dry-run", "compose", "./services"],
        expectedForwarded: ["./services", "--dry-run"],
      },
      { commandArgs: ["compose"], expectedForwarded: [] },
    ])(
      "normalizes flags regardless of position or alias for $commandArgs",
      async ({ commandArgs, expectedForwarded }) => {
        importCommand.setOptionValue("yes", false);
        importCommand.setOptionValue("force", false);
        importCommand.setOptionValue("dryRun", false);
        composeCommand.setOptionValue("yes", false);
        composeCommand.setOptionValue("force", false);
        composeCommand.setOptionValue("dryRun", false);

        const { calls, spawnFn } = fakeSpawn({ code: 0 });
        mocks.spawn.mockImplementation(spawnFn);
        const prevExitCode = process.exitCode;
        const cwd = process.cwd();
        const tmp = createTempDir();
        fs.mkdirSync(path.join(tmp, "services"));
        process.chdir(tmp);

        try {
          await importCommand.parseAsync(["node", "flisk", ...commandArgs], { from: "node" });

          expect(calls).toHaveLength(1);
          const spawnedArgs = calls[0]?.[1] as string[];
          expect(npxArgs(spawnedArgs).slice(2)).toEqual(expectedForwarded);
        } finally {
          process.chdir(cwd);
          mocks.spawn.mockReset();
          process.exitCode = prevExitCode;
        }
      },
    );
  });

  describe("flisk import compose subcommand", () => {
    it("registers compose as a subcommand of import", () => {
      const sub = importCommand.commands.find((c) => c.name() === "compose");
      expect(sub).toBeDefined();
      expect(sub).toBe(composeCommand);
    });

    it("registers -y/--yes, -f/--force, --dry-run, and --json on compose subcommand", () => {
      const yesOpt = composeCommand.options.find((o) => o.long === "--yes");
      expect(yesOpt?.short).toBe("-y");
      const forceOpt = composeCommand.options.find((o) => o.long === "--force");
      expect(forceOpt?.short).toBe("-f");
      expect(composeCommand.options.find((o) => o.long === "--dry-run")).toBeDefined();
      expect(composeCommand.options.find((o) => o.long === "--json")).toBeDefined();
    });

    it("prints its own --help", () => {
      expect(composeCommand.helpInformation()).toContain("--json");
    });

    it("forwards arguments and dry-run when executed directly through composeCommand", async () => {
      composeCommand.setOptionValue("yes", false);
      composeCommand.setOptionValue("force", false);
      composeCommand.setOptionValue("dryRun", false);

      const { calls, spawnFn } = fakeSpawn({ code: 0 });
      mocks.spawn.mockImplementation(spawnFn);
      const prevExitCode = process.exitCode;
      const cwd = process.cwd();
      const tmp = createTempDir();
      fs.mkdirSync(path.join(tmp, "legacy"));
      process.chdir(tmp);

      try {
        await composeCommand.parseAsync(["node", "flisk", "compose", "./legacy", "--dry-run"], {
          from: "node",
        });

        expect(calls).toHaveLength(1);
        const spawnedArgs = calls[0]?.[1] as string[];
        expect(npxArgs(spawnedArgs).slice(2)).toEqual(["./legacy", "--dry-run"]);
      } finally {
        process.chdir(cwd);
        mocks.spawn.mockReset();
        process.exitCode = prevExitCode;
      }
    });

    it("forwards empty arguments when executed directly through composeCommand without dir", async () => {
      composeCommand.setOptionValue("yes", false);
      composeCommand.setOptionValue("force", false);
      composeCommand.setOptionValue("dryRun", false);

      const { calls, spawnFn } = fakeSpawn({ code: 0 });
      mocks.spawn.mockImplementation(spawnFn);
      const prevExitCode = process.exitCode;

      try {
        await composeCommand.parseAsync(["node", "flisk", "compose"], {
          from: "node",
        });

        expect(calls).toHaveLength(1);
        const spawnedArgs = calls[0]?.[1] as string[];
        expect(npxArgs(spawnedArgs).slice(2)).toEqual([]);
      } finally {
        mocks.spawn.mockReset();
        process.exitCode = prevExitCode;
      }
    });
  });

  describe("core version gate", () => {
    it("compares semver versions accurately", () => {
      expect(isVersionAtLeast("1.3.104", MIN_CORE_VERSION)).toBe(true);
      expect(isVersionAtLeast("1.3.182", MIN_CORE_VERSION)).toBe(true);
      expect(isVersionAtLeast("1.4.0", MIN_CORE_VERSION)).toBe(true);
      expect(isVersionAtLeast("2.0.0", MIN_CORE_VERSION)).toBe(true);
      expect(isVersionAtLeast("1.3.103", MIN_CORE_VERSION)).toBe(false);
      expect(isVersionAtLeast("1.2.99", MIN_CORE_VERSION)).toBe(false);
      expect(isVersionAtLeast("invalid", MIN_CORE_VERSION)).toBe(false);
      // Prerelease handling (CodeRabbit review): 1.3.104-rc.1 is strictly less than 1.3.104
      expect(isVersionAtLeast("1.3.104-rc.1", MIN_CORE_VERSION)).toBe(false);
      expect(isVersionAtLeast("1.3.104-alpha", MIN_CORE_VERSION)).toBe(false);
      expect(isVersionAtLeast("1.3.105-rc.1", MIN_CORE_VERSION)).toBe(true);
      expect(isVersionAtLeast("1.4.0-rc.1", MIN_CORE_VERSION)).toBe(true);
      expect(isVersionAtLeast("1.3.104+build123", MIN_CORE_VERSION)).toBe(true);
    });

    it("allows execution when core meets or exceeds MIN_CORE_VERSION", () => {
      const check = checkCoreVersion("1.3.104", ["."]);
      expect(check.ok).toBe(true);
      expect(check.message).toBeUndefined();
    });

    it("refuses writing when core is older than 1.3.104 and prints upgrade guidance", () => {
      const check = checkCoreVersion("1.3.103", [".", "--yes"]);
      expect(check.ok).toBe(false);
      expect(check.message).toContain("1.3.103");
      expect(check.message).toContain(MIN_CORE_VERSION);
      expect(check.message).toContain("flisk upgrade");
    });

    it("permits --dry-run even on older core versions since nothing is written", () => {
      const check = checkCoreVersion("1.3.103", [".", "--dry-run"]);
      expect(check.ok).toBe(true);
    });

    it("permits --help even on older core versions", () => {
      const check = checkCoreVersion("1.3.103", ["--help"]);
      expect(check.ok).toBe(true);
    });

    it("permits -h shorthand even on older core versions", () => {
      const check = checkCoreVersion("1.3.103", ["-h"]);
      expect(check.ok).toBe(true);
    });

    it("defaults to write check when no arguments are provided", () => {
      const check = checkCoreVersion("1.3.103");
      expect(check.ok).toBe(false);
      expect(check.message).toContain("flisk upgrade");
    });

    it("exits 1 without spawning when core version is below minimum", async () => {
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      const { calls, spawnFn } = fakeSpawn({ code: 0 });
      const exitCode = await runImport([".", "--yes"], spawnFn, () => "1.3.100");
      expect(exitCode).toBe(1);
      expect(calls).toHaveLength(0);
      expect(err).toHaveBeenCalledWith(expect.stringContaining("flisk upgrade"));
      err.mockRestore();
    });

    it("resolves to exit code 1 when child process exits with null or undefined code", async () => {
      const { spawnFn: nullCodeSpawn } = fakeSpawn({ code: null });
      expect(await runImport(["."], nullCodeSpawn, () => "1.3.200")).toBe(1);

      const { spawnFn: undefinedCodeSpawn } = fakeSpawn({ code: undefined });
      expect(await runImport(["."], undefinedCodeSpawn, () => "1.3.200")).toBe(1);
    });
  });

  describe("parseSemver and compareSemver helpers", () => {
    it("parses valid semantic version strings correctly", () => {
      expect(parseSemver("1.2.3")).toEqual({
        major: 1,
        minor: 2,
        patch: 3,
        prerelease: [],
      });
      expect(parseSemver("v2.4.6")).toEqual({
        major: 2,
        minor: 4,
        patch: 6,
        prerelease: [],
      });
      expect(parseSemver("1.2")).toEqual({
        major: 1,
        minor: 2,
        patch: 0,
        prerelease: [],
      });
      expect(parseSemver("1.0.0-alpha.1")).toEqual({
        major: 1,
        minor: 0,
        patch: 0,
        prerelease: ["alpha", 1],
      });
      expect(parseSemver("1.0.0+20130313144700")).toEqual({
        major: 1,
        minor: 0,
        patch: 0,
        prerelease: [],
      });
    });

    it("returns null for unparseable version strings", () => {
      expect(parseSemver("")).toBeNull();
      expect(parseSemver("   ")).toBeNull();
      expect(parseSemver("not-a-version")).toBeNull();
      expect(parseSemver("1.2.3.4")).toBeNull();
      expect(parseSemver("1.x.3")).toBeNull();
    });

    it("compares semver strings according to SemVer 2.0.0 specification", () => {
      // Major difference
      expect(compareSemver("2.0.0", "1.9.9")).toBe(1);
      expect(compareSemver("1.0.0", "2.0.0")).toBe(-1);

      // Minor difference
      expect(compareSemver("1.5.0", "1.4.99")).toBe(1);
      expect(compareSemver("1.4.99", "1.5.0")).toBe(-1);

      // Patch difference
      expect(compareSemver("1.3.105", "1.3.104")).toBe(1);
      expect(compareSemver("1.3.104", "1.3.105")).toBe(-1);

      // Equal versions
      expect(compareSemver("1.3.104", "1.3.104")).toBe(0);

      // Prerelease comparison: normal version has higher precedence than prerelease
      expect(compareSemver("1.0.0", "1.0.0-alpha")).toBe(1);
      expect(compareSemver("1.0.0-alpha", "1.0.0")).toBe(-1);
      expect(compareSemver("1.0.0-alpha", "1.0.0-alpha")).toBe(0);

      // Prerelease identifiers comparison
      expect(compareSemver("1.0.0-alpha", "1.0.0-beta")).toBe(-1);
      expect(compareSemver("1.0.0-beta", "1.0.0-alpha")).toBe(1);
      expect(compareSemver("1.0.0-1", "1.0.0-2")).toBe(-1);
      expect(compareSemver("1.0.0-2", "1.0.0-1")).toBe(1);
      expect(compareSemver("1.0.0-1", "1.0.0-alpha")).toBe(-1); // numeric has lower precedence than string
      expect(compareSemver("1.0.0-alpha", "1.0.0-1")).toBe(1); // string has higher precedence than numeric
      expect(compareSemver("1.0.0-alpha.1", "1.0.0-alpha")).toBe(1);
      expect(compareSemver("1.0.0-alpha", "1.0.0-alpha.1")).toBe(-1); // fewer prerelease components has lower precedence

      // Invalid inputs return null
      expect(compareSemver("invalid", "1.0.0")).toBeNull();
      expect(compareSemver("1.0.0", "invalid")).toBeNull();
    });

    it("validates that RECOMMENDED_CORE_VERSION is at least MIN_CORE_VERSION", () => {
      expect(isVersionAtLeast(RECOMMENDED_CORE_VERSION, MIN_CORE_VERSION)).toBe(true);
      expect(compareSemver(RECOMMENDED_CORE_VERSION, MIN_CORE_VERSION)).toBe(1);
    });
  });
});

const IMPORTER_OUTPUT = [
  "Plan for ./legacy (stack legacy):",
  "  api   create  services/legacy/api/service.json",
  "  wrote services/legacy/api/service.json",
  "  wrote services/legacy/worker/service.json",
  "",
  "Wrote 2 service.json file(s).",
  "",
].join("\n");

describe("flisk import --json", () => {
  it("runs the importer with piped output and no stdin, and resolves to what it printed", async () => {
    const { calls, spawnFn } = fakeSpawn({ code: 0, stdout: "out", stderr: "err" });
    expect(await runImportCaptured([".", "--yes"], spawnFn, () => "1.3.200")).toEqual({
      exitCode: 0,
      stdout: "out",
      stderr: "err",
    });
    expect((calls[0]?.[2] as { stdio: unknown } | undefined)?.stdio).toEqual([
      "ignore",
      "pipe",
      "pipe",
    ]);
  });

  it("reports the core version gate and a missing npx as runs, not throws", async () => {
    const gate = fakeSpawn({ code: 0 });
    const refused = await runImportCaptured([".", "--yes"], gate.spawnFn, () => "1.3.100");
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain("flisk upgrade");
    expect(gate.calls).toHaveLength(0);

    const missing = fakeSpawn({ error: new Error("ENOENT") });
    const run = await runImportCaptured(["."], missing.spawnFn, () => "1.3.200");
    expect(run.exitCode).toBe(127);
    expect(run.stderr).toBe(
      "flisk import: could not run npx or bunx (ENOENT). Install Node.js (npx) or Bun (bunx) and retry.",
    );
    expect((await runImportCaptured(["."], fakeSpawn({ code: null }).spawnFn)).exitCode).toBe(1);
  });

  it("forwards a parsed --dry-run once", () => {
    expect(buildForwardedImportArgs(["./legacy"], { dryRun: true, yes: true })).toEqual([
      "./legacy",
      "--dry-run",
      "--yes",
    ]);
    expect(buildForwardedImportArgs(["--dry-run", "./legacy"], { dryRun: true })).toEqual([
      "--dry-run",
      "./legacy",
    ]);
  });

  it("reads the written files from the importer's 'wrote' lines", () => {
    expect(
      importReport(["./legacy", "--yes", "--force"], {
        exitCode: 0,
        stdout: IMPORTER_OUTPUT,
        stderr: "",
      }),
    ).toEqual({
      dir: "./legacy",
      dryRun: false,
      force: true,
      written: ["services/legacy/api/service.json", "services/legacy/worker/service.json"],
      services: [],
      skipped: [],
      planned: [],
      output: IMPORTER_OUTPUT.trim(),
    });
    expect(
      importReport(["--dry-run", "--yes"], {
        exitCode: 0,
        stdout: "Dry run: nothing written.",
        stderr: "",
      }),
    ).toMatchObject({ dir: ".", dryRun: true, written: [] });
  });

  it("turns a failed run into IMPORT_FAILED with the importer's message, hints and exit code", () => {
    const error = importFailure({
      exitCode: 2,
      stdout: "",
      stderr: "Error: docker-compose.yml is not valid YAML\n  -> Fix line 3\n",
    });
    expect(error).toMatchObject({
      code: "IMPORT_FAILED",
      message: "docker-compose.yml is not valid YAML",
      suggestions: ["Fix line 3"],
      exitCode: 2,
    });
    expect(
      importFailure({
        exitCode: 1,
        stdout: "Plan\nNothing to import: no service in docker-compose.yml could be mapped.\n",
        stderr: "",
      }).message,
    ).toBe("Nothing to import: no service in docker-compose.yml could be mapped.");
    expect(importFailure({ exitCode: 127, stdout: "", stderr: "" })).toMatchObject({
      message: "flisk-import exited with code 127",
      suggestions: [expect.stringContaining("Install Node.js (npx) or Bun (bunx)")],
    });
  });

  describe("the command", () => {
    // In-process runs keep Commander's option values, so each case resets the ones it sets.
    const reset = () => {
      for (const name of ["yes", "force", "dryRun", "json"]) {
        importCommand.setOptionValue(name, false);
        composeCommand.setOptionValue(name, false);
      }
    };

    it.each([
      [
        "prints one envelope with what the importer wrote and implies --yes",
        ["./legacy", "--json"],
      ],
      [
        "prints JSON envelope when running compose subcommand with --json",
        ["compose", "./legacy", "--json"],
      ],
    ])("%s", async (_label, cliArgs) => {
      reset();
      const { calls, spawnFn } = fakeSpawn({ code: 0, stdout: IMPORTER_OUTPUT });
      mocks.spawn.mockImplementation(spawnFn);
      try {
        const tmp = createTempDir();
        fs.mkdirSync(path.join(tmp, "legacy"));
        const result = await runCommandInProcess(importCommand, cliArgs, tmp);
        expect(result.status).toBeUndefined();
        expect(npxArgs(calls[0]?.[1] as string[] | undefined).slice(2)).toEqual([
          "./legacy",
          "--yes",
        ]);
        expect(JSON.parse(result.stdout)).toEqual({
          schemaVersion: 1,
          data: {
            dir: "./legacy",
            dryRun: false,
            force: false,
            written: ["services/legacy/api/service.json", "services/legacy/worker/service.json"],
            services: [],
            skipped: [],
            planned: [],
            output: IMPORTER_OUTPUT.trim(),
          },
          errors: [],
        });
        // Under --json, the report belongs only in data.output and must not be duplicated on stderr.
        expect(result.stderr).toBe("");
      } finally {
        mocks.spawn.mockReset();
        reset();
      }
    });

    it("prints an IMPORT_FAILED envelope and exits with the importer's code", async () => {
      reset();
      const { spawnFn } = fakeSpawn({
        code: 1,
        stdout: "Nothing to import: no service in docker-compose.yml could be mapped.\n",
      });
      mocks.spawn.mockImplementation(spawnFn);
      try {
        const result = await runCommandInProcess(
          importCommand,
          ["--dry-run", "--json"],
          createTempDir(),
        );
        expect(result.status).toBe(1);
        expect(JSON.parse(result.stdout)).toEqual({
          schemaVersion: 1,
          data: null,
          errors: [
            {
              code: "IMPORT_FAILED",
              message: "Nothing to import: no service in docker-compose.yml could be mapped.",
              suggestions: [
                "Run `flisk import --dry-run` to see the plan without writing anything",
              ],
            },
          ],
        });
      } finally {
        mocks.spawn.mockReset();
        reset();
      }
    });

    it("prints JSON envelope for compose --dry-run --json without dir argument", async () => {
      reset();
      const { calls, spawnFn } = fakeSpawn({
        code: 0,
        stdout: "Dry run: nothing written.",
      });
      mocks.spawn.mockImplementation(spawnFn);
      try {
        const result = await runCommandInProcess(
          importCommand,
          ["compose", "--dry-run", "--json"],
          createTempDir(),
        );
        expect(result.status).toBeUndefined();
        expect(npxArgs(calls[0]?.[1] as string[] | undefined).slice(2)).toEqual([
          "--dry-run",
          "--yes",
        ]);
        expect(JSON.parse(result.stdout)).toEqual({
          schemaVersion: 1,
          data: {
            dir: ".",
            dryRun: true,
            force: false,
            written: [],
            services: [],
            skipped: [],
            planned: [],
            output: "Dry run: nothing written.",
          },
          errors: [],
        });
      } finally {
        mocks.spawn.mockReset();
        reset();
      }
    });
  });

  describe("carrying over command on services with build (#3060)", () => {
    it("preserves quoted arguments and intentional empty arguments in command (#3060)", () => {
      const manifest = {
        appName: "api",
        appType: "bring-your-own",
        buildContext: "./api",
      };
      const quotedResult = carryOverBuildCommand(
        manifest,
        "node server.js --title 'hello world' --env \"test env\"",
      );
      expect(quotedResult.container).toEqual({
        command: ["node", "server.js", "--title", "hello world", "--env", "test env"],
      });

      const arrayWithEmpty = carryOverBuildCommand(manifest, ["node", "server.js", "", "--arg"]);
      expect(arrayWithEmpty.container).toEqual({
        command: ["node", "server.js", "", "--arg"],
      });
    });

    it("carries over string command on a service with buildContext as container.command", () => {
      const manifest = {
        appName: "api",
        appType: "bring-your-own",
        buildContext: "./api",
        dockerfile: "Dockerfile",
      };
      const result = carryOverBuildCommand(manifest, "node server.js --port 3000");
      expect(result).toEqual({
        appName: "api",
        appType: "bring-your-own",
        buildContext: "./api",
        dockerfile: "Dockerfile",
        container: {
          command: ["node", "server.js", "--port", "3000"],
        },
      });
    });

    it("carries over string array command on a service with build object as container.command", () => {
      const manifest = {
        appName: "worker",
        appType: "bring-your-own",
        build: { context: ".", dockerfile: "Dockerfile.worker" },
      };
      const result = carryOverBuildCommand(manifest, ["python", "-m", "worker"]);
      expect(result).toEqual({
        appName: "worker",
        appType: "bring-your-own",
        build: { context: ".", dockerfile: "Dockerfile.worker" },
        container: {
          command: ["python", "-m", "worker"],
        },
      });
    });

    it("migrates top-level command on a built service to container.command and removes top-level command", () => {
      const manifest = {
        appName: "api",
        appType: "bring-your-own",
        dockerfile: "Dockerfile",
        command: ["node", "server.js"],
      };
      const result = carryOverBuildCommand(manifest);
      expect(result).toEqual({
        appName: "api",
        appType: "bring-your-own",
        dockerfile: "Dockerfile",
        container: {
          command: ["node", "server.js"],
        },
      });
      expect(result.command).toBeUndefined();
    });

    it("preserves existing container configuration when adding command", () => {
      const manifest = {
        appName: "api",
        appType: "bring-your-own",
        buildContext: "./api",
        container: {
          user: "node",
          networkAliases: ["api-internal"],
        },
      };
      const result = carryOverBuildCommand(manifest, ["npm", "start"]);
      expect(result).toEqual({
        appName: "api",
        appType: "bring-your-own",
        buildContext: "./api",
        container: {
          user: "node",
          networkAliases: ["api-internal"],
          command: ["npm", "start"],
        },
      });
    });

    it("does not alter native local command service without build or image", () => {
      const manifest = {
        appName: "api",
        appType: "backend",
        command: "node server.js",
      };
      const result = carryOverBuildCommand(manifest);
      expect(result).toEqual(manifest);
      expect(result.container).toBeUndefined();
      expect(result.command).toBe("node server.js");
    });

    it("syncImportedManifestCommands normalizes written service.json files", () => {
      const tempDir = createTempDir();
      const serviceJsonPath = path.join(tempDir, "service.json");
      fs.writeFileSync(
        serviceJsonPath,
        JSON.stringify(
          {
            appName: "web",
            appType: "bring-your-own",
            buildContext: ".",
            dockerfile: "Dockerfile",
            command: ["bun", "run", "dev"],
          },
          null,
          2,
        ),
      );

      syncImportedManifestCommands([serviceJsonPath]);

      const updated = JSON.parse(fs.readFileSync(serviceJsonPath, "utf-8"));
      expect(updated.container).toEqual({
        command: ["bun", "run", "dev"],
      });
      expect(updated.command).toBeUndefined();
    });

    it("retains command in container.command for a fixture service defining both build: and command:", async () => {
      const tempDir = createTempDir();
      const stackDir = path.join(tempDir, "services", "fixture-stack", "web");
      fs.mkdirSync(stackDir, { recursive: true });

      const serviceJsonPath = path.join(stackDir, "service.json");
      // What the importer writes for a Compose service with both build: and command: (a top-level command)
      const initialManifest = {
        $schema: "https://flisk.sh/schema.service.json",
        schemaVersion: 1,
        appName: "web",
        appType: "bring-your-own",
        stack: "fixture-stack",
        port: 3000,
        buildContext: "../../..",
        dockerfile: "Dockerfile",
        command: "node server.js --port 3000",
      };
      fs.writeFileSync(serviceJsonPath, JSON.stringify(initialManifest, null, 2));

      // The post-import sync moves it into container.command and keeps the build settings
      syncImportedManifestCommands([serviceJsonPath]);

      const readManifest = JSON.parse(fs.readFileSync(serviceJsonPath, "utf-8"));
      expect(readManifest.buildContext).toBe("../../..");
      expect(readManifest.dockerfile).toBe("Dockerfile");
      expect(readManifest.container).toBeDefined();
      expect(readManifest.container.command).toEqual(["node", "server.js", "--port", "3000"]);
      expect(readManifest.command).toBeUndefined();
    });
  });
});

describe("flisk import without a terminal", () => {
  it("refuses a run that would write, instead of exiting 0 with nothing written", () => {
    const message = nonInteractiveRefusal(["."], "flisk import", false);
    expect(message).toContain("nothing was written");
    expect(message).toContain("flisk import --dry-run");
    expect(message).toContain("flisk import --yes");
  });

  it.each([["--yes"], ["--dry-run"], ["--help"]])("lets %s through: it needs no answer", (flag) => {
    expect(nonInteractiveRefusal([".", flag], "flisk import", false)).toBeNull();
  });

  it.each([
    [["."], false, 1],
    [[".", "--dry-run"], true, 0],
    [[".", "--yes"], true, 0],
  ])(
    "flisk import %j without a terminal: importer spawned %s, exit %i",
    async (args, spawned, exitCode) => {
      for (const name of ["yes", "force", "dryRun", "json"])
        importCommand.setOptionValue(name, false);
      const stdinTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
      Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
      const { calls, spawnFn } = fakeSpawn({ code: 0 });
      mocks.spawn.mockImplementation(spawnFn);
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      const previousExitCode = process.exitCode;
      try {
        process.exitCode = undefined;
        await importCommand.parseAsync(["node", "flisk", ...args], { from: "node" });

        expect(calls.length > 0).toBe(spawned);
        expect(process.exitCode ?? 0).toBe(exitCode);
        if (!spawned) expect(err.mock.calls.flat().join("\n")).toContain("nothing was written");
      } finally {
        process.exitCode = previousExitCode;
        err.mockRestore();
        mocks.spawn.mockReset();
        if (stdinTTY) Object.defineProperty(process.stdin, "isTTY", stdinTTY);
        else delete (process.stdin as { isTTY?: boolean }).isTTY;
      }
    },
  );

  it("asks as before in a terminal", () => {
    expect(nonInteractiveRefusal(["."], "flisk import", true)).toBeNull();
  });
});

describe("flisk import on native Windows", () => {
  it.each([
    ["win32", undefined, true],
    ["win32", "1", false],
    ["linux", undefined, false],
  ])(
    "platform %s, FLISK_ALLOW_NATIVE_WINDOWS=%s: notice printed %s, import still runs",
    async (platform, allow, printed) => {
      for (const name of ["yes", "force", "dryRun", "json"])
        importCommand.setOptionValue(name, false);
      const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");
      const previousAllow = process.env.FLISK_ALLOW_NATIVE_WINDOWS;
      const { calls, spawnFn } = fakeSpawn({ code: 0 });
      mocks.spawn.mockImplementation(spawnFn);
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      const previousExitCode = process.exitCode;
      try {
        Object.defineProperty(process, "platform", { configurable: true, value: platform });
        if (allow === undefined) delete process.env.FLISK_ALLOW_NATIVE_WINDOWS;
        else process.env.FLISK_ALLOW_NATIVE_WINDOWS = allow;
        process.exitCode = undefined;
        await importCommand.parseAsync(["node", "flisk", ".", "--dry-run"], { from: "node" });

        expect(calls.length).toBeGreaterThan(0);
        expect(err.mock.calls.flat().join("\n").includes("needs Ubuntu on WSL2")).toBe(printed);
      } finally {
        if (platformDescriptor) Object.defineProperty(process, "platform", platformDescriptor);
        if (previousAllow === undefined) delete process.env.FLISK_ALLOW_NATIVE_WINDOWS;
        else process.env.FLISK_ALLOW_NATIVE_WINDOWS = previousAllow;
        process.exitCode = previousExitCode;
        err.mockRestore();
        mocks.spawn.mockReset();
      }
    },
  );
});

describe("import discovery cache invalidation", () => {
  beforeEach(() => mocks.clearDiscoveryCache.mockClear());

  it("clears cached discovery after a successful --json import", async () => {
    const { spawnFn } = fakeSpawn({ code: 0, stdout: IMPORTER_OUTPUT });
    mocks.spawn.mockImplementation(spawnFn);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    // The fabricated output names services/legacy/api/service.json relative to the cwd; keep it off the repo.
    const originalCwd = process.cwd();
    const tmp = createTempDir();
    fs.mkdirSync(path.join(tmp, "legacy"));
    process.chdir(tmp);
    try {
      await executeImport(["./legacy"], { json: true, yes: true });
      expect(mocks.clearDiscoveryCache).toHaveBeenCalledTimes(1);
    } finally {
      mocks.spawn.mockReset();
      logSpy.mockRestore();
      process.chdir(originalCwd);
    }
  });

  it("clears cached discovery after a successful terminal import", async () => {
    const { spawnFn } = fakeSpawn({ code: 0 });
    mocks.spawn.mockImplementation(spawnFn);
    const previousExitCode = process.exitCode;
    const originalCwd = process.cwd();
    const tmp = createTempDir();
    fs.mkdirSync(path.join(tmp, "legacy"));
    process.chdir(tmp);
    try {
      await executeImport(["./legacy"], { yes: true });
      expect(process.exitCode ?? 0).toBe(0);
      expect(mocks.clearDiscoveryCache).toHaveBeenCalledTimes(1);
    } finally {
      mocks.spawn.mockReset();
      process.chdir(originalCwd);
      process.exitCode = previousExitCode;
    }
  });

  it("clears cached discovery after a failed terminal import, which may have written some manifests", async () => {
    const { spawnFn } = fakeSpawn({ code: 3 });
    mocks.spawn.mockImplementation(spawnFn);
    const previousExitCode = process.exitCode;
    const originalCwd = process.cwd();
    const tmp = createTempDir();
    fs.mkdirSync(path.join(tmp, "legacy"));
    process.chdir(tmp);
    try {
      await executeImport(["./legacy"], { yes: true });
      expect(process.exitCode).toBe(3);
      expect(mocks.clearDiscoveryCache).toHaveBeenCalledTimes(1);
    } finally {
      mocks.spawn.mockReset();
      process.chdir(originalCwd);
      process.exitCode = previousExitCode;
    }
  });
});

describe("flisk import --json stderr contract", () => {
  it("keeps stderr empty on --dry-run --json while preserving data.output", async () => {
    const dryRunReport = "Found 2 service(s)\nRead only: docker-compose.yml\n";
    mocks.spawn.mockImplementation(
      fakeSpawn({ code: 0, stdout: dryRunReport, stderr: "bun installer noise\n" }).spawnFn,
    );
    const result = await runCommandInProcess(
      importCommand,
      ["--dry-run", "--json"],
      createTempDir(),
    );
    mocks.spawn.mockReset();
    for (const option of ["yes", "force", "dryRun", "json"]) {
      importCommand.setOptionValue(option, false);
    }
    const envelope = JSON.parse(result.stdout);
    expect(result.status).toBeUndefined();
    expect(result.stderr).toBe("");
    expect(envelope.errors).toEqual([]);
    expect(envelope.data.dryRun).toBe(true);
    expect(envelope.data.output).toBe(dryRunReport.trim());
  });

  it("reports build.dockerfile_inline as unsupported instead of missing Dockerfile (#639)", () => {
    const dir = createTempDir();
    fs.writeFileSync(
      path.join(dir, "docker-compose.yml"),
      "services:\n  api:\n    build:\n      dockerfile_inline: |\n        FROM nginx:alpine\n",
      "utf8",
    );
    const findings = missingBuildContextFindings(
      [
        {
          name: "api",
          kind: "backend",
          dependsOn: [],
          notes: [],
          build: { context: ".", dockerfile: "Dockerfile" },
        },
      ],
      dir,
    );
    expect(findings).toEqual([
      {
        label:
          "api: build.dockerfile_inline is not imported; extract the inline contents into a Dockerfile and reference it with build.dockerfile",
        anchor: "cov-build-context",
      },
    ]);
  });
});

describe("flisk import names the folder it writes into (#538)", () => {
  it("stays quiet when the target is the current folder", () => {
    expect(importTargetNotice(".", { cwd: "/tmp/proj" })).toBeNull();
  });

  it("prints the absolute target for another folder", () => {
    expect(importTargetNotice("./imp", { cwd: "/tmp/proj" })).toBe(
      `-> Import target: ${path.resolve("/tmp/proj", "imp")}`,
    );
  });

  it("says the open project is not changed when the target is another project", () => {
    const notice = importTargetNotice("./imp", {
      cwd: "/tmp/proj",
      openProjectRoot: "/tmp/proj",
    });
    expect(notice).toContain(`-> Import target: ${path.resolve("/tmp/proj", "imp")}`);
    expect(notice).toContain(`the project at ${path.resolve("/tmp/proj")} is not changed`);
  });

  it("prints the notice on a terminal import from inside another project", async () => {
    const { spawnFn } = fakeSpawn({ code: 0 });
    mocks.spawn.mockImplementation(spawnFn);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const previousExitCode = process.exitCode;
    const originalCwd = process.cwd();
    const tmp = createTempDir();
    fs.mkdirSync(path.join(tmp, ".flisk"));
    fs.writeFileSync(path.join(tmp, ".flisk", "project.json"), "{}\n");
    fs.mkdirSync(path.join(tmp, "imp"));
    process.chdir(tmp);
    try {
      await executeImport(["./imp"], { yes: true });
      expect(process.exitCode ?? 0).toBe(0);
      const printed = err.mock.calls.flat().join("\n");
      expect(printed).toContain(`-> Import target: ${path.resolve(tmp, "imp")}`);
      expect(printed).toContain(`the project at ${tmp} is not changed`);
    } finally {
      mocks.spawn.mockReset();
      err.mockRestore();
      process.chdir(originalCwd);
      process.exitCode = previousExitCode;
    }
  });

  it.each([
    ["new", false],
    ["existing", true],
  ])("names the target's %s AGENTS.md after the import", async (_name, hasAgentsMd) => {
    const { spawnFn } = fakeSpawn({ code: 0 });
    mocks.spawn.mockImplementation(spawnFn);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const previousExitCode = process.exitCode;
    const originalCwd = process.cwd();
    const tmp = createTempDir();
    const target = path.join(tmp, "imp");
    fs.mkdirSync(path.join(target, ".flisk"), { recursive: true });
    fs.writeFileSync(path.join(target, ".flisk", "project.json"), "{}\n");
    if (hasAgentsMd) fs.writeFileSync(path.join(target, "AGENTS.md"), "mine\n");
    process.chdir(tmp);
    try {
      const agentsMd = path.join(path.resolve("imp"), "AGENTS.md");
      await executeImport(["./imp"], { yes: true });
      expect(err.mock.calls.flat().join("\n")).toContain(
        hasAgentsMd ? `${agentsMd} already exists` : `wrote ${agentsMd} and`,
      );
    } finally {
      mocks.spawn.mockReset();
      err.mockRestore();
      process.chdir(originalCwd);
      process.exitCode = previousExitCode;
    }
  });

  it("qualifies the paths the importer reports with the folder it wrote into", () => {
    const target = path.resolve("/tmp/proj", "imp");
    expect(qualifyImportLine("    write:     services/api/service.json  [create]", target)).toBe(
      `    write:     ${path.join(target, "services/api/service.json")}  [create]`,
    );
    expect(qualifyImportLine("  wrote services/api/service.json", target)).toBe(
      `  wrote ${path.join(target, "services/api/service.json")}`,
    );
    expect(qualifyImportLine("  api   create  services/api/service.json", target)).toBe(
      `  api   create  ${path.join(target, "services/api/service.json")}`,
    );
    expect(qualifyImportLine("Read only: docker-compose.yml.", target)).toBe(
      "Read only: docker-compose.yml.",
    );
    expect(qualifyImportLine("  wrote services/api/service.json", null)).toBe(
      "  wrote services/api/service.json",
    );
  });

  it("writes into the target project, not the open one, and reports paths inside the target", async () => {
    const root = createTempDir();
    const open = path.join(root, "open");
    const sibling = path.join(root, "sibling");
    fs.mkdirSync(open);
    fs.mkdirSync(sibling);
    const written = "services/api/service.json";
    // A stand-in importer: like the real one it writes under the folder it is given and prints paths relative to it.
    const spawnFn = ((_command: string, args: string[]) => {
      const dir = path.resolve(args.find((arg) => arg === sibling || arg === open) ?? ".");
      fs.mkdirSync(path.join(dir, "services/api"), { recursive: true });
      fs.writeFileSync(path.join(dir, written), "{}\n");
      const stdout = new EventEmitter();
      const child = Object.assign(new EventEmitter(), { stdout });
      queueMicrotask(() => {
        stdout.emit("data", Buffer.from(`  wrote ${written}\n`));
        child.emit("close", 0);
      });
      return child;
    }) as never;
    const printed: string[] = [];
    const out = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      printed.push(String(chunk));
      return true;
    });
    const originalCwd = process.cwd();
    process.chdir(open);
    try {
      expect(await runImport([sibling, "--yes"], spawnFn)).toBe(0);
    } finally {
      process.chdir(originalCwd);
      out.mockRestore();
    }
    expect(fs.existsSync(path.join(sibling, written))).toBe(true);
    expect(fs.existsSync(path.join(open, "services"))).toBe(false);
    const reported = printed.join("");
    expect(reported).toContain(`wrote ${path.join(fs.realpathSync(sibling), written)}`);
    expect(reported).not.toMatch(/wrote services\//);
  });
});

describe("flisk import with another target folder", () => {
  it("shows a question that has no newline before the importer is answered", async () => {
    const stdout = new EventEmitter();
    const child = Object.assign(new EventEmitter(), { stdout });
    mocks.spawn.mockImplementation(() => child as never);
    const write = vi.spyOn(process.stdout, "write").mockImplementation((() => true) as never);
    try {
      const done = runImport(["./elsewhere"]);
      stdout.emit(
        "data",
        Buffer.from("  wrote services/a/service.json\nWrite these files? (y/N) "),
      );
      const printed = () => write.mock.calls.map((call) => String(call[0])).join("");
      expect(printed()).toContain("Write these files? (y/N) ");
      expect(printed()).toContain(
        path.join(path.resolve("./elsewhere"), "services/a/service.json"),
      );
      child.emit("close", 1);
      await done;
    } finally {
      write.mockRestore();
      mocks.spawn.mockReset();
    }
  });
});
