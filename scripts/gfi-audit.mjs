// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
// Audits open "good first issue" hygiene for a GitHub repository (#236).
// Invoked via scripts/gfi-audit.sh or directly with node scripts/gfi-audit.mjs.
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_REPO = "flisk-sh/flisk-cli";
export const DEFAULT_MAX_SHARE = 25;

const URL_RE = /https?:\/\/\S+/gi;
const REPO_PATH_RE =
  /(?:^|[\s`('"\[])(?:\.?[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+(?:\.[A-Za-z0-9]{1,8}|\/)?(?=$|[\s`)'"\],:;?!])/m;
const KNOWN_FILE_RE =
  /(?:^|[\s`('"\[])(?:(?:[A-Za-z0-9_.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|sh|yml|yaml|toml|py|star|txt|ps1|css|html))|Tiltfile|Dockerfile|Makefile)(?=$|[\s`)'"\],:;?!])/m;
const ACCEPTANCE_RE = /(?:acceptance criteria|^[-*]\s*\[[ xX]\]|^##\s*(?:expected|after)\b)/im;
const DIFFICULTY_LABEL_RE = /^difficulty\s*:/i;

/** Returns lowercase label names for an issue object from the GitHub REST API. */
export function labelNames(issue) {
  return (issue?.labels ?? [])
    .map((label) => (typeof label === "string" ? label : label?.name))
    .filter((name) => typeof name === "string")
    .map((name) => name.trim().toLowerCase());
}

/** True when the issue body mentions a file or repository path (ignoring http/https URLs). */
export function hasFileOrPathMention(body) {
  if (typeof body !== "string" || !body.trim()) return false;
  const withoutUrls = body.replace(URL_RE, " ");
  return REPO_PATH_RE.test(withoutUrls) || KNOWN_FILE_RE.test(withoutUrls);
}

/** True when the issue body includes acceptance criteria, checkboxes, or an Expected/After section. */
export function hasAcceptanceCriteria(body) {
  if (typeof body !== "string" || !body.trim()) return false;
  return ACCEPTANCE_RE.test(body);
}

/** True when the issue carries any difficulty:* label (e.g. difficulty: easy/medium/hard). */
export function hasDifficultyLabel(issue) {
  return labelNames(issue).some((name) => DIFFICULTY_LABEL_RE.test(name));
}

/** Numeric median of a non-empty array, or 0 for an empty array. */
export function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? Math.round((sorted[mid - 1] + sorted[mid]) / 2) : sorted[mid];
}

function pct(part, total) {
  if (!total) return 0;
  return Math.round((part / total) * 100);
}

/** Computes the audit metrics table and per-issue findings from raw GitHub issues. */
export function auditIssues(rawIssues) {
  const openIssues = rawIssues.filter((issue) => issue && !issue.pull_request);
  const gfiIssues = openIssues.filter((issue) => labelNames(issue).includes("good first issue"));

  const items = gfiIssues
    .map((issue) => {
      const labels = labelNames(issue);
      const body = issue.body ?? "";
      return {
        number: issue.number,
        title: issue.title ?? "",
        isBug: labels.includes("bug"),
        hasFile: hasFileOrPathMention(body),
        hasAcceptance: hasAcceptanceCriteria(body),
        hasDifficulty: hasDifficultyLabel(issue),
        bodyLength: body.length,
        labels,
      };
    })
    .sort((a, b) => b.number - a.number);

  const openCount = openIssues.length;
  const gfiCount = items.length;
  const bugCount = items.filter((item) => item.isBug).length;
  const withFileCount = items.filter((item) => item.hasFile).length;
  const withAcceptanceCount = items.filter((item) => item.hasAcceptance).length;
  const withDifficultyCount = items.filter((item) => item.hasDifficulty).length;
  const medianBodyChars = median(items.map((item) => item.bodyLength));
  const missingFile = items.filter((item) => !item.hasFile).map((item) => item.number);
  const missingDifficulty = items.filter((item) => !item.hasDifficulty).map((item) => item.number);

  return {
    openCount,
    gfiCount,
    gfiSharePct: pct(gfiCount, openCount),
    bugCount,
    withFileCount,
    withFilePct: pct(withFileCount, gfiCount),
    withAcceptanceCount,
    withAcceptancePct: pct(withAcceptanceCount, gfiCount),
    withDifficultyCount,
    withDifficultyPct: pct(withDifficultyCount, gfiCount),
    medianBodyChars,
    missingFile,
    missingDifficulty,
    items,
  };
}

function formatNumber(n) {
  return Number(n).toLocaleString("en-US");
}

function formatExamples(numbers, limit = 6) {
  if (!numbers.length) return "none";
  const shown = numbers.slice(0, limit).map((n) => `#${n}`);
  return shown.join(", ");
}

/** Formats one or more repo audit results into the markdown summary table from #236. */
export function formatAuditTable(reports) {
  const headers = ["Item", ...reports.map((report) => report.label)];
  const sep = headers.map(() => "---");
  const rows = [
    ["Open issues", ...reports.map((r) => formatNumber(r.audit.openCount))],
    [
      "With `good first issue`",
      ...reports.map((r) => `${formatNumber(r.audit.gfiCount)} (${r.audit.gfiSharePct}%)`),
    ],
    ["...that are bugs", ...reports.map((r) => formatNumber(r.audit.bugCount))],
    [
      "...that name a file or path in the body",
      ...reports.map((r) => `${formatNumber(r.audit.withFileCount)} (${r.audit.withFilePct}%)`),
    ],
    [
      "...that have acceptance criteria",
      ...reports.map(
        (r) => `${formatNumber(r.audit.withAcceptanceCount)} (${r.audit.withAcceptancePct}%)`,
      ),
    ],
    [
      "...with a difficulty label",
      ...reports.map(
        (r) => `${formatNumber(r.audit.withDifficultyCount)} (${r.audit.withDifficultyPct}%)`,
      ),
    ],
    [
      "Median body length of those issues",
      ...reports.map((r) => `${formatNumber(r.audit.medianBodyChars)} chars`),
    ],
    [
      "Examples with no file named",
      ...reports.map((r) => formatExamples(r.audit.missingFile)),
    ],
  ];

  return [headers, sep, ...rows].map((cells) => `| ${cells.join(" | ")} |`).join("\n");
}

/** Formats per-issue audit details for maintainers cleaning up good first issues. */
export function formatAuditDetails(report) {
  const lines = [`\n### ${report.repo} — good first issue breakdown (${report.audit.gfiCount})`];
  if (!report.audit.items.length) {
    lines.push("No open issues carry `good first issue`.");
    return lines.join("\n");
  }
  lines.push("| Issue | File/path | Difficulty | Acceptance | Bug | Title |");
  lines.push("| --- | --- | --- | --- | --- | --- |");
  for (const item of report.audit.items) {
    const yesNo = (ok) => (ok ? "yes" : "no");
    const safeTitle = item.title.replaceAll("|", "\\|");
    lines.push(
      `| #${item.number} | ${yesNo(item.hasFile)} | ${yesNo(item.hasDifficulty)} | ${yesNo(item.hasAcceptance)} | ${yesNo(item.isBug)} | ${safeTitle} |`,
    );
  }
  return lines.join("\n");
}

/** Evaluates --check gate thresholds against an audit result. */
export function evaluateAuditGate(audit, { maxShare = DEFAULT_MAX_SHARE } = {}) {
  const failures = [];
  if (audit.gfiSharePct > maxShare) {
    failures.push(
      `good first issue share is ${audit.gfiSharePct}% (${audit.gfiCount}/${audit.openCount}), exceeding --max-share ${maxShare}%`,
    );
  }
  if (audit.missingDifficulty.length > 0) {
    failures.push(
      `${audit.missingDifficulty.length} good first issue(s) lack a difficulty:* label: ${formatExamples(audit.missingDifficulty, 10)}`,
    );
  }
  if (audit.missingFile.length > 0) {
    failures.push(
      `${audit.missingFile.length} good first issue(s) name no file or path: ${formatExamples(audit.missingFile, 10)}`,
    );
  }
  return failures;
}

export async function fetchOpenIssues(repo, { fetchImpl = fetch, token } = {}) {
  const headers = {
    accept: "application/vnd.github+json",
    "user-agent": "flisk-cli-gfi-audit",
  };
  if (token) headers.authorization = `Bearer ${token}`;

  const all = [];
  for (let page = 1; page <= 20; page += 1) {
    const url = `https://api.github.com/repos/${repo}/issues?state=open&per_page=100&page=${page}`;
    const response = await fetchImpl(url, {
      headers,
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      throw new Error(`GitHub API returned ${response.status} listing issues for ${repo}`);
    }
    const batch = await response.json();
    if (!Array.isArray(batch) || batch.length === 0) break;
    all.push(...batch);
    if (batch.length < 100) break;
  }
  return all;
}

export function parseArgs(argv) {
  const repos = [];
  let json = false;
  let details = false;
  let check = false;
  let maxShare = DEFAULT_MAX_SHARE;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--repo") repos.push(argv[++i]);
    else if (arg === "--json") json = true;
    else if (arg === "--details") details = true;
    else if (arg === "--check") check = true;
    else if (arg === "--max-share") maxShare = Number(argv[++i]);
    else if (arg === "-h" || arg === "--help") {
      return { help: true };
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!Number.isFinite(maxShare) || maxShare < 0 || maxShare > 100) {
    throw new Error("--max-share must be a number between 0 and 100");
  }
  return {
    help: false,
    repos: repos.length ? repos : [DEFAULT_REPO],
    json,
    details,
    check,
    maxShare,
  };
}

export async function runGfiAudit(argv, deps = {}) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    return { exitCode: 2, stdout: "", stderr: `gfi-audit: ${err.message}` };
  }
  if (opts.help) {
    return {
      exitCode: 0,
      stdout:
        "Usage: scripts/gfi-audit.sh [--repo owner/name]... [--details] [--json] [--check] [--max-share 25]",
      stderr: "",
    };
  }

  const token = deps.token ?? process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  const fetchOpts = { fetchImpl: deps.fetchImpl ?? fetch, token };
  const reports = [];
  for (const repo of opts.repos) {
    const issues = await fetchOpenIssues(repo, fetchOpts);
    const label = repo.includes("/") ? repo.split("/")[1] : repo;
    reports.push({ repo, label, audit: auditIssues(issues) });
  }

  const failures = opts.check
    ? reports.flatMap((r) =>
        evaluateAuditGate(r.audit, { maxShare: opts.maxShare }).map((msg) => `${r.repo}: ${msg}`),
      )
    : [];

  let stdout;
  if (opts.json) {
    stdout = JSON.stringify({ reports, failures }, null, 2);
  } else {
    const parts = [formatAuditTable(reports)];
    if (opts.details) {
      for (const report of reports) parts.push(formatAuditDetails(report));
    }
    stdout = parts.join("\n");
  }

  return {
    exitCode: failures.length ? 1 : 0,
    stdout,
    stderr: failures.map((msg) => `gfi-audit: ${msg}`).join("\n"),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runGfiAudit(process.argv.slice(2))
    .then(({ exitCode, stdout, stderr }) => {
      if (stdout) console.log(stdout);
      if (stderr) console.error(stderr);
      process.exitCode = exitCode;
    })
    .catch((err) => {
      console.error(`gfi-audit: ${String(err.message).replaceAll(/[\r\n]+/g, " ")}`);
      process.exitCode = 1;
    });
}
