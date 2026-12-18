// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const prompts = vi.hoisted(() => ({
  arrowText: vi.fn(),
  arrowSelect: vi.fn(),
  arrowMultiSelect: vi.fn(),
}));
vi.mock("../../../utils/arrow-prompt.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/arrow-prompt.js")>()),
  ...prompts,
}));

const oneCommand = vi.hoisted(() => ({ installServiceDependencies: vi.fn() }));
vi.mock("../../../utils/one-command.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/one-command.js")>()),
  installServiceDependencies: oneCommand.installServiceDependencies,
}));

import { PromptCancelled } from "../../../utils/arrow-prompt.js";
import type { CreateAnswers, CreateStep } from "../../../utils/create-plan.js";
import { FliskError } from "../../../utils/errors.js";
import {
  dryRunResult,
  installServices,
  installSpawn,
  renderStep,
  resolveStartIntent,
  runPlanSteps,
  splitCommand,
  startProject,
  writeProjectReadme,
} from "../install-plan.js";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "flisk-create-plan-"));
  for (const mock of Object.values(prompts)) mock.mockReset();
  oneCommand.installServiceDependencies.mockReset();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const localApp: CreateAnswers = {
  name: "shop",
  runtime: "local",
  frontend: "react",
  backend: { language: "bun", framework: "hono" },
  extras: [],
};

const step = (label: string, args: string[], inProject = false): CreateStep => ({
  label,
  args,
  inProject,
});

/** A script that exits with the code in its first argument, so a plan step can pass or fail on demand. */
function exitScript(name = "exit.mjs"): string {
  const script = join(dir, name);
  writeFileSync(script, "process.exit(Number(process.argv[2]) || 0)\n");
  return script;
}

describe("renderStep and splitCommand", () => {
  it("renders a step as the flisk command it runs", () => {
    expect(renderStep(step("add the API", ["resource", "api", "--type", "backend"]))).toBe(
      "flisk resource api --type backend",
    );
  });

  it("splits an install command the way a shell would", () => {
    expect(splitCommand('pip install ".[dev]"')).toEqual(["pip", "install", ".[dev]"]);
  });
});

describe("dryRunResult", () => {
  it("prints the steps and reports the plan without writing anything", () => {
    const steps = [
      step("write the project", ["project", "shop"]),
      step("add the API", ["resource", "api", "--type", "backend"], true),
    ];
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    let result: ReturnType<typeof dryRunResult>;
    let printed: string[];
    try {
      result = dryRunResult(localApp, join(dir, "shop"), steps);
      printed = log.mock.calls.map((call) => String(call[0]));
    } finally {
      log.mockRestore();
    }
    const data = result.data as Record<string, unknown>;
    expect(data.dryRun).toBe(true);
    expect(data.commands).toEqual(["flisk project shop", "flisk resource api --type backend"]);
    expect(data.resources).toEqual([{ name: "api", type: "backend" }]);
    expect(data.nextSteps).toEqual([]);
    expect(printed.join("\n")).toContain("flisk project shop");
  });
});

describe("runPlanSteps", () => {
  it("runs each step with this CLI and reports them done", async () => {
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      runPlanSteps(
        [process.execPath, exitScript()],
        [step("first", ["0"]), step("second", ["0"], true)],
        dir,
        true,
      );
      expect(log.mock.calls.map((call) => String(call[0]))).toEqual(["done", "done"]);
    } finally {
      write.mockRestore();
      log.mockRestore();
    }
  });

  it("a failed step aborts with the recovery message for the half-written project", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      const run = () =>
        runPlanSteps(
          [process.execPath, exitScript()],
          [step("first", ["0"]), step("second", ["7"]), step("third", ["0"])],
          dir,
          true,
        );
      expect(run).toThrowError(FliskError);
      expect(run).toThrowError(/did not finish/);
      try {
        run();
      } catch (error) {
        const suggestions = (error as FliskError).suggestions.join("\n");
        expect(suggestions).toContain("done: first");
        expect(suggestions).toContain("not run: third");
      }
    } finally {
      write.mockRestore();
      log.mockRestore();
    }
  });
});

describe("writeProjectReadme", () => {
  it("writes the run commands and never replaces an existing README", () => {
    writeProjectReadme(dir, localApp, []);
    const readme = join(dir, "README.md");
    const contents = readFileSync(readme, "utf8");
    expect(contents).toContain("# shop");
    expect(contents).toContain("does not need Docker");
    expect(contents).toContain("flisk status");

    writeFileSync(readme, "handwritten\n");
    expect(() => writeProjectReadme(dir, localApp, [])).not.toThrow();
    expect(readFileSync(readme, "utf8")).toBe("handwritten\n");
  });

  it("keeps the 'Then open ...' prose out of the shell code block", () => {
    writeProjectReadme(dir, localApp, [{ dir: "web", run: "npm run dev", port: 3000 }]);
    const contents = readFileSync(join(dir, "README.md"), "utf8");
    const block = contents.split("```sh")[1].split("```")[0];
    expect(block).toContain("flisk up");
    expect(block).not.toContain("Then open");
    expect(block).not.toContain("Its README");
  });
});

describe("resolveStartIntent", () => {
  it("a --start request never asks", async () => {
    expect(await resolveStartIntent(localApp, true, true)).toBe(true);
    expect(prompts.arrowSelect).not.toHaveBeenCalled();
  });

  it("asks the local route, and Escape or a no both mean not now", async () => {
    prompts.arrowSelect.mockResolvedValueOnce("yes");
    expect(await resolveStartIntent(localApp, true, false)).toBe(true);
    prompts.arrowSelect.mockResolvedValueOnce("no");
    expect(await resolveStartIntent(localApp, true, false)).toBe(false);
    prompts.arrowSelect.mockRejectedValueOnce(new PromptCancelled());
    expect(await resolveStartIntent(localApp, true, false)).toBe(false);
  });

  it("never asks without a terminal or for a starter", async () => {
    expect(await resolveStartIntent(localApp, false, false)).toBe(false);
    const starter: CreateAnswers = { name: "shop", runtime: "local", starter: "saas", extras: [] };
    expect(await resolveStartIntent(starter, true, false)).toBe(false);
    expect(prompts.arrowSelect).not.toHaveBeenCalled();
  });
});

describe("installServices", () => {
  it("runs each local service's own install command where the service lives", async () => {
    mkdirSync(join(dir, "web"), { recursive: true });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      await installServices(dir, localApp, [
        { dir: "web", install: `${process.execPath} --version`, run: "npm run dev" },
      ]);
      const printed = log.mock.calls.map((call) => String(call[0]));
      expect(printed[0]).toMatch(/Installing web \(/);
      expect(printed[1]).toMatch(/web done$/);
    } finally {
      write.mockRestore();
      log.mockRestore();
    }
  });

  it("installs independent local services at the same time, not one after another", async () => {
    mkdirSync(join(dir, "a"), { recursive: true });
    mkdirSync(join(dir, "b"), { recursive: true });
    // Each install writes its own marker, then waits for the other service's marker. Run one after another, the first
    // waits in vain and fails; run together, both see the other and finish.
    const script = join(dir, "rendezvous.mjs");
    writeFileSync(
      script,
      [
        'import { existsSync, writeFileSync } from "node:fs";',
        "const [me, other] = process.argv.slice(2);",
        "writeFileSync('../' + me + '.started', '');",
        "const deadline = Date.now() + 5000;",
        "while (!existsSync('../' + other + '.started')) {",
        "  if (Date.now() > deadline) process.exit(5);",
        "  await new Promise((resolve) => setTimeout(resolve, 20));",
        "}",
        "",
      ].join("\n"),
    );
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      await installServices(dir, localApp, [
        { dir: "a", install: `"${process.execPath}" "${script}" a b`, run: "npm run dev" },
        { dir: "b", install: `"${process.execPath}" "${script}" b a`, run: "npm run dev" },
      ]);
    } finally {
      write.mockRestore();
      log.mockRestore();
    }
  }, 20_000);

  it("a failed local install says the project is fine and only the install needs a retry", async () => {
    mkdirSync(join(dir, "web"), { recursive: true });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      const install = installServices(dir, localApp, [
        { dir: "web", install: `${process.execPath} --eval "process.exit(3)"`, run: "npm run dev" },
      ]);
      await expect(install).rejects.toThrowError(/did not finish in web/);
      await expect(install).rejects.toThrowError(FliskError);
    } finally {
      write.mockRestore();
      log.mockRestore();
    }
  });

  it("keeps a multi-byte character that arrives split across two output chunks", async () => {
    mkdirSync(join(dir, "web"), { recursive: true });
    // "é" is the two bytes C3 A9. Writing them with a pause between sends them as two chunks, so decoding each
    // chunk on its own would turn the character into replacement characters in the failure output.
    const script = join(dir, "split-utf8.mjs");
    writeFileSync(
      script,
      [
        "process.stderr.write(Buffer.from([0xc3]));",
        "await new Promise((resolve) => setTimeout(resolve, 200));",
        "process.stderr.write(Buffer.from([0xa9, 0x0a]));",
        "process.exit(3);",
        "",
      ].join("\n"),
    );
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      const install = installServices(dir, localApp, [
        { dir: "web", install: `"${process.execPath}" "${script}"`, run: "npm run dev" },
      ]);
      await expect(install).rejects.toThrowError(/did not finish in web/);
      expect(log.mock.calls.map((call) => String(call[0]))).toContain("é");
    } finally {
      write.mockRestore();
      log.mockRestore();
    }
  });

  // The stub npm is a shebang script, which Windows cannot start.
  it.skipIf(process.platform === "win32")(
    "runs npm installs one after another, because they share the root workspace",
    async () => {
      const bin = join(dir, "bin");
      for (const folder of ["bin", "web", "api"]) mkdirSync(join(dir, folder), { recursive: true });
      // Fails when another npm is still inside the shared lock folder.
      writeFileSync(
        join(bin, "npm"),
        [
          `#!${process.execPath}`,
          'const { mkdirSync, rmdirSync } = require("node:fs");',
          "mkdirSync('../npm.lock');",
          "setTimeout(() => rmdirSync('../npm.lock'), 300);",
          "",
        ].join("\n"),
      );
      chmodSync(join(bin, "npm"), 0o755);
      vi.stubEnv("PATH", bin);
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      try {
        await expect(
          installServices(dir, localApp, [
            { dir: "web", install: "npm install", run: "npm run dev" },
            { dir: "api", install: "npm install", run: "npm run dev" },
          ]),
        ).resolves.toBeUndefined();
      } finally {
        vi.unstubAllEnvs();
        log.mockRestore();
      }
    },
  );

  it("says which installs are still running while a slow one is silent", async () => {
    mkdirSync(join(dir, "web"), { recursive: true });
    const script = join(dir, "wait.mjs");
    writeFileSync(
      script,
      [
        'import { existsSync } from "node:fs";',
        "while (!existsSync('../go')) await new Promise((resolve) => setTimeout(resolve, 20));",
        "",
      ].join("\n"),
    );
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const install = installServices(dir, localApp, [
        { dir: "web", install: `"${process.execPath}" "${script}"`, run: "npm run dev" },
      ]);
      vi.advanceTimersByTime(20_000);
      const printed = () => log.mock.calls.map((call) => String(call[0]));
      expect(printed()).toContainEqual(expect.stringContaining("still installing web (20s)"));
      writeFileSync(join(dir, "go"), "");
      await install;
      const lines = printed().length;
      vi.advanceTimersByTime(60_000);
      expect(printed()).toHaveLength(lines);
    } finally {
      vi.useRealTimers();
      log.mockRestore();
    }
  });

  it("the Docker route installs through the shared installer and reports the failures", async () => {
    const dockerApp: CreateAnswers = { ...localApp, runtime: "docker" };
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      oneCommand.installServiceDependencies.mockResolvedValueOnce([
        { ok: true, dir: "web" },
        { ok: true, dir: "api" },
      ]);
      await expect(installServices(dir, dockerApp, [])).resolves.toBeUndefined();
      expect(oneCommand.installServiceDependencies).toHaveBeenCalledWith(dir);

      oneCommand.installServiceDependencies.mockResolvedValueOnce([
        { ok: false, dir: "web" },
        { ok: true, dir: "api" },
      ]);
      await expect(installServices(dir, dockerApp, [])).rejects.toThrowError(
        /1 of 2 services could not install/,
      );
    } finally {
      write.mockRestore();
      log.mockRestore();
    }
  });
});

describe("installSpawn on Windows", () => {
  const platform = process.platform;
  beforeEach(() => Object.defineProperty(process, "platform", { value: "win32" }));
  afterEach(() => {
    Object.defineProperty(process, "platform", { value: platform });
    vi.unstubAllEnvs();
  });

  /** A Node.js folder as the Windows installer leaves it, under a path with spaces. */
  function nodeFolder(): string {
    const folder = join(dir, "Program Files", "nodejs");
    mkdirSync(folder, { recursive: true });
    for (const file of ["node.exe", "npm", "npm.cmd", "npm.ps1"]) {
      writeFileSync(join(folder, file), "");
    }
    vi.stubEnv("PATH", folder);
    return folder;
  }

  it("runs npm.cmd through cmd.exe, not the npm shell script beside it", () => {
    const folder = nodeFolder();
    expect(installSpawn("npm", ["install"])).toEqual({
      exe: "cmd.exe",
      args: ["/d", "/s", "/c", `""${join(folder, "npm.cmd")}" install"`],
      verbatim: true,
    });
  });

  it("starts a quoted absolute node.exe directly, keeping its arguments apart", () => {
    const node = join(nodeFolder(), "node.exe");
    vi.stubEnv("PATH", "");
    const [program, ...args] = splitCommand(`"${node}" "a b.mjs" x`);
    expect(installSpawn(program as string, args)).toEqual({
      exe: node,
      args: ["a b.mjs", "x"],
      verbatim: false,
    });
  });

  it("spawns the full path of a native program found on PATH", () => {
    const folder = nodeFolder();
    expect(installSpawn("node", ["-v"]).exe).toBe(join(folder, "node.exe"));
  });
});

describe("startProject", () => {
  it("a failed flisk up keeps the project and points at flisk doctor", () => {
    writeFileSync(join(dir, "exit9.mjs"), "process.exit(9)\n");
    expect(() =>
      startProject([process.execPath, join(dir, "exit9.mjs")], dir, localApp, []),
    ).toThrowError(/flisk up" did not finish/);
  });
});
