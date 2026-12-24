// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearFindOnPathCache, findOnPath } from "./which.js";

// Counts the filesystem checks `findOnPath` makes; everything else passes through to node:fs.
const existsSyncSpy = vi.hoisted(() => ({ calls: 0 }));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    existsSync: (path: string) => {
      existsSyncSpy.calls += 1;
      return actual.existsSync(path);
    },
  };
});

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    try {
      rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
    } catch (error) {
      // Windows: the runner can keep a fresh temp dir locked past the test (AV, Search indexer); a leaked
      // temp dir is less harmful than failing a passing test, so the cleanup stays best-effort there.
      if (process.platform !== "win32") throw error;
    }
});

describe("findOnPath", () => {
  it("finds an existing command on PATH", () => {
    const directory = mkdtempSync(join(tmpdir(), "flisk-path-"));
    directories.push(directory);
    writeFileSync(join(directory, "tool"), "");
    const original = process.env.PATH;
    process.env.PATH = directory;
    try {
      expect(findOnPath("tool")).toBe(join(directory, "tool"));
    } finally {
      process.env.PATH = original;
    }
  });

  it("returns null when a command is absent", () => {
    const directory = mkdtempSync(join(tmpdir(), "flisk-path-"));
    directories.push(directory);
    expect(findOnPath("flisk-definitely-missing")).toBeNull();
  });

  it("answers a repeated lookup from the cache with one filesystem check", () => {
    const empty = mkdtempSync(join(tmpdir(), "flisk-path-"));
    const directory = mkdtempSync(join(tmpdir(), "flisk-path-"));
    directories.push(empty, directory);
    const tool = join(directory, "tool");
    writeFileSync(tool, "");
    const pathEnv = [empty, empty, directory].join(delimiter);
    expect(findOnPath("tool", pathEnv, "linux")).toBe(tool);
    existsSyncSpy.calls = 0;
    expect(findOnPath("tool", pathEnv, "linux")).toBe(tool);
    // A scan would stat all three PATH entries; the cached hit only re-checks the found file.
    expect(existsSyncSpy.calls).toBe(1);
  });

  it("rescans when a cached program has been removed", () => {
    const directory = mkdtempSync(join(tmpdir(), "flisk-path-"));
    directories.push(directory);
    const tool = join(directory, "tool");
    writeFileSync(tool, "");
    expect(findOnPath("tool", directory, "linux")).toBe(tool);
    rmSync(tool);
    expect(findOnPath("tool", directory, "linux")).toBeNull();
  });

  it("falls through to a later PATH directory when the cached program is removed", () => {
    const earlier = mkdtempSync(join(tmpdir(), "flisk-path-"));
    const later = mkdtempSync(join(tmpdir(), "flisk-path-"));
    directories.push(earlier, later);
    writeFileSync(join(earlier, "tool"), "");
    writeFileSync(join(later, "tool"), "");
    const pathEnv = [earlier, later].join(delimiter);
    expect(findOnPath("tool", pathEnv, "linux")).toBe(join(earlier, "tool"));
    rmSync(join(earlier, "tool"));
    expect(findOnPath("tool", pathEnv, "linux")).toBe(join(later, "tool"));
  });

  it("finds a program installed into an earlier PATH directory after the cache is cleared", () => {
    const earlier = mkdtempSync(join(tmpdir(), "flisk-path-"));
    const later = mkdtempSync(join(tmpdir(), "flisk-path-"));
    directories.push(earlier, later);
    writeFileSync(join(later, "docker"), "");
    const pathEnv = [earlier, later].join(delimiter);
    expect(findOnPath("docker", pathEnv, "linux")).toBe(join(later, "docker"));
    // Installing into the earlier directory leaves PATH unchanged, so only the cache clear makes it visible.
    writeFileSync(join(earlier, "docker"), "");
    clearFindOnPathCache();
    expect(findOnPath("docker", pathEnv, "linux")).toBe(join(earlier, "docker"));
  });

  it("looks again when PATH changes in the same process", () => {
    const first = mkdtempSync(join(tmpdir(), "flisk-path-"));
    const second = mkdtempSync(join(tmpdir(), "flisk-path-"));
    directories.push(first, second);
    writeFileSync(join(second, "tool"), "");
    expect(findOnPath("tool", first, "linux")).toBeNull();
    expect(findOnPath("tool", second, "linux")).toBe(join(second, "tool"));
  });
});
