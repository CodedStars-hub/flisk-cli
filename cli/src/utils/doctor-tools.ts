/** Doctor checks for host tool versions: Docker Engine and Compose, Tilt and Bun. */
import type { CheckResult } from "../types/index.js";
import { projectNeedsBun } from "./bun-requirement.js";
import { type ExecAsync, execAsync } from "./exec-async.js";
import { bunInstallCommand, tiltInstallCommand } from "./install-commands.js";
import { findProjectRoot } from "./paths.js";
import { discoverResourcesFromRoot } from "./services.js";
import {
  isAtLeast,
  MIN_BUN_VERSION,
  MIN_TILT_VERSION,
  parseVersion,
  versionMeetsMinimum,
} from "./tool-versions.js";
import { findOnPath } from "./which.js";

// A wedged Docker daemon makes `docker ps` block forever instead of failing,
// and doctor is exactly the tool people run when their environment is broken.
export const EXEC_TIMEOUT_MS = 10_000;
// The first `docker compose` call loads the compose plugin. On a busy machine (a CI runner running several jobs) that
// can pass 10s, and a timeout here blocks `flisk up` on a cold start even though Compose is installed.
export const COMPOSE_TIMEOUT_MS = 30_000;
// Both the Compose and the Versions check run this exact command and timeout, so a per-run cache runs it once.
export const DOCKER_COMPOSE_VERSION_COMMAND = "docker compose version --short";
// The Versions and Docker OS checks and the doctor probe cache all read the server section, so they run this one
// command (with EXEC_TIMEOUT_MS) through the per-run cache and `docker info` is not needed for the OS type.
export const DOCKER_SERVER_JSON_COMMAND = "docker version --format '{{json .Server}}'";

export interface DockerServerInfo {
  /** `.Server.Version` from `docker version`, for example "29.8.0". */
  version?: string;
  /** `.Server.Os` from `docker version`, for example "linux" or "windows". */
  os?: string;
}

/**
 * Parses `docker version --format '{{json .Server}}'` output into the server fields doctor reads.
 * Returns null when the output is not the server JSON (an engine that renders the template as plain text).
 */
export function parseDockerServerJson(raw: string): DockerServerInfo | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const server = (parsed as { Server?: unknown } | null)?.Server ?? parsed;
  if (!server || typeof server !== "object" || Array.isArray(server)) return null;
  const { Version, Os } = server as { Version?: unknown; Os?: unknown };
  const info: DockerServerInfo = {};
  if (typeof Version === "string") info.version = Version;
  if (typeof Os === "string") info.os = Os;
  return info;
}

// Generated healthchecks use `start_interval`, which older engines/compose reject.
const MIN_DOCKER_ENGINE_VERSION = [25, 0, 0] as const;
const MIN_DOCKER_COMPOSE_VERSION = [2, 20, 2] as const;

export async function checkDockerVersions(exec: ExecAsync = execAsync): Promise<CheckResult> {
  const run = async (command: string, timeoutMs = EXEC_TIMEOUT_MS): Promise<string> =>
    String(await exec(command, timeoutMs)).trim();

  let serverRaw: string;
  let composeRaw: string;
  try {
    [serverRaw, composeRaw] = await Promise.all([
      run(DOCKER_SERVER_JSON_COMMAND),
      run(DOCKER_COMPOSE_VERSION_COMMAND, COMPOSE_TIMEOUT_MS),
    ]);
  } catch {
    return {
      name: "Docker Versions",
      didPass: null,
      isSkipped: true,
      message: "Could not read Docker Engine/Compose versions - skipped version check",
    };
  }

  // An engine that renders the template as plain text leaves the version itself in the output.
  const engineRaw = parseDockerServerJson(serverRaw)?.version ?? serverRaw;
  const engine = parseVersion(engineRaw);
  const compose = parseVersion(composeRaw);
  if (!engine || !compose) {
    return {
      name: "Docker Versions",
      didPass: null,
      isSkipped: true,
      message: `Unrecognized Docker version output (engine "${engineRaw}", compose "${composeRaw}") - skipped version check`,
    };
  }

  const problems: string[] = [];
  if (!isAtLeast(engine, MIN_DOCKER_ENGINE_VERSION)) {
    problems.push(`Docker Engine ${engineRaw} (need 25.0+)`);
  }
  if (!isAtLeast(compose, MIN_DOCKER_COMPOSE_VERSION)) {
    problems.push(`Docker Compose ${composeRaw} (need 2.20.2+)`);
  }

  if (problems.length === 0) {
    return {
      name: "Docker Versions",
      didPass: true,
      message: `Docker Engine ${engineRaw} and Compose ${composeRaw} support generated healthchecks`,
    };
  }

  return {
    name: "Docker Versions",
    didPass: false,
    message: `Docker is too old for generated healthchecks (they use start_interval):\n    ${problems.join("\n    ")}`,
    fix: "Update Docker: Docker Desktop (auto-updates), or Linux: apt/yum/dnf update docker-ce docker-compose-plugin\n  Verify: docker version --format '{{.Server.Version}}' && docker compose version --short\n  Docs: https://docs.docker.com/engine/install/",
  };
}
checkDockerVersions.requiresContainerRuntime = true;
checkDockerVersions.checkName = "Docker Versions";

export async function checkTilt(exec: ExecAsync = execAsync): Promise<CheckResult> {
  let raw: string;
  try {
    raw = String(await exec("tilt version", EXEC_TIMEOUT_MS)).trim();
  } catch {
    return {
      name: "Tilt CLI",
      didPass: false,
      message: "Tilt CLI not found",
      fix:
        "Install Tilt: " +
        tiltInstallCommand +
        "\n  Verify: tilt version\n  Docs: https://docs.tilt.dev/install.html",
    };
  }

  if (!versionMeetsMinimum(raw, MIN_TILT_VERSION)) {
    return {
      name: "Tilt CLI",
      didPass: false,
      message: `Tilt ${raw || "version unknown"} is below the required v${MIN_TILT_VERSION.join(".")} floor`,
      fix: `Upgrade Tilt to v${MIN_TILT_VERSION.join(".")} or newer: https://docs.tilt.dev/install.html\n  Verify: tilt version\n  If using Homebrew: brew upgrade tilt`,
    };
  }
  return { name: "Tilt CLI", didPass: true, message: `Tilt ${raw} is available` };
}

export async function checkBun(exec: ExecAsync = execAsync): Promise<CheckResult> {
  const projectRoot = findProjectRoot();
  if (!projectRoot) {
    return {
      name: "Bun",
      didPass: null,
      isSkipped: true,
      message: "Not in a project - skipping Bun check",
    };
  }

  if (!projectNeedsBun(discoverResourcesFromRoot(projectRoot))) {
    return {
      name: "Bun",
      didPass: null,
      isSkipped: true,
      message: "No generated JS services - skipping Bun check",
    };
  }

  try {
    const rawVersion = String(await exec("bun --version", EXEC_TIMEOUT_MS)).trim();
    if (!versionMeetsMinimum(rawVersion, MIN_BUN_VERSION)) {
      return {
        name: "Bun",
        didPass: false,
        message: `Bun ${rawVersion || "version unknown"} is below the required ${MIN_BUN_VERSION.join(".")} floor`,
        fix: `Upgrade Bun to ${MIN_BUN_VERSION.join(".")} or newer: https://bun.sh/install\n  Verify: bun --version\n  If using npm: npm install -g bun@latest`,
      };
    }
    return {
      name: "Bun",
      didPass: true,
      message: `Bun ${rawVersion} is available`,
    };
  } catch {
    return {
      name: "Bun",
      didPass: false,
      message: "Bun is not installed",
      fix:
        "Install Bun: " +
        bunInstallCommand +
        "\n  Verify: bun --version\n  Docs: https://bun.sh/docs/installation",
    };
  }
}

/**
 * `flisk import` and `flisk export` spawn their pinned packages through npx, or bunx when npx is absent (#4855).
 * Reports which runner a call would pick, and warns when neither is on PATH, where both commands exit 127. The
 * warning does not block readiness (the rest of the CLI works); `--strict` escalates it to a failure.
 */
export function checkPackageRunner(
  options: { pathEnv?: string; platform?: NodeJS.Platform; strict?: boolean } = {},
): CheckResult {
  const pathEnv = options.pathEnv ?? process.env.PATH ?? process.env.Path;
  const platform = options.platform ?? process.platform;
  if (findOnPath("npx", pathEnv, platform)) {
    return {
      name: "Package Runner",
      didPass: true,
      message: "npx is on PATH - flisk import and flisk export run packages through it",
    };
  }
  if (findOnPath("bunx", pathEnv, platform)) {
    return {
      name: "Package Runner",
      didPass: true,
      message: "npx is not on PATH - flisk import and flisk export run packages through bunx",
    };
  }
  const result: CheckResult = {
    name: "Package Runner",
    didPass: false,
    message: "Neither npx nor bunx is on PATH - flisk import and flisk export cannot run",
    fix:
      "Install Node.js 20.9 or later, which provides npx: https://nodejs.org/\n  Or install Bun, which provides bunx: " +
      bunInstallCommand +
      "\n  Verify: npx --version or bunx --version",
  };
  if (!options.strict) result.isWarning = true;
  return result;
}
