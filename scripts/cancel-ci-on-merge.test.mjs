// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
// Ratchet for .github/workflows/cancel-ci-on-merge.yml. GitHub deletes refs/pull/<n>/merge when a pull request merges, so a CI
// run that has not reached its checkout dies red on a merged PR (48844841935, 49169530594). The workflow cancels those runs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const workflow = YAML.parse(readFileSync(path.join(root, ".github/workflows/cancel-ci-on-merge.yml"), "utf8"));
const job = workflow.jobs.cancel;
const text = readFileSync(path.join(root, ".github/workflows/cancel-ci-on-merge.yml"), "utf8");

test("it runs only when a pull request closes as merged", () => {
	assert.deepEqual(workflow.on.pull_request_target.types, ["closed"]);
	assert.match(job.if, /github\.event\.pull_request\.merged == true/);
});

test("it never checks out or runs pull request code", () => {
	assert.ok(!job.steps.some((step) => String(step.uses ?? "").startsWith("actions/checkout")));
	assert.doesNotMatch(text, /actions\/checkout/);
});

test("its token can cancel runs and nothing else beyond reading contents", () => {
	assert.deepEqual(job.permissions, { contents: "read", actions: "write" });
	assert.deepEqual(workflow.permissions, { contents: "read" });
});

test("it cancels the runs of the PR head commit that are still going, in every unfinished state", () => {
	const run = job.steps.map((step) => step.run ?? "").join("\n");
	assert.match(run, /head_sha=\$HEAD_SHA/);
	assert.match(run, /actions\/runs\/\$id\/cancel/);
	for (const status of ["in_progress", "queued", "waiting", "pending"]) assert.ok(run.includes(`"${status}"`), `status ${status}`);
	assert.doesNotMatch(run, /\bgh run (rerun|delete)\b/, "it only cancels");
});

test("it targets the CI workflow that exists", () => {
	const run = job.steps.map((step) => step.run ?? "").join("\n");
	const workflows = [...run.matchAll(/for workflow in ([^;]+);/g)].flatMap((m) => m[1].trim().split(/\s+/));
	assert.ok(workflows.length > 0);
	for (const file of workflows) assert.ok(readFileSync(path.join(root, ".github/workflows", file), "utf8").includes("pull_request:"), `${file} runs on pull_request`);
});
