# Copyright (c) 2026 Flisk Landscape contributors
# SPDX-License-Identifier: MIT
# The Rattle toolchain that Rattle backend images download. Do not edit by hand:
# .github/workflows/rattle-toolchain.yml bootstraps anthropics/rattle, publishes the archive as a release asset of
# flisk-sh/flisk-cli and opens a pull request that rewrites this file (scripts/rattle/pin-toolchain.mjs).
# Empty until the first archive is published; a Rattle image then fails its build with that reason.

RATTLE_TOOLCHAIN = {
    "rattle_commit": "",
    "url": "",
    "sha256": "",
}
