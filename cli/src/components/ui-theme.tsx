// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { createContext, useContext } from "react";
import type { FileType } from "../types/index.js";

type TUIColor = string | undefined;

export interface TUITheme {
  accent: TUIColor;
  border: TUIColor;
  muted: TUIColor;
  foreground: TUIColor;
  success: TUIColor;
  warning: TUIColor;
  error: TUIColor;
  info: TUIColor;
  secondary: TUIColor;
  selectedBackground: TUIColor;
  selectedForeground: TUIColor;
  selectionBackground: TUIColor;
  selectionForeground: TUIColor;
  dimMuted: boolean;
  /** Secondary text is bright and bold in high-contrast mode, never dimmed. */
  boldMuted: boolean;
  highContrast: boolean;
  ascii: boolean;
  bannerStart: string;
  bannerEnd: string;
  selectionMarker: string;
  separator: string;
  fileColors: Record<FileType, TUIColor>;
}

type TUIEnvironment = {
  NO_COLOR?: string;
  TERM?: string;
  COLORFGBG?: string;
  LC_ALL?: string;
  LC_CTYPE?: string;
  LANG?: string;
};

const FILE_TYPES: FileType[] = ["docker", "tilt", "config", "prisma", "generated", "unknown"];

const DEFAULT_FILE_COLORS: Record<FileType, string> = {
  docker: "blue",
  tilt: "cyan",
  config: "yellow",
  prisma: "magenta",
  generated: "gray",
  unknown: "white",
};

const HIGH_CONTRAST_FILE_COLORS: Record<FileType, string> = {
  docker: "blueBright",
  tilt: "cyanBright",
  config: "yellowBright",
  prisma: "magentaBright",
  generated: "whiteBright",
  unknown: "whiteBright",
};

/**
 * Detect whether the terminal environment reports a light background.
 * Terminals commonly export COLORFGBG as "fg;bg" or "fg;bg;extra" (e.g. "0;15" or "0;7").
 */
export function isLightTerminal(environment: TUIEnvironment = process.env): boolean {
  const colorfgbg = environment.COLORFGBG;
  if (!colorfgbg) return false;
  const parts = colorfgbg.split(";");
  if (parts.length >= 2) {
    const bg = Number.parseInt(parts.at(-1) ?? "", 10);
    return bg === 7 || bg === 15 || bg >= 8;
  }
  return false;
}

/**
 * Detect whether the terminal can draw Unicode box-drawing and spinner characters.
 * The first set locale variable (LC_ALL, LC_CTYPE, LANG) must name UTF-8; with none set, assume Unicode.
 */
export function supportsUnicode(environment: TUIEnvironment = process.env): boolean {
  const term = environment.TERM?.toLowerCase();
  if (term === "linux" || term?.startsWith("dumb")) return false;
  const locale = environment.LC_ALL || environment.LC_CTYPE || environment.LANG;
  return !locale || /utf-?8/i.test(locale);
}

/** Build the TUI palette from the requested theme and terminal environment. */
export function createTUITheme(
  highContrast: boolean,
  environment: TUIEnvironment = process.env,
): TUITheme {
  const plain =
    environment.NO_COLOR !== undefined ||
    environment.TERM?.toLowerCase().startsWith("dumb") === true;
  const ascii = plain || !supportsUnicode(environment);
  const light = !highContrast && !plain && isLightTerminal(environment);
  const palette = highContrast
    ? {
        accent: "cyanBright",
        border: "whiteBright",
        muted: "white",
        foreground: "whiteBright",
        success: "greenBright",
        warning: "yellowBright",
        error: "redBright",
        info: "blueBright",
        secondary: "magentaBright",
        selectedBackground: "cyanBright",
        selectedForeground: "black",
        selectionBackground: "blueBright",
        selectionForeground: "whiteBright",
        dimMuted: false,
        fileColors: HIGH_CONTRAST_FILE_COLORS,
      }
    : light
      ? {
          accent: "blue",
          border: "gray",
          muted: "gray",
          foreground: "black",
          success: "green",
          warning: "yellow",
          error: "red",
          info: "blue",
          secondary: "magenta",
          selectedBackground: "black",
          selectedForeground: "white",
          selectionBackground: "blue",
          selectionForeground: "white",
          dimMuted: false,
          fileColors: DEFAULT_FILE_COLORS,
        }
      : {
          accent: "cyan",
          border: "gray",
          muted: "gray",
          foreground: "white",
          success: "green",
          warning: "yellow",
          error: "red",
          info: "blue",
          secondary: "magenta",
          selectedBackground: "black",
          selectedForeground: "cyan",
          selectionBackground: "blue",
          selectionForeground: "cyan",
          dimMuted: true,
          fileColors: DEFAULT_FILE_COLORS,
        };

  const colorless = plain
    ? {
        accent: undefined,
        border: undefined,
        muted: undefined,
        foreground: undefined,
        success: undefined,
        warning: undefined,
        error: undefined,
        info: undefined,
        secondary: undefined,
        selectedBackground: undefined,
        selectedForeground: undefined,
        selectionBackground: undefined,
        selectionForeground: undefined,
        dimMuted: false,
        fileColors: Object.fromEntries(FILE_TYPES.map((type) => [type, undefined])) as Record<
          FileType,
          undefined
        >,
      }
    : {};

  return {
    ...palette,
    ...colorless,
    highContrast: highContrast && !plain,
    boldMuted: highContrast && !plain,
    ascii,
    bannerStart: ascii ? ">>>" : "\u2593\u2592\u2591",
    bannerEnd: ascii ? "<<<" : "\u2591\u2592\u2593",
    selectionMarker: ascii ? ">>>" : "\u2593\u2592\u2591",
    separator: ascii ? " | " : " \u2502 ",
  };
}

const STATUS_COLOR_THEMES: Record<string, "success" | "warning" | "error"> = {
  green: "success",
  yellow: "warning",
  red: "error",
};

/** Map a formatter status color to the active theme palette. */
export function getTUIStatusColor(theme: TUITheme, color: string | undefined): TUIColor {
  const themeKey = STATUS_COLOR_THEMES[color ?? ""];
  return themeKey ? theme[themeKey] : theme.muted;
}

/** Return a status marker suited to the active terminal character set. */
export function getTUIStatusIcon(theme: TUITheme, icon: string, color: string | undefined): string {
  if (!theme.ascii) return icon;
  if (color === "green") return "[+]";
  if (color === "yellow") return "[~]";
  if (color === "red") return "[x]";
  return "[?]";
}

/** Return a tab section heading suited to the active terminal character set. */
export function sectionTitle(theme: TUITheme, title: string): string {
  return theme.ascii ? `[ ${title} ]` : `┌─ ${title} ─`;
}

export interface TuiTextSegment {
  text: string;
  color?: TUIColor;
  bold?: boolean;
}

/**
 * Fit single-line TUI text within `maxWidth` columns without emitting Unicode
 * ellipsis (`…`) when ASCII mode is active.
 */
export function fitTuiText(text: string, maxWidth: number, ascii: boolean): string {
  const budget = Number.isFinite(maxWidth) ? Math.max(0, Math.floor(maxWidth)) : 0;
  if (budget === 0) return "";
  const chars = Array.from(text);
  if (chars.length <= budget) return text;
  if (!ascii) {
    if (budget === 1) return "\u2026";
    return `${chars.slice(0, budget - 1).join("")}\u2026`;
  }
  if (budget <= 3) return chars.slice(0, budget).join("");
  return `${chars.slice(0, budget - 3).join("")}...`;
}

/**
 * Fit a styled multi-segment single-line TUI row within `maxWidth` columns,
 * preserving per-segment color/bold styling and avoiding Unicode ellipsis in ASCII mode.
 */
export function fitTuiSegments(
  segments: readonly TuiTextSegment[],
  maxWidth: number,
  ascii: boolean,
): TuiTextSegment[] {
  const budget = Number.isFinite(maxWidth) ? Math.max(0, Math.floor(maxWidth)) : 0;
  const nonEmpty = segments.filter((segment) => segment.text.length > 0);
  if (budget === 0 || nonEmpty.length === 0) return [];

  const totalLength = nonEmpty.reduce((sum, segment) => sum + Array.from(segment.text).length, 0);
  if (totalLength <= budget) return nonEmpty;

  const ellipsis = ascii ? (budget <= 3 ? "" : "...") : "\u2026";
  let remaining = budget - ellipsis.length;
  const kept: TuiTextSegment[] = [];

  for (const segment of nonEmpty) {
    if (remaining <= 0) break;
    const chars = Array.from(segment.text);
    if (chars.length <= remaining) {
      kept.push(segment);
      remaining -= chars.length;
    } else {
      kept.push({ ...segment, text: chars.slice(0, remaining).join("") });
      remaining = 0;
    }
  }

  if (ellipsis) {
    const last = kept.at(-1);
    if (last) {
      kept[kept.length - 1] = { ...last, text: `${last.text}${ellipsis}` };
    } else {
      const first = nonEmpty[0];
      if (first) kept.push({ ...first, text: ellipsis });
    }
  }

  return kept;
}

export const TUIThemeContext = createContext(createTUITheme(false));

/** Read the theme provided to the current TUI subtree. */
export function useTUITheme(): TUITheme {
  return useContext(TUIThemeContext);
}
