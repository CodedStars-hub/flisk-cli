#!/usr/bin/env bash
# Copyright (c) 2026 Flisk Landscape contributors
# SPDX-License-Identifier: MIT
#
# bootstrap-stage.sh CHECKOUT STAGE
#
# Runs one stage (0 to 5) of anthropics/rattle's rattle/bootstrap.sh in CHECKOUT, a clone of that repository.
# bootstrap.sh runs all six in one go, which takes four to six hours on 12 cores: longer than one GitHub-hosted job
# may run. .github/workflows/rattle-toolchain.yml runs each stage in its own job and carries the build between them,
# so this does what bootstrap.sh does for one stage and nothing else. It calls the functions of
# rattle/bootstrap/steps.sh in bootstrap.sh's order, and stage 5 does bootstrap.sh's closing check that stages 4 and 5
# are equal byte for byte. Keep it in step with upstream's bootstrap.sh when the pinned commit moves.
set -euo pipefail

checkout=$(realpath "$1")
stage=$2
cd "$checkout/rattle"
# shellcheck disable=SC1091 # upstream's file, read at run time
source bootstrap/steps.sh

# bootstrap.sh starts from empty stage folders; here each stage starts from the previous jobs' build.
rm -rf "build/stage$stage"
mkdir -p build/stage{1..5}
export ANTT_CACHE_DIR=$PWD/build/stage1/antt-cache

case $stage in
  0)
    build_antt
    generate_sources
    bootstrap/mounts/generate.sh
    ;;
  1)
    mkdir -p build/stage1
    compile_with_antt build/stage1/bootstrap
    ;;
  2)
    compile_with_prover build/stage1/bootstrap build/stage2
    build_image
    # shellcheck disable=SC2154 # steps.sh sets image
    link build/stage1/bootstrap build/stage2 rattle --image "$image"
    ;;
  3)
    optimize build/stage2/rattle build/stage3
    link build/stage2/rattle build/stage3 rattle --image "$image"
    ;;
  4 | 5)
    previous=$((stage - 1))
    optimize "build/stage$previous/rattle" "build/stage$stage" -O3 --profile compiler/cli/rattle/profile.txt
    link "build/stage$previous/rattle" "build/stage$stage" rattle --image "$image"
    ;;
  *)
    echo "usage: bootstrap-stage.sh CHECKOUT STAGE (0 to 5)" >&2
    exit 2
    ;;
esac

if [[ "$stage" = 5 ]]; then
  diff --recursive --brief build/stage4 build/stage5
  install build/stage5/rattle build/rattle
  echo "Stages 4 and 5 are equal. The compiler is build/rattle."
  sha256sum build/rattle
fi
