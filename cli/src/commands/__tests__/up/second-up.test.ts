// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { makeResource } from "../../../test-support/index.js";
import {
  alreadyRunningReport,
  describe,
  expect,
  it,
  secondUpAction,
} from "../../test-support/up.js";
import { findMissingProfilesOnRunningTilt } from "../../up-steps.js";

describe("second flisk up", () => {
  it("reports the environment already running instead of starting another Tilt", () => {
    expect(secondUpAction({ runningPorts: [10350], force: false, only: false })).toEqual({
      action: "already-running",
      ports: [10350],
    });
  });

  it("says a running stack is healthy only when its resources are", () => {
    expect(alreadyRunningReport(10350, { ready: true, failures: [], timedOut: false })).toEqual({
      ok: true,
      message: "Environment is already running on port 10350.",
    });
  });

  it("reports the failure of a Tilt that an earlier failed flisk up left running", () => {
    // Seen 2026-11-10: `flisk up` failed at init-networks, its Tilt stayed up, and the next `flisk up --wait`
    // printed "Stack is healthy" in 2 s while `flisk status` showed 0/5 healthy.
    const report = alreadyRunningReport(10350, {
      ready: false,
      failures: [{ name: "init-networks", message: "error/none" }],
      timedOut: false,
    });
    expect(report.ok).toBe(false);
    if (report.ok) return;
    expect(report.code).toBe("UP_RESOURCE_FAILED");
    expect(report.message).toContain("port 10350 is not healthy (init-networks: error/none)");
    expect(report.suggestions.join("\n")).toContain("flisk down && flisk up");
  });

  it("does not call a stack that is still building healthy", () => {
    const report = alreadyRunningReport(10350, {
      ready: false,
      failures: [],
      timedOut: true,
      stillBuilding: ["orders-api"],
    });
    expect(report).toMatchObject({ ok: false, code: "UP_TIMEOUT" });
    if (!report.ok) expect(report.message).toContain("still starting (orders-api still building)");
  });

  it("still blocks --only against a running Tilt", () => {
    expect(secondUpAction({ runningPorts: [10350], force: false, only: true })).toEqual({
      action: "only-blocked",
      ports: [10350],
    });
  });

  it("starts when nothing is running or --force is set", () => {
    expect(secondUpAction({ runningPorts: [], force: false, only: false })).toEqual({
      action: "start",
    });
    expect(secondUpAction({ runningPorts: [10350], force: true, only: false })).toEqual({
      action: "start",
    });
  });

  describe("findMissingProfilesOnRunningTilt (#994)", () => {
    const billing = makeResource("billing", "backend", { profiles: ["admin"] });
    const metrics = makeResource("metrics", "backend", { profiles: ["observability"] });
    const orders = makeResource("orders", "backend");

    it("detects a profile whose service is Disabled in the running Tilt", () => {
      const uiResources = JSON.stringify({
        items: [
          { metadata: { name: "orders" }, status: { disableStatus: { state: "Enabled" } } },
          { metadata: { name: "billing" }, status: { disableStatus: { state: "Disabled" } } },
        ],
      });
      expect(findMissingProfilesOnRunningTilt([orders, billing], ["admin"], uiResources)).toEqual([
        "admin",
      ]);
    });

    it("detects a profile whose service is absent from the running Tilt", () => {
      const uiResources = JSON.stringify({
        items: [{ metadata: { name: "orders" }, status: { disableStatus: { state: "Enabled" } } }],
      });
      expect(findMissingProfilesOnRunningTilt([orders, billing], ["admin"], uiResources)).toEqual([
        "admin",
      ]);
    });

    it("allows attaching when the requested profile is already Enabled in the running Tilt", () => {
      const uiResources = JSON.stringify({
        items: [
          { metadata: { name: "orders" }, status: { disableStatus: { state: "Enabled" } } },
          { metadata: { name: "billing" }, status: { disableStatus: { state: "Enabled" } } },
        ],
      });
      expect(findMissingProfilesOnRunningTilt([orders, billing], ["admin"], uiResources)).toEqual(
        [],
      );
    });

    it("reports only the missing profiles when multiple profiles are requested", () => {
      const uiResources = JSON.stringify({
        items: [
          { metadata: { name: "billing" }, status: { disableStatus: { state: "Enabled" } } },
          { metadata: { name: "metrics" }, status: { disableStatus: { state: "Disabled" } } },
        ],
      });
      expect(
        findMissingProfilesOnRunningTilt(
          [orders, billing, metrics],
          ["admin", "observability"],
          uiResources,
        ),
      ).toEqual(["observability"]);
    });

    it("returns requested profiles when Tilt UIResources cannot be fetched", () => {
      expect(findMissingProfilesOnRunningTilt([orders, billing], ["admin"], null)).toEqual([
        "admin",
      ]);
    });

    it("returns empty when no --profile is requested", () => {
      expect(findMissingProfilesOnRunningTilt([orders], [], null)).toEqual([]);
    });
  });
});
