import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { Box, Text } from "ink";
import { formatUiKeyNames, TABS, UI_KEYMAP } from "../utils/ui-keymap.js";
import { useTUITheme } from "./ui-theme.js";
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
export function computeHelpPanelLayout(maxWidth, hasBorder) {
    const boxWidth = maxWidth !== undefined && Number.isFinite(maxWidth)
        ? Math.min(DEFAULT_HELP_PANEL_WIDTH, Math.max(1, Math.floor(maxWidth)))
        : DEFAULT_HELP_PANEL_WIDTH;
    const showBorder = hasBorder && boxWidth >= BORDER_MIN_WIDTH;
    const paddingX = boxWidth >= PADDING_WIDE_MIN_WIDTH ? 2 : boxWidth >= PADDING_COMPACT_MIN_WIDTH ? 1 : 0;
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
function fitHelpLine(text, maxWidth, ascii) {
    const chars = Array.from(text);
    if (chars.length <= maxWidth)
        return text;
    if (ascii) {
        if (maxWidth <= 3)
            return chars.slice(0, maxWidth).join("");
        return `${chars.slice(0, maxWidth - 3).join("")}...`;
    }
    if (maxWidth <= 1)
        return chars.slice(0, maxWidth).join("");
    return `${chars.slice(0, maxWidth - 1).join("")}\u2026`;
}
export const HelpPanel = ({ onClose: _onClose, activeTab, maxWidth }) => {
    const theme = useTUITheme();
    const activeTabEntry = activeTab ? TABS.find((t) => t.id === activeTab) : undefined;
    const screenTitle = activeTabEntry ? `${activeTabEntry.label} screen` : "all screens";
    const layout = computeHelpPanelLayout(maxWidth, !theme.ascii);
    const borderProps = layout.showBorder
        ? { borderStyle: "round", borderColor: theme.accent }
        : {};
    const titleText = layout.innerWidth >= 26
        ? `${theme.bannerStart} Keyboard Shortcuts ${theme.bannerEnd}`
        : "Keyboard Shortcuts";
    return (_jsxs(Box, { ...borderProps, paddingX: layout.paddingX, paddingY: 1, flexDirection: "column", width: layout.boxWidth, children: [layout.inlineHeader ? (_jsxs(Box, { justifyContent: "space-between", marginBottom: 1, children: [_jsx(Text, { bold: true, color: theme.accent, children: titleText }), _jsxs(Text, { color: theme.muted, children: ["[", screenTitle, "]"] })] })) : (_jsxs(Box, { flexDirection: "column", marginBottom: 1, children: [_jsx(Box, { width: layout.innerWidth, children: _jsx(Text, { bold: true, color: theme.accent, children: fitHelpLine(titleText, layout.innerWidth, theme.ascii) }) }), _jsx(Box, { width: layout.innerWidth, children: _jsx(Text, { color: theme.muted, children: fitHelpLine(`[${screenTitle}]`, layout.innerWidth, theme.ascii) }) })] })), _jsx(Box, { marginY: 1, flexDirection: "column", children: ["Navigation", "Actions"].map((group) => (_jsxs(Box, { marginTop: group === "Actions" ? 1 : 0, flexDirection: "column", children: [_jsx(Box, { width: layout.innerWidth, children: _jsx(Text, { bold: true, underline: true, color: theme.foreground, children: fitHelpLine(group, layout.innerWidth, theme.ascii) }) }), UI_KEYMAP.filter((shortcut) => shortcut.group === group).map((shortcut) => (_jsx(Box, { width: layout.innerWidth, children: _jsx(Text, { color: theme.foreground, children: fitHelpLine(` ${formatUiKeyNames(shortcut.id, theme.ascii)} ${shortcut.label}`, layout.innerWidth, theme.ascii) }) }, shortcut.id)))] }, group))) }), _jsx(Box, { marginTop: 1, width: layout.innerWidth, justifyContent: layout.innerWidth >= 40 ? "center" : "flex-start", children: layout.innerWidth >= CLOSE_HINT_FULL_TEXT.length ? (_jsxs(Text, { color: theme.muted, dimColor: theme.dimMuted, bold: theme.boldMuted, children: ["Press ", _jsx(Text, { color: theme.accent, children: "[?]" }), " or ", _jsx(Text, { color: theme.accent, children: "[Esc]" }), " ", "or any key to close"] })) : (_jsx(Text, { color: theme.muted, dimColor: theme.dimMuted, bold: theme.boldMuted, children: fitHelpLine(CLOSE_HINT_FULL_TEXT, layout.innerWidth, theme.ascii) })) })] }));
};
