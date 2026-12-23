// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Project-level suites (generated output in tests/generated, runtime layout in tests/runtime-layout) run with the CLI suite.
    include: [
      "src/**/*.test.ts",
      "src/**/*.test.tsx",
      "../tests/generated/**/*.test.ts",
      "../tests/runtime-layout/**/*.test.ts",
    ],
    // Many tests start the CLI or Tilt as a child process. Under the full suite's parallel load those take longer than
    // vitest's 5s default although each passes alone. Tests that need more still set their own budget.
    testTimeout: 60_000,
    // Tests and the CLI children they start must never reach the live premium endpoint: a developer's exported
    // FLISK_LICENSE_KEY made one suite run send about 1,900 requests and use up the key's project limit. A test that
    // needs a key or an endpoint sets its own; extension-fetch.live.test.ts does so when FLISK_E2E_LIVE=1.
    env: {
      FLISK_LICENSE_KEY: "",
      FLISK_PREMIUM_ENDPOINT: "http://127.0.0.1:9/premium-disabled-in-tests",
    },
  },
});
