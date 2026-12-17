import { Fragment as _Fragment, jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { Box, Text } from "ink";
import { formatAge } from "../utils/agent-format.js";
import { formatDate, getStatusColor, getStatusIcon } from "../utils/formatting.js";
import { getTUIStatusColor, getTUIStatusIcon, useTUITheme } from "./ui-theme.js";
const MAX_LISTED_SESSIONS = 5;
const PANEL_WIDTH = 40;
const TREE_BRANCH_WIDTH = 3;
/** Branch glyph before each stack resource row in ASCII or Unicode mode. */
export function treeBranch(ascii, isLast) {
    if (ascii)
        return isLast ? "L- " : "|- ";
    return isLast ? "\u2514\u2500 " : "\u251C\u2500 ";
}
/** Fit a detail panel string within `maxWidth` columns using ASCII `...` or Unicode `…`. */
export function fitDetailText(text, maxWidth, ascii) {
    const limit = Math.max(1, Math.floor(maxWidth));
    const chars = Array.from(text);
    if (chars.length <= limit)
        return text;
    if (ascii) {
        if (limit <= 3)
            return chars.slice(0, limit).join("");
        return `${chars.slice(0, limit - 3).join("")}...`;
    }
    if (limit <= 1)
        return chars.slice(0, limit).join("");
    return `${chars.slice(0, limit - 1).join("")}\u2026`;
}
/** Format the decorated panel heading so the frame stays on a single line within `innerWidth`. */
export function formatDetailTitle(name, innerWidth, ascii) {
    const prefix = ascii ? "--- " : "\u250C\u2500 ";
    const suffix = ascii ? " ---" : " \u2500\u2510";
    const labelBudget = Math.max(1, innerWidth - Array.from(prefix).length - Array.from(suffix).length);
    return `${prefix}${fitDetailText(name.toUpperCase(), labelBudget, ascii)}${suffix}`;
}
const DetailFieldRow = ({ label, value, innerWidth, color, bold, }) => {
    const theme = useTUITheme();
    const prefix = `${label}: `;
    const valueBudget = Math.max(1, innerWidth - Array.from(prefix).length);
    return (_jsxs(Box, { width: innerWidth, children: [_jsx(Text, { color: theme.muted, children: prefix }), _jsx(Text, { color: color ?? theme.foreground, bold: bold, children: fitDetailText(value, valueBudget, theme.ascii) })] }));
};
/** Readiness, session count, last activity and the newest sessions of an agent; `null` while the first poll is pending. */
const AgentSection = ({ agent, innerWidth, }) => {
    const theme = useTUITheme();
    const row = (label, value, color = theme.foreground) => (_jsx(DetailFieldRow, { label: label, value: value, innerWidth: innerWidth, color: color }));
    let body;
    if (agent === null) {
        body = row("Agent", "checking...", theme.muted);
    }
    else if (agent.state === "not-running") {
        body = row("Agent", "not running", theme.warning);
    }
    else {
        const { sessions } = agent;
        const newest = sessions?.sessions[0]?.lastActivity ?? null;
        body = (_jsxs(_Fragment, { children: [row("Ready", agent.ready ? "yes" : "no", agent.ready ? theme.success : theme.warning), sessions ? (_jsxs(_Fragment, { children: [row("Sessions", String(sessions.total)), row("Last activity", formatAge(newest)), sessions.sessions.slice(0, MAX_LISTED_SESSIONS).map((s) => {
                            const idText = s.sessionId.slice(0, 18);
                            const metaText = ` ${formatAge(s.lastActivity)} ${s.status}`;
                            const metaBudget = Math.max(1, innerWidth - Array.from(idText).length);
                            return (_jsxs(Box, { width: innerWidth, children: [_jsx(Text, { color: theme.foreground, children: idText }), _jsx(Text, { color: theme.muted, children: fitDetailText(metaText, metaBudget, theme.ascii) })] }, s.sessionId));
                        }), sessions.total > MAX_LISTED_SESSIONS && (_jsxs(Text, { color: theme.muted, children: ["... ", sessions.total - MAX_LISTED_SESSIONS, " more"] }))] })) : (row("Sessions", "not available (agent has no /sessions)", theme.muted))] }));
    }
    return (_jsxs(Box, { flexDirection: "column", marginTop: 1, children: [_jsx(Text, { color: theme.muted, underline: true, children: "Agent" }), body] }));
};
export const DetailPanel = ({ stack, service, stackMetadata, agent, visible, }) => {
    const theme = useTUITheme();
    if (!visible) {
        return _jsx(Box, { width: 0 });
    }
    const innerWidth = PANEL_WIDTH - (theme.ascii ? 2 : 4);
    if (service) {
        const title = formatDetailTitle(service.name, innerWidth, theme.ascii);
        return (_jsxs(Box, { width: PANEL_WIDTH, flexDirection: "column", borderStyle: theme.ascii ? undefined : "single", borderColor: theme.border, paddingX: 1, paddingY: 1, children: [_jsx(Box, { marginBottom: 1, justifyContent: "center", children: _jsx(Text, { color: theme.accent, bold: true, children: title }) }), _jsxs(Box, { flexDirection: "column", marginY: 1, children: [_jsx(DetailFieldRow, { label: "Name", value: service.name, innerWidth: innerWidth }), _jsx(DetailFieldRow, { label: "Stack", value: service.stack || "unknown", innerWidth: innerWidth }), _jsx(DetailFieldRow, { label: "Type", value: (service.stack || "") === "platform" ? "PLATFORM" : "PRODUCT", innerWidth: innerWidth, color: theme.warning, bold: theme.highContrast })] }), agent !== undefined && _jsx(AgentSection, { agent: agent, innerWidth: innerWidth }), _jsx(Box, { marginTop: 2, children: _jsxs(Text, { color: theme.muted, dimColor: theme.dimMuted, bold: theme.boldMuted, children: ["Press ", _jsx(Text, { color: theme.accent, children: "[Esc]" }), " to close"] }) })] }));
    }
    if (stack && stackMetadata) {
        const statusColor = getTUIStatusColor(theme, getStatusColor(stackMetadata.overallStatus));
        const statusIcon = getTUIStatusIcon(theme, getStatusIcon(stackMetadata.overallStatus), getStatusColor(stackMetadata.overallStatus));
        const title = formatDetailTitle(stack.name, innerWidth, theme.ascii);
        return (_jsxs(Box, { width: PANEL_WIDTH, flexDirection: "column", borderStyle: theme.ascii ? undefined : "single", borderColor: theme.border, paddingX: 1, paddingY: 1, children: [_jsx(Box, { marginBottom: 1, justifyContent: "center", children: _jsx(Text, { color: theme.accent, bold: true, children: title }) }), _jsx(Box, { borderStyle: theme.ascii ? undefined : "single", borderColor: statusColor, paddingX: 1, paddingY: 1, marginY: 1, justifyContent: "center", children: _jsxs(Text, { color: statusColor, bold: true, children: [statusIcon, " ", stackMetadata.overallStatus.toUpperCase()] }) }), _jsxs(Box, { flexDirection: "column", marginY: 1, children: [_jsx(DetailFieldRow, { label: "Created", value: formatDate(stackMetadata.createdAt), innerWidth: innerWidth }), _jsx(DetailFieldRow, { label: "Resources", value: String(stackMetadata.resourceCount), innerWidth: innerWidth, color: theme.accent, bold: theme.highContrast })] }), _jsx(Box, { marginTop: 1, marginBottom: 1, children: _jsx(Text, { color: theme.muted, underline: true, children: "Resources" }) }), _jsx(Box, { flexDirection: "column", children: stack.resources.map((svc, index) => (_jsxs(Box, { width: innerWidth, children: [_jsx(Text, { color: theme.muted, children: treeBranch(theme.ascii, index === stack.resources.length - 1) }), _jsx(Text, { color: theme.foreground, children: fitDetailText(svc.name, Math.max(1, innerWidth - TREE_BRANCH_WIDTH), theme.ascii) })] }, svc.name))) }), _jsx(Box, { marginTop: 2, children: _jsxs(Text, { color: theme.muted, dimColor: theme.dimMuted, bold: theme.boldMuted, children: ["Press ", _jsx(Text, { color: theme.accent, children: "[Esc]" }), " to close"] }) })] }));
    }
    return (_jsxs(Box, { width: PANEL_WIDTH, borderStyle: theme.ascii ? undefined : "single", borderColor: theme.border, paddingX: 2, paddingY: 2, flexDirection: "column", children: [_jsx(Box, { marginBottom: 1, justifyContent: "center", children: _jsx(Text, { color: theme.muted, dimColor: theme.dimMuted, bold: theme.boldMuted, children: "Select a stack or service" }) }), _jsx(Box, { justifyContent: "center", children: _jsx(Text, { color: theme.muted, dimColor: theme.dimMuted, bold: theme.boldMuted, children: "to view details" }) })] }));
};
