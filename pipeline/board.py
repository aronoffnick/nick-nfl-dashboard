#!/usr/bin/env python3
"""Write board-wkN.json from the pre-kickoff model and the week files already on disk.

  python pipeline/board.py --season 2026 --week 13
  python pipeline/board.py --season 2026 --auto

--auto freezes every week that still has a kickoff ahead, and any week that
already has a board file so passed kickoffs can lock. It does not invent a
board for a finished week that was never frozen.
"""
from __future__ import annotations

import argparse
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "pipeline"))

from nflboard.board import week_needs_freeze, weeks_on_disk, write_board  # noqa: E402


def main():
    parser = argparse.ArgumentParser(description="Freeze pre-kickoff board-wkN.json")
    parser.add_argument("--season", type=int, default=2026)
    parser.add_argument("--week", type=int)
    parser.add_argument("--auto", action="store_true")
    parser.add_argument("--root", type=Path, default=ROOT)
    args = parser.parse_args()
    if not args.week and not args.auto:
        parser.error("pass --week or --auto")
    root = args.root.resolve()
    now = datetime.now(timezone.utc)
    weeks = [args.week] if args.week else [week for week in weeks_on_disk(root) if week_needs_freeze(root, week, now)]
    if not weeks:
        print("no open week to freeze")
        return
    for week in weeks:
        write_board(root, args.season, week, now)


if __name__ == "__main__":
    main()
