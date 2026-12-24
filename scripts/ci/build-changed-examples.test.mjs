// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./build-changed-examples.sh", import.meta.url));

const git = (cwd, ...args) =>
  spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } });

const write = (dir, file, text = "x\n") => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
};

const repo = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "example-images-"));
  git(dir, "init", "-q", ".");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "t");
  for (const f of ["examples/byo/a/Dockerfile", "examples/byo/b/Dockerfile", "examples/byo-jobs/c/Dockerfile", "examples/byo/gone/Dockerfile"]) write(dir, f);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  return dir;
};

const run = (dir, ...args) => spawnSync("bash", [script, ...args], { cwd: dir, encoding: "utf8" });

test("lists only the changed example folders that still have a Dockerfile", () => {
  const dir = repo();
  write(dir, "examples/byo/a/package.json");
  write(dir, "examples/byo-jobs/c/Dockerfile", "y\n");
  write(dir, "examples/byo/README.md");
  write(dir, "examples/byo/no-image/README.md");
  rmSync(path.join(dir, "examples/byo/gone"), { recursive: true });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "change");
  const res = run(dir, "HEAD^", "--list");
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, "examples/byo-jobs/c\nexamples/byo/a\n");
});

test("fails on a base commit git does not know", () => {
  assert.notEqual(run(repo(), "0000000000000000000000000000000000000000", "--list").status, 0);
});
