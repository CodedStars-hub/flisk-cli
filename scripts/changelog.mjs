// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
// The changelog is written as one small file per pull request in docs/changelog.d/, so two pull requests never edit the same
// lines. A release puts the files into docs/CHANGELOG.md and deletes them (docs/design/adr-changelog-files.md).
//
//   node scripts/changelog.mjs check [--base <rev>] [--head <rev>] fails on a bad file, or on lines added to docs/CHANGELOG.md
//   node scripts/changelog.mjs move [--base <rev>]         moves this branch's lines out of docs/CHANGELOG.md into its own file
//   node scripts/changelog.mjs notes                       prints what is not released yet
//   node scripts/changelog.mjs render <x.y.z> <yyyy-mm-dd> prints docs/CHANGELOG.md as that release would write it
//   node scripts/changelog.mjs release <x.y.z> <yyyy-mm-dd> writes it and deletes the files it used
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const FILE = "docs/CHANGELOG.md";
export const DIR = "docs/changelog.d";
const README = "README.md";
const UNRELEASED = "## Unreleased";
const COMMAND = "node scripts/changelog.mjs move";

const git = (root, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 26 });
const tryGit = (root, ...args) => {
  try {
    return git(root, ...args).trim();
  } catch {
    return "";
  }
};
const linesOf = (text) => text.split(/\r?\n/);

/** The entry files, by name: [{ name, text }]. */
export function entries(root) {
  const dir = path.join(root, DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name !== README && !name.startsWith("."))
    .sort((a, b) => (a < b ? -1 : 1))
    .map((name) => ({ name, text: readFileSync(path.join(dir, name), "utf8") }));
}

/** What is wrong with one entry file, or an empty list. */
export function entryProblems({ name, text }) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/.test(name)) return [`${DIR}/${name}: use a plain name that ends in .md`];
  const body = linesOf(text).filter((line) => line.trim());
  if (body.length === 0) return [`${DIR}/${name}: the file is empty`];
  if (!body[0].startsWith("- ")) return [`${DIR}/${name}: the first line has to start with "- "`];
  return body
    .filter((line) => !/^(- |\s)/.test(line))
    .map((line) => `${DIR}/${name}: start a line with "- ", or indent it to continue the one above: ${JSON.stringify(line.slice(0, 60))}`);
}

const bodyOf = ({ text }) => linesOf(text).map((line) => line.trimEnd()).filter(Boolean).join("\n");

/** The lines between "## Unreleased" and the next version, as { start, end } into `lines`; null without that heading. */
function unreleasedRange(lines) {
  const start = lines.findIndex((line) => line.trimEnd() === UNRELEASED);
  if (start === -1) return null;
  const next = lines.findIndex((line, i) => i > start && line.startsWith("## "));
  return { start: start + 1, end: next === -1 ? lines.length : next };
}

/** Everything not released yet: lines still under "## Unreleased", then the entry files. */
export function notes(changelog, files) {
  const lines = linesOf(changelog);
  const range = unreleasedRange(lines);
  const old = range ? lines.slice(range.start, range.end).join("\n").trim() : "";
  return [old, ...files.map(bodyOf)].filter(Boolean).join("\n");
}

/** docs/CHANGELOG.md with everything unreleased under a new version heading. Unchanged when there is nothing to release. */
export function render(changelog, files, version, date) {
  // 1.4.67 shipped "## 2026-11-16 (undefined)" when a hand-run bump lost the version argument (#5282).
  if (!/^\d+\.\d+\.\d+$/.test(version ?? "") || !/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) {
    throw new Error(`a release needs <x.y.z> <yyyy-mm-dd>, got ${JSON.stringify([version, date])}`);
  }
  const body = notes(changelog, files);
  if (!body) return changelog;
  const lines = linesOf(changelog);
  const range = unreleasedRange(lines);
  if (!range) throw new Error(`${FILE} has no "${UNRELEASED}" heading`);
  const heading = `## ${version} (${date})`;
  lines.splice(range.start, range.end - range.start, "");
  // A version set by hand can have its heading already: the entries then join it.
  const at = lines.findIndex((line) => line.startsWith(`## ${version} `));
  if (at === -1) lines.splice(range.start + 1, 0, heading, "", ...body.split("\n"), "");
  else lines.splice(at + 1, 0, "", ...body.split("\n"));
  return lines.join("\n");
}

/** The lines `after` has more often than `before`, in order. */
export function addedLines(before, after) {
  const left = new Map();
  for (const line of linesOf(before)) left.set(line, (left.get(line) ?? 0) + 1);
  return linesOf(after).filter((line) => {
    const n = left.get(line) ?? 0;
    if (n > 0) left.set(line, n - 1);
    return n === 0 && line.trim() !== "";
  });
}

/** True when a branch grows docs/CHANGELOG.md by hand. A release adds a version heading; a correction swaps lines. */
export function growsChangelog(before, after) {
  const added = addedLines(before, after);
  const release = added.some((line) => /^## \d+\.\d+\.\d+ \(/.test(line)) && !notes(after, []);
  return !release && added.length > addedLines(after, before).length;
}

const upstreamRemote = (root) => tryGit(root, "remote", "-v").split("\n").find((line) => /[:/]flisk-sh\/flisk-cli(\.git)?\s/.test(line))?.split("\t")[0];
/** True when a remote of this checkout is the main repository, not only a fork. */
export const hasUpstream = (root) => Boolean(upstreamRemote(root));

/** The commit this branch left main at. Without --base: main of the upstream repository, else origin's. */
export function forkPoint(root, base, head = "HEAD") {
  const upstream = upstreamRemote(root);
  for (const ref of base ? [base] : [upstream && `${upstream}/main`, "origin/main", "main"].filter(Boolean)) {
    const point = tryGit(root, "merge-base", ref, head);
    if (point) return point;
  }
  throw new Error(`cannot find where this branch left ${base ?? "main"}: run git fetch first, or pass --base <rev>`);
}

export function check(root, base, head = "HEAD") {
  const problems = entries(root).flatMap(entryProblems);
  if (!unreleasedRange(linesOf(readFileSync(path.join(root, FILE), "utf8")))) problems.push(`${FILE} has no "${UNRELEASED}" heading, which a release needs`);
  if (base === undefined) return problems;
  const point = forkPoint(root, base || undefined, head);
  // A branch from before this rule keeps working; it meets the rule when it takes in main.
  if (!tryGit(root, "ls-tree", "--name-only", point, `${DIR}/${README}`)) return problems;
  if (growsChangelog(git(root, "show", `${point}:${FILE}`), git(root, "show", `${head}:${FILE}`))) {
    problems.push(`this branch adds lines to ${FILE}, where every open pull request would conflict with it. Move them into a file of their own:\n\n  ${COMMAND}\n  git commit -s -m "Move the changelog entry to its own file"\n`);
  }
  return problems;
}

/** Moves the branch's own lines to docs/changelog.d/<branch>.md. Works in the middle of a conflicting merge too. */
export function move(root, base) {
  const merging = tryGit(root, "rev-parse", "-q", "--verify", "MERGE_HEAD");
  const point = merging ? git(root, "merge-base", "HEAD", merging).trim() : forkPoint(root, base);
  // Earlier merges can have copied released entries around: a line that main already has is not this branch's.
  const target = git(root, "show", `${merging || point}:${FILE}`);
  const known = new Set(linesOf(target));
  const mine = addedLines(git(root, "show", `${point}:${FILE}`), git(root, "show", `HEAD:${FILE}`)).filter((line) => !line.startsWith("#") && !known.has(line));
  if (mine.length === 0) return null;
  const onBranch = tryGit(root, "symbolic-ref", "-q", "--short", "HEAD") || `entry-${git(root, "rev-parse", "--short", "HEAD").trim()}`;
  const branch = onBranch.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();
  let name = `${branch}.md`;
  for (let n = 2; existsSync(path.join(root, DIR, name)); n++) name = `${branch}-${n}.md`;
  const problems = entryProblems({ name, text: mine.join("\n") });
  if (problems.length) throw new Error(`these lines cannot be moved as they are:\n${problems.join("\n")}`);
  mkdirSync(path.join(root, DIR), { recursive: true });
  writeFileSync(path.join(root, DIR, name), `${mine.join("\n")}\n`);
  writeFileSync(path.join(root, FILE), target);
  git(root, "add", "--", FILE, `${DIR}/${name}`);
  return `${DIR}/${name}`;
}

export function release(root, version, date) {
  const files = entries(root);
  const problems = files.flatMap(entryProblems);
  if (problems.length) throw new Error(problems.join("\n"));
  const file = path.join(root, FILE);
  writeFileSync(file, render(readFileSync(file, "utf8"), files, version, date));
  for (const { name } of files) rmSync(path.join(root, DIR, name));
  return files.length;
}

function main([command, ...args]) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const opt = (name) => (args.includes(name) ? (args[args.indexOf(name) + 1] ?? "") : undefined);
  const base = opt("--base");
  const changelog = () => readFileSync(path.join(root, FILE), "utf8");
  if (command === "check") {
    const problems = check(root, base, opt("--head"));
    for (const problem of problems) console.error(`${process.env.GITHUB_ACTIONS ? "::error::" : "changelog: "}${problem}`);
    if (problems.length === 0) console.log("changelog: ok");
    return problems.length ? 1 : 0;
  }
  if (command === "move") {
    const file = move(root, base);
    console.log(file ? `Moved this branch's changelog lines to ${file}. Now commit.` : `This branch adds no lines to ${FILE}.`);
    return 0;
  }
  if (command === "notes") {
    console.log(notes(changelog(), entries(root)));
    return 0;
  }
  if (command === "render") {
    process.stdout.write(render(changelog(), entries(root), args[0], args[1]));
    return 0;
  }
  if (command === "release") {
    console.log(`${release(root, args[0], args[1])} changelog files released as ${args[0]}`);
    return 0;
  }
  console.error("usage: changelog.mjs check|move [--base <rev>] | notes | render|release <x.y.z> <yyyy-mm-dd>");
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`changelog: ${error.message}`);
    process.exitCode = 1;
  }
}
