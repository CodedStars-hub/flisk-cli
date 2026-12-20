#!/usr/bin/env node
// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
//
// node scripts/rattle/toolchain-key.mjs COMMIT
//
// Names what rattle-toolchain.yml builds, so it never bootstraps the same thing twice (docs/design/adr-rattle-toolchain-ci.md):
//   compiler=rattle-compiler-<commit>-<hash>  the bootstrapped compiler, kept as a run artifact and reused across runs
//   tag=rattle-toolchain-<commit>-<hash>      the published release
// The compiler's hash covers only the files that decide the compiler; the tag's also covers what goes into the archive.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");

export const COMPILER_RECIPE = [
  "scripts/rattle/bootstrap-stage.sh",
  "scripts/rattle/carry-build.sh",
  ".github/workflows/rattle-toolchain-stage.yml",
];
export const ARCHIVE_RECIPE = [...COMPILER_RECIPE, "scripts/rattle/package.sh", "scripts/rattle/rattle-build"];

export function toolchainKey(commit, read = (file) => readFileSync(join(root, file))) {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`commit must be a full git sha, got ${commit}`);
  const hash = (files) => {
    const sum = createHash("sha256");
    for (const file of files) sum.update(file).update("\0").update(read(file)).update("\0");
    return sum.digest("hex").slice(0, 8);
  };
  const short = commit.slice(0, 12);
  return {
    compiler: `rattle-compiler-${short}-${hash(COMPILER_RECIPE)}`,
    tag: `rattle-toolchain-${short}-${hash(ARCHIVE_RECIPE)}`,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { compiler, tag } = toolchainKey(process.argv[2]);
  console.log(`compiler=${compiler}\ntag=${tag}`);
}
