// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { Box, Text } from "ink";
import type React from "react";
import type { FileNode, FileTreeProps, FileType } from "../types/index.js";
import { formatBytes } from "../utils/formatting.js";
import { useTUITheme } from "./ui-theme.js";

const FILE_ICONS: Record<FileType, string> = {
  docker: "\uD83D\uDC33",
  tilt: "\u2699\uFE0F",
  config: "\uD83D\uDD27",
  prisma: "\uD83D\uDDC4\uFE0F",
  generated: "\uD83D\uDCC4",
  unknown: "\uD83D\uDCC3",
};

const ASCII_FILE_ICONS: Record<FileType, string> = {
  docker: "[D]",
  tilt: "[T]",
  config: "[C]",
  prisma: "[P]",
  generated: "[G]",
  unknown: "[?]",
};

/** Directory expand/collapse glyph in ASCII or Unicode mode. */
export function expandMarker(ascii: boolean, isExpanded: boolean): string {
  if (ascii) return isExpanded ? "[-]" : "[+]";
  return isExpanded ? "\u25BC" : "\u25B6";
}

/** Collect directory paths that contain a descendant matching `targetPath`. */
function collectAncestorPaths(
  nodes: readonly FileNode[],
  targetPath: string,
  ancestors: Set<string>,
): boolean {
  let found = false;
  for (const node of nodes) {
    if (node.path === targetPath) {
      found = true;
    }
    if (node.type === "directory" && node.children?.length) {
      if (collectAncestorPaths(node.children, targetPath, ancestors)) {
        ancestors.add(node.path);
        found = true;
      }
    }
  }
  return found;
}

/** Return the set of ancestor directory paths that must be expanded to reveal `targetPath`. */
export function findAncestorDirectoryPaths(
  nodes: readonly FileNode[],
  targetPath: string | undefined,
): Set<string> {
  const ancestors = new Set<string>();
  if (targetPath) {
    collectAncestorPaths(nodes, targetPath, ancestors);
  }
  return ancestors;
}

export const FileTree: React.FC<FileTreeProps> = ({
  nodes,
  selectedPath,
  defaultExpanded = false,
}) => {
  const theme = useTUITheme();
  const expandedAncestors = findAncestorDirectoryPaths(nodes, selectedPath);

  const renderNode = (node: FileNode, depth: number = 0): React.ReactElement => {
    const isExpanded = defaultExpanded || expandedAncestors.has(node.path);
    const isSelected = selectedPath === node.path;
    const indent = "  ".repeat(depth);

    if (node.type === "directory") {
      return (
        <Box key={node.path} flexDirection="column">
          <Box>
            <Text
              color={isSelected ? theme.selectionForeground : theme.foreground}
              bold={isSelected}
              backgroundColor={isSelected ? theme.selectionBackground : undefined}
            >
              {indent}
              {expandMarker(theme.ascii, isExpanded)} {node.name}
            </Text>
          </Box>
          {isExpanded && node.children?.map((child) => renderNode(child, depth + 1))}
        </Box>
      );
    }

    const fileType = node.fileType ?? "unknown";
    const icon = theme.ascii ? ASCII_FILE_ICONS[fileType] : FILE_ICONS[fileType];
    const color = theme.fileColors[fileType];

    return (
      <Box key={node.path}>
        <Text
          color={isSelected ? theme.selectionForeground : color}
          bold={isSelected}
          backgroundColor={isSelected ? theme.selectionBackground : undefined}
        >
          {indent} {icon} {node.name}
        </Text>
        {node.size !== undefined && (
          <Text color={theme.muted} dimColor={theme.dimMuted} bold={theme.boldMuted}>
            {" "}
            ({formatBytes(node.size)})
          </Text>
        )}
      </Box>
    );
  };

  return (
    <Box flexDirection="column" paddingX={1}>
      {nodes.map((node) => renderNode(node, 0))}
    </Box>
  );
};
