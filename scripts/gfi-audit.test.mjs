// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  auditIssues,
  evaluateAuditGate,
  formatAuditTable,
  hasAcceptanceCriteria,
  hasDifficultyLabel,
  hasFileOrPathMention,
  runGfiAudit,
} from "./gfi-audit.mjs";

const issue = (number, labels, body = "", extra = {}) => ({
  number,
  title: `Issue #${number}`,
  labels: labels.map((name) => ({ name })),
  body,
  ...extra,
});

test("hasFileOrPathMention detects repo paths and filenames while ignoring URLs", () => {
  assert.equal(hasFileOrPathMention("Edit `cli/src/commands/up.ts` to fix the flag."), true);
  assert.equal(hasFileOrPathMention("Update CONTRIBUTING.md with the 5 bullets."), true);
  assert.equal(hasFileOrPathMention("See https://github.com/flisk-sh/flisk-cli/issues/236 only."), false);
  assert.equal(hasFileOrPathMention("General idea with no file pointer at all."), false);
  assert.equal(hasFileOrPathMention("See ./docs/guide.md and ../cli/src/up.ts"), true);
});

test("hasFileOrPathMention stays fast on a long run of dotted path segments", () => {
  const body = ` ${".a/".repeat(5000)}}`;
  const started = Date.now();
  assert.equal(hasFileOrPathMention(body), false);
  assert.ok(Date.now() - started < 1000, "path regex backtracks catastrophically");
});

test("hasAcceptanceCriteria and hasDifficultyLabel detect issue hygiene signals", () => {
  assert.equal(hasAcceptanceCriteria("## Acceptance criteria\n- [ ] works"), true);
  assert.equal(hasAcceptanceCriteria("## Expected\nIt passes."), true);
  assert.equal(hasAcceptanceCriteria("Just a short note."), false);

  assert.equal(hasDifficultyLabel(issue(1, ["good first issue", "difficulty: easy"])), true);
  assert.equal(hasDifficultyLabel(issue(2, ["good first issue", "bug"])), false);
});

test("auditIssues skips PRs and computes metrics matching the #236 table", () => {
  const sample = [
    issue(10, ["good first issue", "bug", "difficulty: easy"], "## Acceptance criteria\nEdit cli/src/foo.ts"),
    issue(9, ["good first issue", "bug"], "No path here, just https://github.com/flisk-sh/flisk-cli/issues/9"),
    issue(8, ["help wanted"], "Not a GFI"),
    issue(7, ["good first issue"], "Pull request should be ignored", { pull_request: { url: "..." } }),
  ];

  const audit = auditIssues(sample);
  assert.equal(audit.openCount, 3);
  assert.equal(audit.gfiCount, 2);
  assert.equal(audit.gfiSharePct, 67);
  assert.equal(audit.bugCount, 2);
  assert.equal(audit.withFileCount, 1);
  assert.equal(audit.withFilePct, 50);
  assert.equal(audit.withAcceptanceCount, 1);
  assert.equal(audit.withDifficultyCount, 1);
  assert.deepEqual(audit.missingFile, [9]);
  assert.deepEqual(audit.missingDifficulty, [9]);

  const table = formatAuditTable([{ repo: "flisk-sh/flisk-cli", label: "flisk-cli", audit }]);
  assert.match(table, /\| Item \| flisk-cli \|/);
  assert.match(table, /\| Open issues \| 3 \|/);
  assert.match(table, /\| With `good first issue` \| 2 \(67%\) \|/);
  assert.match(table, /\| Examples with no file named \| #9 \|/);
});

test("evaluateAuditGate fails when share, difficulty labels, or file pointers fail criteria", () => {
  const failing = auditIssues([
    issue(20, ["good first issue"], "No file mentioned"),
    issue(19, ["bug"], "Other issue"),
  ]);
  const failures = evaluateAuditGate(failing, { maxShare: 25 });
  assert.equal(failures.length, 3);

  const passing = auditIssues([
    issue(20, ["good first issue", "difficulty: easy"], "Update scripts/gfi-audit.sh\n- [ ] tested"),
    issue(19, ["bug"], "Other"),
    issue(18, ["bug"], "Other"),
    issue(17, ["bug"], "Other"),
  ]);
  assert.deepEqual(evaluateAuditGate(passing, { maxShare: 25 }), []);
});

test("runGfiAudit formats multi-repo tables and enforces --check mode", async () => {
  const mockFetch = async (url) => {
    if (url.includes("/repos/flisk-sh/flisk-cli/issues")) {
      return {
        ok: true,
        status: 200,
        json: async () => [
          issue(231, ["good first issue", "bug"], "Missing path"),
          issue(230, ["help wanted"], "Normal issue"),
        ],
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const report = await runGfiAudit(["--repo", "flisk-sh/flisk-cli"], { fetchImpl: mockFetch });
  assert.equal(report.exitCode, 0);
  assert.match(report.stdout, /\| Examples with no file named \| #231 \|/);

  const gated = await runGfiAudit(["--repo", "flisk-sh/flisk-cli", "--check"], { fetchImpl: mockFetch });
  assert.equal(gated.exitCode, 1);
  assert.match(gated.stderr, /lack a difficulty:\* label/);
  assert.match(gated.stderr, /name no file or path/);
});

test("scripts/gfi-audit.sh --help runs cleanly and CONTRIBUTING defines 5 GFI bullets (#236)", () => {
  const shPath = fileURLToPath(new URL("gfi-audit.sh", import.meta.url));
  const res = spawnSync("bash", [shPath, "--help"], { encoding: "utf8" });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Usage: scripts\/gfi-audit\.sh/);

  const contributing = readFileSync(new URL("../.github/CONTRIBUTING.md", import.meta.url), "utf8");
  const match = contributing.match(/### What makes a good first issue\n([\s\S]*?)\n## /);
  assert.ok(match, "CONTRIBUTING.md must contain a 'What makes a good first issue' section");
  const bullets = match[1].split("\n").filter((line) => line.startsWith("- "));
  assert.equal(bullets.length, 5);
});
