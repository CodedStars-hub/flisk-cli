// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { EventEmitter } from "node:events";
import fs, {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path, { join, sep } from "node:path";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
}));

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawn: (...args: unknown[]) => mocks.spawn(...args),
}));

import {
  createTempDir,
  createTempProject,
  npxArgs,
  parseEnvelope,
  runCommandInProcess,
} from "../../test-support/index.js";
import { itSelectsPackageRunner } from "../../test-support/runner-selection.js";
import type { PackageRunnerRuntime } from "../../utils/npx-invocation.js";
import { findProjectRoot } from "../../utils/paths.js";
import {
  buildForwardedExportArgs,
  canonicalDir,
  composeCheckFile,
  EXPORT_PACKAGE,
  exportCommand,
  exportInvocation,
  exportProjectDir,
  runExport,
} from "../export.js";

function fakeSpawn(outcome: {
  code?: number | null;
  error?: Error;
  stderr?: string | Buffer | Array<string | Buffer>;
  stdout?: string;
}) {
  const calls: unknown[][] = [];
  const spawnFn = ((command: string, args: string[], options: unknown) => {
    calls.push([command, args, options]);
    const child = Object.assign(new EventEmitter(), {
      stderr: new EventEmitter(),
      stdout: new EventEmitter(),
    });
    queueMicrotask(() => {
      if (outcome.error) {
        child.emit("error", outcome.error);
        child.emit("close", -2);
        return;
      }
      for (const chunk of [outcome.stderr ?? []].flat()) {
        child.stderr.emit("data", Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      if (outcome.stdout) child.stdout.emit("data", Buffer.from(outcome.stdout));
      child.emit("close", outcome.code);
    });
    return child;
  }) as never;
  return { calls, spawnFn };
}

describe("flisk export", () => {
  it.each(["render", "wrangler", "compose", "sevalla"])(
    "wraps %s output in one JSON envelope",
    async (target) => {
      mocks.spawn.mockImplementation(fakeSpawn({ code: 0, stdout: "generated config\n" }).spawnFn);
      const result = await runCommandInProcess(
        exportCommand,
        [target, "--json"],
        createTempProject(),
      );
      expect(parseEnvelope(result.stdout)).toEqual({
        schemaVersion: 1,
        data: { target, output: "generated config\n" },
        errors: [],
      });
      expect(mocks.spawn.mock.calls.at(-1)?.[1]).not.toContain("--json");
    },
  );

  it("reports missing export resources and invocation errors in JSON", async () => {
    for (const [stderr, code, status] of [
      [
        'Error: No resource named "nosuch" was found\n-> Resources found: api\n',
        "EXPORT_FAILED",
        1,
      ],
      ["error: unknown option '--bogus'\n", "USAGE", 2],
    ] as const) {
      mocks.spawn.mockImplementation(fakeSpawn({ code: 1, stderr }).spawnFn);
      const root = createTempProject();
      const result = await runCommandInProcess(exportCommand, ["wrangler", "--json"], root);
      expect(result.status).toBe(status);
      expect(parseEnvelope(result.stdout)).toMatchObject({ data: null, errors: [{ code }] });
    }
  });

  it("rejects --check together with --force before spawning flisk-export (#627)", async () => {
    mocks.spawn.mockClear();
    const root = createTempProject();
    for (const [extra, json] of [
      [[], false],
      [["--json"], true],
    ] as const) {
      const result = await runCommandInProcess(
        exportCommand,
        ["compose", "--check", "--force", ...extra],
        root,
      );
      expect(result.status).toBe(2);
      if (json) {
        expect(parseEnvelope(result.stdout)).toMatchObject({
          data: null,
          errors: [{ code: "USAGE" }],
        });
      } else {
        expect(result.stderr).toContain("--check");
        expect(result.stderr).toContain("--force");
      }
    }
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it("runs the exporter from npm at an exact version, not from a git branch", () => {
    expect(EXPORT_PACKAGE).toMatch(/^@flisk-sh\/flisk-export@\d+\.\d+\.\d+$/);
  });

  it("lists the compose exporter (flisk-export 0.5.0) next to render and wrangler", () => {
    expect(exportCommand.description()).toContain("docker-compose.yml");
    const usage = exportCommand.registeredArguments[0]?.description ?? "";
    expect(usage).toContain("render [dir]");
    expect(usage).toContain("wrangler [dir]");
    expect(usage).toContain("compose [dir]");
  });

  it("lists the sevalla target (#780) with its --resource and --location options", () => {
    expect(exportCommand.description()).toContain("Sevalla Terraform");
    const usage = exportCommand.registeredArguments[0]?.description ?? "";
    expect(usage).toContain(
      "sevalla [dir] [--resource <name>] [--location <id>] [--out <dir>] [--force]",
    );
  });

  it("forwards sevalla and its options unchanged to flisk-export", () => {
    const args = ["sevalla", "--resource", "api", "--location", "us-central1", "--out", "infra"];
    const forwarded = exportInvocation(args, {}, "linux").args;
    expect(forwarded.slice(forwarded.indexOf(EXPORT_PACKAGE))).toEqual([EXPORT_PACKAGE, ...args]);
  });

  it("forwards every argument, including flags, to flisk-export", () => {
    const args = ["wrangler", "--resource", "edge", "--route", "api.example.com", "--force"];
    expect(exportInvocation(args, {}, "linux")).toEqual({
      command: "npx",
      args: ["--yes", EXPORT_PACKAGE, ...args],
      shell: false,
      windowsVerbatimArguments: false,
      pkg: EXPORT_PACKAGE,
    });
  });

  itSelectsPackageRunner(exportInvocation, EXPORT_PACKAGE);

  it("on Windows passes a path with a space and an ampersand to npx without a shell (#4004)", () => {
    const nodeExe = "C:\\Program Files\\nodejs\\node.exe";
    const npxCli = "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npx-cli.js";
    const args = ["render", "C:\\Users\\Jane Smith\\shop", "--out", "build&out"];
    expect(
      exportInvocation(args, {}, "win32", { execPath: nodeExe, exists: (p) => p === npxCli }),
    ).toEqual({
      command: nodeExe,
      args: [npxCli, "--yes", EXPORT_PACKAGE, ...args],
      shell: false,
      windowsVerbatimArguments: false,
      pkg: EXPORT_PACKAGE,
    });
  });

  it("lets FLISK_EXPORT_PACKAGE override the pinned package", () => {
    const inv = exportInvocation(["render"], { FLISK_EXPORT_PACKAGE: "./local.tgz" }, "linux");
    expect(inv.args).toEqual(["--yes", "./local.tgz", "render"]);
  });

  it("finds the project directory of an export target, skipping option values", () => {
    expect(exportProjectDir(["render"], "/cwd")).toBe("/cwd");
    expect(exportProjectDir(["render", "--resource", "api", "--out", "o"], "/cwd")).toBe("/cwd");
    expect(exportProjectDir(["compose", "--check", "sub"], "/cwd")).toMatch(/[\\/]cwd[\\/]sub$/);
    expect(exportProjectDir(["render", "--help"], "/cwd")).toBeNull();
    expect(exportProjectDir([], "/cwd")).toBeNull();
    expect(exportProjectDir(["bogus"], "/cwd")).toBeNull();
    expect(exportProjectDir(["sevalla", "--location", "us-central1"], "/cwd")).toBe("/cwd");
    expect(exportProjectDir(["sevalla", "--location", "eu", "sub"], "/cwd")).toMatch(
      /[\\/]cwd[\\/]sub$/,
    );
    expect(exportProjectDir(["sevalla", "--help"], "/cwd")).toBeNull();
  });

  it("resolves a symlink to a project subdirectory before looking for the project", () => {
    const project = realpathSync(createTempProject());
    const sub = join(project, "services", "api");
    mkdirSync(sub, { recursive: true });
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "flisk-export-link-")));
    const link = join(outside, "api-link");
    try {
      symlinkSync(sub, link, "junction");
      expect(findProjectRoot(link)).toBeNull();
      expect(findProjectRoot(canonicalDir(link))).toBe(project);
      const missing = join(outside, "missing");
      expect(canonicalDir(missing)).toBe(missing);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("follows a symlink before applying a `..` in the project directory argument", () => {
    const project = realpathSync(createTempProject());
    const sub = join(project, "services", "api");
    mkdirSync(sub, { recursive: true });
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "flisk-export-dotdot-")));
    const link = join(outside, "api-link");
    try {
      symlinkSync(sub, link, "junction");
      const dir = exportProjectDir(["render", `${link}${sep}..`], outside);
      expect(dir).toBe(join(project, "services"));
      expect(findProjectRoot(canonicalDir(dir as string))).toBe(project);
      const relative = exportProjectDir(["render", `api-link${sep}..`], outside);
      expect(relative).toBe(join(project, "services"));
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("passes --dry-run through once", () => {
    expect(buildForwardedExportArgs(["render"], { dryRun: true })).toEqual(["render", "--dry-run"]);
    expect(buildForwardedExportArgs(["render", "--dry-run"], { dryRun: true })).toEqual([
      "render",
      "--dry-run",
    ]);
    expect(buildForwardedExportArgs(["render"], {})).toEqual(["render"]);
  });

  it("runs the command through npx with the terminal and its arguments", async () => {
    const dir = createTempProject();
    mocks.spawn.mockImplementation(fakeSpawn({ code: 0 }).spawnFn);
    const result = await runCommandInProcess(
      exportCommand,
      ["render", "--resource", "api", "--dry-run"],
      dir,
    );
    expect(result.status ?? 0).toBe(0);
    const [command, args, options] = mocks.spawn.mock.calls.at(-1) as [
      string,
      string[],
      { stdio: unknown },
    ];
    expect(command).toMatch(/npx|node/i);
    expect(npxArgs(args).slice(0, 2)).toEqual(["--yes", EXPORT_PACKAGE]);
    expect(args).toEqual(expect.arrayContaining(["render", "--resource", "api", "--dry-run"]));
    expect(args.filter((arg) => arg === "--dry-run")).toHaveLength(1);
    expect(options.stdio).toEqual(["inherit", "inherit", "pipe"]);
  });

  it("resolves to the exporter's exit code", async () => {
    const ok = fakeSpawn({ code: 0 });
    expect(await runExport(["render"], ok.spawnFn, {})).toBe(0);
    expect(npxArgs(ok.calls[0][1] as string[])).toEqual(["--yes", EXPORT_PACKAGE, "render"]);
  });

  it.each<{
    name: string;
    chunks: Array<string | Buffer>;
    runner?: string;
    runtime?: PackageRunnerRuntime;
    showsNetworkHint: boolean;
  }>([
    {
      name: "exporter input errors, including a split UTF-8 character",
      chunks: (() => {
        const diagnostic = Buffer.from("Error: Invalid café input\n");
        const accent = diagnostic.indexOf(Buffer.from("é"));
        return [
          diagnostic.subarray(0, 2),
          diagnostic.subarray(2, accent + 1),
          diagnostic.subarray(accent + 1),
        ];
      })(),
      showsNetworkHint: false,
    },
    {
      name: "Commander usage errors with a lowercase error prefix",
      chunks: ["error: unknown command 'nope'\n"],
      showsNetworkHint: false,
    },
    {
      name: "Commander missing option errors with a lowercase error prefix",
      chunks: ["error: required option '--resource <name>' not specified\n"],
      showsNetworkHint: false,
    },
    {
      name: "render validation when a resource has nothing to build (#179)",
      chunks: [
        'Error: Resource "db" has neither a Dockerfile nor a package.json, so Render has nothing to build\n',
        "-> Add a Dockerfile to the resource directory, or set dockerfile in service.json\n",
      ],
      showsNetworkHint: false,
    },
    {
      name: "wrangler unknown resource (#179)",
      chunks: ['Error: No resource named "nope" was found\n', "-> Resources found: db\n"],
      showsNetworkHint: false,
    },
    {
      name: "compose file already exists (#179)",
      chunks: [
        "Error: .autogenerated/docker-compose.yml already exists and was left unchanged\n",
        "-> Pass --force to replace it\n",
      ],
      showsNetworkHint: false,
    },
    {
      name: "compose --check when the file is out of date (#179)",
      chunks: [
        "Error: .autogenerated/docker-compose.yml is out of date\n",
        "-> Run `flisk export compose --force` and commit the result\n",
      ],
      showsNetworkHint: false,
    },
    {
      name: "render with no exportable resources (#179)",
      chunks: [
        "Error: No resource that serves HTTP was found to export\n",
        "-> Exported types: backend, frontend, agent, mcp, bring-your-own\n",
      ],
      showsNetworkHint: false,
    },
    {
      name: "unknown option on an exporter subcommand (#179)",
      chunks: ["error: unknown option '--check'\n"],
      showsNetworkHint: false,
    },
    {
      name: "ANSI-coloured Error line still counted as an input error (#179)",
      chunks: [
        '\u001b[31mError: Resource "db" has neither a Dockerfile nor a package.json\u001b[39m\n',
      ],
      showsNetworkHint: false,
    },
    {
      name: "erase-line CSI before Error must not swallow the message (#179)",
      chunks: ["\u001b[2KError: invalid input\n"],
      showsNetworkHint: false,
    },
    {
      name: "suggestion-only stderr from the exporter (#179)",
      chunks: ["-> Pass --force to replace it\n"],
      showsNetworkHint: false,
    },
    {
      name: "an exporter validation message mentioning a network",
      chunks: ["Error: unknown network 'private'\n"],
      showsNetworkHint: false,
    },
    {
      name: "an exporter error without a standard prefix",
      chunks: ['No resource named "nope" was found\nResources found: db\n'],
      showsNetworkHint: false,
    },
    {
      name: "legacy npm package lookup failures",
      chunks: ["npm ERR! code E404\n"],
      showsNetworkHint: true,
    },
    {
      name: "modern npm network failure split across chunks with ANSI and CRLF",
      chunks: ["npm \u001b[31merror\u001b[39m code ECONN", "REFUSED\r\n"],
      showsNetworkHint: true,
    },
    {
      name: "npm could not find the package executable",
      chunks: ["npm error could not determine executable to run\n"],
      showsNetworkHint: true,
    },
    ...[
      [429, "Too Many Requests"],
      [500, "Internal Server Error"],
      [502, "Bad Gateway"],
      [503, "Service Unavailable"],
      [504, "Gateway Timeout"],
    ].map(([status, reason]) => ({
      name: `npm registry HTTP ${status}`,
      chunks: [
        `npm error code E${status}\n`,
        `npm error ${status} ${reason} - GET https://registry.npmjs.org/@flisk-sh%2fflisk-export\n`,
      ],
      showsNetworkHint: true,
    })),
    {
      name: "an npm JSON response suffix after an encoded scoped package under a registry subpath",
      chunks: [
        "npm error code E429\n",
        "npm error 429 Too Many Requests - GET https://registry.example/npm/%40flisk-sh%2Fflisk-export - Try again later\n",
      ],
      showsNetworkHint: true,
    },
    {
      name: "an npm registry failure while downloading the export package tarball",
      chunks: [
        "npm error code E503\n",
        "npm error 503 Service Unavailable - GET https://registry.example/npm/@flisk-sh/flisk-export/-/flisk-export-0.10.0.tgz\n",
      ],
      showsNetworkHint: true,
    },
    {
      name: "an npm registry failure for a different scoped package",
      chunks: [
        "npm error code E503\n",
        "npm error 503 Service Unavailable - GET https://registry.example/npm/@other-scope/flisk-export\n",
      ],
      showsNetworkHint: false,
    },
    {
      name: "an HTTP error reported by the exporter despite an npm code line",
      chunks: [
        "npm error code E503\n",
        "Error: 503 Service Unavailable - GET https://example.com\n",
      ],
      showsNetworkHint: false,
    },
    {
      name: "Bun could not resolve the export package",
      chunks: [`error: ${EXPORT_PACKAGE} failed to resolve\n`],
      runner: "bunx",
      showsNetworkHint: true,
    },
    {
      name: "Bun could not find the package executable",
      chunks: ["error: could not determine executable to run for package @flisk-sh/flisk-export\n"],
      runner: "bunx",
      showsNetworkHint: true,
    },
    {
      name: "an executable error for another package under Bun",
      chunks: ["error: could not determine executable to run for package something-else\n"],
      runner: "bunx",
      showsNetworkHint: false,
    },
    {
      name: "a Bun diagnostic under npx",
      chunks: [`error: ${EXPORT_PACKAGE} failed to resolve\n`],
      showsNetworkHint: false,
    },
    {
      name: "an npm diagnostic under Bun",
      chunks: ["npm error code E404\n"],
      runner: "bunx",
      showsNetworkHint: false,
    },
    {
      name: "a cmd launcher diagnostic under a direct npx invocation",
      chunks: ["'npx.cmd' is not recognized as an internal or external command,\r\n"],
      runtime: { platform: "linux" as const },
      showsNetworkHint: false,
    },
    {
      name: "a cmd launcher diagnostic when npx.cmd runs through cmd.exe",
      chunks: ["'npx.cmd' is not recognized as an internal or external command,\r\n"],
      runtime: { platform: "win32" as const, execPath: "C:\\tools\\flisk.exe", comSpec: "cmd.exe" },
      showsNetworkHint: true,
    },
    {
      name: "an ambiguous bare fetch error",
      chunks: ["error: fetch failed\n"],
      showsNetworkHint: false,
    },
    {
      name: "an npm error unrelated to fetching or starting the export package",
      chunks: ["npm error code ELIFECYCLE\n"],
      showsNetworkHint: false,
    },
    {
      name: "a silent non-zero exit",
      chunks: [],
      showsNetworkHint: false,
    },
  ])(
    "classifies $name while forwarding stderr chunks unchanged",
    async ({ chunks, runner, runtime, showsNetworkHint }) => {
      const runnerPath = runner === "bunx" ? createTempProject() : "";
      if (runnerPath) {
        writeFileSync(join(runnerPath, process.platform === "win32" ? "bunx.exe" : "bunx"), "");
      }
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      try {
        const failed = fakeSpawn({ code: 1, stderr: chunks });
        expect(await runExport(["render"], failed.spawnFn, { PATH: runnerPath }, runtime)).toBe(1);
        const printed = error.mock.calls.map((call) => String(call[0])).join("\n");
        expect(printed.includes("FLISK_EXPORT_PACKAGE")).toBe(showsNetworkHint);
        expect(stderr.mock.calls.map(([chunk]) => chunk)).toEqual(
          chunks.map((chunk) => (Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))),
        );
      } finally {
        error.mockRestore();
        stderr.mockRestore();
      }
    },
  );

  it("exits 127 with an install hint when npx cannot be run", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const missing = fakeSpawn({ error: new Error("spawn npx ENOENT") });
      expect(await runExport(["render"], missing.spawnFn, {})).toBe(127);
      expect(String(error.mock.calls[0][0])).toContain(
        "could not run npx or bunx (spawn npx ENOENT). Install Node.js (npx) or Bun (bunx)",
      );
      // A failed spawn still emits close afterwards; that must not print the unavailable hint too.
      expect(error.mock.calls).toHaveLength(1);
    } finally {
      error.mockRestore();
    }
  });
});

describe("compose --check on a file that was never generated (#122)", () => {
  const makeProject = () => {
    const tmp = createTempDir();
    fs.mkdirSync(path.join(tmp, ".flisk"), { recursive: true });
    fs.writeFileSync(path.join(tmp, ".flisk", "project.json"), '{"project":{"name":"t"}}\n');
    return { tmp, fs, path };
  };

  it.each([
    ["linux", "'my app'", "'build output'"],
    ["win32", "'my app'", "'build output'"],
  ] as const)("quotes a project and output directory with spaces on %s", (platform, dir, out) => {
    const { tmp, fs, path } = makeProject();
    fs.cpSync(path.join(tmp, ".flisk"), path.join(tmp, "my app", ".flisk"), { recursive: true });
    const hint = (args: string[]) => composeCheckFile(args, tmp, platform)?.hint;
    expect(hint(["compose", "my app", "--check", "--out", "build output"])).toBe(
      `-> Run flisk export compose ${dir} --out ${out} to create it, then commit it`,
    );
    expect(hint(["compose", "my app", "--check", "--out=build output"])).toBe(
      `-> Run flisk export compose ${dir} --out=${out} to create it, then commit it`,
    );
  });

  it("keeps a literal $ in a directory name when the hint is read by PowerShell (#503)", () => {
    // PowerShell is not installed on the Linux/macOS CI runners, so the test records
    // argv with a small parser that follows PowerShell's argument parsing rules:
    // single-quoted strings are literal ('' is an escaped quote), double-quoted
    // strings expand $variables, and a backtick escapes the next character. With
    // $fliskLabel defined, as in the review, double quotes would mangle the name.
    const recordPowerShellArgv = (command: string, variables: Record<string, string>): string[] => {
      const argv: string[] = [];
      let current = "";
      let hasCurrent = false;
      const push = () => {
        if (hasCurrent) argv.push(current);
        current = "";
        hasCurrent = false;
      };
      const expand = (text: string, at: number): number => {
        const name = /^\$([A-Za-z_][A-Za-z0-9_]*)/.exec(text.slice(at))?.[1];
        if (name === undefined) {
          current += "$";
          return at + 1;
        }
        current += variables[name] ?? "";
        return at + name.length + 1;
      };
      let i = 0;
      while (i < command.length) {
        const ch = command[i] as string;
        if (ch === " " || ch === "\t") {
          push();
          i += 1;
        } else if (ch === "'") {
          hasCurrent = true;
          i += 1;
          while (i < command.length) {
            if (command[i] === "'") {
              if (command[i + 1] === "'") {
                current += "'";
                i += 2;
              } else {
                i += 1;
                break;
              }
            } else {
              current += command[i];
              i += 1;
            }
          }
        } else if (ch === '"') {
          hasCurrent = true;
          i += 1;
          while (i < command.length) {
            const c = command[i] as string;
            if (c === '"') {
              if (command[i + 1] === '"') {
                current += '"';
                i += 2;
              } else {
                i += 1;
                break;
              }
            } else if (c === "`" && i + 1 < command.length) {
              current += command[i + 1];
              i += 2;
            } else if (c === "$") {
              i = expand(command, i);
            } else {
              current += c;
              i += 1;
            }
          }
        } else if (ch === "`" && i + 1 < command.length) {
          current += command[i + 1];
          hasCurrent = true;
          i += 2;
        } else if (ch === "$") {
          hasCurrent = true;
          i = expand(command, i);
        } else {
          current += ch;
          hasCurrent = true;
          i += 1;
        }
      }
      push();
      return argv;
    };

    const { tmp, fs, path } = makeProject();
    fs.cpSync(path.join(tmp, ".flisk"), path.join(tmp, "build $fliskLabel", ".flisk"), {
      recursive: true,
    });
    const hint = (args: string[]) => composeCheckFile(args, tmp, "win32")?.hint;
    expect(hint(["compose", "build $fliskLabel", "--check", "--out", "out $x"])).toBe(
      "-> Run flisk export compose 'build $fliskLabel' --out 'out $x' to create it, then commit it",
    );
    expect(hint(["compose", "build $fliskLabel", "--check", "--out=out $x"])).toBe(
      "-> Run flisk export compose 'build $fliskLabel' --out='out $x' to create it, then commit it",
    );
    // The printed command, passed to PowerShell with $fliskLabel defined, must still
    // hand the recorder the original directory names.
    const variables = { fliskLabel: "expanded", x: "expanded" };
    for (const args of [
      ["compose", "build $fliskLabel", "--check", "--out", "out $x"],
      ["compose", "build $fliskLabel", "--check", "--out=out $x"],
    ]) {
      const printed = hint(args) as string;
      const command = printed.replace(/^-> Run /, "").replace(/ to create it, then commit it$/, "");
      expect(recordPowerShellArgv(command, variables)).toEqual([
        "flisk",
        "export",
        "compose",
        "build $fliskLabel",
        ...(args.includes("--out") ? ["--out", "out $x"] : ["--out=out $x"]),
      ]);
    }
  });

  it("resolves the compose file under <project>/.autogenerated", () => {
    const { tmp, path } = makeProject();
    expect(composeCheckFile(["compose", "--check"], tmp)).toEqual({
      file: path.join(tmp, ".autogenerated", "docker-compose.yml"),
      shown: ".autogenerated/docker-compose.yml",
      hint: "-> Run flisk export compose to create it, then commit it",
    });
    expect(composeCheckFile(["compose", ".", "--check"], tmp)).toEqual({
      file: path.join(tmp, ".autogenerated", "docker-compose.yml"),
      shown: ".autogenerated/docker-compose.yml",
      hint: "-> Run flisk export compose . to create it, then commit it",
    });
    expect(composeCheckFile(["compose", "--check", "--out", "out"], tmp)).toEqual({
      file: path.join(tmp, "out", "docker-compose.yml"),
      shown: "out/docker-compose.yml",
      hint: "-> Run flisk export compose --out out to create it, then commit it",
    });
    expect(composeCheckFile(["compose", "--check", "--out=out"], tmp)).toEqual({
      file: path.join(tmp, "out", "docker-compose.yml"),
      shown: "out/docker-compose.yml",
      hint: "-> Run flisk export compose --out=out to create it, then commit it",
    });
  });

  it("follows a link before applying .., so the linked project is checked (#122)", () => {
    const tmp = createTempDir();
    const projectB = path.join(tmp, "B");
    fs.mkdirSync(path.join(projectB, ".flisk"), { recursive: true });
    fs.writeFileSync(path.join(projectB, ".flisk", "project.json"), '{"project":{"name":"b"}}\n');
    fs.mkdirSync(path.join(projectB, ".autogenerated"), { recursive: true });
    fs.writeFileSync(path.join(projectB, ".autogenerated", "docker-compose.yml"), "current\n");
    fs.mkdirSync(path.join(projectB, "sub"), { recursive: true });
    const projectA = path.join(tmp, "A");
    fs.mkdirSync(path.join(projectA, ".flisk"), { recursive: true });
    fs.writeFileSync(path.join(projectA, ".flisk", "project.json"), '{"project":{"name":"a"}}\n');
    fs.symlinkSync(path.join(projectB, "sub"), path.join(projectA, "link"), "junction");
    expect(composeCheckFile(["compose", "link/..", "--check"], projectA)?.file).toBe(
      path.join(projectB, ".autogenerated", "docker-compose.yml"),
    );
  });

  it("reports the linked project's missing file as not generated (#122)", async () => {
    const tmp = createTempDir();
    const projectB = path.join(tmp, "B");
    fs.mkdirSync(path.join(projectB, ".flisk"), { recursive: true });
    fs.writeFileSync(path.join(projectB, ".flisk", "project.json"), '{"project":{"name":"b"}}\n');
    fs.mkdirSync(path.join(projectB, "sub"), { recursive: true });
    const projectA = path.join(tmp, "A");
    fs.mkdirSync(path.join(projectA, ".flisk"), { recursive: true });
    fs.writeFileSync(path.join(projectA, ".flisk", "project.json"), '{"project":{"name":"a"}}\n');
    fs.symlinkSync(path.join(projectB, "sub"), path.join(projectA, "link"), "junction");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const cwd = process.cwd();
    process.chdir(projectA);
    try {
      const spawned = fakeSpawn({ code: 0 });
      expect(await runExport(["compose", "link/..", "--check"], spawned.spawnFn, {})).toBe(1);
      expect(spawned.calls).toHaveLength(0);
      expect(error.mock.calls.map((call) => String(call[0]))).toEqual([
        "Error: ../B/.autogenerated/docker-compose.yml does not exist yet",
        "-> Run flisk export compose link/.. to create it, then commit it",
      ]);
    } finally {
      error.mockRestore();
      process.chdir(cwd);
    }
  });

  it("preserves the project and output directory in the generation hint (#122)", async () => {
    const { tmp } = makeProject();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const cwd = process.cwd();
    process.chdir(tmp);
    try {
      const spawned = fakeSpawn({ code: 0 });
      expect(
        await runExport(["compose", ".", "--check", "--out", "out"], spawned.spawnFn, {}),
      ).toBe(1);
      expect(spawned.calls).toHaveLength(0);
      expect(error.mock.calls.map((call) => String(call[0]))).toEqual([
        "Error: out/docker-compose.yml does not exist yet",
        "-> Run flisk export compose . --out out to create it, then commit it",
      ]);
    } finally {
      error.mockRestore();
      process.chdir(cwd);
    }
  });

  it("puts the missing-file error and hint in the --json envelope (#122)", async () => {
    const { tmp } = makeProject();
    const result = await runCommandInProcess(exportCommand, ["compose", "--check", "--json"], tmp);
    expect(result.status).toBe(1);
    expect(parseEnvelope(result.stdout)).toMatchObject({
      errors: [
        {
          code: "EXPORT_FAILED",
          message: ".autogenerated/docker-compose.yml does not exist yet",
          suggestions: ["Run flisk export compose to create it, then commit it"],
        },
      ],
    });
  });

  it("returns null when the run is not compose --check, or there is no project", () => {
    const { tmp } = makeProject();
    expect(composeCheckFile(["compose"], tmp)).toBeNull();
    expect(composeCheckFile(["render", "--check"], tmp)).toBeNull();
    expect(composeCheckFile(["compose", "--check"], createTempDir())).toBeNull();
  });

  it("reports a missing file as not generated and never runs the exporter", async () => {
    const { tmp } = makeProject();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const cwd = process.cwd();
    process.chdir(tmp);
    try {
      const spawned = fakeSpawn({ code: 0 });
      expect(await runExport(["compose", "--check"], spawned.spawnFn, {})).toBe(1);
      expect(spawned.calls).toHaveLength(0);
      expect(error.mock.calls.map((call) => String(call[0]))).toEqual([
        "Error: .autogenerated/docker-compose.yml does not exist yet",
        "-> Run flisk export compose to create it, then commit it",
      ]);
    } finally {
      error.mockRestore();
      process.chdir(cwd);
    }
  });

  it("still runs the exporter when the file exists, so a stale file stays 'out of date'", async () => {
    const { tmp, fs, path } = makeProject();
    fs.mkdirSync(path.join(tmp, ".autogenerated"), { recursive: true });
    fs.writeFileSync(path.join(tmp, ".autogenerated", "docker-compose.yml"), "stale\n");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const cwd = process.cwd();
    process.chdir(tmp);
    try {
      const spawned = fakeSpawn({
        code: 1,
        stderr: [
          "Error: .autogenerated/docker-compose.yml is out of date\n",
          "-> Run `flisk export compose --force` and commit the result\n",
        ],
      });
      expect(await runExport(["compose", "--check"], spawned.spawnFn, {})).toBe(1);
      expect(spawned.calls).toHaveLength(1);
      expect(error.mock.calls.map((call) => String(call[0])).join("\n")).not.toContain(
        "does not exist yet",
      );
    } finally {
      error.mockRestore();
      stderr.mockRestore();
      process.chdir(cwd);
    }
  });

  it("refuses circular dependsOn in compose export without calling the exporter (#1258)", async () => {
    const { tmp, fs, path } = makeProject();
    fs.writeFileSync(
      path.join(tmp, ".flisk", "project.json"),
      JSON.stringify({
        version: "1.0.0",
        project: { name: "cycle-test", version: "1.0.0" },
        discovery: { paths: ["services/**"] },
      }),
    );
    fs.mkdirSync(path.join(tmp, "services/a"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "services/b"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "services/a/service.json"),
      JSON.stringify({
        appName: "a",
        appType: "bring-your-own",
        image: "alpine:3.20",
        dependsOn: ["b"],
        schemaVersion: 1,
      }),
    );
    fs.writeFileSync(
      path.join(tmp, "services/b/service.json"),
      JSON.stringify({
        appName: "b",
        appType: "bring-your-own",
        image: "alpine:3.20",
        dependsOn: ["a"],
        schemaVersion: 1,
      }),
    );

    const spawned = fakeSpawn({ code: 0 });
    const capture = { stdout: "", stderr: "", json: true };
    const exitCode = await runExport(
      ["compose", tmp, "--dry-run"],
      spawned.spawnFn,
      {},
      {},
      capture,
    );

    expect(exitCode).toBe(1);
    expect(spawned.calls).toHaveLength(0);
    expect(capture.stderr).toMatch(/circular|cycle|a -> b -> a/i);
  });
});
