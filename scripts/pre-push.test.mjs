// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkPush, pushedHeads } from "./pre-push.mjs";

const HERE = import.meta.dirname;
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));

function repo(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "pre-push-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (...args) => execFileSync("git", args, { cwd: dir, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  const commit = (message, ...flags) => {
    run("add", "-A", "-f");
    run("commit", "-q", "-m", message, ...flags);
    return run("rev-parse", "HEAD");
  };
  run("init", "-q", "-b", "main");
  run("config", "user.name", "Ann");
  run("config", "user.email", "ann@example.com");
  run("config", "commit.gpgsign", "false");
  write("docs/CHANGELOG.md", "# Changelog\n\n## Unreleased\n");
  write("docs/changelog.d/README.md", "how\n");
  write("cli/src/a.ts", "a\n");
  write("cli/dist/a.js", "a\n");
  commit("start");
  run("switch", "-q", "-c", "fix/a");
  return { dir, run, write, commit };
}
/** A tool that passes, and records what it was asked to run. */
function tools(answers = {}) {
  const calls = [];
  const tool = (_root, command, args) => {
    const name = command === "npm" ? args[2] : command;
    calls.push(name);
    const answer = answers[name];
    return { ok: true, missing: false, output: "", ...(typeof answer === "function" ? answer() : answer) };
  };
  return { calls, tool };
}

test("the pushed commits come from git's stdin, without deletes and tags", () => {
  const zero = "0".repeat(40);
  assert.deepEqual(pushedHeads(`refs/heads/a aaa refs/heads/a ${zero}\n(delete) ${zero} refs/heads/b bbb\nrefs/tags/v1 ccc refs/tags/v1 ${zero}\n`), ["aaa"]);
  assert.deepEqual(pushedHeads(""), []);
});

test("a commit without a sign-off stops the push; a signed one and a bot's do not", (t) => {
  const r = repo(t);
  r.run("remote", "add", "upstream", "https://github.com/flisk-sh/flisk-cli.git");
  r.write("docs/a.md", "1");
  r.commit("signed", "-s");
  r.write("docs/a.md", "2");
  r.commit("bot", "--author", "x[bot] <x@example.com>");
  assert.deepEqual(checkPush(r.dir, r.run("rev-parse", "HEAD"), tools().tool).problems, []);
  r.write("docs/a.md", "3");
  const { problems } = checkPush(r.dir, r.commit("forgot", "--author", "Bo <bo@example.com>"), tools().tool);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /1 commit\(s\) without a sign-off:\n.*forgot\n.*git rebase --signoff/s);
});

test("with only a fork's old main to compare with, other people's commits are not blamed", (t) => {
  const r = repo(t);
  r.write("docs/a.md", "1");
  assert.deepEqual(checkPush(r.dir, r.commit("came with main", "--author", "Bo <bo@example.com>"), tools().tool).problems, []);
  r.write("docs/a.md", "2");
  assert.match(checkPush(r.dir, r.commit("mine"), tools().tool).problems[0], /1 commit\(s\)/);
});

test("the printed sign-off command fixes it", (t) => {
  const r = repo(t);
  r.write("docs/a.md", "1");
  const [problem] = checkPush(r.dir, r.commit("forgot"), tools().tool).problems;
  r.run(...problem.match(/Fix: git (.+)$/)[1].split(" "));
  assert.deepEqual(checkPush(r.dir, r.run("rev-parse", "HEAD"), tools().tool).problems, []);
});

test("a docs push runs no tool; a cli push runs lint and the build; an engine push runs the Windows check", (t) => {
  const r = repo(t);
  mkdirSync(path.join(r.dir, "node_modules"));
  const step = (file) => {
    r.run("switch", "-q", "-C", "step", "main");
    r.write(file, "new\n");
    const { calls, tool } = tools();
    checkPush(r.dir, r.commit("c", "-s"), tool);
    return calls;
  };
  assert.deepEqual(step("docs/a.md"), []);
  assert.deepEqual(step("cli/src/a.ts"), ["lint", "build"]);
  assert.deepEqual(step("runtime/a.star"), ["python3"]);
});

test("a build that changes cli/dist stops the push and names the commit to make", (t) => {
  const r = repo(t);
  mkdirSync(path.join(r.dir, "node_modules"));
  r.write("cli/src/a.ts", "b\n");
  const head = r.commit("c", "-s");
  const build = () => (r.write("cli/dist/a.js", "b\n"), {});
  assert.match(checkPush(r.dir, head, tools({ build }).tool).problems[0], /cli\/dist did not match.*git add -f cli\/dist/s);
  assert.deepEqual(checkPush(r.dir, r.commit("rebuild", "-s"), tools({ build }).tool).problems, []);
});

test("what cannot be checked is skipped and said, never failed", (t) => {
  const r = repo(t);
  r.write("cli/src/a.ts", "b\n");
  const head = r.commit("c", "-s");
  assert.match(checkPush(r.dir, head, tools().tool).skipped[0], /bun install/);
  mkdirSync(path.join(r.dir, "node_modules"));
  r.write("cli/src/a.ts", "c\n");
  assert.match(checkPush(r.dir, head, tools().tool).skipped[0], /not committed/);
  r.run("checkout", "-q", "--", ".");
  r.run("switch", "-q", "main");
  const { calls, tool } = tools();
  assert.match(checkPush(r.dir, head, tool).skipped[0], /not checked out/);
  assert.deepEqual(calls, []);
});

test("lint errors and the changelog rule reach the contributor", (t) => {
  const r = repo(t);
  mkdirSync(path.join(r.dir, "node_modules"));
  r.write("tests/generated/a.ts", "b\n");
  r.write("docs/CHANGELOG.md", "# Changelog\n\n## Unreleased\n\n- Mine.\n");
  const { problems } = checkPush(r.dir, r.commit("c", "-s"), tools({ lint: { ok: false, output: "noUnusedVariables" } }).tool);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /changelog\.mjs move/);
  assert.match(problems[1], /noUnusedVariables.*lint:fix/s);
});

test("a real git push is stopped by the hook, and goes through once the commit is signed", (t) => {
  const r = repo(t);
  for (const file of ["scripts/pre-push.mjs", "scripts/changelog.mjs", ".githooks/pre-push"]) cpSync(path.join(HERE, "..", file), path.join(r.dir, file));
  r.run("config", "core.hooksPath", ".githooks");
  const remote = mkdtempSync(path.join(tmpdir(), "pre-push-remote-"));
  t.after(() => rmSync(remote, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", "--bare", remote], { env });
  r.run("remote", "add", "origin", remote);
  r.commit("tools");
  const push = () => spawnSync("git", ["push", "-q", "origin", "fix/a"], { cwd: r.dir, env, encoding: "utf8" });
  const refused = push();
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /without a sign-off/);
  r.run("commit", "-q", "--amend", "-s", "--no-edit");
  const passed = push();
  assert.equal(passed.status, 0, passed.stderr);
});
