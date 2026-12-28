#!/usr/bin/env python3
"""Grade picks-2026.json from history finals.

  python pipeline/grade_picks.py --season 2026
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "pipeline"))

from nflboard.grade_picks import grade_picks  # noqa: E402


def main():
    parser = argparse.ArgumentParser(description="Grade stored picks from verified finals")
    parser.add_argument("--season", type=int, default=2026)
    parser.add_argument("--root", type=Path, default=ROOT)
    args = parser.parse_args()
    summary = grade_picks(args.root.resolve(), args.season)
    print(json.dumps(summary, indent=2))
    return summary


if __name__ == "__main__":
    main()
