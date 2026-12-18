// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT

import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanEnv, createTempProject, fliskBin } from "../../test-support/index.js";
import type { HostPortPlan } from "../../types/index.js";
import { probeHostPort } from "../../utils/doctor-runtime.js";
import { writeSavedHostPortPlan } from "../../utils/host-port-config.js";
import { writeNativeRunState } from "../../utils/native-runtime/state.js";
import { tiltGetUiResources } from "../../utils/up-readiness/format.js";
import { openUrl } from "../../utils/url-actions.js";
import {
  type FrontendTarget,
  findReadyFrontend,
  isFrontendReady,
  listFrontendTargets,
  openFirstFrontend,
  pickReadyFrontend,
  shouldWaitForFrontend,
} from "../open.js";

vi.mock("../../utils/url-actions.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/url-actions.js")>()),
  openUrl: vi.fn(),
}));
// No Tilt answers unless a test says otherwise, so no test depends on what runs on this machine's Tilt port.
vi.mock("../../utils/up-readiness/format.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/up-readiness/format.js")>()),
  tiltGetUiResources: vi.fn(),
}));
vi.mock("../../utils/doctor-runtime.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/doctor-runtime.js")>()),
  probeHostPort: vi.fn(),
}));

// Port 9 (discard) is closed on every machine, so nothing answers here.
const targets: FrontendTarget[] = [
  { name: "admin", url: "http://127.0.0.1:9/" },
  { name: "storefront", url: "http://127.0.0.1:9/" },
];

const SAVED_PLAN: HostPortPlan = {
  ingressHttp: 80,
  ingressHttps: 443,
  postgres: 5432,
  requested: { ingressHttp: 80, ingressHttps: 443, postgres: 5432 },
  explicit: { ingressHttp: false, ingressHttps: false, postgres: false },
  reason: {
    ingressHttp: "preferred port 80 is available",
    ingressHttps: "preferred port 443 is available",
    postgres: "preferred port 5432 is available",
  },
};

function createShopProject(): string {
  const projectRoot = createTempProject({
    projectJson: { project: { name: "demo-shop" } },
    stacks: {
      web: {
        admin: { appType: "frontend" },
        storefront: { appType: "frontend", basePath: "/shop" },
        "orders-api": { appType: "backend" },
      },
    },
  });
  writeSavedHostPortPlan(projectRoot, SAVED_PLAN);
  return projectRoot;
}

describe("isFrontendReady", () => {
  it("is false when the URL does not answer", async () => {
    expect(await isFrontendReady("http://127.0.0.1:1/", 200)).toBe(false);
  });

  it("keeps waiting through Traefik's missing-route response, then accepts an app redirect", async () => {
    vi.useFakeTimers();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("404 page not found\n", { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: "/login" } }));
    vi.stubGlobal("fetch", fetch);
    try {
      const waiting = pickReadyFrontend([targets[0]], 4_000);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await waiting).toEqual(targets[0]);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(fetch.mock.calls[1][1]).toMatchObject({ redirect: "manual" });
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it.each([401, 403, 404])("accepts a frontend's own %i response", async (status) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("app response", { status })));
    try {
      expect(await isFrontendReady(targets[0].url)).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("shouldWaitForFrontend", () => {
  beforeEach(() => {
    vi.mocked(tiltGetUiResources).mockResolvedValue(null);
    vi.mocked(probeHostPort).mockResolvedValue("free");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("does not wait for a container project when flisk up never ran and no Tilt answers", async () => {
    expect(await shouldWaitForFrontend(createShopProject())).toBe(false);
  });

  it("waits for a container project when a Tilt answers", async () => {
    vi.mocked(tiltGetUiResources).mockResolvedValue('{"items":[]}');
    expect(await shouldWaitForFrontend(createShopProject())).toBe(true);
  });

  it("waits for a container project that flisk up started before its Tilt is listening", async () => {
    const projectRoot = createShopProject();
    writeSavedHostPortPlan(projectRoot, { ...SAVED_PLAN, tiltUi: 10350 });
    expect(await shouldWaitForFrontend(projectRoot)).toBe(true);
  });

  it("prints that nothing is running, not that the stack is, when no Tilt answers", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("refused")));
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      logs.push(args.join(" "));
    });
    const url = await openFirstFrontend(createShopProject());
    const output = logs.join("\n");
    expect(url).toBeNull();
    expect(output).toContain("Nothing is running. Start the stack with `flisk up`.");
    expect(output).not.toContain("The stack is running");
  });

  it("keeps the Docker advice when Tilt answers but the ingress port is unreachable", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("refused")));
    vi.mocked(tiltGetUiResources).mockResolvedValue('{"items":[]}');
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      logs.push(args.join(" "));
    });
    const run = openFirstFrontend(createShopProject());
    await vi.advanceTimersByTimeAsync(121_000);
    await run;
    expect(logs.join("\n")).toContain("cannot reach port 80");
  });

  it("keeps waiting up to 120 s when Tilt answers and the frontend is not ready yet", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("refused")));
    vi.mocked(tiltGetUiResources).mockResolvedValue('{"items":[]}');
    vi.mocked(probeHostPort).mockResolvedValue("in-use");
    vi.spyOn(console, "log").mockImplementation(() => {});
    let finished = false;
    const run = openFirstFrontend(createShopProject()).then(() => {
      finished = true;
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(finished).toBe(false);
    await vi.advanceTimersByTimeAsync(61_000);
    await run;
    expect(finished).toBe(true);
  });

  it("does not wait for a native project when the running stack excludes the frontend", async () => {
    const root = createTempProject({
      projectJson: { project: { name: "s1" } },
      stacks: {
        web: {
          "s1-web": { appType: "frontend", command: "npm run dev", port: 3000 },
          w1: { appType: "worker", command: "node worker.js" },
        },
      },
    });
    writeNativeRunState(root, {
      pid: process.pid,
      startedAt: new Date().toISOString(),
      services: { w1: { pid: process.pid, ready: true } },
    });

    expect(await shouldWaitForFrontend(root)).toBe(false);
  });

  it("waits for a native project when the frontend is still starting in the running stack", async () => {
    const root = createTempProject({
      projectJson: { project: { name: "s1" } },
      stacks: {
        web: {
          "s1-web": { appType: "frontend", command: "npm run dev", port: 3000 },
          w1: { appType: "worker", command: "node worker.js" },
        },
      },
    });
    writeNativeRunState(root, {
      pid: process.pid,
      startedAt: new Date().toISOString(),
      services: {
        w1: { pid: process.pid, ready: true },
        "s1-web": { port: 3000, ready: false },
      },
    });

    expect(await shouldWaitForFrontend(root)).toBe(true);
  });

  it("does not wait for a container project when Tilt lists all frontends as Disabled", async () => {
    vi.mocked(tiltGetUiResources).mockResolvedValue(
      JSON.stringify({
        items: [
          { metadata: { name: "orders-api" }, status: { disableStatus: { state: "Enabled" } } },
          { metadata: { name: "admin" }, status: { disableStatus: { state: "Disabled" } } },
          { metadata: { name: "storefront" }, status: { disableStatus: { state: "Disabled" } } },
        ],
      }),
    );

    expect(await shouldWaitForFrontend(createShopProject())).toBe(false);
  });

  it("fails immediately without waiting when the native run excludes the frontend", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockRejectedValue(new Error("refused"));
    vi.stubGlobal("fetch", fetchMock);
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.join(" "));
    });
    const root = createTempProject({
      projectJson: { project: { name: "s1" } },
      stacks: {
        web: {
          "s1-web": { appType: "frontend", command: "npm run dev", port: 3000 },
          w1: { appType: "worker", command: "node worker.js" },
        },
      },
    });
    writeNativeRunState(root, {
      pid: process.pid,
      startedAt: new Date().toISOString(),
      services: { w1: { pid: process.pid, ready: true } },
    });

    // Resolves without advancing any timers: no 120 s wait occurs.
    const url = await openFirstFrontend(root);

    expect(url).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    const output = errors.join("\n");
    expect(output).toContain("s1-web is not part of the running stack.");
    expect(output).toContain("flisk up --force");
  });
});

describe("pickReadyFrontend", () => {
  it("returns nothing when the project has no frontend", async () => {
    expect(await pickReadyFrontend([], 0)).toBeUndefined();
  });

  it("returns nothing when no frontend answers within the wait", async () => {
    const picked = await pickReadyFrontend(targets, 0);
    expect(picked).toBeUndefined();
  });

  it("reports the wait while it polls", async () => {
    const seen: number[] = [];
    // A wait of a few seconds leaves room for at least one poll to report, even when the machine is busy.
    await pickReadyFrontend(targets, 3000, (elapsed) => seen.push(elapsed));
    expect(seen.length).toBeGreaterThan(0);
  });
});

describe("listFrontendTargets", () => {
  const originalBaseUrl = process.env.FLISK_SERVICE_BASE_URL;
  const originalHttpPort = process.env.FLISK_HTTP_PORT;
  const originalHttpsPort = process.env.FLISK_HTTPS_PORT;
  const originalPostgresPort = process.env.FLISK_POSTGRES_PORT;

  beforeEach(() => {
    delete process.env.FLISK_SERVICE_BASE_URL;
    delete process.env.FLISK_HTTP_PORT;
    delete process.env.FLISK_HTTPS_PORT;
    delete process.env.FLISK_POSTGRES_PORT;
  });

  afterEach(() => {
    if (originalBaseUrl === undefined) delete process.env.FLISK_SERVICE_BASE_URL;
    else process.env.FLISK_SERVICE_BASE_URL = originalBaseUrl;
    if (originalHttpPort === undefined) delete process.env.FLISK_HTTP_PORT;
    else process.env.FLISK_HTTP_PORT = originalHttpPort;
    if (originalHttpsPort === undefined) delete process.env.FLISK_HTTPS_PORT;
    else process.env.FLISK_HTTPS_PORT = originalHttpsPort;
    if (originalPostgresPort === undefined) delete process.env.FLISK_POSTGRES_PORT;
    else process.env.FLISK_POSTGRES_PORT = originalPostgresPort;
  });

  it("lists only frontend services with their published URLs", async () => {
    const projectRoot = createShopProject();

    const found = await listFrontendTargets(projectRoot);

    expect(found).toEqual([
      { name: "admin", url: "http://app.demo-shop.localhost/admin" },
      { name: "storefront", url: "http://app.demo-shop.localhost/shop" },
    ]);
  });

  it("uses direct ports for local frontends and excludes ones without a port", async () => {
    const root = createTempProject({
      stacks: {
        web: {
          storefront: { appType: "frontend", command: "npm run dev", port: 5173 },
          unconfigured: { appType: "frontend", command: "npm run dev" },
          api: { appType: "backend", command: "node server.js", port: 4000 },
        },
      },
    });

    expect(await listFrontendTargets(root)).toEqual([
      { name: "storefront", url: "http://localhost:5173" },
    ]);
  });
});

describe("findReadyFrontend", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("returns the first ready frontend target", async () => {
    const projectRoot = createShopProject();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/shop")) {
          return new Response("ok", { status: 200 });
        }
        return new Response("unavailable", { status: 503 });
      }),
    );

    const ready = await findReadyFrontend(projectRoot, 0);

    expect(ready).toEqual({
      name: "storefront",
      url: "http://app.demo-shop.localhost/shop",
    });
  });

  it("returns undefined when no frontend is ready", async () => {
    const projectRoot = createShopProject();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("unavailable", { status: 503 })),
    );

    const ready = await findReadyFrontend(projectRoot, 0);

    expect(ready).toBeUndefined();
  });
});

describe("openFirstFrontend", () => {
  beforeEach(() => {
    vi.mocked(openUrl).mockReset();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("opens the first ready frontend in the browser once with the right URL", async () => {
    const projectRoot = createShopProject();
    vi.mocked(openUrl).mockResolvedValue(true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("ok", { status: 200 })),
    );

    const openedUrl = await openFirstFrontend(projectRoot);

    expect(openedUrl).toBe("http://app.demo-shop.localhost/admin");
    expect(openUrl).toHaveBeenCalledTimes(1);
    expect(openUrl).toHaveBeenCalledWith("http://app.demo-shop.localhost/admin");
  });

  it("returns null without opening a browser when the project has no frontend", async () => {
    const projectRoot = createTempProject({
      projectJson: { project: { name: "api-only" } },
      stacks: {
        backend: {
          "orders-api": { appType: "backend" },
        },
      },
    });
    writeSavedHostPortPlan(projectRoot, SAVED_PLAN);

    const openedUrl = await openFirstFrontend(projectRoot);

    expect(openedUrl).toBeNull();
    expect(openUrl).not.toHaveBeenCalled();
  });
});

describe("flisk open --print, built CLI", () => {
  it("prints a reachable local URL with no extra terminal output", async () => {
    const server = createServer((_request, response) => response.end("ready"));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    try {
      const { port } = server.address() as AddressInfo;
      const root = createTempProject({
        stacks: {
          web: { storefront: { appType: "frontend", command: "npm run dev", port } },
        },
      });
      const result = await promisify(execFile)(process.execPath, [fliskBin, "open", "--print"], {
        cwd: root,
        env: cleanEnv({ NO_COLOR: "1" }),
        timeout: 15_000,
      });

      expect(result.stdout).toBe(`http://localhost:${port}\n`);
      expect(result.stderr).toBe("");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("fails within 2 s naming the frontend when the active native run excludes it", async () => {
    const root = createTempProject({
      projectJson: { project: { name: "s1" } },
      stacks: {
        web: {
          "s1-web": { appType: "frontend", command: "npm run dev", port: 3000 },
          w1: { appType: "worker", command: "node worker.js" },
        },
      },
    });
    writeNativeRunState(root, {
      pid: process.pid,
      startedAt: new Date().toISOString(),
      services: { w1: { pid: process.pid, ready: true } },
    });

    const started = Date.now();
    const failure = await promisify(execFile)(process.execPath, [fliskBin, "open"], {
      cwd: root,
      env: cleanEnv({ NO_COLOR: "1" }),
      timeout: 5_000,
    }).then(
      () => null,
      (error: Error & { code?: number; stdout?: string; stderr?: string }) => error,
    );
    const elapsedMs = Date.now() - started;

    expect(failure).not.toBeNull();
    expect(failure?.code).toBe(1);
    expect(elapsedMs).toBeLessThan(2_000);
    expect(failure?.stderr).toContain("s1-web is not part of the running stack.");
    expect(failure?.stderr).toContain("flisk up --force");
  });

  it("renders no-frontend errors with FliskError and suggests adding a frontend before flisk up", async () => {
    const root = createTempProject();
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.join(" "));
    });
    const url = await openFirstFrontend(root);
    expect(url).toBeNull();
    const output = errors.join("\n");
    expect(output).toContain("❌ This project has no frontend service to open.");
    expect(output).toContain(
      "Add a frontend with `flisk resource`, then start the stack with `flisk up`.",
    );
  });
});
