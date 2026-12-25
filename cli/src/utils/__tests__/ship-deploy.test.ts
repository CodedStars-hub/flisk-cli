// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from "vitest";
import { APPROVE_URL, deployWithShip } from "../ship-deploy.js";

type Answer = { status?: number; body?: unknown; isError?: boolean } | "offline";
const data = (value: unknown): Answer => ({
  body: { result: { untrusted: true, source: "ship", data: value } },
});
const refused = (error: string, message?: string): Answer => ({
  body: { error, message },
  isError: true,
});
const PENDING: Answer = { body: { pending: { id: "p1" } } };
const shop = (deployment: string | null, status: string | null = "live") => ({
  id: "1",
  repo: "Octo/Shop",
  status,
  url: null,
  deployment,
});
const LIVE = data({ status: "live", url: "https://shop.flisk.sh" });

/** Answers each action from its own list; the last answer repeats. */
function gateway(answers: Record<string, Answer[]>) {
  const calls: { action: string; args: unknown }[] = [];
  const fetchFn = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const { action, args } = JSON.parse(String(init?.body)).params.arguments;
    calls.push({ action, args });
    const list = answers[action] ?? [];
    const answer = list.length > 1 ? list.shift() : list[0];
    if (!answer || answer === "offline") throw new TypeError("fetch failed");
    return Response.json(
      {
        jsonrpc: "2.0",
        id: 1,
        result: {
          content: [{ type: "text", text: JSON.stringify(answer.body) }],
          isError: answer.isError ?? false,
        },
      },
      { status: answer.status ?? 200 },
    );
  });
  const waits: number[] = [];
  const onApprovalNeeded = vi.fn(async () => {});
  const onStarted = vi.fn();
  const deploy = () =>
    deployWithShip({
      repository: "octo/shop",
      accessToken: "fat_secret",
      fetch: fetchFn as unknown as typeof fetch,
      wait: async (milliseconds) => {
        waits.push(milliseconds);
      },
      onApprovalNeeded,
      onStarted,
    });
  return { deploy, calls, waits, onApprovalNeeded, onStarted, fetchFn };
}

describe("deployWithShip", () => {
  it("waits for the yes, then for the address", async () => {
    const world = gateway({
      projects: [data([shop("old")]), data([shop("old")]), data([shop("new", "queued")])],
      deploy: [PENDING],
      deployment: [data({ status: "running" }), LIVE],
    });
    expect(await world.deploy()).toEqual({ id: "new", url: "https://shop.flisk.sh/" });
    expect(world.onApprovalNeeded).toHaveBeenCalledExactlyOnceWith(APPROVE_URL);
    expect(world.onStarted).toHaveBeenCalledOnce();
    expect(world.calls.find(({ action }) => action === "deploy")?.args).toEqual({
      repo: "octo/shop",
    });
    expect(world.calls.at(-1)).toEqual({ action: "deployment", args: { id: "new" } });
    expect(world.waits).toEqual([10_000, 10_000, 10_000, 10_000]);
  });

  it("goes on after a few checks that got no answer", async () => {
    const world = gateway({
      projects: [
        data([]),
        "offline",
        refused("upstream", "ship answered 502"),
        data([shop("new")]),
      ],
      deploy: [PENDING],
      deployment: ["offline", LIVE],
    });
    expect(await world.deploy()).toMatchObject({ id: "new" });
  });

  it("gives up when no check gets an answer", async () => {
    const world = gateway({ projects: [data([]), "offline"], deploy: [PENDING] });
    await expect(world.deploy()).rejects.toMatchObject({ code: "SHIP_UNREACHABLE" });
    expect(world.waits).toHaveLength(4);
  });

  it("says that the deploy may still go on when only the check was refused", async () => {
    const world = gateway({
      projects: [data([]), data([shop("new")])],
      deploy: [PENDING],
      deployment: [refused("daily_limit")],
    });
    await expect(world.deploy()).rejects.toMatchObject({
      code: "SHIP_BUSY",
      message: expect.stringContaining("may still go on"),
    });
  });

  it("names the missing provider when a project never had a deploy", async () => {
    const world = gateway({ projects: [data([shop(null, null)])], deploy: [PENDING] });
    await expect(world.deploy()).rejects.toMatchObject({
      code: "NOT_APPROVED",
      suggestions: expect.arrayContaining([expect.stringContaining("connect a free provider")]),
    });
  });

  it("asks for nothing while another deploy is running", async () => {
    const world = gateway({ projects: [data([shop("old", "running")])] });
    await expect(world.deploy()).rejects.toMatchObject({ code: "DEPLOY_RUNNING" });
    expect(world.calls).toHaveLength(1);
  });

  it("stops when nobody approves it in 10 minutes", async () => {
    const world = gateway({ projects: [data([shop("old")])], deploy: [PENDING] });
    await expect(world.deploy()).rejects.toMatchObject({ code: "NOT_APPROVED" });
    expect(world.waits.length * 10).toBeGreaterThan(600);
    expect(world.onStarted).not.toHaveBeenCalled();
  });

  it("says that a provider is missing when a new project gets no deploy", async () => {
    const world = gateway({ projects: [data([]), data([shop(null, null)])], deploy: [PENDING] });
    await expect(world.deploy()).rejects.toMatchObject({ code: "DEPLOY_NOT_STARTED" });
    expect(world.waits).toHaveLength(2);
  });

  it("shows the reason and the last log lines of a failed deploy, without control characters", async () => {
    const log = `${Array.from({ length: 50 }, (_, line) => `line ${line}`).join("\n")}\n\u001b]0;x\u0007\u001b[31mnpm\r failed\n`;
    const world = gateway({
      projects: [data([]), data([shop("new")])],
      deploy: [PENDING],
      deployment: [data({ status: "failed", reason: "build\u001b[2J failed", log })],
    });
    const failure = await world.deploy().catch((error: unknown) => error as Error);
    expect(failure).toMatchObject({ code: "DEPLOY_FAILED" });
    const { message } = failure as Error;
    expect(message).toMatch(/^The deploy failed: build failed\nline 31\n/);
    expect(message).toMatch(/npm {1,2}failed$/);
    expect(message).not.toMatch(/(?!\n)\p{Cc}/u);
  });

  it("removes colour codes that the gateway already broke", async () => {
    const world = gateway({
      projects: [data([]), data([shop("new")])],
      deploy: [PENDING],
      deployment: [data({ status: "failed", log: " [31mnpm ERR! [0m took [5m] [1;32mok" })],
    });
    await expect(world.deploy()).rejects.toThrow("The deploy failed\nnpm ERR! took [5m]ok");
  });

  it.each<[string, Answer]>([
    ["DEPLOY_STOPPED", data({ status: "replaced" })],
    ["SHIP_FAILED", data({ status: "live", url: "javascript:alert(1)" })],
    ["DEPLOY_TIMEOUT", data({ status: "running" })],
  ])("ends with %s", async (code, deployment) => {
    const world = gateway({
      projects: [data([]), data([shop("new")])],
      deploy: [PENDING],
      deployment: [deployment],
    });
    await expect(world.deploy()).rejects.toMatchObject({ code });
  });

  it.each<[string, Answer]>([
    ["SIGN_IN_ENDED", { status: 401, body: {} }],
    ["SHIP_NOT_ALLOWED", refused("not_ticked")],
    ["SHIP_BUSY", refused("daily_limit")],
    ["SHIP_UNREACHABLE", { status: 429, body: {} }],
    ["SHIP_UNREACHABLE", "offline"],
    ["SHIP_REFUSED", refused("args", "no")],
    ["SHIP_REFUSED", { body: "text" }],
  ])("stops with %s before asking for anything", async (code, projects) => {
    const world = gateway({ projects: [projects] });
    const failure = await world.deploy().catch((error: unknown) => error);
    expect(failure).toMatchObject({ code });
    expect(JSON.stringify(failure) + String(failure)).not.toContain("fat_secret");
    expect(world.calls).toHaveLength(1);
  });
});
