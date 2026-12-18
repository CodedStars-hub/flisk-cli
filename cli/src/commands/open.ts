// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT

import chalk from "chalk";
import { Command } from "commander";
import type { DiscoveredResource } from "../types/index.js";
import { probeHostPort } from "../utils/doctor-runtime.js";
import { FliskError } from "../utils/errors.js";
import { showDetail, showStep } from "../utils/formatting.js";
import {
  getHostPortPlan,
  readSavedTiltPort,
  resolveRuntimeTiltPort,
} from "../utils/host-port-config.js";
import { JsonCommandError, runJsonCommand } from "../utils/json-command.js";
import { isProcessAlive, readNativeRunState } from "../utils/native-runtime.js";
import { isNativeProject } from "../utils/native-service.js";
import { findProjectRoot } from "../utils/paths.js";
import { addProjectOption } from "../utils/project-resolution.js";
import { resolveServicePath, resolveSubdomainBases } from "../utils/service-urls.js";
import { discoverResourcesWithProblems } from "../utils/services.js";
import { readProjectName } from "../utils/shared-infra.js";
import { startSpinner } from "../utils/spinner.js";
import { buildServicePorts } from "../utils/status-ports.js";
import { suggestClosest } from "../utils/suggestions.js";
import { getTiltPollingPort } from "../utils/tilt-startup.js";
import { tiltGetUiResources } from "../utils/up-readiness/format.js";
import { openUrl } from "../utils/url-actions.js";
import { classifyProbe } from "../utils/url-check/classify.js";

export interface FrontendTarget {
  name: string;
  url: string;
}

export type FrontendRunStatus = "running" | "not-running" | "not-in-run";

export interface FrontendRunInspection {
  status: FrontendRunStatus;
  /** Targets that are part of the running stack, or all targets when no stack is running yet. */
  activeTargets: FrontendTarget[];
}

interface TiltUiResourceItem {
  metadata?: { name?: string };
  status?: { disableStatus?: { state?: string } };
}

/** Raw `tilt get uiresources -o json` output on the project's Tilt port, or null when no Tilt answers. */
async function readTiltUiResources(projectRoot: string): Promise<string | null> {
  const port =
    resolveRuntimeTiltPort(projectRoot, { envPort: process.env.TILT_PORT }) ??
    getTiltPollingPort(process.env.TILT_PORT);
  return tiltGetUiResources(port);
}

/** True when a Tilt answers on its UI port, the same question `flisk status` asks before it reads services. */
async function isTiltAnswering(projectRoot: string): Promise<boolean> {
  return (await readTiltUiResources(projectRoot)) !== null;
}

/** Names of resources Tilt explicitly marked Disabled (excluded by `--only` or focus mode). */
function disabledTiltResourceNames(jsonText: string): Set<string> {
  const disabled = new Set<string>();
  try {
    const parsed = JSON.parse(jsonText) as { items?: TiltUiResourceItem[] };
    for (const item of parsed.items ?? []) {
      const name = item.metadata?.name;
      if (name && item.status?.disableStatus?.state === "Disabled") {
        disabled.add(name);
      }
    }
  } catch {
    // Unparseable Tilt output is inconclusive, so keep waiting as before.
  }
  return disabled;
}

/**
 * Inspects whether the running stack includes any of `targets`.
 *
 * - `"running"`: a stack is running (or starting up) and at least one target is part of it.
 * - `"not-in-run"`: a stack is running, but none of `targets` is included (for example after `flisk up --only <other>`).
 * - `"not-running"`: no stack is running for this project.
 */
export async function inspectFrontendRun(
  projectRoot: string,
  targets: readonly FrontendTarget[],
): Promise<FrontendRunInspection> {
  const { resources } = discoverResourcesWithProblems(projectRoot);
  if (!isNativeProject(resources)) {
    const tiltJson = await readTiltUiResources(projectRoot);
    if (tiltJson !== null) {
      const disabled = disabledTiltResourceNames(tiltJson);
      const activeTargets = targets.filter((target) => !disabled.has(target.name));
      if (targets.length > 0 && activeTargets.length === 0) {
        return { status: "not-in-run", activeTargets: [] };
      }
      return { status: "running", activeTargets };
    }
    if (readSavedTiltPort(projectRoot) !== null) {
      return { status: "running", activeTargets: [...targets] };
    }
    return { status: "not-running", activeTargets: [...targets] };
  }
  const state = readNativeRunState(projectRoot);
  if (state === null || !isProcessAlive(state.pid)) {
    return { status: "not-running", activeTargets: [...targets] };
  }
  const activeTargets = targets.filter((target) => Object.hasOwn(state.services, target.name));
  if (targets.length > 0 && activeTargets.length === 0) {
    return { status: "not-in-run", activeTargets: [] };
  }
  return { status: "running", activeTargets };
}

/**
 * Container projects wait out the startup grace period once `flisk up` has started Tilt, which it
 * records in the saved host-port plan, or while a Tilt answers with at least one target enabled.
 * Native projects wait only while their supervisor is alive and at least one target is in the run.
 * Without either, nothing is coming up to wait for.
 */
export async function shouldWaitForFrontend(
  projectRoot: string,
  targets?: readonly FrontendTarget[],
): Promise<boolean> {
  const effectiveTargets = targets ?? (await listFrontendTargets(projectRoot));
  return (await inspectFrontendRun(projectRoot, effectiveTargets)).status === "running";
}

/** The frontends of the current project, with the URL each one is published under. */
export async function listFrontendTargets(projectRoot: string): Promise<FrontendTarget[]> {
  const { resources } = discoverResourcesWithProblems(projectRoot);
  if (isNativeProject(resources)) {
    return resources
      .filter((resource) => resource.config?.appType === "frontend")
      .flatMap((resource) => {
        const { directUrl } = buildServicePorts(resource, undefined, { native: true });
        return directUrl ? [{ name: resource.name, url: directUrl }] : [];
      });
  }
  const plan = await getHostPortPlan(projectRoot, { inspectDocker: false });
  const { appBase } = resolveSubdomainBases(plan?.ingressHttp, projectRoot);
  return resources
    .filter((resource) => resource.config?.appType === "frontend")
    .map((resource) => ({
      name: resource.name,
      url: `${appBase}${resolveServicePath(resource)}`,
    }));
}

/** The frontends to act on: the named one, or every frontend when no name is given. */
export function selectFrontends(targets: FrontendTarget[], name?: string): FrontendTarget[] {
  return name === undefined ? targets : targets.filter((target) => target.name === name);
}

/** Says which frontends exist, the way `resource not found` names the project's resources. */
export function unknownFrontendSuggestions(name: string, targets: FrontendTarget[]): string[] {
  const names = targets.map((target) => target.name);
  const closest = suggestClosest(name, names);
  return [
    ...(closest ? [`Did you mean "${closest}"?`] : []),
    `Frontends: ${names.join(", ")}`,
    "Run `flisk resources` to list all resources",
  ];
}

export interface NamedResourceProblem {
  message: string;
  suggestions: string[];
}

function withArticle(word: string): string {
  return `${/^[aeiou]/i.test(word) ? "an" : "a"} ${word}`;
}

/**
 * Why a named resource cannot be opened, or undefined when it is one of the frontends. The name is
 * checked before the "project has no frontend" case, so a typo or a backend name is never answered
 * as if no name had been given.
 */
export function explainUnopenableName(
  name: string,
  { targets, resources }: { targets: FrontendTarget[]; resources: DiscoveredResource[] },
): NamedResourceProblem | undefined {
  if (targets.some((target) => target.name === name)) return undefined;
  const existing = resources.find((resource) => resource.name === name);
  if (existing) {
    const appType = existing.config?.appType;
    if (appType === "frontend") {
      return {
        message: `"${name}" is a frontend, but it has no URL to open`,
        suggestions: ["A local-process frontend needs a port; set one in its service.json"],
      };
    }
    const frontends =
      targets.length > 0 ? [`Frontends: ${targets.map((t) => t.name).join(", ")}`] : [];
    if (appType === undefined) {
      return {
        message: `"${name}" is not a frontend`,
        suggestions: [...frontends, "Run `flisk resources` to list all resources"],
      };
    }
    return {
      message: `"${name}" is ${withArticle(appType)}, not a frontend`,
      suggestions: [
        `Run \`flisk resources --type ${appType}\` to list ${appType} resources`,
        ...frontends,
      ],
    };
  }
  const message = `Resource "${name}" not found`;
  if (targets.length > 0)
    return { message, suggestions: unknownFrontendSuggestions(name, targets) };
  const names = resources.map((resource) => resource.name);
  const closest = suggestClosest(name, names);
  return {
    message,
    suggestions: [
      ...(closest ? [`Did you mean "${closest}"?`] : []),
      ...(names.length > 0 ? [`Resources: ${names.join(", ")}`] : []),
      "Run `flisk resources` to list all resources",
    ],
  };
}

/**
 * The reason a named resource cannot be opened, or undefined when no name was given or it is one
 * of the frontends. Resources are read again only in the failing case, so a valid name costs nothing.
 */
function findNamedResourceProblem(options: {
  projectRoot: string;
  name: string | undefined;
  targets: FrontendTarget[];
}): NamedResourceProblem | undefined {
  const { projectRoot, name, targets } = options;
  if (name === undefined || selectFrontends(targets, name).length > 0) return undefined;
  return explainUnopenableName(name, {
    targets,
    resources: discoverResourcesWithProblems(projectRoot).resources,
  });
}

/**
 * In a native run, a named frontend whose recorded process has exited is stopped, even though the run
 * still lists it. Waiting for it would only end in "No frontend answered yet", which blames the wrong thing.
 */
export function explainFrontendStopped(
  projectRoot: string,
  selected: readonly FrontendTarget[],
): NamedResourceProblem | null {
  const first = selected[0];
  if (selected.length !== 1 || !first) return null;
  const state = readNativeRunState(projectRoot);
  const recorded = state?.services[first.name];
  if (!recorded || recorded.job || recorded.pid === undefined || isProcessAlive(recorded.pid)) {
    return null;
  }
  return {
    message: `${first.name} is stopped.`,
    suggestions: [`Start it with \`flisk restart ${first.name}\` (or \`flisk up\`) and try again.`],
  };
}

/** Explains why `flisk open` is failing immediately when the target frontend is excluded from the active run. */
export function explainFrontendNotInRun(selected: readonly FrontendTarget[]): NamedResourceProblem {
  const first = selected[0];
  if (selected.length === 1 && first) {
    return {
      message: `${first.name} is not part of the running stack.`,
      suggestions: [
        `Restart the stack with \`flisk up --force\` to include ${first.name}`,
        `Or run \`flisk up --force --only ${first.name}\` to start only ${first.name}`,
      ],
    };
  }
  const names = selected.map((target) => target.name);
  return {
    message: `None of the frontends (${names.join(", ")}) are part of the running stack.`,
    suggestions: [
      "Restart the stack with `flisk up --force` to start all services",
      ...(first ? [`Or run \`flisk up --force --only ${first.name}\` to start one frontend`] : []),
    ],
  };
}

/** True when the URL answers. A booting frontend needs a moment, so this is asked more than once. */
export async function isFrontendReady(url: string, timeoutMs = 2000): Promise<boolean> {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "manual",
    });
    if (response.status === 404) {
      return classifyProbe({ status: response.status, body: await response.text() }).didAnswer;
    }
    return response.status < 500;
  } catch {
    return false;
  }
}

/**
 * The first frontend that answers. Returns undefined when none answers within the wait, so the
 * caller can say so instead of opening a URL that refuses the connection.
 */
export async function pickReadyFrontend(
  targets: FrontendTarget[],
  waitMs = 30000,
  onWait?: (elapsedMs: number) => void,
): Promise<FrontendTarget | undefined> {
  if (targets.length === 0) return undefined;
  const started = Date.now();
  while (true) {
    for (const target of targets) {
      if (await isFrontendReady(target.url)) return target;
    }
    const elapsed = Date.now() - started;
    if (elapsed >= waitMs) return undefined;
    onWait?.(elapsed);
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

/**
 * The first frontend of the project that answers, or undefined when none does. With a wait of
 * zero this is a cheap "is a stack for this project already running?" check.
 */
export async function findReadyFrontend(
  projectRoot: string,
  waitMs = 0,
  onWait?: (elapsedMs: number) => void,
): Promise<FrontendTarget | undefined> {
  const targets = await listFrontendTargets(projectRoot);
  return pickReadyFrontend(targets, waitMs, onWait);
}

/**
 * Opens the first ready frontend, or prints its URL when isPrintOnly is set. Returns the URL,
 * or null when there is no ready frontend.
 */
export async function openFirstFrontend(
  projectRootOverride?: string,
  options: { isPrintOnly?: boolean; resource?: string } = {},
): Promise<string | null> {
  const report = options.isPrintOnly ? console.error : console.log;
  const projectRoot = projectRootOverride ?? findProjectRoot();
  if (!projectRoot) {
    report(chalk.yellow("Not in a Flisk project, so there is no frontend to open."));
    report(chalk.gray("Run `flisk project --yes` first, or `flisk open` inside a project."));
    return null;
  }

  const targets = await listFrontendTargets(projectRoot);
  const namedProblem = findNamedResourceProblem({
    projectRoot,
    name: options.resource,
    targets,
  });
  if (namedProblem) {
    new FliskError(namedProblem.message, namedProblem.suggestions).display();
    return null;
  }
  if (targets.length === 0) {
    new FliskError("This project has no frontend service to open.", [
      "Add a frontend with `flisk resource`, then start the stack with `flisk up`.",
    ]).display();
    return null;
  }

  const selected = selectFrontends(targets, options.resource);
  const runState = await inspectFrontendRun(projectRoot, selected);
  if (runState.status === "not-in-run") {
    const problem = explainFrontendNotInRun(selected);
    new FliskError(problem.message, problem.suggestions).display();
    return null;
  }
  const shouldWait = runState.status === "running";
  const activeTargets = runState.activeTargets;
  const stoppedProblem = shouldWait ? explainFrontendStopped(projectRoot, selected) : null;
  if (stoppedProblem) {
    new FliskError(stoppedProblem.message, stoppedProblem.suggestions).display();
    return null;
  }

  if (options.isPrintOnly) {
    const first = await pickReadyFrontend(activeTargets, shouldWait ? 120000 : 0);
    if (!first) {
      const target = activeTargets[0];
      console.error(
        shouldWait
          ? "No frontend answered yet. Start the stack with `flisk up` and try again."
          : "No frontend is answering at " +
              (target?.url ?? "the selected URL") +
              ". Start the stack with `flisk up` and try again.",
      );
      return null;
    }
    console.log(first.url);
    return first.url;
  }

  const projectName = readProjectName(projectRoot);
  showStep(
    options.resource === undefined
      ? `Opening the first frontend of ${projectName ?? "this project"}`
      : `Opening ${options.resource} of ${projectName ?? "this project"}`,
  );
  for (const target of activeTargets) {
    console.log(chalk.gray(`  - ${target.name}: ${target.url}`));
  }

  const spinner = startSpinner("Waiting for the frontend to answer...");
  const first = await pickReadyFrontend(activeTargets, shouldWait ? 120000 : 0, (elapsed) => {
    spinner.text = `Waiting for the frontend to answer... ${Math.round(elapsed / 1000)}s`;
  });

  if (!first) {
    spinner.fail("No frontend answered yet.");
    const { resources } = discoverResourcesWithProblems(projectRoot);
    // Local-process projects never use Docker ingress: skip port-80 / Docker advice (#3715).
    if (isNativeProject(resources) || !shouldWait) {
      if (!isNativeProject(resources)) {
        // Nothing has started Tilt, so there is no stack to wait for or to blame for the port.
        console.log(chalk.yellow("Nothing is running. Start the stack with `flisk up`."));
      }
      for (const target of activeTargets) {
        console.log(
          chalk.yellow(
            `No frontend is answering at ${target.url}. Start the stack with \`flisk up\`.`,
          ),
        );
      }
      return null;
    }
    // Docker advice only makes sense once Tilt has answered: without it, nothing has been started to publish a port.
    if (!(await isTiltAnswering(projectRoot))) {
      console.log(chalk.yellow("Tilt is not answering, so the stack is not running yet."));
      console.log(chalk.gray("  - Start the stack in another terminal: flisk up"));
      console.log(chalk.gray("  - Then run this again: flisk open"));
      for (const target of activeTargets) {
        console.log(chalk.gray(`  - ${target.name}: ${target.url}`));
      }
      return null;
    }
    const plan = await getHostPortPlan(projectRoot, { inspectDocker: false });
    const ingress = plan?.ingressHttp;
    const reachable = ingress ? (await probeHostPort(ingress)) === "in-use" : false;
    if (ingress && !reachable) {
      // The stack is up but this machine cannot reach the published port: Docker is not
      // publishing it to the host. Saying that is more useful than "not serving yet".
      console.log(
        chalk.yellow(`The stack is running, but this machine cannot reach port ${ingress}.`),
      );
      console.log(chalk.gray("  Docker is not publishing the port to the host."));
      const { checkColimaAsync } = await import("../utils/colima.js");
      const colima = await checkColimaAsync();
      if (colima.isColima && !colima.running) {
        console.log(chalk.gray(`  ${colima.problem ?? "The Colima VM is not running"}`));
        console.log(chalk.gray(`  Fix: ${colima.fix ?? "colima start"}`));
      } else {
        console.log(
          chalk.gray(
            "  Restart the Docker runtime (Docker Desktop, Colima or Kiri), then run `flisk open` again.",
          ),
        );
      }
    } else {
      console.log(chalk.yellow("The stack is not serving the frontend yet."));
      console.log(chalk.gray("  - Start the stack in another terminal: flisk up"));
      console.log(chalk.gray("  - Then run this again: flisk open"));
    }
    for (const target of activeTargets) {
      console.log(chalk.gray(`  - ${target.name}: ${target.url}`));
    }
    return null;
  }

  spinner.succeed(`The frontend is up: ${first.name}`);
  const opened = await openUrl(first.url);
  console.log(
    opened
      ? chalk.green(`\nOpened ${first.url}`)
      : chalk.yellow(`\nCould not open a browser. Open ${first.url} yourself.`),
  );
  showDetail("Run `flisk open <name>` to open another frontend.");
  return first.url;
}

export const openCommand = addProjectOption(new Command("open"), "open")
  .description("Open the first ready frontend in your browser, or the frontend you name")
  .argument("[resource]", "Frontend to open; defaults to the first ready one")
  .option("--print", "Print the frontend URL without opening a browser")
  .option("--json", "Print one JSON envelope on stdout; implies --print", false)
  .addHelpText(
    "after",
    "\nExamples:\n  flisk open\n  flisk open web2\n  flisk open --print\n  flisk open web2 --print\n  flisk open --print --json\n  flisk open --json",
  )
  .action(async (resource: string | undefined, options: { print?: boolean; json?: boolean }) => {
    if (options.json) {
      await runJsonCommand("OPEN_FAILED", "flisk open", async () => {
        const projectRoot = findProjectRoot();
        if (!projectRoot) {
          throw new JsonCommandError(
            "NOT_IN_PROJECT",
            "Not in a Flisk project, so there is no frontend to open.",
            ["Run `flisk project --yes` first, or `flisk open` inside a project."],
          );
        }
        const targets = await listFrontendTargets(projectRoot);
        const namedProblem = findNamedResourceProblem({ projectRoot, name: resource, targets });
        if (namedProblem) {
          throw new JsonCommandError(
            "UNKNOWN_FRONTEND",
            namedProblem.message,
            namedProblem.suggestions,
          );
        }
        if (targets.length === 0) {
          throw new JsonCommandError(
            "NO_FRONTEND",
            "This project has no frontend service to open.",
            ["Add a frontend with `flisk resource`, then start the stack with `flisk up`."],
          );
        }
        const selected = selectFrontends(targets, resource);
        const runState = await inspectFrontendRun(projectRoot, selected);
        if (runState.status === "not-in-run") {
          const problem = explainFrontendNotInRun(selected);
          throw new JsonCommandError("FRONTEND_NOT_READY", problem.message, problem.suggestions);
        }
        const shouldWait = runState.status === "running";
        const activeTargets = runState.activeTargets;
        const stoppedProblem = shouldWait ? explainFrontendStopped(projectRoot, selected) : null;
        if (stoppedProblem) {
          throw new JsonCommandError(
            "FRONTEND_NOT_READY",
            stoppedProblem.message,
            stoppedProblem.suggestions,
          );
        }
        const first = await pickReadyFrontend(activeTargets, shouldWait ? 120000 : 0);
        if (!first) {
          const target = activeTargets[0];
          throw new JsonCommandError(
            "FRONTEND_NOT_READY",
            shouldWait
              ? "No frontend answered yet. Start the stack with `flisk up` and try again."
              : "No frontend is answering at " +
                  (target?.url ?? "the selected URL") +
                  ". Start the stack with `flisk up` and try again.",
            ["Start the stack with `flisk up` and try again."],
          );
        }
        return { data: { url: first.url, resource: first.name } };
      });
      return;
    }
    const url = await openFirstFrontend(undefined, {
      isPrintOnly: options.print,
      ...(resource === undefined ? {} : { resource }),
    });
    if (url === null) process.exitCode = 1;
  });
