import type { McpTool, McpToolPolicy } from "./server.js";
export interface McpPolicyOptions {
    readOnly?: boolean;
    /** Comma-separated tool names (the `--tools` value). */
    tools?: string;
}
/**
 * The tools named in the allowlist that read-only mode removes because they can change something. Read-only and
 * `--tools` intersect, so `--read-only --tools up,status` serves only `status`; `flisk mcp` warns about each name here
 * on stderr instead of dropping it silently. Unknown names are left to `resolveToolPolicy`, which rejects them.
 */
export declare function toolsSkippedByReadOnly(tools: readonly McpTool[], options: McpPolicyOptions, env?: NodeJS.ProcessEnv): string[];
/**
 * Builds the policy for `flisk mcp --read-only` and `--tools a,b`; the environment variables FLISK_MCP_READ_ONLY and
 * FLISK_MCP_TOOLS apply when the flag is absent. Read-only keeps only tools annotated `readOnlyHint`; an allowlist keeps only
 * the named tools; both together keep the read-only tools that are named. Returns null when nothing is restricted. An
 * allowlist with no names (`--tools ""`) or an unknown name is an error.
 */
export declare function resolveToolPolicy(tools: readonly McpTool[], options: McpPolicyOptions, env?: NodeJS.ProcessEnv): McpToolPolicy | null;
