// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { createInterface } from "node:readline";
import { Command } from "commander";
import { resolveToolPolicy, toolsSkippedByReadOnly } from "../mcp/policy.js";
import { createMcpServer, type McpServer } from "../mcp/server.js";
import { createFliskTools } from "../mcp/tools.js";
import { getPackageVersion } from "../utils/paths.js";
import { createMcpCheckCommand } from "./mcp-check.js";

function isCancellationLine(line: string): boolean {
  try {
    const parsed = JSON.parse(line) as { jsonrpc?: unknown; method?: unknown } | null;
    return parsed?.jsonrpc === "2.0" && parsed?.method === "notifications/cancelled";
  } catch {
    return false;
  }
}

/**
 * Read newline-delimited JSON-RPC messages from `input` and write responses to `output`. Regular requests are
 * serialized in arrival order so pipelined mutating calls (e.g. `resource_create` followed by `agent_list`) never
 * race, while `notifications/cancelled` runs immediately to abort in-flight work.
 */
export async function serveMcpStdio(
  server: McpServer,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): Promise<void> {
  const lines = createInterface({ input });
  const pending = new Set<Promise<void>>();
  let closed = false;
  let queue: Promise<void> = Promise.resolve();

  lines.on("line", (line) => {
    const run = async () => {
      if (closed) return;
      const response = await server.handleLine(line);
      if (response && !closed) output.write(`${response}\n`);
    };
    let task: Promise<void>;
    if (isCancellationLine(line)) {
      task = run();
    } else {
      queue = queue.then(run, run);
      task = queue;
    }
    pending.add(task);
    void task.finally(() => pending.delete(task));
  });

  await new Promise<void>((resolve) => lines.once("close", resolve));
  // stdin closed: nobody will read the replies, so abort in-flight calls (and their child processes) instead of
  // waiting for them to finish or time out.
  closed = true;
  server.close();
  await Promise.allSettled(pending);
}

export const mcpCommand = new Command("mcp")
  .description("Run a Model Context Protocol server over stdio for coding agents")
  // `flisk mcp` with no subcommand is still the stdio server; `flisk mcp check` is the only subcommand.
  .addCommand(createMcpCheckCommand())
  .option(
    "--read-only",
    "List and allow only the tools that change nothing (env FLISK_MCP_READ_ONLY=1)",
  )
  .option(
    "--tools <names>",
    "List and allow only these comma-separated tools (env FLISK_MCP_TOOLS)",
  )
  .addHelpText(
    "after",
    [
      "",
      "The server reads JSON-RPC on stdin and waits for a client, so it prints nothing in a terminal.",
      "Add it to an MCP client instead:",
      '  { "command": "flisk", "args": ["mcp"] }',
      "",
      "Examples:",
      "  flisk mcp                # started by an MCP client",
      "  flisk mcp --read-only    # for a reviewer or CI agent: doctor, status, logs and the other read tools only",
      "  flisk mcp --tools status,logs,doctor",
      "  flisk mcp check tools    # check the MCP resource named tools",
      "",
      "With both --read-only and --tools, only the named tools that change nothing are served. Each named",
      "tool that --read-only removes is reported on stderr (`up is not read-only; skipped because of",
      '--read-only`) and the server still starts. An unknown tool name, or an empty --tools "", is an',
      "error (exit code 1).",
    ].join("\n"),
  )
  .action(async (options: { readOnly?: boolean; tools?: string }) => {
    const tools = createFliskTools();
    const policy = resolveToolPolicy(tools, options);
    // Stdout is the protocol channel, so a named tool that read-only removes is reported on stderr. Without this,
    // `--read-only --tools up,status` served only `status` and said nothing about `up`.
    for (const name of toolsSkippedByReadOnly(tools, options)) {
      process.stderr.write(
        `${name} is not read-only; skipped because of --read-only (or FLISK_MCP_READ_ONLY)\n`,
      );
    }
    const server = createMcpServer(
      tools,
      {
        name: "flisk",
        version: getPackageVersion(),
        icons: [
          { src: "https://mcp.flisk.sh/icon-512.png", mimeType: "image/png", sizes: ["512x512"] },
        ],
      },
      policy,
    );
    // Stdout is the protocol channel. Nothing else may write to it; diagnostics go to stderr.
    await serveMcpStdio(server);
  });
