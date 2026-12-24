// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PIN_FILE, pinToolchain } from "./pin-toolchain.mjs";

const pin = {
  commit: "3237c1496bb7566637d2bacf51c67d8c984d4e56",
  url: "https://github.com/flisk-sh/flisk-cli/releases/download/rattle-toolchain-3237c1496bb7/rattle-toolchain-3237c1496bb7-linux-x86_64.tar.gz",
  sha256: "a".repeat(64),
};

test("rewrites only the RATTLE_TOOLCHAIN block of the checked-in pin file", () => {
  const before = readFileSync(PIN_FILE, "utf8");
  const after = pinToolchain(before, pin);
  assert.match(after, /"rattle_commit": "3237c1496bb7566637d2bacf51c67d8c984d4e56"/);
  assert.match(after, new RegExp(`"sha256": "${"a".repeat(64)}"`));
  assert.equal(after.split("RATTLE_TOOLCHAIN = {")[0], before.split("RATTLE_TOOLCHAIN = {")[0]);
  assert.equal(pinToolchain(after, pin), after);
});

test("refuses a pin that is not a flisk-cli release asset with a full commit and sha256", () => {
  const text = readFileSync(PIN_FILE, "utf8");
  assert.throws(() => pinToolchain(text, { ...pin, url: "https://example.com/rattle.tar.gz" }), /release asset/);
  assert.throws(() => pinToolchain(text, { ...pin, commit: "3237c14" }), /full git sha/);
  assert.throws(() => pinToolchain(text, { ...pin, sha256: "abc" }), /64 hex/);
});
