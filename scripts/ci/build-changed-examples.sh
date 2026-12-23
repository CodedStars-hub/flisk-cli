#!/usr/bin/env bash
# Copyright (c) 2026 Flisk Landscape contributors
# SPDX-License-Identifier: MIT
# `docker build` every examples/byo/<name> and examples/byo-jobs/<name> image with a file changed since <base>.
# Every one is built even after a failure, and the exit code is 1 if any failed.
#
# Usage: scripts/ci/build-changed-examples.sh <base-commit> [--list]   (--list prints the folders and builds nothing)
set -euo pipefail

base="${1:?usage: build-changed-examples.sh <base-commit> [--list]}"
# A separate assignment, so a bad base fails the script instead of selecting nothing.
changed="$(git diff --name-only "$base...HEAD" -- examples/byo examples/byo-jobs)"
folders="$(printf '%s\n' "$changed" | awk -F/ 'NF > 3 { print $1 "/" $2 "/" $3 }' | sort -u)"

failed=()
for dir in $folders; do
  [[ -f "$dir/Dockerfile" ]] || continue # deleted, or an example with no image
  if [[ "${2:-}" == "--list" ]]; then echo "$dir"; continue; fi
  echo "::group::docker build $dir"
  docker build --progress=plain "$dir" || failed+=("$dir")
  echo "::endgroup::"
done

if [[ "${#failed[@]}" -gt 0 ]]; then
  echo "::error::docker build failed: ${failed[*]}"
  exit 1
fi
