import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { Box, Text } from "ink";
import { formatBytes } from "../utils/formatting.js";
import { useTUITheme } from "./ui-theme.js";
const FILE_ICONS = {
    docker: "\uD83D\uDC33",
    tilt: "\u2699\uFE0F",
    config: "\uD83D\uDD27",
    prisma: "\uD83D\uDDC4\uFE0F",
    generated: "\uD83D\uDCC4",
    unknown: "\uD83D\uDCC3",
};
const ASCII_FILE_ICONS = {
    docker: "[D]",
    tilt: "[T]",
    config: "[C]",
    prisma: "[P]",
    generated: "[G]",
    unknown: "[?]",
};
/** Directory expand/collapse glyph in ASCII or Unicode mode. */
export function expandMarker(ascii, isExpanded) {
    if (ascii)
        return isExpanded ? "[-]" : "[+]";
    return isExpanded ? "\u25BC" : "\u25B6";
}
/** Collect directory paths that contain a descendant matching `targetPath`. */
function collectAncestorPaths(nodes, targetPath, ancestors) {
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
export function findAncestorDirectoryPaths(nodes, targetPath) {
    const ancestors = new Set();
    if (targetPath) {
        collectAncestorPaths(nodes, targetPath, ancestors);
    }
    return ancestors;
}
export const FileTree = ({ nodes, selectedPath, defaultExpanded = false, }) => {
    const theme = useTUITheme();
    const expandedAncestors = findAncestorDirectoryPaths(nodes, selectedPath);
    const renderNode = (node, depth = 0) => {
        const isExpanded = defaultExpanded || expandedAncestors.has(node.path);
        const isSelected = selectedPath === node.path;
        const indent = "  ".repeat(depth);
        if (node.type === "directory") {
            return (_jsxs(Box, { flexDirection: "column", children: [_jsx(Box, { children: _jsxs(Text, { color: isSelected ? theme.selectionForeground : theme.foreground, bold: isSelected, backgroundColor: isSelected ? theme.selectionBackground : undefined, children: [indent, expandMarker(theme.ascii, isExpanded), " ", node.name] }) }), isExpanded && node.children?.map((child) => renderNode(child, depth + 1))] }, node.path));
        }
        const fileType = node.fileType ?? "unknown";
        const icon = theme.ascii ? ASCII_FILE_ICONS[fileType] : FILE_ICONS[fileType];
        const color = theme.fileColors[fileType];
        return (_jsxs(Box, { children: [_jsxs(Text, { color: isSelected ? theme.selectionForeground : color, bold: isSelected, backgroundColor: isSelected ? theme.selectionBackground : undefined, children: [indent, " ", icon, " ", node.name] }), node.size !== undefined && (_jsxs(Text, { color: theme.muted, dimColor: theme.dimMuted, bold: theme.boldMuted, children: [" ", "(", formatBytes(node.size), ")"] }))] }, node.path));
    };
    return (_jsx(Box, { flexDirection: "column", paddingX: 1, children: nodes.map((node) => renderNode(node, 0)) }));
};
