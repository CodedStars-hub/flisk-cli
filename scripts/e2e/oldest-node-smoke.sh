#!/usr/bin/env bash
# Copyright (c) 2026 Flisk Landscape contributors
# SPDX-License-Identifier: MIT
# Installs a packed CLI with the Node.js on PATH and uses it: a project, a resource, doctor, a terminal screen and the
# demo without Docker. CI runs it on the oldest Node the package supports (docs/design/adr-node-20.md).
#   bash scripts/e2e/oldest-node-smoke.sh <flisk.tgz>     needs Tilt on PATH, util-linux `script`, and port 3000 free
set -euo pipefail

tarball="$(realpath "$1")"
work="$(mktemp -d)"
demo=""
cleanup() {
  # The demo leaves its services running after it ends, so stop them the way a user does.
  if [[ -n "$demo" ]]; then (cd "$HOME/.flisk/flisk-demo-native" && flisk down) >/dev/null 2>&1 || true; kill "$demo" 2>/dev/null || true; fi
  rm -rf "$work"
}
trap cleanup EXIT
fail() { echo "FAIL: $1"; [[ -z "${2:-}" ]] || cat "$2"; exit 1; }

export HOME="$work/home" CI=1
mkdir -p "$HOME" "$work/app" "$work/project"
echo "Node $(node --version)"

# engine-strict makes npm refuse a dependency that does not support this Node, instead of only warning.
cd "$work/app"
npm init -y >/dev/null
npm install --ignore-scripts --engine-strict --no-audit --no-fund "$tarball"
export PATH="$work/app/node_modules/.bin:$PATH"

cd "$work/project"
flisk --version
flisk project --yes >"$work/log" 2>&1 || fail "flisk project" "$work/log"
flisk resource orders-api --type backend --stack shop --yes >"$work/log" 2>&1 || fail "flisk resource" "$work/log"
flisk config verify

# Doctor exits 1 (not ready) where no stack can run. Only 2 or more is an error.
code=0
flisk doctor --json >"$work/doctor.json" 2>"$work/log" || code=$?
[[ "$code" -lt 2 ]] || fail "flisk doctor exited $code" "$work/log"
grep -q '"name":"Node.js"' "$work/doctor.json" || fail "doctor has no Node.js check" "$work/doctor.json"

# The screen needs a terminal, so `script` gives it one; q closes it.
code=0
(sleep 5; printf q; sleep 1) | timeout 20 script -qec "stty cols 120 rows 40; flisk ui" /dev/null >"$work/log" 2>&1 || code=$?
[[ "$code" -eq 0 ]] || fail "flisk ui exited $code" "$work/log"
grep -q OVERVIEW "$work/log" || fail "flisk ui drew no screen" "$work/log"

if curl -s --noproxy '*' -o /dev/null http://localhost:3000; then fail "port 3000 is already in use"; fi
flisk demo --no-docker >"$work/log" 2>&1 &
demo=$!
for _ in $(seq 60); do
  if curl -fsS --noproxy '*' -o /dev/null http://localhost:3000 2>/dev/null; then
    echo "PASS: the packed CLI works on Node $(node --version)"
    exit 0
  fi
  sleep 0.5
done
fail "the demo did not answer on port 3000" "$work/log"
