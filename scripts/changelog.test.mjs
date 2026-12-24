// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { check, DIR, entryProblems, FILE, growsChangelog, move, notes, release, render } from "./changelog.mjs";

const START = "# Changelog\n\nIntro.\n\n## Unreleased\n\n## 1.0.0 (2026-01-01)\n\n- First.\n";
const e = (name, text) => ({ name, text });

function repo(t, { rule = true } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "changelog-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  const run = (...args) => execFileSync("git", args, { cwd: dir, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  const read = (file) => readFileSync(path.join(dir, file), "utf8");
  const commit = (message) => {
    run("add", "-A");
    run("commit", "-q", "-m", message);
    return run("rev-parse", "HEAD");
  };
  run("init", "-q", "-b", "main");
  run("config", "user.name", "t");
  run("config", "user.email", "t@example.com");
  run("config", "commit.gpgsign", "false");
  write(FILE, START);
  if (rule) write(`${DIR}/README.md`, "how\n");
  commit("start");
  return { dir, run, write, read, commit };
}
const addEntry = (r, line) => r.write(FILE, r.read(FILE).replace("## Unreleased\n", `## Unreleased\n\n${line}\n`));

test("a release writes the old lines and the files under one heading, and deletes the files", (t) => {
  const r = repo(t);
  addEntry(r, "- Old way.");
  r.write(`${DIR}/b.md`, "- B.\n");
  r.write(`${DIR}/a.md`, "- A,\n  on two lines.\n\n- A2.\n");
  assert.equal(release(r.dir, "1.0.1", "2026-01-02"), 2);
  assert.equal(r.read(FILE), "# Changelog\n\nIntro.\n\n## Unreleased\n\n## 1.0.1 (2026-01-02)\n\n- Old way.\n- A,\n  on two lines.\n- A2.\n- B.\n\n## 1.0.0 (2026-01-01)\n\n- First.\n");
  assert.ok(!existsSync(path.join(r.dir, DIR, "a.md")));
  assert.ok(existsSync(path.join(r.dir, DIR, "README.md")));
});

test("nothing to release leaves the file as it is; a bad version is refused", () => {
  assert.equal(render(START, [], "1.0.1", "2026-01-02"), START);
  assert.throws(() => render(START, [], "2026-11-16", undefined), /needs <x\.y\.z>/);
  assert.throws(() => render("# Changelog\n", [e("a.md", "- A.")], "1.0.1", "2026-01-02"), /no "## Unreleased"/);
});

test("a version that already has a heading gets the entries under it", () => {
  const out = render(START, [e("a.md", "- A.")], "1.0.0", "2026-01-02");
  assert.equal(out.match(/## 1\.0\.0/g).length, 1);
  assert.match(out, /## 1\.0\.0 \(2026-01-01\)\n\n- A\.\n\n- First\./);
});

test("the notes are what is not released yet", () => {
  assert.equal(notes(START, []), "");
  assert.equal(notes(START.replace("## Unreleased\n", "## Unreleased\n\n- Old.\n"), [e("a.md", "- A.\n")]), "- Old.\n- A.");
});

test("an entry file needs a plain name and list items", () => {
  assert.deepEqual(entryProblems(e("12-a.md", "- A\n  more\n- B\n")), []);
  for (const bad of [e("a.txt", "- A"), e("a b.md", "- A"), e("a.md", " \n"), e("a.md", "A"), e("a.md", "- A\n## 1.0.0")]) {
    assert.equal(entryProblems(bad).length, 1, JSON.stringify(bad));
  }
});

test("only a branch that adds lines grows the changelog; a correction and a release do not", () => {
  assert.ok(growsChangelog(START, START.replace("- First.", "- First.\n- Hidden in an old version.")));
  assert.ok(!growsChangelog(START, START.replace("- First.", "- First, corrected.")));
  assert.ok(!growsChangelog(START, render(START, [e("a.md", "- A.")], "1.0.1", "2026-01-02")));
  assert.ok(growsChangelog(START, START.replace("## Unreleased\n", "## Unreleased\n\n- A.\n")));
});

test("the check stops a branch that edits the shared file, and says how to fix it", (t) => {
  const r = repo(t);
  r.run("switch", "-q", "-c", "fix/a");
  addEntry(r, "- A.");
  r.commit("a");
  assert.match(check(r.dir, "main")[0], /changelog\.mjs move/);
  assert.equal(move(r.dir, "main"), `${DIR}/fix-a.md`);
  r.commit("moved");
  assert.deepEqual(check(r.dir, "main"), []);
  assert.equal(r.read(FILE), START);
  assert.equal(r.read(`${DIR}/fix-a.md`), "- A.\n");
  assert.equal(move(r.dir, "main"), null);
});

test("a branch from before the rule still passes, until it takes in main", (t) => {
  const r = repo(t, { rule: false });
  r.run("switch", "-q", "-c", "old");
  addEntry(r, "- A.");
  r.commit("a");
  r.run("switch", "-q", "main");
  r.write(`${DIR}/README.md`, "how\n");
  r.commit("rule");
  r.run("switch", "-q", "old");
  assert.deepEqual(check(r.dir, "main"), []);
  r.run("merge", "-q", "--no-edit", "main");
  assert.equal(check(r.dir, "main").length, 1);
});

test("two branches with a file each merge without a conflict", (t) => {
  const r = repo(t);
  for (const name of ["a", "b"]) {
    r.run("switch", "-q", "-c", name, "main");
    r.write(`${DIR}/${name}.md`, `- ${name}.\n`);
    r.commit(name);
  }
  r.run("switch", "-q", "main");
  r.run("merge", "-q", "--no-edit", "a");
  r.run("merge", "-q", "--no-edit", "b");
  assert.deepEqual(check(r.dir), []);
});

test("move resolves a conflicting merge: main's changelog, and the branch's lines in its own file", (t) => {
  const r = repo(t);
  r.run("switch", "-q", "-c", "fix/b");
  addEntry(r, "- Theirs.\n- Mine.\n- First."); // two lines that main has too
  r.commit("mine");
  r.run("switch", "-q", "main");
  addEntry(r, "- Theirs.");
  r.commit("theirs");
  r.run("switch", "-q", "fix/b");
  assert.throws(() => r.run("merge", "--no-edit", "main"));
  assert.equal(move(r.dir), `${DIR}/fix-b.md`);
  assert.equal(r.run("diff", "--name-only", "--diff-filter=U"), "");
  r.run("commit", "-q", "--no-edit");
  assert.equal(r.read(FILE), r.run("show", `main:${FILE}`) + "\n");
  assert.equal(r.read(`${DIR}/fix-b.md`), "- Mine.\n");
});

test("this repository's own entries are valid", () => {
  assert.deepEqual(check(path.resolve(import.meta.dirname, "..")), []);
});
