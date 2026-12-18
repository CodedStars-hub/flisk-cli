// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTempDir, makeResource } from "../../../test-support/index.js";
import { classifyDockerStartupError } from "../docker-startup-error.js";
import { planNativeRun } from "../plan.js";
import { NativeSupervisor } from "../supervisor.js";

const PORT_ERROR =
  "docker: Error response from daemon: driver failed programming external connectivity on endpoint p2-mysql (abc): Bind for 127.0.0.1:3306 failed: port is already allocated.";

describe("classifyDockerStartupError (#530)", () => {
  it("reads the port out of a port-allocation error", () => {
    expect(classifyDockerStartupError(PORT_ERROR)).toEqual({ kind: "port", port: 3306 });
    expect(
      classifyDockerStartupError(
        "docker: Error response from daemon: Ports are not available: exposing port TCP 0.0.0.0:5432 -> 0.0.0.0:0: listen tcp 0.0.0.0:5432: bind: address already in use.",
      ),
    ).toEqual({ kind: "port", port: 5432 });
  });

  it("recognizes a bad mount and a missing image", () => {
    expect(
      classifyDockerStartupError(
        'docker: Error response from daemon: invalid mount config for type "bind": bind source path does not exist: /tmp/nope.',
      ),
    ).toEqual({ kind: "mount" });
    expect(
      classifyDockerStartupError(
        "docker: Error response from daemon: pull access denied for nosuch/image, repository does not exist or may require 'docker login'.",
      ),
    ).toEqual({ kind: "image" });
    expect(
      classifyDockerStartupError(
        "docker: Error response from daemon: manifest for mysql:99 not found: manifest unknown.",
      ),
    ).toEqual({ kind: "image" });
  });

  it("ignores ordinary output, including a pull that is about to happen", () => {
    expect(classifyDockerStartupError("Unable to find image 'mysql:8.4' locally")).toBeNull();
    expect(classifyDockerStartupError("ready for connections. port: 3306")).toBeNull();
  });
});

const supervisors: NativeSupervisor[] = [];
afterEach(async () => {
  await Promise.all(supervisors.splice(0).map((supervisor) => supervisor.stop()));
});

/**
 * A fake docker on PATH: `docker run` fails the way Docker does when the host port is taken, and `docker ps` lists the
 * container of another Flisk project holding that port. Every call is logged so the test can count the attempts.
 */
function fakeDocker(root: string): { calls: () => string[]; env: Record<string, string> } {
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  const log = join(root, "docker-calls.log");
  writeFileSync(log, "");
  const script = join(bin, "docker");
  writeFileSync(
    script,
    `#!/bin/sh
echo "$*" >> "${log}"
case "$1" in
  run) echo '${PORT_ERROR}' >&2; exit 125 ;;
  ps) printf 'flisk-native-p1-mysql\\t/Users/dev/projects/p1\\n' ;;
  *) exit 0 ;;
esac
`,
  );
  chmodSync(script, 0o755);
  return {
    calls: () => readFileSync(log, "utf8").split("\n").filter(Boolean),
    env: { PATH: `${bin}${delimiter}${process.env.PATH ?? ""}` },
  };
}

describe.skipIf(process.platform === "win32")("a container whose port is taken (#530)", () => {
  it("is not restarted, and the failure names the port, the holder, and what to do", async () => {
    const root = createTempDir();
    const docker = fakeDocker(root);
    const resource = makeResource("mysql", "bring-your-own", { image: "mysql:8.4", port: 3306 });
    const plan = planNativeRun(
      [{ ...resource, path: root, configPath: join(root, "service.json") }],
      {},
      root,
    );
    expect(plan.errors).toEqual([]);
    expect(plan.services[0]?.container).toBeTruthy();
    const notes: string[] = [];
    const supervisor = new NativeSupervisor(
      root,
      plan.services,
      { onNote: (_name, message) => notes.push(message) },
      { readyTimeoutMs: 20_000, restartDelayMs: 50, baseEnv: { ...process.env, ...docker.env } },
    );
    supervisors.push(supervisor);

    const failures = await supervisor.start();

    // One attempt: the same port is taken on every retry, so retrying only delays the error.
    expect(docker.calls().filter((call) => call.startsWith("run"))).toHaveLength(1);
    expect(failures).toHaveLength(1);
    const reason = failures[0]?.reason ?? "";
    expect(failures[0]?.exitCode).toBe(125);
    expect(reason).toContain("port 3306 is already in use");
    expect(reason).toContain("flisk-native-p1-mysql");
    expect(reason).toContain("p1");
    expect(reason).toContain("flisk down");
    expect(reason).not.toContain("kept exiting");
    expect(notes.some((note) => note.includes("restarting in"))).toBe(false);
  });
});
