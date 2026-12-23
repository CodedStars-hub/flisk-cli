// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
// #861: the machine preflight already runs `docker ps`; it reports that result so `up` does not ask Docker again.
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const probes = vi.hoisted(() => ({
  checkDockerRuntime: vi.fn(),
  checkDockerCompose: vi.fn(),
  checkDockerVersions: vi.fn(),
  checkTilt: vi.fn(),
  getHostPortPlan: vi.fn(),
  getContainerRuntimeStatus: vi.fn(),
  isTiltAvailable: vi.fn(),
}));

vi.mock("../../commands/doctor.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../commands/doctor.js")>()),
  checkDockerRuntime: probes.checkDockerRuntime,
  checkDockerCompose: probes.checkDockerCompose,
  checkDockerVersions: probes.checkDockerVersions,
  checkTilt: probes.checkTilt,
}));
vi.mock("../host-port-config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../host-port-config.js")>()),
  getHostPortPlan: probes.getHostPortPlan,
}));
vi.mock("../docker.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../docker.js")>()),
  getContainerRuntimeStatus: probes.getContainerRuntimeStatus,
}));
vi.mock("../tilt.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../tilt.js")>()),
  isTiltAvailable: probes.isTiltAvailable,
}));

import { createTempProject, runFlisk } from "../../test-support/index.js";
import { assertMachineReadyOrExit } from "../cold-preflight.js";
import { withTiltCheck } from "../errors.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("assertMachineReadyOrExit", () => {
  it("reports a running Docker runtime once the machine preflight has passed", async () => {
    const root = createTempProject({
      files: {
        "api/service.json": JSON.stringify({ appName: "api", appType: "backend", port: 4100 }),
      },
    });
    const cwd = process.cwd();
    process.chdir(root);
    try {
      probes.checkDockerRuntime.mockResolvedValue({ name: "Docker", didPass: true, message: "" });
      probes.checkDockerCompose.mockResolvedValue({ name: "Compose", didPass: true, message: "" });
      probes.checkDockerVersions.mockResolvedValue({
        name: "Versions",
        didPass: true,
        message: "",
      });
      probes.checkTilt.mockResolvedValue({ name: "Tilt", didPass: true, message: "" });
      probes.getHostPortPlan.mockResolvedValue({
        ingressHttp: 80,
        ingressHttps: 443,
        postgres: 5432,
      });
      vi.spyOn(process, "exit").mockImplementation((() => {
        throw new Error("exit called");
      }) as never);

      await expect(assertMachineReadyOrExit()).resolves.toBe("running");
    } finally {
      process.chdir(cwd);
    }
  });
});

describe("withTiltCheck with the preflight's Docker status", () => {
  it("does not run the synchronous docker ps again when the preflight already reported running", async () => {
    probes.getContainerRuntimeStatus.mockReturnValue("running");
    probes.isTiltAvailable.mockResolvedValue(true);
    const action = vi.fn(async () => "done");

    await expect(withTiltCheck(action, { containerRuntimeStatus: "running" })).resolves.toBe(
      "done",
    );
    expect(probes.getContainerRuntimeStatus).not.toHaveBeenCalled();
    expect(action).toHaveBeenCalledTimes(1);
  });

  it("still probes Docker itself when no preflight status is passed", async () => {
    probes.getContainerRuntimeStatus.mockReturnValue("running");
    probes.isTiltAvailable.mockResolvedValue(true);

    await withTiltCheck(async () => "done");
    expect(probes.getContainerRuntimeStatus).toHaveBeenCalledTimes(1);
  });
});

// Runs `flisk up` as a subprocess with logging docker and tilt shims first on PATH, so the probe counts are observable.
// The shims are extensionless /bin/sh scripts. Windows finds programs by .exe/.cmd and would not run them, so this
// case is skipped there; the in-process cases above cover the Windows path.
describe("flisk up probe counts through the entry point", () => {
  const itWithShims = process.platform === "win32" ? it.skip : it;
  itWithShims("runs the docker ps and tilt version probes once each", () => {
    const root = createTempProject({
      resources: {
        "app/api": { appType: "backend", stack: "app", schemaVersion: 1, port: 3000 },
      },
    });
    const shimDir = mkdtempSync(join(tmpdir(), "flisk-probe-shim-"));
    const log = join(shimDir, "calls.log");
    try {
      const shims: Record<string, string> = {
        docker: `case "$1 $2 $3" in
  "compose version --short") echo "2.29.0" ;;
  "compose version "*) echo "Docker Compose version v2.29.0" ;;
  "--version "*) echo "Docker version 27.0.0, build stub" ;;
  "version --format "*) echo "27.0.0" ;;
  "info "*|"ps "*) echo "stub" ;;
esac
exit 0
`,
        tilt: `[ "$1" = "version" ] && echo "v0.37.8, built 2025-01-01"
exit 0
`,
      };
      for (const [name, body] of Object.entries(shims)) {
        const file = join(shimDir, name);
        writeFileSync(file, `#!/bin/sh\necho "${name} $*" >> "${log}"\n${body}`);
        chmodSync(file, 0o755);
      }
      const result = runFlisk(["up"], {
        cwd: root,
        timeout: 120_000,
        env: { PATH: `${shimDir}${delimiter}${process.env.PATH ?? ""}` },
      });
      const calls = existsSync(log) ? readFileSync(log, "utf-8").split("\n").filter(Boolean) : [];
      const count = (prefix: string): number =>
        calls.filter((call) => call.startsWith(prefix)).length;
      // Both shims must have been picked up from PATH; otherwise the counts below would be zero.
      expect(calls.length).toBeGreaterThan(0);
      // The preflight's own `docker ps` answers for the Tilt check, and `tilt version` runs once.
      expect(count("docker ps ")).toBe(1);
      expect(count("tilt version")).toBe(1);
      expect(result.stderr).not.toContain("Failed to start Flisk");
    } finally {
      rmSync(shimDir, { recursive: true, force: true });
    }
  });
});
