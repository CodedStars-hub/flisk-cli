// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import chalk from "chalk";
import { Command } from "commander";
import { createDiscoveryContext } from "../utils/discovery-context.js";
import { errorFactories, FliskError, runCommand } from "../utils/errors.js";
import { getHostPortPlan } from "../utils/host-port-config.js";
import { createMachineEnvelope, writeMachineError } from "../utils/machine-output.js";
import { DEFAULT_MCP_CHECK_TIMEOUT_MS } from "../utils/mcp-check/run.js";
import { type McpCheckReport, runMcpCheck } from "../utils/mcp-check.js";
import { isNativeProject } from "../utils/native-service.js";
import { findProjectRoot, getPackageVersion } from "../utils/paths.js";
import { buildServicePorts } from "../utils/status-ports.js";
import { trimEndChars } from "../utils/trim-chars.js";

interface McpCheckCommandOptions {
  call?: boolean;
  icon?: boolean;
  json?: boolean;
  timeout?: string | number;
}

const MAX_TIMEOUT_SECONDS = 600;

/** `--timeout` as milliseconds. A value that is not a whole number of seconds from 1 to 600 is a usage error. */
export function parseMcpCheckTimeoutMs(value: unknown): number {
  if (value === undefined) return DEFAULT_MCP_CHECK_TIMEOUT_MS;
  const seconds = typeof value === "number" ? value : Number(String(value).trim() || Number.NaN);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_TIMEOUT_SECONDS) {
    throw new FliskError(
      `--timeout must be a whole number of seconds from 1 to ${MAX_TIMEOUT_SECONDS}`,
      ["Pass the limit for each request in seconds, for example --timeout 5"],
      2,
    );
  }
  return seconds * 1000;
}

export interface McpCheckTarget {
  url: string;
  /** The resource the URL was resolved from, or null when a URL was given. */
  resource: string | null;
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    /^127\.\d+\.\d+\.\d+$/.test(host)
  );
}

function parseTargetUrl(target: string): string {
  let parsed: URL;
  try {
    parsed = new URL(target);
  } catch {
    throw new FliskError(
      "The MCP endpoint is not a valid URL",
      ["Pass the full endpoint, such as https://mcp.example.com/mcp, or a resource name"],
      2,
    );
  }
  // Plain http is fine on this machine, where `flisk up` serves resources; anywhere else it must be https.
  if (
    parsed.protocol === "https:" ||
    (parsed.protocol === "http:" && isLoopbackHost(parsed.hostname))
  ) {
    return parsed.toString();
  }
  throw new FliskError(
    `flisk mcp check needs an https URL, got ${parsed.protocol}//${parsed.host}`,
    [
      "Use the https address of the server",
      "Plain http is accepted only for localhost, *.localhost and loopback addresses",
    ],
    2,
  );
}

/** The local MCP endpoint of a resource: the address `flisk status` prints for it, plus /mcp. */
async function resolveResourceUrl(name: string): Promise<string> {
  const projectRoot = findProjectRoot();
  if (!projectRoot) throw errorFactories.notInProject();
  const { resources } = createDiscoveryContext();
  const resource = resources.find((candidate) => candidate.name === name);
  if (!resource) {
    // A host or host/path written without its scheme: a dotted hostname, optionally followed by a path.
    // Resource names are kebab-case, so a dot or slash never belongs to one; a trailing-dot typo does not match.
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(name)) {
      throw new FliskError(`"${name}" is not a resource name or a URL`, [
        `Include the scheme, for example https://${name}${name.includes("/") ? "" : "/mcp"}`,
        "Pass the full endpoint of the MCP server, or a resource name from `flisk resources`",
      ]);
    }
    const validNames = resources.map((candidate) => candidate.name);
    throw new FliskError(`No resource named "${name}"`, [
      ...(validNames.length > 0
        ? [`Valid resources: ${validNames.join(", ")}`]
        : ["This project has no resources yet"]),
      "Run `flisk resources` to list all resources",
    ]);
  }
  const type = resource.config?.appType ?? resource.type;
  if (type !== "mcp" && type !== "agent") {
    throw new FliskError(
      `Resource "${name}" is of type "${type ?? "unknown"}", not an MCP server`,
      ["Pass an MCP or agent resource name, or use the server's full URL"],
      2,
    );
  }
  let ingressHttp: number | undefined;
  try {
    ingressHttp = (await getHostPortPlan(projectRoot, { inspectDocker: false })).ingressHttp;
  } catch {
    ingressHttp = undefined;
  }
  // A local process has no ingress route: it answers on localhost at its own port.
  const native = isNativeProject(resources);
  const ports = buildServicePorts(resource, ingressHttp, { native });
  const url = native ? ports.directUrl : ports.url;
  if (!url) {
    throw new FliskError(
      `Resource "${name}" has no HTTP route, so it cannot serve MCP`,
      [
        "Create an MCP server with `flisk resource <name> --type mcp`",
        "Or pass the server's URL instead of a resource name",
      ],
      2,
    );
  }
  return `${trimEndChars(url, "/")}/mcp`;
}

export async function resolveMcpCheckTarget(target: string): Promise<McpCheckTarget> {
  if (target.includes("://")) return { url: parseTargetUrl(target), resource: null };
  return { url: await resolveResourceUrl(target), resource: target };
}

function printReport(report: McpCheckReport, target: McpCheckTarget): void {
  const heading = target.resource ? `${target.resource} (${report.url})` : report.url;
  console.log(chalk.bold(`MCP check: ${heading}`));
  if (report.serverName) console.log(chalk.gray(`Server: ${report.serverName}`));
  console.log();
  const width = Math.max(5, ...report.checks.map((check) => check.check.length));
  console.log(chalk.bold(`  ${"Result".padEnd(6)}  ${"Check".padEnd(width)}  Detail`));
  for (const check of report.checks) {
    let label = chalk.green("pass".padEnd(6));
    if (check.isSkipped) label = chalk.gray("skip".padEnd(6));
    else if (!check.didPass) label = chalk.red("FAIL".padEnd(6));
    console.log(`  ${label}  ${check.check.padEnd(width)}  ${chalk.gray(check.detail)}`);
  }
  console.log();
  const total = report.checks.filter((check) => !check.isSkipped).length;
  const summary = `${total - report.failures} of ${total} checks passed`;
  console.log(
    report.didPass ? chalk.green(summary) : chalk.red(`${summary}, ${report.failures} failed`),
  );
}

/**
 * `flisk mcp check`. A factory rather than an exported Command, so the command exists once, under `flisk mcp`, for every
 * reader of the command tree (help, completion, the flag contract).
 */
export function createMcpCheckCommand(): Command {
  return new Command("check")
    .description(
      "Check an MCP server's protocol (initialize, tools, prompts, errors, HTTP rules, icon); read-only unless --call",
    )
    .argument(
      "<target>",
      "An https URL of the MCP endpoint, or the name of a resource in this project",
    )
    .option(
      "--call",
      "Also call each tool once with sample arguments (a call can reach the network)",
      false,
    )
    .option("--no-icon", "Skip the icon-512.png check")
    .option(
      "--timeout <seconds>",
      `Limit for each request; a request that reaches it is not retried and ends the check (default: ${DEFAULT_MCP_CHECK_TIMEOUT_MS / 1000})`,
    )
    .option("--json", "Print the report as a JSON envelope", false)
    .showHelpAfterError(
      "\nPass an https URL of the MCP endpoint, or a resource name from `flisk resources`.",
    )
    .action(async (targetArg: string, options: McpCheckCommandOptions) => {
      const run = async (): Promise<{ report: McpCheckReport; target: McpCheckTarget }> => {
        const timeoutMs = parseMcpCheckTimeoutMs(options.timeout);
        const target = await resolveMcpCheckTarget(targetArg);
        const report = await runMcpCheck(target.url, {
          timeoutMs,
          call: options.call === true,
          icon: options.icon !== false,
          userAgent: `flisk-mcp-check/${getPackageVersion()} (+https://flisk.sh)`,
        });
        const initialize = report.checks[0];
        if (target.resource && initialize && /^no answer: /.test(initialize.detail)) {
          const reason = /\b(?:ECONNREFUSED|ConnectionRefused)\b/.test(initialize.detail)
            ? "connection refused"
            : /\b(?:ENOTFOUND|getaddrinfo|EAI_AGAIN)\b/.test(initialize.detail)
              ? "host not found"
              : null;
          if (reason) {
            initialize.detail = `Could not reach ${report.url} (${reason}). Is the stack running? Start it with: flisk up`;
          }
        }
        return { report, target };
      };
      if (options.json) {
        let outcome: Awaited<ReturnType<typeof run>>;
        try {
          outcome = await run();
        } catch (error) {
          writeMachineError(error);
        }
        const { report, target } = outcome;
        const errors = report.didPass
          ? []
          : [
              {
                code: "MCP_CHECK_FAILED",
                message: `${report.failures} MCP check(s) failed for ${report.url}`,
                suggestions: report.checks
                  .filter((check) => !check.didPass)
                  .map((check) => `${check.check}: ${check.detail}`),
              },
            ];
        console.log(
          JSON.stringify(createMachineEnvelope({ resource: target.resource, ...report }, errors)),
        );
        if (!report.didPass) process.exitCode = 1;
        return;
      }
      await runCommand(async () => {
        const { report, target } = await run();
        printReport(report, target);
        if (!report.didPass) process.exitCode = 1;
      });
    });
}
