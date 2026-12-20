// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT

import { PassThrough } from "node:stream";
import { render } from "ink";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTUITheme, TUIThemeContext } from "../../components/ui-theme.js";
import type { DiscoveredResource, DiscoveredStack } from "../../types/index.js";
import { stripTerminalControls } from "../../utils/tilt-events.js";

const { discoverResourcesMock, discoverStacksMock } = vi.hoisted(() => ({
  discoverResourcesMock: vi.fn(),
  discoverStacksMock: vi.fn(),
}));

vi.mock("../../utils/services.js", () => ({
  clearDiscoveryResultCache: vi.fn(),
  clearMetadataCache: vi.fn(),
  discoverStacks: discoverStacksMock,
  discoverResources: discoverResourcesMock,
  getResourceMetadata: vi.fn(),
  getStackMetadata: vi.fn((stack: { name: string }) => ({
    name: stack.name,
    resourceCount: 1,
    createdAt: "2026-10-07T00:00:00.000Z",
    lastModified: "2026-10-07T00:00:00.000Z",
    resources: [],
    overallStatus: "unknown",
  })),
}));

vi.mock("../../utils/up-readiness.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/up-readiness.js")>()),
  tiltGetUiResources: vi.fn(async () => null),
}));

vi.mock("../../utils/agent-sessions.js", () => ({
  fetchAgentOverview: vi.fn(async () => null),
}));

vi.mock("../../utils/tilt-events.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../utils/tilt-events.js")>();
  return {
    ...actual,
    loadTiltEvents: vi.fn(async () => ({ resources: [], events: [] })),
  };
});

vi.mock("../../utils/paths.js", () => ({
  findProjectRoot: () => "/fixtures/sample-project",
  getPackageVersion: () => "1.4.85",
}));

import { TUIApp } from "../ui.js";

async function renderTuiFrame(columns: number, rows: number, ascii: boolean): Promise<string> {
  const stdin = new PassThrough() as unknown as NodeJS.ReadStream;
  Object.assign(stdin, {
    isTTY: true,
    isRaw: false,
    setRawMode: () => {},
    ref: () => {},
    unref: () => {},
  });
  const stdout = new PassThrough() as unknown as NodeJS.WriteStream;
  Object.assign(stdout, { isTTY: true, columns, rows });
  const stderr = new PassThrough() as unknown as NodeJS.WriteStream;
  Object.assign(stderr, { isTTY: true, columns, rows });
  let latestFrame = "";
  stdout.on("data", (data) => {
    const cleaned = stripTerminalControls(String(data));
    if (cleaned.trim()) {
      latestFrame = cleaned;
    }
  });

  const theme = createTUITheme(
    false,
    ascii ? { NO_COLOR: "1" } : { TERM: "xterm-256color", LANG: "en_US.UTF-8" },
  );

  const app = render(
    <TUIThemeContext.Provider value={theme}>
      <TUIApp animated={false} />
    </TUIThemeContext.Provider>,
    {
      stdin,
      stdout,
      stderr,
      interactive: true,
      exitOnCtrlC: false,
      patchConsole: false,
    },
  );

  try {
    await new Promise((resolve) => setTimeout(resolve, 40));
    await app.waitUntilRenderFlush();
    return latestFrame;
  } finally {
    app.unmount();
    stdin.destroy();
    stdout.destroy();
    stderr.destroy();
  }
}

describe("TUIApp status footer layout", () => {
  const apiService: DiscoveredResource = {
    name: "api",
    path: "/fixtures/sample-project/core/api",
    configPath: "/fixtures/sample-project/core/api/service.json",
    stack: "core",
    type: "backend",
    config: { appName: "api", name: "api", appType: "backend", port: 8080, enabled: true },
  };
  const coreStack: DiscoveredStack = {
    name: "core",
    resources: [apiService],
    resourceCount: 1,
  };

  beforeEach(() => {
    discoverResourcesMock.mockReturnValue([apiService]);
    discoverStacksMock.mockReturnValue([coreStack]);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it.each([120, 80])(
    "renders both footer rows inside an intact Unicode box border at %i columns",
    async (columns) => {
      const frame = await renderTuiFrame(columns, 24, false);
      const lines = frame.split(/\r?\n/).filter((line) => line.length > 0);
      const footerLines = lines.slice(-4);

      expect(footerLines).toHaveLength(4);
      expect(footerLines[0]).toMatch(/^┌─+┐$/);
      expect(footerLines[1]).toContain("overview");
      expect(footerLines[1]).toContain("1 in stack");
      expect(footerLines[1]).toContain("0 no stack");
      expect(footerLines[2]).toContain("Stacks: 1");
      expect(footerLines[2]).toContain("Services: 1");
      expect(footerLines[2]).toContain("[?] Help");
      expect(footerLines[2]).toContain("[q] Quit");
      expect(footerLines[3]).toMatch(/^└─+┘$/);
    },
  );

  it.each([60, 40])(
    "keeps both Unicode footer rows intact and single-line without overwriting row 1 at %i columns",
    async (columns) => {
      const frame = await renderTuiFrame(columns, 24, false);
      const lines = frame.split(/\r?\n/).filter((line) => line.length > 0);
      const footerLines = lines.slice(-4);

      expect(footerLines).toHaveLength(4);
      expect(footerLines[0]).toMatch(/^┌─+┐$/);
      expect(footerLines[1]).toContain("overview");
      expect(footerLines[1]).toContain("1 in stack");
      expect(footerLines[2]).toContain("Stacks: 1");
      expect(footerLines[2]).toContain("Services: 1");
      expect(footerLines[2]).toContain("[q] Quit");
      expect(footerLines[3]).toMatch(/^└─+┘$/);
      expect(footerLines.every((line) => Array.from(line).length <= columns)).toBe(true);
    },
  );

  it.each([120, 80, 60, 40])(
    "renders two clean ASCII footer lines within width at %i columns",
    async (columns) => {
      const frame = await renderTuiFrame(columns, 24, true);
      const lines = frame.split(/\r?\n/).filter((line) => line.length > 0);
      const footerLines = lines.slice(-2);

      expect(footerLines).toHaveLength(2);
      expect(footerLines[0]).toContain("overview");
      expect(footerLines[0]).toContain("1 in stack");
      expect(footerLines[1]).toContain("Stacks: 1");
      expect(footerLines[1]).toContain("Services: 1");
      expect(footerLines[1]).toContain("[q] Quit");
      expect(footerLines.every((line) => Array.from(line).length <= columns)).toBe(true);
      expect(footerLines.every((line) => [...line].every((ch) => ch >= " " && ch <= "~"))).toBe(
        true,
      );
    },
  );

  it.each([30, 24])(
    "truncates narrow ASCII footer rows with printable ASCII only at %i columns",
    async (columns) => {
      const frame = await renderTuiFrame(columns, 24, true);
      const lines = frame.split(/\r?\n/).filter((line) => line.length > 0);
      const footerLines = lines.slice(-2);

      expect(footerLines).toHaveLength(2);
      expect(footerLines.join("\n")).not.toContain("…");
      expect(footerLines.every((line) => Array.from(line).length <= columns)).toBe(true);
      expect(footerLines.every((line) => [...line].every((ch) => ch >= " " && ch <= "~"))).toBe(
        true,
      );
    },
  );
});
