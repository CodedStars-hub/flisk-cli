// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
// Says whether a pull request is ready to merge, by the rules in .github/CONTRIBUTING.md#ready-to-merge (#464).
//   node scripts/pr-readiness.mjs <pr number> [--comment]
// Prints the report. Exit code: 0 ready, 1 not ready, 2 could not tell. An automated merge pass must merge only on 0.
// --comment also posts the report as one comment on the PR, edited in place on later runs.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MARKER = "<!-- pr-readiness -->";
// "📋 Summary" is the required check and must have passed. The others may be skipped (docs-only changes) but never red or running.
export const SUMMARY_CHECK = "📋 Summary";
export const TEST_CHECKS = ["🧪 Test", "🧰 Repo script checks", "📦 Pack CLI and published package smoke test"];
const TEST_FILE = /(^|\/)(tests?|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]+\.py$|_test\.(py|go|star)$/;
const ICONS = { pass: "✅ pass", fail: "❌ fail", pending: "⏳ pending" };

// One pass, leftmost wins: a fenced block, a code span or an HTML comment. So `<!--` written as code hides nothing.
const CODE_OR_COMMENT = /(^[ \t]*(?:(`{3,})(?=[^`\n]*$)|(~{3,}))[\s\S]*?(?:^[ \t]*\2\3[`~]*[ \t]*\r?$|(?![\s\S])))|(`[^`\n]*`)|<!--[\s\S]*?(?:-->|(?![\s\S]))/gm;
const noComments = (text) => String(text ?? "").replace(CODE_OR_COMMENT, (_, fence, ticks, tildes, span) => fence ?? span ?? "");
// Without fenced blocks too: what is quoted there is not a link, an answer or a checklist.
const prose = (text) => String(text ?? "").replace(CODE_OR_COMMENT, (_, fence, ticks, tildes, span) => span ?? "");

// The PR body without HTML comments and without the AI review links a bot appends.
function cleanBody(body) {
	return noComments(String(body ?? "").split("<!-- ai-review-buttons")[0]);
}

const prBody = (body) => prose(String(body ?? "").split("<!-- ai-review-buttons")[0]);
// "tbd", "n/a" and the like are not a reason.
const noReason = (reason) => /^(|-|n\/?a|none|no|tbd|todo|<[^>]*>)\.?$/i.test(reason);

export function evidenceOf(body) {
	const section = cleanBody(body).split(/^## Evidence[ \t]*\r?$/m)[1];
	return section === undefined ? "" : section.split(/^## /m)[0].trim();
}

export function testsReasonOf(body) {
	const match = cleanBody(body).match(/^Tests added or why not:[ \t]*(.*)$/im);
	const reason = match ? match[1].trim() : "";
	return noReason(reason) ? "" : reason;
}

// The checklist of an issue: the boxes (ticked or not: ticks are not proof) under "Definition of done", else under
// "Acceptance criteria". A section without boxes counts its top-level bullets.
export function dodItems(body) {
	const found = { dod: { boxes: [], bullets: [] }, ac: { boxes: [], bullets: [] } };
	let kind = "";
	let level = 0;
	for (const line of prose(body).split(/\r?\n/)) {
		const heading = line.match(/^(#{1,6})\s+(.*)/) ?? line.match(/^(\*\*)(.+?)\*\*:?\s*$/);
		if (heading) {
			const title = heading[2].replace(/^[^\p{L}]+/u, "");
			const depth = heading[1] === "**" ? 7 : heading[1].length;
			const next = /^(definition of done|dod)\b/i.test(title) ? "dod" : /^acceptance\b/i.test(title) ? "ac" : "";
			// "### Acceptance tests" inside a Definition of done is part of it.
			if (next && !(next === "ac" && kind === "dod" && depth > level)) [kind, level] = [next, depth];
			else if (depth <= level) [kind, level] = ["", 0];
		} else if (kind) {
			const box = line.match(/^[\s>]*(?:[-*+]|\d+[.)])\s+\[[ xX]?\]\s*(.*)/);
			const bullet = line.match(/^(?:[-*+]|\d+[.)])\s+(.*)/);
			if (box) found[kind].boxes.push(box[1]);
			else if (bullet) found[kind].bullets.push(bullet[1]);
		}
	}
	const pick = ({ boxes, bullets }) => (boxes.length ? boxes : bullets);
	return pick(found.dod).length ? pick(found.dod) : pick(found.ac);
}

// Issues of this repository the PR body links: [{ number, closes }].
export function linkedRefs(body, repo) {
	const text = prBody(body).replaceAll(`https://github.com/${repo}/issues/`, "#").replaceAll(`${repo}#`, "#");
	const refs = new Map();
	for (const [, word, list] of text.matchAll(/\b(fix(?:es|ed)?|close[sd]?|resolve[sd]?|related to|refs|part of):?[ \t]+(#\d+(?:(?:[ \t]*,[ \t]*|[ \t]+and[ \t]+)#\d+)*)/gi))
		for (const [, n] of list.matchAll(/#(\d+)/g)) refs.set(Number(n), refs.get(Number(n)) || !/^(related|refs|part)/i.test(word));
	return [...refs].map(([number, closes]) => ({ number, closes }));
}

// A "done" line must point at something a reviewer can open: a file this PR changes, or a run, PR, commit or issue of this repository.
function hasProof(note, pr) {
	const own = [pr.number, ...pr.issues.map((i) => i.number)];
	if (pr.files.some((f) => /[ ()[\],;]/.test(f) && note.includes(f))) return true;
	return note.split(/[\s`()<>[\],;]+/).some((word) => {
		const token = word.replace(/[.:]+$/, "");
		// A changed file, with or without a line number, or as a blob link.
		const file = token.replace(/(#L\d+(-L\d+)?|:\d+(-\d+)?)$/, "");
		if (pr.files.includes(file) || pr.files.some((f) => file.startsWith(`https://github.com/${pr.repo}/blob/`) && file.endsWith(`/${f}`))) return true;
		if (!token.startsWith(`https://github.com/${pr.repo}/`)) return false;
		const link = token.slice(`https://github.com/${pr.repo}/`.length).match(/^(?:(actions\/runs|pull|issues)\/(\d+)|(commit)\/([0-9a-f]{7,40}))(?![0-9a-z])(.*)/);
		// A bare link to this PR or to a linked issue proves nothing; a link to a comment or a run in it can.
		return link !== null && !(/^(pull|issues)$/.test(link[1]) && own.includes(Number(link[2])) && !/#(issuecomment-|discussion_r|pullrequestreview-)\d/.test(link[5]));
	});
}

// Matches every item of every linked issue with the PR body's line for it: `- #464.3 done: <proof>` or `- #464.3 later: <reason>`.
export function dodReport(pr) {
	const answers = new Map();
	for (const [, key, status, note] of prBody(pr.body).matchAll(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?#(\d+\.\d+)[ \t]+(done|later):[ \t]*(.*?)[ \t\r]*$/gim))
		answers.set(key, { status: status.toLowerCase(), note });
	const notes = [...answers.values()].filter((a) => a.status === "done").map((a) => a.note);
	const report = { ok: true, summary: [], partial: [], missing: [], later: [] };
	for (const issue of pr.issues) {
		if (issue.missing) {
			report.ok = false;
			report.summary.push(`#${issue.number}: no such issue`);
			continue;
		}
		if (!issue.items.length) {
			report.summary.push(`#${issue.number}: no checklist, check by hand`);
			continue;
		}
		let done = 0;
		let unanswered = 0;
		let later = 0;
		issue.items.forEach((text, index) => {
			const key = `${issue.number}.${index + 1}`;
			const answer = answers.get(key);
			// The same words pasted on three or more items answer none of them.
			if (answer?.status === "done" && hasProof(answer.note, pr) && notes.filter((n) => n === answer.note).length < 3) done += 1;
			else if (answer?.status === "later" && !noReason(answer.note)) {
				later += 1;
				report.later.push({ key, text });
			} else {
				unanswered += 1;
				report.missing.push({ key, text });
			}
		});
		const count = `#${issue.number}: ${done} of ${issue.items.length} done`;
		const problems = [];
		if (unanswered) problems.push(`${unanswered} without a valid line`);
		if (issue.closes && later) problems.push("closes it with items left for later, use `Related to`");
		if (!issue.closes && !done) problems.push("delivers none of it");
		if (problems.length) report.ok = false;
		if (done < issue.items.length) report.partial.push(count);
		report.summary.push([count, ...problems].join(", "));
	}
	for (const name of pr.external) {
		report.ok = false;
		report.summary.push(`${name} is in another repository, check by hand`);
	}
	return report;
}

function checkState(checks) {
	const bad = [];
	const waiting = [];
	for (const name of [SUMMARY_CHECK, ...TEST_CHECKS]) {
		const runs = checks.filter((c) => c.name === name);
		if (runs.length === 0) {
			if (name === SUMMARY_CHECK) waiting.push(name);
			continue;
		}
		if (runs.some((c) => c.status !== "COMPLETED")) waiting.push(name);
		else if (runs.some((c) => c.conclusion !== "SUCCESS" && !(c.conclusion === "SKIPPED" && name !== SUMMARY_CHECK))) bad.push(name);
	}
	if (bad.length) return ["fail", `not passing: ${bad.join(", ")}`];
	if (waiting.length) return ["pending", `not finished: ${waiting.join(", ")}`];
	return ["pass", "finished and passing"];
}

// pr: { mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN", isDraft, body, files: [path], commits: [{ oid, message, author, parents }], checks: [{ name, status, conclusion }],
//       unresolvedThreads, changesRequested, approvals, number, repo, issues: [{ number, closes, items: [text], missing }], external: [name], duplicates: [number], truncated: [what] }
export function evaluate(pr) {
	const items = [];
	const add = (rule, state, detail) => items.push({ rule, state, detail });
	const yes = (rule, ok, good, bad) => add(rule, ok ? "pass" : "fail", ok ? good : bad);

	yes("Not a draft", !pr.isDraft, "marked ready for review", "still a draft; the author marks it ready");
	// GitHub works this out in the background and says UNKNOWN until it has.
	if (pr.mergeable === "MERGEABLE") add("No merge conflicts", "pass", "merges cleanly");
	else if (pr.mergeable === "CONFLICTING") add("No merge conflicts", "fail", "conflicts with the base branch");
	else add("No merge conflicts", "pending", "GitHub has not worked it out yet; re-run");
	add("CI checks on this commit", ...checkState(pr.checks));
	yes("Review threads", pr.unresolvedThreads === 0, "all resolved", `${pr.unresolvedThreads} unresolved`);
	yes("Change requests", !pr.changesRequested, "none open", "a reviewer requested changes");
	yes("Approval", pr.approvals > 0, "approved", "no approval yet");
	const hasTests = pr.files.some((f) => TEST_FILE.test(f));
	yes("Tests added or why not", hasTests || testsReasonOf(pr.body) !== "", hasTests ? "test files changed" : "reason given", "no test file changed and no reason given");
	yes("Evidence", evidenceOf(pr.body) !== "", "filled in", "the Evidence section is empty or missing");
	const unsigned = pr.commits.filter((c) => c.parents < 2 && !c.author.endsWith("[bot]") && !/^Signed-off-by: .+ <.+>\r?$/m.test(c.message));
	yes("DCO sign-off", unsigned.length === 0, "every commit is signed off", `unsigned: ${unsigned.map((c) => c.oid.slice(0, 7)).join(", ")}`);
	const linked = pr.issues.some((i) => !i.missing) || pr.external.length > 0;
	const trivial = pr.issues.length === 0 && /^Trivial:[ \t]*\S/im.test(prBody(pr.body));
	yes("Linked issue", linked || trivial, linked ? "linked" : "marked trivial", "no `Fixes #n`, `Related to #n` or `Trivial: <reason>` line");
	const dod = dodReport(pr);
	add("Definition of done", dod.ok ? "pass" : "fail", dod.summary.join("; ") || "no linked issue");
	yes("No duplicate PR", pr.duplicates.length === 0, "no other open PR closes the same issue", `also closed by ${pr.duplicates.map((n) => `#${n}`).join(", ")}`);
	if (pr.truncated.length) add("Complete data", "fail", `too many ${pr.truncated.join(" and ")}; check by hand`);

	return { ready: items.every((i) => i.state === "pass"), items, dod };
}

// Issue text is someone else's writing: in a code span it cannot mention, link or break the comment.
const inert = (text) => `\`${text.replace(/`/g, "").replace(/\s+/g, " ").trim().slice(0, 120) || "-"}\``;
const listed = (title, entries) =>
	entries.length ? ["", `**${title}**`, "", ...entries.slice(0, 20).map((e) => `- #${e.key.replace(".", " item ")}: ${inert(e.text)}`), ...(entries.length > 20 ? [`- and ${entries.length - 20} more`] : [])] : [];

export function render({ ready, items, dod }, sha) {
	return [
		MARKER,
		`### ${ready ? "✅ Ready to merge" : "❌ Not ready to merge"}${dod.partial.length ? ` (partial: ${dod.partial.join("; ")})` : ""}`,
		"",
		`Evaluated head commit ${sha}.`,
		"",
		"| Rule | Status | Detail |",
		"| --- | --- | --- |",
		...items.map((i) => `| ${i.rule} | ${ICONS[i.state]} | ${i.detail} |`),
		...listed("Not answered", dod.missing),
		...(dod.missing.length
			? ["", "Add to the PR description under `## Definition of done`, each as `done: <changed file or link>` or `later: <reason>`:", "", "```", ...dod.missing.map((e) => `- #${e.key} later: `), "```"]
			: []),
		...listed("Left for later", dod.later),
		"",
		"[What these rules mean and how to re-run this](https://github.com/flisk-sh/flisk-cli/blob/main/.github/CONTRIBUTING.md#ready-to-merge)",
		"",
	].join("\n");
}

const QUERY = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      number isDraft body headRefOid mergeable
      files(first: 100) { pageInfo { hasNextPage } nodes { path } }
      reviewThreads(first: 100) { pageInfo { hasNextPage } nodes { isResolved } }
      latestOpinionatedReviews(first: 100, writersOnly: true) { nodes { state } }
      closingIssuesReferences(first: 20) { nodes { number body repository { nameWithOwner } closedByPullRequestsReferences(first: 20) { nodes { number state } } } }
      commits(first: 100) { pageInfo { hasNextPage } nodes { commit { oid message author { name } parents { totalCount } } } }
      head: commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { pageInfo { hasNextPage } nodes {
        ... on CheckRun { name status conclusion }
      } } } } } }
    }
  }
}`;

// fetchIssue(n) returns the REST issue, or null when there is none.
export function fromGraphql(data, number, repo, fetchIssue) {
	const p = data.data.repository.pullRequest;
	const contexts = p.head.nodes[0]?.commit.statusCheckRollup?.contexts;
	const reviews = p.latestOpinionatedReviews.nodes;
	const issues = p.closingIssuesReferences.nodes;
	const local = issues.filter((i) => i.repository.nameWithOwner === repo);
	const linked = new Map(local.map((i) => [i.number, { number: i.number, closes: true, items: dodItems(i.body) }]));
	const others = linkedRefs(p.body, repo).filter((r) => !linked.has(r.number));
	for (const ref of others.slice(0, 10)) {
		const issue = fetchIssue(ref.number);
		// A reference to another pull request is not an issue to deliver.
		if (!issue?.pull_request) linked.set(ref.number, { ...ref, items: dodItems(issue?.body), missing: !issue });
	}
	const lists = { files: p.files, "review threads": p.reviewThreads, commits: p.commits, checks: contexts };
	return {
		sha: p.headRefOid,
		isDraft: p.isDraft,
		mergeable: p.mergeable,
		body: p.body,
		files: p.files.nodes.map((f) => f.path),
		commits: p.commits.nodes.map(({ commit: c }) => ({ oid: c.oid, message: c.message, author: c.author?.name ?? "", parents: c.parents.totalCount })),
		checks: (contexts?.nodes ?? []).filter((c) => c.name),
		unresolvedThreads: p.reviewThreads.nodes.filter((t) => !t.isResolved).length,
		changesRequested: reviews.some((r) => r.state === "CHANGES_REQUESTED"),
		approvals: reviews.filter((r) => r.state === "APPROVED").length,
		number,
		repo,
		issues: [...linked.values()],
		external: issues.filter((i) => !local.includes(i)).map((i) => `${i.repository.nameWithOwner}#${i.number}`),
		duplicates: [...new Set(issues.flatMap((i) => i.closedByPullRequestsReferences.nodes.filter((o) => o.state === "OPEN" && o.number !== number).map((o) => o.number)))],
		truncated: [...Object.entries(lists).filter(([, list]) => list?.pageInfo.hasNextPage).map(([what]) => what), ...(others.length > 10 ? ["linked issues (limit 10)"] : [])],
	};
}

const gh = (args, input) => execFileSync("gh", args, { encoding: "utf8", input, maxBuffer: 32 * 1024 * 1024 });

function upsertComment(repo, number, body) {
	const found = gh(["api", "--paginate", `repos/${repo}/issues/${number}/comments`, "--jq", `.[] | select(.user.login == "github-actions[bot]" and (.body | startswith("${MARKER}"))) | .id`]).trim().split("\n")[0];
	const target = found ? ["--method", "PATCH", `repos/${repo}/issues/comments/${found}`] : ["--method", "POST", `repos/${repo}/issues/${number}/comments`];
	gh(["api", ...target, "--input", "-"], JSON.stringify({ body }));
}

function main(argv) {
	const number = Number(argv.find((a) => /^\d+$/.test(a)));
	if (!number) throw new Error("usage: node scripts/pr-readiness.mjs <pr number> [--comment]");
	const repo = process.env.GITHUB_REPOSITORY ?? "flisk-sh/flisk-cli";
	const [owner, name] = repo.split("/");
	const fetchIssue = (n) => {
		try {
			return JSON.parse(gh(["api", `repos/${repo}/issues/${n}`]));
		} catch (error) {
			if (/HTTP (404|410)/.test(error.stderr ?? "")) return null;
			throw error;
		}
	};
	const read = () => fromGraphql(JSON.parse(gh(["api", "graphql", "-f", `query=${QUERY}`, "-f", `owner=${owner}`, "-f", `repo=${name}`, "-F", `number=${number}`])), number, repo, fetchIssue);
	let pr = read();
	// Asking makes GitHub compute mergeability, so ask again shortly.
	for (let tries = 0; tries < 3 && pr.mergeable === "UNKNOWN"; tries += 1) {
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);
		pr = read();
	}
	const result = evaluate(pr);
	const report = render(result, pr.sha);
	console.log(report);
	if (argv.includes("--comment")) upsertComment(repo, number, report);
	// In the workflow "not ready" is a result, not a broken job.
	return result.ready || argv.includes("--comment") ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		process.exitCode = main(process.argv.slice(2));
	} catch (error) {
		console.error(`pr-readiness: ${String(error.message).replaceAll(/[\r\n]+/g, " ")}`);
		process.exitCode = 2;
	}
}
