// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { renderToString } from "ink";
import { describe, expect, it } from "vitest";
import { computeHelpPanelLayout, HelpPanel } from "../HelpPanel.js";
import { createTUITheme, TUIThemeContext } from "../ui-theme.js";

const ANSI_SGR = new RegExp([String.fromCharCode(0x1b), "\\[[0-?]*[ -/]*[@-~]"].join(""), "g");

describe("computeHelpPanelLayout", () => {
  it.each([
    [undefined, true, 64, true, 2, 58, true],
    [80, true, 64, true, 2, 58, true],
    [64, true, 64, true, 2, 58, true],
    [60, true, 60, true, 2, 54, true],
    [50, true, 50, true, 2, 44, false],
    [40, true, 40, true, 2, 34, false],
    [20, true, 20, true, 1, 16, false],
    [10, true, 10, true, 0, 8, false],
    [6, true, 6, false, 0, 6, false],
    [0, true, 1, false, 0, 1, false],
    [-5, true, 1, false, 0, 1, false],
    [Number.NaN, true, 64, true, 2, 58, true],
    [Number.POSITIVE_INFINITY, true, 64, true, 2, 58, true],
    [40, false, 40, false, 2, 36, false],
  ] as const)(
    "maxWidth=%s hasBorder=%s -> boxWidth=%i showBorder=%s paddingX=%i innerWidth=%i inlineHeader=%s",
    (maxWidth, hasBorder, expectedBoxWidth, expectedShowBorder, expectedPaddingX, expectedInnerWidth, expectedInlineHeader) => {
      const layout = computeHelpPanelLayout(maxWidth, hasBorder);
      expect(layout.boxWidth).toBe(expectedBoxWidth);
      expect(layout.showBorder).toBe(expectedShowBorder);
      expect(layout.paddingX).toBe(expectedPaddingX);
      expect(layout.innerWidth).toBe(expectedInnerWidth);
      expect(layout.inlineHeader).toBe(expectedInlineHeader);
    },
  );
});

describe("HelpPanel responsive rendering", () => {
  const unicodeTheme = createTUITheme(false, { TERM: "xterm-256color", LANG: "en_US.UTF-8" });
  const asciiTheme = createTUITheme(false, { NO_COLOR: "1" });

  function renderPanel(maxWidth: number | undefined, ascii: boolean, columns?: number): string {
    const theme = ascii ? asciiTheme : unicodeTheme;
    const cols =
      columns ??
      (maxWidth !== undefined && Number.isFinite(maxWidth) && maxWidth > 0
        ? Math.floor(maxWidth)
        : 80);
    return renderToString(
      <TUIThemeContext.Provider value={theme}>
        <HelpPanel activeTab="overview" onClose={() => {}} maxWidth={maxWidth} />
      </TUIThemeContext.Provider>,
      { columns: cols },
    ).replace(ANSI_SGR, "");
  }

  it("preserves the default 64-column layout when maxWidth is omitted or >= 64", () => {
    const defaultOutput = renderPanel(undefined, false, 80);
    const wideOutput = renderPanel(80, false, 80);
    expect(wideOutput).toBe(defaultOutput);
    const lines = defaultOutput.split(/\r?\n/);
    expect(lines[0]).toBe(`╭${"─".repeat(62)}╮`);
    expect(lines.at(-1)).toBe(`╰${"─".repeat(62)}╯`);
    expect(defaultOutput).toContain("▓▒░ Keyboard Shortcuts ░▒▓");
    expect(defaultOutput).toContain("[OVERVIEW screen]");
  });

  it.each([
    ["Unicode", false],
    ["ASCII", true],
  ] as const)(
    "fits strictly within maxWidth with intact borders across narrow widths (%s)",
    (_label, ascii) => {
      for (const width of [60, 50, 40, 30, 16, 6]) {
        const output = renderPanel(width, ascii, width);
        const lines = output.split(/\r?\n/);
        expect(lines.every((line) => Array.from(line).length <= width)).toBe(true);

        if (!ascii && width >= 10) {
          expect(lines[0]).toBe(`╭${"─".repeat(width - 2)}╮`);
          expect(lines.at(-1)).toBe(`╰${"─".repeat(width - 2)}╯`);
          for (const inner of lines.slice(1, -1)) {
            expect(Array.from(inner)[0]).toBe("│");
            expect(Array.from(inner).at(-1)).toBe("│");
            expect(Array.from(inner).length).toBe(width);
          }
        }

        if (width >= 30) {
          expect(output).toContain("Keyboard Shortcuts");
          expect(output).toContain("[OVERVIEW screen]");
          expect(output).toContain("Navigation");
          expect(output).toContain("Actions");
        }

        if (ascii) {
          expect([...output].every((ch) => ch === "\n" || (ch >= " " && ch <= "~"))).toBe(true);
        }
      }
    },
  );

  it("handles non-positive and NaN maxWidth values safely without throwing or overflowing", () => {
    for (const width of [0, -5]) {
      const output = renderPanel(width, false, 40);
      const lines = output.split(/\r?\n/).filter((line) => line.length > 0);
      expect(lines.length).toBeGreaterThan(0);
      expect(lines.every((line) => Array.from(line).length <= 1)).toBe(true);
    }

    const nanOutput = renderPanel(Number.NaN, false, 80);
    expect(nanOutput.split(/\r?\n/)[0]).toBe(`╭${"─".repeat(62)}╮`);
  });
});
