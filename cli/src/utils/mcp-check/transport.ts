// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT

import { parseRpcBody } from "./protocol.js";
import { isFinalNetworkError, isTimeoutError } from "./taxonomy.js";
import type {
  HttpRequest,
  HttpResponse,
  JsonObject,
  McpCheckOptions,
  RpcResponse,
} from "./types.js";

const ACCEPT = "application/json, text/event-stream";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatSeconds(ms: number): string {
  return `${Number((ms / 1000).toFixed(1))} s`;
}

export class McpProbe {
  private sessionId: string | null = null;
  private nextId = 1;
  /** Set by the first request that timed out. Later requests are not sent, so a hung server costs one timeout. */
  private timedOutAfterMs: number | null = null;

  constructor(
    private readonly url: string,
    private readonly options: Required<
      Pick<McpCheckOptions, "userAgent" | "timeoutMs" | "retryDelayMs">
    >,
  ) {}

  async http(target: string, request: HttpRequest = {}): Promise<HttpResponse> {
    const method = request.method ?? "POST";
    const headers: Record<string, string> = { "user-agent": this.options.userAgent };
    if (method === "POST") headers["content-type"] = "application/json";
    const accept = request.accept === undefined ? ACCEPT : request.accept;
    if (accept !== null) headers.accept = accept;
    if (this.sessionId && target === this.url) headers["mcp-session-id"] = this.sessionId;
    if (this.timedOutAfterMs !== null) {
      return {
        status: 0,
        contentType: "",
        body: Buffer.alloc(0),
        sessionId: null,
        error: `not sent: an earlier request got no answer within ${formatSeconds(this.timedOutAfterMs)}`,
      };
    }
    let lastError = "";
    // One try and two retries. Only a network error is retried: an HTTP status is the server's answer, and so is a
    // refused connection on this machine. A timeout is not retried either: the retry would wait just as long.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (attempt > 0) await sleep(this.options.retryDelayMs);
      try {
        const response = await fetch(target, {
          method,
          headers,
          body: method === "POST" ? request.body : undefined,
          redirect: "follow",
          signal: AbortSignal.timeout(this.options.timeoutMs),
        });
        return {
          status: response.status,
          contentType: response.headers.get("content-type") ?? "",
          body: Buffer.from(await response.arrayBuffer()),
          sessionId: response.headers.get("mcp-session-id"),
        };
      } catch (error) {
        const { cause, code } = (error ?? {}) as {
          code?: string;
          cause?: { code?: string; message?: string };
        };
        const errorCode = cause?.code ?? code;
        lastError = `${error instanceof Error ? error.message : String(error)}${errorCode ? ` (${errorCode})` : cause?.message ? ` (${cause.message})` : ""}`;
        if (isTimeoutError(error)) {
          this.timedOutAfterMs = this.options.timeoutMs;
          lastError = `no answer within ${formatSeconds(this.options.timeoutMs)} (raise the limit with --timeout)`;
          break;
        }
        if (isFinalNetworkError(target, error)) break;
      }
    }
    return { status: 0, contentType: "", body: Buffer.alloc(0), sessionId: null, error: lastError };
  }

  async rpc(method: string, params?: unknown, request: HttpRequest = {}): Promise<RpcResponse> {
    const message: JsonObject = { jsonrpc: "2.0", id: this.nextId++, method };
    if (params !== undefined) message.params = params;
    const response = await this.http(this.url, { ...request, body: JSON.stringify(message) });
    if (method === "initialize" && response.sessionId) this.sessionId = response.sessionId;
    return {
      status: response.status,
      message: parseRpcBody(response.body.toString("utf8")),
      error: response.error,
    };
  }

  async notify(method: string): Promise<void> {
    await this.http(this.url, { body: JSON.stringify({ jsonrpc: "2.0", method }) });
  }
}
