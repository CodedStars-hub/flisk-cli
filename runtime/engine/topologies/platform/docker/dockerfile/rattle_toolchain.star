# Copyright (c) 2026 Flisk Landscape contributors
# SPDX-License-Identifier: MIT
# The Rattle toolchain that Rattle backend images download. Do not edit by hand:
# .github/workflows/rattle-toolchain.yml bootstraps anthropics/rattle, publishes the archive as a release asset of
# flisk-sh/flisk-cli and opens a pull request that rewrites this file (scripts/rattle/pin-toolchain.mjs).
# Empty until the first archive is published; a Rattle image then fails its build with that reason.

RATTLE_TOOLCHAIN = {
    "rattle_commit": "3237c1496bb7566637d2bacf51c67d8c984d4e56",
    "url": "https://github.com/flisk-sh/flisk-cli/releases/download/rattle-toolchain-3237c1496bb7-20cfa993/rattle-toolchain-3237c1496bb7-linux-x86_64.tar.gz",
    "sha256": "10f99022b9c89c4234f1dfa66dbd5bfc00ee3df6c27a3f7c4d553d7b15b930c4",
}
