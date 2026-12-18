import type { McpCheckOptions, McpCheckReport, McpTransport } from "./types.js";
/** Per-request limit when `timeoutMs` is not given. A server that hangs fails the check after this long (#888). */
export declare const DEFAULT_MCP_CHECK_TIMEOUT_MS = 10000;
export declare function runMcpCheck(url: string, options?: McpCheckOptions): Promise<McpCheckReport>;
export declare function runChecks(probe: McpTransport, url: string, options?: McpCheckOptions): Promise<McpCheckReport>;
