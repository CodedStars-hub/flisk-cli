import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { Box, Text } from "ink";
import { getTabBarDensity, getTerminalRuleWidth } from "../utils/terminal-layout.js";
import { TABS } from "../utils/ui-keymap.js";
import { useTUITheme } from "./ui-theme.js";
export { TABS };
const COMPACT_MIN_WIDTH = 52;
const NARROW_MIN_WIDTH = 28;
const MINIMAL_ALL_MIN_WIDTH = 20;
const MINIMAL_ALL_PADDED_MIN_WIDTH = 22;
const DEFAULT_NON_FINITE_WIDTH = 80;
/**
 * Compute responsive layout parameters for {@link TabBar}.
 * Preserves legacy fixed-width behavior when `terminalWidth` is omitted, and
 * degrades cleanly below 52 columns so tabs never collide or wrap vertically.
 */
export function computeTabBarLayout(terminalWidth, compact) {
    if (terminalWidth === undefined) {
        const ruleWidth = compact ? 60 : 80;
        return {
            mode: "wide",
            availableWidth: ruleWidth,
            ruleWidth,
            outerPaddingX: 1,
            innerPaddingX: 1,
            showDividers: true,
        };
    }
    const normalizedWidth = Number.isFinite(terminalWidth)
        ? Math.floor(terminalWidth)
        : DEFAULT_NON_FINITE_WIDTH;
    const availableWidth = Math.max(1, normalizedWidth);
    const ruleWidth = getTerminalRuleWidth(normalizedWidth);
    const showDividers = ruleWidth > 0;
    const density = getTabBarDensity(normalizedWidth);
    if (density === "wide") {
        return {
            mode: "wide",
            availableWidth,
            ruleWidth,
            outerPaddingX: 1,
            innerPaddingX: 1,
            showDividers,
        };
    }
    if (density === "standard") {
        return {
            mode: "standard",
            availableWidth,
            ruleWidth,
            outerPaddingX: 1,
            innerPaddingX: 1,
            showDividers,
        };
    }
    if (availableWidth >= COMPACT_MIN_WIDTH) {
        return {
            mode: "compact",
            availableWidth,
            ruleWidth,
            outerPaddingX: 1,
            innerPaddingX: 1,
            showDividers,
        };
    }
    if (availableWidth >= NARROW_MIN_WIDTH) {
        return {
            mode: "narrow",
            availableWidth,
            ruleWidth,
            outerPaddingX: 1,
            innerPaddingX: 0,
            showDividers,
        };
    }
    if (availableWidth >= MINIMAL_ALL_MIN_WIDTH) {
        return {
            mode: "minimal-all",
            availableWidth,
            ruleWidth,
            outerPaddingX: availableWidth >= MINIMAL_ALL_PADDED_MIN_WIDTH ? 1 : 0,
            innerPaddingX: 0,
            showDividers,
        };
    }
    return {
        mode: "minimal-active",
        availableWidth,
        ruleWidth,
        outerPaddingX: 0,
        innerPaddingX: 0,
        showDividers,
    };
}
function formatMinimalActiveTab(tab, maxWidth, ascii) {
    const marker = ascii ? ">" : "\u25B8";
    const shortLabel = tab.label.slice(0, 4);
    const candidates = [
        `${marker} [${tab.shortcut}] ${tab.label}`,
        `${marker} [${tab.shortcut}] ${shortLabel}`,
        `[${tab.shortcut}] ${shortLabel}`,
        `${marker}[${tab.shortcut}]`,
        `[${tab.shortcut}]`,
        tab.shortcut,
    ];
    return (candidates.find((candidate) => Array.from(candidate).length <= maxWidth) ??
        tab.shortcut.slice(0, Math.max(1, maxWidth)));
}
function TabItem({ tab, label, isActive, mode, wide, selectedBorderProps, theme, }) {
    if (mode === "narrow") {
        const marker = theme.ascii ? ">" : "\u25B8";
        const text = isActive ? `${marker} [${tab.shortcut}] ${label}` : `[${tab.shortcut}]`;
        return (_jsx(Text, { color: isActive ? theme.selectedForeground : theme.muted, bold: isActive || theme.highContrast, backgroundColor: isActive ? theme.selectedBackground : undefined, children: text }));
    }
    if (mode === "minimal-all") {
        const marker = theme.ascii ? ">" : "\u25B8";
        const text = isActive ? `${marker}[${tab.shortcut}]` : `[${tab.shortcut}]`;
        return (_jsx(Text, { color: isActive ? theme.selectedForeground : theme.muted, bold: isActive || theme.highContrast, backgroundColor: isActive ? theme.selectedBackground : undefined, children: text }));
    }
    if (mode === "compact") {
        return (_jsxs(Text, { color: isActive ? theme.selectedForeground : theme.muted, bold: isActive || theme.highContrast, backgroundColor: isActive ? theme.selectedBackground : undefined, children: [isActive ? `${theme.selectionMarker} ` : "", "[", tab.shortcut, "] ", label] }));
    }
    if (isActive) {
        return (_jsx(Box, { ...selectedBorderProps, paddingX: wide ? 1 : 0, backgroundColor: theme.selectedBackground, children: _jsxs(Text, { children: [wide && _jsx(Text, { color: theme.selectedForeground, children: theme.bannerStart }), _jsxs(Text, { color: theme.selectedForeground, bold: true, children: [" ", "[", tab.shortcut, "] ", label, " "] }), wide && _jsx(Text, { color: theme.selectedForeground, children: theme.bannerEnd })] }) }));
    }
    return (_jsx(Box, { paddingX: wide ? 1 : 0, children: _jsxs(Text, { color: theme.muted, dimColor: theme.dimMuted, bold: theme.boldMuted, children: ["[", tab.shortcut, "] ", label] }) }));
}
export const TabBar = ({ activeTab, compact = false, terminalWidth }) => {
    const theme = useTUITheme();
    const responsive = terminalWidth !== undefined;
    const layout = computeTabBarLayout(terminalWidth, compact);
    const wide = !responsive || layout.mode === "wide";
    const divider = (theme.ascii ? "-" : "\u2500").repeat(layout.ruleWidth);
    const selectedBorderProps = theme.ascii
        ? {}
        : { borderStyle: "single", borderColor: theme.accent };
    const activeEntry = TABS.find((tab) => tab.id === activeTab) ?? TABS[0];
    return (_jsxs(Box, { flexDirection: "column", paddingX: layout.outerPaddingX, width: responsive ? layout.availableWidth : undefined, children: [layout.showDividers && (_jsx(Box, { marginBottom: 1, children: _jsx(Text, { color: theme.muted, dimColor: theme.dimMuted, bold: theme.boldMuted, children: divider }) })), layout.mode === "minimal-active" && activeEntry ? (_jsx(Box, { width: layout.availableWidth, children: _jsx(Text, { color: theme.selectedForeground, bold: true, backgroundColor: theme.selectedBackground, wrap: theme.ascii ? undefined : "truncate-end", children: formatMinimalActiveTab(activeEntry, layout.availableWidth, theme.ascii) }) })) : (_jsx(Box, { flexDirection: "row", justifyContent: "space-between", paddingX: layout.innerPaddingX, children: TABS.map((tab) => {
                    const isActive = activeTab === tab.id;
                    const label = layout.mode === "compact" ||
                        layout.mode === "narrow" ||
                        (!responsive && compact && !isActive)
                        ? tab.label.slice(0, 4)
                        : tab.label;
                    return (_jsx(Box, { children: _jsx(TabItem, { tab: tab, label: label, isActive: isActive, mode: layout.mode, wide: wide, selectedBorderProps: selectedBorderProps, theme: theme }) }, tab.id));
                }) })), layout.showDividers && (_jsx(Box, { marginTop: 1, children: _jsx(Text, { color: theme.muted, dimColor: theme.dimMuted, bold: theme.boldMuted, children: divider }) }))] }));
};
