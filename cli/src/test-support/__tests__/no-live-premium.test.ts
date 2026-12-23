// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT

import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { cleanEnv } from "../index.js";

// One suite run on a machine that exports FLISK_LICENSE_KEY used to send about 1,900 requests to the live
// distribution worker, because every CLI child inherited the key. vitest.config.ts now blanks it.
describe("the test suite and the live premium endpoint", () => {
  it("runs without the developer's license key and with an unreachable endpoint", () => {
    expect(process.env.FLISK_LICENSE_KEY).toBe("");
    expect(new URL(process.env.FLISK_PREMIUM_ENDPOINT ?? "").hostname).toBe("127.0.0.1");
  });

  it("passes the same settings to a spawned child", () => {
    const script =
      "console.log(JSON.stringify([process.env.FLISK_LICENSE_KEY, process.env.FLISK_PREMIUM_ENDPOINT]))";
    const child = spawnSync(process.execPath, ["-e", script], {
      encoding: "utf-8",
      env: cleanEnv(),
    });
    expect(JSON.parse(child.stdout)).toEqual(["", process.env.FLISK_PREMIUM_ENDPOINT]);
  });
});
