#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Workspace oracle client — the implementation-under-test probe.

Produced at workspace init; implements the load_client contract:
``compute(params) -> dict``. Declares the strict liveness era: every
result carries ``liveness_marker: "alive"`` (a probe that cannot prove
it was alive has produced no evidence — routing is infra, never
business).

Mechanical checks over the params-named workspace artifact:

    artifact      workspace-relative path (required for the checks)
    sha256        expected hex digest -> ``artifact_sha256_matches``
    contains      literal substring    -> ``artifact_contains``

Unknown params degrade to a present/absent answer plus the digest —
never a fabricated verdict. Extend this file as the analysis matures
(the cadence fingerprints client bytes; distinct candidates are the
separation observation's input).
"""
import hashlib
from pathlib import Path

LIVENESS_CONTRACT = 2


def _ws_root():
    # the runner loads this module through a digest snapshot under /tmp,
    # so __file__ cannot locate the workspace; the loop's operating
    # convention is cwd == workspace (the tick probes cwd first), so the
    # locator ascends from cwd looking for the workspace markers.
    here = Path.cwd()
    for cand in (here, *here.parents[:4]):
        if (cand / "claim-register.yaml").is_file() or (
                (cand / "runs").is_dir() and (cand / "oracle").is_dir()):
            return cand
    return Path(__file__).resolve().parent.parent


def compute(params):
    params = params if isinstance(params, dict) else {}
    root = _ws_root()
    name = str(params.get("artifact") or "")
    out = {"liveness_marker": "alive", "probe": "init-scaffold"}
    if not name:
        return out
    path = (root / name) if not Path(name).is_absolute() else Path(name)
    out["artifact"] = name
    out["artifact_present"] = path.is_file()
    digest = None
    if path.is_file():
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
    out["artifact_sha256"] = digest
    expected = params.get("sha256")
    if expected:
        out["artifact_sha256_matches"] = (
            digest == str(expected).strip().lower())
    needle = params.get("contains")
    if needle:
        found = False
        if path.is_file():
            found = str(needle) in path.read_text(
                encoding="utf-8", errors="replace")
        out["artifact_contains"] = found
    return out
