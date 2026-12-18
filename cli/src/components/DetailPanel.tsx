// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { Box, Text } from "ink";
import type React from "react";
import type { DetailPanelProps } from "../types/index.js";
import { formatAge } from "../utils/agent-format.js";
import type { AgentOverview } from "../utils/agent-sessions.js";
import { formatDate, getStatusColor, getStatusIcon } from "../utils/formatting.js";
import { getTUIStatusColor, getTUIStatusIcon, useTUITheme } from "./ui-theme.js";

const MAX_LISTED_SESSIONS = 5;
const PANEL_WIDTH = 40;
const TREE_BRANCH_WIDTH = 3;

/** Branch glyph before each stack resource row in ASCII or Unicode mode. */
export function treeBranch(ascii: boolean, isLast: boolean): string {
  if (ascii) return isLast ? "L- " : "|- ";
  return isLast ? "\u2514\u2500 " : "\u251C\u2500 ";
}

/** Fit a detail panel string within `maxWidth` columns using ASCII `...` or Unicode `…`. */
export function fitDetailText(text: string, maxWidth: number, ascii: boolean): string {
  const limit = Math.max(1, Math.floor(maxWidth));
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  if (ascii) {
    if (limit <= 3) return chars.slice(0, limit).join("");
    return `${chars.slice(0, limit - 3).join("")}...`;
  }
  if (limit <= 1) return chars.slice(0, limit).join("");
  return `${chars.slice(0, limit - 1).join("")}\u2026`;
}

/** Format the decorated panel heading so the frame stays on a single line within `innerWidth`. */
export function formatDetailTitle(name: string, innerWidth: number, ascii: boolean): string {
  const prefix = ascii ? "--- " : "\u250C\u2500 ";
  const suffix = ascii ? " ---" : " \u2500\u2510";
  const labelBudget = Math.max(
    1,
    innerWidth - Array.from(prefix).length - Array.from(suffix).length,
  );
  return `${prefix}${fitDetailText(name.toUpperCase(), labelBudget, ascii)}${suffix}`;
}

interface DetailFieldRowProps {
  label: string;
  value: string;
  innerWidth: number;
  color?: string;
  bold?: boolean;
}

const DetailFieldRow: React.FC<DetailFieldRowProps> = ({
  label,
  value,
  innerWidth,
  color,
  bold,
}) => {
  const theme = useTUITheme();
  const prefix = `${label}: `;
  const valueBudget = Math.max(1, innerWidth - Array.from(prefix).length);
  return (
    <Box width={innerWidth}>
      <Text color={theme.muted}>{prefix}</Text>
      <Text color={color ?? theme.foreground} bold={bold}>
        {fitDetailText(value, valueBudget, theme.ascii)}
      </Text>
    </Box>
  );
};

/** Readiness, session count, last activity and the newest sessions of an agent; `null` while the first poll is pending. */
const AgentSection: React.FC<{ agent: AgentOverview | null; innerWidth: number }> = ({
  agent,
  innerWidth,
}) => {
  const theme = useTUITheme();
  const row = (label: string, value: string, color: typeof theme.foreground = theme.foreground) => (
    <DetailFieldRow label={label} value={value} innerWidth={innerWidth} color={color} />
  );
  let body: React.ReactNode;
  if (agent === null) {
    body = row("Agent", "checking...", theme.muted);
  } else if (agent.state === "not-running") {
    body = row("Agent", "not running", theme.warning);
  } else {
    const { sessions } = agent;
    const newest = sessions?.sessions[0]?.lastActivity ?? null;
    body = (
      <>
        {row("Ready", agent.ready ? "yes" : "no", agent.ready ? theme.success : theme.warning)}
        {sessions ? (
          <>
            {row("Sessions", String(sessions.total))}
            {row("Last activity", formatAge(newest))}
            {sessions.sessions.slice(0, MAX_LISTED_SESSIONS).map((s) => {
              const idText = s.sessionId.slice(0, 18);
              const metaText = ` ${formatAge(s.lastActivity)} ${s.status}`;
              const metaBudget = Math.max(1, innerWidth - Array.from(idText).length);
              return (
                <Box key={s.sessionId} width={innerWidth}>
                  <Text color={theme.foreground}>{idText}</Text>
                  <Text color={theme.muted}>
                    {fitDetailText(metaText, metaBudget, theme.ascii)}
                  </Text>
                </Box>
              );
            })}
            {sessions.total > MAX_LISTED_SESSIONS && (
              <Text color={theme.muted}>... {sessions.total - MAX_LISTED_SESSIONS} more</Text>
            )}
          </>
        ) : (
          row("Sessions", "not available (agent has no /sessions)", theme.muted)
        )}
      </>
    );
  }
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text color={theme.muted} underline>
        Agent
      </Text>
      {body}
    </Box>
  );
};

export const DetailPanel: React.FC<DetailPanelProps> = ({
  stack,
  service,
  stackMetadata,
  agent,
  visible,
}) => {
  const theme = useTUITheme();
  if (!visible) {
    return <Box width={0} />;
  }

  const innerWidth = PANEL_WIDTH - (theme.ascii ? 2 : 4);

  if (service) {
    const title = formatDetailTitle(service.name, innerWidth, theme.ascii);
    return (
      <Box
        width={PANEL_WIDTH}
        flexDirection="column"
        borderStyle={theme.ascii ? undefined : "single"}
        borderColor={theme.border}
        paddingX={1}
        paddingY={1}
      >
        <Box marginBottom={1} justifyContent="center">
          <Text color={theme.accent} bold>
            {title}
          </Text>
        </Box>

        <Box flexDirection="column" marginY={1}>
          <DetailFieldRow label="Name" value={service.name} innerWidth={innerWidth} />
          <DetailFieldRow
            label="Stack"
            value={service.stack || "unknown"}
            innerWidth={innerWidth}
          />
          <DetailFieldRow
            label="Type"
            value={(service.stack || "") === "platform" ? "PLATFORM" : "PRODUCT"}
            innerWidth={innerWidth}
            color={theme.warning}
            bold={theme.highContrast}
          />
        </Box>

        {agent !== undefined && <AgentSection agent={agent} innerWidth={innerWidth} />}

        <Box marginTop={2}>
          <Text color={theme.muted} dimColor={theme.dimMuted} bold={theme.boldMuted}>
            Press <Text color={theme.accent}>[Esc]</Text> to close
          </Text>
        </Box>
      </Box>
    );
  }

  if (stack && stackMetadata) {
    const statusColor = getTUIStatusColor(theme, getStatusColor(stackMetadata.overallStatus));
    const statusIcon = getTUIStatusIcon(
      theme,
      getStatusIcon(stackMetadata.overallStatus),
      getStatusColor(stackMetadata.overallStatus),
    );
    const title = formatDetailTitle(stack.name, innerWidth, theme.ascii);

    return (
      <Box
        width={PANEL_WIDTH}
        flexDirection="column"
        borderStyle={theme.ascii ? undefined : "single"}
        borderColor={theme.border}
        paddingX={1}
        paddingY={1}
      >
        <Box marginBottom={1} justifyContent="center">
          <Text color={theme.accent} bold>
            {title}
          </Text>
        </Box>

        <Box
          borderStyle={theme.ascii ? undefined : "single"}
          borderColor={statusColor}
          paddingX={1}
          paddingY={1}
          marginY={1}
          justifyContent="center"
        >
          <Text color={statusColor} bold>
            {statusIcon} {stackMetadata.overallStatus.toUpperCase()}
          </Text>
        </Box>

        <Box flexDirection="column" marginY={1}>
          <DetailFieldRow
            label="Created"
            value={formatDate(stackMetadata.createdAt)}
            innerWidth={innerWidth}
          />
          <DetailFieldRow
            label="Resources"
            value={String(stackMetadata.resourceCount)}
            innerWidth={innerWidth}
            color={theme.accent}
            bold={theme.highContrast}
          />
        </Box>

        <Box marginTop={1} marginBottom={1}>
          <Text color={theme.muted} underline>
            Resources
          </Text>
        </Box>

        <Box flexDirection="column">
          {stack.resources.map((svc: { name: string }, index: number) => (
            <Box key={svc.name} width={innerWidth}>
              <Text color={theme.muted}>
                {treeBranch(theme.ascii, index === stack.resources.length - 1)}
              </Text>
              <Text color={theme.foreground}>
                {fitDetailText(svc.name, Math.max(1, innerWidth - TREE_BRANCH_WIDTH), theme.ascii)}
              </Text>
            </Box>
          ))}
        </Box>

        <Box marginTop={2}>
          <Text color={theme.muted} dimColor={theme.dimMuted} bold={theme.boldMuted}>
            Press <Text color={theme.accent}>[Esc]</Text> to close
          </Text>
        </Box>
      </Box>
    );
  }

  return (
    <Box
      width={PANEL_WIDTH}
      borderStyle={theme.ascii ? undefined : "single"}
      borderColor={theme.border}
      paddingX={2}
      paddingY={2}
      flexDirection="column"
    >
      <Box marginBottom={1} justifyContent="center">
        <Text color={theme.muted} dimColor={theme.dimMuted} bold={theme.boldMuted}>
          Select a stack or service
        </Text>
      </Box>
      <Box justifyContent="center">
        <Text color={theme.muted} dimColor={theme.dimMuted} bold={theme.boldMuted}>
          to view details
        </Text>
      </Box>
    </Box>
  );
};
