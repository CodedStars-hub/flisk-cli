// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { resolveToolPolicy } from "../policy.js";
import { createMcpServer } from "../server.js";
import { createFliskTools } from "../tools.js";

interface EnvelopeError {
  code: string;
  message: string;
  suggestions: string[];
}

interface ToolCallResult {
  isError: boolean;
  content: Array<{ text: string }>;
  structuredContent?: { schemaVersion: number; data: unknown; errors: EnvelopeError[] };
}

/** Calls a tool over the real JSON-RPC path and counts how often the CLI runner is reached. */
function setup(policyFor?: (tools: ReturnType<typeof createFliskTools>) => unknown) {
  let runs = 0;
  const tools = createFliskTools(async () => {
    runs += 1;
    return { exitCode: 0, stdout: "", stderr: "" };
  });
  const policy = policyFor?.(tools) as Parameters<typeof createMcpServer>[2];
  const server = createMcpServer(tools, { name: "flisk", version: "1.0.0" }, policy);
  const call = async (name: string, args: Record<string, unknown>): Promise<ToolCallResult> => {
    const line = await server.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    );
    return (JSON.parse(line ?? "null") as { result: ToolCallResult }).result;
  };
  return { call, runs: () => runs };
}

/** The envelope every isError result must carry, checked for one error with a stable code. */
function expectEnvelope(result: ToolCallResult, code: string, message: string): EnvelopeError {
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({ schemaVersion: 1, data: null });
  const [error] = result.structuredContent?.errors ?? [];
  expect(error).toMatchObject({ code, message: expect.stringContaining(message) });
  expect(Array.isArray(error?.suggestions)).toBe(true);
  expect(result.content[0]?.text).toContain(message);
  return error as EnvelopeError;
}

describe("MCP argument errors carry the --json envelope", () => {
  it("resource_list with a nonexistent projectPath", async () => {
    const { call, runs } = setup();
    const missing = "/nonexistent-flisk-186/nope";
    const result = await call("resource_list", { projectPath: missing });
    const error = expectEnvelope(result, "COMMAND_FAILED", "projectPath does not exist");
    expect(error.message).toContain(missing);
    expect(error.suggestions.length).toBeGreaterThan(0);
    expect(runs()).toBe(0);
  });

  it("up with a negative waitSeconds", async () => {
    const { call, runs } = setup();
    const result = await call("up", { waitSeconds: -1 });
    expectEnvelope(
      result,
      "COMMAND_FAILED",
      "waitSeconds must be a number of seconds from 0 to 60",
    );
    expect(runs()).toBe(0);
  });

  it("config_explain without a file", async () => {
    const { call, runs } = setup();
    const result = await call("config_explain", {});
    expectEnvelope(result, "COMMAND_FAILED", "file is required");
    expect(runs()).toBe(0);
  });

  it("tool_add with a tool the catalog does not know", async () => {
    const { call, runs } = setup();
    const result = await call("tool_add", { tool: "redis", dryRun: true });
    expectEnvelope(result, "COMMAND_FAILED", 'Flisk does not know the tool "redis"');
    expect(runs()).toBe(0);
  });

  it("logs with a fractional tail, naming the MCP argument", async () => {
    const { call, runs } = setup();
    const result = await call("logs", { tail: 1.5 });
    const error = expectEnvelope(result, "USAGE", "tail must be an integer from 1 to 10000");
    expect(error.message).not.toContain("--tail");
    expect(runs()).toBe(0);
  });

  it("logs with a tail above the 10000 maximum keeps the USAGE code and names the argument", async () => {
    const { call, runs } = setup();
    const result = await call("logs", { tail: 10001 });
    const error = expectEnvelope(result, "USAGE", "tail must be an integer from 1 to 10000");
    expect(error.message).not.toContain("--tail");
    expect(runs()).toBe(0);
  });

  it("an unknown argument returns the envelope with USAGE before the tool runs", async () => {
    const { call, runs } = setup();
    const result = await call("resource_list", { bogusArgument: true });
    expectEnvelope(result, "USAGE", "bogusArgument");
    expect(runs()).toBe(0);
  });

  it("a policy refusal returns the envelope with REFUSED before the tool runs", async () => {
    const { call, runs } = setup((tools) => resolveToolPolicy(tools, { readOnly: true }, {}));
    const result = await call("up", {});
    expectEnvelope(result, "REFUSED", "read-only");
    expect(result.structuredContent?.errors[0]?.suggestions).toEqual([]);
    expect(runs()).toBe(0);
  });
});
