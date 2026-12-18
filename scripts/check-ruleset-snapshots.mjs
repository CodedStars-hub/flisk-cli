// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
// Compare checked-in GitHub ruleset request bodies with the active repository rulesets.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REQUIRED_AGGREGATE_CHECK = "📋 Summary";

function normalize(value) {
	if (Array.isArray(value)) {
		return value.map(normalize).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
	}
	if (value && typeof value === "object") {
		return Object.fromEntries(Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map((key) => [key, normalize(value[key])]));
	}
	return value;
}

/** Validates policy invariants on the checked-in main branch ruleset snapshot (#239). */
export function validateMainRulesetPolicy(snapshot) {
	const problems = [];
	const rules = Array.isArray(snapshot?.rules) ? snapshot.rules : [];
	const statusRule = rules.find((rule) => rule?.type === "required_status_checks");
	if (!statusRule) {
		problems.push("main.json: missing required_status_checks rule");
	} else {
		const contexts = (statusRule.parameters?.required_status_checks ?? []).map((check) => check?.context);
		if (!contexts.includes(REQUIRED_AGGREGATE_CHECK)) {
			problems.push(`main.json: required_status_checks must include "${REQUIRED_AGGREGATE_CHECK}"`);
		}
	}

	const bypassActors = Array.isArray(snapshot?.bypass_actors) ? snapshot.bypass_actors : [];
	for (const actor of bypassActors) {
		if (actor?.bypass_mode === "always") {
			problems.push(`main.json: bypass actor ${actor.actor_type}:${actor.actor_id} must not use bypass_mode "always" (use "pull_request")`);
		}
	}

	const prRule = rules.find((rule) => rule?.type === "pull_request");
	if (!prRule) {
		problems.push("main.json: missing pull_request rule");
	} else if (prRule.parameters?.dismiss_stale_reviews_on_push !== true) {
		problems.push("main.json: pull_request rule must set dismiss_stale_reviews_on_push to true");
	}

	return problems;
}

export function compareRuleset(snapshot, live) {
	const fields = ["name", "target", "enforcement", "bypass_actors", "conditions", "rules"];
	return fields.filter((field) => {
		const expected = snapshot[field];
		const actual = live[field];
		if (field === "bypass_actors") {
			return JSON.stringify(normalize(expected)) !== JSON.stringify(normalize((actual ?? []).map(({ actor_id, actor_type, bypass_mode }) => ({ actor_id, actor_type, bypass_mode }))));
		}
		if (field === "conditions") {
			return JSON.stringify(normalize(expected)) !== JSON.stringify(normalize(actual ?? {}));
		}
		if (field === "rules") {
			const canonical = (rules = []) => rules.map((rule) => ({
				type: rule.type,
				...(rule.parameters === undefined ? {} : { parameters: rule.parameters }),
			}));
			return JSON.stringify(normalize(canonical(expected))) !== JSON.stringify(normalize(canonical(actual)));
		}
		return JSON.stringify(normalize(expected)) !== JSON.stringify(normalize(actual));
	});
}

function parseArgs(argv) {
	const files = [];
	let policyOnly = false;
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--file") files.push(argv[++i]);
		else if (arg === "--policy-only") policyOnly = true;
		else throw new Error(`unknown argument: ${arg}`);
	}
	return { files: files.length ? files : ["main.json", "releases.json"], policyOnly };
}

function main(argv = []) {
	const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
	const { files, policyOnly } = parseArgs(argv);
	if (policyOnly) {
		const mainSnapshot = JSON.parse(readFileSync(path.join(root, ".github/rulesets/main.json"), "utf8"));
		const problems = validateMainRulesetPolicy(mainSnapshot);
		for (const problem of problems) console.error(`check-ruleset-snapshots: ${problem}`);
		if (problems.length) return 1;
		console.log("check-ruleset-snapshots: main.json policy checks passed");
		return 0;
	}

	const repo = process.env.GITHUB_REPOSITORY ?? "flisk-sh/flisk-cli";
	const summaries = JSON.parse(execFileSync("gh", ["api", `repos/${repo}/rulesets?per_page=100`], { encoding: "utf8" }));
	const problems = [];
	for (const file of files) {
		const snapshot = JSON.parse(readFileSync(path.join(root, ".github/rulesets", file), "utf8"));
		const summary = summaries.find((ruleset) => ruleset.name === snapshot.name);
		if (!summary) {
			problems.push(`${file}: live ruleset '${snapshot.name}' was not found`);
			continue;
		}
		const current = JSON.parse(execFileSync("gh", ["api", `repos/${repo}/rulesets/${summary.id}`], { encoding: "utf8" }));
		const mismatches = compareRuleset(snapshot, current);
		if (mismatches.length) problems.push(`${file}: live ruleset differs in ${mismatches.join(", ")}`);
	}
	for (const problem of problems) console.error(`check-ruleset-snapshots: ${problem}`);
	if (problems.length) return 1;
	console.log(`check-ruleset-snapshots: ${files.length} ruleset snapshots match live GitHub rulesets`);
	return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		process.exitCode = main(process.argv.slice(2));
	} catch (error) {
		console.error(`check-ruleset-snapshots: ${String(error.message).replaceAll(/[\r\n]+/g, " ")}`);
		process.exitCode = 1;
	}
}
