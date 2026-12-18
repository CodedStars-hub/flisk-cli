import { Command } from "commander";
/** `--timeout` as milliseconds. A value that is not a whole number of seconds from 1 to 600 is a usage error. */
export declare function parseMcpCheckTimeoutMs(value: unknown): number;
export interface McpCheckTarget {
    url: string;
    /** The resource the URL was resolved from, or null when a URL was given. */
    resource: string | null;
}
export declare function resolveMcpCheckTarget(target: string): Promise<McpCheckTarget>;
/**
 * `flisk mcp check`. A factory rather than an exported Command, so the command exists once, under `flisk mcp`, for every
 * reader of the command tree (help, completion, the flag contract).
 */
export declare function createMcpCheckCommand(): Command;
