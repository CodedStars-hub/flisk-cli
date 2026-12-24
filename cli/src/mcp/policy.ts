// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { FliskError } from "../utils/errors.js";
import type { McpTool, McpToolPolicy } from "./server.js";

export interface McpPolicyOptions {
  readOnly?: boolean;
  /** Comma-separated tool names (the `--tools` value). */
  tools?: string;
}

function isTruthy(value: string | undefined): boolean {
  return value !== undefined && ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

/**
 * The read-only switch and the allowlist names, from the flags or, when a flag is absent, the environment. `listed` is
 * true when an allowlist was given at all, even one with no names in it, so `--tools ""` is not read as no allowlist.
 */
function policyInput(
  options: McpPolicyOptions,
  env: NodeJS.ProcessEnv,
): { readOnly: boolean; names: string[]; listed: boolean } {
  const readOnly = options.readOnly ?? isTruthy(env.FLISK_MCP_READ_ONLY);
  const rawList = options.tools ?? env.FLISK_MCP_TOOLS;
  const names = (rawList ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  return { readOnly, names, listed: rawList !== undefined };
}

/** Map canonical tool names and legacy aliases to their tool; canonical names win over aliases. */
function buildToolLookup(tools: readonly McpTool[]): Map<string, McpTool> {
  const lookup = new Map<string, McpTool>();
  for (const tool of tools) {
    for (const alias of tool.aliases ?? []) {
      if (!lookup.has(alias)) lookup.set(alias, tool);
    }
  }
  for (const tool of tools) lookup.set(tool.name, tool);
  return lookup;
}

/**
 * The tools named in the allowlist that read-only mode removes because they can change something. Read-only and
 * `--tools` intersect, so `--read-only --tools up,status` serves only `status`; `flisk mcp` warns about each name here
 * on stderr instead of dropping it silently. Unknown names are left to `resolveToolPolicy`, which rejects them.
 */
export function toolsSkippedByReadOnly(
  tools: readonly McpTool[],
  options: McpPolicyOptions,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const { readOnly, names } = policyInput(options, env);
  if (!readOnly) return [];
  const lookup = buildToolLookup(tools);
  return names.filter((name) => {
    const tool = lookup.get(name);
    return tool !== undefined && tool.annotations?.readOnlyHint !== true;
  });
}

/**
 * Builds the policy for `flisk mcp --read-only` and `--tools a,b`; the environment variables FLISK_MCP_READ_ONLY and
 * FLISK_MCP_TOOLS apply when the flag is absent. Read-only keeps only tools annotated `readOnlyHint`; an allowlist keeps only
 * the named tools; both together keep the read-only tools that are named. Returns null when nothing is restricted. An
 * allowlist with no names (`--tools ""`) or an unknown name is an error.
 */
export function resolveToolPolicy(
  tools: readonly McpTool[],
  options: McpPolicyOptions,
  env: NodeJS.ProcessEnv = process.env,
): McpToolPolicy | null {
  const { readOnly, names, listed } = policyInput(options, env);
  const availableTools = tools.map((tool) => tool.name).join(", ");
  // An empty `--tools ""` (or FLISK_MCP_TOOLS="") used to restrict nothing and serve every tool, the opposite of what
  // an allowlist is for. Refuse it, as an unknown name is refused, rather than guess between all tools and none.
  if (listed && names.length === 0) {
    const source = options.tools !== undefined ? "--tools" : "FLISK_MCP_TOOLS";
    throw new FliskError(`${source} is empty: name at least one MCP tool, separated by commas`, [
      `For example --tools status,logs,doctor. Available tools: ${availableTools}`,
      source === "--tools"
        ? "Leave out --tools to serve every tool"
        : "Unset FLISK_MCP_TOOLS to serve every tool",
    ]);
  }
  if (!readOnly && names.length === 0) return null;

  const lookup = buildToolLookup(tools);
  const unknown = names.filter((name) => !lookup.has(name));
  if (unknown.length > 0) {
    throw new FliskError(`Unknown MCP tool in the allowlist: ${unknown.join(", ")}`, [
      `Available tools: ${availableTools}`,
    ]);
  }
  const allowed = new Set(names.map((name) => lookup.get(name)?.name ?? name));
  const hasAllowlist = names.length > 0;

  return {
    isAllowed: (tool) =>
      (!readOnly || tool.annotations?.readOnlyHint === true) &&
      (!hasAllowlist || allowed.has(tool.name)),
    refusal: (tool) => {
      const why =
        readOnly && tool.annotations?.readOnlyHint !== true
          ? "this Flisk MCP server is read-only (started with --read-only or FLISK_MCP_READ_ONLY), so it only runs tools that change nothing"
          : "this Flisk MCP server only allows an explicit list of tools (--tools or FLISK_MCP_TOOLS)";
      return `${tool.name} is not available: ${why}. Do not retry it. Ask the user to run the command themselves, or to restart the MCP server without ${readOnly ? "--read-only" : "--tools"} to give you write access.`;
    },
  };
}
