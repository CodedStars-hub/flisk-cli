// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
/// <reference types="vite/client" />

import { beforeEach, describe, expect, it } from "vitest";
import { createProjectFixture, recordingTools, resetSpawnMock } from "./test-support.js";

beforeEach(() => {
  resetSpawnMock();
});

import { createFliskTools } from "../../tools.js";

const fixture = createProjectFixture();

describe("project and scaffold MCP tools return the structured envelope", () => {
  const find = (tools: ReturnType<typeof createFliskTools>, name: string) =>
    tools.find((t) => t.name === name);

  it("returns the CLI's error with code and suggestions for an unknown resource", async () => {
    const envelope = {
      schemaVersion: 1,
      data: null,
      errors: [
        {
          code: "COMMAND_FAILED",
          message: 'Resource "nope" not found',
          suggestions: ["Valid resources: api"],
        },
      ],
    };
    const { seen, tools } = recordingTools(JSON.stringify(envelope), { exitCode: 1 });
    const result = await find(tools, "stack_assign")?.handler({
      stack: "s",
      resources: ["nope"],
    });
    expect(seen[0]?.args).toEqual(["stack", "s", "--resources=nope", "--json"]);
    expect(result?.isError).toBe(true);
    expect(result?.data).toEqual(envelope);
    expect(JSON.stringify(result?.data)).not.toContain("stderr");
  });
  it("rewrites CLI --move/--remove hints to move: true when a resource already has a stack (#1210)", async () => {
    const envelope = {
      schemaVersion: 1,
      data: null,
      errors: [
        {
          code: "COMMAND_FAILED",
          message: 'Resource "api" is already assigned to stack "web".',
          suggestions: ["Pass --move to move it, or --remove to clear its stack assignment."],
        },
      ],
    };
    const { tools } = recordingTools(JSON.stringify(envelope), { exitCode: 1 });
    const result = await find(tools, "stack_assign")?.handler({
      stack: "shop",
      resources: ["api"],
    });
    expect(result?.isError).toBe(true);
    expect(result?.data).toMatchObject({
      errors: [{ suggestions: ["Pass move: true to move it out of its current stack."] }],
    });
  });
  it("returns the assignment in data on success", async () => {
    const envelope = {
      schemaVersion: 1,
      data: {
        stacks: [{ name: "shop", resourceCount: 1 }],
        unassigned: [],
        stack: "shop",
        assigned: [{ name: "api", configPath: "/p/services/shop/api/service.json" }],
      },
      errors: [],
    };
    const { seen, tools } = recordingTools(JSON.stringify(envelope));
    const result = await find(tools, "stack_assign")?.handler({
      stack: "shop",
      resources: ["api"],
      move: true,
    });
    expect(seen[0]?.args).toEqual(["stack", "shop", "--move", "--resources=api", "--json"]);
    expect(result).toEqual({ data: envelope, isError: false });
  });
  it("returns a COMMAND_FAILED error from outside a project", async () => {
    const envelope = {
      schemaVersion: 1,
      data: null,
      errors: [
        {
          code: "COMMAND_FAILED",
          message: "Not in a Flisk project",
          suggestions: ["Run flisk project"],
        },
      ],
    };
    const { tools } = recordingTools(JSON.stringify(envelope), { exitCode: 1 });
    const result = await find(tools, "stack_assign")?.handler({ stack: "s", resources: ["a"] });
    expect(result?.isError).toBe(true);
    expect(result?.data).toEqual(envelope);
  });
  it("returns data.changes and data.hasChanges for a config_regenerate dry run", async () => {
    const envelope = {
      schemaVersion: 1,
      data: {
        dryRun: true,
        hasChanges: true,
        changes: [
          { file: "spec.master", status: "unchanged", lineDiff: 0 },
          { file: "Tiltfile", status: "modified", lineDiff: 3 },
        ],
        staleServiceOutputs: [],
      },
      errors: [],
    };
    const { seen, tools } = recordingTools(JSON.stringify(envelope));
    const result = await find(tools, "config_regenerate")?.handler({});
    expect(seen[0]?.args).toEqual(["config", "regenerate", "--dry-run", "--json"]);
    expect(result?.isError).toBe(false);
    expect(result?.data).toMatchObject({
      data: {
        hasChanges: true,
        changes: [
          { file: "spec.master", status: "unchanged", lineDiff: 0 },
          { file: "Tiltfile", status: "modified", lineDiff: 3 },
        ],
      },
    });
  });
  it("returns the written files in the same shape for a real config_regenerate run", async () => {
    const envelope = {
      schemaVersion: 1,
      data: {
        dryRun: false,
        hasChanges: false,
        changes: [{ file: "Tiltfile", status: "unchanged", lineDiff: 0 }],
        staleServiceOutputs: [],
      },
      errors: [],
    };
    const { seen, tools } = recordingTools(JSON.stringify(envelope));
    const result = await find(tools, "config_regenerate")?.handler({ dryRun: false });
    expect(seen[0]?.args).toEqual(["config", "regenerate", "--json"]);
    expect(result).toEqual({ data: envelope, isError: false });
  });
  it("returns the created resource's report in data on success", async () => {
    const envelope = {
      schemaVersion: 1,
      data: {
        action: "created",
        name: "api",
        type: "backend",
        stack: "shop",
        port: 4100,
        path: "services/shop/api",
        framework: "hono",
        language: "bun",
        discovered: true,
      },
      errors: [],
    };
    const { seen, tools } = recordingTools(JSON.stringify(envelope));
    const result = await find(tools, "resource_create")?.handler({
      name: "api",
      type: "backend",
      stack: "shop",
    });
    expect(seen[0]?.args).toEqual(["resource", "api", "--type=backend", "--stack=shop", "--json"]);
    expect(result).toEqual({ data: envelope, isError: false });
    expect(result?.data).toMatchObject({
      schemaVersion: 1,
      data: { port: 4100, path: "services/shop/api" },
      errors: [],
    });
    expect(JSON.stringify(result?.data)).not.toContain("stderr");
  });
  it("returns the CLI's error with code and suggestions when the create fails", async () => {
    const envelope = {
      schemaVersion: 1,
      data: null,
      errors: [
        {
          code: "RESOURCE_FAILED",
          message: 'Directory "services/shop/api" already exists',
          suggestions: ["Pick another name, or check resource_list first"],
        },
      ],
    };
    const { tools } = recordingTools(JSON.stringify(envelope), { exitCode: 1 });
    const result = await find(tools, "resource_create")?.handler({ name: "api" });
    expect(result?.isError).toBe(true);
    expect(result?.data).toEqual(envelope);
  });
  it("returns project_init's CLI envelope with action and projectRoot", async () => {
    const envelope = {
      schemaVersion: 1,
      data: {
        action: "created",
        projectRoot: fixture.projectDir,
        projectName: "e1",
        generatedFiles: [".flisk/project.json"],
      },
      errors: [],
    };
    const { seen, tools } = recordingTools(JSON.stringify(envelope));
    const result = await find(tools, "project_init")?.handler({
      projectPath: fixture.projectDir,
      agentSkills: false,
    });
    expect(seen[0]?.args).toEqual(["project", "--no-agent-skills", "--yes", "--json"]);
    expect(seen[0]?.cwd).toBe(fixture.projectDir);
    expect(seen[0]?.timeoutMs).toBe(300_000);
    expect(result).toEqual({ data: envelope, isError: false });
    expect(result?.data).toMatchObject({
      schemaVersion: 1,
      data: { action: "created", projectRoot: fixture.projectDir },
      errors: [],
    });
    expect(JSON.stringify(result?.data)).not.toContain("exitCode");
    expect(JSON.stringify(result?.data)).not.toContain('"output"');
  });
  it("returns project_init's template clone envelope with data.path", async () => {
    const clonePath = `${fixture.projectDir}/agent-stack`;
    const envelope = {
      schemaVersion: 1,
      data: {
        action: "cloned",
        template: "agent-stack",
        path: clonePath,
        runtime: { docker: true, tilt: true },
      },
      errors: [],
    };
    const { seen, tools } = recordingTools(JSON.stringify(envelope));
    const result = await find(tools, "project_init")?.handler({
      projectPath: fixture.projectDir,
      template: "agent-stack",
    });
    expect(seen[0]?.args).toEqual(["project", "agent-stack", "--yes", "--json"]);
    expect(seen[0]?.cwd).toBe(fixture.projectDir);
    expect(result).toEqual({ data: envelope, isError: false });
    expect(result?.data).toMatchObject({
      schemaVersion: 1,
      data: { action: "cloned", template: "agent-stack", path: clonePath },
      errors: [],
    });
    expect(JSON.stringify(result?.data)).not.toContain("projectRoot");
    expect(JSON.stringify(result?.data)).not.toContain("exitCode");
    expect(JSON.stringify(result?.data)).not.toContain('"output"');
    expect(find(tools, "project_init")?.description).toMatch(/data\.path/);
  });
  it("returns project_templates in the shared envelope without running the CLI", async () => {
    const run = async () => ({ exitCode: 0, stdout: "", stderr: "" });
    const tools = createFliskTools(run);
    const result = await find(tools, "project_templates")?.handler({});
    expect(result?.isError).toBe(false);
    expect(result?.data).toMatchObject({ schemaVersion: 1, errors: [] });
    const envelope = result?.data as {
      schemaVersion: number;
      data: { templates: unknown[] };
      errors: unknown[];
    };
    expect(envelope).toHaveProperty("data.templates");
    expect(Array.isArray(envelope.data.templates)).toBe(true);
    expect(envelope.data.templates).toHaveLength(17);
    expect(Object.keys(envelope).sort()).toEqual(["data", "errors", "schemaVersion"]);
  });
  it("no longer describes the output as text", () => {
    const tools = createFliskTools(async () => ({ exitCode: 0, stdout: "", stderr: "" }));
    for (const name of [
      "stack_assign",
      "config_regenerate",
      "resource_create",
      "project_init",
      "project_templates",
    ]) {
      expect(find(tools, name)?.description).not.toMatch(/\btext\b/i);
    }
  });
});
