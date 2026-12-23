#!/usr/bin/env node
// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
//
// node scripts/rattle/pin-toolchain.mjs COMMIT URL SHA256
//
// Rewrites runtime/engine/.../rattle_toolchain.star to pin the Rattle toolchain archive that
// .github/workflows/rattle-toolchain.yml just published, and records COMMIT in scripts/rattle/rattle-commit, so later
// runs build the same one. Prints "unchanged" when the pin file already pins it.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const PIN_FILE = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../runtime/engine/topologies/platform/docker/dockerfile/rattle_toolchain.star",
);

export function pinToolchain(text, { commit, url, sha256 }) {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`commit must be a full git sha, got ${commit}`);
  if (!/^https:\/\/github\.com\/flisk-sh\/flisk-cli\/releases\/download\/[^\s"]+\.tar\.gz$/.test(url)) {
    throw new Error(`url must be a flisk-sh/flisk-cli release asset, got ${url}`);
  }
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error(`sha256 must be 64 hex digits, got ${sha256}`);
  const block = `RATTLE_TOOLCHAIN = {\n    "rattle_commit": "${commit}",\n    "url": "${url}",\n    "sha256": "${sha256}",\n}`;
  const next = text.replace(/RATTLE_TOOLCHAIN = \{[^}]*\}/, block);
  if (!next.includes(block)) throw new Error("no RATTLE_TOOLCHAIN block to rewrite");
  return next;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [commit, url, sha256] = process.argv.slice(2);
  const before = readFileSync(PIN_FILE, "utf8");
  const after = pinToolchain(before, { commit, url, sha256 });
  if (after === before) {
    console.log("unchanged");
  } else {
    writeFileSync(PIN_FILE, after);
    writeFileSync(join(dirname(fileURLToPath(import.meta.url)), "rattle-commit"), `${commit}\n`);
    console.log(`pinned ${url}`);
  }
}
