#!/usr/bin/env python3
"""Save a static getoddy price snapshot into the week files.

The dashboard never calls this. A weekly run writes prices that are still
blank and leaves a saved price alone. `--refresh` and `--game-day` overwrite
saved prop prices from a new static snapshot and update priceSnapshot.asOf
and props_asof. Touchdowns keep getoddy's overall best book. Each touchdown
pick also stores flyersPrice and flyersBook from the best Flyers-supported
book on that same snapshot, so a later Flyers build does not drop a row
when the overall best book is unsupported. A parlay prop with no exact line uses the nearest quoted
line only when the gap is within the line_match tolerance, and that price
is marked nearest-line. A wider gap, or a player with no quote, stays blank.
A nearest-line price is refreshed with the snapshot rather than kept stale.
Moneyline and spread prices come from the saved team-odds file, not from
this snapshot. There is no live sportsbook feed.
"""
from __future__ import annotations

import argparse
import json
import sys
import urllib.request
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "pipeline"))

from flyers_books import REGULATED, book_key  # noqa: E402
from line_match import clear_nearest_line, is_nearest_line, stamp_nearest_line  # noqa: E402
from nflboard.correlation import rescore_parlay  # noqa: E402
from nflboard.logic import TEAM_NAMES, name_key, recompute_gaps  # noqa: E402
from nflboard.value import annotate_value  # noqa: E402
from nflboard.store import data_dir, read_json, write_json  # noqa: E402

SNAPSHOT_URL = "https://getoddy.com/api/snapshot"
PROPS_URL = "https://getoddy.com/api/props?game={game_id}"
ET = ZoneInfo("America/New_York")
BOOKS = {
    "espnbet": "theScore Bet", "draftkings": "DraftKings", "fanduel": "FanDuel",
    "fanatics": "Fanatics", "polymarket": "Polymarket", "betmgm": "BetMGM",
    "novig": "Novig", "caesars": "Caesars", "betrivers": "BetRivers",
    "hardrockbet": "Hard Rock", "fliff": "Fliff", "bovada": "Bovada", "kalshi": "Kalshi",
    "prophetx": "ProphetX", "pinnacle": "Pinnacle",
}
MARKET = {
    "Pass yds": "pass_yds", "Rush yds": "rush_yds", "Rec yds": "rec_yds", "Receptions": "receptions",
}


def american_text(value) -> str:
    number = int(round(float(value)))
    return f"+{number}" if number > 0 else str(number)


def as_of(stamp: str) -> str:
    parsed = datetime.fromisoformat(stamp.replace("Z", "+00:00")).astimezone(ET)
    clock = parsed.strftime("%I:%M %p").lstrip("0")
    return f"{parsed.strftime('%b')} {parsed.day}, {clock} ET"


def slug(away: str, home: str, day: str) -> str:
    def nick(abbr):
        return TEAM_NAMES.get(abbr, abbr).split()[-1].lower().replace(" ", "")
    return f"{nick(away)}-{nick(home)}-{day}"


def flyers_book_key(value) -> str | None:
    """Map a getoddy book id or label onto a Flyers-supported book."""
    raw = str(value or "")
    key = book_key(raw) or book_key(BOOKS.get(raw, raw))
    if key:
        return key
    compact = "".join(ch for ch in raw.lower() if ch.isalnum())
    if compact in {"williamhill", "williamhillus", "caesars", "caesarssportsbook"}:
        return "caesars"
    return None


def flyers_quote_from_side(side_row, fallback_price=None, fallback_book=None):
    """Best American price among Flyers-supported books on this getoddy side."""
    best = None
    for quote in (side_row or {}).get("quotes") or []:
        key = flyers_book_key(quote.get("book"))
        if not key:
            continue
        try:
            american = int(round(float(quote.get("american"))))
        except (TypeError, ValueError):
            continue
        if american == 0:
            continue
        label = REGULATED[key]
        if best is None or american > best["price"] or (american == best["price"] and label < best["book"]):
            best = {"price": american, "book": label}
    if best:
        return best
    key = flyers_book_key(fallback_book)
    if key and fallback_price not in (None, ""):
        try:
            return {"price": int(round(float(fallback_price))), "book": REGULATED[key]}
        except (TypeError, ValueError):
            return None
    return None


def quote_for(markets, market, player, side, line):
    rows = (markets or {}).get(market) or []
    target = name_key(player)
    side_key = "over" if str(side).lower() in {"over", "yes"} else "under"
    nearest = None
    for row in rows:
        if name_key(row.get("player")) != target:
            continue
        point = row.get("point")
        if nearest is None or abs(float(point) - float(line)) < abs(float(nearest.get("point")) - float(line)):
            nearest = row
        if abs(float(point) - float(line)) > 0.01:
            continue
        side_row = row.get(side_key) or {}
        price = side_row.get("bestAmerican")
        book = side_row.get("bestBook")
        if price is None or not book:
            return None
        found = {"price": int(round(float(price))), "book": BOOKS.get(book, book), "line": point}
        flyers = flyers_quote_from_side(side_row, found["price"], found["book"])
        if flyers:
            found["flyersPrice"] = flyers["price"]
            found["flyersBook"] = flyers["book"]
        other_key = "under" if side_key == "over" else "over"
        other = (row.get(other_key) or {}).get("bestAmerican")
        if other not in (None, "", 0):
            try:
                opposite = int(round(float(other)))
            except (TypeError, ValueError):
                opposite = None
            if opposite not in (None, 0):
                found["oppositePrice"] = opposite
        return found
    if nearest is not None and abs(float(nearest.get("point")) - float(line)) > 0.01:
        return {"mismatch": nearest.get("point")}
    return None


def _stamp_flyers_price(pick, found, refresh=False):
    """Keep Touchdowns on the overall best book and save the Flyers-supported price."""
    if not isinstance(pick, dict):
        return False
    changed = False
    flyers_price = found.get("flyersPrice") if isinstance(found, dict) else None
    flyers_book = found.get("flyersBook") if isinstance(found, dict) else None
    if flyers_price is not None and flyers_book:
        text = american_text(flyers_price)
        if pick.get("flyersPrice") != text or pick.get("flyersBook") != flyers_book:
            pick["flyersPrice"] = text
            pick["flyersBook"] = flyers_book
            changed = True
    elif refresh and ("flyersPrice" in pick or "flyersBook" in pick):
        pick.pop("flyersPrice", None)
        pick.pop("flyersBook", None)
        changed = True
    return changed


def _priced_picks(game) -> int:
    return sum(
        1 for side in game.get("sides") or [] for row in side.get("rows") or []
        for pick in [row.get("confident"), row.get("relativelySafe"), *(row.get("upside") or [])]
        if pick and pick.get("price") not in (None, "")
    )


def _team_market(leg) -> bool:
    """Moneyline and spread are repriced from the team-odds file, not getoddy."""
    kind = str(leg.get("kind") or "")
    market = str(leg.get("market") or "")
    return kind in {"ml", "spread", "ats"} or market in {"ML", "Spread", "ATS"}


def apply_td_prices(game, markets, when, url, refresh=False):
    filled = 0
    previous_asof = (game.get("priceSnapshot") or {}).get("asOf")
    for side in game.get("sides") or []:
        for row in side.get("rows") or []:
            picks = [row.get("confident"), row.get("relativelySafe"), *(row.get("upside") or [])]
            for pick in picks:
                if not pick or (not refresh and pick.get("price") not in (None, "")):
                    continue
                market, line, side_name = ("td", 0.5, "over") if pick.get("prop") == "Anytime TD" else ("td2", 1.5, "over") if pick.get("prop") == "2+ TDs" else (None, None, None)
                if market is None:
                    continue
                found = quote_for(markets, market, pick.get("player"), side_name, line)
                if not found or found.get("mismatch") is not None or "price" not in found:
                    # Keep a saved price, but do not stamp it with this refresh.
                    if refresh and pick.get("price") not in (None, "") and not pick.get("asOf") and previous_asof:
                        pick["asOf"] = previous_asof
                    continue
                price = american_text(found["price"])
                book = found["book"]
                flyers_changed = _stamp_flyers_price(pick, found, refresh=refresh)
                if pick.get("price") == price and pick.get("book") == book:
                    if refresh:
                        pick["asOf"] = when
                    if flyers_changed:
                        filled += 1
                    continue
                pick["price"] = price
                pick["book"] = book
                if refresh:
                    pick["asOf"] = when
                filled += 1
    note = "Refreshed from a static getoddy snapshot. Not a live price." if refresh else "Saved when the weekly job ran. Not a live price."
    if refresh:
        game["priceSnapshot"] = {
            "source": "getoddy.com best price across books",
            "url": url,
            "asOf": when,
            "playersPriced": _priced_picks(game),
            "note": note,
        }
    elif filled and not (game.get("priceSnapshot") or {}).get("asOf"):
        game["priceSnapshot"] = {
            "source": "getoddy.com best price across books",
            "url": url,
            "asOf": when,
            "playersPriced": filled,
            "note": note,
        }
    elif filled:
        game.setdefault("priceSnapshot", {})["playersPriced"] = _priced_picks(game)
    return filled


def _other_moneyline(moneylines, team):
    """The other team's posted moneyline, when that quote is actually there."""
    if not isinstance(moneylines, dict):
        return None
    for abbr, quote in moneylines.items():
        if abbr == team or not isinstance(quote, dict) or quote.get("price") in (None, ""):
            continue
        try:
            number = int(round(float(quote["price"])))
        except (TypeError, ValueError):
            continue
        if number != 0:
            return number
    return None


def _remember_opposite(leg, opposite):
    """Store a quoted other side. Returns True only when the value changes."""
    if opposite is None or not isinstance(leg, dict):
        return False
    if leg.get("oppositePrice") == opposite:
        return False
    leg["oppositePrice"] = opposite
    return True


def apply_parlay_prices(game, markets, when, moneylines, refresh=False):
    filled = 0
    for leg in game.get("legs") or []:
        if _team_market(leg):
            if (leg.get("kind") == "ml" or leg.get("market") == "ML") and _remember_opposite(leg, _other_moneyline(moneylines, leg.get("team"))):
                filled += 1
            if refresh or leg.get("price") not in (None, ""):
                continue
            quote = moneylines.get(leg.get("team"))
            if not quote:
                continue
            leg["price"] = quote["price"]
            leg["book"] = quote["book"]
            leg["price_str"] = f"{american_text(quote['price'])} {quote['book']}"
            leg["priced"] = True
            leg["asof"] = when
            filled += 1
            continue
        if not refresh and leg.get("price") not in (None, ""):
            continue
        market = MARKET.get(leg.get("market"))
        if not market or leg.get("line") is None:
            if refresh and clear_nearest_line(leg):
                filled += 1
            continue
        found = quote_for(markets, market, leg.get("player"), leg.get("side"), leg.get("line"))
        if not found:
            if refresh and clear_nearest_line(leg):
                filled += 1
            continue
        if found.get("mismatch") is not None:
            nearest_leg = is_nearest_line(leg)
            if refresh and leg.get("price") not in (None, "") and not nearest_leg:
                if not leg.get("flags"):
                    leg["flags"] = f"getoddy snapshot line is {found['mismatch']}"
                # Refresh moves props_asof. An open game requires every priced
                # leg to carry that clock, including a kept exact price whose
                # posted line has moved.
                leg["asof"] = when
                continue
            rows = (markets or {}).get(market) or []
            result = stamp_nearest_line(
                leg, rows, name_key=name_key, books=BOOKS, asof=when,
                market=leg.get("market"), refresh=refresh or nearest_leg,
            )
            if result == "wrote":
                filled += 1
            elif result == "rejected" and refresh and clear_nearest_line(leg, mismatch=found.get("mismatch")):
                filled += 1
            elif result == "rejected" and not leg.get("flags"):
                leg["flags"] = f"getoddy snapshot line is {found['mismatch']}"
            continue
        if is_nearest_line(leg):
            clear_nearest_line(leg)
        price = found["price"]
        book = found["book"]
        if found.get("oppositePrice") is not None and leg.get("oppositePrice") != found["oppositePrice"]:
            leg["oppositePrice"] = found["oppositePrice"]
            filled += 1
        if leg.get("price") == price and leg.get("book") == book and leg.get("asof") == when:
            continue
        leg["price"] = price
        leg["book"] = book
        leg["price_str"] = f"{american_text(price)} {book}"
        leg["priced"] = True
        leg["asof"] = when
        filled += 1
    for leg in game.get("legs") or []:
        annotate_value(leg)
    note = "Refreshed from a static getoddy snapshot. Not a live price." if refresh else "Saved when the weekly job ran. Not a live price."
    if refresh:
        snap = game.setdefault("snapshot", {})
        snap["props_asof"] = when
        snap["fetched_at"] = when
        snap["note"] = note
    elif filled and not (game.get("snapshot") or {}).get("props_asof"):
        game["snapshot"] = {"props_asof": when, "game_asof": when, "fetched_at": when, "note": note}
    recompute_gaps(game)
    rescore_parlay(game)
    return filled


def fetch_json(url: str):
    request = urllib.request.Request(url, headers={"User-Agent": "nick-nfl-dashboard-snapshot"})
    with urllib.request.urlopen(request, timeout=40) as response:
        return json.load(response)


def nfl_games(snapshot):
    for sport in snapshot.get("sports") or []:
        if sport.get("key") == "americanfootball_nfl":
            return sport.get("games") or []
    return []


def match_game(oddy_games, away, home):
    wanted = {TEAM_NAMES.get(away, away), TEAM_NAMES.get(home, home)}
    for game in oddy_games:
        names = {game.get("away"), game.get("home")}
        if names == wanted:
            return game
    return None


def moneyline_for(game):
    found = {}
    nick_to_abbr = {name: abbr for abbr, name in TEAM_NAMES.items()}
    for side in game.get("moneyline") or []:
        abbr = nick_to_abbr.get(side.get("name"))
        price = side.get("bestAmerican")
        book = side.get("bestBook")
        if abbr and price is not None and book:
            found[abbr] = {"price": int(round(float(price))), "book": BOOKS.get(book, book)}
    return found


def kickoff_on(game: dict, day) -> bool:
    raw = (game or {}).get("kickoffUtc")
    if not raw:
        return False
    stamp = datetime.fromisoformat(str(raw).replace("Z", "+00:00")).astimezone(ET)
    return stamp.date() == day


def price_week(root: Path, season: int, week: int, only_date=None, refresh: bool = False) -> int:
    folder = data_dir(root)
    td_path = folder / f"td-riskscale-wk{week}.json"
    parlay_path = folder / f"parlays-wk{week}.json"
    td = read_json(td_path)
    parlays = read_json(parlay_path)
    if not td or not parlays:
        print(f"week {week} files are missing. Nothing was priced.")
        return 0
    if only_date is not None and not any(kickoff_on(game, only_date) for game in td.get("games") or []):
        print(f"week {week} has no games on {only_date.isoformat()}. Prices left as saved.")
        return 0
    try:
        snapshot = fetch_json(SNAPSHOT_URL)
        oddy = nfl_games(snapshot)
    except Exception as exc:  # noqa: BLE001 — leave prices blank
        print(f"getoddy snapshot could not be fetched ({exc}). Prices left blank.")
        return 0
    filled = 0
    refreshed = False
    for game in td.get("games") or []:
        if only_date is not None and not kickoff_on(game, only_date):
            continue
        away, home = game["key"].split("@")
        oddy_game = match_game(oddy, away, home)
        if not oddy_game:
            print(f"{game['key']}: not in the getoddy slate. Prices left blank.")
            continue
        try:
            props = fetch_json(PROPS_URL.format(game_id=oddy_game["id"]))
        except Exception as exc:  # noqa: BLE001
            print(f"{game['key']}: props fetch failed ({exc}). Prices left blank.")
            continue
        when = as_of(props.get("at") or props.get("generatedAt") or snapshot.get("generatedAt"))
        day = datetime.fromisoformat(oddy_game["commence"].replace("Z", "+00:00")).astimezone(ET).date().isoformat()
        url = f"https://getoddy.com/nfl/games/{slug(away, home, day)}/props"
        markets = props.get("markets") or {}
        filled += apply_td_prices(game, markets, when, url, refresh=refresh)
        parlay_game = (parlays.get("games") or {}).get(f"{away}-{home}")
        if parlay_game:
            filled += apply_parlay_prices(parlay_game, markets, when, moneyline_for(oddy_game), refresh=refresh)
        refreshed = True
        print(f"{game['key']}: snapshot {when}")
    if filled or (refresh and refreshed):
        write_json(td_path, td)
        write_json(parlay_path, parlays)
    if refresh:
        print(f"refreshed {filled} prices from the static snapshot. asOf updated.")
    else:
        print(f"filled {filled} blank prices. Existing prices were kept.")
    return filled


def main():
    parser = argparse.ArgumentParser(description="Save a static getoddy snapshot for one week")
    parser.add_argument("--season", type=int, default=2026)
    parser.add_argument("--week", type=int)
    parser.add_argument("--auto", action="store_true")
    parser.add_argument("--game-day", action="store_true", help="Refresh prices on games kicking off today, Eastern time")
    parser.add_argument("--date", action="append", default=[], help="Eastern date YYYY-MM-DD. Repeat to refresh only those days.")
    parser.add_argument("--refresh", action="store_true", help="Overwrite saved prop prices from a new static snapshot and update asOf")
    parser.add_argument("--root", type=Path, default=ROOT)
    args = parser.parse_args()
    root = args.root.resolve()
    if args.date:
        if not args.week:
            raise SystemExit("--date needs --week")
        for raw in args.date:
            day = datetime.fromisoformat(raw).date()
            print(f"prices for {day.isoformat()}")
            price_week(root, args.season, args.week, only_date=day, refresh=True)
        return
    if args.game_day:
        today = datetime.now(ET).date()
        if args.week:
            weeks = [args.week]
        else:
            weeks = []
            for path in (data_dir(root)).glob("td-riskscale-wk*.json"):
                digits = "".join(ch for ch in path.stem if ch.isdigit())
                if digits:
                    weeks.append(int(digits))
        print(f"game-day prices for {today.isoformat()}")
        for week in sorted(set(weeks)):
            price_week(root, args.season, week, only_date=today, refresh=True)
        return
    weeks = [args.week] if args.week else []
    if args.auto or not weeks:
        from nflboard.fetch import paths_for
        from nflboard.logic import select_weeks
        import pandas as pd
        schedule = pd.read_csv(paths_for(args.season, root)["games"])
        weeks = select_weeks(schedule, args.season)["targets"]
    for week in weeks:
        price_week(root, args.season, week, refresh=args.refresh)


if __name__ == "__main__":
    main()
