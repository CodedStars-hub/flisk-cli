import { type MachineEnvelope } from "../../utils/machine-output.js";
import type { McpToolResult } from "../server.js";
/**
 * The project root a read-only tool reads. It walks up from `projectPath` (or the directory the MCP server runs in)
 * exactly as the child's working directory did, so the tool and the CLI find the same project. A missing project is
 * thrown, not printed, so the handler can answer with the CLI's error envelope (#887).
 */
export declare function toolProjectRoot(value: unknown): string;
/**
 * Runs a read-only report in the server process and returns it as a tool result: the same
 * `{schemaVersion, data, errors}` envelope the CLI prints, and the same error envelope it prints on failure, so a
 * caller cannot tell an in-process answer from a child's (#887). Nothing is printed and no child is spawned.
 */
export declare function inProcessResult(build: () => MachineEnvelope<unknown>): McpToolResult;
