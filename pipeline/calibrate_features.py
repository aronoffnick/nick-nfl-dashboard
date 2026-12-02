#!/usr/bin/env python3
"""Propose capped feature weights from graded `_feature_block` outcomes.

Reads calibration JSON files (or a directory of them) and writes a proposal.
It does not edit pipeline/feature-weights.json. Weights there stay at 0 with
the flag off until a proposal is copied on purpose.

Examples:
  python calibrate_features.py
  python calibrate_features.py dashboard/src/data/calibration-wk12.json --out proposal.json
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "pipeline"))

from nflboard.feature_grade import json_ready, propose_from_payloads  # noqa: E402
from nflboard.features import WEIGHTS_PATH  # noqa: E402
from nflboard.store import read_json  # noqa: E402


def _files(paths: list[Path]) -> list[Path]:
    found = []
    for path in paths:
        if path.is_dir():
            found.extend(sorted(path.glob("calibration-wk*.json")))
            found.extend(sorted(path.glob("feature-grade-wk*.json")))
        elif path.is_file():
            found.append(path)
    return found


def _load(paths: list[Path]) -> list:
    payloads = []
    for path in paths:
        try:
            payload = read_json(path)
        except (OSError, json.JSONDecodeError, ValueError, TypeError):
            payloads.append({"_unreadable": str(path)})
            continue
        if isinstance(payload, dict):
            payload = dict(payload)
            payload.setdefault("_source", str(path))
            payloads.append(payload)
    return payloads


def main(argv=None):
    parser = argparse.ArgumentParser(description="Propose capped feature weights from graded weeks. Does not edit feature-weights.json.")
    parser.add_argument("paths", nargs="*", type=Path, help="Calibration JSON files or a directory. Default: dashboard/src/data")
    parser.add_argument("--root", type=Path, help="Repository root used when no paths are given")
    parser.add_argument("--out", type=Path, help="Write the proposal here. Refuses feature-weights.json.")
    args = parser.parse_args(argv)
    paths = list(args.paths)
    if not paths:
        root = (args.root or ROOT).resolve()
        paths = [root / "dashboard" / "src" / "data"]
    payloads = _load(_files(paths))
    proposal = json_ready(propose_from_payloads(payloads))
    text = json.dumps(proposal, indent=2) + "\n"
    if args.out:
        target = args.out if args.out.is_absolute() else Path.cwd() / args.out
        if target.resolve() == WEIGHTS_PATH.resolve():
            raise SystemExit("Refusing to write pipeline/feature-weights.json. Pass a different --out path.")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)
    sys.stdout.write(text)
    return proposal


if __name__ == "__main__":
    main()
