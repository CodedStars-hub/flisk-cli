#!/usr/bin/env node
// Writes docs/brief.json: one measured number per brief question (what, who, why, how, where, when).
//   node docs/bench/brief.mjs
// Read from docs/north-star/result.json (the Compose comparison, with its own date), the npm registry and download API,
// this repo's e2e journeys and docs/analytics-30d.json (Flisk Analytics for flisk.sh, copied as returned). Nothing is typed in.
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const day = new Date().toISOString().slice(0, 10);
const get = async (u) => { const r = await fetch(u, { headers: { "user-agent": "flisk-cli-bench" } }); if (!r.ok) throw new Error(`${u} answered ${r.status}`); return r.json(); };
const json = (f) => JSON.parse(readFileSync(join(root, f), "utf8"));
const ns = json("docs/north-star/result.json");
const analytics = json("docs/analytics-30d.json").current;
const npm = await get("https://registry.npmjs.org/@flisk-sh%2Fflisk");
const downloads = await get("https://api.npmjs.org/downloads/point/last-month/@flisk-sh/flisk");
const journeys = readdirSync(join(root, "tests/e2e/journeys")).filter((d) => statSync(join(root, "tests/e2e/journeys", d)).isDirectory()).length;

const out = {
  // the Compose comparison keeps its own date: it is a benchmark of a build, not a number to refresh every day
  what: { value: Math.round((ns.baseline / ns.value) * 100) / 100, unit: "x faster than Docker Compose (warm start)", source: "docs/north-star/result.json", measuredAt: ns.measuredAt.slice(0, 10) },
  who: { value: analytics.visitors, unit: "visitors to flisk.sh, 30 days", source: "docs/analytics-30d.json" },
  why: { value: downloads.downloads, unit: "npm downloads, last 30 days", source: "https://api.npmjs.org/downloads/point/last-month/@flisk-sh/flisk" },
  how: { value: journeys, unit: "end-to-end journeys", source: "docs/bench/brief.mjs" },
  where: { value: Object.keys(npm.versions).length, unit: "versions published on npm", source: "https://registry.npmjs.org/@flisk-sh%2Fflisk" },
  when: { value: analytics.viewsPerVisit, unit: "pageviews per visit on flisk.sh", source: "docs/analytics-30d.json" },
};
for (const v of Object.values(out)) v.measuredAt ??= day;
writeFileSync(join(root, "docs/brief.json"), JSON.stringify(out, null, 2) + "\n");
console.log(JSON.stringify(out, null, 2));
