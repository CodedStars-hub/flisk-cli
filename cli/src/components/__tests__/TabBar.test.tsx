// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { renderToString } from "ink";
import { describe, expect, it } from "vitest";
import { computeTabBarLayout, TabBar } from "../TabBar.js";
import { createTUITheme, TUIThemeContext } from "../ui-theme.js";

const ANSI_SGR = new RegExp([String.fromCharCode(0x1b), "\\[[0-?]*[ -/]*[@-~]"].join(""), "g");
const rule = String.fromCharCode(0x2500);
const decoration = String.fromCharCode(0x2593, 0x2592, 0x2591);
const bannerEnd = String.fromCharCode(0x2591, 0x2592, 0x2593);

function renderTabBar(width: number, compact?: boolean): string {
  return renderToString(
    <TabBar activeTab="overview" onTabChange={() => {}} compact={compact} terminalWidth={width} />,
    { columns: width },
  ).replace(ANSI_SGR, "");
}

describe.each([
  {
    width: 60,
    expectedRuleWidth: 56,
    expectedActive: "[1] OVER",
    expectedOther: "[2] RESO",
    expectedDecorationCount: 1,
  },
  {
    width: 80,
    expectedRuleWidth: 76,
    expectedActive: "[1] OVERVIEW",
    expectedOther: "[2] RESOURCES",
    expectedDecorationCount: 0,
  },
  {
    width: 120,
    expectedRuleWidth: 100,
    expectedActive: "[1] OVERVIEW",
    expectedOther: "[2] RESOURCES",
    expectedDecorationCount: 1,
  },
])(
  "TabBar at $width columns",
  ({ width, expectedRuleWidth, expectedActive, expectedOther, expectedDecorationCount }) => {
    it("uses shared rule sizing and fitting tab density", () => {
      const output = renderTabBar(width);
      const ruleLines = output
        .split(/\r?\n/)
        .filter((line) => line.includes(rule.repeat(expectedRuleWidth)));
      expect(ruleLines).toHaveLength(2);
      expect(output).toContain(expectedActive);
      expect(output).toContain(expectedOther);
      expect(output.split(decoration).length - 1).toBe(expectedDecorationCount);
      expect(output.includes(bannerEnd)).toBe(width >= 100);
      expect(output.split(/\r?\n/).every((line) => Array.from(line).length <= width)).toBe(true);
    });
  },
);

describe("TabBar legacy compact prop", () => {
  it("keeps the original fixed-width presentation while callers migrate", () => {
    const output = renderToString(
      <TabBar activeTab="overview" onTabChange={() => {}} compact />,
    ).replace(ANSI_SGR, "");
    expect(output.split(/\r?\n/).filter((line) => line.includes(rule.repeat(60)))).toHaveLength(2);
    expect(output).toContain("[1] OVERVIEW");
    expect(output).toContain("[2] RESO");
    expect(output.includes(decoration)).toBe(true);
  });
});

describe("computeTabBarLayout", () => {
  it.each([
    [120, "wide", 100, true],
    [100, "wide", 96, true],
    [80, "standard", 76, true],
    [76, "standard", 72, true],
    [60, "compact", 56, true],
    [52, "compact", 48, true],
    [50, "narrow", 46, true],
    [40, "narrow", 36, true],
    [28, "narrow", 24, true],
    [27, "minimal-all", 23, true],
    [20, "minimal-all", 16, true],
    [19, "minimal-active", 15, true],
    [10, "minimal-active", 6, true],
    [4, "minimal-active", 0, false],
    [0, "minimal-active", 0, false],
    [-5, "minimal-active", 0, false],
    [Number.NaN, "standard", 76, true],
    [Number.POSITIVE_INFINITY, "standard", 76, true],
  ] as const)(
    "terminalWidth=%s selects %s mode",
    (terminalWidth, expectedMode, expectedRuleWidth, expectedDividers) => {
      const layout = computeTabBarLayout(terminalWidth, false);
      expect(layout.mode).toBe(expectedMode);
      expect(layout.ruleWidth).toBe(expectedRuleWidth);
      expect(layout.showDividers).toBe(expectedDividers);
      expect(layout.availableWidth).toBeGreaterThanOrEqual(1);
    },
  );
});

describe("TabBar narrow terminal rendering", () => {
  const unicodeTheme = createTUITheme(false, { TERM: "xterm-256color", LANG: "en_US.UTF-8" });
  const asciiTheme = createTUITheme(false, { NO_COLOR: "1" });

  function renderWithTheme(width: number, ascii: boolean): string {
    const theme = ascii ? asciiTheme : unicodeTheme;
    const cols = Number.isFinite(width) && width > 0 ? Math.floor(width) : 40;
    return renderToString(
      <TUIThemeContext.Provider value={theme}>
        <TabBar activeTab="resources" onTabChange={() => {}} terminalWidth={width} />
      </TUIThemeContext.Provider>,
      { columns: cols },
    ).replace(ANSI_SGR, "");
  }

  it.each([
    ["Unicode", false],
    ["ASCII", true],
  ] as const)(
    "keeps tabs single-line and spaced without overflow at narrow widths (%s)",
    (_label, ascii) => {
      for (const width of [50, 40, 30, 28]) {
        const output = renderWithTheme(width, ascii);
        const lines = output.split(/\r?\n/);
        const tabLines = lines.filter((line) => line.includes("[1]") || line.includes("[2]"));

        expect(tabLines).toHaveLength(1);
        expect(tabLines[0]).toContain("[1]");
        expect(tabLines[0]).toContain(ascii ? "> [2] RESO" : "\u25B8 [2] RESO");
        expect(tabLines[0]).toContain("[3]");
        expect(tabLines[0]).toContain("[4]");
        expect(tabLines[0]).toContain("[5]");
        expect(tabLines[0]).not.toMatch(/\]\[/);
        expect(lines.every((line) => Array.from(line).length <= width)).toBe(true);
        if (ascii) {
          expect([...output].every((ch) => ch === "\n" || (ch >= " " && ch <= "~"))).toBe(true);
        }
      }
    },
  );

  it.each([
    ["Unicode", false],
    ["ASCII", true],
  ] as const)(
    "renders compact shortcut badges at 20-27 columns without wrapping (%s)",
    (_label, ascii) => {
      for (const width of [27, 22, 20]) {
        const output = renderWithTheme(width, ascii);
        const lines = output.split(/\r?\n/);
        const tabLines = lines.filter((line) => line.includes("[1]") || line.includes("[2]"));

        expect(tabLines).toHaveLength(1);
        expect(tabLines[0]).toContain("[1]");
        expect(tabLines[0]).toContain(ascii ? ">[2]" : "\u25B8[2]");
        expect(tabLines[0]).toContain("[5]");
        expect(tabLines[0]).not.toMatch(/\]\[/);
        expect(lines.every((line) => Array.from(line).length <= width)).toBe(true);
      }
    },
  );

  it.each([
    ["Unicode", false],
    ["ASCII", true],
  ] as const)(
    "renders only the active tab cleanly below 20 columns and handles non-positive/NaN widths (%s)",
    (_label, ascii) => {
      for (const width of [18, 10, 6, 4, 3, 1]) {
        const output = renderWithTheme(width, ascii);
        const lines = output.split(/\r?\n/).filter((line) => line.length > 0);

        expect(lines.length).toBeLessThanOrEqual(width > 4 ? 3 : 1);
        expect(lines.every((line) => Array.from(line).length <= width)).toBe(true);
        expect(output).toContain("2");
        if (ascii) {
          expect([...output].every((ch) => ch === "\n" || (ch >= " " && ch <= "~"))).toBe(true);
        }
      }

      for (const width of [0, -5]) {
        const output = renderWithTheme(width, ascii);
        const nonEmptyLines = output.split(/\r?\n/).filter((line) => line.length > 0);
        expect(nonEmptyLines).toHaveLength(1);
        expect(nonEmptyLines[0].trim()).toBe("2");
      }

      const nanOutput = renderWithTheme(Number.NaN, ascii);
      expect(nanOutput).toContain("[2] RESOURCES");
      expect(nanOutput).not.toContain(decoration);
    },
  );
});
