// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
// Runs before every push (.githooks/pre-push): the cheap checks that fail most pull requests in CI. No network, no Docker,
// a few seconds. Only what this push changes is checked. docs/design/adr-pre-push-checks.md says why these.
// Skip it once with `git push --no-verify`; CI runs the same checks.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { check as changelogCheck, forkPoint, hasUpstream } from "./changelog.mjs";

const GENERATED = ["cli/dist", "cli/src/commands/command-specs.generated.ts"];
const git = (root, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 26 }).trim();

/** The commits git is about to push to a branch, from the hook's stdin. Deleted branches and tags are left out. */
export function pushedHeads(stdin) {
  const rows = stdin.split("\n").map((line) => line.trim().split(/\s+/)).filter((row) => row.length === 4);
  return [...new Set(rows.filter(([, sha, remoteRef]) => !/^0+$/.test(sha) && remoteRef.startsWith("refs/heads/")).map(([, sha]) => sha))];
}

const config = (root, key) => {
  try {
    return git(root, "config", "--get", key);
  } catch {
    return "";
  }
};

/** The commits of this branch without a Signed-off-by line: the rule of the "DCO sign-off" step in ci.yml. */
export function unsigned(root, point, head) {
  const out = git(root, "log", "--no-merges", "--format=%h%x00%an%x00%ae%x00%s%x00%B%x01", `${point}..${head}`);
  // Without a remote for the main repository, "main" is the fork's, which can be old: then only a person's own commits count.
  const mine = hasUpstream(root) ? null : config(root, "user.email");
  return out
    .split("\x01")
    .map((row) => row.trim().split("\0"))
    .filter(([sha, author, email]) => sha && !author.endsWith("[bot]") && (!mine || email === mine))
    .filter(([, , , , body]) => !/^Signed-off-by: .+ <.+>$/m.test(body))
    .map(([sha, , , subject]) => `${sha} ${subject}`);
}

function runTool(root, command, args, cwd = ".") {
  // npm is a .cmd file on Windows, which needs a shell. The arguments are fixed.
  const result = spawnSync(command, args, { cwd: path.join(root, cwd), encoding: "utf8", shell: process.platform === "win32", maxBuffer: 1 << 26 });
  return { ok: result.status === 0, missing: result.error?.code === "ENOENT", output: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim() };
}

/** Problems and notes for one pushed commit. `tool` runs an external program, replaced in tests. */
export function checkPush(root, head, tool = runTool) {
  const problems = [];
  const skipped = [];
  const point = forkPoint(root, undefined, head);

  const missing = unsigned(root, point, head);
  if (missing.length) {
    problems.push(`${missing.length} commit(s) without a sign-off:\n    ${missing.join("\n    ")}\n  Fix: git rebase --signoff ${point.slice(0, 12)}`);
  }
  for (const problem of changelogCheck(root, "", head)) problems.push(problem);

  const changed = git(root, "diff", "--name-only", point, head).split("\n").filter(Boolean);
  const touches = (...folders) => changed.some((file) => folders.some((folder) => file.startsWith(folder)));
  const tree = [];
  if (touches("cli/", "tests/generated/", "tests/runtime-layout/")) tree.push("lint");
  if (touches("cli/src/", "cli/dist/", "cli/scripts/")) tree.push("cli/dist");
  if (touches("runtime/", "scripts/check-windows-ratchet.py")) tree.push("windows");
  if (tree.length === 0) return { problems, skipped };

  // The checks below read the files on disk, so they only say something about the commit that is checked out.
  if (git(root, "rev-parse", "HEAD") !== head) return { problems, skipped: [`${tree.join(", ")}: the pushed branch is not checked out`] };

  if (tree.includes("windows")) {
    const result = tool(root, "python3", ["scripts/check-windows-ratchet.py"]);
    if (result.missing) skipped.push("Windows check: python3 is not installed");
    else if (!result.ok) problems.push(`the Windows check failed:\n${result.output}`);
  }
  if (!tree.includes("lint")) return { problems, skipped };
  if (!existsSync(path.join(root, "node_modules")) && !existsSync(path.join(root, "cli/node_modules"))) {
    skipped.push("lint, cli/dist: run bun install first");
    return { problems, skipped };
  }
  const lint = tool(root, "npm", ["run", "--silent", "lint", "--", "--diagnostic-level=error"], "cli");
  if (!lint.ok) problems.push(`lint failed:\n${lint.output.split("\n").slice(-40).join("\n")}\n  Fix: npm --prefix cli run lint:fix, then commit`);

  if (tree.includes("cli/dist")) {
    if (git(root, "status", "--porcelain", "--", "cli/src", "cli/scripts")) {
      skipped.push("cli/dist: cli/src has changes that are not committed");
    } else {
      const build = tool(root, "npm", ["run", "--silent", "build"], "cli");
      const stale = git(root, "status", "--porcelain", "--ignored", "--", ...GENERATED);
      if (!build.ok) problems.push(`the CLI does not build:\n${build.output.split("\n").slice(-40).join("\n")}`);
      else if (stale) {
        const files = stale.split("\n");
        problems.push(`cli/dist did not match cli/src. It is rebuilt now (${files.length} file(s)), commit it:\n  Fix: git add -f ${GENERATED.join(" ")} && git commit -s -m "Rebuild cli/dist"`);
      }
    }
  }
  return { problems, skipped };
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  let failed = false;
  for (const head of pushedHeads(readFileSync(0, "utf8"))) {
    const { problems, skipped } = checkPush(root, head);
    for (const note of skipped) console.error(`pre-push: skipped ${note}`);
    for (const problem of problems) console.error(`\npre-push: ${problem}`);
    failed ||= problems.length > 0;
  }
  if (!failed) return 0;
  console.error("\npre-push: nothing was pushed. CI would fail on the same. To push anyway: git push --no-verify");
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // git passes its own location to a hook, which would point the git commands above at the wrong place in a worktree.
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX"]) delete process.env[key];
  try {
    process.exitCode = main();
  } catch (error) {
    // A check that cannot run must not stop a push: CI still has the last word.
    console.error(`pre-push: the checks could not run (${error.message.split("\n")[0]}). CI runs them.`);
  }
}
