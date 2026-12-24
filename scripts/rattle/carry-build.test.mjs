// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = join(dirname(fileURLToPath(import.meta.url)), "carry-build.sh");
const hasZstd = spawnSync("zstd", ["--version"]).status === 0;

test("carries untracked and ignored build output, and nothing git tracks", { skip: !hasZstd }, () => {
  const dir = mkdtempSync(join(tmpdir(), "carry-build-"));
  try {
    const checkout = join(dir, "checkout");
    mkdirSync(join(checkout, "rattle/build"), { recursive: true });
    execFileSync("git", ["init", "-q", checkout]);
    writeFileSync(join(checkout, ".gitignore"), "build\n");
    execFileSync("git", ["-C", checkout, "add", ".gitignore"]);
    writeFileSync(join(checkout, "rattle/build/antt"), "binary");
    writeFileSync(join(checkout, "rattle/generated.rt"), "source");

    // Run from elsewhere, as the workflow does: the archive's names are relative to the checkout, not the caller.
    execFileSync("bash", [script, "pack", checkout, join(dir, "build.tar.zst")], { cwd: dir });

    const out = join(dir, "out");
    mkdirSync(out);
    execFileSync("bash", ["-c", 'zstd -q -d --stdout "$1" | tar -x -C "$2"', "unpack", join(dir, "build.tar.zst"), out]);
    assert.equal(readFileSync(join(out, "rattle/build/antt"), "utf8"), "binary");
    assert.equal(readFileSync(join(out, "rattle/generated.rt"), "utf8"), "source");
    assert.throws(() => readFileSync(join(out, ".gitignore")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
