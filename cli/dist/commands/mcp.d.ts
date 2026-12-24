import { Command } from "commander";
import { type McpServer } from "../mcp/server.js";
/**
 * Read newline-delimited JSON-RPC messages from `input` and write responses to `output`. Regular requests are
 * serialized in arrival order so pipelined mutating calls (e.g. `resource_create` followed by `agent_list`) never
 * race, while `notifications/cancelled` runs immediately: it aborts in-flight work and drops a request that is still
 * waiting its turn.
 */
export declare function serveMcpStdio(server: McpServer, input?: NodeJS.ReadableStream, output?: NodeJS.WritableStream): Promise<void>;
export declare const mcpCommand: Command;
