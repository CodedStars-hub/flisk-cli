// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
// A starter that runs `npm install` ships the lockfile of its package.json, so two users never get different packages.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeLanggraphProject } from "../langgraph-template.js";
import { writeSuperAgentProject } from "../super-agent-template.js";
import { writeToolLoopProject } from "../tool-loop-template.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("starter lockfiles", () => {
  it.each([
    ["langgraph", writeLanggraphProject, "agent"],
    ["tool-loop", writeToolLoopProject, "agent"],
    ["super-agent", writeSuperAgentProject, "planner"],
  ] as const)("%s writes a lockfile that matches its package.json", (_name, write, folder) => {
    const dir = mkdtempSync(join(tmpdir(), "starter-lock-"));
    dirs.push(dir);
    write(dir);
    const read = (file: string) => JSON.parse(readFileSync(join(dir, folder, file), "utf-8"));
    const root = read("package-lock.json").packages[""];
    expect(root.dependencies).toEqual(read("package.json").dependencies);
  });
});
