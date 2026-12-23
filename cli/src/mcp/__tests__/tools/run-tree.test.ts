// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { KILL_GRACE_MS, killProcessTree, runFliskCli } from "../../tools/run.js";

// The CLI "binary" is a node script that the test writes, so runFliskCli spawns a real child.
const cli = vi.hoisted(() => ({ script: "" }));
vi.mock("../../../utils/cli-invocation.js", () => ({
  cliInvocation: () => [process.execPath, "-e", cli.script],
}));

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
      const dir = mkdtempSync(join(tmpdir(), "run-tree-ready-"));
      const readyFile = join(dir, "ready");
      // The child traps SIGTERM and keeps running, as a flisk run with a stuck docker step can. It writes readyFile
      // once the trap is installed, so SIGTERM never reaches it before then.
      const child = spawn(
        process.execPath,
        [
          "-e",
          `process.on("SIGTERM", () => {}); require("fs").writeFileSync(${JSON.stringify(readyFile)}, ""); setInterval(() => {}, 1000);`,
        ],
        { stdio: "ignore", detached: true },
      );
      const exited = new Promise<NodeJS.Signals | null>((resolve) =>
        child.once("exit", (_code, signal) => resolve(signal)),
      );
      try {
        expect(await waitFor(() => existsSync(readyFile))).toBe(true);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }

      killProcessTree(child);
      const started = Date.now();
      const signal = await exited;

      expect(signal).toBe("SIGKILL");
      expect(Date.now() - started).toBeGreaterThanOrEqual(KILL_GRACE_MS - 500);
      expect(alive(child.pid as number)).toBe(false);
    },
    KILL_GRACE_MS + 15000,
  );

  it.skipIf(process.platform === "win32")(
    "escalates to SIGKILL for a grandchild that ignores SIGTERM after its child has exited",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "run-tree-stubborn-"));
      const pidFile = join(dir, "grandchild.pid");
      // The child exits on SIGTERM, but its grandchild ignores SIGTERM and shares the child's stdout pipe.
      const grandchildSource = `process.on("SIGTERM", () => {}); require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`;
      const childSource = `const { spawn } = require("child_process"); spawn(process.execPath, ["-e", ${JSON.stringify(grandchildSource)}], { stdio: "inherit" }); process.on("SIGTERM", () => process.exit(0)); setInterval(() => {}, 1000);`;
      let grandchildPid: number | undefined;
      try {
        const child = spawn(process.execPath, ["-e", childSource], {
          stdio: ["ignore", "pipe", "pipe"],
          detached: true,
        });
        const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
        expect(
          await waitFor(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").length > 0),
        ).toBe(true);
        grandchildPid = Number(readFileSync(pidFile, "utf8"));

        killProcessTree(child);
        await exited;

        expect(await waitFor(() => !alive(grandchildPid as number), KILL_GRACE_MS + 5000)).toBe(
          true,
        );
      } finally {
        // Never leave the stubborn grandchild behind, even when an assertion fails.
        if (grandchildPid !== undefined && alive(grandchildPid))
          process.kill(grandchildPid, "SIGKILL");
        rmSync(dir, { recursive: true, force: true });
      }
    },
    KILL_GRACE_MS + 15000,
  );
});

describe("runFliskCli cancellation", () => {
  it("ends a real grandchild when the call is cancelled, on every platform", async () => {
    const dir = mkdtempSync(join(tmpdir(), "run-tree-cancel-"));
    const pidFile = join(dir, "grandchild.pid");
    // The CLI starts a grandchild (a separate node process) that writes its pid, then both sleep.
    const grandchildSource = `require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`;
    cli.script = `const { spawn } = require("child_process"); spawn(process.execPath, ["-e", ${JSON.stringify(grandchildSource)}], { stdio: "ignore" }); setInterval(() => {}, 1000);`;
    const controller = new AbortController();
    let grandchildPid: number | undefined;
    try {
      const pending = runFliskCli(["up", "--json"], {
        signal: controller.signal,
        timeoutMs: 60000,
      });
      // Attach the handler before the abort, so the rejection is never unhandled.
      const outcome = pending.then(
        (value) => value,
        (error: Error) => error,
      );
      expect(
        await waitFor(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").length > 0),
      ).toBe(true);
      grandchildPid = Number(readFileSync(pidFile, "utf8"));
      expect(alive(grandchildPid)).toBe(true);

      controller.abort();
      // A cancelled call settles at once; the grandchild is ended with its tree.
      expect(await outcome).toEqual(new Error("flisk run was cancelled"));
      expect(await waitFor(() => !alive(grandchildPid as number), 10000)).toBe(true);
    } finally {
      // Never leave the grandchild behind, even when an assertion fails.
      if (grandchildPid !== undefined && alive(grandchildPid))
        process.kill(grandchildPid, "SIGKILL");
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("runFliskCli cancellation with a child that ignores SIGTERM", () => {
  it("settles at once on cancel and ends the child after the grace period", async () => {
    const dir = mkdtempSync(join(tmpdir(), "run-tree-stubborn-"));
    const readyFile = join(dir, "ready");
    // The CLI ignores SIGTERM and sleeps; the ready file shows its handler is installed before the cancel.
    cli.script = `process.on("SIGTERM", () => {}); require("fs").writeFileSync(${JSON.stringify(readyFile)}, ""); setInterval(() => {}, 1000);`;
    const controller = new AbortController();
    try {
      const pending = runFliskCli(["up", "--json"], {
        signal: controller.signal,
        timeoutMs: 60000,
      });
      const outcome = pending.then(
        (value) => value,
        (error: Error) => error,
      );
      expect(await waitFor(() => existsSync(readyFile))).toBe(true);
      const started = Date.now();
      controller.abort();
      expect(await outcome).toEqual(new Error("flisk run was cancelled"));
      expect(Date.now() - started).toBeLessThan(KILL_GRACE_MS);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
