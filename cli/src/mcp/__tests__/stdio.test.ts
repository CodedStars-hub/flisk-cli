// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { serveMcpStdio } from "../../commands/mcp.js";
import { createMcpServer, type McpTool } from "../server.js";

const cliBin = fileURLToPath(new URL("../../../bin/flisk.js", import.meta.url));

interface InitializeResponse {
  jsonrpc: string;
  id: number;
  result: {
    capabilities: { tools: { listChanged: boolean } };
    serverInfo: { name: string; version: string };
  };
}

describe("flisk mcp over stdio", () => {
  let child: ChildProcessWithoutNullStreams | undefined;

  afterEach(() => {
    if (child?.exitCode === null && child.signalCode === null) child.kill();
    child = undefined;
  });

  it("answers initialize from the built CLI with the same request id", async () => {
    const spawned = spawn(process.execPath, [cliBin, "mcp"], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    child = spawned;

    let stderr = "";
    spawned.stderr.setEncoding("utf8");
    spawned.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    const response = new Promise<InitializeResponse>((resolve, reject) => {
      const lines = createInterface({ input: spawned.stdout });
      // The full suite runs many CLI-spawning tests in parallel, so this budget is deliberately above vitest's
      // single-test timing. A passing run answers in well under a second.
      const timeout = setTimeout(() => {
        lines.close();
        reject(new Error(`timed out waiting for initialize response; stderr: ${stderr}`));
      }, 15_000);

      spawned.once("error", (error) => {
        clearTimeout(timeout);
        lines.close();
        reject(error);
      });
      spawned.once("exit", (code, signal) => {
        clearTimeout(timeout);
        lines.close();
        reject(
          new Error(`flisk mcp exited before initialize: ${code ?? signal}; stderr: ${stderr}`),
        );
      });
      lines.on("line", (line) => {
        // stdout carries only JSON-RPC messages; anything else is a protocol violation worth naming.
        let message: InitializeResponse;
        try {
          message = JSON.parse(line) as InitializeResponse;
        } catch {
          clearTimeout(timeout);
          lines.close();
          reject(new Error(`flisk mcp wrote non-JSON to stdout: ${line}; stderr: ${stderr}`));
          return;
        }
        if (message.id !== 1046) return;
        clearTimeout(timeout);
        lines.close();
        resolve(message);
      });
    });

    spawned.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1046,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "smoke-test", version: "1.0.0" },
        },
      })}\n`,
    );

    await expect(response).resolves.toMatchObject({
      jsonrpc: "2.0",
      id: 1046,
      result: {
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "flisk" },
      },
    });
  });

  it("serializes pipelined requests in arrival order while keeping cancellation immediate (#1208)", async () => {
    let created = false;
    const order: string[] = [];
    const tools: McpTool[] = [
      {
        name: "create_thing",
        description: "slow mutating call",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        handler: async () => {
          order.push("create:start");
          await new Promise((resolve) => setTimeout(resolve, 30));
          created = true;
          order.push("create:end");
          return { data: { created: true }, isError: false };
        },
      },
      {
        name: "list_things",
        description: "fast read call",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        handler: async () => {
          order.push("list:start");
          const result = { data: { created }, isError: false };
          order.push("list:end");
          return result;
        },
      },
    ];
    const server = createMcpServer(tools, { name: "flisk", version: "1.0.0" });
    const input = new PassThrough();
    const output = new PassThrough();
    let stdout = "";
    output.setEncoding("utf8");
    output.on("data", (chunk: string) => {
      stdout += chunk;
    });

    const done = serveMcpStdio(server, input, output);
    const gotTwo = new Promise<void>((resolve) => {
      output.on("data", () => {
        if (stdout.trim().split("\n").length >= 2) resolve();
      });
    });

    input.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create_thing", arguments: {} } })}\n${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_things", arguments: {} } })}\n`,
    );
    await gotTwo;
    input.end();
    await done;

    expect(order).toEqual(["create:start", "create:end", "list:start", "list:end"]);
    const replies = stdout
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as { id: number; result: { structuredContent: { created: boolean } } },
      );
    expect(replies.map((r) => r.id)).toEqual([1, 2]);
    expect(replies[1]?.result.structuredContent.created).toBe(true);
  });

  it("still delivers notifications/cancelled immediately while a slow request is running", async () => {
    let aborted = false;
    const tools: McpTool[] = [
      {
        name: "slow_op",
        description: "hangs until aborted",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        handler: (_args, signal) =>
          new Promise((_resolve, reject) => {
            signal?.addEventListener("abort", () => {
              aborted = true;
              reject(new Error("aborted"));
            });
          }),
      },
    ];
    const server = createMcpServer(tools, { name: "flisk", version: "1.0.0" });
    const input = new PassThrough();
    const output = new PassThrough();

    const done = serveMcpStdio(server, input, output);
    input.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "slow_op", arguments: {} } })}\n`,
    );
    await new Promise((resolve) => setTimeout(resolve, 15));
    input.write(
      `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 9 } })}\n`,
    );
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(aborted).toBe(true);
    input.end();
    await done;
  });

  it("does not run a request that was cancelled while it waited its turn", async () => {
    const ran: unknown[] = [];
    let release = () => {};
    const tools: McpTool[] = [
      {
        name: "write_thing",
        description: "records each call; the first one waits",
        inputSchema: { type: "object", properties: {}, additionalProperties: true },
        handler: async (args) => {
          ran.push(args.n);
          if (args.n === 1) await new Promise<void>((resolve) => (release = resolve));
          return { data: {}, isError: false };
        },
      },
    ];
    const server = createMcpServer(tools, { name: "flisk", version: "1.0.0" });
    const input = new PassThrough();
    const output = new PassThrough();
    let stdout = "";
    output.setEncoding("utf8");
    output.on("data", (chunk: string) => {
      stdout += chunk;
    });
    const call = (id: number) =>
      `${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "write_thing", arguments: { n: id } } })}\n`;

    const done = serveMcpStdio(server, input, output);
    input.write(call(1) + call(2));
    input.write(
      `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 2 } })}\n`,
    );
    input.write(call(3));
    await new Promise((resolve) => setTimeout(resolve, 15));
    release();
    await new Promise((resolve) => setTimeout(resolve, 30));
    input.end();
    await done;

    expect(ran).toEqual([1, 3]);
    const ids = stdout
      .trim()
      .split("\n")
      .map((line) => (JSON.parse(line) as { id: number }).id);
    expect(ids).toEqual([1, 3]);
  });
});
