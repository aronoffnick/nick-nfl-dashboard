"""Board-margin moneyline probability and de-vigged value annotations.

The season-scoring logistic (scale 3.5) is the fallback when the frozen
board has no usable margin. A board margin uses the same curve as the
dashboard pick: ``1 / (1 + exp(-margin / 7))``. Leg ids stay ``ml:{abbr}``.

``annotate_value`` reads a price that is already on the leg. It never writes
``price`` or ``oppositePrice``, and a missing or one-sided quote is left
blank instead of being filled in.
"""
from __future__ import annotations

import math
from pathlib import Path

BOARD_SCALE = 7.0
SEASON_SCALE = 3.5
TOSSUP = 0.05
HIGH_CONFIDENCE_MIN = 0.40


def _finite(value):
    if isinstance(value, str):
        value = value.strip().replace("+", "")
        if not value:
            return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number):
        return None
    return number


def _price(value):
    number = _finite(value)
    if number is None or number == 0:
        return None
    if number == int(number):
        return int(number)
    return number


def _team(value):
    from nflboard.logic import norm_team

    return norm_team(value)


def logistic_win_prob(margin, scale):
    """Favorite win chance from an absolute margin. A toss-up is one half."""
    number = _finite(margin)
    width = _finite(scale)
    if number is None or width is None or width <= 0:
        return None
    magnitude = abs(number)
    if magnitude < TOSSUP:
        return 0.5
    return 1.0 / (1.0 + math.exp(-magnitude / width))


def american_implied(price):
    number = _price(price)
    if number is None:
        return None
    if number < 0:
        return (-number) / (-number + 100)
    return 100 / (number + 100)


def decimal_odds(price):
    number = _price(price)
    if number is None:
        return None
    if number > 0:
        return 1 + number / 100
    return 1 + 100 / -number


def parse_board_margin(board_margin, away, home, season_margin=None):
    """A usable board margin, or None when it cannot name a side.

    A dict may carry ``margin`` plus ``favorite`` or ``winnerAbbr``. A
    negative ``margin`` with no favorite is home minus away. A bare number
    is an absolute margin and borrows the season-scoring favorite. A tie,
    or a margin under half a tenth of a point, is a toss-up.
    """
    away_abbr = _team(away)
    home_abbr = _team(home)
    signed_season = _finite(season_margin)

    def pack(margin, favorite, tie, points):
        magnitude = abs(margin)
        if tie or magnitude < TOSSUP:
            return {"margin": magnitude, "favorite": None, "tie": True, "points": points}
        if favorite not in {away_abbr, home_abbr}:
            return None
        return {"margin": magnitude, "favorite": favorite, "tie": False, "points": points}

    if isinstance(board_margin, bool) or board_margin is None:
        return None
    if isinstance(board_margin, (int, float)):
        margin = _finite(board_margin)
        if margin is None or signed_season is None:
            return None
        favorite = home_abbr if signed_season >= 0 else away_abbr
        return pack(abs(margin), favorite, abs(margin) < TOSSUP, {})
    if not isinstance(board_margin, dict):
        return None

    margin = _finite(board_margin.get("margin"))
    if margin is None:
        margin = _finite(board_margin.get("board_margin"))
    signed = _finite(board_margin.get("signed"))
    if signed is None:
        signed = _finite(board_margin.get("homeMargin"))
    favorite = _team(board_margin.get("favorite") or board_margin.get("winnerAbbr") or board_margin.get("winner"))
    if margin is None and signed is not None:
        margin = signed
        if favorite not in {away_abbr, home_abbr}:
            favorite = home_abbr if signed >= 0 else away_abbr
    if margin is None:
        return None
    if margin < 0 and favorite not in {away_abbr, home_abbr}:
        favorite = away_abbr
        margin = abs(margin)
    points = {}
    for abbr, key in ((away_abbr, "awayPoints"), (home_abbr, "homePoints")):
        number = _finite(board_margin.get(key))
        if number is not None:
            points[abbr] = number
    magnitude = abs(margin)
    tie = bool(board_margin.get("tie")) or magnitude < TOSSUP
    if tie:
        return pack(magnitude, None, True, points)
    if favorite not in {away_abbr, home_abbr}:
        if signed_season is None:
            return None
        favorite = home_abbr if signed_season >= 0 else away_abbr
    return pack(magnitude, favorite, False, points)


def resolve_moneyline(away, home, season_margin, board_margin=None):
    """``(favorite, probability by abbr, source)`` or None when neither source works.

    ``season_margin`` is home points minus away points. ``source`` is
    ``board`` or ``season``. The season curve is the fallback.
    """
    away_abbr = _team(away)
    home_abbr = _team(home)
    if away_abbr is None or home_abbr is None:
        return None
    signed = _finite(season_margin)
    parsed = parse_board_margin(board_margin, away_abbr, home_abbr, signed)
    if parsed is not None:
        if parsed["tie"] or parsed["favorite"] is None:
            probs = {away_abbr: 0.5, home_abbr: 0.5}
            favorite = None
            favorite_prob = 0.5
        else:
            favorite = parsed["favorite"]
            favorite_prob = logistic_win_prob(parsed["margin"], BOARD_SCALE)
            probs = {
                abbr: favorite_prob if abbr == favorite else 1 - favorite_prob
                for abbr in (away_abbr, home_abbr)
            }
        return {
            "favorite": favorite,
            "favoriteProb": favorite_prob,
            "probs": probs,
            "margin": parsed["margin"],
            "source": "board",
            "points": parsed["points"],
        }
    if signed is None:
        return None
    favorite = home_abbr if signed >= 0 else away_abbr
    favorite_prob = 1 / (1 + math.exp(-abs(signed) / SEASON_SCALE))
    return {
        "favorite": favorite,
        "favoriteProb": favorite_prob,
        "probs": {
            abbr: favorite_prob if abbr == favorite else 1 - favorite_prob
            for abbr in (away_abbr, home_abbr)
        },
        "margin": abs(signed),
        "source": "season",
        "points": {},
    }


def board_margins_from_document(document) -> dict:
    """``AWAY-HOME`` → board margin, using the parlay abbreviations."""
    table = {}
    for game in (document or {}).get("games") or []:
        if not isinstance(game, dict):
            continue
        pick = game.get("pick") if isinstance(game.get("pick"), dict) else None
        if not pick:
            continue
        away = _team(game.get("away"))
        home = _team(game.get("home"))
        if not away or not home:
            continue
        parsed = parse_board_margin(pick, away, home)
        if parsed is None:
            continue
        table[f"{away}-{home}"] = parsed
    return table


def load_board_margins(root, week) -> dict:
    """Margins from ``board-wkN.json``. A missing file is an empty table."""
    from nflboard.store import data_dir, read_json

    try:
        week_number = int(week)
    except (TypeError, ValueError):
        return {}
    path = data_dir(Path(root)) / f"board-wk{week_number}.json"
    document = read_json(path)
    if not isinstance(document, dict):
        return {}
    return board_margins_from_document(document)


def _round(value, places=4):
    if value is None:
        return None
    return round(float(value), places)


def annotate_value(leg, thresholds=None):
    """Attach de-vigged probability, edge, EV, and the mismatch flag.

    Returns the annotation, or None when ``leg`` is not a dict. ``price`` and
    ``oppositePrice`` are only read. Two posted sides remove the vig. One
    posted side keeps the raw implied probability and leaves ``devig`` null.
    A missing price leaves the edge, EV, and mismatch null.
    """
    if not isinstance(leg, dict):
        return None
    from nflboard.mismatch_learning import classify_call

    price = _price(leg.get("price"))
    opposite = _price(leg.get("oppositePrice"))
    model = _finite(leg.get("p"))
    if model is not None and (model <= 0 or model >= 1):
        model = None
    implied = american_implied(price)
    other = american_implied(opposite)
    devig = None
    vig_removed = False
    if implied is not None and implied > 0 and other is not None and other > 0:
        devig = implied / (implied + other)
        vig_removed = True
    book = devig if devig is not None else (implied if implied is not None and implied > 0 else None)
    edge = None if model is None or book is None else model - book
    decimal = decimal_odds(price)
    ev = None
    if model is not None and decimal is not None and decimal > 1:
        ev = model * decimal - 1
    gap = None
    mismatch = None
    tag = None
    if price is not None and model is not None:
        gap = classify_call(model, price, opposite if opposite is not None else None, thresholds, leg.get("kind"))
        mismatch = gap is not None
        tag = None if gap is None else gap.get("tag")
    stored_gap = None
    if isinstance(gap, dict):
        stored_gap = {
            "edge": gap.get("edge"),
            "ratio": gap.get("ratio"),
            "bookProb": gap.get("bookProb"),
            "vigRemoved": vig_removed,
            "likely": gap.get("likely"),
            "big": gap.get("big"),
        }
    value = {
        "implied": _round(implied),
        "devig": _round(devig),
        "edge": _round(edge),
        "ev": _round(ev),
        "vigRemoved": vig_removed,
        "value": None if edge is None else edge > 1e-4,
        "mismatch": mismatch,
        "tag": tag,
        "gap": stored_gap,
    }
    leg["value"] = value
    if devig is not None:
        leg["market_p"] = _round(devig)
    elif implied is not None and leg.get("market_p") is None:
        leg["market_p"] = _round(implied)
    return value
