// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const machine = vi.hoisted(() => ({
  missing: new Set<string>(),
  steps: [] as string[][],
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const { join: joinPath } = await import("node:path");
  return {
    ...actual,
    // The generator steps are not under test: record them and leave the service file create reads back.
    spawnSync: ((command: string, args: readonly string[] | unknown, options: unknown) => {
      const words = Array.isArray(args) ? args.map(String) : [];
      machine.steps.push([command, ...words]);
      if (words.includes("resource")) {
        const cwd = String((options as { cwd?: string } | undefined)?.cwd ?? "");
        const pathIndex = words.indexOf("--path");
        const dir = pathIndex === -1 ? "api" : (words[pathIndex + 1] ?? "api");
        mkdirSync(joinPath(cwd, dir), { recursive: true });
        writeFileSync(
          joinPath(cwd, dir, "service.json"),
          JSON.stringify({ command: "bun run dev", port: 4000 }),
        );
      }
      return { status: 0, stdout: "", stderr: "" };
    }) as typeof actual.spawnSync,
  };
});

vi.mock("../../utils/which.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/which.js")>()),
  findOnPath: (program: string) => (machine.missing.has(program) ? null : `/fake/${program}`),
}));

import { runCommandInProcess } from "../../test-support/run-in-process.js";
import { starterCatalog } from "../../utils/create-catalog.js";
import { createCommand } from "../create.js";

const fliskBin = fileURLToPath(new URL("../../../bin/flisk.js", import.meta.url));
let parentDir = "";
let argv1Before: string | undefined;

beforeEach(() => {
  parentDir = mkdtempSync(join(tmpdir(), "flisk-create-missing-program-"));
  argv1Before = process.argv[1];
  process.argv[1] = fliskBin;
  machine.missing = new Set();
  machine.steps = [];
  // Commander keeps option values between in-process calls; reset the ones these cases vary.
  for (const key of ["starter", "runtime", "frontend", "backend", "language", "extras"]) {
    createCommand.setOptionValue(key, undefined);
  }
  for (const key of ["yes", "dryRun", "start", "json"]) {
    createCommand.setOptionValue(key, false);
  }
});

afterEach(() => {
  if (argv1Before === undefined) delete process.argv[1];
  else process.argv[1] = argv1Before;
  rmSync(parentDir, { recursive: true, force: true });
});

async function runCreate(args: string[]): Promise<string> {
  const run = await runCommandInProcess(createCommand, args, parentDir);
  return `${run.stdout}\n${run.stderr}`;
}

describe("flisk create when a required local program is missing (#1114)", () => {
  it("stops before claiming the folder when Bun is missing, with install guidance", async () => {
    machine.missing = new Set(["bun"]);

    const text = await runCreate(["my-app", "--yes"]);

    expect(existsSync(join(parentDir, "my-app"))).toBe(false);
    expect(machine.steps).toEqual([]);
    expect(text).toContain("bun");
    expect(text).toMatch(/Bun:/);
    expect(text).toContain("Nothing was written");
  });

  it("creates as before when Bun is present", async () => {
    const text = await runCreate(["my-app", "--yes"]);

    expect(existsSync(join(parentDir, "my-app"))).toBe(true);
    expect(machine.steps.length).toBeGreaterThan(0);
    expect(text).toContain("Created my-app");
  });

  it("still prints the plan on --dry-run when Bun is missing", async () => {
    machine.missing = new Set(["bun"]);

    const text = await runCreate(["my-app", "--yes", "--dry-run"]);

    expect(existsSync(join(parentDir, "my-app"))).toBe(false);
    expect(text).toContain("Dry run: nothing was written.");
    expect(text).toContain("flisk project --yes");
  });

  it("does not gate the docker route on local programs", async () => {
    machine.missing = new Set(["bun"]);

    const text = await runCreate(["my-app", "--yes", "--runtime", "docker"]);

    expect(existsSync(join(parentDir, "my-app"))).toBe(true);
    expect(machine.steps.length).toBeGreaterThan(0);
    expect(text).toContain("Created my-app");
  });

  it("does not gate a starter on local programs", async () => {
    machine.missing = new Set(["bun"]);
    const starter = starterCatalog().find((option) => option.local)?.id ?? "swarm";

    await runCreate(["my-app", "--yes", "--starter", starter]);

    expect(existsSync(join(parentDir, "my-app"))).toBe(true);
    expect(machine.steps.length).toBeGreaterThan(0);
  });
});
