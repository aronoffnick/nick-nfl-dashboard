#!/usr/bin/env python3
"""Box-score results for Flyers grading. nflverse history only. No guessed stats."""
from __future__ import annotations

import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "pipeline"))

from nflboard.logic import name_key  # noqa: E402
from nflboard.store import data_dir, read_json, write_json  # noqa: E402


def build_results(root: Path, season: int, week: int) -> dict:
    folder = data_dir(root)
    history = read_json(folder / f"history-{season}.json") or {}
    inputs = read_json(folder / f"flyers-inputs-wk{week}.json") or {}
    wanted = {(name_key(player.get("name")), player.get("team")): player for player in inputs.get("players") or []}
    games = {}
    rows = []
    for game in history.get("games") or []:
        if int(game.get("week") or 0) != int(week):
            continue
        final = game.get("away", {}).get("points") is not None and game.get("home", {}).get("points") is not None
        for side_name, opp_name in (("away", "home"), ("home", "away")):
            side = game.get(side_name) or {}
            for player in ((side.get("playerBox") or {}).get("players") or []):
                key = (name_key(player.get("name")), side.get("abbr"))
                if key not in wanted:
                    continue
                source = wanted[key]
                played = any((player.get(stat) or 0) for stat in ("targets", "carries", "rec", "passAtt", "rushYds", "recYds"))
                rows.append({
                    "espnId": source.get("espnId"),
                    "gameId": source.get("gameId"),
                    "final": final,
                    "played": played,
                    "snaps": None,
                    "rushYds": player.get("rushYds"),
                    "recYds": player.get("recYds"),
                    "rec": player.get("rec"),
                    "passYds": player.get("passYds"),
                    "rushTD": player.get("rushTD"),
                    "recTD": player.get("recTD"),
                    "source": "nflverse",
                    "asOf": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                })
    return {"schemaVersion": 1, "season": season, "week": week, "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "players": rows}


def main():
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--season", type=int, default=2026)
    parser.add_argument("--week", type=int)
    parser.add_argument("--auto", action="store_true")
    args = parser.parse_args()
    weeks = [args.week] if args.week else []
    if not weeks:
        for path in data_dir(ROOT).glob("flyers-inputs-wk*.json"):
            digits = "".join(ch for ch in path.stem if ch.isdigit())
            if digits:
                weeks.append(int(digits))
    for week in weeks:
        payload = build_results(ROOT, args.season, week)
        path = data_dir(ROOT) / f"flyers-results-wk{week}.json"
        write_json(path, payload)
        print(f"wrote {path.name} ({len(payload['players'])} players)")


if __name__ == "__main__":
    main()
