#!/usr/bin/env python3
# Copyright (c) 2026 Flisk Landscape contributors
# SPDX-License-Identifier: MIT
"""
Static ratchet: engine local()/local_resource() calls must have a Windows path, or be pinned below.

Stdlib only, so it runs in CI's check:static job without pytest. The pins live in UNBRANCHED. Counts may only go
down: a new unbranched call fails, and so does a converted call that leaves its pin too high.
See docs/design/adr-native-windows-engine-portability.md. It does not prove the Windows branches work.
"""

import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
SCAN_ROOTS = [REPO / "runtime" / "engine", REPO / "runtime" / "discovery"]

UNBRANCHED = {
    "runtime/discovery/deterministic.star": 3,
    "runtime/discovery/discovery_orchestrator.star": 1,
    "runtime/discovery/json_manifest_scanner.star": 2,
    "runtime/discovery/libraries.star": 1,
    "runtime/discovery/manifest/normalize.star": 1,
    "runtime/discovery/native_windows.star": 4,
    "runtime/discovery/registry.star": 3,
    "runtime/discovery/resource_snapshot.star": 1,
    "runtime/engine/topologies/platform/docker/layers/l2_dependency_layers.star": 1,
    "runtime/engine/topologies/tilt/common/utils_deterministic.star": 3,
    "runtime/engine/topologies/tilt/resources/orchestrator/companion_resources.star": 1,
    "runtime/engine/topologies/tilt/resources/orchestrator/generators/manifest_resource.star": 5,
    # Not wired into the generated Tiltfile yet (see the decision doc, G1 progress).
    "runtime/engine/topologies/tilt/resources/watchers.star": 5,
}

CALL = re.compile(r"\b(local_resource|local)\(")
WINDOWS_MARK = re.compile(r"cmd_bat|command_bat|serve_cmd_bat|IS_NATIVE_WINDOWS")


def call_body(src: str, open_paren: int) -> str:
    """The text between the call's parentheses, skipping string literals."""
    depth = 0
    j = open_paren
    while j < len(src):
        c = src[j]
        if c in "\"'":
            j += 1
            while j < len(src) and src[j] != c:
                j += 2 if src[j] == "\\" else 1
        elif c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
            if depth == 0:
                return src[open_paren : j + 1]
        j += 1
    return src[open_paren:]


def unbranched_counts() -> dict:
    counts: dict = {}
    for root in SCAN_ROOTS:
        for path in sorted(root.rglob("*.star")):
            src = path.read_text(encoding="utf-8")
            rel = path.relative_to(REPO).as_posix()
            for match in CALL.finditer(src):
                line_start = src.rfind("\n", 0, match.start()) + 1
                if src[line_start : match.start()].lstrip().startswith("def "):
                    continue
                if WINDOWS_MARK.search(call_body(src, match.end() - 1)):
                    continue
                counts[rel] = counts.get(rel, 0) + 1
    return counts


def main() -> int:
    actual = unbranched_counts()
    files = set(actual) | set(UNBRANCHED)
    grew = {f: (actual.get(f, 0), UNBRANCHED.get(f, 0)) for f in files if actual.get(f, 0) > UNBRANCHED.get(f, 0)}
    slack = {f: (actual.get(f, 0), UNBRANCHED[f]) for f in UNBRANCHED if actual.get(f, 0) < UNBRANCHED[f]}
    if grew:
        print(f"New engine local() calls without a Windows path (file: (actual, pinned)): {grew}")
        print("Add cmd_bat/command_bat, or route through runtime/discovery/native_windows.star.")
    if slack:
        print(f"Converted call sites: lower these pins in scripts/check-windows-ratchet.py (file: (actual, pinned)): {slack}")
    if grew or slack:
        return 1
    print(f"windows ratchet ok: {sum(actual.values())} unbranched call(s) across {len(actual)} file(s), all pinned")
    return 0


if __name__ == "__main__":
    sys.exit(main())
