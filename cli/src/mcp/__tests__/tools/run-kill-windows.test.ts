// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const execFileMock = vi.hoisted(() => vi.fn());
const cli = vi.hoisted(() => ({ script: "" }));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, execFile: execFileMock };
});

// The CLI "binary" is a node script that the test writes, so runFliskCli spawns a real child.
vi.mock("../../../utils/cli-invocation.js", () => ({
  cliInvocation: () => [process.execPath, "-e", cli.script],
}));

import { killProcessTree, runFliskCli } from "../../tools/run.js";

const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");

describe("killProcessTree on Windows", () => {
  beforeEach(() => {
    Object.defineProperty(process, "platform", { value: "win32" });
    execFileMock.mockReset();
  });

  afterEach(() => {
    if (originalPlatform) Object.defineProperty(process, "platform", originalPlatform);
  });

  const fakeChild = () => ({ pid: 4242, kill: vi.fn(() => true) });

  it("asks taskkill to end the tree once and does not signal the child when that succeeds", async () => {
    execFileMock.mockImplementation((_cmd, _args, callback) => setImmediate(() => callback(null)));
    const child = fakeChild();

    killProcessTree(child as never);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(execFileMock).toHaveBeenCalledTimes(1);
    expect(execFileMock).toHaveBeenCalledWith(
      "taskkill",
      ["/pid", "4242", "/T", "/F"],
      expect.any(Function),
    );
    expect(child.kill).not.toHaveBeenCalled();
  });

  it("signals the direct child when taskkill fails asynchronously (for example ENOENT)", async () => {
    execFileMock.mockImplementation((_cmd, _args, callback) =>
      setImmediate(() =>
        callback(Object.assign(new Error("spawn taskkill ENOENT"), { code: "ENOENT" })),
      ),
    );
    const child = fakeChild();

    killProcessTree(child as never);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(child.kill).toHaveBeenCalledWith("SIGTERM");
  });
});

describe("runFliskCli when taskkill fails asynchronously on Windows", () => {
  let dir = "";

  beforeEach(() => {
    Object.defineProperty(process, "platform", { value: "win32" });
    execFileMock.mockReset();
    // ENOENT arrives through the callback, as it does when taskkill is not installed.
    execFileMock.mockImplementation((_cmd, _args, callback) =>
      setImmediate(() =>
        callback(Object.assign(new Error("spawn taskkill ENOENT"), { code: "ENOENT" })),
      ),
    );
    dir = mkdtempSync(join(tmpdir(), "run-kill-windows-"));
  });

  afterEach(() => {
    if (originalPlatform) Object.defineProperty(process, "platform", originalPlatform);
    rmSync(dir, { recursive: true, force: true });
  });

  // The child writes `ready` once its SIGTERM handler is installed, and `sigterm` when the handler runs, so the test sees
  // that the direct child was signalled. Both are files because the child is a separate process.
  const readyMarker = () => join(dir, "ready");
  const sigtermMarker = () => join(dir, "sigterm");
  const waitFor = async (path: string) => {
    const deadline = Date.now() + 5000;
    while (!existsSync(path) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return existsSync(path);
  };
  const setChildScript = () => {
    const ready = JSON.stringify(readyMarker());
    const sigterm = JSON.stringify(sigtermMarker());
    cli.script = `const fs = require("fs"); process.on("SIGTERM", () => { fs.writeFileSync(${sigterm}, "term"); process.exit(0); }); fs.writeFileSync(${ready}, ""); setInterval(() => {}, 1000);`;
  };

  it("rejects a cancelled call promptly with the cleanup failure and signals the child", async () => {
    setChildScript();
    const controller = new AbortController();
    const started = Date.now();
    const pending = runFliskCli(["doctor", "--json"], {
      signal: controller.signal,
      timeoutMs: 60000,
    });
    // Attach the handler before the abort, so the rejection is never unhandled.
    const outcome = pending.then(
      () => "resolved",
      (error: Error) => error,
    );
    expect(await waitFor(readyMarker())).toBe(true);
    controller.abort();

    const error = await outcome;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("taskkill could not stop process");
    expect(Date.now() - started).toBeLessThan(10000);
    expect(await waitFor(sigtermMarker())).toBe(true);
    expect(readFileSync(sigtermMarker(), "utf8")).toBe("term");
  });

  it("rejects a timed-out call with the cleanup failure instead of waiting for close", async () => {
    setChildScript();
    const started = Date.now();
    const error = await runFliskCli(["doctor", "--json"], { timeoutMs: 3000 }).then(
      () => undefined,
      (e: Error) => e,
    );

    expect(error?.message).toContain("taskkill could not stop process");
    expect(Date.now() - started).toBeLessThan(10000);
    expect(await waitFor(sigtermMarker())).toBe(true);
  });
});
