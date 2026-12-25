// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { createHash } from "node:crypto";
import { get } from "node:http";
import { connect } from "node:net";
import { describe, expect, it } from "vitest";
import {
  endSignIn,
  matchCode,
  refreshSignIn,
  type SignInPrompt,
  signIn,
} from "../flisk-sign-in.js";

const ORIGIN = "https://connectors.test";
const never = () => new Promise<void>(() => {});

interface Call {
  path: string;
  body: string;
}

/** A stand-in for connectors.flisk.si. The callback on this computer is real. */
function server(token: () => Response = () => Response.json(TOKEN_ANSWER)) {
  const calls: Call[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    calls.push({ path, body: String(init?.body) });
    return path === "/agent/register" ? Response.json({ client_id: "client-1" }) : token();
  }) as typeof fetch;
  return { calls, fetch: fetchFn };
}

const TOKEN_ANSWER = {
  access_token: "fat_a",
  refresh_token: "frt_r",
  expires_in: 3600,
  login: "octo",
};

/** What the browser does after Allow: goes back to the address the CLI gave. */
async function comeBack({ url }: SignInPrompt, answer: Record<string, string> = { code: "c1" }) {
  const asked = new URL(url).searchParams;
  const back = new URL(asked.get("redirect_uri") as string);
  back.search = new URLSearchParams({ state: asked.get("state") as string, ...answer }).toString();
  return fetch(back);
}

describe("matchCode", () => {
  it("gives the code the server shows for the same challenge", () => {
    // The same pair is in flisk-sh/connectors, worker/test/agents.test.js.
    expect(matchCode("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")).toBe("MPSN-WVDN");
  });
});

describe("signIn", () => {
  it("asks for Ship with PKCE and changes the answer for tokens", async () => {
    const { calls, fetch: fetchFn } = server();
    let shown: SignInPrompt | undefined;
    const tokens = await signIn({
      origin: ORIGIN,
      fetch: fetchFn,
      prompt: async (prompt) => {
        shown = prompt;
        expect((await comeBack(prompt)).status).toBe(200);
      },
    });
    expect(tokens).toMatchObject({
      accessToken: "fat_a",
      refreshToken: "frt_r",
      clientId: "client-1",
      login: "octo",
    });
    const asked = new URL(shown?.url as string).searchParams;
    expect(asked.get("connectors")).toBe("ship");
    expect(asked.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    const sent = new URLSearchParams(calls[1]?.body);
    expect(
      createHash("sha256")
        .update(String(sent.get("code_verifier")))
        .digest("base64url"),
    ).toBe(asked.get("code_challenge"));
    expect(shown?.code).toBe(matchCode(asked.get("code_challenge") as string));
    expect(shown?.url).not.toContain(String(sent.get("code_verifier")));
  });

  it("finishes when the browser answers before the person presses Enter", async () => {
    let signal: AbortSignal | undefined;
    await signIn({
      origin: ORIGIN,
      fetch: server().fetch,
      prompt: async (prompt, abort) => {
        signal = abort;
        void comeBack(prompt);
        await never();
      },
    });
    expect(signal?.aborted).toBe(true);
  });

  it("ignores an answer with another state and keeps waiting", async () => {
    const tokens = await signIn({
      origin: ORIGIN,
      fetch: server().fetch,
      prompt: async (prompt) => {
        expect((await comeBack(prompt, { state: "other", code: "evil" })).status).toBe(400);
        await comeBack(prompt);
      },
    });
    expect(tokens.accessToken).toBe("fat_a");
  });

  it("finishes when the browser is gone before the page is sent", async () => {
    const tokens = await signIn({
      origin: ORIGIN,
      fetch: server().fetch,
      timeoutMs: 2_000,
      prompt: async (prompt) => {
        const asked = new URL(prompt.url).searchParams;
        const back = new URL(asked.get("redirect_uri") as string);
        const socket = connect(Number(back.port), back.hostname);
        socket.write(
          `GET /callback?state=${asked.get("state")}&code=c1 HTTP/1.1\r\nHost: x\r\n\r\n`,
        );
        socket.once("connect", () => setImmediate(() => socket.resetAndDestroy()));
      },
    });
    expect(tokens.accessToken).toBe("fat_a");
  });

  it("answers 400 to an address that does not parse", async () => {
    await signIn({
      origin: ORIGIN,
      fetch: server().fetch,
      prompt: async (prompt) => {
        const port = Number(
          new URL(new URL(prompt.url).searchParams.get("redirect_uri") as string).port,
        );
        const status = await new Promise((resolve) =>
          get({ host: "127.0.0.1", port, path: "//" }, (response) => {
            response.resume();
            resolve(response.statusCode);
          }),
        );
        expect(status).toBe(400);
        await comeBack(prompt);
      },
    });
  });

  it("says so when Flisk does not offer Ship", async () => {
    const result = signIn({
      origin: ORIGIN,
      fetch: server().fetch,
      prompt: async (prompt) => void (await comeBack(prompt, { error: "invalid_scope" })),
    });
    await expect(result).rejects.toThrow("Flisk does not offer Ship right now");
  });

  it("says so when the person presses Cancel, and asks for no tokens", async () => {
    const { calls, fetch: fetchFn } = server();
    const result = signIn({
      origin: ORIGIN,
      fetch: fetchFn,
      prompt: async (prompt) => void (await comeBack(prompt, { error: "access_denied" })),
    });
    await expect(result).rejects.toThrow(/pressed Cancel/);
    expect(calls.map((call) => call.path)).toEqual(["/agent/register"]);
  });

  it("gives up when nobody answers", async () => {
    const result = signIn({
      origin: ORIGIN,
      fetch: server().fetch,
      timeoutMs: 20,
      prompt: never,
    });
    await expect(result).rejects.toThrow(/in time/);
  });

  it("does not repeat what the server said when it refuses", async () => {
    const refuse = () => Response.json({ error_description: "secret-c1" }, { status: 400 });
    const result = signIn({
      origin: ORIGIN,
      fetch: server(refuse).fetch,
      prompt: async (prompt) => void (await comeBack(prompt)),
    });
    await expect(result).rejects.toThrow("connectors.test refused the sign-in (HTTP 400)");
  });

  it("does not print a name that is not a GitHub name", async () => {
    const odd = () => Response.json({ ...TOKEN_ANSWER, login: "\u001b[2Jx" });
    const tokens = await signIn({
      origin: ORIGIN,
      fetch: server(odd).fetch,
      prompt: async (prompt) => void (await comeBack(prompt)),
    });
    expect(tokens.login).toBeUndefined();
  });
});

describe("refreshSignIn", () => {
  const old = {
    accessToken: "a",
    refreshToken: "frt_r",
    expiresAt: 0,
    clientId: "c",
    login: "octo",
  };

  it("returns the new tokens and keeps the rest", async () => {
    const answer = { access_token: "a2", refresh_token: "r2", expires_in: 3600 };
    const { calls, fetch: fetchFn } = server(() => Response.json(answer));
    const renewed = await refreshSignIn(old, { origin: ORIGIN, fetch: fetchFn });
    expect(renewed).toMatchObject({
      accessToken: "a2",
      refreshToken: "r2",
      clientId: "c",
      login: "octo",
    });
    expect(renewed?.expiresAt).toBeGreaterThan(Date.now() + 3_500_000);
    expect(Object.fromEntries(new URLSearchParams(calls[0]?.body))).toEqual({
      grant_type: "refresh_token",
      refresh_token: "frt_r",
      client_id: "c",
    });
  });

  it("is null when the server ended the sign-in", async () => {
    const { fetch: fetchFn } = server(() =>
      Response.json({ error: "invalid_grant" }, { status: 400 }),
    );
    expect(await refreshSignIn(old, { origin: ORIGIN, fetch: fetchFn })).toBeNull();
  });

  it.each([429, 503])("throws on HTTP %i, so the sign-in is kept", async (status) => {
    const { fetch: fetchFn } = server(() => new Response("{}", { status }));
    await expect(refreshSignIn(old, { origin: ORIGIN, fetch: fetchFn })).rejects.toMatchObject({
      code: "SIGN_IN_FAILED",
    });
  });
});

describe("endSignIn", () => {
  const tokens = { accessToken: "a", refreshToken: "frt_r", expiresAt: 0, clientId: "c" };

  it.each([
    [200, true],
    [404, false],
  ])("HTTP %i means ended: %s", async (status, expected) => {
    const { calls, fetch: fetchFn } = server(() => new Response("{}", { status }));
    expect(await endSignIn(tokens, { origin: ORIGIN, fetch: fetchFn })).toBe(expected);
    expect(calls[0]?.path).toBe("/agent/revoke");
    expect(new URLSearchParams(calls[0]?.body).get("token")).toBe("frt_r");
  });

  it("is false when the server cannot be reached", async () => {
    const down = (async () => Promise.reject(new Error("offline"))) as typeof fetch;
    expect(await endSignIn(tokens, { origin: ORIGIN, fetch: down })).toBe(false);
  });
});
