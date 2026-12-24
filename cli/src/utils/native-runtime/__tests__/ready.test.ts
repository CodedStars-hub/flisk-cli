// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createTempDir } from "../../../test-support/index.js";
import type { NativeServicePlan } from "../plan.js";
import {
  isChildRunning,
  isPortListening,
  isProcessAlive,
  missingProgramNote,
  missingProgramReason,
  notReadyReason,
  probeServiceReady,
  sleep,
  startFailureReason,
  waitForServiceReady,
} from "../ready.js";

/** A port the OS just handed out, so parallel test workers never collide on a guessed one. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

const basePlan = (over: Partial<NativeServicePlan> = {}): NativeServicePlan => ({
  name: "api",
  command: "node s.js",
  cwd: "/tmp/api",
  env: {},
  dependsOn: [],
  restart: true,
  ...over,
});

describe("ready cluster interface", () => {
  it("exports the readiness surface", () => {
    for (const fn of [
      isChildRunning,
      isPortListening,
      isProcessAlive,
      missingProgramNote,
      missingProgramReason,
      notReadyReason,
      probeServiceReady,
      sleep,
      startFailureReason,
      waitForServiceReady,
    ]) {
      expect(typeof fn).toBe("function");
    }
  });
});

describe("isProcessAlive and isChildRunning", () => {
  it("reports a live process and a dead pid", () => {
    expect(isProcessAlive(process.pid)).toBe(true);
    expect(isProcessAlive(4_000_000_000)).toBe(false);
  });

  it("tells a running child from an exited one", async () => {
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)"]);
    expect(isChildRunning(child)).toBe(true);
    child.kill("SIGKILL");
    await new Promise((resolve) => child.once("exit", resolve));
    expect(isChildRunning(child)).toBe(false);
    expect(isChildRunning(undefined)).toBe(false);
  });
});

describe("isPortListening", () => {
  it("is true while something accepts connections and false once it stops", async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as { port: number };
    expect(await isPortListening(port)).toBe(true);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(await isPortListening(port)).toBe(false);
  });
});

describe("probeServiceReady", () => {
  it("probes the port the plan serves", async () => {
    const port = await freePort();
    expect(await probeServiceReady(basePlan({ port }))).toBeNull();
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(port, resolve));
    try {
      expect(await probeServiceReady(basePlan({ port }))).toBe(0);
    } finally {
      server.close();
    }
  });

  it("drops the explicit probe when health checks are disabled, but still falls back to the port", async () => {
    const port = await freePort();
    const failingCommand = {
      kind: "command" as const,
      command: [process.execPath, "-e", "process.exit(1)"],
    };
    expect(await probeServiceReady(basePlan({ port, readiness: failingCommand }))).toBeNull();
    expect(
      await probeServiceReady(
        basePlan({ port, readiness: failingCommand, healthCheckDisabled: true }),
      ),
    ).toBeNull();
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(port, resolve));
    try {
      expect(
        await probeServiceReady(
          basePlan({ port, readiness: failingCommand, healthCheckDisabled: true }),
        ),
      ).toBe(0);
    } finally {
      server.close();
    }
  });

  it("probes a port with a 200 ms timeout, not the 1000 ms default (#873)", async () => {
    const calls: Array<[number, number | undefined]> = [];
    const probePort = async (port: number, timeoutMs?: number) => {
      calls.push([port, timeoutMs]);
      return true;
    };
    await expect(probeServiceReady(basePlan({ port: 4100 }), undefined, probePort)).resolves.toBe(
      0,
    );
    await expect(
      probeServiceReady(
        basePlan({ readiness: { kind: "port", port: 4200 } }),
        undefined,
        probePort,
      ),
    ).resolves.toBe(0);
    expect(calls).toEqual([
      [4100, 200],
      [4200, 200],
    ]);
  });

  it("answers a health URL with its status, null when nothing answers", async () => {
    const port = await freePort();
    expect(await probeServiceReady(basePlan({ healthUrl: `http://localhost:${port}` }))).toBeNull();
  });

  it("runs a healthCheck.command from the service folder", async () => {
    const cwd = createTempDir();
    expect(
      await probeServiceReady(
        basePlan({
          cwd,
          readiness: { kind: "command", command: [process.execPath, "-e", "process.exit(0)"] },
        }),
      ),
    ).toBe(0);
    expect(
      await probeServiceReady(
        basePlan({
          cwd,
          readiness: { kind: "command", command: [process.execPath, "-e", "process.exit(1)"] },
        }),
      ),
    ).toBeNull();
  });
});

describe("waitForServiceReady", () => {
  it("reports unsuccessful HTTP responses without marking the service ready", async () => {
    const server = createHttpServer((_request, response) => {
      response.writeHead(500).end();
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as { port: number };
    const plan = basePlan({ healthUrl: `http://localhost:${port}/health` });
    let lastFailedStatus: number | undefined;
    try {
      expect(
        await waitForServiceReady(plan, {
          isAlive: () => true,
          timeoutMs: 250,
          intervalMs: 25,
          onFailedStatus: (status) => {
            lastFailedStatus = status;
          },
        }),
      ).toBe(false);
      expect(lastFailedStatus).toBe(500);
      expect(startFailureReason(plan, false, null, 1_000, lastFailedStatus)).toBe(
        `not ready after 1s (http://localhost:${port}/health returned HTTP 500)`,
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("is ready once the port listens", async () => {
    const port = await freePort();
    const plan = basePlan({ port });
    const server = createServer();
    setTimeout(() => server.listen(port), 300);
    try {
      expect(await waitForServiceReady(plan, { isAlive: () => true, intervalMs: 50 })).toBe(true);
    } finally {
      server.close();
    }
  });

  it("is not ready when the process dies first or the timeout passes", async () => {
    const port = await freePort();
    const plan = basePlan({ port });
    expect(
      await waitForServiceReady(plan, { isAlive: () => false, timeoutMs: 5_000, intervalMs: 50 }),
    ).toBe(false);
    expect(
      await waitForServiceReady(plan, { isAlive: () => true, timeoutMs: 300, intervalMs: 50 }),
    ).toBe(false);
  });

  it("gives a service without a readiness signal a grace second, then reports alive", async () => {
    const started = Date.now();
    const plan = basePlan({ healthCheckDisabled: true });
    expect(await waitForServiceReady(plan, { isAlive: () => true })).toBe(true);
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
  });
});

describe("reason helpers", () => {
  it("names what a service that never became ready was waiting for", () => {
    expect(notReadyReason(basePlan({ port: 4100 }))).toBe("nothing listening on port 4100");
    expect(notReadyReason(basePlan({ healthUrl: "http://localhost:4100/h" }))).toBe(
      "no answer from http://localhost:4100/h",
    );
    expect(
      notReadyReason(
        basePlan({ readiness: { kind: "command", command: ["pg_isready", "-h", "db"] } }),
      ),
    ).toBe("healthCheck.command never exited 0: pg_isready -h db");
  });

  it("names the missing program for exit 127 and the clause for an exit note", () => {
    const plan = basePlan({ command: "nope-xyz serve" });
    expect(missingProgramReason(plan, 127)).toBe("runs nope-xyz, which is not installed");
    expect(missingProgramReason(plan, 1)).toBe("kept exiting; see its output above");
    expect(missingProgramNote(plan)).toBe(": api runs nope-xyz, which is not installed");
    // A command whose first word is an expansion names no single program, so the clause stays empty.
    expect(missingProgramNote(basePlan({ command: "$SERVICE_CMD serve" }))).toBe("");
  });

  it("does not blame an installed program for exit 127 when a tool it started is missing", () => {
    const plan = basePlan({ command: "bun run dev" });
    const installed = (program: string) => program === "bun";
    expect(missingProgramReason(plan, 127, installed)).toBe(
      "a command it runs was not found; see its output above",
    );
    expect(missingProgramNote(plan, installed)).toBe(
      ": api ran bun, and a command it runs was not found; see its output above",
    );
    // A program that is not on PATH is still reported as missing.
    expect(missingProgramReason(plan, 127, () => false)).toBe("runs bun, which is not installed");
  });

  it("does not blame an installed program for exit 127 when a tool it started is missing (service PATH)", () => {
    const withBun = createTempDir();
    writeFileSync(join(withBun, "bun"), "");
    const withoutBun = createTempDir();
    // The service's own PATH decides, not this process's: it has bun, the service's PATH does not.
    expect(
      missingProgramReason(basePlan({ command: "bun run dev", env: { PATH: withBun } }), 127),
    ).toBe("a command it runs was not found; see its output above");
    expect(
      missingProgramReason(basePlan({ command: "bun run dev", env: { PATH: withoutBun } }), 127),
    ).toBe("runs bun, which is not installed");
  });

  it("builds the first-start failure reason", () => {
    expect(startFailureReason(basePlan({ job: true }), false, null)).toBe(
      "the job did not exit 0; see its output above",
    );
    expect(startFailureReason(basePlan({ command: "nope-xyz" }), true, 127)).toBe(
      "runs nope-xyz, which is not installed",
    );
    expect(startFailureReason(basePlan({ port: 4100 }), false, null, 3_000)).toBe(
      "not ready after 3s (nothing listening on port 4100)",
    );
  });
});
