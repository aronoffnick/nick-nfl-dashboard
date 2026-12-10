"""Board-margin moneyline probability and de-vigged value annotations.

The season-scoring logistic (scale 3.5) is the fallback when the frozen
board has no usable margin. A board pick that carries ``pWin`` uses that
probability for both moneyline legs. A board margin with no ``pWin`` uses
``1 / (1 + exp(-margin / 7))``. Leg ids stay ``ml:{abbr}``.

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
# Same weight the breakout and touchdown surfaces use when a posted price exists.
MARKET_SHRINK = 0.65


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


def shrink_prob_to_market(model, price):
    """Blend a model probability toward the posted implied probability.

    ``MARKET_SHRINK`` is the book weight. No price, or a probability outside
    (0, 1), leaves the model number unchanged. The result is not written onto
    a leg that has no quote.
    """
    implied = american_implied(price)
    number = _finite(model)
    if implied is None or number is None or number <= 0 or number >= 1:
        return number
    return (1.0 - MARKET_SHRINK) * number + MARKET_SHRINK * implied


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
        packed = {"margin": magnitude, "favorite": favorite, "tie": False, "points": points}
        # The board's own pWin is the one win chance. A logistic of the margin
        # is only the fallback when the pick did not carry pWin.
        if isinstance(board_margin, dict):
            p_win = _finite(board_margin.get("pWin"))
            if p_win is not None and 0 < p_win < 1:
                packed["pWin"] = p_win
        return packed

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
    nested = board_margin.get("points") if isinstance(board_margin.get("points"), dict) else {}
    for abbr, key in ((away_abbr, "awayPoints"), (home_abbr, "homePoints")):
        number = _finite(board_margin.get(key))
        if number is None:
            number = _finite(nested.get(abbr))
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
            prob_source = "tie"
        else:
            favorite = parsed["favorite"]
            p_win = parsed.get("pWin")
            if p_win is not None:
                favorite_prob = p_win
                prob_source = "pWin"
            else:
                favorite_prob = logistic_win_prob(parsed["margin"], BOARD_SCALE)
                prob_source = "logistic"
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
            "probSource": prob_source,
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
        "probSource": "season",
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
    # A fresh quote replaces a stale market probability. No quote clears it.
    if devig is not None:
        leg["market_p"] = _round(devig)
    elif implied is not None:
        leg["market_p"] = _round(implied)
    else:
        leg.pop("market_p", None)
    return value


def fill_sibling_opposite(game) -> None:
    """Point each priced moneyline at the other team's posted price.

    A one-team quote is left alone. A stale opposite is replaced, not kept.
    """
    if not isinstance(game, dict):
        return
    priced = []
    for leg in game.get("legs") or []:
        if not isinstance(leg, dict):
            continue
        if leg.get("kind") != "ml" and leg.get("market") != "ML":
            continue
        if _price(leg.get("price")) is None:
            continue
        priced.append(leg)
    if len(priced) < 2:
        return
    for leg in priced:
        other = next((item for item in priced if item is not leg and item.get("team") != leg.get("team")), None)
        if other is None:
            leg.pop("oppositePrice", None)
            continue
        leg["oppositePrice"] = _price(other.get("price"))


def restamp_moneylines(game, board_margin) -> dict:
    """Rewrite moneyline probabilities from a board margin when one exists."""
    if not isinstance(game, dict):
        return game
    away = game.get("away")
    home = game.get("home")
    dash = dict(game.get("dashboard") or {})
    away_pts = _finite(dash.get("awayPoints"))
    home_pts = _finite(dash.get("homePoints"))
    season_margin = None if away_pts is None or home_pts is None else home_pts - away_pts
    resolved = resolve_moneyline(away, home, season_margin, board_margin)
    if resolved is None:
        return game
    points = resolved.get("points") or {}
    for leg in game.get("legs") or []:
        if not isinstance(leg, dict):
            continue
        if leg.get("kind") != "ml" and leg.get("market") != "ML":
            continue
        team = leg.get("team")
        if team not in (resolved.get("probs") or {}):
            continue
        places = 4 if resolved.get("probSource") == "pWin" else 3
        prob = round(float(resolved["probs"][team]), places)
        leg["p"] = prob
        leg["rating"] = int(round(prob * 100))
        if team in points:
            leg["center"] = round(float(points[team]), 1)
        annotate_value(leg)
    if resolved["source"] == "board":
        if away in points:
            dash["awayPoints"] = round(float(points[away]), 1)
        if home in points:
            dash["homePoints"] = round(float(points[home]), 1)
        if resolved.get("probSource") == "pWin":
            dash["note"] = "Win chance is the board pWin, the same number as the pre-kickoff board, not a sportsbook price."
        else:
            dash["note"] = "Win chance is a logistic of the board margin, not a sportsbook price."
    dash["favorite"] = resolved["favorite"]
    dash["margin"] = round(abs(float(resolved["margin"])), 1)
    dash["marginSource"] = resolved["source"]
    dash["boardMargin"] = round(abs(float(resolved["margin"])), 1) if resolved["source"] == "board" else None
    dash["win_prob_model"] = round(float(resolved["favoriteProb"]), 4)
    game["dashboard"] = dash
    return game


def shrink_priced_touchdowns(game) -> dict:
    """Pull every priced touchdown probability toward that posted price.

    ``modelProbRaw`` keeps the Poisson probability so a second pass does not
    shrink an already shrunk number. Breakouts read the same helper.
    """
    if not isinstance(game, dict):
        return game
    for side in game.get("sides") or []:
        for row in side.get("rows") or []:
            picks = []
            for slot in ("confident", "relativelySafe"):
                if isinstance(row.get(slot), dict):
                    picks.append(row[slot])
            picks.extend(pick for pick in (row.get("upside") or []) if isinstance(pick, dict))
            for pick in picks:
                prop = str(pick.get("prop") or "")
                if "2+" not in prop and "3+" not in prop:
                    continue
                price = pick.get("price")
                if price in (None, ""):
                    continue
                raw = pick.get("modelProbRaw", pick.get("modelProb"))
                shrunk = shrink_prob_to_market(raw, price)
                if shrunk is None or raw is None:
                    continue
                pick["modelProbRaw"] = raw
                pick["modelProb"] = round(float(shrunk), 3)
    return game
