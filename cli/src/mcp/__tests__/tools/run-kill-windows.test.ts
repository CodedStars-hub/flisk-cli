// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const execFileMock = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, execFile: execFileMock };
});

import { killProcessTree } from "../../tools/run.js";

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
      setImmediate(() => callback(Object.assign(new Error("spawn taskkill ENOENT"), { code: "ENOENT" }))),
    );
    const child = fakeChild();

    killProcessTree(child as never);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(child.kill).toHaveBeenCalledWith("SIGTERM");
  });
});
