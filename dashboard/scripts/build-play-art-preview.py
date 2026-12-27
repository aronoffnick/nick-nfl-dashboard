#!/usr/bin/env python3
"""Build the Week 16 play-art slice from verified free data.

Reads the two-viewport nflverse extract plus existing dashboard coverage and
Matchup Lab files. Writes dashboard/src/data/play-art-preview-wk16.json.
Does not invent coverage mixes, routes, or player stats.
Out, IR, and Doubtful players from the live status feed are left off.
"""
from __future__ import annotations

import argparse
import json
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_PBP = Path(
    "/home/ubuntu/.cursor/projects/agent-repos-nick-nfl-dashboard/uploads/two-viewport-pbp-2026_d30b.json"
)
COVERAGE = ROOT / "src/data/coverage-wk16.json"
PROP_ZONES = ROOT / "src/data/prop-zones-wk16.json"
OUT = ROOT / "src/data/play-art-preview-wk16.json"
STATUS_URL = "https://nick-nfl-dashboard.vercel.app/api/status"
OUT_STATUSES = {"out", "ir", "injured reserve", "doubtful", "inactive"}

STARTER_SLOTS = (
    ("wrDeep", "X", "left"),
    ("wrMid", "Z", "right"),
    ("teShort", "TE", "left-inside"),
    ("qb", "QB", "backfield"),
    ("rb", "RB", "backfield"),
)


def compact_split(split: dict | None) -> dict | None:
    if not split:
        return None
    keys = (
        "pass_attempts",
        "completions",
        "sacks",
        "pass_yards",
        "pass_tds",
        "ints",
        "air_yards",
        "carries",
        "rush_yards",
        "rush_tds",
        "epa_per_dropback",
        "targets",
        "receptions",
        "rec_yards",
        "rec_tds",
        "yac",
        "end_zone_targets",
        "touches",
        "rz_target_share",
        "rz_carry_share",
    )
    out = {key: split.get(key) for key in keys if key in split}
    return out or None


def compact_totals(totals: dict | None) -> dict | None:
    if not totals:
        return None
    keys = (
        "plays",
        "pass_plays",
        "targets",
        "pass_yards",
        "pass_tds",
        "rush_attempts",
        "rush_yards",
        "rush_tds",
        "epa_per_play",
        "pass_rate",
        "td_rate_per_play",
        "end_zone_targets",
        "end_zone_tds",
    )
    return {key: totals.get(key) for key in keys if key in totals}


def headshot(espn_id) -> str | None:
    text = str(espn_id or "")
    return f"https://a.espncdn.com/i/headshots/nfl/players/full/{text}.png" if text.isdigit() else None


def player_index(players: list[dict]) -> dict[str, dict]:
    by_espn = {}
    for row in players:
        espn = str(row.get("espn_id") or "")
        if espn:
            by_espn[espn] = row
    return by_espn


def load_out_ids() -> set[str]:
    try:
        with urllib.request.urlopen(STATUS_URL, timeout=20) as response:
            payload = json.loads(response.read().decode())
    except Exception:
        return set()
    out = set()
    for team in (payload.get("teams") or {}).values():
        for row in team.get("out") or []:
            status = str(row.get("status") or "").strip().lower()
            espn = str(row.get("id") or "")
            if espn and status in OUT_STATUSES:
                out.add(espn)
    return out


def slot_receiver(team: str, taken: set[str], players: list[dict], out_ids: set[str]) -> dict | None:
    candidates = []
    for row in players:
        if row.get("team") != team or row.get("position") != "WR":
            continue
        espn = str(row.get("espn_id") or "")
        if not espn or espn in taken or espn in out_ids:
            continue
        targets = ((row.get("splits") or {}).get("midfield") or {}).get("targets") or 0
        candidates.append((targets, row.get("name") or "", row))
    if not candidates:
        return None
    candidates.sort(key=lambda item: (-item[0], item[1]))
    return candidates[0][2]


def formation_player(card: dict, role: str, align: str, source: dict | None) -> dict:
    espn = str(card.get("espnId") or card.get("espn_id") or "")
    splits = (source or {}).get("splits") or {}
    return {
        "id": espn or card.get("name"),
        "espnId": espn or None,
        "name": card.get("name"),
        "position": card.get("position") or (source or {}).get("position"),
        "role": role,
        "align": align,
        "roleBadge": card.get("roleBadge"),
        "primaryCorner": card.get("primaryCorner"),
        "shadowRiskProxy": bool(card.get("shadowRiskProxy")),
        "headshotUrl": card.get("headshotUrl") or headshot(espn),
        "liveStatus": (source or {}).get("live_status"),
        "splits": {
            "midfield": compact_split(splits.get("midfield")),
            "red_zone": compact_split(splits.get("red_zone")),
        },
    }


def offense_side(view: dict, team: str, players: list[dict], by_espn: dict[str, dict], out_ids: set[str]) -> dict:
    taken = set()
    formation = []
    for slot, role, align in STARTER_SLOTS:
        card = (view.get("players") or {}).get(slot) or {}
        espn = str(card.get("espnId") or "")
        if espn and espn in out_ids:
            continue
        if espn:
            taken.add(espn)
        if card.get("name"):
            formation.append(formation_player(card, role, align, by_espn.get(espn)))
    extra = slot_receiver(team, taken, players, out_ids)
    if extra:
        formation.insert(
            2,
            formation_player(
                {
                    "name": extra.get("name"),
                    "position": extra.get("position"),
                    "espn_id": extra.get("espn_id"),
                    "headshotUrl": headshot(extra.get("espn_id")),
                },
                "SL",
                "slot",
                extra,
            ),
        )
    overlay = view.get("tacticalOverlay") or {}
    scheme = overlay.get("coverageScheme") or {}
    return {
        "offense": view.get("offense"),
        "defense": view.get("defense"),
        "offenseName": view.get("offenseName"),
        "defenseName": view.get("defenseName"),
        "players": formation,
        "blitzRatePct": overlay.get("blitzRatePct"),
        "blitzRateRank": overlay.get("blitzRateRank"),
        "manRatePct": scheme.get("manRatePct"),
        "zoneRatePct": scheme.get("zoneRatePct"),
        "singleHighRatePct": scheme.get("singleHighRatePct"),
        "twoHighRatePct": scheme.get("twoHighRatePct"),
        "manRank": scheme.get("manRank"),
        "zoneRank": scheme.get("zoneRank"),
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--pbp", type=Path, default=DEFAULT_PBP)
    args = parser.parse_args()
    pbp = json.loads(args.pbp.read_text())
    coverage = json.loads(COVERAGE.read_text())
    prop_zones = json.loads(PROP_ZONES.read_text())
    by_espn = player_index(pbp["players"])
    out_ids = load_out_ids()
    games = []
    for matchup in pbp["week16_matchups"]:
        key = matchup["game_key"]
        lab = (prop_zones.get("matchupLab") or {}).get("games", {}).get(key) or {}
        cov = (coverage.get("games") or {}).get(key) or {}
        sides = []
        for side_key, lab_key in (
            ("away_off_vs_home_def", "awayOffense"),
            ("home_off_vs_away_def", "homeOffense"),
        ):
            raw = matchup[side_key]
            view = lab.get(lab_key) or {}
            offense = raw["offense"]
            defense = raw["defense"]
            mix_row = ((cov.get("offenses") or {}).get(offense) or {})
            side = offense_side(view, offense, pbp["players"], by_espn, out_ids)
            side.update(
                {
                    "coverageMix": mix_row.get("mix"),
                    "coverageMixNote": mix_row.get("mixNote") or ("unavailable" if not mix_row.get("mix") else None),
                    "coverageStaleFrom": mix_row.get("staleFrom"),
                    "offenseViewports": {
                        "midfield": compact_totals((raw.get("offense_viewports") or {}).get("midfield")),
                        "red_zone": compact_totals((raw.get("offense_viewports") or {}).get("red_zone")),
                    },
                    "defenseViewportsAllowed": {
                        "midfield": compact_totals((raw.get("defense_viewports_allowed") or {}).get("midfield")),
                        "red_zone": compact_totals((raw.get("defense_viewports_allowed") or {}).get("red_zone")),
                    },
                }
            )
            sides.append(side)
        games.append(
            {
                "gameKey": key,
                "gameId": matchup.get("game_id"),
                "away": matchup.get("away"),
                "home": matchup.get("home"),
                "gameday": matchup.get("gameday"),
                "weekday": matchup.get("weekday"),
                "kickoffEt": matchup.get("kickoff_et"),
                "kickoffUtc": lab.get("kickoffUtc"),
                "playedInPbp": matchup.get("played_in_pbp"),
                "sides": sides,
            }
        )

    payload = {
        "meta": {
            "week": 16,
            "season": 2026,
            "defaultGameKey": None,
            "defaultOffense": None,
            "excludedOutCount": len(out_ids),
            "matchupLabGeneratedAtEt": (prop_zones.get("meta") or {}).get("generatedAtEt"),
            "viewportBuckets": {
                "midfield": "own 30 to opponent 20 (20 < yardline_100 <= 70)",
                "red_zone": "opponent 20 into the end zone (yardline_100 <= 20)",
            },
            "pbpSource": "two-viewport-pbp-2026.json from free nflverse play_by_play_2026, weeks 1-16",
            "pbpGeneratedAtEt": (pbp.get("meta") or {}).get("generated_at_et"),
            "coverageSource": "dashboard/src/data/coverage-wk16.json",
            "coverageStaleNote": coverage.get("staleNote"),
            "matchupLabSource": "dashboard/src/data/prop-zones-wk16.json",
            "routesNote": "Free nflverse data does not track exact routes. Drawn paths are illustrations.",
            "cost": 0,
        },
        "coverages": coverage.get("coverages") or [],
        "games": games,
    }
    OUT.write_text(json.dumps(payload, indent=2) + "\n")
    print(f"wrote {OUT} games={len(games)} bytes={OUT.stat().st_size}")


if __name__ == "__main__":
    main()
