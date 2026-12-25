// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT

import chalk from "chalk";
import { Command, Option } from "commander";
import { isTiltfileOrchestration } from "../generator/project-config.js";
import type { DiscoveredResource } from "../types/index.js";
import { attachNoPositionalHint } from "../utils/command-helpers.js";
import { STANDARD_PORTS } from "../utils/constants.js";
import { getDeferredResourceNames } from "../utils/doctor-runtime.js";
import { errorFactories, FliskError, runCommand, showErrorAndExit } from "../utils/errors.js";
import { resolveRuntimeTiltPort } from "../utils/host-port-config.js";
import { applyLogCursor, isOutOfRangeCursor, isValidCursor } from "../utils/log-cursors.js";
import { createMachineEnvelope, toMachineError } from "../utils/machine-output.js";
import { isValidNativeRun } from "../utils/native-log.js";
import {
  isNativeRunSupervisorAlive,
  nativeRunIdsByService,
  nativeServiceStates,
  nativeUnhealthyServices,
  readNativeLogLines,
  readNativeRunState,
  recordedNativeServiceNames,
} from "../utils/native-runtime.js";
import { isNativeProject } from "../utils/native-service.js";
import { runtimeDependencies } from "../utils/platform-services.js";
import { addProjectOption, resolveCommandProject } from "../utils/project-resolution.js";
import {
  EnvUnreadableError,
  envSecretValues,
  redactLogLines,
  redactSecrets,
  redactValue,
} from "../utils/secret-redaction.js";
import { parseServiceNames } from "../utils/service-names.js";
import { deriveServiceStates } from "../utils/service-runtime-state.js";
import { discoverResourcesWithProblems, warnAboutSkippedFiles } from "../utils/services.js";
import {
  hasNoOwnProcess,
  type UnhealthyService,
  unhealthyServiceNames,
} from "../utils/status-groups.js";
import { isTiltAvailable, runTilt } from "../utils/tilt.js";
import {
  compileLogGrep,
  DEFAULT_LOG_TAIL,
  filterLogContent,
  filterLogLinesSince,
  filterLogSource,
  isTiltConnectionFailure,
  isValidLogContext,
  isValidLogSource,
  isValidSince,
  isValidTail,
  LOG_SOURCES,
  type LogLine,
  type LogSource,
  MAX_LOG_TAIL,
  parseTiltLogLines,
  parseTiltWebviewLogLines,
  sinceMilliseconds,
} from "../utils/tilt-logs.js";
import { tiltUnreachableMessage } from "../utils/tilt-unreachable-message.js";
import { isValidPort } from "../utils/validation.js";

/** Resource names Tilt knows about, or null when they cannot be listed (the logs call then reports the real error). */
async function tiltResourceNames(port: string): Promise<string[] | null> {
  try {
    const result = await runTilt("get", ["uiresources", "-o", "json", "--port", port], {
      inheritStdio: false,
    });
    if (result.exitCode !== 0) return null;
    const items = (JSON.parse(result.stdout) as { items?: Array<{ metadata?: { name?: string } }> })
      .items;
    return (items ?? []).flatMap((item) => (item.metadata?.name ? [item.metadata.name] : []));
  } catch {
    return null;
  }
}

/** Raw `tilt get uiresources` JSON, or null when Tilt cannot be read. */
async function tiltResourcesJson(port: string): Promise<string | null> {
  try {
    const result = await runTilt("get", ["uiresources", "-o", "json", "--port", port], {
      inheritStdio: false,
    });
    return result.exitCode === 0 ? result.stdout : null;
  } catch {
    return null;
  }
}

/** Failing or pending services among the project's, from the running Tilt; null when Tilt cannot be read. */
async function tiltUnhealthyServices(
  projectRoot: string,
  port: string,
): Promise<UnhealthyService[] | null> {
  const text = await tiltResourcesJson(port);
  if (!text) return null;
  let resources: DiscoveredResource[] = [];
  try {
    // logs already warned (with secrets masked) about skipped files in discoverProjectResources.
    resources = discoverResourcesWithProblems(projectRoot).resources;
  } catch {
    // Without discovery there are no dependsOn edges; Tilt's own states still decide.
  }
  try {
    const states = deriveServiceStates(
      text,
      runtimeDependencies(resources),
      getDeferredResourceNames(resources),
    );
    return unhealthyServiceNames(
      Object.keys(states).map((name) => ({ name })),
      states,
    ).map((name) => {
      const state = states[name];
      return {
        name,
        status: state?.status === "error" ? ("error" as const) : ("pending" as const),
        ...(state?.reason ? { reason: state.reason } : {}),
      };
    });
  } catch {
    return null;
  }
}

/**
 * The project's declared resources, or null when discovery cannot read them (the Tilt reads then report the real
 * error). `partial` is true when discovery skipped a service.json, so the list may be missing real services and
 * cannot reject a `--service` name on its own.
 */
function discoverProjectResources(
  projectRoot: string,
  secrets: readonly string[],
): { resources: DiscoveredResource[]; partial: boolean } | null {
  try {
    const { resources, problems } = discoverResourcesWithProblems(projectRoot);
    // A parser error can quote part of a malformed service.json, so mask secrets before it reaches stderr.
    warnAboutSkippedFiles(
      problems.map((problem) => ({
        ...problem,
        reason: redactSecrets(problem.reason, [...secrets]),
      })),
    );
    return { resources, partial: problems.length > 0 };
  } catch {
    // Discovery problems are reported by the commands that start the stack; logs still asks Tilt.
    return null;
  }
}

export const logsCommand = addProjectOption(attachNoPositionalHint(new Command("logs")), "logs")
  .description("Print a bounded snapshot of recent logs from the running stack")
  .option("-s, --service <names...>", "Only these services (names as in flisk resources)")
  .addOption(
    new Option("--tail <n>", "Number of most recent lines to return").default(DEFAULT_LOG_TAIL),
  )
  .option(
    "--since <duration>",
    "Only logs newer than this duration, using real event times, for example 30s, 5m, 1h",
  )
  .option(
    "--grep <text>",
    "Filter log content (plain text; case-insensitive unless the pattern contains uppercase)",
  )
  .option("--context <n>", "Include n lines before and after each match within the same service")
  .option(
    "--after <cursor>",
    "Only lines with a sequence number greater than this cursor (0 to 9007199254740991), returned as data.nextCursor by a previous --json read",
  )
  .option(
    "--source <source>",
    "Only runtime output (what the service printed) or build output (image build steps); a crash cause is in runtime",
  )
  .option(
    "--run <run>",
    "Run of each local-process service: current (default), previous, or a run id",
  )
  .option("--unhealthy", "Only services that are failing or still starting", false)
  .option(
    "--port <n>",
    "Tilt UI port for Docker runtime (default: TILT_PORT, then the project's saved port, then 10350)",
  )
  .option("--json", "Output one JSON object and exit", false)
  .addHelpText(
    "after",
    "\nFor local processes, current logs warn on stderr about automatic restarts in the last 60 seconds or an active crash loop. With --json, see data.restarts for restart details and the next command. Use --run previous to read the previous process's output.\n\nExamples:\n  flisk logs --tail 50\n  flisk logs --service orders-api --since 5m\n  flisk logs --service orders-api --run previous\n  flisk logs --unhealthy --json\n  flisk logs --service orders-api --source runtime --json\n  flisk logs --json --after 42",
  )
  .action(async (options, command: Command) => {
    let secrets: string[] = [];
    const fail = (
      code: string,
      rawMessage: string,
      exitCode = 1,
      suggestions: string[] = [],
    ): never => {
      const message = redactSecrets(rawMessage, secrets);
      const redactedSuggestions = redactValue(suggestions, secrets);
      if (options.json) {
        console.log(
          JSON.stringify(
            createMachineEnvelope(null, [
              {
                code,
                message,
                ...(redactedSuggestions.length > 0 ? { suggestions: redactedSuggestions } : {}),
              },
            ]),
          ),
        );
        console.error(message);
        process.exit(exitCode);
      }
      if (redactedSuggestions.length > 0) {
        return new FliskError(message, redactedSuggestions, exitCode).exit();
      }
      return showErrorAndExit(message, exitCode);
    };

    if (!isValidTail(String(options.tail)))
      fail("USAGE", `--tail must be an integer from 1 to ${MAX_LOG_TAIL}`, 2);
    if (options.since !== undefined && !isValidSince(options.since)) {
      fail("USAGE", "--since must be a duration such as 30s, 5m or 1h", 2, [
        "Units: ms, s, m, h. Days are not supported: use hours, for example 24h for one day.",
      ]);
    }
    if (options.after !== undefined && !isValidCursor(String(options.after))) {
      if (isOutOfRangeCursor(String(options.after))) {
        fail(
          "USAGE",
          "--after is out of range; use data.nextCursor from a previous flisk logs --json read (max 9007199254740991)",
          2,
        );
      }
      fail("USAGE", "--after must be a non-negative integer cursor from a previous logs read", 2);
    }
    if (options.source !== undefined && !isValidLogSource(options.source)) {
      fail("USAGE", `--source must be one of: ${LOG_SOURCES.join(", ")}`, 2);
    }
    if (options.run !== undefined && !isValidNativeRun(options.run)) {
      fail("USAGE", "--run must be current, previous or a run id", 2);
    }
    const source: LogSource | undefined = options.source;
    if (options.context !== undefined && options.grep === undefined) {
      fail("USAGE", "--context requires --grep", 2);
    }
    if (options.context !== undefined && !isValidLogContext(options.context)) {
      fail("USAGE", "--context must be a non-negative safe integer", 2);
    }
    // compileLogGrep escapes the pattern before compiling, so it cannot throw and no
    // caller-controlled expression reaches the RegExp engine.
    const grep = options.grep === undefined ? undefined : compileLogGrep(options.grep);
    const context = Number(options.context ?? 0);
    const portText = options.port ?? process.env.TILT_PORT ?? String(STANDARD_PORTS.tiltUi);
    if (!isValidPort(portText)) {
      const portSource = options.port !== undefined ? "--port" : "TILT_PORT";
      fail("USAGE", `${portSource} must be a valid port number`, 2);
    }
    const tail = Number(options.tail);
    const after: number | undefined =
      options.after === undefined ? undefined : Number(options.after);
    const services: string[] = parseServiceNames(options.service as string[] | undefined) ?? [];

    const reportAllHealthy = (stopped: string[] = []): void => {
      if (options.json) {
        console.log(
          JSON.stringify(
            createMachineEnvelope({
              // Nothing failed, so no service is reported, even when --service named one.
              services: [],
              tail,
              since: options.since ?? null,
              run: options.run ?? null,
              ...(source ? { source } : {}),
              lines: [],
              unhealthy: [],
              ...(stopped.length > 0 ? { stopped } : {}),
              nextCursor: after ?? 0,
              truncated: false,
            }),
          ),
        );
        return;
      }
      if (stopped.length > 0) {
        console.log(
          `No failing or starting services; stopped (not running): ${stopped.join(", ")}.`,
        );
        return;
      }
      console.log("All services are healthy; nothing to show with --unhealthy.");
    };

    const action = async (): Promise<void> => {
      const projectRoot = await resolveCommandProject({
        commandName: "logs",
        project: options.project ?? command.optsWithGlobals().project,
        json: options.json,
        onFail: (error) =>
          fail(toMachineError(error).error.code, error.message, error.exitCode, error.suggestions),
      });

      try {
        secrets = envSecretValues(projectRoot);
      } catch (error) {
        if (!(error instanceof EnvUnreadableError)) throw error;
        fail("ENV_UNREADABLE", error.message, 1, [
          "Fix the read permission on .env, or move it out of the project",
        ]);
      }

      // A project of `command` services keeps its output in .flisk/native/logs, so no Tilt is involved.
      const project = discoverProjectResources(projectRoot, secrets);
      const projectResources = project?.resources ?? null;
      const partialDiscovery = project?.partial === true;
      // An imported Tiltfile is the orchestration even when every service.json declares `command`: `up`
      // runs Tilt for it, so the native log files are not where its output lives.
      const importsTiltfile = isTiltfileOrchestration(projectRoot);
      // When the only service.json that declared `command` was skipped, discovery finds nothing native,
      // but a live native run still records its services. Log files alone outlive a shutdown, so only a
      // supervisor that is still running counts as a current run. Complete discovery stays authoritative.
      const recordedOnly =
        partialDiscovery &&
        projectResources !== null &&
        projectResources.length === 0 &&
        recordedNativeServiceNames(projectRoot).length > 0 &&
        (await isNativeRunSupervisorAlive(readNativeRunState(projectRoot)));
      const resources =
        !importsTiltfile && projectResources !== null
          ? isNativeProject(projectResources) || recordedOnly
            ? projectResources
            : null
          : null;
      if (resources) {
        const known = resources.map((resource) => resource.name);
        // A skipped service.json hides a real service from `known`, but the recorded run and its log
        // files still name it, so a partial discovery defers a name to what the run on disk recorded.
        const available = partialDiscovery
          ? [...new Set([...known, ...recordedNativeServiceNames(projectRoot)])]
          : known;
        const unknown = services.filter((name) => !available.includes(name));
        if (unknown.length > 0) {
          const error = errorFactories.unknownServices(unknown, available);
          fail("UNKNOWN_SERVICE", error.message, error.exitCode, error.suggestions);
        }
        // A local process has no image build step, so build output can never exist. Say so, rather than the
        // "may not have started" message an empty build read would print (#626).
        if (source === "build") {
          fail(
            "BUILD_LOGS_UNAVAILABLE",
            "Build logs are not available: local-process services have no build step. Use --source runtime for what they printed.",
            2,
          );
        }
        // A local-process project has no Tilt daemon, so --port has no effect and should not be silently ignored (#625).
        if (options.port !== undefined) {
          fail(
            "USAGE",
            "--port applies to Docker/Tilt projects; this project runs local processes.",
            2,
          );
        }
        // A local-process project has no Tilt to reach, so an idle run is not a "Tilt not running" error.
        // Report the actual state instead, with a runtime-neutral code and command to start the stack.
        const states = nativeServiceStates(projectRoot, available);
        const reported = states ? Object.values(states) : [];
        const notRunning = (status: string) => status === "stopped" || status === "unknown";
        if (reported.length > 0 && reported.every((state) => notRunning(state.status))) {
          fail(
            "SERVICES_NOT_RUNNING",
            "No services of this project are running. Start them with: flisk up",
          );
        }
        let selected = services.length > 0 ? services : available;
        const runSelector = options.run ?? "current";
        const runState =
          runSelector === "current" || options.unhealthy ? readNativeRunState(projectRoot) : null;
        const startedAt = Date.parse(runState?.startedAt ?? "");
        let unhealthy: UnhealthyService[] | undefined;
        let sinceMs = options.since === undefined ? undefined : sinceMilliseconds(options.since);
        if (options.unhealthy) {
          const bad = new Set(
            unhealthyServiceNames(
              available.map((name) => ({ name })),
              states,
            ),
          );
          const stopped = selected.filter((name) => {
            const state = states?.[name];
            return (
              !bad.has(name) &&
              notRunning(state?.status ?? "unknown") &&
              !hasNoOwnProcess(
                resources.find((resource) => resource.name === name) ?? { type: undefined },
                state,
              )
            );
          });
          selected = selected.filter((name) => bad.has(name));
          if (selected.length === 0) return reportAllHealthy(stopped);
          // The service logs are appended to across runs: without an explicit --since, only lines written since
          // this run's supervisor started can explain its state, never lines from an earlier `flisk up` (#5109).
          if (sinceMs === undefined && runSelector === "current") {
            if (Number.isFinite(startedAt)) sinceMs = Math.max(0, Date.now() - startedAt);
          }
          const selectedNames = new Set(selected);
          unhealthy = nativeUnhealthyServices(resources, states, runState).filter((entry) =>
            selectedNames.has(entry.name),
          );
        }
        // A numeric id no selected service recorded is a typo, not an empty run: fail and name the runs that exist.
        if (options.run !== undefined && /^\d+$/.test(options.run)) {
          const wanted = String(Number(options.run));
          const byService = nativeRunIdsByService(projectRoot, selected);
          if (![...byService.values()].some((ids) => ids.includes(wanted))) {
            // Each service's own runs, labelled against that service: its last run is current, the one before previous.
            const listed = [...byService]
              .filter(([, ids]) => ids.length > 0)
              .map(([name, ids]) => {
                const labelled = ids.map((id, index) =>
                  index === ids.length - 1
                    ? `${id} (current)`
                    : index === ids.length - 2
                      ? `${id} (previous)`
                      : id,
                );
                return `${name}: ${labelled.join(", ")}`;
              });
            fail(
              "UNKNOWN_RUN",
              `No run "${options.run}" for ${selected.join(", ")}; ${
                listed.length === 0 ? "no runs are recorded yet" : `runs: ${listed.join("; ")}`
              }`,
              1,
              listed.length === 0
                ? []
                : ["Use --run current, --run previous, or one of the run ids listed above"],
            );
          }
        }
        // Lines were masked when written; masking again covers a log from before a secret was added, and the guard masks a
        // private key that spans lines.
        const read = readNativeLogLines(projectRoot, selected, {
          tail: source || after !== undefined ? MAX_LOG_TAIL : tail,
          sinceMs,
          run: runSelector,
          ...(runSelector === "current" && Number.isFinite(startedAt)
            ? { runStartedAt: startedAt }
            : {}),
        });
        // Number before redaction: a secret added later must not move a line's seq.
        const sourceFiltered = source ? filterLogSource(read, source) : read;
        const page = applyLogCursor(
          after !== undefined ? sourceFiltered : sourceFiltered.slice(-tail),
          after,
          after !== undefined && !grep ? tail : undefined,
        );
        const redacted = redactLogLines(page.lines, secrets);
        const lines = grep ? filterLogContent(redacted, grep, context) : redacted;
        const now = Date.now();
        const restarts =
          runSelector === "current"
            ? selected.flatMap((name) => {
                const service = runState?.services[name];
                const restartCount = service?.restartCount ?? 0;
                if (
                  !service ||
                  service.container ||
                  restartCount === 0 ||
                  notRunning(states?.[name]?.status ?? "unknown")
                )
                  return [];
                // The recent-restart warning uses the same 60-second window as CRASH_LOOP_WINDOW_MS in the supervisor.
                if (
                  !service.crashLooping &&
                  (service.lastRestartAt === undefined || now - service.lastRestartAt > 60_000)
                )
                  return [];
                return [
                  {
                    name,
                    restartCount,
                    lastExitCode: service.lastExitCode ?? null,
                    crashLooping: service.crashLooping ?? false,
                    next: `flisk logs --service ${name} --run previous`,
                  },
                ];
              })
            : [];
        if (options.json) {
          console.log(
            JSON.stringify(
              redactValue(
                createMachineEnvelope({
                  // With --unhealthy, the services reported are the failing ones, as in the text output and status.
                  services: unhealthy === undefined ? services : selected,
                  tail,
                  since: options.since ?? null,
                  run: options.run ?? null,
                  ...(source ? { source } : {}),
                  lines,
                  ...(restarts.length > 0 ? { restarts } : {}),
                  ...(unhealthy === undefined ? {} : { unhealthy }),
                  nextCursor: page.nextCursor,
                  truncated: page.truncated,
                }),
                secrets,
              ),
            ),
          );
          return;
        }
        for (const restart of restarts) {
          console.error(
            redactSecrets(
              `${restart.name} restarted ${restart.restartCount} ${restart.restartCount === 1 ? "time" : "times"} (last exit code: ${restart.lastExitCode ?? "—"}${restart.crashLooping ? ", crash-looping" : ""}). Inspect the previous run: ${restart.next}`,
              secrets,
            ),
          );
        }
        if (lines.length === 0) {
          if (grep) return;
          const names = selected.join(", ");
          const window = options.since === undefined ? "" : ` in the last ${options.since}`;
          console.log(
            chalk.gray(
              `No log lines yet for ${names}. It may not have started, or it printed nothing${window}.`,
            ),
          );
          return;
        }
        const width = Math.max(0, ...lines.map((line) => line.resource.length));
        for (const line of lines) {
          const runLabel = runSelector !== "current" && line.run ? `[run ${line.run}] ` : "";
          console.log(
            redactSecrets(`${line.resource.padEnd(width)} | ${runLabel}${line.text}`, secrets),
          );
        }
        return;
      }

      if (options.run !== undefined) {
        fail("RUN_UNSUPPORTED", "--run is only available for local-process services", 2);
      }
      // Check the names against the project's resources before probing Tilt, so a typo reports
      // UNKNOWN_RESOURCE instead of a misleading "Could not reach Tilt" — the check restart and run do first.
      // The manifest list is not complete enough to reject a name when discovery skipped a service.json,
      // and a project orchestrated by its own imported Tiltfile keeps its resources in that Tiltfile, not
      // in service.json discovery — in both cases the running Tilt's own resource list is the check below.
      const tiltfileOrchestration = services.length > 0 && importsTiltfile;
      if (
        projectResources !== null &&
        !partialDiscovery &&
        !tiltfileOrchestration &&
        services.length > 0
      ) {
        const known = projectResources.map((resource) => resource.name);
        const unknown = services.find((name) => !known.includes(name));
        if (unknown !== undefined) {
          const error = errorFactories.unknownResource(unknown, known);
          fail(error.code, error.message, error.exitCode, error.suggestions);
        }
      }

      if (!(await isTiltAvailable())) {
        fail("TILT_MISSING", "Tilt is not installed. Run: flisk doctor");
      }

      const effectivePort =
        options.port !== undefined
          ? portText
          : resolveRuntimeTiltPort(projectRoot, { envPort: process.env.TILT_PORT });
      if (effectivePort === null) {
        fail("TILT_NOT_RUNNING", tiltUnreachableMessage(portText));
      }
      const activePortText = String(effectivePort);

      if (services.length > 0) {
        const known = await tiltResourceNames(activePortText);
        const unknown = services.filter((name) => known && !known.includes(name));
        const firstUnknown = unknown[0];
        if (tiltfileOrchestration && firstUnknown !== undefined) {
          // The manifest check cannot run for an imported Tiltfile, so Tilt's list is the resource check
          // and reports UNKNOWN_RESOURCE like the discovery check does for every other project.
          const error = errorFactories.unknownResource(firstUnknown, known ?? []);
          fail(error.code, error.message, error.exitCode, error.suggestions);
        }
        if (unknown.length > 0) {
          const error = errorFactories.unknownServices(unknown, known ?? []);
          const suggestions = error.suggestions;
          fail("UNKNOWN_SERVICE", error.message, error.exitCode, suggestions);
        }
      }
      let selectedServices = services;
      let unhealthy: UnhealthyService[] | undefined;
      if (options.unhealthy) {
        const bad = await tiltUnhealthyServices(projectRoot, activePortText);
        if (bad === null) fail("TILT_NOT_RUNNING", tiltUnreachableMessage(activePortText));
        const entries = bad ?? [];
        const badNames = new Set(entries.map((entry) => entry.name));
        selectedServices =
          services.length > 0
            ? services.filter((name) => badNames.has(name))
            : entries.map((entry) => entry.name);
        if (selectedServices.length === 0) return reportAllHealthy();
        const selectedNames = new Set(selectedServices);
        unhealthy = entries.filter((entry) => selectedNames.has(entry.name));
      }
      // In #4197, `tilt logs --since` returned the whole stored log and JSON lines carried the query time. For a
      // real time window, read the webview dump: it carries the timestamp Tilt recorded with each segment.
      const structured =
        Boolean(options.json) ||
        source !== undefined ||
        grep !== undefined ||
        options.since !== undefined;
      let windowLines: LogLine[];
      if (options.since !== undefined) {
        const dump = await runTilt("dump", ["webview", "--port", activePortText], {
          inheritStdio: false,
        });
        if (dump.exitCode !== 0) {
          const detail = dump.stderr.trim();
          if (!detail || isTiltConnectionFailure(detail)) {
            fail("TILT_NOT_RUNNING", tiltUnreachableMessage(activePortText));
          }
          fail(
            "TILT_LOG_TIMES_UNAVAILABLE",
            `Cannot read Tilt log timestamps for --since: ${detail}`,
            1,
            ["Omit --since to read all buffered logs"],
          );
        }
        // Bound the parse, then filter by service/source/time and apply --tail last, so --tail counts returned lines.
        const parsed = parseTiltWebviewLogLines(dump.stdout, MAX_LOG_TAIL);
        if (parsed === null) {
          return fail(
            "TILT_LOG_TIMES_UNAVAILABLE",
            "Tilt did not return readable log timestamps for --since.",
            1,
            ["Omit --since to read all buffered logs", "Check the Tilt version with: tilt version"],
          );
        }
        const scoped =
          selectedServices.length > 0
            ? parsed.filter(
                (line) => line.resource !== null && selectedServices.includes(line.resource),
              )
            : parsed;
        const dated = filterLogLinesSince(scoped, sinceMilliseconds(options.since));
        const sourceFiltered = source ? filterLogSource(dated, source) : dated;
        windowLines = redactLogLines(
          after !== undefined ? sourceFiltered : sourceFiltered.slice(-tail),
          secrets,
        );
      } else {
        const fetchTail = source || after !== undefined ? MAX_LOG_TAIL : tail;
        const args = ["--port", activePortText, "--tail", String(fetchTail)];
        if (structured) args.push("--json");
        // `--` so a service name that starts with "-" is never read as a Tilt flag.
        if (selectedServices.length > 0) args.push("--", ...selectedServices);

        const result = await runTilt("logs", args, { inheritStdio: false });
        if (result.exitCode !== 0) {
          const detail = result.stderr.trim();
          if (!detail || isTiltConnectionFailure(detail)) {
            fail("TILT_NOT_RUNNING", tiltUnreachableMessage(activePortText));
          }
          fail("TILT_LOGS_FAILED", `tilt logs failed: ${detail}`);
        }

        if (!structured) {
          process.stdout.write(redactSecrets(result.stdout, secrets));
          return;
        }
        const parsed = parseTiltLogLines(result.stdout, fetchTail);
        const sourceFiltered = source ? filterLogSource(parsed, source) : parsed;
        windowLines = redactLogLines(
          after !== undefined ? sourceFiltered : sourceFiltered.slice(-tail),
          secrets,
        );
      }
      const page = applyLogCursor(
        windowLines,
        after,
        after !== undefined && !grep ? tail : undefined,
      );
      const redacted = page.lines;
      const lines = grep ? filterLogContent(redacted, grep, context) : redacted;
      if (!options.json) {
        const width = Math.max(0, ...lines.map((line) => line.resource?.length ?? 0));
        for (const line of lines) {
          console.log(
            redactSecrets(`${(line.resource ?? "").padEnd(width)} | ${line.text}`, secrets),
          );
        }
        return;
      }
      console.log(
        JSON.stringify(
          redactValue(
            createMachineEnvelope({
              services: unhealthy === undefined ? services : selectedServices,
              tail,
              since: options.since ?? null,
              run: null,
              ...(source ? { source } : {}),
              lines,
              ...(unhealthy === undefined ? {} : { unhealthy }),
              nextCursor: page.nextCursor,
              truncated: page.truncated,
            }),
            secrets,
          ),
        ),
      );
    };

    await runCommand(action);
  });
