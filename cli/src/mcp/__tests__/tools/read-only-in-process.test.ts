// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
/// <reference types="vite/client" />

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { resourcesCommand } from "../../../commands/resources.js";
import { stacksCommand } from "../../../commands/stacks.js";
import { createTempProject, runCommandInProcess } from "../../../test-support/index.js";
import { createFliskTools } from "../../tools.js";
import { getSpawnMock, resetSpawnMock } from "./test-support.js";

const spawnMock = getSpawnMock();

beforeEach(() => {
  resetSpawnMock();
});

function toolNamed(name: string) {
  const tool = createFliskTools().find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  return tool;
}

/** The project the in-process tool and the CLI command both read: two stacks, one unassigned resource. */
function fixture(): string {
  return createTempProject({
    stacks: {
      app: {
        api: { appType: "backend", port: 3001 },
        web: { appType: "frontend", port: 3000 },
      },
    },
    resources: { worker: { appType: "backend", port: 3010 } },
  });
}

describe("read-only MCP tools run in-process", () => {
  it("resource_list answers with the CLI's envelope and spawns no child (#887)", async () => {
    const root = fixture();
    const result = await toolNamed("resource_list").handler({ projectPath: root });
    const cli = await runCommandInProcess(resourcesCommand, ["--json"], root);

    expect(spawnMock).not.toHaveBeenCalled();
    expect(result.isError).toBe(false);
    expect(result.data).toEqual(JSON.parse(cli.stdout.trim()));
  });

  it("stack_list answers with the CLI's envelope and spawns no child (#887)", async () => {
    const root = fixture();
    const result = await toolNamed("stack_list").handler({
      projectPath: root,
      services: true,
      verbose: true,
    });
    const cli = await runCommandInProcess(
      stacksCommand,
      ["--json", "--services", "--verbose"],
      root,
    );

    expect(spawnMock).not.toHaveBeenCalled();
    expect(result.isError).toBe(false);
    expect(result.data).toEqual(JSON.parse(cli.stdout.trim()));
  });

  it("resource_list reports an unknown stack in the CLI's error envelope", async () => {
    const root = fixture();
    const result = await toolNamed("resource_list").handler({ projectPath: root, stack: "nope" });
    const cli = await runCommandInProcess(resourcesCommand, ["--json", "--stack", "nope"], root);

    expect(spawnMock).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    // The in-process CLI run's first line is the error envelope; the last one is the harness's `process.exit`
    // conversion, which a child process never prints.
    expect(result.data).toEqual(JSON.parse(cli.stdout.trim().split("\n")[0] ?? ""));
  });

  it("resource_list still refuses a request outside a project", async () => {
    const root = createTempProject({ projectJson: null });
    const result = await toolNamed("resource_list").handler({ projectPath: root });

    expect(spawnMock).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(result.data).toMatchObject({ data: null, errors: [{ code: "NOT_IN_PROJECT" }] });
  });

  it("resource_list sees a service added after its first call, as a child process would", async () => {
    const root = fixture();
    const names = async () => {
      const result = await toolNamed("resource_list").handler({ projectPath: root });
      return (result.data as { data: { resources: { name: string }[] } }).data.resources.map(
        (resource) => resource.name,
      );
    };
    expect(await names()).not.toContain("later");

    const manifest = path.join(root, "services", "later", "service.json");
    fs.mkdirSync(path.dirname(manifest), { recursive: true });
    fs.writeFileSync(
      manifest,
      JSON.stringify({ appName: "later", appType: "backend", port: 3020 }),
    );

    expect(await names()).toContain("later");
  });
});
