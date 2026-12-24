// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
/**
 * A minimal Model Context Protocol server over newline-delimited JSON-RPC 2.0 (the stdio transport). It implements only
 * what a tools-only server needs: initialize, ping, tools/list and tools/call. Keeping it dependency-free keeps the
 * published CLI small; the protocol surface used here is stable across the listed protocol versions.
 */
import { createMachineEnvelope } from "../utils/machine-output.js";
export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const ERROR = {
    parse: -32700,
    invalidRequest: -32600,
    methodNotFound: -32601,
    invalidParams: -32602,
};
function reply(id, result) {
    return JSON.stringify({ jsonrpc: "2.0", id, result });
}
function fail(id, code, message) {
    return JSON.stringify({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
}
/**
 * An isError tool result with the same `--json` envelope CLI-originated errors carry (schemaVersion, data, errors), so a
 * client reads one error shape whichever check caught the problem (#186).
 */
function toolError(id, text, error) {
    return reply(id, {
        content: [{ type: "text", text }],
        structuredContent: createMachineEnvelope(null, [error]),
        isError: true,
    });
}
/** Names callers use for the same idea; `logs` takes `services` where other tools take `resource` or `name`. */
const SYNONYM_GROUPS = [
    ["resource", "resources", "service", "services", "name", "names", "app", "apps"],
];
/** Edit distance where swapping two adjacent letters ("tial" for "tail") counts as one edit. */
function editDistance(a, b) {
    const rows = [];
    for (let i = 0; i <= a.length; i++) {
        const row = [i];
        for (let j = 1; j <= b.length; j++) {
            if (i === 0) {
                row[j] = j;
                continue;
            }
            let best = Math.min((rows[i - 1]?.[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (rows[i - 1]?.[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1));
            if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
                best = Math.min(best, (rows[i - 2]?.[j - 2] ?? 0) + 1);
            }
            row[j] = best;
        }
        rows.push(row);
    }
    return rows[a.length]?.[b.length] ?? 0;
}
/** The accepted argument name closest to an unknown one, or undefined when none is close. */
export function closestArgument(unknown, accepted) {
    const lower = unknown.toLowerCase();
    const group = SYNONYM_GROUPS.find((names) => names.includes(lower));
    const synonym = group ? accepted.find((name) => group.includes(name.toLowerCase())) : undefined;
    if (synonym)
        return synonym;
    let best;
    for (const name of accepted) {
        const distance = editDistance(lower, name.toLowerCase());
        if (distance <= Math.max(1, Math.floor(name.length / 3)) &&
            (!best || distance < best.distance)) {
            best = { name, distance };
        }
    }
    return best?.name;
}
/**
 * Check the arguments against the tool's published schema: when it declares `additionalProperties: false`, an argument it
 * does not list is refused with the accepted names and the closest match. Returns the message, or undefined when all fit.
 */
export function unknownArgumentsMessage(inputSchema, args) {
    if (inputSchema.additionalProperties !== false)
        return undefined;
    const properties = inputSchema.properties;
    if (typeof properties !== "object" || properties === null)
        return undefined;
    const accepted = Object.keys(properties);
    const unknown = Object.keys(args).filter((key) => !accepted.includes(key));
    if (unknown.length === 0)
        return undefined;
    const lines = [
        `Unknown argument${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}. The call was not run.`,
        `Accepted arguments: ${accepted.length > 0 ? accepted.join(", ") : "(none)"}.`,
    ];
    for (const key of unknown) {
        const match = closestArgument(key, accepted);
        if (match)
            lines.push(`Did you mean "${match}" instead of "${key}"?`);
    }
    return lines.join("\n");
}
export function createMcpServer(allTools, info, policy) {
    const tools = policy ? allTools.filter((tool) => policy.isAllowed(tool)) : allTools;
    const byName = new Map();
    // A refused tool stays resolvable (by name and alias) so tools/call can refuse it clearly instead of "Unknown tool".
    const refused = new Map();
    for (const tool of allTools) {
        if (tools.includes(tool))
            continue;
        for (const alias of tool.aliases ?? [])
            refused.set(alias, tool);
        refused.set(tool.name, tool);
    }
    // Aliases first, so a tool's own name always wins over another tool's former name.
    for (const tool of tools)
        for (const alias of tool.aliases ?? [])
            byName.set(alias, tool);
    for (const tool of tools)
        byName.set(tool.name, tool);
    // The controllers of the in-flight tools/call requests, keyed by the JSON-RPC id as sent (JSON, so the number 1 and
    // the string "1" are different requests). A Set per key keeps a repeated id from overwriting the first controller.
    const inFlight = new Map();
    const callKey = (id) => JSON.stringify(id);
    async function handle(message) {
        const isNotification = message.id === undefined;
        if (message.jsonrpc !== "2.0" || typeof message.method !== "string") {
            return isNotification ? null : fail(message.id, ERROR.invalidRequest, "Invalid request");
        }
        switch (message.method) {
            case "initialize": {
                const requested = String(message.params?.protocolVersion ?? "");
                const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
                    ? requested
                    : SUPPORTED_PROTOCOL_VERSIONS[0];
                return reply(message.id, {
                    protocolVersion,
                    capabilities: { tools: { listChanged: false } },
                    serverInfo: info,
                });
            }
            case "ping":
                return reply(message.id, {});
            case "notifications/cancelled": {
                // A client cancels a request it no longer wants. The spec says no response is sent for a cancelled request.
                const requestId = message.params?.requestId;
                if (typeof requestId === "string" || typeof requestId === "number") {
                    for (const controller of inFlight.get(callKey(requestId)) ?? [])
                        controller.abort();
                }
                return null;
            }
            case "tools/list":
                return reply(message.id, {
                    tools: tools.map(({ name, title, description, inputSchema, annotations }) => ({
                        name,
                        ...(title ? { title } : {}),
                        description,
                        inputSchema,
                        ...(annotations ? { annotations } : {}),
                    })),
                });
            case "tools/call": {
                const name = message.params?.name;
                const tool = typeof name === "string" ? byName.get(name) : undefined;
                const blocked = typeof name === "string" && !tool ? refused.get(name) : undefined;
                if (blocked && policy) {
                    const text = policy.refusal(blocked);
                    return toolError(message.id, text, { code: "REFUSED", message: text, suggestions: [] });
                }
                if (name === undefined) {
                    return fail(message.id, ERROR.invalidParams, "name is required (string)");
                }
                if (!tool)
                    return fail(message.id, ERROR.invalidParams, `Unknown tool: ${String(name)}`);
                const args = message.params?.arguments;
                if (args !== undefined &&
                    (typeof args !== "object" || args === null || Array.isArray(args))) {
                    return fail(message.id, ERROR.invalidParams, "arguments must be an object");
                }
                const unknownMessage = unknownArgumentsMessage(tool.inputSchema, (args ?? {}));
                if (unknownMessage) {
                    return toolError(message.id, unknownMessage, {
                        code: "USAGE",
                        message: unknownMessage,
                        suggestions: [],
                    });
                }
                const controller = new AbortController();
                const key = message.id === undefined || message.id === null ? undefined : callKey(message.id);
                if (key !== undefined)
                    inFlight.set(key, (inFlight.get(key) ?? new Set()).add(controller));
                try {
                    const result = await tool.handler((args ?? {}), controller.signal);
                    // A cancelled call gets no response, so the client does not read a result it asked to drop.
                    if (controller.signal.aborted)
                        return null;
                    return reply(message.id, {
                        content: [{ type: "text", text: result.text ?? JSON.stringify(result.data) }],
                        structuredContent: result.data,
                        isError: result.isError,
                    });
                }
                catch (error) {
                    // A tool failure is a tool result, not a protocol error, so the model can read and react to it.
                    if (controller.signal.aborted)
                        return null;
                    const text = error instanceof Error ? error.message : String(error);
                    // A FliskError carries what to try next; read it by shape so this module stays dependency-free.
                    const suggestions = error?.suggestions;
                    const hints = Array.isArray(suggestions)
                        ? suggestions.filter((s) => typeof s === "string")
                        : [];
                    const code = error?.code;
                    return toolError(message.id, hints.length > 0 ? `${text}\n${hints.map((s) => `- ${s}`).join("\n")}` : text, {
                        code: typeof code === "string" && code ? code : "COMMAND_FAILED",
                        message: text,
                        suggestions: hints,
                    });
                }
                finally {
                    if (key !== undefined) {
                        const calls = inFlight.get(key);
                        calls?.delete(controller);
                        if (calls?.size === 0)
                            inFlight.delete(key);
                    }
                }
            }
            default:
                // Notifications such as notifications/initialized need no reply; unknown requests do.
                return isNotification
                    ? null
                    : fail(message.id, ERROR.methodNotFound, `Method not found: ${message.method}`);
        }
    }
    return {
        async handleLine(line) {
            if (!line.trim())
                return null;
            let parsed;
            try {
                parsed = JSON.parse(line);
            }
            catch {
                return fail(null, ERROR.parse, "Parse error");
            }
            if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
                return fail(null, ERROR.invalidRequest, "Invalid request");
            }
            return handle(parsed);
        },
        close() {
            for (const calls of inFlight.values())
                for (const controller of calls)
                    controller.abort();
            inFlight.clear();
        },
    };
}
