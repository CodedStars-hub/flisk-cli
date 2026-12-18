// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTempProject, parseEnvelope } from "../../test-support/index.js";
import { runCommandInProcess } from "../../test-support/run-in-process.js";
import { projectJsonFixture } from "../../test-support/temp-project.js";
import { clearDiscoveryCache } from "../../utils/discovery-context.js";

/**
 * Runs `flisk resource` in process against a fresh temp project. The command is imported per
 * run, because Commander keeps option values between parses of the same command instance.
 */
async function runResource(args: string[], projectRoot: string) {
  vi.resetModules();
  const { resourceCommand } = await import("../resource.js");
  clearDiscoveryCache();
  return runCommandInProcess(resourceCommand, args, projectRoot);
}

describe("resource --path through symlinks", () => {
  let root: string;
  let outside: string;

  beforeEach(() => {
    root = createTempProject({ projectJson: projectJsonFixture("test") });
    mkdirSync(join(root, "services", "main"), { recursive: true });
    // A directory outside the project, reachable from inside only through a symlink.
    outside = mkdtempSync(join(tmpdir(), "flisk-outside-"));
  });

  afterEach(() => {
    rmSync(outside, { recursive: true, force: true });
  });

  it("rejects a --path whose symlinked ancestor points outside the project", async () => {
    symlinkSync(
      outside,
      join(root, "services", "main", "lnk"),
      process.platform === "win32" ? "junction" : "dir",
    );

    const result = await runResource(
      ["esc", "--path", "services/main/lnk/esc", "--yes", "--json"],
      root,
    );

    const envelope = parseEnvelope(result.stdout);
    expect(envelope.errors[0]?.code).toBe("INVALID_PATH");
    expect(readdirSync(outside)).toEqual([]);
  });

  it("rejects a --dockerfile whose symlinked ancestor points outside the project", async () => {
    mkdirSync(join(root, "services", "main", "esc"), { recursive: true });
    symlinkSync(
      outside,
      join(root, "services", "main", "esc", "lnk"),
      process.platform === "win32" ? "junction" : "dir",
    );

    const result = await runResource(
      [
        "esc",
        "--type",
        "bring-your-own",
        "--path",
        "services/main/esc",
        "--dockerfile",
        "lnk/Dockerfile",
        "--yes",
        "--json",
      ],
      root,
    );

    const envelope = parseEnvelope(result.stdout);
    expect(envelope.errors[0]?.code).toBe("INVALID_PATH");
    expect(readdirSync(outside)).toEqual([]);
  });

  it("rejects a prisma migrator whose symlinked folder points outside the project", async () => {
    symlinkSync(
      outside,
      join(root, "services", "main", "esc-migrator"),
      process.platform === "win32" ? "junction" : "dir",
    );

    const result = await runResource(
      [
        "esc",
        "--type",
        "backend",
        "--feature",
        "prisma",
        "--path",
        "services/main/esc",
        "--yes",
        "--json",
      ],
      root,
    );

    const envelope = parseEnvelope(result.stdout);
    expect(envelope.errors[0]?.code).toBe("INVALID_PATH");
    expect(readdirSync(outside)).toEqual([]);
  });

  it("still scaffolds through a symlink that stays inside the project", async () => {
    const target = join(root, "services", "main", "real");
    mkdirSync(target, { recursive: true });
    symlinkSync(
      target,
      join(root, "services", "main", "lnk"),
      process.platform === "win32" ? "junction" : "dir",
    );

    const result = await runResource(
      ["esc", "--path", "services/main/lnk/esc", "--yes", "--json"],
      root,
    );

    expect(parseEnvelope(result.stdout).errors).toEqual([]);
    expect(existsSync(join(target, "esc", "service.json"))).toBe(true);
  });

  it("still scaffolds a direct --path whose folder name starts with two dots", async () => {
    // The direct path check must use the same component-aware test as the symlink check.
    const result = await runResource(["api", "--path", "..assets/api", "--yes", "--json"], root);

    expect(parseEnvelope(result.stdout).errors).toEqual([]);
    expect(existsSync(join(root, "..assets", "api", "service.json"))).toBe(true);
  });

  it("still scaffolds through a symlink to an in-project directory whose name starts with two dots", async () => {
    // `..assets` is an ordinary directory name, not a parent traversal, so it must not be refused.
    const target = join(root, "..assets");
    mkdirSync(target, { recursive: true });
    symlinkSync(
      target,
      join(root, "services", "main", "lnk"),
      process.platform === "win32" ? "junction" : "dir",
    );

    const result = await runResource(
      ["esc", "--path", "services/main/lnk/esc", "--yes", "--json"],
      root,
    );

    expect(parseEnvelope(result.stdout).errors).toEqual([]);
    expect(existsSync(join(target, "esc", "service.json"))).toBe(true);
  });
});
