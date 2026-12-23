// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
// Turns on .githooks for this checkout. `bun install` and `npm install` run it (the prepare script in package.json).
// It never replaces hooks a person already has, and it never fails an install.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const git = (...args) => {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
};

function install() {
  if (process.env.CI || !existsSync(path.join(root, ".githooks"))) return;
  // Only the top of a checkout: a copy inside another repository must not change that repository.
  if (git("rev-parse", "--show-prefix") !== "" || !git("rev-parse", "--git-dir")) return;
  if (git("config", "--get", "core.hooksPath")) return;
  const own = path.resolve(root, git("rev-parse", "--git-common-dir"), "hooks");
  const hooks = existsSync(own) ? readdirSync(own).filter((name) => !name.endsWith(".sample") && !name.startsWith(".")) : [];
  if (hooks.length) {
    console.log(`Your own git hooks stay on (${hooks.join(", ")}). To use this repository's checks: git config core.hooksPath .githooks`);
    return;
  }
  git("config", "core.hooksPath", ".githooks");
  console.log("Turned on the checks before a push (.githooks). To turn them off: git config --unset core.hooksPath");
}

install();
