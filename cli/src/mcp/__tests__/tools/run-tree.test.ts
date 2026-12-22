// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { KILL_GRACE_MS, killProcessTree } from "../../tools/run.js";

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const waitFor = async (predicate: () => boolean, ms = 10000): Promise<boolean> => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return predicate();
};

describe("killProcessTree", () => {
  it("terminates a real child and its grandchild", async () => {
    const dir = mkdtempSync(join(tmpdir(), "run-tree-"));
    const pidFile = join(dir, "grandchild.pid");
    // The child starts a grandchild (a separate node process) that writes its pid, then both sleep.
    const grandchildSource = `require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`;
    const childSource = `const { spawn } = require("child_process"); spawn(process.execPath, ["-e", ${JSON.stringify(grandchildSource)}], { stdio: "ignore" }); setInterval(() => {}, 1000);`;
    try {
      const child = spawn(process.execPath, ["-e", childSource], {
        stdio: "ignore",
        detached: process.platform !== "win32",
      });
      const childPid = child.pid;
      expect(childPid).toBeDefined();

      const started = await waitFor(
        () => existsSync(pidFile) && readFileSync(pidFile, "utf8").length > 0,
      );
      expect(started).toBe(true);
      const grandchildPid = Number(readFileSync(pidFile, "utf8"));
      expect(alive(grandchildPid)).toBe(true);

      const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      killProcessTree(child);
      await exited;

      expect(await waitFor(() => !alive(grandchildPid))).toBe(true);
      expect(alive(childPid as number)).toBe(false);
      writeFileSync(join(dir, "done"), "");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")(
    "escalates to SIGKILL when a child ignores SIGTERM",
    async () => {
      // The child traps SIGTERM and keeps running, as a flisk run with a stuck docker step can.
      const child = spawn(
        process.execPath,
        ["-e", 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);'],
        { stdio: "ignore", detached: true },
      );
      const exited = new Promise<NodeJS.Signals | null>((resolve) =>
        child.once("exit", (_code, signal) => resolve(signal)),
      );
      await new Promise((resolve) => setTimeout(resolve, 300));

      killProcessTree(child);
      const started = Date.now();
      const signal = await exited;

      expect(signal).toBe("SIGKILL");
      expect(Date.now() - started).toBeGreaterThanOrEqual(KILL_GRACE_MS - 500);
      expect(alive(child.pid as number)).toBe(false);
    },
    KILL_GRACE_MS + 15000,
  );
});
