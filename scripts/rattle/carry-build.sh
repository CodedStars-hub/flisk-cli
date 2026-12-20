#!/usr/bin/env bash
# Copyright (c) 2026 Flisk Landscape contributors
# SPDX-License-Identifier: MIT
#
# carry-build.sh pack CHECKOUT FILE
#
# Packs everything git does not track in CHECKOUT (rattle/build, generated sources, caches) into the zstd tar FILE, which
# the next bootstrap stage unpacks over a fresh clone. Fails rather than writing a partial archive.
set -euo pipefail

[ "${1:-}" = pack ] && [ $# -eq 3 ] || { echo "usage: carry-build.sh pack CHECKOUT FILE" >&2; exit 2; }
checkout=$2
file=$3

# -C must come before -T: tar applies it only to the names that follow.
git -C "$checkout" ls-files --others -z | tar -C "$checkout" --null -T - -cf - | zstd -q -T0 -3 -f -o "$file"
