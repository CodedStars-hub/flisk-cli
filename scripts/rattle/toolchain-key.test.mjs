// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { COMPILER_RECIPE, toolchainKey } from "./toolchain-key.mjs";

const commit = "3237c1496bb7566637d2bacf51c67d8c984d4e56";
const reader = (changed) => (file) => (file === changed ? "new" : "old");

test("a packaging change keeps the compiler and renames the release", () => {
  const before = toolchainKey(commit, reader());
  const after = toolchainKey(commit, reader("scripts/rattle/package.sh"));
  assert.equal(after.compiler, before.compiler);
  assert.notEqual(after.tag, before.tag);
});

test("a change to the bootstrap recipe or the commit needs a new compiler", () => {
  const before = toolchainKey(commit, reader());
  for (const file of COMPILER_RECIPE) assert.notEqual(toolchainKey(commit, reader(file)).compiler, before.compiler);
  assert.notEqual(toolchainKey("a".repeat(40), reader()).compiler, before.compiler);
});

test("reads the checked-in recipe and refuses a short commit", () => {
  assert.match(toolchainKey(commit).tag, /^rattle-toolchain-3237c1496bb7-[0-9a-f]{8}$/);
  assert.throws(() => toolchainKey("3237c14"), /full git sha/);
});
