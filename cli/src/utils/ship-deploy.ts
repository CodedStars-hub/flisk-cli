// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
/**
 * Puts a repository online with Ship, through the `ship` connector of connectors.flisk.si (connectors ADR 0130 and 0131).
 *
 * The gateway only parks the deploy: it runs after the person approves it on account.flisk.si, and the answer goes to that
 * page, not to us. So the project's newest deployment is remembered first, and a newer one is taken as their yes. It can
 * also be one that somebody started on Ship's page meanwhile, so the messages do not say "approved".
 */
import { stripVTControlCharacters } from "node:util";
import { CONNECTORS_ORIGIN } from "./flisk-sign-in.js";
import { JsonCommandError } from "./json-command.js";

/** The person approves here. Not taken from the server's answer, because it is opened in their browser. */
export const APPROVE_URL = "https://account.flisk.si/waiting";
const REQUEST_TIMEOUT_MS = 30_000;
/** Ship asks callers not to check more often. */
const CHECK_EVERY_MS = 10_000;
/** The gateway drops a deploy that nobody approved after 10 minutes. */
const APPROVAL_CHECKS = 61;
/** Ship ends a deploy itself after 15 minutes. */
const DEPLOY_CHECKS = 100;
/** Checks in a row that may fail before the command gives up. */
const FAILED_CHECKS_ALLOWED = 3;
const LOG_LINES = 20;

export interface Deployment {
  id: string;
  url: string;
}

export interface ShipDeployOptions {
  repository: string;
  accessToken: string;
  onApprovalNeeded: (url: string) => Promise<void>;
  onStarted: () => void;
  origin?: string;
  fetch?: typeof fetch;
  wait?: (milliseconds: number) => Promise<void>;
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const textOf = (value: unknown): string => (typeof value === "string" ? value : "");

/**
 * What is left of a colour code after the gateway made its escape character a space. `[5m]`, a time in brackets, stays.
 */
const BROKEN_COLOUR = / \[\d{1,3}(?:;\d{1,3})*m(?!\])/g;

/** Text from a server or from the deployed app, safe to print: line breaks stay, other control characters go. */
const printable = (value: unknown): string =>
  stripVTControlCharacters(textOf(value))
    .replace(/(?!\n)\p{Cc}/gu, " ")
    .replace(BROKEN_COLOUR, "");

const shipError = (code: string, message: string, suggestions: string[]) =>
  new JsonCommandError(code, message, suggestions);

const PROJECT_PAGE = "See the project at https://ship.flisk.si";

/** A request that got no usable answer, which says nothing about a deploy that was asked for before. */
class RequestError extends JsonCommandError {}

/** The gateway or Ship could not answer now; the next check may work. */
class TemporaryError extends RequestError {
  constructor(message: string) {
    super("SHIP_UNREACHABLE", message, [PROJECT_PAGE, "Try again later"]);
  }
}

function refusal({ error, message }: Json): RequestError {
  if (error === "daily_limit") {
    return new RequestError(
      "SHIP_BUSY",
      "You reached today's limit of requests from this computer",
      ["Try again tomorrow, or deploy at https://ship.flisk.si"],
    );
  }
  if (error === "not_ticked") {
    return new RequestError("SHIP_NOT_ALLOWED", "You did not allow Ship when you signed in", [
      "Run `flisk login` again and tick Ship",
    ]);
  }
  if (error === "upstream" || error === "rate limited" || error === "unavailable") {
    return new TemporaryError(printable(message) || "Ship did not answer");
  }
  return new RequestError("SHIP_REFUSED", printable(message) || "Ship refused the request", [
    PROJECT_PAGE,
  ]);
}

type CallShip = (action: string, args?: Json) => Promise<Json>;

/** One MCP `call` of the ship connector. The access token is only in the header and never in an error. */
function shipCaller({
  accessToken,
  origin = CONNECTORS_ORIGIN,
  fetch: fetchFn = fetch,
}: ShipDeployOptions): CallShip {
  return async (action, args = {}) => {
    let response: Response;
    let message: unknown;
    try {
      response = await fetchFn(`${origin}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "call", arguments: { connector: "ship", action, args } },
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      message = await response.json().catch(() => null);
    } catch {
      throw new TemporaryError(`Could not reach ${new URL(origin).host}`);
    }
    if (response.status === 401) {
      throw new RequestError("SIGN_IN_ENDED", "Your sign-in has ended", [
        "Run `flisk login` again",
      ]);
    }
    if (response.status === 429 || response.status >= 500) {
      throw new TemporaryError(`${new URL(origin).host} is busy (HTTP ${response.status})`);
    }
    const result = isObject(message) && isObject(message.result) ? message.result : null;
    const content = Array.isArray(result?.content) ? result.content[0] : null;
    let body: unknown = null;
    try {
      body = JSON.parse(textOf(content?.text));
    } catch {
      // Handled below, together with an answer that is JSON but not an object.
    }
    if (!isObject(body)) {
      throw new RequestError(
        "SHIP_REFUSED",
        `${new URL(origin).host} sent an answer this version does not understand`,
        ["Update Flisk, then run `flisk ship` again"],
      );
    }
    if (result?.isError) throw refusal(body);
    return body;
  };
}

const dataOf = (body: Json): unknown => (isObject(body.result) ? body.result.data : undefined);

/** The project of this repository, or null when Ship does not have it yet. */
async function findProject(callShip: CallShip, repository: string): Promise<Json | null> {
  const projects = dataOf(await callShip("projects"));
  if (!Array.isArray(projects)) throw new TemporaryError("Ship gave no readable answer");
  const name = repository.toLowerCase();
  return (
    projects.find((project) => isObject(project) && textOf(project.repo).toLowerCase() === name) ??
    null
  );
}

/** Asks `check` every 10 seconds until it has an answer. Null when it never had one. */
async function waitFor<T>(
  check: () => Promise<T | null>,
  checks: number,
  wait: (milliseconds: number) => Promise<void>,
): Promise<T | null> {
  let failed = 0;
  for (let round = 0; round < checks; round += 1) {
    await wait(CHECK_EVERY_MS);
    try {
      const answer = await check();
      if (answer !== null) return answer;
      failed = 0;
    } catch (error) {
      failed += 1;
      if (error instanceof TemporaryError && failed <= FAILED_CHECKS_ALLOWED) continue;
      if (!(error instanceof RequestError)) throw error;
      throw shipError(
        error.code,
        `${error.message}. This command stopped looking, but the deploy may still go on`,
        [PROJECT_PAGE, `If you did not approve it yet, it waits for 10 minutes at ${APPROVE_URL}`],
      );
    }
  }
  return null;
}

function readFinished(deployment: Json, id: string): Deployment | null {
  const { status } = deployment;
  if (status === "live") {
    const address = textOf(deployment.url);
    if (address.startsWith("https://") && URL.canParse(address)) {
      return { id, url: new URL(address).href };
    }
    throw shipError("SHIP_FAILED", "The project is live, but Ship did not send its address", [
      PROJECT_PAGE,
    ]);
  }
  if (status === "failed") {
    const log = printable(deployment.log).trim().split("\n").slice(-LOG_LINES).join("\n");
    const reason = printable(deployment.reason).trim();
    throw shipError(
      "DEPLOY_FAILED",
      [`The deploy failed${reason ? `: ${reason}` : ""}`, log].filter(Boolean).join("\n"),
      [PROJECT_PAGE],
    );
  }
  if (status === "stopped" || status === "replaced") {
    throw shipError("DEPLOY_STOPPED", `The deploy was ${status} before it was live`, [
      PROJECT_PAGE,
    ]);
  }
  return null;
}

export async function deployWithShip(options: ShipDeployOptions): Promise<Deployment> {
  const {
    repository,
    wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  } = options;
  const callShip = shipCaller(options);

  const before = await findProject(callShip, repository);
  if (before?.status === "queued" || before?.status === "running") {
    throw shipError("DEPLOY_RUNNING", `A deploy of ${repository} is still running`, [
      "Wait until it is done, then run `flisk ship` again",
      PROJECT_PAGE,
    ]);
  }
  const asked = await callShip("deploy", { repo: repository });
  if (!isObject(asked.pending)) {
    throw shipError("SHIP_REFUSED", "Ship did not accept the deploy", [PROJECT_PAGE]);
  }
  await options.onApprovalNeeded(APPROVE_URL);

  let checksWithoutDeploy = 0;
  const id = await waitFor(
    async () => {
      const project = await findProject(callShip, repository);
      const newest = textOf(project?.deployment);
      if (newest && newest !== before?.deployment) return newest;
      // Approving makes the project first and the deploy right after it. Without the second, Ship refused it.
      if (project && !before) checksWithoutDeploy += 1;
      if (checksWithoutDeploy > 1) {
        throw shipError("DEPLOY_NOT_STARTED", "You approved it, but Ship could not start", [
          "Connect a free provider at https://ship.flisk.si, then run `flisk ship` again",
        ]);
      }
      return null;
    },
    APPROVAL_CHECKS,
    wait,
  );
  if (!id) {
    throw shipError("NOT_APPROVED", "No deploy started within 10 minutes", [
      "Run `flisk ship` again and approve it in the browser",
      ...(before?.deployment
        ? []
        : ["If you did approve it, connect a free provider at https://ship.flisk.si first"]),
    ]);
  }
  options.onStarted();

  const finished = await waitFor(
    async () => {
      const deployment = dataOf(await callShip("deployment", { id }));
      return isObject(deployment) ? readFinished(deployment, id) : null;
    },
    DEPLOY_CHECKS,
    wait,
  );
  if (finished) return finished;
  throw shipError(
    "DEPLOY_TIMEOUT",
    "The deploy is not done yet, and this command stopped waiting",
    [PROJECT_PAGE],
  );
}
