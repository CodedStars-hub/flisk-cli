#!/usr/bin/env bash
# Copyright (c) 2026 Flisk Landscape contributors
# SPDX-License-Identifier: MIT
#
# smoke.sh ARCHIVE
#
# Checks a Rattle toolchain archive the way a Flisk user meets it: unpacks it, writes the backend that
# `flisk resource <name> --type backend --language rattle` scaffolds (cli/src/backend-languages/rattle.ts), builds it
# with rattle-build, starts it and checks its routes, its PORT handling and its CORS rule.
set -euo pipefail

archive=$(realpath "$1")
repo=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d)
trap 'kill "${pid:-}" 2>/dev/null || true; rm -rf "$work"' EXIT

mkdir -p "$work/toolchain" "$work/app"
tar -xzf "$archive" -C "$work/toolchain" --strip-components=1
# shellcheck disable=SC2016 # the script is TypeScript for bun, not shell
WORK_APP=$work/app bun -e '
  const { rattleBackendProvider } = await import(process.argv[1]);
  for (const file of rattleBackendProvider.createFiles("smoke-api")) await Bun.write(`${process.env.WORK_APP}/${file.filename}`, file.content);
' "$repo/cli/src/backend-languages/rattle.ts"

(cd "$work/app" && "$work/toolchain/bin/rattle-build" src/main.rt app)

PORT=4317 "$work/app/app" & pid=$!
for _ in $(seq 1 100); do curl -fsS http://127.0.0.1:4317/health >/dev/null 2>&1 && break; sleep 0.1; done

fail() { echo "smoke: $*" >&2; exit 1; }
health=$(curl -fsS http://127.0.0.1:4317/health) || fail "GET /health did not answer"
[[ "$health" = '{"status":"ok","service":"smoke-api"}' ]] || fail "GET /health returned $health"
root=$(curl -fsS http://127.0.0.1:4317/) || fail "GET / did not answer"
[[ "$root" = '{"service":"smoke-api","version":"1.0.0","endpoints":["/health"]}' ]] || fail "GET / returned $root"
[[ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4317/nope)" = 404 ]] || fail "an unknown path is not a 404"
[[ "$(curl -s -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:4317/health)" = 405 ]] || fail "POST is not a 405"
curl -fsS -D - -o /dev/null -H 'Origin: http://app.shop.localhost:8080' http://127.0.0.1:4317/health |
  grep -qi '^access-control-allow-origin: http://app.shop.localhost:8080' || fail "a local frontend origin got no CORS header"
if curl -fsS -D - -o /dev/null -H 'Origin: http://evil.com' http://127.0.0.1:4317/health | grep -qi '^access-control-allow-origin'; then
  fail "another origin got a CORS header"
fi
echo "smoke: the scaffolded Rattle backend builds and serves /health, / and its CORS rule"
