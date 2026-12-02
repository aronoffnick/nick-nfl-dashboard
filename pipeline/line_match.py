"""Match a model prop line to a saved book quote.

An exact line is not labeled. When the snapshot has no exact line, the nearest
quoted line for the same player and market can be saved when the gap is within
``max_line_gap``, and it is marked ``priceSource`` ``nearest-line`` with
``bookLine`` and ``lineDiff``. A wider gap stays blank. A row without a price
is not used. This module does not invent a number.
"""
from __future__ import annotations

from nflboard.distribution import recompute_at_line, restore_model_probability

EXACT_GAP = 0.01
NEAREST_FLAG = "nearest line, not the model line"
NEAREST_RATIO = 0.15
YARDS_FLOOR = 7.5
RECEPTIONS_FLOOR = 1.0
PASS_YARDS_FLOOR = 15.0


def _side_key(side) -> str:
    return "over" if str(side).lower() in {"over", "yes"} else "under"


def _number(value):
    number = round(float(value), 2)
    if abs(number - round(number)) < 1e-9:
        return int(round(number))
    return number


def _signed(value) -> str:
    number = _number(value)
    if number > 0:
        return f"+{number}"
    return str(number)


def american_text(value) -> str:
    number = int(round(float(value)))
    return f"+{number}" if number > 0 else str(number)


def _blank(value) -> bool:
    return value in (None, "")


def is_nearest_line(leg) -> bool:
    if not isinstance(leg, dict):
        return False
    return leg.get("priceSource") == "nearest-line" or leg.get("source") == "nearest-line"


def market_floor(market) -> float:
    key = str(market or "").strip().lower().replace("_", " ")
    if key in {"pass yds", "pass yards", "passing yards"}:
        return PASS_YARDS_FLOOR
    if key in {"receptions", "reception"}:
        return RECEPTIONS_FLOOR
    return YARDS_FLOOR


def max_line_gap(model_line, market) -> float:
    """Widest book-line gap that may still price this model line."""
    return max(abs(float(model_line)) * NEAREST_RATIO, market_floor(market))


def _opposite_american(row, side_key):
    """The other side of this posted line, when the book actually quoted it."""
    other = "under" if side_key == "over" else "over"
    side_row = (row or {}).get(other) or {}
    price = side_row.get("bestAmerican")
    if price is None:
        return None
    try:
        number = int(round(float(price)))
    except (TypeError, ValueError):
        return None
    if number == 0:
        return None
    return number


def _side_quote(row, side_key, books):
    point = row.get("point")
    side_row = row.get(side_key) or {}
    price = side_row.get("bestAmerican")
    book = side_row.get("bestBook")
    if point is None or price is None or not book:
        return None
    name = books.get(book, book) if books else book
    quote = {"price": int(round(float(price))), "book": name, "bookLine": _number(point)}
    opposite = _opposite_american(row, side_key)
    if opposite is not None:
        quote["oppositePrice"] = opposite
    return quote


def nearest_line_quote(rows, player, side, line, *, name_key, books=None, market=None):
    """Return the exact quote, the nearest quoted line, a too-far quote, or None.

    An exact posted line with no price stays None. A different line is not
    substituted for it. ``lineDiff`` is the book line minus the model line.
    A nearest quote whose gap is wider than ``max_line_gap`` is ``too-far``
    and is not a price.
    """
    target = name_key(player)
    side_key = _side_key(side)
    try:
        wanted = float(line)
    except (TypeError, ValueError):
        return None
    exact = []
    best = None
    for index, row in enumerate(rows or []):
        if not isinstance(row, dict) or name_key(row.get("player")) != target:
            continue
        try:
            gap = abs(float(row.get("point")) - wanted)
        except (TypeError, ValueError):
            continue
        if gap <= EXACT_GAP:
            exact.append(row)
            continue
        quote = _side_quote(row, side_key, books)
        if quote is None:
            continue
        if best is None or gap < best[0]:
            best = (gap, index, quote)
    if exact:
        for row in exact:
            quote = _side_quote(row, side_key, books)
            if quote is None:
                continue
            quote["priceSource"] = "exact"
            quote["lineDiff"] = 0
            return quote
        return None
    if best is None:
        return None
    quote = best[2]
    quote["lineDiff"] = _number(quote["bookLine"] - wanted)
    gap = abs(float(quote["bookLine"]) - wanted)
    if gap > max_line_gap(wanted, market) + 1e-9:
        quote["priceSource"] = "too-far"
        return quote
    quote["priceSource"] = "nearest-line"
    return quote


def price_text(quote, model_line) -> str:
    base = f"{american_text(quote['price'])} {quote['book']}"
    if quote.get("priceSource") != "nearest-line":
        return base
    return (
        f"{base} · nearest line {quote['bookLine']} "
        f"(model {_number(model_line)}, {_signed(quote['lineDiff'])})"
    )


def _merge_flag(existing) -> str:
    text = str(existing or "").strip()
    if not text or text.startswith("getoddy snapshot line is"):
        return NEAREST_FLAG
    if NEAREST_FLAG in text:
        return text
    return f"{text} · {NEAREST_FLAG}"


def _without_nearest_flag(existing, mismatch=None) -> str:
    parts = [part.strip() for part in str(existing or "").split("·")]
    kept = [
        part for part in parts
        if part and part != NEAREST_FLAG and not part.startswith("getoddy snapshot line is")
    ]
    if mismatch is not None:
        kept.append(f"getoddy snapshot line is {mismatch}")
    return " · ".join(kept)


def clear_nearest_line(leg, *, mismatch=None) -> bool:
    """Drop a nearest-line price so a stale book line is not kept. An exact price stays."""
    if not is_nearest_line(leg):
        return False
    flags = _without_nearest_flag(leg.get("flags"), mismatch)
    for field in ("price", "book", "bookLine", "lineDiff", "priceSource", "source", "price_str", "asof", "oppositePrice"):
        leg.pop(field, None)
    leg["price"] = None
    leg["priced"] = False
    restore_model_probability(leg)
    if flags:
        leg["flags"] = flags
    else:
        leg.pop("flags", None)
    return True


def stamp_nearest_line(leg, rows, *, name_key, books=None, asof=None, market=None, refresh=False) -> str:
    """Write a nearest-line price when the gap is inside the market tolerance.

    Returns ``wrote``, ``kept``, or ``rejected``. A saved price is left alone
    unless ``refresh`` is set. A too-far line and a missing quote are rejected
    and are not written. An exact quote is not written here.
    """
    if not isinstance(leg, dict) or (not refresh and not _blank(leg.get("price"))):
        return "rejected"
    quote = nearest_line_quote(
        rows, leg.get("player"), leg.get("side"), leg.get("line"),
        name_key=name_key, books=books, market=market if market is not None else leg.get("market"),
    )
    if not quote or quote.get("priceSource") != "nearest-line":
        return "rejected"
    same = (
        leg.get("price") == quote["price"]
        and leg.get("book") == quote["book"]
        and leg.get("bookLine") == quote["bookLine"]
        and leg.get("lineDiff") == quote["lineDiff"]
        and leg.get("priceSource") == "nearest-line"
        and leg.get("asof") == asof
    )
    if same:
        recompute_at_line(leg, quote["bookLine"])
        return "kept"
    leg["price"] = quote["price"]
    leg["book"] = quote["book"]
    leg["bookLine"] = quote["bookLine"]
    leg["lineDiff"] = quote["lineDiff"]
    # A new quote replaces the opposite price. A one-sided quote must not keep
    # the previous book's other side.
    if quote.get("oppositePrice") is not None:
        leg["oppositePrice"] = quote["oppositePrice"]
    else:
        leg.pop("oppositePrice", None)
    leg["priceSource"] = "nearest-line"
    leg["source"] = "nearest-line"
    leg["price_str"] = price_text(quote, leg.get("line"))
    leg["priced"] = True
    if asof:
        leg["asof"] = asof
    leg["flags"] = _merge_flag(leg.get("flags"))
    recompute_at_line(leg, quote["bookLine"])
    return "wrote"
