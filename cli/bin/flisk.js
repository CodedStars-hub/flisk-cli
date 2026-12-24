#!/usr/bin/env node
// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// dist-bundle/ (ink/react/chalk inlined) exists only in a packed npm package, which
// ships no dist/cli.js; a git checkout runs the committed dist/ instead.
const bundledCliPath = join(__dirname, "..", "dist-bundle", "cli.js");
const isBundled = existsSync(bundledCliPath);
const cliPath = isBundled ? bundledCliPath : join(__dirname, "..", "dist", "cli.js");

// The npm package runs on Node 20.9 (docs/design/adr-node-20.md). dist/ is not bundled for it and needs 22.12.
const [minMajor, minMinor] = isBundled ? [20, 9] : [22, 12];

function nodeTooOld(version) {
  const [major = 0, minor = 0] = String(version)
    .split(".")
    .map((part) => Number.parseInt(part, 10));
  return (
    !Number.isFinite(major) ||
    !Number.isFinite(minor) ||
    major < minMajor ||
    (major === minMajor && minor < minMinor)
  );
}

if (nodeTooOld(process.versions.node)) {
  console.error(
    `Flisk CLI needs Node.js ${minMajor}.${minMinor}+ (current: ${process.versions.node}).\n` +
      "This is the first cold-npx failure. Bun/Prisma/NATS are not involved yet.\n" +
      `Install Node ${minMajor}.${minMinor}+ and rerun.`,
  );
  process.exit(1);
}

import(pathToFileURL(cliPath).href).catch((err) => {
  console.error("Failed to start Flisk:", err);
  process.exit(1);
});
