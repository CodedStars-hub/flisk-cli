// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("check-cli-dist.sh", import.meta.url));

// A tiny repo shaped like this one: the script under scripts/, cli/dist
// gitignored, and one compiled file committed with `git add -f`.
function withRepo(fn) {
  const root = mkdtempSync(join(tmpdir(), "flisk-check-cli-dist-test-"));
  try {
    const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
    git("init", "-q");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "test");
    mkdirSync(join(root, "scripts"));
    copyFileSync(script, join(root, "scripts", "check-cli-dist.sh"));
    mkdirSync(join(root, "cli", "dist"), { recursive: true });
    writeFileSync(join(root, ".gitignore"), "cli/dist/\n");
    writeFileSync(join(root, "cli", "dist", "index.js"), "export const a = 1;\n");
    git("add", ".gitignore", "scripts");
    git("add", "-f", "cli/dist/index.js");
    git("commit", "-q", "-m", "init");
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function check(root, env = {}) {
  return spawnSync("bash", [join(root, "scripts", "check-cli-dist.sh")], {
    encoding: "utf8",
    env: { ...process.env, FORK_BASE: "", ...env },
  });
}

const commitFile = (root, path, text) => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
  execFileSync("git", ["add", "-f", path], { cwd: root, stdio: "pipe" });
  execFileSync("git", ["commit", "-q", "-m", path], { cwd: root, stdio: "pipe" });
};

test("a fork that leaves the compiled files alone passes with a notice", () => {
  withRepo((root) => {
    commitFile(root, "cli/src/index.ts", "export const a = 2;\n");
    writeFileSync(join(root, "cli", "dist", "index.js"), "export const a = 2;\n");
    const result = check(root, { FORK_BASE: "HEAD^1" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /::notice::/);
    assert.equal(check(root).status, 1, "our own pull requests still have to rebuild");
  });
});

test("a fork that commits compiled files the build does not make fails", () => {
  withRepo((root) => {
    commitFile(root, "cli/dist/index.js", "export const a = 'not from the source';\n");
    writeFileSync(join(root, "cli", "dist", "index.js"), "export const a = 1;\n");
    const result = check(root, { FORK_BASE: "HEAD^1" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /::error::cli\/dist is stale/);
  });
});

test("a base that cannot be read fails, it is not taken as unchanged", () => {
  withRepo((root) => {
    writeFileSync(join(root, "cli", "dist", "index.js"), "export const a = 2;\n");
    assert.equal(check(root, { FORK_BASE: "HEAD^1" }).status, 1);
  });
});

test("exits 0 when cli/dist matches the commit", () => {
  withRepo((root) => {
    const result = check(root);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /cli\/dist is up to date\./);
  });
});

test("exits 1 when a committed dist file was rebuilt differently", () => {
  withRepo((root) => {
    writeFileSync(join(root, "cli", "dist", "index.js"), "export const a = 2;\n");
    const result = check(root);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /cli\/dist\/index\.js/);
    assert.match(result.stderr, /::error::cli\/dist is stale/);
  });
});

test("exits 1 when the build adds a new, still ignored dist file", () => {
  withRepo((root) => {
    writeFileSync(join(root, "cli", "dist", "new.js"), "export const b = 1;\n");
    const result = check(root);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /!! cli\/dist\/new\.js/);
    assert.match(result.stderr, /git add -f cli\/dist/);
  });
});

test("exits 1 when command-specs.generated.ts is stale and prints a single one-line fix command (#466)", () => {
  withRepo((root) => {
    const specsDir = join(root, "cli", "src", "commands");
    mkdirSync(specsDir, { recursive: true });
    const specsFile = join(specsDir, "command-specs.generated.ts");
    writeFileSync(specsFile, "export const COMMAND_SPECS = [];\n");
    execFileSync("git", ["add", specsFile], { cwd: root, stdio: "pipe" });
    execFileSync("git", ["commit", "-q", "-m", "add specs"], { cwd: root, stdio: "pipe" });

    writeFileSync(specsFile, "export const COMMAND_SPECS = [{ name: 'new' }];\n");
    const result = check(root);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /cli\/src\/commands\/command-specs\.generated\.ts/);
    assert.match(
      result.stderr,
      /npm --prefix cli run build && git add -f cli\/dist cli\/src\/commands\/command-specs\.generated\.ts && git commit -s -m "Rebuild cli\/dist" && git push/,
    );
  });
});

test(".gitattributes marks cli/dist/** and command-specs.generated.ts as linguist-generated (#466)", () => {
  const repoRoot = fileURLToPath(new URL("..", import.meta.url));
  const out = execFileSync(
    "git",
    [
      "check-attr",
      "linguist-generated",
      "--",
      "cli/dist/cli.js",
      "cli/dist/commands/config.d.ts",
      "cli/src/commands/command-specs.generated.ts",
    ],
    { cwd: repoRoot, encoding: "utf8" },
  );
  assert.match(out, /cli\/dist\/cli\.js: linguist-generated: true/);
  assert.match(out, /cli\/dist\/commands\/config\.d\.ts: linguist-generated: true/);
  assert.match(out, /cli\/src\/commands\/command-specs\.generated\.ts: linguist-generated: true/);
});
