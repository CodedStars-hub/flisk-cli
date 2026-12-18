// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCompletionCommand } from "../../test-support/index.js";

/** Runs one bash Tab press against the generated script and returns the `flisk` calls it made. */
function tabPress(script: string, words: string[], dir: string): string[] {
  const shim = join(dir, "flisk");
  const calls = join(dir, "calls.txt");
  writeFileSync(
    shim,
    `#!/bin/sh\necho "$*" >> "${calls}"\necho '{"data":{"stacks":[],"resources":[]}}'\n`,
  );
  chmodSync(shim, 0o755);
  const scriptPath = join(dir, "completion.bash");
  writeFileSync(scriptPath, script);
  const current = words.length - 1;
  const quoted = words.map((word) => `'${word}'`).join(" ");
  execFileSync(
    "bash",
    [
      "-c",
      `source "${scriptPath}"; COMP_WORDS=(${quoted}); COMP_CWORD=${current}; _flisk_completions`,
    ],
    { env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } },
  );
  return existsSync(calls) ? readFileSync(calls, "utf-8").trim().split("\n") : [];
}

describe("flisk completion bash lookups", () => {
  let dir: string;
  let script: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "flisk-bash-completion-"));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await runCompletionCommand(["--shell", "bash"]);
      script = log.mock.calls.map(([value]) => String(value)).join("\n");
    } finally {
      log.mockRestore();
    }
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("spawns no flisk child for a command name or a flag name", () => {
    expect(tabPress(script, ["flisk", ""], dir)).toEqual([]);
    expect(tabPress(script, ["flisk", "doctor", "--"], dir)).toEqual([]);
  });

  it("spawns only flisk resources for a resource positional", () => {
    expect(tabPress(script, ["flisk", "logs", ""], dir)).toEqual(["resources --json"]);
  });

  it("runs the stacks and resources lookups of a stacks-and-resources positional in parallel", () => {
    const shim = join(dir, "flisk");
    const events = join(dir, "events.txt");
    // Each call logs its start, sleeps, then logs its end. Parallel lookups both start before either ends.
    writeFileSync(
      shim,
      `#!/bin/sh\necho "start $1" >> "${events}"\nsleep 0.5\necho "end $1" >> "${events}"\necho '{"data":{"stacks":[],"resources":[]}}'\n`,
    );
    chmodSync(shim, 0o755);
    const scriptPath = join(dir, "completion.bash");
    writeFileSync(scriptPath, script);
    execFileSync(
      "bash",
      ["-c", `source "${scriptPath}"; COMP_WORDS=(flisk up ''); COMP_CWORD=2; _flisk_completions`],
      { env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } },
    );
    const lines = readFileSync(events, "utf-8").trim().split("\n");
    expect(lines.slice(0, 2).every((line) => line.startsWith("start "))).toBe(true);
    expect(lines.filter((line) => line.startsWith("start ")).sort()).toEqual([
      "start resources",
      "start stacks",
    ]);
  });
});

describe("flisk completion powershell lookups", () => {
  it("gates each project lookup on the completion that uses it", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    let script: string;
    try {
      await runCompletionCommand(["--shell", "powershell"]);
      script = log.mock.calls.map(([value]) => String(value)).join("\n");
    } finally {
      log.mockRestore();
    }
    // Each lookup sits inside its own gate, so a flag-name completion spawns neither.
    expect(script).toContain(
      "if ($needsStacks) { try { $stacks = (flisk stacks --json | ConvertFrom-Json).data.stacks.name } catch { } }",
    );
    expect(script).toContain(
      "if ($needsResources) { try { $resources = (flisk resources --json | ConvertFrom-Json).data.resources.name } catch { } }",
    );
    expect(script).toContain("$isPositional = $wordToComplete -notlike '-*'");
    expect(script).not.toMatch(/^ {2}try \{ \$stacks = \(flisk stacks/m);
  });
});
