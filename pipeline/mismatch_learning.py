#!/usr/bin/env python3
"""Archive each week's priced parlay legs and tune the mismatch cutoffs.

Prices are not fetched here. The archive reads the parlay file after the
existing getoddy and ESPN snapshot jobs have run.
"""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "pipeline"))

from nflboard.mismatch_learning import main  # noqa: E402

if __name__ == "__main__":
    main()
