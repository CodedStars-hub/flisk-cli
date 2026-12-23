import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// The reusable gate (flisk-sh/.github release-gate.yml) drops check lines with: grep -Ev "^($IGNORE)"
const ignores = ["release-binaries.yml", "rattle-toolchain.yml"].flatMap((file) => {
	const text = readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), "utf8");
	const calls = text.split("release-gate.yml@").slice(1);
	return calls.map((call) => /^.*\n {4}with:\n(?: {6}#.*\n)* {6}ignore: "(.*)"\n/.exec(call)?.[1]);
});
const kept = (ignore, names) =>
	execFileSync("grep", ["-Ev", `^(${ignore})`], {
		input: `${names.map((n) => `${n}\tcompleted\tfailure`).join("\n")}\n`,
		encoding: "utf8",
	})
		.trim()
		.split("\n")
		.map((l) => l.split("\t")[0]);

test("every release gate skips Dependabot's own update job and nothing else new", () => {
	assert.equal(ignores.length, 3);
	for (const ignore of ignores) {
		assert.ok(ignore, "a release gate has no ignore input");
		assert.deepEqual(
			kept(ignore, ["Dependabot", "release-gate", "publish", "Test", "GEL guards", "Dependabot lockfile check"]),
			["Test", "GEL guards", "Dependabot lockfile check"],
		);
	}
});
