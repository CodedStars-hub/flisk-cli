// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
// #861: the machine preflight already runs `docker ps`; it reports that result so `up` does not ask Docker again.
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

import { createTempProject } from "../../test-support/index.js";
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
