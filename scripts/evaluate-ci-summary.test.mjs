// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { evaluateCiSummary } from "./evaluate-ci-summary.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function makeNeeds(overrides = {}, docsOnly = "false") {
	return {
		changes: { result: "success", outputs: { docs_only: docsOnly } },
		lint: { result: "success" },
		"quick-checks": { result: "success" },
		"repo-scripts": { result: "success" },
		test: { result: "success" },
		package: { result: "success" },
		"package-smoke": { result: "success" },
		"dependency-review": { result: "skipped" },
		"workflow-audit": { result: "skipped" },
		...overrides,
	};
}

describe("evaluateCiSummary (#467)", () => {
	it("passes on a normal code PR or merge_group when required checks succeed and conditional checks skip", () => {
		const res = evaluateCiSummary(makeNeeds());
		assert.equal(res.ok, true);
		assert.deepEqual(res.reasons, []);
		assert.match(res.markdown, /\| test \| ✅ Passed \|/);
		assert.match(res.markdown, /\| workflow-audit \| ⏭️ Skipped \|/);
	});

	it("passes on a docs-only PR when changes and quick-checks succeed and code jobs skip", () => {
		const res = evaluateCiSummary(
			makeNeeds(
				{
					lint: { result: "skipped" },
					"repo-scripts": { result: "skipped" },
					test: { result: "skipped" },
					package: { result: "skipped" },
					"package-smoke": { result: "skipped" },
				},
				"true",
			),
		);
		assert.equal(res.ok, true);
		assert.deepEqual(res.reasons, []);
	});

	it("fails when test is skipped on a non-docs-only PR (no false green)", () => {
		const res = evaluateCiSummary(makeNeeds({ test: { result: "skipped" } }));
		assert.equal(res.ok, false);
		assert.ok(res.reasons.some((r) => r.includes('"test"') && r.includes("skipped")));
	});

	it("fails when test fails or is cancelled", () => {
		const failed = evaluateCiSummary(makeNeeds({ test: { result: "failure" } }));
		assert.equal(failed.ok, false);
		assert.ok(failed.reasons.some((r) => r.includes('"test"') && r.includes("failure")));

		const cancelled = evaluateCiSummary(makeNeeds({ test: { result: "cancelled" } }));
		assert.equal(cancelled.ok, false);
		assert.ok(cancelled.reasons.some((r) => r.includes('"test"') && r.includes("cancelled")));
	});

	it("fails when changes fails and every downstream job is skipped", () => {
		const res = evaluateCiSummary({
			changes: { result: "failure", outputs: {} },
			lint: { result: "skipped" },
			"quick-checks": { result: "skipped" },
			"repo-scripts": { result: "skipped" },
			test: { result: "skipped" },
			package: { result: "skipped" },
			"package-smoke": { result: "skipped" },
			"dependency-review": { result: "skipped" },
			"workflow-audit": { result: "skipped" },
		});
		assert.equal(res.ok, false);
		assert.ok(res.reasons.some((r) => r.includes('"changes"') && r.includes("failure")));
		assert.ok(res.reasons.some((r) => r.includes('"test"') && r.includes("skipped")));
	});

	it("fails when a conditional job like workflow-audit fails or is cancelled", () => {
		const res = evaluateCiSummary(makeNeeds({ "workflow-audit": { result: "failure" } }));
		assert.equal(res.ok, false);
		assert.ok(res.reasons.some((r) => r.includes('"workflow-audit"') && r.includes("failure")));
	});

	it("fails when quick-checks is skipped even on a docs-only PR", () => {
		const res = evaluateCiSummary(
			makeNeeds(
				{
					"quick-checks": { result: "skipped" },
					lint: { result: "skipped" },
					"repo-scripts": { result: "skipped" },
					test: { result: "skipped" },
					package: { result: "skipped" },
					"package-smoke": { result: "skipped" },
				},
				"true",
			),
		);
		assert.equal(res.ok, false);
		assert.ok(res.reasons.some((r) => r.includes('"quick-checks"') && r.includes("skipped")));
	});
});

describe("CI summary and fork notice workflow contracts (#467)", () => {
	it("ci.yml summary job depends on changes and runs evaluate-ci-summary.mjs", () => {
		const ci = YAML.parse(
			readFileSync(path.join(REPO_ROOT, ".github", "workflows", "ci.yml"), "utf8"),
		);
		const summary = ci.jobs.summary;
		assert.equal(summary.if, "always()");
		assert.ok(summary.needs.includes("changes"));
		assert.ok(summary.needs.includes("test"));
		assert.ok(
			summary.steps.some((step) => String(step.run ?? "").includes("scripts/evaluate-ci-summary.mjs")),
		);
	});

	it("pr-bot.yml never checks out or executes fork code", () => {
		const raw = readFileSync(
			path.join(REPO_ROOT, ".github", "workflows", "pr-bot.yml"),
			"utf8",
		);
		const workflow = YAML.parse(raw);
		for (const [jobId, job] of Object.entries(workflow.jobs ?? {})) {
			for (const step of job.steps ?? []) {
				if (!String(step.uses ?? "").startsWith("actions/checkout")) continue;
				// The readiness script runs from the default branch; the PR head is never checked out.
				assert.equal(
					step.with?.ref,
					"${{ github.event.repository.default_branch }}",
					`pr-bot.yml job "${jobId}" may check out the default branch only`,
				);
				assert.equal(step.with?.["persist-credentials"], false);
			}
		}
		assert.ok(workflow.jobs.bot.concurrency?.group, "pr-bot.yml must declare job concurrency");
		assert.equal(workflow.jobs.bot.concurrency["cancel-in-progress"], true);
		assert.ok(workflow.permissions, "pr-bot.yml must declare top-level permissions");
	});

	it("pr-bot.yml restricts existing fork-notice lookup to github-actions[bot] comments", () => {
		const raw = readFileSync(
			path.join(REPO_ROOT, ".github", "workflows", "pr-bot.yml"),
			"utf8",
		);
		const workflow = YAML.parse(raw);
		const noticeStep = workflow.jobs.bot.steps.find((step) => step.name === "Sync fork CI waiting notice comment");
		assert.ok(noticeStep, "pr-bot.yml must keep the fork CI notice step");
		const runScript = String(noticeStep.run ?? "");

		const markerMatch = runScript.match(/MARKER="([^"]+)"/);
		const botMatch = runScript.match(/BOT_LOGIN="([^"]+)"/);
		const jqMatch = runScript.match(
			/jq -r --arg marker "\$MARKER" --arg bot "\$BOT_LOGIN" '([^']+)'/,
		);
		assert.ok(markerMatch, "workflow must define MARKER");
		assert.ok(botMatch, "workflow must define BOT_LOGIN");
		assert.equal(botMatch[1], "github-actions[bot]");
		assert.ok(jqMatch, "workflow must filter comments by marker and bot author");

		const marker = markerMatch[1];
		const botLogin = botMatch[1];
		const jqFilter = jqMatch[1];
		assert.ok(jqFilter.includes(".user.login"), "jq filter must check .user.login");
		assert.ok(jqFilter.includes(".user.type"), "jq filter must check .user.type");
		assert.ok(jqFilter.includes("$bot"), "jq filter must match against $bot");

		// Execute the exact workflow jq expression against paginated comment fixtures when jq is on PATH.
		const jqCheck = spawnSync("jq", ["--version"], { encoding: "utf8" });
		if (jqCheck.error) return;

		const runLookup = (pages) => {
			const res = spawnSync(
				"jq",
				["-r", "--arg", "marker", marker, "--arg", "bot", botLogin, jqFilter],
				{ input: JSON.stringify(pages), encoding: "utf8" },
			);
			assert.equal(res.status, 0, `jq failed: ${res.stderr}`);
			return res.stdout.trim();
		};

		// Fixture 1: human comment and another bot quoting the marker precede the real workflow bot notice.
		const humanThenBot = [
			[
				{
					id: 1001,
					user: { login: "contributor", type: "User" },
					body: `Quoting the marker ${marker} in a review reply`,
				},
				{
					id: 1002,
					user: { login: "coderabbitai[bot]", type: "Bot" },
					body: `Summary mentioning ${marker}`,
				},
				{
					id: 1003,
					user: { login: "github-actions[bot]", type: "Bot" },
					body: `${marker}\n⏳ CI is waiting for maintainer approval`,
				},
			],
		];
		assert.equal(runLookup(humanThenBot), "1003");

		// Fixture 2: only a human comment (and a null/deleted user comment) quoting the marker — must select nothing.
		const humanOnly = [
			[
				{
					id: 2001,
					user: { login: "contributor", type: "User" },
					body: `Please check ${marker}`,
				},
				{
					id: 2002,
					user: null,
					body: `${marker} from deleted user`,
				},
			],
		];
		assert.equal(runLookup(humanOnly), "");

		// Fixture 3: paginated comments where a human comment is on page 1 and the bot notice is on page 2.
		const paginated = [
			[
				{
					id: 3001,
					user: { login: "contributor", type: "User" },
					body: `Human quoting ${marker}`,
				},
			],
			[
				{
					id: 3002,
					user: { login: "github-actions[bot]", type: "Bot" },
					body: `${marker}\n⏳ CI is waiting`,
				},
			],
		];
		assert.equal(runLookup(paginated), "3002");
	});
});
