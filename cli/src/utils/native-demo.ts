// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { execFile, spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import chalk from "chalk";
import { loadTemplate } from "../generator/template-engine.js";
import type { CliInvocation } from "./cli-invocation.js";
import { isKiriHost } from "./container-engine.js";
import { createDemoStage, type DemoPhase, type DemoPhaseStatus } from "./demo-stage.js";
import { FliskError } from "./errors.js";
import { isPortListening, isProcessAlive, readNativeRunState } from "./native-runtime.js";
import { parseStackEnvelope, type StackOutcome } from "./one-command.js";
import { openUrl } from "./url-actions.js";
import { findOnPath } from "./which.js";

/**
 * `flisk demo` without Docker: when Docker or Tilt is not ready (or on native Windows, or with `--no-docker`), the demo writes a
 * three-service app from the CLI package's templates and starts it as local processes: a website, a menu and orders API, and a
 * kitchen worker with no port that cooks the orders placed on the page. The menu is a file in the demo folder that the user can
 * edit. It needs only Node, no git clone, no Bun and no network, so the first command a new user runs ends in a working stack.
 */

/** The demo folder under ~/.flisk, next to the Docker demo's flisk-demo. */
export const NATIVE_DEMO_DIR = "flisk-demo-native";
/** Forces the demo without Docker even when Docker and Tilt are ready. Not in the help: the demo picks it by itself. */
export const NO_DOCKER_FLAG = "--no-docker";
/** Written into the demo folder, so a rerun knows the folder is the demo's and may rewrite its files. */
const MARKER = join(".flisk", "demo-native.json");
const TEMPLATE_FILES = [
  "api/server.mjs",
  "web/server.mjs",
  "web/index.html",
  "kitchen/worker.mjs",
] as const;
/** The menu the user edits. Written only when it is missing, so a rerun keeps their changes. */
export const NATIVE_DEMO_MENU = "data/menu.json";
/** The services the demo starts, in the order the stage counts them. */
export const NATIVE_DEMO_SERVICES = ["api", "web", "kitchen"] as const;
const DEFAULT_PORTS = { api: 4000, web: 3000 } as const;

export interface DemoPorts {
  api: number;
  web: number;
}

/** What the container check runs, injectable so the decision is testable without Docker. */
export interface ContainerProbe {
  onPath(command: string): string | null;
  succeeds(command: string, args: string[]): Promise<boolean>;
}

/** Exits 0 on the Node.js versions that Prisma 7 installs on: ^20.19 || ^22.12 || >=24. */
export const PRISMA_NODE_CHECK =
  "const [a, b] = process.versions.node.split('.').map(Number); process.exit((a === 20 && b >= 19) || (a === 22 && b >= 12) || a >= 24 ? 0 : 1)";

const defaultProbe: ContainerProbe = {
  onPath: findOnPath,
  succeeds: (command, args) =>
    new Promise((resolve) => {
      execFile(command, args, { timeout: 10_000, windowsHide: true }, (error) => resolve(!error));
    }),
};

/** Why the Docker + Tilt demo cannot run here, or null when Docker is running and Compose and Tilt are installed. */
export async function containerDemoProblem(
  probe: ContainerProbe = defaultProbe,
): Promise<string | null> {
  if (!probe.onPath("docker")) return "Docker is not installed";
  if (!(await probe.succeeds("docker", ["info"]))) return "Docker is not running";
  if (!(await probe.succeeds("docker", ["compose", "version"]))) {
    return "the Docker Compose plugin is not installed";
  }
  if (!probe.onPath("tilt")) return "Tilt is not installed";
  return null;
}

/**
 * Why the Node.js on PATH cannot install the full demo, or null. The demo uses Prisma 7, whose install script refuses other
 * versions, while the CLI itself runs from Node 20.9. Without a `node` on PATH, Bun runs that script and accepts it.
 */
async function nodeDemoProblem(probe: ContainerProbe = defaultProbe): Promise<string | null> {
  if (!probe.onPath("node") || (await probe.succeeds("node", ["-e", PRISMA_NODE_CHECK]))) {
    return null;
  }
  return "the full demo needs Node.js 20.19+, 22.12+ or 24+";
}

/**
 * Why `flisk demo` runs without Docker, or null for the full Docker + Tilt demo. The flag and the platform are decided before
 * Docker is probed, so `--no-docker` and native Windows never wait on `docker info`.
 */
export async function nativeDemoReason(input: {
  argv: readonly string[];
  platform: string;
  env: NodeJS.ProcessEnv;
  probe?: ContainerProbe;
  /** The Docker CLI's active context, when it is not in `env`. */
  kiriContext?: string;
}): Promise<string | null> {
  if (input.argv.includes(NO_DOCKER_FLAG)) return `${NO_DOCKER_FLAG} was passed`;
  if (input.platform === "win32" && input.env.FLISK_ALLOW_NATIVE_WINDOWS !== "1") {
    return "the full demo on Windows runs in WSL2";
  }
  // Kiri 0.2.1 cannot run the demo's image builds (`bun install` inside a build step fails, libracoder/kiri#330), so the first
  // command a new user runs would stall for 14 minutes. FLISK_DEMO_ON_KIRI=1 runs the full demo there anyway, to test a newer Kiri.
  if (input.env.FLISK_DEMO_ON_KIRI !== "1" && isKiriHost(input.env, input.kiriContext)) {
    return "Kiri cannot build the full demo yet";
  }
  return (await containerDemoProblem(input.probe)) ?? (await nodeDemoProblem(input.probe));
}

/** The first port from `start` that nothing listens on. */
export async function findFreePort(
  start: number,
  isTaken: (port: number) => Promise<boolean> = isPortListening,
  exclude: readonly number[] = [],
  attempts = 100,
): Promise<number> {
  for (let port = start; port < start + attempts; port += 1) {
    if (!exclude.includes(port) && !(await isTaken(port))) return port;
  }
  throw new FliskError(`No free port between ${start} and ${start + attempts - 1}`, [
    "Stop a program that listens on one of these ports, then run flisk demo again",
  ]);
}

/** Free ports for the two services, starting from 4000 for the API and 3000 for the website. */
export async function pickDemoPorts(
  isTaken: (port: number) => Promise<boolean> = isPortListening,
): Promise<DemoPorts> {
  const api = await findFreePort(DEFAULT_PORTS.api, isTaken);
  const web = await findFreePort(DEFAULT_PORTS.web, isTaken, [api]);
  return { api, web };
}

/** The service.json of each service, keyed by its path in the demo folder. */
export function nativeDemoManifests(ports: DemoPorts): Record<string, Record<string, unknown>> {
  return {
    "api/service.json": {
      schemaVersion: 1,
      appName: "api",
      appType: "backend",
      command: "node server.mjs",
      port: ports.api,
      healthCheckPath: "/health",
    },
    "web/service.json": {
      schemaVersion: 1,
      appName: "web",
      appType: "frontend",
      command: "node server.mjs",
      port: ports.web,
      healthCheckPath: "/health",
      env: { API_URL: `http://localhost:${ports.api}` },
      dependsOn: ["api"],
    },
    // A worker serves no route: with no port and no health path, its readiness is the process staying alive.
    "kitchen/service.json": {
      schemaVersion: 1,
      appName: "kitchen",
      appType: "worker",
      command: "node worker.mjs",
      env: { API_URL: `http://localhost:${ports.api}` },
      dependsOn: ["api"],
    },
  };
}

/** True when `dir` is a folder this demo wrote. */
export function isNativeDemoFolder(dir: string): boolean {
  return existsSync(join(dir, MARKER));
}

/** True when `dir` may receive the demo: it is missing, empty, or a demo folder from an earlier run. */
export function canWriteNativeDemo(dir: string): boolean {
  if (!existsSync(dir)) return true;
  return isNativeDemoFolder(dir) || readdirSync(dir).length === 0;
}

/**
 * Writes the app and its service.json files. A rerun rewrites them, so the ports follow what is free now, but it never
 * touches data/menu.json once it exists: that file is the user's.
 */
export function writeNativeDemo(
  dir: string,
  ports: DemoPorts,
  readTemplate: (name: string) => string = loadTemplate,
): void {
  const files: Record<string, string> = {};
  for (const name of TEMPLATE_FILES) files[name] = readTemplate(`demo-native/${name}`);
  if (!existsSync(join(dir, NATIVE_DEMO_MENU))) {
    files[NATIVE_DEMO_MENU] = readTemplate(`demo-native/${NATIVE_DEMO_MENU}`);
  }
  for (const [name, manifest] of Object.entries(nativeDemoManifests(ports))) {
    files[name] = `${JSON.stringify(manifest, null, 2)}\n`;
  }
  files[MARKER] = `${JSON.stringify({ demo: "native", ports }, null, 2)}\n`;
  for (const [name, contents] of Object.entries(files)) {
    const path = join(dir, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  }
}

/** The result URLs of a demo still running in `dir`, or null when the website is unavailable. */
export function runningNativeDemoUrls(dir: string): { web: string; api?: string } | null {
  const state = readNativeRunState(dir);
  if (!state || !isProcessAlive(state.pid)) return null;
  const { web, api } = state.services;
  const webUrl = web?.url || (web?.port ? `http://localhost:${web.port}` : null);
  if (!webUrl) return null;
  const apiUrl = api?.url || (api?.port ? `http://localhost:${api.port}` : undefined);
  return { web: webUrl, api: apiUrl ? new URL("/api/menu", apiUrl).href : undefined };
}

/**
 * Starts `flisk up --json` in the demo folder as a detached process whose output goes to `logPath`, and resolves with the
 * envelope it prints once both services answer. The process supervises the services after this command exits, until
 * `flisk down`.
 */
export function startNativeDemo(
  invocation: CliInvocation,
  dir: string,
  logPath: string,
  options: { timeoutMs?: number; spawnFn?: typeof spawn; pollMs?: number } = {},
): Promise<StackOutcome> {
  const { timeoutMs = 90_000, spawnFn = spawn, pollMs = 250 } = options;
  mkdirSync(dirname(logPath), { recursive: true });
  const fd = openSync(logPath, "w");
  const [command, ...prefix] = invocation;
  const child = spawnFn(command, [...prefix, "up", "--json"], {
    cwd: dir,
    detached: true,
    stdio: ["ignore", fd, fd],
    windowsHide: true,
  });
  closeSync(fd);
  child.unref?.();
  const read = () => (existsSync(logPath) ? readFileSync(logPath, "utf-8") : "");

  return new Promise((resolve) => {
    let exited: number | null | undefined;
    child.on("exit", (code) => {
      exited = code;
    });
    child.on("error", (error) => {
      exited = -1;
      settle({ ok: false, error: error.message, raw: read() });
    });
    const startedAt = Date.now();
    let timer: NodeJS.Timeout | undefined;
    let settled = false;
    function settle(outcome: StackOutcome): void {
      if (settled) return;
      settled = true;
      if (timer) clearInterval(timer);
      resolve(outcome);
    }
    timer = setInterval(() => {
      const output = read();
      const envelope = parseStackEnvelope(output);
      if (envelope) {
        settle(envelope);
      } else if (exited !== undefined) {
        settle({
          ok: false,
          error: `flisk up stopped before the demo was ready (code ${exited})`,
          raw: output,
        });
      } else if (Date.now() - startedAt > timeoutMs) {
        settle({ ok: false, error: "the demo services did not answer in time", raw: output });
      }
    }, pollMs);
  });
}

export interface NativeDemoInput {
  destination: string;
  invocation: CliInvocation;
  /** Why the demo runs without Docker, printed before it starts. */
  reason: string;
  version: string;
  open?: (url: string) => Promise<boolean>;
}

/** The whole demo without Docker. Returns the exit code. */
export async function runNativeDemo(input: NativeDemoInput): Promise<number> {
  const { destination, invocation } = input;
  const open = input.open ?? ((url: string) => openUrl(url));

  console.error(chalk.gray(`📁 Demo folder: ${destination}`));
  const stopHint = `Stop it with \`flisk down\` in ${destination}.`;
  const running = runningNativeDemoUrls(destination);
  if (running) {
    console.log(`The demo is already running: ${running.web}`);
    if (running.api) console.log(running.api);
    console.log(stopHint);
    await open(running.web);
    return 0;
  }
  if (!canWriteNativeDemo(destination)) {
    console.error(chalk.yellow(`${destination} already exists and is not a Flisk demo folder.`));
    console.error(chalk.gray("  Remove it, or use --dir <path> to put the demo somewhere else."));
    return 1;
  }
  console.error(
    chalk.gray(
      `Running the demo as local processes (${input.reason}). With Docker running and Tilt installed, flisk demo starts the full restaurant demo with Postgres.`,
    ),
  );

  let phases: DemoPhase[] = [
    { id: "write", label: "Writing the demo app", status: "active" },
    { id: "start", label: "Starting services (no Docker)", status: "pending" },
  ];
  const stage = createDemoStage({
    title: "Flisk demo",
    subtitle: "without Docker",
    phases,
    servicesReady: 0,
    servicesTotal: NATIVE_DEMO_SERVICES.length,
    servicesBuilding: 0,
    elapsedMs: 0,
  });
  const setPhase = (id: string, status: DemoPhaseStatus, elapsedMs?: number): void => {
    phases = phases.map((phase) =>
      phase.id === id ? { ...phase, status, elapsedMs: elapsedMs ?? phase.elapsedMs } : phase,
    );
    stage.update({ phases });
  };
  const logPath = join(destination, ".flisk", "demo-native.log");

  const writeStarted = Date.now();
  let ports: DemoPorts;
  try {
    ports = await pickDemoPorts();
    writeNativeDemo(destination, ports);
  } catch (error) {
    stage.fail(
      error instanceof Error ? error.message : String(error),
      "Free a port between 3000 and 4100, or use --dir <path> in a folder you can write to.",
    );
    stage.stop();
    return 1;
  }
  setPhase("write", "done", Date.now() - writeStarted);

  const startStarted = Date.now();
  setPhase("start", "active");
  const outcome = await startNativeDemo(invocation, destination, logPath);
  if (!outcome.ok) {
    stage.fail(
      outcome.error ?? "The demo services did not start.",
      `Run \`flisk up\` in ${destination} to see what they printed.`,
      logPath,
    );
    stage.stop();
    return 1;
  }
  setPhase("start", "done", Date.now() - startStarted);
  stage.update({ servicesReady: NATIVE_DEMO_SERVICES.length });

  const webUrl = `http://localhost:${ports.web}`;
  await open(webUrl);
  stage.finish({
    urls: [],
    summary: `${NATIVE_DEMO_SERVICES.length} app services · local processes · no Docker`,
    hint: "",
    version: input.version,
  });
  stage.stop();
  console.log(webUrl);
  console.log(`http://localhost:${ports.api}/api/menu`);
  console.log(`Your menu is ${join(destination, NATIVE_DEMO_MENU)}: edit it and the page changes.`);
  console.log(stopHint);
  return 0;
}
