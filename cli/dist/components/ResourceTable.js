import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { Box, Text } from "ink";
import { formatShortDate, getStatusColor, getStatusIcon, truncate } from "../utils/formatting.js";
import { getTUIStatusColor, getTUIStatusIcon, useTUITheme } from "./ui-theme.js";
/**
 * Compute responsive column widths for `ResourceTable` so every visible column
 * stays strictly positive (`>= 1`) and every rendered line fits within `maxWidth`.
 */
export function computeResourceTableLayout(maxWidth, hasBorder = true) {
    const safeMaxWidth = Number.isFinite(maxWidth) ? Math.max(1, Math.floor(maxWidth)) : 100;
    const paddingX = safeMaxWidth >= 6 ? 1 : 0;
    const showBorder = hasBorder && safeMaxWidth >= 4;
    const contentWidth = safeMaxWidth >= 6 ? safeMaxWidth - 4 : Math.max(1, safeMaxWidth - (showBorder ? 2 : 0));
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
function fitCellText(text, columnWidth, reserveGap) {
    const budget = reserveGap && columnWidth > 1 ? columnWidth - 1 : Math.max(1, columnWidth);
    const chars = Array.from(text);
    if (chars.length <= budget)
        return text;
    if (budget <= 3)
        return chars.slice(0, budget).join("");
    return truncate(text, budget);
}
export const ResourceTable = ({ resources, maxWidth = 100 }) => {
    const theme = useTUITheme();
    if (resources.length === 0) {
        return (_jsx(Box, { paddingY: 1, children: _jsx(Text, { color: theme.muted, children: "No resources found" }) }));
    }
    const layout = computeResourceTableLayout(maxWidth, !theme.ascii);
    const borderProps = layout.showBorder
        ? { borderStyle: "single", borderColor: theme.border }
        : {};
    const nameHasTrailingColumn = layout.showStack || layout.showStatus;
    return (_jsxs(Box, { flexDirection: "column", children: [_jsxs(Box, { flexDirection: "row", ...borderProps, paddingX: layout.paddingX, children: [_jsx(Box, { width: layout.nameWidth, children: _jsx(Text, { bold: true, color: theme.foreground, children: fitCellText("Name", layout.nameWidth, nameHasTrailingColumn) }) }), layout.showStack && (_jsx(Box, { width: layout.stackWidth, children: _jsx(Text, { bold: true, color: theme.foreground, children: fitCellText("Stack", layout.stackWidth, true) }) })), layout.showType && (_jsx(Box, { width: layout.typeWidth, children: _jsx(Text, { bold: true, color: theme.foreground, children: fitCellText("Type", layout.typeWidth, true) }) })), layout.showStatus && (_jsx(Box, { width: layout.statusWidth, children: _jsx(Text, { bold: true, color: theme.foreground, children: fitCellText("Status", layout.statusWidth, layout.showCreated) }) })), layout.showCreated && (_jsx(Box, { width: layout.createdWidth, children: _jsx(Text, { bold: true, color: theme.foreground, children: fitCellText("Created", layout.createdWidth, false) }) }))] }), resources.map((resource) => {
                const sourceStatusColor = getStatusColor(resource.status);
                const statusColor = getTUIStatusColor(theme, sourceStatusColor);
                const statusIcon = getTUIStatusIcon(theme, getStatusIcon(resource.status), sourceStatusColor);
                const statusLabel = `${statusIcon} ${resource.status}`;
                const stackName = resource.stack && resource.stack !== "unknown" ? resource.stack : "-";
                return (_jsxs(Box, { flexDirection: "row", paddingX: layout.paddingX, children: [_jsx(Box, { width: layout.nameWidth, children: _jsx(Text, { color: theme.foreground, children: fitCellText(resource.name, layout.nameWidth, nameHasTrailingColumn) }) }), layout.showStack && (_jsx(Box, { width: layout.stackWidth, children: _jsx(Text, { color: theme.muted, children: fitCellText(stackName, layout.stackWidth, true) }) })), layout.showType && (_jsx(Box, { width: layout.typeWidth, children: _jsx(Text, { color: theme.accent, bold: theme.highContrast, children: fitCellText(resource.type, layout.typeWidth, true) }) })), layout.showStatus && (_jsx(Box, { width: layout.statusWidth, children: _jsx(Text, { color: statusColor, bold: theme.highContrast, children: fitCellText(statusLabel, layout.statusWidth, layout.showCreated) }) })), layout.showCreated && (_jsx(Box, { width: layout.createdWidth, children: _jsx(Text, { color: theme.muted, children: fitCellText(formatShortDate(resource.createdAt), layout.createdWidth, false) }) }))] }, resource.name));
            })] }));
};
