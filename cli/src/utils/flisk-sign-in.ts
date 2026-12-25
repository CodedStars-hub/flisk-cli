// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
/**
 * Signs the person in on connectors.flisk.si from the terminal (connectors ADR 0131 and 0153): OAuth with PKCE, where the
 * browser returns the answer to a one-time address on this computer.
 *
 * How the code is used is kept in `matchCode` and `SignInPrompt`: the terminal and the page show the same code, and the
 * person compares them.
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { FliskTokens } from "./flisk-tokens.js";
import { JsonCommandError } from "./json-command.js";

export const CONNECTORS_ORIGIN = "https://connectors.flisk.si";
/** The connectors the CLI asks for. The person still ticks them on the page. */
const ASKED_CONNECTORS = "ship";
const REQUEST_TIMEOUT_MS = 15_000;
/** The page on connectors.flisk.si lives as long. */
const ANSWER_TIMEOUT_MS = 10 * 60_000;

export interface SignInPrompt {
  code: string;
  url: string;
}

export interface SignInOptions {
  /** Shows the code and the address, and opens the browser. Aborted when the answer is there or the wait is over. */
  prompt: (prompt: SignInPrompt, signal: AbortSignal) => Promise<void>;
  origin?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/**
 * The code shown here and on the page, calculated by both from the PKCE challenge. It is not a secret. The server has the
 * same function (flisk-sh/connectors, worker/src/agents.js); changing one means changing both.
 */
export function matchCode(challenge: string): string {
  const letters = "BCDFGHJKLMNPQRSTVWXZ";
  const hash = createHash("sha256").update(`flisk-code:${challenge}`).digest();
  const code = [...hash.subarray(0, 8)].map((byte) => letters[byte % letters.length]).join("");
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

const signInError = (message: string, suggestions: string[] = ["Run `flisk login` again"]) =>
  new JsonCommandError("SIGN_IN_FAILED", message, suggestions);

/** One request to connectors.flisk.si. The body of an error is never shown: it could repeat what was sent. */
async function request(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetchFn(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch {
    throw signInError(`Could not reach ${new URL(url).host}`, [
      "Check your internet connection, then run `flisk login` again",
    ]);
  }
  if (response.status === 429) {
    throw signInError("Flisk is busy: its request limit is reached", ["Try again later"]);
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok || typeof body !== "object" || body === null) {
    throw signInError(`${new URL(url).host} refused the sign-in (HTTP ${response.status})`);
  }
  return body as Record<string, unknown>;
}

function text(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== "string" || !value) {
    throw signInError("connectors.flisk.si sent an answer this version does not understand", [
      "Update Flisk, then run `flisk login` again",
    ]);
  }
  return value;
}

function readTokens(
  body: Record<string, unknown>,
): Pick<FliskTokens, "accessToken" | "refreshToken" | "expiresAt"> {
  const seconds = typeof body.expires_in === "number" ? body.expires_in : 0;
  return {
    accessToken: text(body, "access_token"),
    refreshToken: text(body, "refresh_token"),
    expiresAt: Date.now() + seconds * 1000,
  };
}

const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'",
  "referrer-policy": "no-referrer",
  connection: "close",
};
// gel:no-site-chrome a local page that lives for a moment, with the one-time code in its address: it loads nothing.
const answerPage = (message: string) =>
  `<!doctype html><meta charset="utf-8"><title>Flisk</title><p>${message}</p>`;

const REFUSALS: Readonly<Record<string, string>> = {
  access_denied: "You pressed Cancel in the browser, so you are not signed in",
  invalid_scope: "Flisk does not offer Ship right now",
};

/** The answer in this request, or null when it is not the one that belongs to `state`. */
function readAnswer(
  incoming: IncomingMessage,
  state: string,
): { code: string } | { error: string } | null {
  // Any program on this computer can send anything here, so an address that does not parse must not throw.
  const [path, query = ""] = (incoming.url ?? "").split("?", 2);
  const answer = new URLSearchParams(query);
  if (incoming.method !== "GET" || path !== "/callback" || answer.get("state") !== state) {
    return null;
  }
  const code = answer.get("code");
  if (code) return { code };
  const error = answer.get("error");
  return error ? { error } : null;
}

/** Waits for the browser to come back with the code that belongs to `state`. Anything else gets a 400 and is ignored. */
function waitForAnswer(server: Server, state: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(signInError("Nobody answered in the browser in time")),
      timeoutMs,
    );
    // The open server keeps the command alive while it waits; once that is closed, this must not.
    timer.unref();
    server.on("request", (incoming, response) => {
      const answer = readAnswer(incoming, state);
      if (!answer) {
        response.writeHead(400, PAGE_HEADERS);
        response.end(answerPage("This is not the answer Flisk waits for."));
        return;
      }
      // `close` comes after the page is sent, and also when the browser is gone already. The caller closes the server next.
      response.once("close", () => {
        clearTimeout(timer);
        if ("code" in answer) resolve(answer.code);
        else
          reject(signInError(REFUSALS[answer.error] ?? "connectors.flisk.si refused the sign-in"));
      });
      response.writeHead(200, PAGE_HEADERS);
      response.end(
        answerPage(
          "code" in answer
            ? "Done. Go back to your terminal."
            : "You are not signed in. You can close this page.",
        ),
      );
    });
  });
}

export async function signIn(options: SignInOptions): Promise<FliskTokens> {
  const {
    origin = CONNECTORS_ORIGIN,
    fetch: fetchFn = fetch,
    timeoutMs = ANSWER_TIMEOUT_MS,
  } = options;
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = randomBytes(16).toString("base64url");

  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", () => reject(signInError("Could not open a port on this computer")));
    server.listen(0, "127.0.0.1", resolve);
  });
  const prompting = new AbortController();
  try {
    const redirectUri = `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`;
    const client = await request(fetchFn, `${origin}/agent/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Flisk CLI", redirect_uris: [redirectUri] }),
    });
    const clientId = text(client, "client_id");

    const url = new URL("/agent/authorize", origin);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
      connectors: ASKED_CONNECTORS,
    }).toString();

    const answer = waitForAnswer(server, state, timeoutMs);
    // The person may open the address by hand and never press Enter, so the answer can come before the prompt is done.
    const prompted = options.prompt(
      { code: matchCode(challenge), url: url.href },
      prompting.signal,
    );
    const code = await Promise.race([answer, prompted.then(() => answer)]);

    const body = await request(fetchFn, `${origin}/agent/token`, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: verifier,
      }),
    });
    // The name is printed, so only a GitHub name is taken.
    const login = typeof body.login === "string" && /^[A-Za-z0-9-]{1,39}$/.test(body.login);
    return {
      ...readTokens(body),
      clientId,
      ...(login ? { login: body.login as string } : {}),
    };
  } finally {
    prompting.abort();
    server.close();
    server.closeAllConnections();
  }
}

/**
 * New tokens for a sign-in whose access token is about to end, or null when the server no longer knows the sign-in. The
 * old refresh token works once, so the caller must save what this returns.
 */
export async function refreshSignIn(
  tokens: FliskTokens,
  options: { origin?: string; fetch?: typeof fetch } = {},
): Promise<FliskTokens | null> {
  const { origin = CONNECTORS_ORIGIN, fetch: fetchFn = fetch } = options;
  let isEnded = false;
  const watching: typeof fetch = async (...args) => {
    const response = await fetchFn(...args);
    // RFC 6749: 400 is the answer for a refresh token that ended, was used before or was revoked.
    isEnded = response.status === 400;
    return response;
  };
  try {
    const body = await request(watching, `${origin}/agent/token`, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: tokens.refreshToken,
        client_id: tokens.clientId,
      }),
    });
    return { ...tokens, ...readTokens(body) };
  } catch (error) {
    if (isEnded) return null;
    throw error;
  }
}

/** Ends the connection on the server, so the tokens stop working everywhere. False when the server did not confirm it. */
export async function endSignIn(
  tokens: FliskTokens,
  options: { origin?: string; fetch?: typeof fetch } = {},
): Promise<boolean> {
  const { origin = CONNECTORS_ORIGIN, fetch: fetchFn = fetch } = options;
  try {
    const response = await fetchFn(`${origin}/agent/revoke`, {
      method: "POST",
      body: new URLSearchParams({ token: tokens.refreshToken, token_type_hint: "refresh_token" }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}
