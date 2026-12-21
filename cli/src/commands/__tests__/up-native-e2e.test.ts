// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { type ChildProcess, spawn } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanEnv,
  createTempDir,
  createTempProject,
  fliskBin,
  parseEnvelope,
  runFlisk,
} from "../../test-support/index.js";
import { localUrl, readNativeRunState } from "../../utils/native-runtime.js";

const FIXTURE = join(__dirname, "../../../../tests/fixtures/unopinionated");

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/**
 * A PATH with node and nothing else that Flisk could use, plus `docker` and `tilt` that fail like a stopped daemon and record
 * every call. The services run, and the record proves Flisk never asked Docker or Tilt for anything.
 */
function machineWithoutDocker(root: string): { env: Record<string, string>; calls: string } {
  const bin = join(root, "bin");
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, "node"));
  const calls = join(root, "docker-and-tilt-calls.log");
  for (const tool of ["docker", "tilt", "colima"]) {
    writeFileSync(
      join(bin, tool),
      `#!/bin/sh\necho "${tool} $*" >> "${calls}"\necho "Cannot connect to the Docker daemon" >&2\nexit 1\n`,
    );
    chmodSync(join(bin, tool), 0o755);
  }
  return {
    env: { PATH: bin, DOCKER_HOST: "unix:///nonexistent/docker.sock", HOME: root },
    calls,
  };
}

/** A copy of the fixture with ports the OS handed out, so parallel test workers never collide. */
async function nativeProject(
  root: string,
): Promise<{ dir: string; apiPort: number; webPort: number }> {
  const dir = join(root, "app");
  cpSync(FIXTURE, dir, { recursive: true });
  const [apiPort, webPort] = [await freePort(), await freePort()];
  for (const [service, port] of [
    ["api", apiPort],
    ["web", webPort],
  ] as const) {
    const file = join(dir, service, "service.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf-8")), port }));
  }
  return { dir, apiPort, webPort };
}

const running: ChildProcess[] = [];
afterEach(() => {
  for (const child of running.splice(0)) {
    if (child.exitCode === null) child.kill("SIGTERM");
  }
});

/** Starts `flisk up --json` and resolves with its single stdout line once the stack is up (or failed). */
function startUp(
  cwd: string,
  env: Record<string, string>,
): Promise<{ child: ChildProcess; line: string }> {
  const child = spawn(process.execPath, [fliskBin, "up", "--json"], {
    cwd,
    env: cleanEnv({ NO_COLOR: "1", ...env }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  running.push(child);
  let stdout = "";
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += chunk;
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`flisk up did not report in time\nstderr:\n${stderr}`)),
      45_000,
    );
    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.includes("\n")) {
        clearTimeout(timer);
        resolve({ child, line: stdout.split("\n")[0] as string });
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      if (!stdout) reject(new Error(`flisk up exited ${code} without output\nstderr:\n${stderr}`));
    });
  });
}

function exitOf(child: ChildProcess): Promise<number | null> {
  return child.exitCode !== null
    ? Promise.resolve(child.exitCode)
    : new Promise((resolve) => child.once("exit", (code) => resolve(code)));
}

describe("flisk up with local processes (no Docker, no Tilt)", () => {
  it("reports recovery and a crash loop after readiness in status, wait, logs and repeated up --wait (#999)", async () => {
    const port = await freePort();
    const root = createTempProject({
      projectJson: { project: { name: "native-crash-loop" } },
      resources: {
        api: {
          appName: "api",
          appType: "backend",
          command: "node server.mjs",
          port,
          healthCheckPath: "/health",
        },
      },
    });
    const machine = machineWithoutDocker(createTempDir());
    const env = machine.env;
    writeFileSync(
      join(root, "services", "api", "server.mjs"),
      `
      import { createServer } from "node:http";
      console.log("api started");
      createServer((req, res) => {
        res.end("ok");
        if (req.url === "/crash") setTimeout(() => { console.error("BOOM late crash"); process.exit(1); }, 20);
      }).listen(Number(process.env.PORT));
    `,
    );
    const { child, line } = await startUp(root, env);
    expect(parseEnvelope(line).data.ok).toBe(true);
    const healthy = runFlisk(["up", "--wait", "--json", "--wait-timeout", "10"], {
      cwd: root,
      env,
    });
    expect(healthy.status).toBe(0);
    expect(parseEnvelope(healthy.stdout).data.ok).toBe(true);

    for (let count = 1; count <= 3; count += 1) {
      expect((await fetch(localUrl(port, "/crash"))).ok).toBe(true);
      await vi.waitFor(
        () => {
          expect(readNativeRunState(root)?.services.api).toMatchObject({
            restartCount: count,
            ready: true,
          });
        },
        { timeout: 10_000 },
      );
      if (count === 1) {
        const recovered = { name: "api", restartCount: 1, lastExitCode: 1, crashLooping: false };
        const status = runFlisk(["status", "--strict", "--json"], { cwd: root, env });
        expect(status.status).toBe(0);
        expect(parseEnvelope(status.stdout).data).toMatchObject({
          readiness: { ready: true },
          resources: [recovered],
        });
        const wait = runFlisk(["wait", "--timeout", "5", "--json"], { cwd: root, env });
        expect(wait.status).toBe(0);
        expect(parseEnvelope(wait.stdout).data).toMatchObject({
          ready: true,
          services: [recovered],
        });
        const logs = runFlisk(["logs", "--service", "api", "--json"], { cwd: root, env });
        expect(logs.status).toBe(0);
        expect(parseEnvelope(logs.stdout).data.restarts).toMatchObject([recovered]);
      }
    }
    expect((await fetch(localUrl(port, "/health"))).ok).toBe(true);
    const logs = runFlisk(["logs", "--service", "api"], { cwd: root, env });
    expect(logs.status).toBe(0);
    expect(logs.stderr).toContain("api restarted 3 times (last exit code: 1, crash-looping)");
    expect(logs.stderr).toContain("flisk logs --service api --run previous");
    const previous = runFlisk(["logs", "--service", "api", "--run", "previous"], {
      cwd: root,
      env,
    });
    expect(previous.status).toBe(0);
    expect(previous.stdout).toContain("BOOM late crash");
    const logJson = runFlisk(["logs", "--service", "api", "--json"], { cwd: root, env });
    expect(logJson.status).toBe(0);
    expect(logJson.stderr).not.toContain("api restarted");
    expect(parseEnvelope(logJson.stdout).data).toMatchObject({
      lines: [{ text: "api started" }],
      restarts: [
        {
          name: "api",
          restartCount: 3,
          lastExitCode: 1,
          crashLooping: true,
          next: "flisk logs --service api --run previous",
        },
      ],
    });
    const previousJson = runFlisk(["logs", "--service", "api", "--run", "previous", "--json"], {
      cwd: root,
      env,
    });
    expect(previousJson.status).toBe(0);
    const prior = parseEnvelope(previousJson.stdout).data;
    expect(prior.restarts).toBeUndefined();
    expect(prior.lines).toMatchObject([{ text: "api started" }, { text: "BOOM late crash" }]);
    const status = runFlisk(["status", "--json", "--strict"], { cwd: root, env });
    expect(status.status).toBe(1);
    const report = parseEnvelope(status.stdout).data;
    expect(report.readiness).toMatchObject({
      ready: false,
      failures: [{ name: "api", message: "crash-looping" }],
    });
    expect(report.resources[0]).toMatchObject({
      name: "api",
      status: "error",
      statusReason: "crash-looping",
      restartCount: 3,
      lastExitCode: 1,
      crashLooping: true,
    });
    const textStatus = runFlisk(["status"], { cwd: root, env });
    expect(textStatus.stdout).toContain("crash-looping");
    expect(textStatus.stdout).toContain("restarts: 3, last exit code: 1");
    const wait = runFlisk(["wait", "--timeout", "5", "--json"], { cwd: root, env });
    expect(wait.status).toBe(1);
    expect(parseEnvelope(wait.stdout).data).toMatchObject({
      ready: false,
      state: "failed",
      unhealthy: ["api"],
      services: [
        { name: "api", status: "error", restartCount: 3, lastExitCode: 1, crashLooping: true },
      ],
    });
    const textWait = runFlisk(["wait", "--timeout", "5"], { cwd: root, env });
    expect(textWait.status).toBe(1);
    expect(textWait.stderr).toContain("crash-looping");
    const up = runFlisk(["up", "--wait", "--json", "--wait-timeout", "10"], { cwd: root, env });
    expect(up.status).toBe(1);
    expect(parseEnvelope(up.stdout).data).toMatchObject({
      ok: false,
      alreadyRunning: true,
      failures: [{ name: "api", reason: "crash-looping", exitCode: 1 }],
    });
    expect((await fetch(localUrl(port, "/health"))).ok).toBe(true);
    const restarted = runFlisk(["restart", "api", "--json"], { cwd: root, env });
    expect(restarted.status).toBe(0);
    const restartedService = readNativeRunState(root)?.services.api;
    expect(restartedService).toMatchObject({
      restartCount: 3,
      ready: true,
    });
    expect(restartedService?.crashLooping).toBeUndefined();
    expect(restartedService?.lastRestartAt).toBeUndefined();
    const restartedLogs = runFlisk(["logs", "--service", "api"], { cwd: root, env });
    expect(restartedLogs.status).toBe(0);
    expect(restartedLogs.stderr).not.toContain("--run previous");
    const restartedJson = runFlisk(["logs", "--service", "api", "--json"], { cwd: root, env });
    expect(restartedJson.status).toBe(0);
    expect(parseEnvelope(restartedJson.stdout).data).not.toHaveProperty("restarts");
    expect(runFlisk(["down", "--json"], { cwd: root, env }).status).toBe(0);
    expect(await exitOf(child)).toBe(0);
  }, 90_000);

  it.each([false, true])(
    "leaves the project registry untouched in a dry run (record exists: %s)",
    async (existing) => {
      const root = createTempProject({
        projectJson: { project: { name: "native-preview" } },
        stacks: {
          app: { api: { appType: "backend", command: "node server.js", port: await freePort() } },
        },
      });
      const home = createTempDir();
      const dir = join(home, ".flisk", "projects");
      const record = join(dir, "native-preview.json");
      const previous = JSON.stringify({
        name: "native-preview",
        roots: [root],
        stacks: ["previous"],
        updatedAt: "earlier",
      });
      if (existing) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(record, previous);
      }

      const result = runFlisk(["up", "--dry-run", "--json"], {
        cwd: root,
        env: { HOME: home, USERPROFILE: home },
      });
      expect(result.status).toBe(0);
      expect(parseEnvelope(result.stdout).data).toMatchObject({ stack: "app", services: ["api"] });
      if (existing) {
        expect(readFileSync(record, "utf8")).toBe(previous);
      } else {
        expect(existsSync(dir)).toBe(false);
      }
    },
  );

  it("starts an API and a website that calls it, and flisk down stops both", async () => {
    const root = createTempDir("flisk-native-e2e-");
    const machine = machineWithoutDocker(root);
    const { dir, apiPort, webPort } = await nativeProject(root);
    // The website reads the API port from ${API_PORT} in its env, which the shell provides here.
    const env = { ...machine.env, API_PORT: String(apiPort) };

    // Before the first `flisk up` there is no .flisk/project.json; doctor already checks only what the services need.
    const firstDoctor = runFlisk(["doctor", "--json", "--no-ping"], { cwd: dir, env });
    expect(parseEnvelope(firstDoctor.stdout).data).toMatchObject({ ready: true, inProject: true });
    expect(existsSync(join(dir, ".flisk"))).toBe(false);

    const { child, line } = await startUp(dir, env);
    const up = parseEnvelope(line);
    expect(up.errors).toEqual([]);
    expect(up.data).toMatchObject({
      ok: true,
      runtime: "native",
      services: ["unopinionated-api", "unopinionated-web"],
      urls: [
        { service: "unopinionated-api", url: localUrl(apiPort), didAnswer: true, status: 200 },
        { service: "unopinionated-web", url: localUrl(webPort), didAnswer: true, status: 200 },
      ],
    });

    const page = await (await fetch(localUrl(webPort))).text();
    expect(page).toContain("hello from the api");

    const status = parseEnvelope(runFlisk(["status", "--json"], { cwd: dir, env }).stdout);
    expect(status.data.runtime).toBe("native");
    // What the MCP up tool tells agents to poll (#5131: no tilt block in a local-process report).
    expect(status.data).not.toHaveProperty("tilt");
    expect(status.data.readiness.ready).toBe(true);
    expect(
      status.data.resources.map((r: { name: string; status: string }) => [r.name, r.status]),
    ).toEqual([
      ["unopinionated-api", "ready"],
      ["unopinionated-web", "ready"],
    ]);

    const doctorRun = runFlisk(["doctor", "--json"], { cwd: dir, env });
    const doctor = parseEnvelope(doctorRun.stdout);
    expect(doctor.data.ready, JSON.stringify(doctor.data.checks, null, 2)).toBe(true);
    expect(doctorRun.status).toBe(0);
    const checkNames = doctor.data.checks.map((check: { name: string }) => check.name).join(" ");
    expect(checkNames).not.toMatch(/Docker|Tilt|Compose|Colima|Bun/);
    expect(checkNames).toContain("Service commands");

    const logs = parseEnvelope(runFlisk(["logs", "--json"], { cwd: dir, env }).stdout);
    expect(logs.data.lines.map((l: { resource: string; text: string }) => l.text)).toEqual(
      expect.arrayContaining([
        `api listening on port ${apiPort}`,
        `website listening on port ${webPort}`,
      ]),
    );

    const down = runFlisk(["down", "--json"], { cwd: dir, env });
    expect(parseEnvelope(down.stdout).data).toEqual({
      ok: true,
      runtime: "native",
      idle: false,
      stopped: ["unopinionated-api", "unopinionated-web"],
      stoppedEventWatchers: [],
    });
    expect(await exitOf(child)).toBe(0);
    await expect(fetch(localUrl(webPort))).rejects.toThrow();
    await expect(fetch(localUrl(apiPort))).rejects.toThrow();

    // Docker and Tilt were never called, and Flisk wrote no framework, build or proxy files.
    expect(existsSync(machine.calls)).toBe(false);
    expect(readdirSync(dir).sort()).toEqual([".flisk", "api", "web"]);
    expect(readdirSync(join(dir, ".flisk")).sort()).toEqual([
      ".project-id",
      "native",
      "project.json",
      "run",
    ]);
    expect(readdirSync(join(dir, "api")).sort()).toEqual(["server.js", "service.json"]);
    expect(readdirSync(join(dir, "web")).sort()).toEqual(["server.js", "service.json"]);
  }, 90_000);

  it("flisk up --wait --json prints one JSON document when a local service fails (#3848)", async () => {
    const root = createTempDir("flisk-native-wait-");
    const machine = machineWithoutDocker(root);
    const { dir } = await nativeProject(root);
    // The API crashes on every start, so the web is never started; the child reports UP_RESOURCE_FAILED.
    writeFileSync(join(dir, "api", "server.js"), "process.exit(1);\n");

    const result = runFlisk(["up", "--wait", "--wait-timeout", "90", "--json"], {
      cwd: dir,
      env: machine.env,
      timeout: 110_000,
    });

    expect(result.status).toBe(1);
    // parseEnvelope asserts stdout is exactly one JSON line: no UP_FAILED document may follow (#3848).
    const envelope = parseEnvelope(result.stdout);
    expect(envelope.errors.map((error) => error.code)).toEqual(["UP_RESOURCE_FAILED"]);
    const api = envelope.data.failures.find(
      (failure: { name: string }) => failure.name === "unopinionated-api",
    ) as { name: string; reason: string; log?: string } | undefined;
    expect(api).toBeDefined();
    expect(api?.reason).not.toContain("output above");
    expect(api?.log).toBe(`${join(".flisk", "native", "logs")}/unopinionated-api.log`);
    expect(envelope.errors[0].message).not.toContain("<service>");
    expect(envelope.errors[0].message).toContain("unopinionated-api.log");
  }, 120_000);

  it("flisk up --wait --json prints one JSON document when a service binary is missing (#3848)", async () => {
    const root = createTempDir("flisk-native-wait-");
    const machine = machineWithoutDocker(root);
    const { dir } = await nativeProject(root);
    for (const service of ["api", "web"] as const) {
      const file = join(dir, service, "service.json");
      writeFileSync(
        file,
        JSON.stringify({
          ...JSON.parse(readFileSync(file, "utf-8")),
          command: "flisk-test-missing-binary serve",
        }),
      );
    }

    const result = runFlisk(["up", "--wait", "--wait-timeout", "30", "--json"], {
      cwd: dir,
      env: machine.env,
      timeout: 60_000,
    });

    expect(result.status).toBe(1);
    const envelope = parseEnvelope(result.stdout);
    expect(envelope.errors[0].code).toBe("NATIVE_COMMAND_NOT_FOUND");
    expect(envelope.errors.map((error) => error.code)).not.toContain("UP_FAILED");
  }, 90_000);

  it("refuses to mix local processes with Docker services, before calling Docker", async () => {
    const root = createTempDir("flisk-native-e2e-");
    const machine = machineWithoutDocker(root);
    const { dir } = await nativeProject(root);
    mkdirSync(join(dir, ".flisk"));
    writeFileSync(join(dir, ".flisk", "project.json"), "{}");
    mkdirSync(join(dir, "db"));
    writeFileSync(
      join(dir, "db", "service.json"),
      JSON.stringify({
        appName: "db",
        appType: "backend",
        stack: "shop",
        schemaVersion: 1,
        port: 4400,
      }),
    );

    const result = runFlisk(["up", "--json"], { cwd: dir, env: machine.env });
    expect(result.status).toBe(1);
    expect(parseEnvelope(result.stdout).errors).toEqual([
      expect.objectContaining({
        code: "MIXED_RUNTIME",
        message: expect.stringContaining("(unopinionated-api, unopinionated-web)"),
      }),
    ]);
    expect(existsSync(machine.calls)).toBe(false);
  });

  it("keeps the Docker + Tilt path for a project without command services", () => {
    const root = createTempDir("flisk-native-e2e-");
    const machine = machineWithoutDocker(root);
    const dir = join(root, "classic");
    mkdirSync(join(dir, ".flisk"), { recursive: true });
    writeFileSync(join(dir, ".flisk", "project.json"), "{}");
    mkdirSync(join(dir, "services", "shop", "api"), { recursive: true });
    writeFileSync(
      join(dir, "services", "shop", "api", "service.json"),
      JSON.stringify({
        appName: "api",
        appType: "backend",
        stack: "shop",
        schemaVersion: 1,
        port: 4400,
      }),
    );

    const result = runFlisk(["up", "--json"], { cwd: dir, env: machine.env });
    expect(result.status).toBe(1);
    // The machine preflight asked Docker, as it always has, and stopped there.
    expect(readFileSync(machine.calls, "utf-8")).toMatch(/^docker /m);
    expect(result.stderr).toMatch(/docker/i);
    expect(parseEnvelope(result.stdout).data).not.toHaveProperty("runtime");
  });
});
