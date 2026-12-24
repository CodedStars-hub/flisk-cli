// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createTempDir, runFlisk } from "../../test-support/index.js";

/** Found by the CLI fuzz tier (tests/chaos/cli): an async action that threw ended as an unhandled rejection with a raw stack. */
describe("a project.json that cannot be read", () => {
  it.each(["networks", "stacks", "resources", "status"])(
    "makes `flisk %s` fail with one error line, not a runtime stack trace",
    (command) => {
      const dir = createTempDir("corrupt-project");
      mkdirSync(join(dir, ".flisk"));
      writeFileSync(join(dir, ".flisk/project.json"), "{");
      const result = runFlisk([command], { cwd: dir });
      const output = `${result.stdout}\n${result.stderr}`;
      expect(result.status, output).not.toBeNull();
      expect(output).not.toMatch(/\n\s+at .+:\d+:\d+|node:internal|Bun v\d/);
    },
  );
});

describe("a corrupt .flisk/project.json (#978)", () => {
  function corruptProjectDir(): string {
    const dir = createTempDir("corrupt-project-978");
    mkdirSync(join(dir, ".flisk"));
    writeFileSync(join(dir, ".flisk/project.json"), '{ "name": ');
    return dir;
  }

  it.each(["networks", "down"])("makes `flisk %s` print the parse error and exit 1", (command) => {
    const result = runFlisk([command], { cwd: corruptProjectDir() });
    const output = `${result.stdout}\n${result.stderr}`;
    expect(result.status, output).toBe(1);
    expect(output).toMatch(/Could not parse project\.json/);
    expect(output).not.toMatch(/Nothing is running/);
  });

  it.each(["networks", "down"])(
    "makes `flisk %s --json` return data: null with a CONFIG_INVALID error",
    (command) => {
      const result = runFlisk([command, "--json"], { cwd: corruptProjectDir() });
      expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(1);
      const envelope = JSON.parse(result.stdout) as {
        data: unknown;
        errors: { code: string; message: string }[];
      };
      expect(envelope.data).toBeNull();
      expect(envelope.errors[0]?.code).toBe("CONFIG_INVALID");
      expect(envelope.errors[0]?.message).toMatch(/Could not parse project\.json/);
    },
  );
});

describe("flisk resource <name> when another service.json already uses that name", () => {
  it("refuses it instead of creating a second service with the same appName", () => {
    const dir = createTempDir("duplicate-resource-name");
    expect(runFlisk(["project", "--yes", "--no-agent-skills"], { cwd: dir }).status).toBe(0);
    expect(runFlisk(["resource", "audit", "--yes", "--stack", "shop"], { cwd: dir }).status).toBe(
      0,
    );
    renameSync(join(dir, "services/shop/audit"), join(dir, "services/shop/audit-old"));
    const again = runFlisk(["resource", "audit", "--yes", "--stack", "shop"], { cwd: dir });
    expect(again.status).toBe(1);
    expect(`${again.stdout}${again.stderr}`).toMatch(/already exists at services\/shop\/audit-old/);
    expect(existsSync(join(dir, "services/shop/audit"))).toBe(false);
  });
});
