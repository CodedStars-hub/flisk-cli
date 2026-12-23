// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const INSTALLER = new URL("install-git-hooks.mjs", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("npm install leaves the checkout's hooksPath alone", (t) => {
  const checkout = mkdtempSync(join(tmpdir(), "flisk-install-git-hooks-"));
  t.after(() => rmSync(checkout, { recursive: true, force: true }));
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );
  const opts = { cwd: checkout, env, encoding: "utf8", timeout: 30_000 };
  delete env.CI; // the installer does nothing in CI

  execFileSync("git", ["init", "-q"], opts);
  execFileSync("git", ["config", "--local", "core.hooksPath", "user-hooks"], opts);
  mkdirSync(join(checkout, ".githooks"));
  cpSync(INSTALLER, join(checkout, "scripts/install-git-hooks.mjs"));
  writeFileSync(
    join(checkout, "package.json"),
    JSON.stringify({
      name: "flisk-hooks-fixture",
      version: "1.0.0",
      scripts: { prepare: scripts.prepare },
    }),
  );
  // npm is a .cmd shim on Windows. The arguments are fixed.
  execFileSync("npm", ["install", "--package-lock=false", "--no-audit", "--no-fund"], {
    ...opts,
    shell: process.platform === "win32",
  });

  const hooksPath = execFileSync("git", ["config", "--local", "--get", "core.hooksPath"], opts);
  assert.equal(hooksPath.trim(), "user-hooks");
});

function checkout(t, { hooks = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "flisk-hooks-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_") && key !== "CI"));
  // A global core.hooksPath on the machine that runs the test must not decide the result.
  env.GIT_CONFIG_GLOBAL = join(dir, "no-global-config");
  const opts = { cwd: dir, env, encoding: "utf8" };
  execFileSync("git", ["init", "-q"], opts);
  if (hooks) mkdirSync(join(dir, ".githooks"));
  const install = (extra = {}, cwd = dir) => execFileSync(process.execPath, [INSTALLER], { ...opts, cwd, env: { ...env, ...extra } });
  const hooksPath = () => {
    try {
      return execFileSync("git", ["config", "--get", "core.hooksPath"], opts).trim();
    } catch {
      return "";
    }
  };
  return { dir, install, hooksPath };
}

test("a fresh checkout gets the hooks", (t) => {
  const c = checkout(t);
  assert.match(c.install(), /Turned on/);
  assert.equal(c.hooksPath(), ".githooks");
  assert.equal(c.install(), "");
});

test("a person's own hooks, CI, a nested copy and a checkout without .githooks are left alone", (t) => {
  const own = checkout(t);
  mkdirSync(join(own.dir, ".git/hooks"), { recursive: true });
  writeFileSync(join(own.dir, ".git/hooks/pre-commit"), "#!/bin/sh\n");
  assert.match(own.install(), /Your own git hooks stay on \(pre-commit\)/);
  assert.equal(own.hooksPath(), "");

  const ci = checkout(t);
  ci.install({ CI: "true" });
  assert.equal(ci.hooksPath(), "");

  const nested = checkout(t);
  mkdirSync(join(nested.dir, "vendor/.githooks"), { recursive: true });
  nested.install({}, join(nested.dir, "vendor"));
  assert.equal(nested.hooksPath(), "");

  const none = checkout(t, { hooks: false });
  none.install();
  assert.equal(none.hooksPath(), "");
});
