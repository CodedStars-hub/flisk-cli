// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT

// The timer fires once an hour (crons in wrangler.toml). GitHub's own schedule can go hours
// without firing, so this Worker starts the runs instead.
// - Every 5 hours (UTC hours 0, 5, 10, 15, 20) it starts the Discord badge bot, which handles
//   new claims and syncs tier and belt roles in the same run.
// - Every hour it starts the Cilytics collect (https://cilytics.flisk.si/), whose hourly
//   schedule in flisk-sh/cilytics went a whole afternoon without one run.
// - Every 6 hours (UTC hours 0, 6, 12, 18) it starts the build of https://badges.flisk.si/, so a badge made
//   public on Flisk Learn appears within about 6 hours. GitHub's schedule there left 6.5 hours between runs in the middle
//   and 21 at worst; it stays as the second chance (flisk-sh/learn ADR 0016).

const WORKFLOW = "https://api.github.com/repos/flisk-sh/flisk-cli/actions/workflows/discord-founding-role.yml/dispatches";

export const BOT_EVERY_HOURS = 5;

export const CILYTICS = "https://api.github.com/repos/flisk-sh/cilytics/actions/workflows/cilytics.yml/dispatches";

export const BADGES = "https://api.github.com/repos/flisk-sh/badges/actions/workflows/badges.yml/dispatches";

const botHour = (scheduledTime) => new Date(scheduledTime).getUTCHours() % BOT_EVERY_HOURS === 0;

async function dispatch(url, token, body, fetchImpl) {
  if (!token) throw new Error("GITHUB_DISPATCH_TOKEN is not set.");
  const response = await fetchImpl(url, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "flisk-discord-bot-trigger",
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}: ${await response.text()}`);
}

// Returns false when this hour is not a bot hour, so callers and tests can tell.
export async function startBot(scheduledTime, token, fetchImpl = fetch) {
  if (!botHour(scheduledTime)) return false;
  await dispatch(WORKFLOW, token, { ref: "main", inputs: { claims_only: "false" } }, fetchImpl);
  return true;
}

export async function startCilytics(token, fetchImpl = fetch) {
  await dispatch(CILYTICS, token, { ref: "main" }, fetchImpl);
}

export const BADGES_EVERY_HOURS = 6;

// Returns false when this hour is not a badges hour, as startBot does.
export async function startBadges(scheduledTime, token, fetchImpl = fetch) {
  if (new Date(scheduledTime).getUTCHours() % BADGES_EVERY_HOURS !== 0) return false;
  await dispatch(BADGES, token, { ref: "main" }, fetchImpl);
  return true;
}

export default {
  scheduled(controller, env, ctx) {
    // Separate promises: one failure never stops the others, and each error shows on its own.
    ctx.waitUntil(startBot(controller.scheduledTime, env.GITHUB_DISPATCH_TOKEN));
    ctx.waitUntil(startCilytics(env.GITHUB_DISPATCH_TOKEN));
    ctx.waitUntil(startBadges(controller.scheduledTime, env.GITHUB_DISPATCH_TOKEN));
  },
};
