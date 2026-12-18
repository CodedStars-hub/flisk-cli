// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { Box, Text } from "ink";
import type React from "react";
import type { ResourceTableProps } from "../types/index.js";
import { formatShortDate, getStatusColor, getStatusIcon, truncate } from "../utils/formatting.js";
import { getTUIStatusColor, getTUIStatusIcon, useTUITheme } from "./ui-theme.js";

export type ResourceTableMode = "wide" | "narrow" | "compact" | "minimal";

export interface ResourceTableLayout {
  mode: ResourceTableMode;
  maxWidth: number;
  contentWidth: number;
  paddingX: number;
  showBorder: boolean;
  showStack: boolean;
  showType: boolean;
  showStatus: boolean;
  showCreated: boolean;
  nameWidth: number;
  stackWidth: number;
  typeWidth: number;
  statusWidth: number;
  createdWidth: number;
}

/**
 * Compute responsive column widths for `ResourceTable` so every visible column
 * stays strictly positive (`>= 1`) and every rendered line fits within `maxWidth`.
 */
export function computeResourceTableLayout(
  maxWidth: number,
  hasBorder = true,
): ResourceTableLayout {
  const safeMaxWidth = Number.isFinite(maxWidth) ? Math.max(1, Math.floor(maxWidth)) : 100;
  const paddingX = safeMaxWidth >= 6 ? 1 : 0;
  const showBorder = hasBorder && safeMaxWidth >= 4;
  const contentWidth =
    safeMaxWidth >= 6 ? safeMaxWidth - 4 : Math.max(1, safeMaxWidth - (showBorder ? 2 : 0));
  const base = {
    maxWidth: safeMaxWidth,
    contentWidth,
    paddingX,
    showBorder,
    showStack: false,
    showType: false,
    showStatus: false,
    showCreated: false,
    stackWidth: 0,
    typeWidth: 0,
    statusWidth: 0,
    createdWidth: 0,
  };

  if (safeMaxWidth >= 80) {
    const extraWidth = contentWidth - 26;
    const nameWidth = 4 + Math.floor(extraWidth * 0.29);
    const stackWidth = 5 + Math.floor(extraWidth * 0.2);
    const typeWidth = 4 + Math.floor(extraWidth * 0.13);
    const statusWidth = 6 + Math.floor(extraWidth * 0.17);
    const createdWidth = contentWidth - nameWidth - stackWidth - typeWidth - statusWidth;
    return {
      ...base,
      mode: "wide",
      showStack: true,
      showType: true,
      showStatus: true,
      showCreated: true,
      nameWidth,
      stackWidth,
      typeWidth,
      statusWidth,
      createdWidth,
    };
  }

  if (contentWidth >= 24) {
    const extraWidth = contentWidth - 19;
    const nameWidth = 4 + Math.floor(extraWidth * 0.37);
    const stackWidth = 5 + Math.floor(extraWidth * 0.22);
    const typeWidth = 4 + Math.floor(extraWidth * 0.2);
    const statusWidth = contentWidth - nameWidth - stackWidth - typeWidth;
    return {
      ...base,
      mode: "narrow",
      showStack: true,
      showType: true,
      showStatus: true,
      nameWidth,
      stackWidth,
      typeWidth,
      statusWidth,
    };
  }

  if (contentWidth >= 11) {
    const statusWidth = Math.max(6, Math.min(contentWidth - 5, Math.floor(contentWidth * 0.45)));
    return {
      ...base,
      mode: "compact",
      showStatus: true,
      nameWidth: contentWidth - statusWidth,
      statusWidth,
    };
  }

  return { ...base, mode: "minimal", nameWidth: contentWidth };
}

function fitCellText(text: string, columnWidth: number, reserveGap: boolean): string {
  const budget = reserveGap && columnWidth > 1 ? columnWidth - 1 : Math.max(1, columnWidth);
  const chars = Array.from(text);
  if (chars.length <= budget) return text;
  if (budget <= 3) return chars.slice(0, budget).join("");
  return truncate(text, budget);
}

export const ResourceTable: React.FC<ResourceTableProps> = ({ resources, maxWidth = 100 }) => {
  const theme = useTUITheme();

  if (resources.length === 0) {
    return (
      <Box paddingY={1}>
        <Text color={theme.muted}>No resources found</Text>
      </Box>
    );
  }

  const layout = computeResourceTableLayout(maxWidth, !theme.ascii);
  const borderProps = layout.showBorder
    ? { borderStyle: "single" as const, borderColor: theme.border }
    : {};
  const nameHasTrailingColumn = layout.showStack || layout.showStatus;

  return (
    <Box flexDirection="column">
      <Box flexDirection="row" {...borderProps} paddingX={layout.paddingX}>
        <Box width={layout.nameWidth}>
          <Text bold color={theme.foreground}>
            {fitCellText("Name", layout.nameWidth, nameHasTrailingColumn)}
          </Text>
        </Box>
        {layout.showStack && (
          <Box width={layout.stackWidth}>
            <Text bold color={theme.foreground}>
              {fitCellText("Stack", layout.stackWidth, true)}
            </Text>
          </Box>
        )}
        {layout.showType && (
          <Box width={layout.typeWidth}>
            <Text bold color={theme.foreground}>
              {fitCellText("Type", layout.typeWidth, true)}
            </Text>
          </Box>
        )}
        {layout.showStatus && (
          <Box width={layout.statusWidth}>
            <Text bold color={theme.foreground}>
              {fitCellText("Status", layout.statusWidth, layout.showCreated)}
            </Text>
          </Box>
        )}
        {layout.showCreated && (
          <Box width={layout.createdWidth}>
            <Text bold color={theme.foreground}>
              {fitCellText("Created", layout.createdWidth, false)}
            </Text>
          </Box>
        )}
      </Box>

      {resources.map((resource) => {
        const sourceStatusColor = getStatusColor(resource.status);
        const statusColor = getTUIStatusColor(theme, sourceStatusColor);
        const statusIcon = getTUIStatusIcon(
          theme,
          getStatusIcon(resource.status),
          sourceStatusColor,
        );
        const statusLabel = `${statusIcon} ${resource.status}`;
        const stackName = resource.stack && resource.stack !== "unknown" ? resource.stack : "-";

        return (
          <Box key={resource.name} flexDirection="row" paddingX={layout.paddingX}>
            <Box width={layout.nameWidth}>
              <Text color={theme.foreground}>
                {fitCellText(resource.name, layout.nameWidth, nameHasTrailingColumn)}
              </Text>
            </Box>
            {layout.showStack && (
              <Box width={layout.stackWidth}>
                <Text color={theme.muted}>{fitCellText(stackName, layout.stackWidth, true)}</Text>
              </Box>
            )}
            {layout.showType && (
              <Box width={layout.typeWidth}>
                <Text color={theme.accent} bold={theme.highContrast}>
                  {fitCellText(resource.type, layout.typeWidth, true)}
                </Text>
              </Box>
            )}
            {layout.showStatus && (
              <Box width={layout.statusWidth}>
                <Text color={statusColor} bold={theme.highContrast}>
                  {fitCellText(statusLabel, layout.statusWidth, layout.showCreated)}
                </Text>
              </Box>
            )}
            {layout.showCreated && (
              <Box width={layout.createdWidth}>
                <Text color={theme.muted}>
                  {fitCellText(formatShortDate(resource.createdAt), layout.createdWidth, false)}
                </Text>
              </Box>
            )}
          </Box>
        );
      })}
    </Box>
  );
};
