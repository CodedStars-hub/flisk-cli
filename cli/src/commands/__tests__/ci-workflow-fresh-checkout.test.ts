// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createTempDir, fliskBin, git, runFlisk } from "../../test-support/index.js";

/**
 * The CI workflow `flisk project` writes must pass on a fresh clone of the project (#1001): the generated files are
 * git-ignored, so the clone has none and the workflow has to generate them before it verifies them. This runs the
 * workflow's own `run:` steps in such a clone, with the local CLI standing in for the pinned npx package.
 */
const KINDS: Array<{ name: string; args: string[] }> = [
  { name: "backend", args: ["api", "--type", "backend"] },
  { name: "frontend", args: ["web", "--type", "frontend"] },
  { name: "worker", args: ["jobs", "--type", "worker"] },
  { name: "database", args: ["db", "--type", "database"] },
  { name: "queue", args: ["events", "--type", "queue"] },
];

/** The `run:` scripts of a workflow, in order. The generated workflow uses plain `run: cmd` and `run: |` blocks. */
function runSteps(workflow: string): string[] {
  const lines = workflow.split("\n");
  const steps: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const match = /^(\s*)(?:- )?run:\s*(.*)$/.exec(lines[i] ?? "");
    if (!match) continue;
    const indent = (match[1] ?? "").length;
    if (match[2] !== "|") {
      steps.push(match[2] ?? "");
      continue;
    }
    const body: string[] = [];
    while (i + 1 < lines.length) {
      const next = lines[i + 1] ?? "";
      if (next.trim() !== "" && next.length - next.trimStart().length <= indent) break;
      body.push(next.trim() === "" ? "" : next.slice(indent + 2));
      i++;
    }
    steps.push(body.join("\n"));
  }
  return steps;
}

describe("the generated CI workflow on a fresh checkout (#1001)", () => {
  it.each(KINDS)("passes for a project with a $name resource", ({ args }) => {
    const origin = createTempDir("ci-workflow-origin");
    expect(runFlisk(["project", "--yes"], { cwd: origin }).status).toBe(0);
    expect(
      runFlisk(["resource", ...args, "--yes", "--stack", "main"], { cwd: origin }).status,
    ).toBe(0);
    git(origin, "init", "--quiet");
    git(origin, "config", "user.email", "test@example.com");
    git(origin, "config", "user.name", "Test");
    git(origin, "add", ".");
    git(origin, "commit", "--quiet", "-m", "initial");

    // A clone has only what git tracks: none of the git-ignored generated files.
    const checkout = join(createTempDir("ci-workflow-clone"), "project");
    git(origin, "clone", "--quiet", origin, checkout);

    const workflow = readFileSync(join(checkout, ".github", "workflows", "flisk.yml"), "utf-8");
    const steps = runSteps(workflow);
    expect(steps.length).toBeGreaterThanOrEqual(3);

    for (const step of steps) {
      const script = step.replace(
        /npx -y @flisk-sh\/flisk@\S+/g,
        `"${process.execPath}" "${fliskBin}"`,
      );
      const result = spawnSync("bash", ["-c", script], { cwd: checkout, encoding: "utf-8" });
      expect(result.status, `${step}\n${result.stdout}\n${result.stderr}`).toBe(0);
    }
  });
});
