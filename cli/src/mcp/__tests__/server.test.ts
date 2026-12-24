// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { FliskError } from "../../utils/errors.js";
import { resolveToolPolicy, toolsSkippedByReadOnly } from "../policy.js";
import { createMcpServer, type McpTool } from "../server.js";

const echo: McpTool = {
  name: "echo",
  description: "echo",
  inputSchema: { type: "object", properties: {} },
  handler: async (args) => ({ data: { got: args }, isError: false }),
};
const boom: McpTool = {
  ...echo,
  name: "boom",
  handler: async () => Promise.reject(new Error("kaput")),
};
const server = createMcpServer([echo, boom], { name: "flisk", version: "1.0.0" });

interface Response {
  result: unknown;
  error: { code: number; message: string };
}

interface InitializeResult {
  protocolVersion: string;
  capabilities: { tools: { listChanged: boolean } };
  serverInfo: { name: string; version: string };
}

interface ToolsListResult {
  tools: Array<{ name: string; handler?: unknown }>;
}

interface ToolCallResult {
  isError: boolean;
  content: Array<{ text: string }>;
  structuredContent?: unknown;
}

async function call(message: unknown): Promise<Response> {
  const line = await server.handleLine(JSON.stringify(message));
  return (line === null ? null : JSON.parse(line)) as Response;
}

describe("mcp server", () => {
  it("negotiates the protocol version and advertises tools only", async () => {
    const res = await call({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26" },
    });
    const result = res.result as InitializeResult;
    expect(result.protocolVersion).toBe("2025-03-26");
    expect(result.capabilities).toEqual({ tools: { listChanged: false } });
    expect(result.serverInfo).toEqual({ name: "flisk", version: "1.0.0" });
  });
  it("falls back to its newest version for an unknown one", async () => {
    const res = await call({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "1999-01-01" },
    });
    expect((res.result as InitializeResult).protocolVersion).toBe("2025-06-18");
  });
  it("sends no reply to notifications", async () => {
    expect(await call({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
  });
  it("answers ping and lists tools without their handlers", async () => {
    expect((await call({ jsonrpc: "2.0", id: 2, method: "ping" })).result).toEqual({});
    const list = await call({ jsonrpc: "2.0", id: 3, method: "tools/list" });
    const result = list.result as ToolsListResult;
    expect(result.tools.map((t) => t.name)).toEqual(["echo", "boom"]);
    expect(result.tools[0].handler).toBeUndefined();
  });
  it("calls a tool and returns text plus structured content", async () => {
    const res = await call({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "echo", arguments: { a: 1 } },
    });
    const result = res.result as ToolCallResult;
    expect(result.isError).toBe(false);
    expect(result.structuredContent).toEqual({ got: { a: 1 } });
    expect(JSON.parse(result.content[0].text)).toEqual({ got: { a: 1 } });
  });
  it("sends a tool's short text instead of duplicating its structured content", async () => {
    const short = createMcpServer(
      [
        {
          ...echo,
          name: "short",
          handler: async () => ({
            data: { big: "x".repeat(500) },
            text: "short summary",
            isError: false,
          }),
        },
      ],
      { name: "flisk", version: "1.0.0" },
    );
    const res = JSON.parse(
      (await short.handleLine(
        JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "short" } }),
      )) as string,
    ) as Response;
    const result = res.result as ToolCallResult;
    expect(result.content[0].text).toBe("short summary");
    expect(result.structuredContent).toEqual({ big: "x".repeat(500) });
  });
  it("turns a thrown handler error into an error result, not a protocol error", async () => {
    const res = await call({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "boom" },
    });
    expect((res as Partial<Response>).error).toBeUndefined();
    expect(res.result).toMatchObject({ isError: true, content: [{ text: "kaput" }] });
  });
  it("adds a thrown FliskError's suggestions under its message", async () => {
    const hinted = createMcpServer(
      [
        {
          ...echo,
          name: "hinted",
          handler: async () =>
            Promise.reject(new FliskError("name is required", ["Pass a name", "Or omit it"])),
        },
        { ...echo, name: "bare", handler: async () => Promise.reject(new FliskError("no hints")) },
      ],
      { name: "flisk", version: "1.0.0" },
    );
    const callTool = async (name: string): Promise<ToolCallResult> => {
      const line = await hinted.handleLine(
        JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name } }),
      );
      return (JSON.parse(line ?? "null") as { result: ToolCallResult }).result;
    };
    expect(await callTool("hinted")).toMatchObject({
      isError: true,
      content: [{ text: "name is required\n- Pass a name\n- Or omit it" }],
      structuredContent: {
        schemaVersion: 1,
        data: null,
        errors: [
          {
            code: "COMMAND_FAILED",
            message: "name is required",
            suggestions: ["Pass a name", "Or omit it"],
          },
        ],
      },
    });
    expect(await callTool("bare")).toMatchObject({
      isError: true,
      content: [{ text: "no hints" }],
      structuredContent: {
        schemaVersion: 1,
        data: null,
        errors: [{ code: "COMMAND_FAILED", message: "no hints", suggestions: [] }],
      },
    });
  });
  it("rejects an unknown tool, non-object arguments, and unknown methods", async () => {
    expect(
      (await call({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "nope" } })).error
        .code,
    ).toBe(-32602);
    expect(
      (
        await call({
          jsonrpc: "2.0",
          id: 7,
          method: "tools/call",
          params: { name: "echo", arguments: [1] },
        })
      ).error.code,
    ).toBe(-32602);
    expect((await call({ jsonrpc: "2.0", id: 8, method: "resources/list" })).error.code).toBe(
      -32601,
    );
  });
  it("reports malformed input without crashing", async () => {
    expect(JSON.parse((await server.handleLine("{nope")) as string).error.code).toBe(-32700);
    expect(JSON.parse((await server.handleLine("[1]")) as string).error.code).toBe(-32600);
    expect(await server.handleLine("   ")).toBeNull();
    expect((await call({ id: 9, method: "ping" })).error.code).toBe(-32600);
  });
  it("returns no reply for an invalid notification", async () => {
    expect(await call({ method: "ping" })).toBeNull();
  });
  it("falls back to the newest version when initialize has no params", async () => {
    const res = await call({ jsonrpc: "2.0", id: 10, method: "initialize" });
    expect((res.result as InitializeResult).protocolVersion).toBe("2025-06-18");
  });
  it("rejects a non-string tool name", async () => {
    const res = await call({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: 42, arguments: {} },
    });
    expect(res.error.code).toBe(-32602);
    expect(res.error.message).toBe("Unknown tool: 42");
  });
  it("rejects a tools/call with no name instead of naming an undefined tool", async () => {
    for (const params of [{}, { arguments: {} }]) {
      const res = await call({
        jsonrpc: "2.0",
        id: 15,
        method: "tools/call",
        params,
      });
      expect(res.error.code).toBe(-32602);
      expect(res.error.message).toBe("name is required (string)");
    }
    // A numeric name keeps its current message (see the test above).
    const numeric = await call({
      jsonrpc: "2.0",
      id: 16,
      method: "tools/call",
      params: { name: 123, arguments: {} },
    });
    expect(numeric.error.code).toBe(-32602);
    expect(numeric.error.message).toBe("Unknown tool: 123");
  });
  it("stringifies a non-Error handler failure", async () => {
    const odd = createMcpServer(
      [
        {
          ...echo,
          name: "odd",
          handler: async () => {
            throw "plain failure";
          },
        },
      ],
      { name: "flisk", version: "1.0.0" },
    );
    const line = await odd.handleLine(
      JSON.stringify({ jsonrpc: "2.0", id: 12, method: "tools/call", params: { name: "odd" } }),
    );
    const res = JSON.parse(line as string) as Response;
    expect(res.result).toMatchObject({ isError: true, content: [{ text: "plain failure" }] });
  });
  it("calls a tool by a former name but lists only its current name", async () => {
    const renamed = createMcpServer(
      [
        { ...echo, name: "item_list", aliases: ["list_items"] },
        // A tool's own name wins over another tool's former name.
        { ...boom, name: "list_items_v2", aliases: ["item_list"] },
      ],
      { name: "flisk", version: "1.0.0" },
    );
    const send = async (message: unknown): Promise<Response> =>
      JSON.parse((await renamed.handleLine(JSON.stringify(message))) as string) as Response;
    const list = (await send({ jsonrpc: "2.0", id: 13, method: "tools/list" }))
      .result as ToolsListResult;
    expect(list.tools.map((t) => t.name)).toEqual(["item_list", "list_items_v2"]);
    expect(JSON.stringify(list.tools)).not.toContain("aliases");

    for (const name of ["item_list", "list_items"]) {
      const res = await send({
        jsonrpc: "2.0",
        id: 14,
        method: "tools/call",
        params: { name, arguments: { a: 1 } },
      });
      expect(res.result, name).toMatchObject({
        isError: false,
        structuredContent: { got: { a: 1 } },
      });
    }
  });
});

describe("serverInfo icons", () => {
  it("returns the icons it was given, so clients can show them", async () => {
    const icons = [
      { src: "https://mcp.flisk.sh/icon-512.png", mimeType: "image/png", sizes: ["512x512"] },
    ];
    const withIcons = createMcpServer([echo], { name: "flisk", version: "1.0.0", icons });
    const raw = await withIcons.handleLine(
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    );
    expect(JSON.parse(raw ?? "").result.serverInfo.icons).toEqual(icons);
  });
});

describe("tool policy", () => {
  const readTool: McpTool = { ...echo, name: "status", annotations: { readOnlyHint: true } };
  const writeTool: McpTool = {
    ...echo,
    name: "up",
    aliases: ["start_stack"],
    annotations: { readOnlyHint: false },
  };
  const all = [readTool, writeTool];
  const call = async (srv: ReturnType<typeof createMcpServer>, method: string, params: unknown) =>
    JSON.parse(
      (await srv.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }))) ?? "null",
    ) as { result: ToolsListResult & ToolCallResult };

  it("--read-only lists only readOnlyHint tools and refuses the rest, aliases included", async () => {
    const policy = resolveToolPolicy(all, { readOnly: true }, {});
    const srv = createMcpServer(all, { name: "flisk", version: "1" }, policy);
    const list = await call(srv, "tools/list", {});
    expect(list.result.tools.map((t) => t.name)).toEqual(["status"]);
    for (const name of ["up", "start_stack"]) {
      const refusal = await call(srv, "tools/call", { name, arguments: {} });
      expect(refusal.result.isError).toBe(true);
      expect(refusal.result.content[0]?.text).toContain("read-only");
      expect(refusal.result.content[0]?.text).toContain("--read-only");
    }
    const ok = await call(srv, "tools/call", { name: "status", arguments: {} });
    expect(ok.result.isError).toBe(false);
  });

  it("--tools and FLISK_MCP_TOOLS allow only the named tools, aliases included", async () => {
    for (const policy of [
      resolveToolPolicy(all, { tools: "up" }, {}),
      resolveToolPolicy(all, { tools: "start_stack" }, {}),
      resolveToolPolicy(all, {}, { FLISK_MCP_TOOLS: " up " }),
    ]) {
      const srv = createMcpServer(all, { name: "flisk", version: "1" }, policy);
      expect((await call(srv, "tools/list", {})).result.tools.map((t) => t.name)).toEqual(["up"]);
      const byAlias = await call(srv, "tools/call", { name: "start_stack", arguments: {} });
      expect(byAlias.result.isError).toBe(false);
      const refused = await call(srv, "tools/call", { name: "status", arguments: {} });
      expect(refused.result.isError).toBe(true);
      expect(refused.result.content[0]?.text).toContain("--tools");
    }
  });

  it("FLISK_MCP_READ_ONLY=1 turns read-only on, the flag wins over the env, and read-only intersects --tools", async () => {
    const env = resolveToolPolicy(all, {}, { FLISK_MCP_READ_ONLY: "1" });
    expect(env?.isAllowed(writeTool)).toBe(false);
    expect(resolveToolPolicy(all, { readOnly: false }, { FLISK_MCP_READ_ONLY: "1" })).toBeNull();
    const both = resolveToolPolicy(all, { readOnly: true, tools: "up,status" }, {});
    expect(both?.isAllowed(readTool)).toBe(true);
    expect(both?.isAllowed(writeTool)).toBe(false);
  });

  it("names each allowlisted tool that read-only removes, from flags or the environment", () => {
    expect(toolsSkippedByReadOnly(all, { readOnly: true, tools: "up,status" }, {})).toEqual(["up"]);
    expect(
      toolsSkippedByReadOnly(all, { readOnly: true, tools: "start_stack,status" }, {}),
    ).toEqual(["start_stack"]);
    expect(
      toolsSkippedByReadOnly(all, {}, { FLISK_MCP_READ_ONLY: "1", FLISK_MCP_TOOLS: "status, up" }),
    ).toEqual(["up"]);
    // Nothing is removed by the intersection without read-only, without an allowlist, or when every name is read-only.
    expect(toolsSkippedByReadOnly(all, { tools: "up,status" }, {})).toEqual([]);
    expect(toolsSkippedByReadOnly(all, { readOnly: true }, {})).toEqual([]);
    expect(toolsSkippedByReadOnly(all, { readOnly: true, tools: "status" }, {})).toEqual([]);
    expect(
      toolsSkippedByReadOnly(all, { readOnly: false, tools: "up" }, { FLISK_MCP_READ_ONLY: "1" }),
    ).toEqual([]);
  });

  it("rejects an empty allowlist from --tools or FLISK_MCP_TOOLS instead of serving every tool", () => {
    for (const tools of ["", " ", ",", " , "]) {
      expect(() => resolveToolPolicy(all, { tools }, {})).toThrow(
        "--tools is empty: name at least one MCP tool",
      );
      expect(() => resolveToolPolicy(all, { readOnly: true, tools }, {})).toThrow(
        "--tools is empty",
      );
      expect(() => resolveToolPolicy(all, {}, { FLISK_MCP_TOOLS: tools })).toThrow(
        "FLISK_MCP_TOOLS is empty: name at least one MCP tool",
      );
    }
    // The flag still wins over the environment, so a named --tools works with an empty FLISK_MCP_TOOLS.
    const named = resolveToolPolicy(all, { tools: "status" }, { FLISK_MCP_TOOLS: "" });
    expect(named?.isAllowed(readTool)).toBe(true);
    expect(named?.isAllowed(writeTool)).toBe(false);
  });

  it("rejects an unknown tool name in the allowlist and restricts nothing by default", () => {
    expect(() => resolveToolPolicy(all, { tools: "nope" }, {})).toThrow(
      "Unknown MCP tool in the allowlist: nope",
    );
    expect(resolveToolPolicy(all, {}, {})).toBeNull();
    const srv = createMcpServer(all, { name: "flisk", version: "1" }, null);
    expect(srv).toBeDefined();
  });
});

describe("mcp server unknown arguments", () => {
  const strict: McpTool = {
    name: "logs",
    description: "logs",
    inputSchema: {
      type: "object",
      properties: { services: { type: "array" }, tail: { type: "integer" } },
      additionalProperties: false,
    },
    handler: async (args) => ({ data: { got: args }, isError: false }),
  };
  const strictServer = createMcpServer([strict], { name: "flisk", version: "1.0.0" });
  async function callStrict(args: unknown): Promise<ToolCallResult> {
    const line = await strictServer.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "logs", arguments: args },
      }),
    );
    return (JSON.parse(line as string) as { result: ToolCallResult }).result;
  }

  it("refuses an undeclared argument, names it, lists the accepted ones and suggests services", async () => {
    const result = await callStrict({ resource: "agent" });
    expect(result.isError).toBe(true);
    const text = result.content[0]?.text ?? "";
    expect(text).toContain("Unknown argument: resource");
    expect(text).toContain("Accepted arguments: services, tail");
    expect(text).toContain('Did you mean "services" instead of "resource"?');
  });
  it("suggests the close match for a misspelt name and says nothing when none is close", async () => {
    expect((await callStrict({ service: "a" })).content[0]?.text).toContain('"services"');
    expect((await callStrict({ tial: 5 })).content[0]?.text).toContain('"tail"');
    expect((await callStrict({ bogus: 1 })).content[0]?.text).not.toContain("Did you mean");
  });
  it("still runs a call whose arguments are all declared", async () => {
    const result = await callStrict({ services: ["agent"], tail: 5 });
    expect(result.isError).toBe(false);
    expect(result.structuredContent).toEqual({ got: { services: ["agent"], tail: 5 } });
  });
  it("leaves a schema that does not forbid extra properties alone", async () => {
    const res = await call({
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: { name: "echo", arguments: { anything: 1 } },
    });
    expect((res.result as ToolCallResult).isError).toBe(false);
  });
});

describe("mcp server cancellation", () => {
  it("aborts the signal of an in-flight call when the client sends notifications/cancelled", async () => {
    let seen: AbortSignal | undefined;
    const slow: McpTool = {
      ...echo,
      name: "slow",
      handler: (_args, signal) => {
        seen = signal;
        return new Promise(() => {});
      },
    };
    const cancelServer = createMcpServer([slow], { name: "flisk", version: "1.0.0" });
    void cancelServer.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "slow", arguments: {} },
      }),
    );
    const reply = await cancelServer.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: 7 },
      }),
    );
    expect(reply).toBeNull();
    expect(seen?.aborted).toBe(true);
  });

  it("aborts every in-flight call when the client closes stdin (close)", async () => {
    const signals: AbortSignal[] = [];
    const slow: McpTool = {
      ...echo,
      name: "slow",
      handler: (_args, signal) => {
        if (signal) signals.push(signal);
        // Like a real tool: it stops when its signal aborts.
        return new Promise((_resolve, reject) =>
          signal?.addEventListener("abort", () => reject(new Error("aborted"))),
        );
      },
    };
    const closeServer = createMcpServer([slow], { name: "flisk", version: "1.0.0" });
    const first = closeServer.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "slow", arguments: {} },
      }),
    );
    const second = closeServer.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "slow", arguments: {} },
      }),
    );
    await new Promise((resolve) => setImmediate(resolve));
    closeServer.close();
    expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
    // The aborted calls send no reply: stdout is the protocol channel and nobody is reading it any more.
    expect(await first).toBeNull();
    expect(await second).toBeNull();
  });

  it("keeps a numeric id and a string id apart, and a repeated id does not overwrite the first call", async () => {
    const signals: Record<string, AbortSignal> = {};
    const slow: McpTool = {
      ...echo,
      name: "slow",
      handler: (args, signal) => {
        if (signal) signals[String(args.tag)] = signal;
        return new Promise(() => {});
      },
    };
    const idServer = createMcpServer([slow], { name: "flisk", version: "1.0.0" });
    const call = (id: number | string, tag: string) =>
      idServer.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: { name: "slow", arguments: { tag } },
        }),
      );
    void call(1, "numeric");
    void call("1", "string");
    void call(5, "first");
    void call(5, "second");
    await new Promise((resolve) => setImmediate(resolve));
    await idServer.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: "1" },
      }),
    );
    expect(signals.string?.aborted).toBe(true);
    expect(signals.numeric?.aborted).toBe(false);
    await idServer.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: 5 },
      }),
    );
    expect(signals.first?.aborted).toBe(true);
    expect(signals.second?.aborted).toBe(true);
  });
});
