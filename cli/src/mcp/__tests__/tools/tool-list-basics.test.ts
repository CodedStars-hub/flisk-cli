// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
/// <reference types="vite/client" />

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";

import { tmpdir } from "node:os";

import { join as pathJoin } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";
import { createProjectFixture, fakeUp, recordingTools, resetSpawnMock } from "./test-support.js";

beforeEach(() => {
  resetSpawnMock();
});

const fixture = createProjectFixture();

import { listProjectTemplates, PROJECT_TEMPLATES } from "../../../utils/project-templates.js";

import { createMcpServer } from "../../server.js";
import { createFliskTools } from "../../tools.js";

describe("tool list", () => {
  it("exposes tools with object schemas and no streaming logs", () => {
    const tools = createFliskTools(async () => ({ exitCode: 0, stdout: "", stderr: "" }));
    expect(tools.map((t) => t.name)).toEqual([
      "doctor",
      "up",
      "down",
      "status",
      "wait",
      "logs",
      "resource_list",
      "resource_restart",
      "resource_run",
      "agent_list",
      "agent_sessions",
      "stack_list",
      "project_info",
      "project_templates",
      "network_list",
      "config_verify",
      "config_explain",
      "runtime_check",
      "config_regenerate",
      "resource_create",
      "tool_add",
      "stack_assign",
      "project_init",
      "project_eject",
      "project_import",
    ]);
    for (const t of tools)
      expect(t.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
    // project_templates reads the CLI's own catalog, not a project, so it takes no projectPath.
    for (const t of tools.filter((tool) => tool.name !== "project_templates"))
      expect(t.inputSchema.properties).toHaveProperty("projectPath");
    expect(JSON.stringify(tools.find((t) => t.name === "logs")?.inputSchema)).not.toContain(
      "follow",
    );
  });

  it("returns the template catalog from project_templates without running the CLI", async () => {
    const run = vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" }));
    const tool = createFliskTools(run).find((t) => t.name === "project_templates");
    expect(tool?.inputSchema).toEqual({
      type: "object",
      properties: {},
      additionalProperties: false,
    });
    const result = await tool?.handler({});
    expect(run).not.toHaveBeenCalled();
    expect(result).toEqual({
      data: { schemaVersion: 1, data: { templates: listProjectTemplates() }, errors: [] },
      isError: false,
    });
    const envelope = result?.data as
      | { schemaVersion: number; data: { templates: { key: string }[] }; errors: unknown[] }
      | undefined;
    expect(envelope?.schemaVersion).toBe(1);
    expect(envelope?.errors).toEqual([]);
    const keys = (envelope?.data.templates ?? []).map((t) => t.key);
    expect(keys).toEqual(Object.keys(PROJECT_TEMPLATES));
    expect(keys).toEqual(expect.arrayContaining(["launch", "portal", "fullstack"]));
  });

  it("routes a tool to its command and project directory", async () => {
    const seen: { args: string[]; cwd?: string }[] = [];
    const tools = createFliskTools(async (args, options) => {
      seen.push({ args, cwd: options?.cwd });
      return { exitCode: 0, stdout: '{"schemaVersion":1,"data":[],"errors":[]}', stderr: "" };
    });
    await tools.find((t) => t.name === "doctor")?.handler({ projectPath: fixture.projectDir });
    await tools.find((t) => t.name === "resource_list")?.handler({ stack: "store" });
    await tools.find((t) => t.name === "status")?.handler({});
    await tools.find((t) => t.name === "down")?.handler({ dryRun: true });
    await tools.find((t) => t.name === "resource_restart")?.handler({ resource: "api" });
    await tools
      .find((t) => t.name === "resource_run")
      ?.handler({ resource: "api", command: ["printenv", "DATABASE_URL"], confirm: true });
    await tools.find((t) => t.name === "agent_list")?.handler({ stack: "shop" });
    await tools
      .find((t) => t.name === "agent_sessions")
      ?.handler({ resource: "bot", sessionId: "sess-1" });
    await tools.find((t) => t.name === "agent_sessions")?.handler({ resource: "bot" });
    // resource_list answers in-process now (#887), so it is not in the child calls above.
    expect(seen).toEqual([
      { args: ["doctor", "--json"], cwd: fixture.projectDir },
      { args: ["status", "--json"], cwd: undefined },
      { args: ["down", "--json", "--dry-run"], cwd: undefined },
      { args: ["restart", "api", "--json", "--wait=60"], cwd: undefined },
      { args: ["run", "api", "--json", "--", "printenv", "DATABASE_URL"], cwd: undefined },
      { args: ["resources", "--type=agent", "--json", "--stack=shop"], cwd: undefined },
      { args: ["agent", "sessions", "bot", "--session-id=sess-1", "--json"], cwd: undefined },
      { args: ["agent", "sessions", "bot", "--json"], cwd: undefined },
    ]);
    await expect(
      tools.find((t) => t.name === "doctor")?.handler({ projectPath: "relative" }),
    ).rejects.toThrow("projectPath must be an absolute path");
    await expect(tools.find((t) => t.name === "resource_restart")?.handler({})).rejects.toThrow(
      "resource is required",
    );
    await expect(tools.find((t) => t.name === "agent_sessions")?.handler({})).rejects.toThrow(
      "resource is required",
    );
    expect(tools.find((t) => t.name === "agent_sessions")?.inputSchema).toMatchObject({
      required: ["resource"],
    });
  });

  it.each(["_sess_1", "-sess", "ABC_123", "s".repeat(128)])(
    "forwards valid agent session IDs %s unchanged",
    async (sessionId) => {
      const { tools, seen } = recordingTools('{"schemaVersion":1,"data":[],"errors":[]}');
      const tool = tools.find((t) => t.name === "agent_sessions");
      await tool?.handler({ resource: "bot", sessionId });
      expect(seen).toEqual([
        {
          args: ["agent", "sessions", "bot", `--session-id=${sessionId}`, "--json"],
          cwd: undefined,
        },
      ]);
    },
  );

  it.each(["sess.123", "", "a/b", "a b", "s".repeat(129), 123])(
    "rejects invalid agent session IDs %j before spawning the CLI",
    async (sessionId) => {
      const { tools, seen } = recordingTools("");
      const tool = tools.find((t) => t.name === "agent_sessions");
      await expect(tool?.handler({ resource: "bot", sessionId })).rejects.toThrow(
        /Invalid session id/,
      );
      expect(seen).toEqual([]);
    },
  );

  it("advertises the agent session ID constraint without requiring it", () => {
    const tool = createFliskTools().find((t) => t.name === "agent_sessions");
    expect(tool?.inputSchema).toMatchObject({
      required: ["resource"],
      properties: { sessionId: { pattern: "^[A-Za-z0-9_-]{1,128}$", maxLength: 128 } },
    });
  });

  it("forwards problemsOnly and noPing flags to doctor command", async () => {
    const seen: { args: string[]; cwd?: string }[] = [];
    const tools = createFliskTools(async (args, options) => {
      seen.push({ args, cwd: options?.cwd });
      return { exitCode: 0, stdout: '{"schemaVersion":1,"data":[],"errors":[]}', stderr: "" };
    });
    await tools
      .find((t) => t.name === "doctor")
      ?.handler({ projectPath: fixture.projectDir, problemsOnly: true, noPing: true });
    expect(seen).toEqual([
      { args: ["doctor", "--json", "--problems-only", "--no-ping"], cwd: fixture.projectDir },
    ]);
  });

  it("sets isError true for doctor when CLI exits non-zero or data.ready is false, preserving payload", async () => {
    const failingEnvelope = {
      schemaVersion: 1,
      data: {
        ready: false,
        inProject: false,
        checks: [
          { name: "Docker File Sharing", didPass: false, message: "not shared", durationMs: 5 },
          { name: "Disk Space", didPass: false, message: "low disk", durationMs: 2 },
          { name: "Colima Disk", didPass: false, message: "full", durationMs: 1 },
        ],
        summary: { passed: 15, skipped: 1, failed: 3 },
      },
      errors: [],
    };
    const { tools } = recordingTools(JSON.stringify(failingEnvelope), { exitCode: 1 });
    const doctor = tools.find((t) => t.name === "doctor");
    const handlerResult = await doctor?.handler({
      projectPath: fixture.projectDir,
      problemsOnly: true,
    });
    expect(handlerResult?.isError).toBe(true);
    expect((handlerResult?.data as typeof failingEnvelope | undefined)?.data.ready).toBe(false);
    expect(handlerResult?.data).toEqual(failingEnvelope);

    const server = createMcpServer(tools, { name: "flisk", version: "1.0.0" });
    const raw = await server.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "doctor",
          arguments: { projectPath: fixture.projectDir, problemsOnly: true },
        },
      }),
    );
    const rpcResult = (
      JSON.parse(raw as string) as {
        result: {
          isError: boolean;
          structuredContent: typeof failingEnvelope;
          content: Array<{ text: string }>;
        };
      }
    ).result;
    expect(rpcResult.isError).toBe(true);
    expect(rpcResult.structuredContent.data.ready).toBe(false);
    expect(rpcResult.structuredContent).toEqual(failingEnvelope);
    expect(JSON.parse(rpcResult.content[0].text)).toEqual(failingEnvelope);
  });

  it("keeps isError false for doctor when CLI exits 0 and data.ready is true", async () => {
    const healthyEnvelope = {
      schemaVersion: 1,
      data: {
        ready: true,
        inProject: true,
        checks: [
          { name: "Container Runtime", didPass: true, message: "Docker running", durationMs: 4 },
        ],
      },
      errors: [],
    };
    const { tools } = recordingTools(JSON.stringify(healthyEnvelope), { exitCode: 0 });
    const result = await tools
      .find((t) => t.name === "doctor")
      ?.handler({ projectPath: fixture.projectDir });
    expect(result?.isError).toBe(false);
    expect((result?.data as typeof healthyEnvelope | undefined)?.data.ready).toBe(true);
    expect(result?.data).toEqual(healthyEnvelope);
  });

  it("sets isError true when doctor exits non-zero even without data.ready false", async () => {
    const envelope = { schemaVersion: 1, data: { inProject: false, checks: [] }, errors: [] };
    const { tools } = recordingTools(JSON.stringify(envelope), { exitCode: 2 });
    const result = await tools
      .find((t) => t.name === "doctor")
      ?.handler({ projectPath: fixture.projectDir });
    expect(result?.isError).toBe(true);
    expect(result?.data).toEqual(envelope);
  });

  it("sets isError true when doctor reports data.ready false even with exit code 0", async () => {
    const envelope = {
      schemaVersion: 1,
      data: { ready: false, inProject: false, checks: [] },
      errors: [],
    };
    const { tools } = recordingTools(JSON.stringify(envelope), { exitCode: 0 });
    const result = await tools
      .find((t) => t.name === "doctor")
      ?.handler({ projectPath: fixture.projectDir });
    expect(result?.isError).toBe(true);
    expect((result?.data as typeof envelope | undefined)?.data.ready).toBe(false);
    expect(result?.data).toEqual(envelope);
  });

  it("documents target and transitive sidecarOf scope on resource_restart", () => {
    const tools = createFliskTools(async () => ({ exitCode: 0, stdout: "", stderr: "" }));
    const desc = tools.find((t) => t.name === "resource_restart")?.description ?? "";
    expect(desc).toContain("sidecarOf");
    expect(desc).not.toContain("the other resources are not touched");
  });

  it("forwards rebuild to flisk restart --rebuild for resource_restart", async () => {
    const seen: string[][] = [];
    const tools = createFliskTools(async (args) => {
      seen.push(args);
      return { exitCode: 0, stdout: '{"schemaVersion":1,"data":{},"errors":[]}', stderr: "" };
    });
    await tools
      .find((t) => t.name === "resource_restart")
      ?.handler({ resource: "api", rebuild: true });
    await tools
      .find((t) => t.name === "resource_restart")
      ?.handler({ resource: "api", rebuild: false });
    await tools.find((t) => t.name === "resource_restart")?.handler({ resource: "api" });
    expect(seen).toEqual([
      ["restart", "api", "--json", "--wait=60", "--rebuild"],
      ["restart", "api", "--json", "--wait=60"],
      ["restart", "api", "--json", "--wait=60"],
    ]);
    await expect(
      tools
        .find((t) => t.name === "resource_restart")
        ?.handler({ resource: "api", rebuild: "yes" }),
    ).rejects.toThrow("rebuild must be a boolean");
  });

  it("extends the CLI subprocess timeout for resource_restart beyond stopGracePeriod", async () => {
    const tempProject = mkdtempSync(pathJoin(tmpdir(), "flisk-mcp-restart-timeout-"));
    try {
      mkdirSync(pathJoin(tempProject, ".flisk"), { recursive: true });
      mkdirSync(pathJoin(tempProject, "services", "worker"), { recursive: true });
      writeFileSync(
        pathJoin(tempProject, ".flisk", "project.json"),
        JSON.stringify({ project: { name: "timeout-test" } }),
      );
      writeFileSync(
        pathJoin(tempProject, "services", "worker", "service.json"),
        JSON.stringify({
          appName: "worker",
          appType: "worker",
          stack: "main",
          container: { stopGracePeriod: "3m" },
        }),
      );
      const { seen, tools } = recordingTools('{"schemaVersion":1,"data":{},"errors":[]}');
      await tools
        .find((t) => t.name === "resource_restart")
        ?.handler({ projectPath: tempProject, resource: "worker" });
      expect(seen).toEqual([
        {
          args: ["restart", "worker", "--json", "--wait=60"],
          cwd: tempProject,
          timeoutMs: 310_000,
        },
      ]);
    } finally {
      rmSync(tempProject, { recursive: true, force: true });
    }
  });

  it("accounts for sequential sidecarOf restarts in the resource_restart MCP timeout", async () => {
    const tempProject = mkdtempSync(pathJoin(tmpdir(), "flisk-mcp-sidecar-timeout-"));
    try {
      mkdirSync(pathJoin(tempProject, ".flisk"), { recursive: true });
      mkdirSync(pathJoin(tempProject, "services", "tubehaus"), { recursive: true });
      mkdirSync(pathJoin(tempProject, "services", "bgutil"), { recursive: true });
      mkdirSync(pathJoin(tempProject, "services", "bgutil-helper"), { recursive: true });
      writeFileSync(
        pathJoin(tempProject, ".flisk", "project.json"),
        JSON.stringify({ project: { name: "sidecar-timeout" } }),
      );
      writeFileSync(
        pathJoin(tempProject, "services", "tubehaus", "service.json"),
        JSON.stringify({ appName: "tubehaus", appType: "bring-your-own", stack: "tube" }),
      );
      writeFileSync(
        pathJoin(tempProject, "services", "bgutil", "service.json"),
        JSON.stringify({
          appName: "bgutil",
          appType: "bring-your-own",
          stack: "tube",
          sidecarOf: "tubehaus",
        }),
      );
      writeFileSync(
        pathJoin(tempProject, "services", "bgutil-helper", "service.json"),
        JSON.stringify({
          appName: "bgutil-helper",
          appType: "bring-your-own",
          stack: "tube",
          sidecarOf: "bgutil",
          container: { stopGracePeriod: "2m" },
        }),
      );
      const { seen, tools } = recordingTools('{"schemaVersion":1,"data":{},"errors":[]}');
      await tools
        .find((t) => t.name === "resource_restart")
        ?.handler({ projectPath: tempProject, resource: "tubehaus" });
      expect(seen).toEqual([
        {
          args: ["restart", "tubehaus", "--json", "--wait=60"],
          cwd: tempProject,
          timeoutMs: 490_000,
        },
      ]);
    } finally {
      rmSync(tempProject, { recursive: true, force: true });
    }
  });

  it("rejects invalid tool arguments before running the CLI", async () => {
    const tools = createFliskTools(async () => ({ exitCode: 0, stdout: "", stderr: "" }));
    await expect(
      tools.find((t) => t.name === "resource_restart")?.handler({ resource: "-x" }),
    ).rejects.toThrow("resource must be a name");
    await expect(
      tools.find((t) => t.name === "agent_list")?.handler({ stack: "a b" }),
    ).rejects.toThrow("stack must be a name");
    await expect(
      tools.find((t) => t.name === "doctor")?.handler({ noPing: "yes" }),
    ).rejects.toThrow("noPing must be a boolean");
    await expect(
      tools.find((t) => t.name === "status")?.handler({ projectPath: 42 }),
    ).rejects.toThrow("projectPath must be an absolute path");
  });

  it("runs the up handler through the injected dependencies", async () => {
    const { deps } = fakeUp({ logs: ['{"schemaVersion":1,"data":{"ok":true},"errors":[]}'] });
    const tools = createFliskTools(async () => ({ exitCode: 0, stdout: "", stderr: "" }), deps);
    const result = await tools.find((t) => t.name === "up")?.handler({ waitSeconds: 0 });
    expect(result?.isError).toBe(false);
  });

  it("routes the read-only tools to their --json commands and project directory", async () => {
    const { seen, tools } = recordingTools('{"schemaVersion":1,"data":{},"errors":[]}');
    const call = (name: string, args: Record<string, unknown>) =>
      tools.find((t) => t.name === name)?.handler(args);
    await call("stack_list", { projectPath: fixture.projectDir });
    await call("stack_list", { services: true, verbose: true });
    await call("project_info", {});
    await call("network_list", { stack: "shop" });
    await call("network_list", {});
    await call("config_verify", { projectPath: fixture.projectDir });
    await call("config_explain", { file: ".flisk/.flisk-out/Tiltfile" });
    await call("config_explain", { file: "/work/erp/services/shop/api/service.json" });
    await call("runtime_check", {});
    // stack_list answers in-process now (#887), so it is not in the child calls above; the other read-only tools
    // still run their --json command.
    expect(seen).toEqual([
      { args: ["projects", "--json"], cwd: undefined },
      { args: ["networks", "--json", "--stack=shop"], cwd: undefined },
      { args: ["networks", "--json"], cwd: undefined },
      { args: ["config", "verify", "--json"], cwd: fixture.projectDir },
      { args: ["config", "explain", ".flisk/.flisk-out/Tiltfile", "--json"], cwd: undefined },
      {
        args: ["config", "explain", "/work/erp/services/shop/api/service.json", "--json"],
        cwd: undefined,
      },
      { args: ["runtime", "--check-assets", "--json"], cwd: undefined },
    ]);
    expect(tools.find((t) => t.name === "config_explain")?.inputSchema).toMatchObject({
      required: ["file"],
    });
  });

  it("passes config_verify diffFiles as repeatable --diff options", async () => {
    const { seen, tools } = recordingTools(
      '{"schemaVersion":1,"data":{"valid":false,"errors":[],"diffs":[]},"errors":[]}',
    );
    const tool = tools.find((t) => t.name === "config_verify");

    await tool?.handler({ diffFiles: [".flisk/.flisk-out/Tiltfile", "spec.master"] });

    expect(seen).toEqual([
      {
        args: [
          "config",
          "verify",
          "--json",
          "--diff=.flisk/.flisk-out/Tiltfile",
          "--diff=spec.master",
        ],
        cwd: undefined,
      },
    ]);
    await expect(tool?.handler({ diffFiles: "Tiltfile" })).rejects.toThrow(
      "diffFiles must be an array of paths",
    );
    await expect(tool?.handler({ diffFiles: ["-bad"] })).rejects.toThrow(
      'diffFiles must be a non-empty path that does not start with "-"',
    );
  });

  it("gives config_verify a short text summary, leaving the full report in structured data", async () => {
    const bigDiff = Array.from({ length: 500 }, (_, i) => `+line ${i}`).join("\n");
    const file = ".flisk/.flisk-out/Tiltfile";
    const report = {
      valid: false,
      errors: [`Missing file: ${file} (run 'flisk config regenerate')`],
      diffs: [{ file, state: "missing", linesAdded: 500, linesRemoved: 0, diff: bigDiff }],
      diffLineLimit: 200,
      state: "generated",
    };
    const { tools } = recordingTools(
      JSON.stringify({ schemaVersion: 1, data: report, errors: [] }),
    );

    const result = await tools.find((t) => t.name === "config_verify")?.handler({});

    expect(result?.text).toContain("config verify:");
    expect(result?.text).toContain("1 missing");
    expect(result?.text).toContain(`Missing file: ${file}`);
    expect(result?.text?.length).toBeLessThan(500);
    expect(result?.text).not.toContain("+line 499");
    // The JSON is sent once as structuredContent, with every path and the diff still present.
    expect(result?.data).toMatchObject({ data: report });
  });

  it("rejects invalid read-only tool arguments before running the CLI", async () => {
    const { seen, tools } = recordingTools("");
    const call = (name: string, args: Record<string, unknown>) =>
      tools.find((t) => t.name === name)?.handler(args);
    await expect(call("stack_list", { services: "yes" })).rejects.toThrow(
      "services must be a boolean",
    );
    await expect(call("stack_list", { verbose: 1 })).rejects.toThrow("verbose must be a boolean");
    await expect(call("network_list", { stack: "-s" })).rejects.toThrow("stack must be a name");
    await expect(call("config_explain", {})).rejects.toThrow("file is required");
    await expect(call("config_explain", { file: "--json" })).rejects.toThrow(
      'file must be a non-empty path that does not start with "-"',
    );
    await expect(call("config_explain", { file: 42 })).rejects.toThrow("file must be a non-empty");
    await expect(call("project_info", { projectPath: "relative" })).rejects.toThrow(
      "projectPath must be an absolute path",
    );
    expect(seen).toEqual([]);
  });
});
