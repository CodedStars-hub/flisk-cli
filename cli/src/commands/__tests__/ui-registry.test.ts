// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { expect, it, vi } from "vitest";

vi.mock("ink", () => {
  throw new Error("Reading command metadata must not load Ink");
});

it("registers the dashboard and its help without loading the renderer", async () => {
  const { getRegisteredCommands } = await import("../registry.js");
  const ui = getRegisteredCommands().find((command) => command.name() === "ui");
  expect(ui?.alias()).toBe("interactive");
  expect(ui?.helpInformation()).toContain("--no-animations");
  expect(ui?.helpInformation()).toContain("--high-contrast");
});
