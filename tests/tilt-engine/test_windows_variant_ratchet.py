# Copyright (c) 2026 Flisk Landscape contributors
# SPDX-License-Identifier: MIT
"""
Pytest wrapper for scripts/check-windows-ratchet.py. The pins and the counting live in that script, which
check:static runs in CI. This file keeps the same rules in the local pytest suite.
"""

import importlib.util
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
_spec = importlib.util.spec_from_file_location("check_windows_ratchet", REPO / "scripts" / "check-windows-ratchet.py")
ratchet = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(ratchet)


def test_unbranched_local_calls_do_not_grow():
    actual = ratchet.unbranched_counts()
    grew = {f: (actual.get(f, 0), ratchet.UNBRANCHED.get(f, 0)) for f in set(actual) | set(ratchet.UNBRANCHED)
            if actual.get(f, 0) > ratchet.UNBRANCHED.get(f, 0)}
    assert not grew, f"new unbranched engine calls (file: (actual, pinned)): {grew}"


def test_pins_are_tightened_when_calls_are_converted():
    actual = ratchet.unbranched_counts()
    slack = {f: (actual.get(f, 0), p) for f, p in ratchet.UNBRANCHED.items() if actual.get(f, 0) < p}
    assert not slack, f"lower these pins in scripts/check-windows-ratchet.py: {slack}"


def test_call_body_skips_parens_inside_strings():
    call = 'local("date +%s  # x)")'
    assert not ratchet.WINDOWS_MARK.search(ratchet.call_body(call, call.index("(")))
    call2 = 'local_resource("n", cmd="a (b)", serve_cmd_bat="c")'
    assert ratchet.WINDOWS_MARK.search(ratchet.call_body(call2, call2.index("(")))
