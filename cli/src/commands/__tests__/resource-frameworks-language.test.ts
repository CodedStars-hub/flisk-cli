// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { type InProcessRun, runCommandInProcess } from "../../test-support/run-in-process.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

async function runFrameworkListing(args: string[]): Promise<InProcessRun> {
  vi.resetModules();
  const { resourceCommand } = await import("../resource.js");
  return runCommandInProcess(resourceCommand, args, repoRoot);
}

const rows = (stdout: string) =>
  stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("\t"));

// A language that cannot use any listed framework has no options to offer, so the listing is empty and the
// message says why; Bun keeps all seven, and Python lists fastapi, its own scaffold (#269, #548).
describe("--frameworks with --language", () => {
  for (const language of ["go", "rust", "node"]) {
    it(`lists no backend framework for ${language}, and says so`, async () => {
      const result = await runFrameworkListing([
        "--type",
        "backend",
        "--language",
        language,
        "--frameworks",
      ]);

      expect(result.status).toBeUndefined();
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain(
        `No listed backend framework is compatible with --language ${language}`,
      );
    });
  }

  it("still lists all seven Bun frameworks for bun, each marked compatible", async () => {
    const result = await runFrameworkListing([
      "--type",
      "backend",
      "--language",
      "bun",
      "--frameworks",
    ]);

    const listed = rows(result.stdout);
    expect(listed).toHaveLength(7);
    expect(listed.every((row) => row[3] === "compatible with bun")).toBe(true);
    expect(result.stderr).toBe("");
  });

  it("filters the --json inventory the same way and names the language", async () => {
    const python = await runFrameworkListing([
      "--type",
      "backend",
      "--language",
      "python",
      "--frameworks",
      "--json",
    ]);
    expect(JSON.parse(python.stdout).data).toEqual({
      type: "backend",
      language: "python",
      frameworks: [
        {
          id: "fastapi",
          label: "Python 3.12 + FastAPI",
          languages: ["python"],
          compatible: true,
          command: "flisk resource <name> --type backend --framework fastapi --language python",
        },
      ],
    });

    const bun = await runFrameworkListing([
      "--type",
      "backend",
      "--language",
      "bun",
      "--frameworks",
      "--json",
    ]);
    const data = JSON.parse(bun.stdout).data;
    expect(data.language).toBe("bun");
    expect(data.frameworks.map((framework: { id: string }) => framework.id)).toHaveLength(7);
  });

  it("keeps every row when no language is named, fastapi included", async () => {
    const result = await runFrameworkListing(["--type", "backend", "--frameworks"]);

    const listed = rows(result.stdout);
    expect(listed).toHaveLength(8);
    expect(listed.at(-1)?.[0]).toBe("fastapi");
  });
});
