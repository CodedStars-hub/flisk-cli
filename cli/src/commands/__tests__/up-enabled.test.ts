// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import { makeResource } from "../../test-support/index.js";
import { containerServiceSelection, createUpRun, type UpOptions } from "../up-steps.js";

const enabledServices = () =>
  [makeResource("api", "backend"), makeResource("web", "backend", { enabled: false })].map(
    (resource) => ({ ...resource, stack: "main" }),
  );

const baseOptions: UpOptions = {
  verbose: false,
  quiet: true,
  dryRun: true,
  force: false,
  ignoreDrift: false,
  ignoreVersion: false,
  json: false,
  wait: false,
};

describe("container service selection with enabled: false (#363)", () => {
  it("omits enabled: false services from container startup selection", () => {
    const run = createUpRun(undefined, baseOptions);
    run.resources = enabledServices();

    containerServiceSelection(run);

    expect(run.serviceNames).toEqual(["api"]);
    expect(run.focusServiceNames).toEqual(["api"]);
    expect(run.hasDisabledServices).toBe(true);
    expect(run.stackDescription).toBe("all stacks (1 stack, 1 service)");
  });

  it("keeps an enabled: false service when explicitly requested with --only", () => {
    const run = createUpRun(undefined, { ...baseOptions, only: ["web"] });
    run.resources = enabledServices();

    containerServiceSelection(run);

    expect(run.serviceNames).toEqual(["web"]);
    expect(run.focusServiceNames).toEqual(["web"]);
  });

  it("never counts, starts or focuses a registered SDK, even when it is requested with --only", () => {
    const run = createUpRun(undefined, { ...baseOptions, only: ["shared", "api"] });
    run.resources = [
      makeResource("api", "backend"),
      makeResource("shared", "sdk", { appType: "sdk" }),
    ].map((resource) => ({ ...resource, stack: "main" }));

    containerServiceSelection(run);

    expect(run.serviceNames).toEqual(["api"]);
    expect(run.focusServiceNames).toEqual(["api"]);
  });

  it("does not count a registered SDK in the stack description", () => {
    const run = createUpRun(undefined, baseOptions);
    run.resources = [
      makeResource("api", "backend"),
      makeResource("web", "backend"),
      makeResource("shared", "sdk", { appType: "sdk" }),
    ].map((resource) => ({ ...resource, stack: "main" }));

    containerServiceSelection(run);

    expect(run.serviceNames).toEqual(["api", "web"]);
    expect(run.stackDescription).toBe("all stacks (1 stack, 2 services)");
  });

  it("does not count a registered SDK among the requested services of --only", () => {
    const run = createUpRun(undefined, { ...baseOptions, only: ["shared", "api"] });
    run.resources = [
      makeResource("api", "backend"),
      makeResource("shared", "sdk", { appType: "sdk" }),
    ].map((resource) => ({ ...resource, stack: "main" }));

    containerServiceSelection(run);

    expect(run.stackDescription).toBe("1 requested service");
  });

  it("refuses an --only selection of only an SDK in a Docker project as nothing to start", () => {
    const run = createUpRun(undefined, { ...baseOptions, only: ["shared"] });
    run.resources = [
      makeResource("api", "backend"),
      makeResource("shared", "sdk", { appType: "sdk" }),
    ].map((resource) => ({ ...resource, stack: "main" }));
    run.fail = (code, message) => {
      throw new Error(`${code}: ${message}`);
    };

    expect(() => containerServiceSelection(run)).toThrow(
      /^NOTHING_TO_START: shared is an SDK/,
    );
  });
});
