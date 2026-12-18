// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { execFileSync, execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import type { CheckResult, DiscoveredResource, ProjectCapabilities } from "../../types/index.js";
import { isDatabaseCapabilityEnabled } from "../capabilities.js";
import { toComposeProjectName } from "../compose-project-name.js";
import { formatCount } from "../formatting.js";
import {
  type HostCommandCache,
  runCachedHostCommand,
  SHARED_DOCKER_PS,
} from "../host-command-cache.js";
import { toNamePortsLines } from "../host-port-config.js";
import { findProjectRoot } from "../paths.js";
import {
  findPortOwner,
  getPortSetting,
  mappingPublishesHostPort,
  type PortOwnerDetails,
} from "../port-owner.js";
import { isApiServiceType } from "../resource-kind.js";
import { redactProjectText } from "../secret-redaction.js";
import { healthCheckPathOf, isHealthCheckDisabled } from "../service-manifest.js";
import { getProjectName, type HealthProbe } from "../service-urls.js";
import { discoverResourcesFromRoot } from "../services.js";
import type { SmokeResult } from "../smoke.js";
import { findOnPath } from "../which.js";
import {
  createDoctorSourceScan,
  type DoctorSourceScan,
  HEALTH_SOURCE_EXTENSIONS,
} from "./source-scan.js";
import { npmrcPointsAtVerdaccio, projectExpectsVerdaccio } from "./verdaccio-project.js";

export { projectConfigEnablesVerdaccio, projectExpectsVerdaccio } from "./verdaccio-project.js";

export const EXEC_TIMEOUT_MS = 10_000;
const REGISTRY_PROBE_TIMEOUT_MS = 3_000;
const DEFAULT_VERDACCIO_URL = "http://localhost:4873";

export const HOST_PORT_FIXES = {
  port80: "Stop the process bound to port 80, or stop local nginx/caddy. Then: flisk doctor",
  port5432: "Stop local Postgres or change the host port. Then: flisk doctor",
} as const;

/**
 * Quote a value for a POSIX shell command line. JSON.stringify is not enough:
 * inside double quotes `$(...)`, backticks and `$VAR` are still expanded.
 */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function runHostCommand(
  exec: typeof execSync,
  command: string,
  args: string[],
  shellCommand: string,
  options: { stdio?: "pipe"; encoding: "utf-8"; timeout: number },
  cache?: HostCommandCache,
): string {
  return runCachedHostCommand(cache, shellCommand, options, () => {
    // A supplied custom executor wins on every platform, including Windows.
    if (process.platform === "win32" && exec === execSync) {
      return execFileSync(findOnPath(command) ?? command, args, {
        ...options,
        windowsHide: true,
      });
    }
    return exec(shellCommand, options);
  });
}

/** Host ports Traefik publishes for local ingress. Without these, app routes never come up. */
export const INGRESS_PORTS = [80, 443] as const;

export function toComposeProjectPrefix(projectName: string): string {
  return toComposeProjectName(projectName);
}

export interface PublishedPortHolder {
  name: string;
  image?: string;
  ports: string;
  publishedPorts: number[];
}

/**
 * Parse `docker ps --format '{{.Names}}\t{{.Image}}\t{{.Ports}}'` lines into containers that
 * publish specific host ports (e.g. 0.0.0.0:80->80/tcp).
 */
export function parsePublishedPortHolders(
  dockerPsOutput: string,
  ports: readonly number[],
): PublishedPortHolder[] {
  const wanted = new Set(ports);
  const holders: PublishedPortHolder[] = [];

  for (const line of dockerPsOutput.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // Format: name<TAB>image<TAB>ports (image is optional for older callers: name<TAB>ports).
    const fields = trimmed.split("\t");
    const name = fields[0] ?? trimmed;
    const portsField = fields.length >= 3 ? (fields[2] ?? "") : (fields[1] ?? "");
    const image = fields.length >= 3 ? fields[1]?.trim() || undefined : undefined;
    const publishedPorts: number[] = [];

    for (const port of wanted) {
      // Mappings are "[ip:]hostPort->container/proto" or a same-number range; never match a
      // longer number such as 1080-> for port 80.
      const published = portsField
        .split(/[\s,]+/)
        .some((mapping) => mappingPublishesHostPort(mapping, port));
      if (published) {
        publishedPorts.push(port);
      }
    }

    if (publishedPorts.length > 0) {
      holders.push({ name, image, ports: portsField, publishedPorts });
    }
  }

  return holders;
}

export function isOwnIngressContainer(containerName: string, projectPrefix: string): boolean {
  const name = containerName.toLowerCase();
  const prefix = projectPrefix.toLowerCase();
  // flisk_project_traefik, flisk_project-traefik-1, etc.
  return name === `${prefix}_traefik` || name.startsWith(`${prefix}_traefik`);
}

export function findForeignIngressHolders(
  holders: PublishedPortHolder[],
  projectPrefix: string,
): PublishedPortHolder[] {
  return holders.filter((holder) => !isOwnIngressContainer(holder.name, projectPrefix));
}

/**
 * When the project uses a local Verdaccio registry, fail early with a clear
 * fix instead of only showing truncated ImageBuild exit codes later.
 */
export function checkPrivateNpmRegistry(
  exec: typeof execSync = execSync,
  projectRoot: string = findProjectRoot() ?? process.cwd(),
  registryUrl: string = process.env.VERDACCIO_URL ??
    process.env.NPM_REGISTRY_URL ??
    DEFAULT_VERDACCIO_URL,
  verdaccioLicensed = true,
  commandCache?: HostCommandCache,
): CheckResult {
  if (!verdaccioLicensed && !npmrcPointsAtVerdaccio(projectRoot)) {
    return {
      name: "Private npm registry",
      didPass: null,
      isSkipped: true,
      message:
        "Verdaccio is enabled in the project config but needs a Premium license, so Flisk will not start it - skipped",
    };
  }

  if (!projectExpectsVerdaccio(projectRoot)) {
    return {
      name: "Private npm registry",
      didPass: null,
      isSkipped: true,
      message: "Private npm registry (Verdaccio) not enabled for this project - skipped",
    };
  }

  let containerRunning = false;
  try {
    // With a cache, ask the one docker ps the port plan shares, through the supplied executor.
    const names = commandCache
      ? toNamePortsLines(
          runHostCommand(
            exec,
            "docker",
            [...SHARED_DOCKER_PS.args],
            SHARED_DOCKER_PS.shellCommand,
            { stdio: "pipe", encoding: "utf-8", timeout: SHARED_DOCKER_PS.timeoutMs },
            commandCache,
          ),
        )
          .split("\n")
          .map((line) => line.split("|")[0])
          .join("\n")
      : runHostCommand(
          exec,
          "docker",
          ["ps", "--format", "{{.Names}}"],
          "docker ps --format '{{.Names}}'",
          {
            stdio: "pipe",
            encoding: "utf-8",
            timeout: EXEC_TIMEOUT_MS,
          },
        );
    containerRunning = /verdaccio/i.test(names);
  } catch {
    // Docker may be down; other doctor checks cover that.
  }

  let httpOk = false;
  let httpDetail = "";
  try {
    // curl is more reliable than fetch in the compiled CLI binary environments.
    const probe =
      process.platform === "win32"
        ? execFileSync(
            // A bare name would be resolved through PATH at spawn time.
            findOnPath("curl.exe") ?? "",
            ["-fsS", "-o", "NUL", "-w", "%{http_code}", "--max-time", "2", registryUrl],
            {
              stdio: "pipe",
              encoding: "utf-8",
              timeout: REGISTRY_PROBE_TIMEOUT_MS + 1_000,
              windowsHide: true,
            },
          ).trim()
        : exec(`curl -fsS -o /dev/null -w '%{http_code}' --max-time 2 ${shellQuote(registryUrl)}`, {
            stdio: "pipe",
            encoding: "utf-8",
            timeout: REGISTRY_PROBE_TIMEOUT_MS + 1_000,
          }).trim();
    httpOk = /^[23]\d\d$/.test(probe);
    httpDetail = `HTTP ${probe}`;
  } catch (error) {
    httpDetail = error instanceof Error ? error.message.slice(0, 120) : "request failed";
  }

  if (httpOk) {
    return {
      name: "Private npm registry",
      didPass: true,
      message: `Private npm registry reachable at ${registryUrl}${
        containerRunning ? " (verdaccio container running)" : ""
      }`,
    };
  }

  if (containerRunning) {
    return {
      name: "Private npm registry",
      didPass: false,
      message: `Verdaccio container is running but ${registryUrl} is not responding (${httpDetail}). ImageBuilds that install @scoped packages will fail with ConnectionRefused downloading package manifest.`,
      fix: "Check `docker logs` for the verdaccio container, confirm port 4873 is published, then re-run `flisk doctor`.",
    };
  }

  return {
    name: "Private npm registry",
    didPass: false,
    message: `Private npm registry (Verdaccio) is not reachable at ${registryUrl}. Docker ImageBuilds will fail with ConnectionRefused downloading package manifests for @flisk-sh/* and project-scoped packages.`,
    fix: "Start the registry with `bun run verdaccio:start`, publish packages with `bun run publish:all`, then `tilt trigger` failed resources or re-run `flisk up`.",
  };
}

/**
 * Fail when another container already owns Traefik's host ports (80/443).
 * This is the exact failure mode that leaves apps never scheduled while doctor
 * previously reported "Environment ready".
 */
export function checkIngressPorts(
  exec: typeof execSync = execSync,
  projectName: string = getProjectName(),
  ports: readonly number[] = INGRESS_PORTS,
  options?: {
    gateway?: boolean;
    capabilities?: ProjectCapabilities;
    commandCache?: HostCommandCache;
  },
): CheckResult {
  if (options?.gateway === false || options?.capabilities?.gateway === false) {
    return {
      name: "Ingress Ports",
      didPass: null,
      isSkipped: true,
      message: "Gateway capability disabled - skipped ingress port check",
    };
  }
  const projectPrefix = toComposeProjectPrefix(projectName);
  let dockerPs = "";

  try {
    dockerPs = runHostCommand(
      exec,
      "docker",
      [...SHARED_DOCKER_PS.args],
      SHARED_DOCKER_PS.shellCommand,
      {
        stdio: "pipe",
        encoding: "utf-8",
        timeout: EXEC_TIMEOUT_MS,
      },
      options?.commandCache,
    );
  } catch {
    return {
      name: "Ingress Ports",
      didPass: null,
      isSkipped: true,
      message: "Docker not available - skipped ingress port check",
    };
  }

  const holders = parsePublishedPortHolders(dockerPs, ports);
  const foreign = findForeignIngressHolders(holders, projectPrefix);

  if (foreign.length === 0) {
    const own = holders.filter((holder) => isOwnIngressContainer(holder.name, projectPrefix));
    if (own.length > 0) {
      return {
        name: "Ingress Ports",
        didPass: true,
        message: `Ingress ports ${ports.join("/")} held by this project's Traefik (${own
          .map((h) => h.name)
          .join(", ")})`,
      };
    }
    return {
      name: "Ingress Ports",
      didPass: true,
      message: `Ingress ports ${ports.join("/")} are free for Traefik`,
    };
  }

  const details = foreign
    .map((holder) => {
      const ports = holder.publishedPorts.join(", ");
      return `${holder.name} (host ports ${ports})`;
    })
    .join("\n    ");

  const firstForeign = foreign[0];
  const firstPort = firstForeign?.publishedPorts[0] ?? ports[0];
  const observed: PortOwnerDetails = {
    ownerType: "docker",
    type: "docker",
    kind: "docker",
    port: firstPort,
    container: firstForeign?.name,
    name: firstForeign?.name,
    image: firstForeign?.image,
    setting: getPortSetting(firstPort),
  };

  return {
    name: "Ingress Ports",
    didPass: false,
    message: `Traefik cannot bind ingress ports because another container already owns them:\n    ${details}${
      observed.image ? `\n    Image: ${observed.image}` : ""
    }${observed.setting ? `\n    Configuration: ${observed.setting} controls this port.` : ""}`,
    fix: `Stop the foreign container(s), e.g. \`docker stop ${foreign[0]?.name}\`, or shut down the other Flisk/Tilt project using that Traefik. Then re-run \`flisk up\`.${
      observed.setting ? ` Or change ${observed.setting} to an available port.` : ""
    }`,
    observed,
  };
}

/** Host ports the generated stack publishes: Traefik (80, 443) and Postgres (5432). */
export const HOST_PORTS: Record<number, string> = {
  80: "HTTP",
  443: "HTTPS",
  5432: "Postgres",
};

type PortState = "free" | "in-use" | "unknown";

function probeAddress(port: number, host: string): Promise<PortState> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", (err: NodeJS.ErrnoException) =>
      // EACCES: ports below 1024 need root on Linux, so we can't tell.
      resolve(err.code === "EADDRINUSE" ? "in-use" : "unknown"),
    );
    server.once("listening", () => server.close(() => resolve("free")));
    server.listen(port, host);
  });
}

/**
 * Probes both the wildcard and loopback address: on macOS, a Homebrew Postgres
 * bound to 127.0.0.1 only is invisible to a wildcard-only bind. Sequential, not
 * concurrent: on Linux, binding 0.0.0.0 and 127.0.0.1 to the same port at the
 * same time makes the second bind fail with EADDRINUSE against *our own first
 * probe*, reporting every free port as taken. Binding 0.0.0.0 first and closing
 * it before trying 127.0.0.1 avoids that self-collision on every platform.
 */
export async function probeHostPort(port: number): Promise<PortState> {
  // Several `flisk project` E2E tests can run at once. Their preflight probes
  // briefly bind the same port, so an EADDRINUSE can be another probe rather
  // than a service. Retry once after those short-lived binds have closed.
  for (let attempt = 0; attempt < 2; attempt++) {
    const wildcard = await probeAddress(port, "0.0.0.0");
    if (wildcard === "unknown") return wildcard;
    if (wildcard === "free") {
      const loopback = await probeAddress(port, "127.0.0.1");
      if (loopback === "free" || loopback === "unknown") return loopback;
    }
    if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return "in-use";
}

/** What an HTTP status from a service's health URL means, in the words a user needs. */
function describeProbeFailure(probe: HealthProbe): string {
  const { status } = probe;
  if (status === undefined) return probe.error ?? "no response";
  if (status === 404) {
    return "HTTP 404: Traefik is answering but has no route for this URL (container not started yet, or not running)";
  }
  if (status === 502 || status === 503 || status === 504) {
    return `HTTP ${status}: Traefik found the route but the container isn't answering (still starting, or unhealthy)`;
  }
  return `HTTP ${status}`;
}

/**
 * Turns health-URL probes into a doctor result.
 *
 * "Nothing answered" (connection refused or timeout on every probe) means the
 * stack is down or Traefik never bound the ingress port, so the check is
 * skipped. Any HTTP response counts as an answer, including a 404 or 502 from
 * Traefik: that means the ingress is up and the service behind it is not
 * reachable, which is a failure. Treating only 2xx as "responded" reported a
 * running Traefik with no route as "Traefik never bound" and skipped the check.
 *
 * `ingressPort` is the port the running stack actually chose (the ping port):
 * when 80 was taken, Flisk falls back (for example to 8080), and the hint must
 * name that port, not :80 (#698). It defaults to 80 for callers that do not know.
 */
export function summarizeServiceProbes(probes: HealthProbe[], ingressPort?: number): CheckResult {
  const answered = probes.filter((probe) => probe.status !== undefined);
  const failed = probes.filter((probe) => !probe.ok);

  if (answered.length === 0) {
    const port = ingressPort ?? 80;
    return {
      name: "Service Health",
      didPass: null,
      isSkipped: true,
      message: `No services responded - skipped ping of ${formatCount(probes.length, "service")} (stack may be down, or Traefik never bound :${port})`,
      fix: `If \`flisk up\` is already running, check Traefik/port ${port} in the Tilt UI. Otherwise start with: flisk up`,
    };
  }

  if (failed.length === 0) {
    return {
      name: "Service Health",
      didPass: true,
      message: `All ${formatCount(probes.length, "service")} responding on /health`,
    };
  }

  const details = failed
    .map((probe) => `${probe.name} (${describeProbeFailure(probe)})\n      ${probe.url}`)
    .join("\n    ");
  const notRouted = failed.some((probe) => probe.status === 404);

  return {
    name: "Service Health",
    didPass: false,
    message: `${formatCount(failed.length, "service")} not healthy (${probes.length - failed.length}/${probes.length} healthy):\n    ${details}`,
    fix: notRouted
      ? "If `flisk up` just started, images may still be building: re-run `flisk doctor` in a minute. Otherwise check `docker ps` and the resource in the Tilt UI, and compare `flisk networks` with the URL above."
      : "Check container state and routing: docker ps, then flisk networks to compare the advertised URLs against Traefik's routers",
  };
}

/**
 * Summarizes the read-only smoke checks. A 404 here usually means the service never registered the route its service.json
 * names, which the health ping cannot see because /health answers regardless.
 */
export function summarizeSmokeResults(results: SmokeResult[]): CheckResult {
  if (results.length === 0) {
    return {
      name: "Service Smoke",
      didPass: null,
      isSkipped: true,
      message: "No read-only smoke checks declared",
    };
  }
  const failed = results.filter((result) => !result.ok);
  if (failed.length === 0) {
    return {
      name: "Service Smoke",
      didPass: true,
      message: `All ${formatCount(results.length, "service")} pass their smoke checks`,
    };
  }
  const details = failed.map((result) => result.failure ?? `${result.name}: failed`).join("\n    ");
  return {
    name: "Service Smoke",
    didPass: false,
    message: `${formatCount(failed.length, "service")} failing a smoke check (${results.length - failed.length}/${results.length} passing):\n    ${details}`,
    fix: 'Add the route the smoke step expects, or correct its "path" in the service.json "smoke" block. Then re-run flisk doctor.',
  };
}

/**
 * Flags advertised links that answer 404. Only a 404 counts: a route that answers with any other status is reachable, and many APIs
 * have no root route, so this is a warning and never fails the run on its own.
 */
export function summarizeAdvertisedProbes(probes: HealthProbe[]): CheckResult {
  const answered = probes.filter((probe) => probe.status !== undefined);
  if (answered.length === 0) {
    return {
      name: "Advertised Endpoints",
      didPass: null,
      isSkipped: true,
      message: "No services responded - skipped advertised endpoint check",
    };
  }
  const dead = answered.filter((probe) => probe.status === 404);
  if (dead.length === 0) {
    return {
      name: "Advertised Endpoints",
      didPass: true,
      message: `${formatCount(answered.length, "advertised endpoint")} reachable`,
    };
  }
  const details = dead.map((probe) => `${probe.name} (404)\n      ${probe.url}`).join("\n    ");
  return {
    name: "Advertised Endpoints",
    didPass: true,
    isWarning: true,
    message: `${formatCount(dead.length, "advertised link")} ${dead.length === 1 ? "returns" : "return"} 404 (the service may be healthy, but nothing answers at this exact path):\n    ${details}`,
    fix: 'Nothing handles this exact path, so opening the link shows a 404 even when /health is fine. If this API has no root route, you can leave it. Otherwise add a GET route for it (for example one that returns the service name), or declare a read-only "smoke" step on a real route in service.json. The URL flisk networks and the Flisk App print stays the same until the CLI changes how it reports it.',
  };
}

/**
 * Catches host ports taken by something other than this project's containers,
 * most often a local Postgres on 5432 or a web server on 80. Docker-held 80/443
 * are reported by checkIngressPorts, so only 5432 is checked against other
 * containers here.
 */
export async function checkHostPorts(
  exec: typeof execSync = execSync,
  projectName: string = getProjectName(),
  probe: (port: number) => Promise<PortState> = probeHostPort,
  options?: Record<string, unknown>,
  findOwner: (port: number) => PortOwnerDetails | null = (port) => findPortOwner(port),
  commandCache?: HostCommandCache,
): Promise<CheckResult> {
  const root = findProjectRoot();
  const dbEnabled = isDatabaseCapabilityEnabled(root ?? process.cwd(), options);
  // Postgres is the most common environment blocker and must be surfaced first when enabled.
  const ports = dbEnabled ? [5432, 80, 443] : [80, 443];
  const inUse: number[] = [];
  for (const port of ports) {
    if ((await probe(port)) === "in-use") inUse.push(port);
  }
  if (inUse.length === 0) {
    return {
      name: "Host Ports",
      didPass: true,
      message: `Host ports ${ports.join(", ")} are free`,
    };
  }

  let dockerPs = "";
  try {
    dockerPs = runHostCommand(
      exec,
      "docker",
      [...SHARED_DOCKER_PS.args],
      SHARED_DOCKER_PS.shellCommand,
      {
        stdio: "pipe",
        encoding: "utf-8",
        timeout: EXEC_TIMEOUT_MS,
      },
      commandCache,
    );
  } catch {
    // Can't attribute ports without Docker; treat them as held by the host.
  }
  const holders = parsePublishedPortHolders(dockerPs, inUse);
  const prefix = toComposeProjectPrefix(projectName).toLowerCase();
  const isOwn = (name: string) => {
    const lower = name.toLowerCase();
    return lower.startsWith(`${prefix}_`) || lower.startsWith(`${prefix}-`);
  };

  const problems: string[] = [];
  let detectedOwner: PortOwnerDetails | null = null;
  for (const port of inUse) {
    const holder = holders.find((h) => h.publishedPorts.includes(port));
    if (!holder) {
      const owner = findOwner(port);
      if (owner && owner.ownerType === "process") {
        detectedOwner ??= owner;
        problems.push(
          `${port} (${HOST_PORTS[port]}) is used by process ${owner.process} (pid ${owner.pid})`,
        );
      } else {
        const detail = port === 5432 ? "; inspect it with lsof -nP -iTCP:5432" : "";
        problems.push(
          `${port} (${HOST_PORTS[port]}) is used by a program on this machine${detail}`,
        );
      }
    } else if (port === 5432 && !isOwn(holder.name)) {
      detectedOwner ??= {
        ownerType: "docker",
        type: "docker",
        kind: "docker",
        port,
        container: holder.name,
        name: holder.name,
        image: holder.image,
      };
      problems.push(`${port} (${HOST_PORTS[port]}) is published by container ${holder.name}`);
    }
  }
  if (problems.length === 0) {
    return {
      name: "Host Ports",
      didPass: true,
      message: "Host ports are held by this project",
    };
  }

  const first = inUse.find((port) => problems.some((p) => p.startsWith(`${port} `))) ?? inUse[0];
  let fix: string;
  // Ports 80 and 5432 are probed at fixed numbers here, so no FLISK_*_PORT
  // setting moves them; only name the owner to stop.
  if (detectedOwner?.ownerType === "docker") {
    fix = `Manually stop the conflicting container (docker stop ${detectedOwner.container}). Then: flisk doctor`;
  } else if (detectedOwner?.ownerType === "process") {
    fix = `Manually stop the conflicting process (PID ${detectedOwner.pid}). Then: flisk doctor`;
  } else if (first === 80) {
    fix = HOST_PORT_FIXES.port80;
  } else if (first === 5432) {
    fix = HOST_PORT_FIXES.port5432;
  } else {
    fix = `Stop the process bound to port ${first}. Then: flisk doctor`;
  }
  return {
    name: "Host Ports",
    didPass: false,
    message: `Ports Flisk needs are taken:\n    ${problems.join("\n    ")}`,
    fix,
    ...(detectedOwner ? { observed: detectedOwner } : {}),
  };
}

/**
 * Best-effort root cause for runtime crashes when buildHistory has no error.
 * Reads recent docker logs for the matching container name.
 */
export function probeContainerRuntimeError(
  resourceName: string,
  exec: typeof execSync = execSync,
  projectName: string = getProjectName(),
): string | null {
  try {
    const names = runHostCommand(
      exec,
      "docker",
      ["ps", "-a", "--format", "{{.Names}}"],
      "docker ps -a --format '{{.Names}}'",
      {
        stdio: "pipe",
        encoding: "utf-8",
        timeout: EXEC_TIMEOUT_MS,
      },
    )
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);

    // Compose names the container <project>-<stack>-autogenerated-<resource>-1. Prefer this project's
    // container: another Flisk project can run a stack with the same name on the same Docker daemon.
    const composeSuffix = `-autogenerated-${resourceName}-1`;
    const match =
      names.find((name) => name === resourceName) ??
      names.find((name) => name.startsWith(`${projectName}-`) && name.endsWith(composeSuffix)) ??
      names.find((name) => name.endsWith(composeSuffix)) ??
      names.find((name) => name.includes(resourceName));
    if (!match) return null;

    // The excerpts below are quoted in the report, so the log is masked before anything is read from it.
    const logs = redactProjectText(
      runHostCommand(
        exec,
        "docker",
        ["logs", "--tail", "120", match],
        `docker logs --tail 120 ${shellQuote(match)} 2>&1`,
        {
          stdio: "pipe",
          encoding: "utf-8",
          timeout: EXEC_TIMEOUT_MS,
        },
      ),
    );

    if (/getaddrinfo ENOTFOUND/i.test(logs) && /kafka:9092/i.test(logs)) {
      return "runtime crash: Kafka broker unreachable (getaddrinfo ENOTFOUND kafka:9092)";
    }
    if (/ECONNREFUSED/i.test(logs) && /kafka/i.test(logs)) {
      return "runtime crash: Kafka connection refused";
    }
    const refusedPkg = logs.match(
      /ConnectionRefused downloading package manifest (@[A-Za-z0-9._/-]+)/i,
    );
    if (refusedPkg?.[1]) {
      return `runtime/build log: private registry ConnectionRefused for ${refusedPkg[1]}`;
    }

    // Zod env/config validation: pull required field paths from the dump.
    if (/ZodError/i.test(logs)) {
      const requiredPaths = [...logs.matchAll(/"path"\s*:\s*\[\s*"([^"]+)"\s*\]/g)].map(
        (match) => match[1],
      );
      const uniquePaths = [...new Set(requiredPaths)].slice(0, 6);
      if (uniquePaths.length > 0) {
        return `runtime crash: ZodError missing required config/env: ${uniquePaths.join(", ")}`;
      }
      return "runtime crash: ZodError during config/env validation";
    }

    // Prefer structured app failures over random source lines that contain "error =".
    const structured =
      logs.match(/error:\s+Failed to [^:\n]+[^\n]{0,120}/i)?.[0] ??
      logs.match(/Failed to (?:start|initialize) [^\n]{0,120}/i)?.[0] ??
      logs.match(/^[ \t]*error:\s+[^\n]{0,160}/im)?.[0];
    if (structured) {
      return `runtime crash: ${structured.replace(/\s+/g, " ").trim().slice(0, 180)}`;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * The two paths a backend is probed on, resolved like the engine does:
 * the container healthcheck uses `healthCheckPath` (default /health), and
 * Traefik's load balancer uses `traefik.healthCheck`, defaulting to the
 * container's path.
 */
export function resolveHealthPaths(config: DiscoveredResource["config"]): {
  container: string;
  traefik: string;
} {
  const container = healthCheckPathOf(config) || "/health";
  return { container, traefik: config?.traefik?.healthCheck || container };
}

export interface MissingHealthRoute {
  name: string;
  healthPath: string;
  /** Which probe hits this path, for the message. */
  usedBy: string;
}

/**
 * Backends whose source never mentions a path they are probed on as a string
 * literal ('/health', "/health" or `/health`). Covers Hono, Express, Elysia,
 * Fastify and hand-rolled `url.pathname === "/health"` checks. Services
 * without a src/ directory are skipped, since there is nothing to read.
 */
export function findMissingHealthRoutes(
  resources: DiscoveredResource[],
  scan: DoctorSourceScan = createDoctorSourceScan(),
): MissingHealthRoute[] {
  const missing: MissingHealthRoute[] = [];
  for (const resource of resources) {
    if (!isApiServiceType(resource.config?.appType)) continue;
    if (isHealthCheckDisabled(resource.config)) continue;
    const srcDir = join(resource.path, "src");
    if (!existsSync(srcDir)) continue;
    // Legacy health-walker semantics: test exclusion by basename only, and
    // unreadable directories/files surface as errors instead of empty content.
    const files = scan.listSourceFiles(srcDir, HEALTH_SOURCE_EXTENSIONS, {
      testFiles: "basename",
      throwOnListError: true,
    });
    if (files.length === 0) continue;
    const sources = files.map((file) => scan.readTextStrict(file));

    const { container, traefik } = resolveHealthPaths(resource.config);
    const probes =
      container === traefik
        ? [{ path: container, usedBy: "container and Traefik healthchecks" }]
        : [
            { path: container, usedBy: "container healthcheck" },
            { path: traefik, usedBy: "Traefik healthcheck" },
          ];
    for (const { path, usedBy } of probes) {
      const literals = ["'", '"', "`"].map((q) => `${q}${path}${q}`);
      if (!sources.some((source) => literals.some((literal) => source.includes(literal)))) {
        missing.push({ name: resource.name, healthPath: path, usedBy });
      }
    }
  }
  return missing;
}

/**
 * A backend without its health route never passes the container healthcheck,
 * so Traefik never routes to it and every request gets a 404 - after a slow
 * image build, with nothing in `flisk up` saying why. Catch it before starting.
 */
export function checkHealthRoutes(
  projectRoot: string = findProjectRoot() ?? process.cwd(),
  scan: DoctorSourceScan = createDoctorSourceScan(),
): CheckResult {
  let resources: DiscoveredResource[] = [];
  try {
    resources = discoverResourcesFromRoot(projectRoot);
  } catch {
    return {
      name: "Health Routes",
      didPass: null,
      isSkipped: true,
      message: "Could not read services - skipped health route check",
    };
  }
  const backends = resources.filter((r) => isApiServiceType(r.config?.appType));
  if (backends.length === 0) {
    return {
      name: "Health Routes",
      didPass: null,
      isSkipped: true,
      message: "No backend services to check",
    };
  }

  const missing = findMissingHealthRoutes(backends, scan);
  if (missing.length === 0) {
    return {
      name: "Health Routes",
      didPass: true,
      message: `All ${formatCount(backends.length, "backend")} define their health route`,
    };
  }

  const details = missing
    .map((m) => `${m.name}: no "${m.healthPath}" route in src/ (probed by the ${m.usedBy})`)
    .join("\n    ");
  return {
    name: "Health Routes",
    didPass: false,
    message: `Backends without a health route (the container never turns healthy, so Traefik returns 404):\n    ${details}`,
    fix:
      `Add the route, e.g. for Hono: app.get("${missing[0]?.healthPath}", (c) => c.json({ status: "ok" })). ` +
      'To use a different path, set "healthCheckPath" (container healthcheck) or "traefik.healthCheck" (Traefik) in its service.json.',
  };
}
