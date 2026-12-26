#!/usr/bin/env python3
"""Backfill pre-game closing spreads from saved files and free ESPN summaries.

Existing team-odds and board spreads stay. Missing games are filled from the
ESPN summary pickcenter, which still has the DraftKings closing line after
kickoff. Started and finished games lock that number as closingSpread.
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "pipeline"))

from nflboard.store import data_dir, read_json, write_json  # noqa: E402
from team_odds import (  # noqa: E402
    _competition,
    _event_key,
    _event_state,
    _home_line,
    fetch_board,
    fetch_summary,
    game_from_pickcenter,
    lock_closing_spread,
)

ET = ZoneInfo("America/New_York")


def fetched_stamp() -> str:
    now = datetime.now(ET)
    return now.strftime("%b ") + str(now.day) + now.strftime(", %-I:%M %p ET")


def board_spreads(root: Path, week: int) -> dict:
    payload = read_json(data_dir(root) / f"board-wk{week}.json") or {}
    found = {}
    for game in payload.get("games") or []:
        if not isinstance(game, dict):
            continue
        away = game.get("away")
        home = game.get("home")
        spread = ((game.get("odds") or {}).get("spread") or {})
        if not away or not home or spread.get("homeLine") is None:
            continue
        moneyline = (game.get("odds") or {}).get("moneyline") or {}
        row = {
            "away": away,
            "home": home,
            "status": "pre",
            "source": "Saved board odds",
            "book": (game.get("odds") or {}).get("book") or "DraftKings",
            "asOf": (game.get("odds") or {}).get("asOf"),
            "spread": {
                "homeLine": spread.get("homeLine"),
                "awayLine": spread.get("awayLine", -float(spread["homeLine"])),
            },
        }
        home_line = float(spread["homeLine"])
        away_price = spread.get("awayPrice")
        home_price = spread.get("homePrice")
        if away_price is not None:
            row["spread"][away] = {"line": -home_line, "price": away_price, "book": row["book"]}
        if home_price is not None:
            row["spread"][home] = {"line": home_line, "price": home_price, "book": row["book"]}
        if moneyline.get("away") is not None and moneyline.get("home") is not None:
            row["moneyline"] = {
                away: {"price": moneyline.get("away"), "book": row["book"]},
                home: {"price": moneyline.get("home"), "book": row["book"]},
            }
        found[f"{away}-{home}"] = row
    return found


def has_spread_prices(row: dict | None) -> bool:
    if not isinstance(row, dict):
        return False
    spread = row.get("spread") if isinstance(row.get("spread"), dict) else {}
    away = spread.get(row.get("away"))
    home = spread.get(row.get("home"))
    def price(quote):
        if isinstance(quote, dict):
            return quote.get("price")
        return None
    return price(away) not in (None, "") and price(home) not in (None, "")


def has_moneyline(row: dict | None) -> bool:
    if not isinstance(row, dict):
        return False
    ml = row.get("moneyline") if isinstance(row.get("moneyline"), dict) else {}
    away = ml.get(row.get("away"))
    home = ml.get(row.get("home"))
    def price(quote):
        if isinstance(quote, dict):
            return quote.get("price")
        return quote
    return price(away) not in (None, "") and price(home) not in (None, "")


def merge_game(existing: dict | None, incoming: dict | None) -> dict | None:
    if existing and _home_line(existing) is not None:
        return existing
    if incoming and _home_line(incoming) is not None:
        if existing:
            kept = dict(existing)
            kept["spread"] = incoming["spread"]
            if incoming.get("moneyline") and not kept.get("moneyline"):
                kept["moneyline"] = incoming["moneyline"]
            if incoming.get("closingSpread"):
                kept["closingSpread"] = incoming["closingSpread"]
            return kept
        return incoming
    return existing or incoming


def backfill_week(root: Path, season: int, week: int, get_board=None, get_summary=None) -> dict:
    fetch = get_board or fetch_board
    summary = get_summary or fetch_summary
    stamp = fetched_stamp()
    board = fetch(season, week)
    path = data_dir(root) / f"team-odds-wk{week}.json"
    existing = read_json(path) or {
        "season": season,
        "week": week,
        "source": "ESPN scoreboard odds",
        "asOf": stamp,
        "games": {},
    }
    games = dict(existing.get("games") or {})
    from_board = board_spreads(root, week)
    populated = 0
    missing = []
    locked = 0
    for event in board.get("events") or []:
        comp = _competition(event)
        key = _event_key(comp)
        if not key:
            continue
        away, home = key.split("-", 1)
        state = _event_state(comp) or "pre"
        row = games.get(key)
        row = merge_game(row, from_board.get(key))
        board_row = from_board.get(key) or {}
        if row and not has_moneyline(row) and board_row.get("moneyline"):
            row = {**row, "moneyline": board_row["moneyline"]}
        if row and not has_spread_prices(row) and board_row.get("spread"):
            kept_line = _home_line(row)
            merged_spread = {**(row.get("spread") or {}), **board_row["spread"]}
            if kept_line is not None:
                merged_spread["homeLine"] = kept_line
                merged_spread["awayLine"] = -kept_line
            row = {**row, "spread": merged_spread}
        if _home_line(row) is None or not has_moneyline(row) or not has_spread_prices(row):
            try:
                pickcenter = (summary(str(event.get("id"))).get("pickcenter") or [None])[0]
            except Exception:
                pickcenter = None
            filled = game_from_pickcenter(away, home, pickcenter or {}, stamp, state)
            if _home_line(row) is None:
                row = merge_game(row, filled)
            elif filled:
                if filled.get("moneyline") and not has_moneyline(row):
                    row = {**row, "moneyline": filled["moneyline"]}
                if filled.get("spread") and not has_spread_prices(row):
                    kept_line = _home_line(row)
                    merged_spread = {**(row.get("spread") or {}), **filled["spread"]}
                    if kept_line is not None:
                        merged_spread["homeLine"] = kept_line
                        merged_spread["awayLine"] = -kept_line
                    row = {**row, "spread": merged_spread}
        if state == "post":
            try:
                pickcenter = (summary(str(event.get("id"))).get("pickcenter") or [None])[0]
            except Exception:
                pickcenter = None
            filled = game_from_pickcenter(away, home, pickcenter or {}, stamp, state)
            close_line = _home_line(filled)
            if close_line is not None:
                kept = dict(row or filled)
                spread = dict((filled or {}).get("spread") or {})
                if not spread:
                    spread = {"homeLine": close_line, "awayLine": -close_line}
                kept["spread"] = spread
                kept.pop("closingSpread", None)
                if filled.get("moneyline") and not has_moneyline(kept):
                    kept["moneyline"] = filled["moneyline"]
                row = kept
        if _home_line(row) is None:
            missing.append(key)
            if row:
                games[key] = row
            continue
        if state not in {"", "pre"}:
            row = lock_closing_spread(row, state)
            locked += 1
        games[key] = row
        populated += 1
    payload = {
        **existing,
        "season": season,
        "week": week,
        "source": existing.get("source") or "ESPN scoreboard odds",
        "asOf": existing.get("asOf") or stamp,
        "games": games,
    }
    write_json(path, payload)
    return {
        "week": week,
        "games": populated + len(missing),
        "populated": populated,
        "missing": missing,
        "locked": locked,
    }


def main():
    parser = argparse.ArgumentParser(description="Backfill closing spreads from free ESPN summaries")
    parser.add_argument("--season", type=int, default=2026)
    parser.add_argument("--from-week", type=int, default=1)
    parser.add_argument("--through-week", type=int, default=16)
    parser.add_argument("--root", type=Path, default=ROOT)
    args = parser.parse_args()
    reports = []
    for week in range(args.from_week, args.through_week + 1):
        report = backfill_week(args.root.resolve(), args.season, week)
        reports.append(report)
        miss = ",".join(report["missing"]) if report["missing"] else "none"
        print(
            f"week {report['week']}: {report['populated']}/{report['games']} populated, "
            f"missing {miss}, locked {report['locked']}"
        )
    print(json.dumps(reports, indent=2))


if __name__ == "__main__":
    main()
