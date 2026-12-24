// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "../../../..");
const copies = [
  "cli/shared-platform-engineering/docker-templates/install-deps.sh",
  "runtime/shared-platform-engineering/docker-templates/install-deps.sh",
];

describe("install-deps.sh template", () => {
  const texts = copies.map((path) => readFileSync(resolve(root, path), "utf8"));

  it("keeps both copies identical", () => {
    expect(texts[0]).toBe(texts[1]);
  });

  it("runs the bun install with lifecycle scripts on purpose and says why on that command", () => {
    for (const text of texts) {
      const lines = text.split("\n");
      const end = lines.findIndex((line) => line.includes('>"$BUN_INSTALL_LOG" 2>&1'));
      expect(end).toBeGreaterThan(0);
      const command = lines.slice(Math.max(0, end - 6), end + 1).join("\n");
      expect(command).toContain("bun install $args");
      expect(command).not.toContain("--ignore-scripts");
      expect(lines[end]).toMatch(/# NOSONAR S6505: \S/);
    }
  });

  it("passes bun install only flags it supports (no --concurrent-tasks, #993)", () => {
    for (const text of texts) {
      expect(text).not.toContain("--concurrent-tasks");
      expect(text).toContain('--network-concurrency "$BUN_INSTALL_CONCURRENCY"');
      expect(text).toContain('--concurrent-scripts "$BUN_INSTALL_CONCURRENCY"');
    }
  });
});
