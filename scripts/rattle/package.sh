#!/usr/bin/env bash
# Copyright (c) 2026 Flisk Landscape contributors
# SPDX-License-Identifier: MIT
#
# package.sh CHECKOUT COMMIT OUT_DIR
#
# Builds Rattle's standard library with the bootstrapped compiler (CHECKOUT/rattle/build/rattle) and packs both, with
# the rattle-build wrapper and upstream's licence files, into OUT_DIR/rattle-toolchain-<short commit>-linux-x86_64.tar.gz
# and its .sha256. Rattle backend images download that archive (runtime/engine/.../rattle_toolchain.star).
set -euo pipefail

checkout=$(realpath "$1")
commit=$2
out=$(mkdir -p "$3" && realpath "$3")
here=$(dirname "$(realpath "$0")")
crates=(core os access heap global alloc std)

cd "$checkout/rattle"
[[ -x build/rattle ]] || { echo "error: build/rattle is missing; run the bootstrap stages first" >&2; exit 1; }

# The library's code output group: per crate an .rti (its interface), an .rtc (its layouts), an .rtg (its exports) and an
# .rts (its code), which `rattle build` reads side by side when it links a program against the crate
# (rattle/compiler/backend/README.md).
targets=()
for crate in "${crates[@]}"; do targets+=("//library/$crate"); done
bazel build --output_groups=code "${targets[@]}"

name=rattle-toolchain-${commit:0:12}-linux-x86_64
stage=$(mktemp -d)/$name
mkdir -p "$stage/bin" "$stage/lib"
install -m 755 build/rattle "$stage/bin/rattle"
install -m 755 "$here/rattle-build" "$stage/bin/rattle-build"
for crate in "${crates[@]}"; do
  for ext in rti rtc rtg rts; do
    [[ -f "bazel-bin/library/$crate/$crate.$ext" ]] || { echo "error: bazel did not produce library/$crate/$crate.$ext" >&2; exit 1; }
    install -m 644 "bazel-bin/library/$crate/$crate.$ext" "$stage/lib/$crate.$ext"
  done
done
cp "$checkout/LICENSE" "$checkout/NOTICE" "$stage/"
cat > "$stage/README.md" <<README
# Rattle toolchain for Flisk

The \`rattle\` compiler and standard library of https://github.com/anthropics/rattle at commit $commit, bootstrapped
from source by https://github.com/flisk-sh/flisk-cli/blob/main/.github/workflows/rattle-toolchain.yml.
\`bin/rattle-build SOURCE OUTPUT\` builds a program without proofs. Rattle is a research preview: see its README and
threat model before relying on it. Licensed under Apache-2.0 (LICENSE, NOTICE).
README
echo "$commit" > "$stage/RATTLE_COMMIT"

tar -C "$(dirname "$stage")" --sort=name --owner=0 --group=0 --numeric-owner --mtime=@0 -czf "$out/$name.tar.gz" "$name"
(cd "$out" && sha256sum "$name.tar.gz" > "$name.tar.gz.sha256")
cat "$out/$name.tar.gz.sha256"
