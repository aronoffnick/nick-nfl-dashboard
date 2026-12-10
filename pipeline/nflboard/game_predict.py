"""Game Predictor v3 pick margin. Mirrors dashboard/src/props/gamePredict.js.

The yardage projected score is unchanged. This adjusts the pick margin only:
rating, home field, a 3-point QB1-out downgrade, then the DraftKings blend.
"""
from __future__ import annotations

import math
import re

from nflboard.logic import name_key
from nflboard.qb_starters import starter_for

RULES_VERSION = "v3-2026-12-04"
HFA = 1.0
MODEL_WEIGHT = 0.25
MARKET_WEIGHT = 0.75
SIGMA = 12.5
TOSSUP = 0.5
QB1_OUT_PTS = 3.0
OUT_WORD = re.compile(r"\b(out|injured reserve|suspension|suspended)\b", re.I)
WATCH_WORD = re.compile(r"\b(questionable|doubtful)\b", re.I)


def normal_cdf(x: float) -> float:
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def season_passing_leader(games, abbr: str) -> dict | None:
    totals: dict[str, dict] = {}
    target = name_key(abbr)
    for game in games or []:
        if not isinstance(game, dict):
            continue
        for side in (game.get("away"), game.get("home")):
            if not isinstance(side, dict) or name_key(side.get("abbr")) != target:
                continue
            for player in ((side.get("playerBox") or {}).get("players") or []):
                try:
                    attempts = float(player.get("passAtt") or 0)
                except (TypeError, ValueError):
                    attempts = 0
                name = player.get("name")
                if attempts <= 0 or not name:
                    continue
                key = name_key(name)
                row = totals.setdefault(key, {"name": name, "attempts": 0.0})
                row["attempts"] += attempts
    if not totals:
        return None
    return max(totals.values(), key=lambda row: row["attempts"])


def _note_says_out(note: str) -> bool:
    text = str(note or "")
    if not OUT_WORD.search(text):
        return False
    if re.search(r"\bactive\b", text, re.I) and not re.search(r"\bout\b", text, re.I):
        return False
    return True


def qb1_situation(abbr: str, week: int, games, starters_path=None, status: str = "") -> dict:
    """3.0 points when the season passing leader is Out, IR, or Suspended.

    A named qb-starters override is the starter and wins over the ESPN QB1.
    Questionable and Doubtful set uncertain and do not move the margin.
    """
    leader = season_passing_leader(games, abbr)
    spec = starter_for(2026, week, abbr, starters_path)
    starter = (spec or {}).get("qb") or (leader or {}).get("name")
    qb1 = (leader or {}).get("name")
    base = {"downgrade": 0.0, "uncertain": False, "starter": starter, "qb1": qb1}
    if not qb1:
        return base
    text = str(status or "")
    if name_key(qb1) == name_key(starter):
        if WATCH_WORD.search(text):
            return {**base, "uncertain": True}
        return base
    hard_out = bool(OUT_WORD.search(text)) or (
        spec and name_key(spec.get("out")) == name_key(qb1) and _note_says_out(spec.get("note"))
    )
    if hard_out:
        return {**base, "downgrade": QB1_OUT_PTS}
    if WATCH_WORD.search(text):
        return {**base, "uncertain": True}
    return base


def spread_label(abbr: str | None, line) -> str | None:
    try:
        number = float(line)
    except (TypeError, ValueError):
        return None
    if not abbr or not math.isfinite(number):
        return None
    shown = int(number) if number.is_integer() else number
    sign = "+" if number > 0 else ""
    return f"{abbr} {sign}{shown}"


def finish_margin(model_margin: float, home_line, home_abbr: str | None, away_abbr: str | None, home_id=None, away_id=None, as_of=None) -> dict:
    try:
        market = None if home_line is None else -float(home_line)
    except (TypeError, ValueError):
        market = None
    has_market = market is not None and math.isfinite(market)
    blended = MODEL_WEIGHT * model_margin + MARKET_WEIGHT * market if has_market else model_margin
    model_only = not has_market
    tossup = abs(blended) < TOSSUP
    pick = not model_only and not tossup
    home_side = blended >= 0
    winner_abbr = home_abbr if home_side else away_abbr
    winner_id = home_id if home_side else away_id
    if not pick and not model_only:
        winner_abbr = None
        winner_id = None
    p_home = normal_cdf(blended / SIGMA)
    p_win = p_home if home_side else 1 - p_home
    return {
        "rulesVersion": RULES_VERSION,
        "modelMargin": round(model_margin, 3),
        "blendedMargin": round(blended, 3),
        "margin": round(abs(blended), 3),
        "modelOnly": model_only,
        "pickType": "pick" if pick else "no-pick",
        "tie": False,
        "winnerAbbr": winner_abbr,
        "winnerId": winner_id,
        "pWin": round(p_win, 4),
        "winProbPct": round(p_win * 100, 1),
        "spreadAtPick": spread_label(home_abbr, home_line) if has_market else None,
        "spreadSource": "ESPN scoreboard API (DraftKings lines)" if has_market else None,
        "asOf": as_of,
    }


def apply_pick(pick: dict, away: str, home: str, week: int, games, odds: dict | None, starters_path=None, away_id=None, home_id=None) -> dict:
    """QB1 downgrade, then the market blend. Measured backup efficiencies stay off this margin."""
    if not isinstance(pick, dict):
        return pick
    away_qb = qb1_situation(away, week, games, starters_path)
    home_qb = qb1_situation(home, week, games, starters_path)
    try:
        model = float(pick["modelMargin"]) if pick.get("modelMargin") is not None else float(pick["homePoints"]) - float(pick["awayPoints"])
    except (TypeError, ValueError, KeyError):
        return pick
    spread = (odds or {}).get("spread") if isinstance(odds, dict) else None
    home_line = spread.get("homeLine") if isinstance(spread, dict) else None
    try:
        posted = None if home_line is None else float(home_line)
    except (TypeError, ValueError):
        posted = None
    # A posted spread already moved for the quarterback news. Adding the
    # 3-point downgrade on top of that line double-counts it.
    if posted is None or not math.isfinite(posted):
        model = model + away_qb["downgrade"] - home_qb["downgrade"]
    finished = finish_margin(model, home_line, home, away, home_id or pick.get("homeId"), away_id or pick.get("awayId"), (odds or {}).get("asOf") if isinstance(odds, dict) else None)
    updated = dict(pick)
    updated.update(finished)
    updated["qb1Out"] = {"away": away_qb["downgrade"], "home": home_qb["downgrade"]}
    from nflboard.logic import market_implied_points

    total = (odds or {}).get("total") if isinstance(odds, dict) else None
    away_pts = market_implied_points(total, home_line, "away")
    home_pts = market_implied_points(total, home_line, "home")
    if away_pts is not None and home_pts is not None:
        updated["awayPoints"] = round(away_pts, 2)
        updated["homePoints"] = round(home_pts, 2)
    updated["source"] = pick.get("source") or "pre-kickoff"
    return updated
