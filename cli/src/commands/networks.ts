// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { execFileSync, spawn } from "node:child_process";
import chalk from "chalk";
import { Command, Option } from "commander";
import { readProjectConfig } from "../generator/template-engine.js";
import type { ResourceStatus, ServiceUrl } from "../types/index.js";
import { attachNoPositionalHint } from "../utils/command-helpers.js";
import { getCheckoutDomain, getStackEmoji } from "../utils/constants.js";
import { createDiscoveryContext } from "../utils/discovery-context.js";
import { errorFactories, logVerbose, requireProjectRoot } from "../utils/errors.js";
import {
  colorizeByStatus,
  DEFAULT_BOX_WIDTH,
  formatBoxLine,
  formatPadded,
  getStatusIcon,
  printBoxedHeader,
} from "../utils/formatting.js";
import { readSavedHostPortPlan } from "../utils/host-port-config.js";
import { createHostPortPlan } from "../utils/host-port-plan.js";
import { createMachineEnvelope, writeMachineError } from "../utils/machine-output.js";
import { nativeServiceStates } from "../utils/native-runtime.js";
import { isNativeProject } from "../utils/native-service.js";
import { findProjectRoot } from "../utils/paths.js";
import {
  DEFAULT_PROJECT_NAME,
  readProjectJson,
  readProjectNameOrUndefined,
} from "../utils/project-reader.js";
import { addProjectOption } from "../utils/project-resolution.js";
import { relativeResourceFolder } from "../utils/resource-relative-path.js";
import {
  isRoutableService,
  isWebUiBringYourOwn,
  resolveServicePath,
  resolveServiceUrl,
  withTrailingSlash,
} from "../utils/service-urls.js";
import { stackExists } from "../utils/services.js";
import { buildServicePorts } from "../utils/status-ports.js";
import { sanitizeForShell } from "../utils/validation.js";
import { findOnPath } from "../utils/which.js";

export { withTrailingSlash };

function execSafe(
  command: string,
  args: string[],
  options: { encoding?: string; timeout?: number } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(findOnPath(command) ?? command, args, {
      timeout: options.timeout || 5000,
      shell: false,
      windowsHide: process.platform === "win32",
    });

    let stdout = "";
    let stderr = "";

    child.stdout?.on("data", (data: Buffer) => {
      stdout += data.toString();
    });

    child.stderr?.on("data", (data: Buffer) => {
      stderr += data.toString();
    });

    child.on("close", (code: number | null) => {
      if (code !== 0) {
        reject(new Error(`Command failed with exit code ${code}: ${stderr}`));
      } else {
        resolve(stdout);
      }
    });

    child.on("error", (err: Error) => {
      reject(err);
    });
  });
}

const HTTP_CHECK_TIMEOUT_MS = 2_000;

type HttpCheckResult = "running" | "stopped" | "unavailable";

/** One warning a status check produced. `kind` tells the summaries below which check failed. */
export interface ServiceStatusWarning {
  kind: "http" | "port" | "docker";
  /** The warning text without the leading ⚠️, so it can also ride in the `--json` warnings array. */
  message: string;
}

/** Prints a status warning to stderr; the default when the caller does not collect warnings. */
function reportStatusWarning({ message }: ServiceStatusWarning): void {
  console.warn(chalk.yellow(`⚠️ ${message}`));
}

/** Probe a service URL in-process so the status check needs neither curl nor a POSIX null device. */
async function checkHttpStatus(
  url: string,
  report: (warning: ServiceStatusWarning) => void = reportStatusWarning,
): Promise<HttpCheckResult> {
  try {
    const response = await fetch(url, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(HTTP_CHECK_TIMEOUT_MS),
    });
    await response.body?.cancel();

    // Any HTTP reply means the service is listening: a 404 at `/` or a 401 is a healthy API with no route there.
    // Only a refused or failed connection (no reply at all) counts as stopped.
    return "running";
  } catch (err: unknown) {
    report({ kind: "http", message: `Could not reach ${url} (HTTP check failed)` });
    logVerbose(`HTTP check error details for ${url}`, err);
    return "unavailable";
  }
}

export function determineDefaultDomain(
  dockerUp = true,
  report: (message: string) => void = (message) => console.warn(chalk.yellow(`⚠️ ${message}`)),
  projectRoot: string | null = findProjectRoot(),
  runningLabels?: readonly string[],
): string {
  if (projectRoot) {
    const checkoutDomain = getCheckoutDomain(projectRoot);
    if (checkoutDomain) return checkoutDomain;
    const projectName = readProjectNameOrUndefined(projectRoot);
    if (projectName && projectName !== DEFAULT_PROJECT_NAME) {
      return `${projectName}.localhost`;
    }
  }

  const domains = new Set<string>();
  if (dockerUp) {
    try {
      // A run that already listed the containers reuses their labels instead of spawning another `docker ps`.
      const traefikLabels = runningLabels
        ? runningLabels
            .filter((labels) => labels.split(",").includes("traefik.enable=true"))
            .join("\n")
        : execFileSync(
            findOnPath("docker") ?? "docker",
            ["ps", "--filter", "label=traefik.enable=true", "--format", "{{.Labels}}"],
            { encoding: "utf-8", windowsHide: process.platform === "win32" },
          );

      // Capture every Host(`...`) in a rule (multi-host rules included), avoid ReDoS with bounded classes
      const domainRegex = /Host\(`([a-zA-Z0-9_.-]{1,100})`\)/g;
      for (
        let match = domainRegex.exec(traefikLabels);
        match !== null;
        match = domainRegex.exec(traefikLabels)
      ) {
        if (match[1]) domains.add(match[1]);
      }
    } catch (err: unknown) {
      report("Could not scan Traefik domains (Docker unavailable)");
      logVerbose("Docker scan error details", err);
    }
  }

  // Filter out service-specific domains (ones that look like individual services)
  // Service domains typically contain the full service name like "myapp-api-frontend.localhost"
  const domainList = Array.from(domains);
  const projectDomains = domainList.filter((domain) => {
    if (/^(app|api)\.[\w-]+\.localhost$/.test(domain)) return true;
    // Skip domains that look like specific service instances
    // These are long, hyphen-heavy domains for individual services
    const servicePatterns = [
      /\w+-\w+-frontend\.localhost$/,
      /\w+-\w+-backend\.localhost$/,
      /\w+-\w+-worker\.localhost$/,
      /\w+-\w+-migrator\.localhost$/,
    ];
    return !servicePatterns.some((pattern) => pattern.test(domain));
  });

  // `<label>.<project>.localhost` hosts other than app./api. (the dashboard's, a web UI's) carry a service label in front of the
  // project domain, which would be doubled when a service name is prefixed to it. Drop them when an app./api. host names the project.
  const isGatewayHost = (domain: string): boolean => /^(app|api)\.[\w-]+\.localhost$/.test(domain);
  if (projectDomains.some(isGatewayHost)) {
    for (let i = projectDomains.length - 1; i >= 0; i--) {
      const domain = projectDomains[i] as string;
      if (!isGatewayHost(domain) && domain.split(".").length > 2) projectDomains.splice(i, 1);
    }
  }

  // Prefer project-level domains (shorter, simpler ones)
  if (projectDomains.length > 0) {
    // Sort by length - shortest is likely the project domain
    projectDomains.sort((a, b) => a.length - b.length);
    const firstProjectDomain = projectDomains[0];
    if (firstProjectDomain) return firstProjectDomain;
  }

  // If only service-specific domains found, extract base from first one
  // e.g., "myapp-api-frontend.localhost" -> try to find "myapp.localhost"
  if (domainList.length > 0) {
    const firstDomain = domainList[0];
    if (firstDomain) {
      const localhostMatch = firstDomain.match(/([\w-]+)\.localhost$/);
      if (localhostMatch) {
        // If it looks like a service domain, try common project names
        const commonProjects = ["flisk", "project", "app", "api", "myapp"];
        for (const project of commonProjects) {
          const testDomain = `${project}.localhost`;
          if (domainList.includes(testDomain)) {
            return testDomain;
          }
        }
      }
    }
  }

  return "localhost";
}

export async function checkServiceStatus(
  serviceName: string,
  _port?: number,
  url?: string,
  report: (warning: ServiceStatusWarning) => void = reportStatusWarning,
  runningContainers?: readonly string[],
): Promise<"running" | "stopped" | "unknown"> {
  if (url) {
    let validUrl: URL;
    try {
      validUrl = new URL(url);
    } catch (err: unknown) {
      report({ kind: "http", message: `Could not reach ${url} (HTTP check failed)` });
      logVerbose(`HTTP check error details for ${url}`, err);
      return "stopped";
    }
    if (validUrl.protocol !== "http:" && validUrl.protocol !== "https:") {
      return "stopped";
    }

    const httpStatus = await checkHttpStatus(validUrl.toString(), report);
    // When the probe could not run, fall through to the Docker container check below.
    // A bare localhost port probe cannot distinguish Flisk's container from an unrelated listener (#694).
    if (httpStatus !== "unavailable") return httpStatus;
  }

  const containerName = sanitizeForShell(serviceName);
  // A run that already listed the containers matches the name in memory instead of spawning `docker ps` per service.
  if (runningContainers) {
    return runningContainers.some((name) => name.includes(containerName)) ? "running" : "stopped";
  }

  try {
    const result = await execSafe(
      "docker",
      ["ps", "--filter", `name=${containerName}`, "--format", "{{.Names}}"],
      { timeout: 5000 },
    );

    if (result && result.trim().length > 0) {
      return "running";
    }
  } catch (err: unknown) {
    report({ kind: "docker", message: `Could not check Docker for ${serviceName}` });
    logVerbose(`Docker check error details for ${serviceName}`, err);
  }

  return "stopped";
}

/**
 * The names of the running containers, read with one `docker ps` per `networks` run. Null when the daemon does not answer:
 * every per-service Docker lookup would fail the same way, so the run skips them behind a single warning.
 */
export interface RunningContainer {
  name: string;
  labels: string;
}

export async function listRunningContainers(): Promise<RunningContainer[] | null> {
  try {
    const output = await execSafe("docker", ["ps", "--format", "{{.Names}}\t{{.Labels}}"], {
      timeout: 5000,
    });
    return output
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0)
      .map((line) => {
        const tab = line.indexOf("\t");
        return tab === -1
          ? { name: line, labels: "" }
          : { name: line.slice(0, tab), labels: line.slice(tab + 1) };
      });
  } catch {
    return null;
  }
}

/** How many URL probes run at once, so a project with many services does not start them all together. */
const PROBE_CONCURRENCY = 8;

/** Maps `items` through `fn` with at most `limit` calls in flight; results keep the input order. */
async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index] as T, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** The one line a dead Docker produces, in place of one warning per service per check. */
const DOCKER_DOWN_WARNING = "Docker is not running, so every service is shown as stopped";

/**
 * The reachability word a local process's run state maps to: `ready` is the only state whose address answers. A pending
 * process (starting, restarting or waiting on a dependency) reports `unknown` rather than `stopped`, since it is not
 * confirmed down; `error` (the supervisor gave up) and `unknown` (no live run on record) are states where nothing listens.
 */
function nativeReachability(status: ResourceStatus | undefined): ServiceUrl["status"] {
  if (status === "ready") return "running";
  if (status === "pending") return "unknown";
  return "stopped";
}

/**
 * Collapse the per-service warnings: when every service's HTTP check failed, N identical "Could not reach" lines become
 * one "N URLs not reachable". Warnings from other checks stay one per line.
 */
function summarizeStatusWarnings(
  statusWarnings: readonly ServiceStatusWarning[],
  serviceCount: number,
): string[] {
  const httpFailures = statusWarnings.filter((warning) => warning.kind === "http");
  const others = statusWarnings
    .filter((warning) => warning.kind !== "http")
    .map((warning) => warning.message);
  if (serviceCount > 0 && httpFailures.length === serviceCount) {
    return [`${httpFailures.length} URLs not reachable`, ...others];
  }
  return statusWarnings.map((warning) => warning.message);
}

/** Formats the boxed header subtitle for `flisk networks`, handling both FLISK_SERVICE_BASE_URL and FLISK_PUBLIC_HOST. */
function formatNetworksHeaderSubtitle(
  isNative: boolean,
  baseDomain: string | undefined,
  httpPort: number | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (isNative) return "Local processes (no Docker, no Tilt)";
  if (baseDomain) return `Domain: http://${baseDomain}:${httpPort}`;
  if (env.FLISK_SERVICE_BASE_URL) return `Base URL: ${env.FLISK_SERVICE_BASE_URL}`;
  const publicHost = env.FLISK_PUBLIC_HOST;
  if (publicHost) {
    if (publicHost.includes("://")) return `Base URL: ${publicHost}`;
    let hasExplicitPort = false;
    try {
      hasExplicitPort = new URL(`http://${publicHost}`).port !== "";
    } catch {
      // Unparseable host string: display as given without appending a duplicate port.
      return `Domain: http://${publicHost}`;
    }
    const portSuffix = !hasExplicitPort && httpPort && httpPort !== 80 ? `:${httpPort}` : "";
    return `Domain: http://${publicHost}${portSuffix}`;
  }
  return `Domain: http://localhost${httpPort ? `:${httpPort}` : ""}`;
}

export const networksCommand = addProjectOption(
  attachNoPositionalHint(new Command("networks")),
  "networks",
)
  .description(
    "Show service URLs: Traefik routes, or localhost addresses in a local-process project",
  )
  .alias("urls")
  .alias("traefik")
  .option("-s, --stack <stack>", "Filter by stack name")
  .addOption(
    new Option("--json", "Output a versioned JSON response").conflicts(["jsonLegacy", "raw"]),
  )
  .addOption(
    new Option("--json-legacy", "Output the legacy JSON array (deprecated)").conflicts([
      "json",
      "raw",
    ]),
  )
  .addOption(new Option("--raw", "Output raw URLs only").conflicts(["json", "jsonLegacy"]))
  .addHelpText(
    "after",
    "\nExamples:\n  flisk networks\n  flisk networks --stack shop\n  flisk networks --raw\n  flisk networks --json",
  )
  .action(async (options) => {
    const action = async (): Promise<void> => {
      const projectRoot =
        options.json || options.jsonLegacy ? findProjectRoot() : requireProjectRoot();
      if (!projectRoot) {
        throw errorFactories.notInProject();
      }
      // A corrupt project.json must fail here, not fall back to a folder-derived name (#978).
      readProjectJson(projectRoot, { rejectInvalid: true });
      const discovery = createDiscoveryContext();
      if (options.stack !== undefined && !stackExists(options.stack, discovery.resources)) {
        const error = errorFactories.stackNotFound(options.stack, discovery.stackNames);
        if (options.json || options.jsonLegacy) throw error;
        error.exit();
      }
      const services = discovery.resources;
      // A project of `command` services runs as local processes: no Traefik runs, so each service answers on localhost
      // at its own port, and its state comes from the run on record, the same source `flisk status` reads.
      const nativeStates = isNativeProject(services)
        ? nativeServiceStates(
            projectRoot,
            services.map((s) => s.name),
          )
        : null;

      // A native run has no ingress port to plan and no Traefik labels to scan, so both probes are skipped.
      const hostPortPlan = nativeStates
        ? null
        : (readSavedHostPortPlan(projectRoot) ?? (await createHostPortPlan()));
      const httpPort = hostPortPlan?.ingressHttp;

      const routableServices = services.filter(isRoutableService);
      // Probe Docker once per run: a dead daemon makes every per-service lookup fail the same way, so the run emits one
      // warning and shows every service as stopped instead of repeating a warning per service per check.
      const runningContainers =
        nativeStates !== null || routableServices.length === 0
          ? undefined
          : await listRunningContainers();
      const dockerUp = runningContainers !== null;
      const runningNames = runningContainers?.map((container) => container.name);
      const runningLabels = runningContainers?.map((container) => container.labels);
      const warnings: string[] = [];
      const collectWarning = (message: string): void => {
        warnings.push(message);
      };

      // FLISK_SERVICE_BASE_URL sets the scheme, host and port `flisk up` prints; follow it so both commands agree.
      // FLISK_PUBLIC_HOST is the same kind of override (see getBaseDomain), so either one leaves the host to resolveServiceUrl.
      const baseDomain =
        nativeStates !== null || process.env.FLISK_SERVICE_BASE_URL || process.env.FLISK_PUBLIC_HOST
          ? undefined
          : determineDefaultDomain(dockerUp, collectWarning, projectRoot, runningLabels);
      const warningBuckets = routableServices.map((): ServiceStatusWarning[] => []);
      const servicesWithUrls: ServiceUrl[] = nativeStates
        ? services.flatMap((s) => {
            const { directUrl, containerPort } = buildServicePorts(s, undefined, {
              native: true,
            });
            // A local process with no port has no address at all, so it is not listed, the way an unrouted worker is not.
            if (directUrl === null) return [];
            return [
              {
                name: s.name,
                stack: s.stack,
                path: relativeResourceFolder(projectRoot, s.configPath),
                basePath: "/",
                url: directUrl,
                port: containerPort ?? undefined,
                status: nativeReachability(nativeStates[s.name]?.status),
              },
            ];
          })
        : await mapWithConcurrency(routableServices, PROBE_CONCURRENCY, async (s, index) => {
            const url = resolveServiceUrl(s, httpPort, baseDomain) ?? "";
            const resolvedPath = resolveServicePath(s);
            const basePath = resolvedPath.startsWith("/") ? resolvedPath : `/${resolvedPath}`;
            const port = s.config?.port;
            const status = dockerUp
              ? await checkServiceStatus(
                  s.name,
                  port,
                  url,
                  (warning) => warningBuckets[index]?.push(warning),
                  runningNames,
                )
              : "stopped";

            return {
              name: s.name,
              stack: s.stack,
              path: relativeResourceFolder(projectRoot, s.configPath),
              basePath,
              url,
              // A web UI is routed by Host header, so an IP URL would never reach its router.
              ...(process.platform === "win32" && !isWebUiBringYourOwn(s)
                ? {
                    loopbackUrl: `http://127.0.0.1:${httpPort}${basePath}`.replace(/\/$/, ""),
                  }
                : {}),
              port,
              status,
            };
          });

      const filteredServices = options.stack
        ? servicesWithUrls.filter((s) => s.stack === options.stack)
        : servicesWithUrls;

      // A native run probes nothing, so it collects no warnings.
      if (nativeStates === null) {
        if (dockerUp) {
          warnings.push(...summarizeStatusWarnings(warningBuckets.flat(), routableServices.length));
        } else {
          warnings.push(DOCKER_DOWN_WARNING);
        }
      }

      if (options.json) {
        // The envelope carries the warnings so an agent reading only stdout sees them; stderr stays clean.
        console.log(
          JSON.stringify(
            createMachineEnvelope({
              services: filteredServices,
              ...(warnings.length > 0 ? { warnings } : {}),
            }),
          ),
        );
        return;
      }

      // In every non-envelope mode the warnings go to stderr before the table, as they did before they were collected.
      for (const message of warnings) {
        console.warn(chalk.yellow(`⚠️ ${message}`));
      }

      if (options.jsonLegacy) {
        // The deprecated legacy array keeps its old indented form and has no field to carry the warnings.
        console.log(JSON.stringify(filteredServices, null, 2));
        return;
      }

      if (filteredServices.length === 0) {
        if (options.stack) {
          console.log(chalk.yellow(`⚠️ No routable services found in stack "${options.stack}"`));
        } else {
          console.log(chalk.yellow("⚠️ No routable services found"));
        }
        process.exit(0);
      }

      if (options.raw) {
        for (const service of filteredServices) {
          console.log(service.url);
          if (service.loopbackUrl) console.log(service.loopbackUrl);
        }
        process.exit(0);
      }
      printBoxedHeader(
        nativeStates ? "🌐  SERVICE ADDRESSES" : "🌐  TRAEFIK NETWORKS",
        formatNetworksHeaderSubtitle(Boolean(nativeStates), baseDomain, httpPort),
        DEFAULT_BOX_WIDTH,
      );

      // Group services by stack using discovery context's stack names for consistent ordering
      const stacks = new Map<string, ServiceUrl[]>();
      for (const stackName of discovery.stackNames) {
        const stackServices = filteredServices.filter((s) => s.stack === stackName);
        if (stackServices.length > 0) {
          stacks.set(stackName, stackServices);
        }
      }
      // Add unstacked services to 'default' group
      const unstackedServices = filteredServices.filter((s) => !s.stack);
      if (unstackedServices.length > 0) {
        stacks.set("default", unstackedServices);
      }

      let isFirstStack = true;
      for (const [stackName, stackServices] of stacks) {
        if (!isFirstStack) {
          console.log();
        }
        isFirstStack = false;

        const emoji = getStackEmoji(stackName);
        const stackTitle = `${emoji}  ${stackName.toUpperCase()} STACK`;

        console.log();
        console.log(chalk.bold.white(stackTitle));
        console.log(chalk.gray(formatBoxLine("━", DEFAULT_BOX_WIDTH - 4)));

        for (const service of stackServices) {
          const statusSymbol = getStatusIcon(service.status);
          const statusEmoji = colorizeByStatus(statusSymbol, service.status);

          const namePart = formatPadded(service.name, 22);
          // Only an http(s) address opens in a browser; a database's host:port is shown plain.
          const browserUrl = /^https?:\/\//.test(service.url);
          const urlPart =
            service.status === "running" && browserUrl
              ? chalk.cyan.underline(service.url)
              : chalk.gray(service.url); // Gray out URL if stopped

          const statusLabel =
            service.status !== "running" ? chalk.gray(` [${service.status}]`) : "";

          console.log(`  ${statusEmoji} ${chalk.white(namePart)}  ${urlPart}${statusLabel}`);
          if (service.loopbackUrl) {
            console.log(
              `     ${chalk.gray(`Loopback: ${service.loopbackUrl} (Host: ${new URL(service.url).hostname})`)}`,
            );
          }
        }
      }
      console.log();
      console.log(chalk.gray(formatBoxLine("─", DEFAULT_BOX_WIDTH - 2)));
      if (filteredServices.some((service) => /^https?:\/\//.test(service.url))) {
        console.log(chalk.gray("🖱️  Click any URL above to open in browser"));
      }
      console.log(
        chalk.gray("📊 Status: ") +
          chalk.green("✓ Running") +
          " | " +
          chalk.red("✗ Stopped") +
          " | " +
          chalk.gray("? Unknown"),
      );

      if (baseDomain === "localhost") {
        console.log();
        const projectConfig = readProjectConfig(projectRoot);
        const projectName = projectConfig.project.name;
        console.log(chalk.yellow("💡 Tip: Set custom domain with:"));
        console.log(chalk.cyan(`   export FLISK_PUBLIC_HOST=${projectName}.localhost`));
      }

      console.log();
    };

    if (options.json || options.jsonLegacy) {
      try {
        await action();
      } catch (error) {
        writeMachineError(error);
      }
      return;
    }
    await action();
  });
