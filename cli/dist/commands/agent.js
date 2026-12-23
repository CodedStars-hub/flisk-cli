// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import chalk from "chalk";
import { Command } from "commander";
import { formatAge } from "../utils/agent-format.js";
import { agentSessionListRequest, agentSessionRequest, fetchAgent, formatAgentToolCalls, isAgentSessionId, parseAgentSessionList, } from "../utils/agent-sessions.js";
import { routeUsageErrorsToJson } from "../utils/command-helpers.js";
import { byCodeUnit } from "../utils/compare.js";
import { createDiscoveryContext } from "../utils/discovery-context.js";
import { errorFactories, FliskError, runCommand } from "../utils/errors.js";
import { formatBytes } from "../utils/formatting.js";
import { getHostPortPlan } from "../utils/host-port-config.js";
import { createMachineEnvelope, writeMachineError } from "../utils/machine-output.js";
import { isNativeProject } from "../utils/native-service.js";
import { findProjectRoot } from "../utils/paths.js";
import { addProjectOption } from "../utils/project-resolution.js";
import { buildServicePorts } from "../utils/status-ports.js";
import { createNoStackOption, runResourcesList } from "./resources.js";
export { formatAge } from "../utils/agent-format.js";
export { agentSessionRequest, httpGet } from "../utils/agent-sessions.js";
const WATCH_INTERVAL_MS = 2_000;
/** The plain-text table `flisk agent sessions <resource>` prints, one line per session. */
export function formatSessionTable(list, now = Date.now()) {
    if (list.sessions.length === 0)
        return ["No sessions yet."];
    const rows = list.sessions.map((s) => [
        s.sessionId,
        formatAge(s.lastActivity, now),
        s.status,
        s.checkpointBytes === null ? "-" : formatBytes(s.checkpointBytes),
    ]);
    const header = ["SESSION", "LAST ACTIVITY", "STATUS", "CHECKPOINT"];
    const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
    const line = (cells) => cells
        .map((c, i) => (i === cells.length - 1 ? c : c.padEnd(widths[i])))
        .join("  ")
        .trimEnd();
    const lines = [line(header), ...rows.map(line)];
    if (list.total > list.sessions.length) {
        lines.push(`... ${list.total - list.sessions.length} more not shown`);
    }
    return lines;
}
/** True when an agent returned the empty-checkpoint shape older scaffolds fabricated for missing session IDs (#485). */
function isEmptySessionPayload(body) {
    if (typeof body !== "object" || body === null)
        return false;
    const record = body;
    return record.turns === 0 && Array.isArray(record.messages) && record.messages.length === 0;
}
export const agentCommand = addProjectOption(new Command("agent"), "agent")
    .description("Inspect and operate AI agent resources")
    .addHelpText("after", "\nExamples:\n  flisk agent list\n  flisk agent list --json\n  flisk agent sessions <resource>");
routeUsageErrorsToJson(agentCommand.command("list"))
    .description("List AI agent resources in the project")
    .option("-v, --verbose", "Show detailed information about each agent resource", false)
    .option("-s, --stack <stack>", "Filter agent resources by stack name")
    .addOption(createNoStackOption("Show only agent resources without a stack"))
    .option("--ports", "Show port assignments", false)
    .option("--json", "Output one JSON object and exit; its resources array lists agent resources only", false)
    .addHelpText("after", "\nExamples:\n  flisk agent list\n  flisk agent list --stack shop\n  flisk agent list --json")
    .action(async (options) => {
    await runResourcesList({ ...options, type: "agent", agentList: true });
});
agentCommand
    .command("sessions <resource>")
    .description("List the sessions of a running AI agent resource, or inspect one session's checkpoint")
    .option("--session-id <id>", "Session ID to fetch; without it, list all sessions")
    .option("--watch", "Refresh the output every 2 seconds until interrupted", false)
    .option("--json", "Output one JSON object and exit", false)
    .addHelpText("after", "\nExamples:\n  flisk agent sessions <resource>\n  flisk agent sessions <resource> --watch\n  flisk agent sessions <resource> --session-id <id>\n  flisk agent sessions <resource> --json")
    .showHelpAfterError("\nRun `flisk agent list` to see the agent resources whose sessions you can list.")
    .action(async (resourceName, options) => {
    // JSON mode prints its envelope and exits 1; human mode throws, and runCommand prints the message and hints.
    const fail = ({ code, message, hints }) => {
        if (options.json) {
            console.log(JSON.stringify(createMachineEnvelope(null, [
                {
                    code,
                    message,
                    ...(hints && hints.length > 0 ? { suggestions: hints } : {}),
                },
            ])));
            process.exit(1);
        }
        throw new FliskError(message, hints);
    };
    const action = async () => {
        if (options.watch && options.json) {
            fail({
                code: "USAGE",
                message: "--watch refreshes a table on the terminal and cannot be combined with --json.",
            });
        }
        // With an id: the one checkpoint that GET /session returns. Without: the list from GET /sessions.
        const sessionId = options.sessionId;
        if (sessionId !== undefined && !isAgentSessionId(sessionId)) {
            fail({
                code: "USAGE",
                message: `Invalid session id ${JSON.stringify(sessionId)}: use 1-128 letters, digits, - or _.`,
            });
        }
        const root = findProjectRoot();
        if (!root) {
            const error = errorFactories.notInProject();
            if (options.json)
                writeMachineError(error);
            error.exit();
        }
        const discovery = createDiscoveryContext();
        const resource = discovery.resources.find((r) => r.name === resourceName);
        if (!resource) {
            const error = errorFactories.unknownResource(resourceName, discovery.resources.map((candidate) => candidate.name));
            fail({
                code: error.code,
                message: error.message,
                hints: error.suggestions,
            });
            return;
        }
        const appType = resource.config?.appType ?? resource.type;
        if (appType !== "agent") {
            const agents = discovery.resources
                .filter((candidate) => (candidate.config?.appType ?? candidate.type) === "agent")
                .map((candidate) => candidate.name);
            fail({
                code: "NOT_AN_AGENT",
                message: `Resource "${resourceName}" is of type "${appType}", not "agent".`,
                hints: [
                    ...(agents.length ? [`Agent resources: ${agents.sort(byCodeUnit).join(", ")}`] : []),
                    "List agents with: flisk agent list",
                    "Create one with: flisk resource <name> --type agent",
                ],
            });
        }
        const port = resource.port;
        if (!port) {
            fail({ code: "NO_PORT", message: `Agent "${resourceName}" has no assigned port.` });
        }
        const portPlan = root
            ? await getHostPortPlan(root, { inspectDocker: false }).catch(() => null)
            : null;
        // A local process has no ingress route: it answers on localhost at its own port.
        const native = isNativeProject(discovery.resources);
        const ports = buildServicePorts(resource, portPlan?.ingressHttp, { native });
        const routeUrl = native ? ports.directUrl : ports.url;
        if (!routeUrl) {
            fail({
                code: "NO_ROUTE",
                message: `Agent "${resourceName}" has no ingress route to reach it through.`,
            });
            return;
        }
        const notRunning = {
            code: "AGENT_NOT_RUNNING",
            message: `Agent "${resourceName}" is not responding at ${routeUrl}. Is the stack running?`,
            hints: ["Start the stack with: flisk up"],
        };
        const requestFailed = (reply) => ({
            code: "AGENT_REQUEST_FAILED",
            message: `Agent returned ${reply.status}: ${reply.detail}`,
        });
        const sessionNotFound = (id) => ({
            code: "SESSION_NOT_FOUND",
            message: `Session "${id}" not found on agent "${resourceName}".`,
            hints: [`List sessions with: flisk agent sessions ${resourceName}`],
        });
        const sessionLookupAmbiguous = (id, reason) => ({
            code: "SESSION_LOOKUP_AMBIGUOUS",
            message: `Cannot verify whether session "${id}" exists on agent "${resourceName}": ${reason}.`,
            hints: [
                `List recent sessions with: flisk agent sessions ${resourceName}`,
                "Update the agent's GET /session handler (from a new `flisk resource <name> --type agent` scaffold) to return 404 for unknown session IDs and set the x-session-exists header on 200 responses",
            ],
        });
        /** One request and its rendering: the data for --json, or the lines a human sees. */
        const load = async () => {
            if (sessionId) {
                const reply = await fetchAgent(agentSessionRequest(routeUrl, sessionId));
                if (reply.kind === "not-running")
                    return { ok: false, failure: notRunning };
                if (reply.kind === "not-found") {
                    return { ok: false, failure: sessionNotFound(sessionId) };
                }
                if (reply.kind === "error")
                    return { ok: false, failure: requestFailed(reply) };
                // Older agents scaffolded before #485 answer 200 { turns: 0, messages: [] } for unknown IDs instead of 404,
                // and omit the `x-session-exists: true` header that updated scaffolds set when store.find() succeeds.
                // Cross-check GET /sessions: confirm presence if listed, report SESSION_NOT_FOUND if the full list omits it,
                // or report SESSION_LOOKUP_AMBIGUOUS if the list is truncated or unavailable (so an unknown id never exits 0
                // and a real zero-turn session outside the returned page is never misclassified as missing).
                const verifiedByAgent = reply.headers?.["x-session-exists"] === "true";
                if (!verifiedByAgent && isEmptySessionPayload(reply.body)) {
                    const listReply = await fetchAgent(agentSessionListRequest(routeUrl));
                    const list = listReply.kind === "ok" ? parseAgentSessionList(listReply.body) : null;
                    if (!list) {
                        return {
                            ok: false,
                            failure: sessionLookupAmbiguous(sessionId, "GET /session returned an empty 0-turn checkpoint and GET /sessions could not be read to confirm it exists"),
                        };
                    }
                    if (!list.sessions.some((entry) => entry.sessionId === sessionId)) {
                        if (list.total === list.sessions.length) {
                            return { ok: false, failure: sessionNotFound(sessionId) };
                        }
                        return {
                            ok: false,
                            failure: sessionLookupAmbiguous(sessionId, `GET /session returned an empty 0-turn checkpoint and GET /sessions only returned ${list.sessions.length} of ${list.total} sessions`),
                        };
                    }
                }
                return {
                    ok: true,
                    data: { agent: resourceName, port, session: reply.body },
                    lines: [
                        chalk.bold(`Sessions for ${resourceName}:`),
                        JSON.stringify(reply.body, null, 2),
                        "",
                        ...formatAgentToolCalls(reply.body),
                    ],
                };
            }
            const reply = await fetchAgent(agentSessionListRequest(routeUrl));
            if (reply.kind === "not-running")
                return { ok: false, failure: notRunning };
            // The agent answered, but not for /sessions: it was scaffolded before the list endpoint existed.
            const list = reply.kind === "ok" ? parseAgentSessionList(reply.body) : null;
            if (reply.kind === "not-found" || (reply.kind === "ok" && !list)) {
                return {
                    ok: false,
                    failure: {
                        code: "SESSION_LIST_UNSUPPORTED",
                        message: `Agent "${resourceName}" does not serve GET /sessions; it was created before Flisk could list agent sessions.`,
                        hints: [
                            `Read one session with: flisk agent sessions ${resourceName} --session-id <id>`,
                            "Or copy the /sessions handler from a new scaffold (flisk resource <name> --type agent) into the agent's src/index.ts",
                        ],
                    },
                };
            }
            if (reply.kind === "error")
                return { ok: false, failure: requestFailed(reply) };
            const sessions = list;
            return {
                ok: true,
                data: { agent: resourceName, port, sessions: sessions.sessions, total: sessions.total },
                lines: [chalk.bold(`Sessions for ${resourceName}:`), ...formatSessionTable(sessions)],
            };
        };
        if (!options.watch) {
            const result = await load();
            if (!result.ok) {
                fail(result.failure);
                return;
            }
            if (options.json) {
                console.log(JSON.stringify(createMachineEnvelope(result.data)));
                return;
            }
            for (const line of result.lines)
                console.log(line);
            return;
        }
        // A pipe consumer such as head can close stdout between snapshots.
        const onOutputError = (error) => {
            if (error.code === "EPIPE")
                process.exit(0);
            throw error;
        };
        process.stdout.on("error", onOutputError);
        try {
            // Terminal watches retry failed refreshes; a pipe reports the failure and exits.
            for (;;) {
                const result = await load();
                if (!result.ok && !process.stdout.isTTY) {
                    fail(result.failure);
                }
                const lines = result.ok
                    ? result.lines
                    : [chalk.red(result.failure.message), ...(result.failure.hints ?? [])];
                if (process.stdout.isTTY)
                    process.stdout.write("\x1b[2J\x1b[H");
                for (const line of lines)
                    console.log(line);
                console.log(chalk.dim(`\nRefreshing every ${WATCH_INTERVAL_MS / 1000}s. Ctrl+C to stop.`));
                await new Promise((resolve) => setTimeout(resolve, WATCH_INTERVAL_MS));
            }
        }
        finally {
            process.stdout.off("error", onOutputError);
        }
    };
    if (options.json) {
        try {
            await action();
        }
        catch (err) {
            writeMachineError(err);
        }
        return;
    }
    await runCommand(action);
});
