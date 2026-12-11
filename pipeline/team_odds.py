#!/usr/bin/env python3
"""Save a static ESPN moneyline and spread snapshot.

Fills blank team prices only. A getoddy price already on a parlay leg stays.
A moved total and spread is copied onto touchdown, parlay, and breakout
implied points, including games that are not kicking off today.
"""
from __future__ import annotations

import json
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
import sys
sys.path.insert(0, str(ROOT / "pipeline"))

from nflboard.logic import recompute_gaps  # noqa: E402
from nflboard.store import data_dir, read_json, write_json  # noqa: E402
from nflboard.value import annotate_value  # noqa: E402

API = "https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?dates={season}&seasontype=2&week={week}&limit=100"
ET = ZoneInfo("America/New_York")
# ESPN now sends "Draft Kings"; the saved files and the dashboard use one spelling.
PROVIDER_NAMES = {"draft kings": "DraftKings", "draftkings": "DraftKings"}


def norm(abbr: str) -> str:
    return {"WSH": "WAS", "LA": "LAR", "JAC": "JAX"}.get(abbr, abbr)


def american(text):
    if text is None or text == "":
        return None
    try:
        return int(str(text).replace("+", ""))
    except ValueError:
        return None


def close_odds(block, side):
    return american(((block or {}).get(side) or {}).get("close", {}).get("odds"))


def fetch_board(season: int, week: int) -> dict:
    url = API.format(season=season, week=week)
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def _competition(event: dict) -> dict:
    rows = event.get("competitions") or []
    return rows[0] if rows else {}


def _event_state(comp: dict) -> str:
    return str(((comp.get("status") or {}).get("type") or {}).get("state") or "")


def _event_key(comp: dict) -> str | None:
    sides = {row.get("homeAway"): row.get("team") or {} for row in comp.get("competitors") or []}
    away = norm((sides.get("away") or {}).get("abbreviation") or "")
    home = norm((sides.get("home") or {}).get("abbreviation") or "")
    if not away or not home:
        return None
    return f"{away}-{home}"


def started_keys(board: dict) -> set[str]:
    """Games that have kicked off. They stay on the scoreboard, but not as pre."""
    keys = set()
    for event in (board or {}).get("events") or []:
        comp = _competition(event)
        if _event_state(comp) in {"", "pre"}:
            continue
        key = _event_key(comp)
        if key:
            keys.add(key)
    return keys


def keep_started_odds(snapshot: dict, existing: dict | None, board: dict) -> dict:
    """Keep the last pre-kickoff odds for a game that has started or finished.

    A game-day pull only has games that have not kicked off. A started game is
    copied from the file already on disk, including its original asOf. A game
    still in the new pull takes the new line. Anything else is left out.
    """
    prior = (existing or {}).get("games") if isinstance(existing, dict) else None
    if not isinstance(prior, dict) or not prior:
        return snapshot
    fresh = snapshot.get("games") if isinstance(snapshot.get("games"), dict) else {}
    started = started_keys(board)
    merged = {}
    for key, row in prior.items():
        if key in fresh:
            merged[key] = fresh[key]
        elif key in started and isinstance(row, dict):
            merged[key] = row
    for key, row in fresh.items():
        if key not in merged:
            merged[key] = row
    return {**snapshot, "games": merged}


def parse_board(board: dict, season: int, week: int, fetched: str) -> dict:
    games = {}
    for event in board.get("events") or []:
        comp = _competition(event)
        if _event_state(comp) != "pre":
            continue
        odds = (comp.get("odds") or [None])[0]
        if not odds:
            continue
        key = _event_key(comp)
        if not key:
            continue
        away, home = key.split("-", 1)
        home_line = odds.get("spread")
        try:
            home_line = float(home_line)
        except (TypeError, ValueError):
            home_line = None
        provider_row = odds.get("provider") or {}
        provider = provider_row.get("displayName") or provider_row.get("name") or "ESPN"
        provider = PROVIDER_NAMES.get(provider.strip().lower(), provider)
        ml_away = close_odds(odds.get("moneyline"), "away")
        ml_home = close_odds(odds.get("moneyline"), "home")
        sp_away = close_odds(odds.get("pointSpread"), "away")
        sp_home = close_odds(odds.get("pointSpread"), "home")
        if ml_away is None and ml_home is None and home_line is None:
            continue
        total = odds.get("overUnder")
        try:
            total = float(total) if total is not None and total != "" else None
        except (TypeError, ValueError):
            total = None
        games[key] = {
            "away": away,
            "home": home,
            "status": "pre",
            "source": "ESPN scoreboard odds",
            "book": provider,
            "asOf": fetched,
            "moneyline": {
                away: None if ml_away is None else {"price": ml_away, "book": provider},
                home: None if ml_home is None else {"price": ml_home, "book": provider},
            },
            "spread": None if home_line is None else {
                "homeLine": home_line,
                "awayLine": -home_line,
                away: None if sp_away is None else {"line": -home_line, "price": sp_away, "book": provider},
                home: None if sp_home is None else {"line": home_line, "price": sp_home, "book": provider},
            },
        }
        if total is not None:
            games[key]["total"] = {"line": total, "book": provider, "asOf": fetched}
    return {
        "season": season,
        "week": week,
        "source": "ESPN scoreboard odds",
        "asOf": fetched,
        "games": games,
    }


def _price_str(price: int, book: str) -> str:
    shown = f"+{price}" if price > 0 else str(price)
    return f"{shown} {book}"


def _is_moneyline(leg: dict) -> bool:
    return leg.get("kind") == "ml" or leg.get("market") == "ML"


def _is_spread(leg: dict) -> bool:
    kind = str(leg.get("kind") or "")
    market = str(leg.get("market") or "")
    return kind in {"spread", "ats"} or market in {"Spread", "ATS"}


def _spread_sentence(odds: dict) -> str:
    spread = odds.get("spread") or {}
    bits = []
    for abbr in (odds.get("away"), odds.get("home")):
        quote = spread.get(abbr) or {}
        line = quote.get("line")
        price = quote.get("price")
        if line is None or price is None:
            continue
        number = int(line) if float(line).is_integer() else line
        shown = f"+{number}" if float(line) > 0 else str(number)
        book = quote.get("book") or odds.get("book") or "ESPN"
        shown_price = f"+{int(price)}" if int(price) > 0 else str(int(price))
        bits.append(f"{abbr} {shown} {shown_price} at {book}")
    return ", ".join(bits)


BLANK_PARLAY_DISCLAIMER = "Model estimates. No sportsbook prices were available, so every price is blank. Entertainment, not advice."
PRICED_PARLAY_DISCLAIMER = "Model estimates. Sportsbook prices come from a saved snapshot. Entertainment, not advice."


def _any_leg_priced(payload: dict) -> bool:
    for game in (payload.get("games") or {}).values():
        for leg in (game.get("legs") or []):
            if isinstance(leg, dict) and leg.get("price") not in (None, ""):
                return True
    return False


def sync_parlay_disclaimer(payload: dict) -> bool:
    """The file header has to match whether any leg actually has a price."""
    if not isinstance(payload, dict):
        return False
    changed = False
    text = PRICED_PARLAY_DISCLAIMER if _any_leg_priced(payload) else BLANK_PARLAY_DISCLAIMER
    if payload.get("disclaimer") != text:
        payload["disclaimer"] = text
        changed = True
    method = payload.get("method")
    if isinstance(method, str) and method.endswith("Prices are blank."):
        payload["method"] = method[: -len("Prices are blank.")] + "Prices stay blank until a saved snapshot is merged in."
        changed = True
    return changed


def apply_saved_team_odds(game: dict, odds: dict, refresh: bool = False) -> int:
    """Write moneyline and spread from a saved team-odds game.

    `prices.py` does not reprice these legs: it leaves them for this file.
    A weekly fill used to keep any price that was already saved, so a new
    ESPN/DraftKings snapshot updated team-odds and the opposite number, and
    the moneyline itself stayed on the older clock. A different snapshot
    price replaces that leg and stamps the snapshot `asOf`. The same price
    is left alone unless `refresh` is set, which also moves `game_asof`.
    Numbers come from `odds`; nothing is invented.
    """
    if not game or not odds:
        return 0
    when = odds.get("asOf")
    source = odds.get("source") or "ESPN scoreboard odds"
    changed = 0
    wrote_price = False
    for leg in game.get("legs") or []:
        if _is_moneyline(leg):
            quote = (odds.get("moneyline") or {}).get(leg.get("team"))
            line = None
        elif _is_spread(leg):
            spread = odds.get("spread") if isinstance(odds.get("spread"), dict) else None
            quote = (spread or {}).get(leg.get("team"))
            line = None if not quote else quote.get("line")
        else:
            continue
        if not quote or quote.get("price") is None:
            continue
        if _is_moneyline(leg) or _is_spread(leg):
            book_block = odds.get("moneyline") if _is_moneyline(leg) else (odds.get("spread") if isinstance(odds.get("spread"), dict) else None)
            other = None
            for abbr, side in (book_block or {}).items():
                if abbr in {leg.get("team"), "homeLine", "awayLine"} or not isinstance(side, dict):
                    continue
                if side.get("price") in (None, ""):
                    continue
                try:
                    other = int(round(float(side["price"])))
                except (TypeError, ValueError):
                    continue
                if other != 0:
                    break
            else:
                other = None
            if other not in (None, 0) and leg.get("oppositePrice") != other:
                leg["oppositePrice"] = other
                changed += 1
        price = int(quote["price"])
        book = quote.get("book") or odds.get("book")
        same = leg.get("price") == price and leg.get("book") == book and (line is None or leg.get("line") == line)
        if same and (not refresh or leg.get("asof") == when):
            continue
        leg["price"] = price
        leg["book"] = book
        leg["source"] = source
        leg["price_str"] = _price_str(price, book)
        leg["asof"] = when
        leg["priced"] = True
        if line is not None:
            leg["line"] = line
        wrote_price = True
        changed += 1
    for leg in game.get("legs") or []:
        if isinstance(leg, dict):
            annotate_value(leg)
    if (refresh or wrote_price) and isinstance(odds.get("moneyline"), dict):
        market = game.get("market")
        if not isinstance(market, dict):
            market = {}
            game["market"] = market
        market["moneyline"] = odds["moneyline"]
        if isinstance(odds.get("spread"), dict):
            market["spread"] = _spread_sentence(odds)
        changed += 1
    if changed and when:
        snap = game.setdefault("snapshot", {})
        if refresh or not snap.get("game_asof"):
            snap["game_asof"] = when
        blank_note = snap.get("note") in (None, "", "No price source available. Prices left blank.")
        if refresh or (wrote_price and blank_note):
            snap["note"] = "Moneyline and spread refreshed from the saved ESPN scoreboard snapshot. Not a live price."
        elif not snap.get("note"):
            snap["note"] = "Moneyline filled from an ESPN scoreboard snapshot where getoddy had none."
    if changed:
        recompute_gaps(game)
    return changed


def fill_parlay_moneylines(root: Path, week: int, snapshot: dict, refresh: bool = False) -> int:
    path = data_dir(root) / f"parlays-wk{week}.json"
    payload = read_json(path)
    if not payload:
        return 0
    filled = 0
    for key, game in (payload.get("games") or {}).items():
        book = (snapshot.get("games") or {}).get(key)
        if not book:
            continue
        filled += apply_saved_team_odds(game, book, refresh=refresh)
    disclaimer_changed = sync_parlay_disclaimer(payload)
    if filled or disclaimer_changed:
        write_json(path, payload)
    return filled


# No `dates=` year. That query reports week 18 (the previous season's January
# games) and was writing an empty team-odds-wk18.json on the weekly run.
LIVE_URL = "https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?seasontype=2&limit=100"


def _fetch_json(url: str) -> dict:
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def _parse_instant(value):
    if not value:
        return None
    text = str(value).replace("Z", "+00:00")
    try:
        stamp = datetime.fromisoformat(text)
    except ValueError:
        return None
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=timezone.utc)
    return stamp


def week_containing(payload: dict, moment: datetime) -> int | None:
    """Regular-season week whose calendar window contains `moment`."""
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    leagues = payload.get("leagues") or []
    calendar = []
    if leagues and isinstance(leagues[0], dict):
        calendar = leagues[0].get("calendar") or []
    for entry in calendar:
        if str(entry.get("value")) != "2":
            continue
        for week in entry.get("entries") or []:
            start = _parse_instant(week.get("startDate"))
            end = _parse_instant(week.get("endDate"))
            if start is None or end is None or not (start <= moment < end):
                continue
            try:
                return int(week.get("value"))
            except (TypeError, ValueError):
                return None
    return None


def current_and_next(season: int, get_json=None, today: datetime | None = None) -> list[int]:
    """The live week and the one after it. Week 18 has no following week."""
    fetch = get_json or _fetch_json
    moment = today or datetime.now(timezone.utc)
    payload = fetch(LIVE_URL)
    week = week_containing(payload, moment)
    if week is None:
        try:
            week = int((payload.get("week") or {}).get("number") or 0)
        except (TypeError, ValueError):
            week = 0
    if week < 1 or week > 18:
        raise SystemExit(f"ESPN scoreboard did not report a regular-season week (got {week}).")
    return [week, week + 1] if week < 18 else [week]


def odds_signature(snapshot: dict) -> dict:
    """Prices and lines, without the fetch timestamp."""
    games = {}
    for key, game in (snapshot.get("games") or {}).items():
        games[key] = {field: value for field, value in game.items() if field != "asOf"}
    return {
        "season": snapshot.get("season"),
        "week": snapshot.get("week"),
        "source": snapshot.get("source"),
        "games": games,
    }


def same_odds(left: dict | None, right: dict | None) -> bool:
    if not left or not right:
        return False
    return odds_signature(left) == odds_signature(right)


def _assign_number(row: dict, key: str, value: float) -> bool:
    current = row.get(key)
    try:
        if current is not None and abs(float(current) - value) < 0.001:
            return False
    except (TypeError, ValueError):
        pass
    row[key] = value
    return True


def _market_points(odds: dict | None) -> dict[str, tuple[str, str, float, float]]:
    from nflboard.logic import market_implied_points

    games = (odds or {}).get("games") if isinstance(odds, dict) else None
    if not isinstance(games, dict):
        return {}
    found = {}
    for key, game in games.items():
        if not isinstance(game, dict) or "-" not in str(key):
            continue
        spread = game.get("spread") if isinstance(game.get("spread"), dict) else {}
        total = game.get("total") if isinstance(game.get("total"), dict) else {}
        away, home = str(key).split("-", 1)
        away_pts = market_implied_points(total.get("line"), spread.get("homeLine"), "away")
        home_pts = market_implied_points(total.get("line"), spread.get("homeLine"), "home")
        if away_pts is None or home_pts is None:
            continue
        found[str(key)] = (away, home, round(float(away_pts), 2), round(float(home_pts), 2))
    return found


def sync_market_implied_points(root: Path, week: int, odds: dict | None = None) -> int:
    """Write the posted total and spread onto touchdowns, parlays, and breakouts.

    Game-day rebuilds only the games kicking off today. A line that moves on a
    later game still updates team odds and the board. The old team total then
    stays on the other files, and the week implied-points check fails.
    """
    folder = data_dir(root)
    if odds is None:
        odds = read_json(folder / f"team-odds-wk{week}.json")
    points = _market_points(odds)
    if not points:
        return 0
    changed: set[str] = set()

    td_path = folder / f"td-riskscale-wk{week}.json"
    td = read_json(td_path)
    td_changed = False
    for game in (td or {}).get("games") or []:
        if not isinstance(game, dict):
            continue
        key = str(game.get("key") or "")
        pair = key.replace("@", "-", 1)
        row = points.get(pair)
        if not row:
            continue
        _away, _home, away_pts, home_pts = row
        by_offense = {_away: away_pts, _home: home_pts}
        moved = False
        for side in game.get("sides") or []:
            if not isinstance(side, dict) or side.get("offense") not in by_offense:
                continue
            if _assign_number(side, "impliedTeamPoints", by_offense[side["offense"]]):
                side["impliedPointsSource"] = "market"
                moved = True
        if moved:
            td_changed = True
            changed.add(pair)
    if td_changed:
        write_json(td_path, td)

    parlay_path = folder / f"parlays-wk{week}.json"
    parlays = read_json(parlay_path)
    parlay_changed = False
    for key, game in ((parlays or {}).get("games") or {}).items():
        row = points.get(str(key))
        if not row or not isinstance(game, dict):
            continue
        away, home, away_pts, home_pts = row
        moved = False
        dashboard = game.get("dashboard")
        if isinstance(dashboard, dict):
            moved = _assign_number(dashboard, "awayPoints", away_pts) or moved
            moved = _assign_number(dashboard, "homePoints", home_pts) or moved
        for leg in game.get("legs") or []:
            if not isinstance(leg, dict) or not _is_moneyline(leg) or leg.get("center") is None:
                continue
            target = away_pts if leg.get("team") == away else home_pts if leg.get("team") == home else None
            # Leg centers are stored to one decimal, the same rounding build_week uses.
            if target is not None and _assign_number(leg, "center", round(target, 1)):
                moved = True
        if moved:
            parlay_changed = True
            changed.add(str(key))
    if parlay_changed:
        write_json(parlay_path, parlays)

    breakout_path = folder / f"breakout-wk{week}.json"
    breakout = read_json(breakout_path)
    by_side = {}
    for key, (away, home, away_pts, home_pts) in points.items():
        by_side[(away, home)] = (key, away_pts)
        by_side[(home, away)] = (key, home_pts)
    breakout_changed = False
    for bucket in ("players", "candidates"):
        for row in (breakout or {}).get(bucket) or []:
            if not isinstance(row, dict):
                continue
            found = by_side.get((row.get("team"), row.get("opponent")))
            if not found:
                continue
            key, implied = found
            if _assign_number(row, "implied", implied):
                breakout_changed = True
                changed.add(key)
    if breakout_changed:
        write_json(breakout_path, breakout)
    return len(changed)


def save_week(root: Path, season: int, week: int, fetched: str, board: dict | None = None, refresh: bool = False) -> dict:
    payload = board if board is not None else fetch_board(season, week)
    snapshot = parse_board(payload, season, week, fetched)
    path = data_dir(root) / f"team-odds-wk{week}.json"
    existing = read_json(path)
    fresh = set((snapshot.get("games") or {}))
    snapshot = keep_started_odds(snapshot, existing, payload)
    if not snapshot.get("games"):
        print(f"week {week} has no odds to save. Not writing {path.name}.")
        return snapshot
    if same_odds(existing, snapshot):
        print(f"{path.relative_to(root)} already has these lines. Left the file as saved.")
    else:
        write_json(path, snapshot)
        carried = len(set(snapshot["games"]) - fresh)
        note = f"{len(snapshot['games'])} games"
        if carried:
            note += f", {carried} kept from before kickoff"
        print(f"wrote {path.relative_to(root)} ({note})")
    filled = fill_parlay_moneylines(root, week, snapshot, refresh=refresh)
    print(f"{filled} moneylines filled" if refresh else f"{filled} blank moneylines filled")
    synced = sync_market_implied_points(root, week, snapshot)
    if synced:
        print(f"implied points updated on {synced} games")
    return snapshot


def main():
    import argparse
    parser = argparse.ArgumentParser(description="Save ESPN moneyline and spread snapshots")
    parser.add_argument("--season", type=int, default=2026)
    parser.add_argument("--week", type=int)
    parser.add_argument("--auto", action="store_true")
    parser.add_argument("--current", action="store_true", help="Save the live ESPN week only")
    parser.add_argument("--refresh", action="store_true", help="Overwrite saved moneyline and spread prices. Prop and touchdown prices stay.")
    parser.add_argument("--root", type=Path, default=ROOT)
    args = parser.parse_args()
    if not args.week and not args.auto and not args.current:
        parser.error("pass --week, --auto, or --current")
    fetched = datetime.now(ET).strftime("%b ") + str(datetime.now(ET).day) + datetime.now(ET).strftime(", %-I:%M %p ET")
    if args.current:
        weeks = [current_and_next(args.season)[0]]
    elif args.auto:
        weeks = current_and_next(args.season)
    else:
        weeks = [args.week]
    for week in weeks:
        save_week(args.root.resolve(), args.season, week, fetched, refresh=args.refresh)


if __name__ == "__main__":
    main()
