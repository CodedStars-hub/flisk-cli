// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { Box, Text } from "ink";
import type React from "react";
import type { HelpPanelProps } from "../types/index.js";
import { formatUiKeyNames, TABS, UI_KEYMAP } from "../utils/ui-keymap.js";
import { useTUITheme } from "./ui-theme.js";

export interface HelpPanelLayout {
  boxWidth: number;
  showBorder: boolean;
  paddingX: number;
  innerWidth: number;
  inlineHeader: boolean;
}

const DEFAULT_HELP_PANEL_WIDTH = 64;
const BORDER_MIN_WIDTH = 10;
const PADDING_WIDE_MIN_WIDTH = 24;
const PADDING_COMPACT_MIN_WIDTH = 12;
const INLINE_HEADER_MIN_INNER_WIDTH = 48;
const CLOSE_HINT_FULL_TEXT = "Press [?] or [Esc] or any key to close";

/**
 * Compute responsive box dimensions and header layout for {@link HelpPanel}.
 * Clamps width to `[1, 64]` (defaulting to `64` when omitted or non-finite) and
 * degrades borders, horizontal padding, and header stacking on narrow terminals.
 */
export function computeHelpPanelLayout(
  maxWidth: number | undefined,
  hasBorder: boolean,
): HelpPanelLayout {
  const boxWidth =
    maxWidth !== undefined && Number.isFinite(maxWidth)
      ? Math.min(DEFAULT_HELP_PANEL_WIDTH, Math.max(1, Math.floor(maxWidth)))
      : DEFAULT_HELP_PANEL_WIDTH;
  const showBorder = hasBorder && boxWidth >= BORDER_MIN_WIDTH;
  const paddingX =
    boxWidth >= PADDING_WIDE_MIN_WIDTH ? 2 : boxWidth >= PADDING_COMPACT_MIN_WIDTH ? 1 : 0;
  const innerWidth = Math.max(1, boxWidth - (showBorder ? 2 : 0) - paddingX * 2);
  const inlineHeader = innerWidth >= INLINE_HEADER_MIN_INNER_WIDTH;

  return {
    boxWidth,
    showBorder,
    paddingX,
    innerWidth,
    inlineHeader,
  };
}

function fitHelpLine(text: string, maxWidth: number, ascii: boolean): string {
  const chars = Array.from(text);
  if (chars.length <= maxWidth) return text;
  if (ascii) {
    if (maxWidth <= 3) return chars.slice(0, maxWidth).join("");
    return `${chars.slice(0, maxWidth - 3).join("")}...`;
  }
  if (maxWidth <= 1) return chars.slice(0, maxWidth).join("");
  return `${chars.slice(0, maxWidth - 1).join("")}\u2026`;
}

export const HelpPanel: React.FC<HelpPanelProps> = ({ onClose: _onClose, activeTab, maxWidth }) => {
  const theme = useTUITheme();
  const activeTabEntry = activeTab ? TABS.find((t) => t.id === activeTab) : undefined;
  const screenTitle = activeTabEntry ? `${activeTabEntry.label} screen` : "all screens";
  const layout = computeHelpPanelLayout(maxWidth, !theme.ascii);

  const borderProps = layout.showBorder
    ? { borderStyle: "round" as const, borderColor: theme.accent }
    : {};
  const titleText =
    layout.innerWidth >= 26
      ? `${theme.bannerStart} Keyboard Shortcuts ${theme.bannerEnd}`
      : "Keyboard Shortcuts";

  return (
    <Box
      {...borderProps}
      paddingX={layout.paddingX}
      paddingY={1}
      flexDirection="column"
      width={layout.boxWidth}
    >
      {layout.inlineHeader ? (
        <Box justifyContent="space-between" marginBottom={1}>
          <Text bold color={theme.accent}>
            {titleText}
          </Text>
          <Text color={theme.muted}>[{screenTitle}]</Text>
        </Box>
      ) : (
        <Box flexDirection="column" marginBottom={1}>
          <Box width={layout.innerWidth}>
            <Text bold color={theme.accent}>
              {fitHelpLine(titleText, layout.innerWidth, theme.ascii)}
            </Text>
          </Box>
          <Box width={layout.innerWidth}>
            <Text color={theme.muted}>
              {fitHelpLine(`[${screenTitle}]`, layout.innerWidth, theme.ascii)}
            </Text>
          </Box>
        </Box>
      )}
      <Box marginY={1} flexDirection="column">
        {(["Navigation", "Actions"] as const).map((group) => (
          <Box key={group} marginTop={group === "Actions" ? 1 : 0} flexDirection="column">
            <Box width={layout.innerWidth}>
              <Text bold underline color={theme.foreground}>
                {fitHelpLine(group, layout.innerWidth, theme.ascii)}
              </Text>
            </Box>
            {UI_KEYMAP.filter((shortcut) => shortcut.group === group).map((shortcut) => (
              <Box key={shortcut.id} width={layout.innerWidth}>
                <Text color={theme.foreground}>
                  {fitHelpLine(
                    ` ${formatUiKeyNames(shortcut.id, theme.ascii)} ${shortcut.label}`,
                    layout.innerWidth,
                    theme.ascii,
                  )}
                </Text>
              </Box>
            ))}
          </Box>
        ))}
      </Box>
      <Box
        marginTop={1}
        width={layout.innerWidth}
        justifyContent={layout.innerWidth >= 40 ? "center" : "flex-start"}
      >
        {layout.innerWidth >= CLOSE_HINT_FULL_TEXT.length ? (
          <Text color={theme.muted} dimColor={theme.dimMuted} bold={theme.boldMuted}>
            Press <Text color={theme.accent}>[?]</Text> or <Text color={theme.accent}>[Esc]</Text>{" "}
            or any key to close
          </Text>
        ) : (
          <Text color={theme.muted} dimColor={theme.dimMuted} bold={theme.boldMuted}>
            {fitHelpLine(CLOSE_HINT_FULL_TEXT, layout.innerWidth, theme.ascii)}
          </Text>
        )}
      </Box>
    </Box>
  );
};
