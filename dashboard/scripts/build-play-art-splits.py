#!/usr/bin/env python3
"""Build weekly play-art viewport splits from free nflverse play-by-play.

Writes dashboard/src/data/play-art-splits-wk{week}.json.
Midfield is 20 < yardline_100 <= 70. Red zone is yardline_100 <= 20.
Does not invent coverage mixes or routes.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "dashboard" / "src" / "data"
CACHE = ROOT / "pipeline" / ".cache"
RELEASE = "https://github.com/nflverse/nflverse-data/releases/download/pbp"


def canon_team(value) -> str:
    key = str(value or "").strip().upper()
    return {"LA": "LAR", "WAS": "WSH", "JAC": "JAX"}.get(key, key)


def download_pbp(season: int) -> Path:
    CACHE.mkdir(parents=True, exist_ok=True)
    dest = CACHE / f"play_by_play_{season}.parquet"
    if dest.exists() and dest.stat().st_size > 0:
        return dest
    url = f"{RELEASE}/play_by_play_{season}.parquet"
    pd.read_parquet(url).to_parquet(dest)
    return dest


def bucket(yardline) -> str | None:
    try:
        yard = float(yardline)
    except (TypeError, ValueError):
        return None
    if yard <= 20:
        return "red_zone"
    if 20 < yard <= 70:
        return "midfield"
    return None


def empty_split() -> dict:
    return {
        "pass_attempts": 0,
        "completions": 0,
        "sacks": 0,
        "pass_yards": 0,
        "pass_tds": 0,
        "ints": 0,
        "air_yards": 0,
        "carries": 0,
        "rush_yards": 0,
        "rush_tds": 0,
        "targets": 0,
        "receptions": 0,
        "rec_yards": 0,
        "rec_tds": 0,
        "yac": 0,
        "end_zone_targets": 0,
        "rz_targets": 0,
        "rz_carries": 0,
    }


def add(split: dict, key: str, value) -> None:
    number = pd.to_numeric(value, errors="coerce")
    if pd.isna(number):
        return
    split[key] += float(number)


def player_key(espn_by_gsis: dict, gsis, fallback_name: str) -> str | None:
    gsis = str(gsis or "")
    if gsis and gsis in espn_by_gsis:
        return espn_by_gsis[gsis]
    return None


def build_splits(pbp: pd.DataFrame, players: pd.DataFrame, season: int, through_week: int, season_type: str) -> dict:
    frame = pbp.copy()
    if "season" in frame.columns:
        frame = frame[frame["season"] == season]
    type_col = "season_type" if "season_type" in frame.columns else None
    if type_col:
        frame = frame[frame[type_col].astype(str).str.upper().isin([season_type, "REGULAR" if season_type == "REG" else season_type])]
    frame = frame[pd.to_numeric(frame["week"], errors="coerce") <= through_week]
    frame = frame[frame["play_type"].isin(["pass", "run"])]
    if "two_point_attempt" in frame.columns:
        frame = frame[pd.to_numeric(frame["two_point_attempt"], errors="coerce").fillna(0) != 1]

    espn_by_gsis = {}
    if "gsis_id" in players.columns and "espn_id" in players.columns:
        for row in players.itertuples(index=False):
            gsis = str(getattr(row, "gsis_id", "") or "")
            espn = str(getattr(row, "espn_id", "") or "").split(".")[0]
            if gsis and espn.isdigit():
                espn_by_gsis[gsis] = espn

    store: dict[str, dict] = {}

    def slot(espn: str) -> dict:
        if espn not in store:
            store[espn] = {"espnId": espn, "splits": {"midfield": empty_split(), "red_zone": empty_split()}}
        return store[espn]

    team_rz_targets: dict[str, float] = {}
    team_rz_carries: dict[str, float] = {}

    for row in frame.itertuples(index=False):
        where = bucket(getattr(row, "yardline_100", None))
        if not where:
            continue
        team = canon_team(getattr(row, "posteam", ""))
        passer = player_key(espn_by_gsis, getattr(row, "passer_player_id", None), "")
        receiver = player_key(espn_by_gsis, getattr(row, "receiver_player_id", None), "")
        rusher = player_key(espn_by_gsis, getattr(row, "rusher_player_id", None), "")
        sack = float(pd.to_numeric(getattr(row, "sack", 0), errors="coerce") or 0) == 1
        pass_attempt = float(pd.to_numeric(getattr(row, "pass_attempt", 0), errors="coerce") or 0) == 1
        rush_attempt = float(pd.to_numeric(getattr(row, "rush_attempt", 0), errors="coerce") or 0) == 1
        if passer and pass_attempt:
            split = slot(passer)["splits"][where]
            split["pass_attempts"] += 1
            if sack:
                split["sacks"] += 1
            if float(pd.to_numeric(getattr(row, "complete_pass", 0), errors="coerce") or 0) == 1:
                split["completions"] += 1
            add(split, "pass_yards", getattr(row, "passing_yards", 0))
            if float(pd.to_numeric(getattr(row, "pass_touchdown", 0), errors="coerce") or 0) == 1:
                split["pass_tds"] += 1
            if float(pd.to_numeric(getattr(row, "interception", 0), errors="coerce") or 0) == 1:
                split["ints"] += 1
        if receiver and pass_attempt and not sack:
            split = slot(receiver)["splits"][where]
            split["targets"] += 1
            add(split, "air_yards", getattr(row, "air_yards", 0))
            if float(pd.to_numeric(getattr(row, "complete_pass", 0), errors="coerce") or 0) == 1:
                split["receptions"] += 1
                add(split, "rec_yards", getattr(row, "receiving_yards", 0))
                add(split, "yac", getattr(row, "yards_after_catch", 0))
            if float(pd.to_numeric(getattr(row, "pass_touchdown", 0), errors="coerce") or 0) == 1:
                split["rec_tds"] += 1
            yard = float(pd.to_numeric(getattr(row, "yardline_100", 0), errors="coerce") or 0)
            air = float(pd.to_numeric(getattr(row, "air_yards", 0), errors="coerce") or 0)
            if where == "red_zone":
                split["rz_targets"] += 1
                team_rz_targets[team] = team_rz_targets.get(team, 0) + 1
                if air >= yard:
                    split["end_zone_targets"] += 1
        if rusher and rush_attempt:
            split = slot(rusher)["splits"][where]
            split["carries"] += 1
            add(split, "rush_yards", getattr(row, "rushing_yards", 0))
            if float(pd.to_numeric(getattr(row, "rush_touchdown", 0), errors="coerce") or 0) == 1:
                split["rush_tds"] += 1
            if where == "red_zone":
                split["rz_carries"] += 1
                team_rz_carries[team] = team_rz_carries.get(team, 0) + 1

    # Team share needs the player's team. Recompute from roster team on the players table when present.
    team_by_espn = {}
    if "espn_id" in players.columns and "team" in players.columns:
        for row in players.itertuples(index=False):
            espn = str(getattr(row, "espn_id", "") or "").split(".")[0]
            if espn.isdigit():
                team_by_espn[espn] = canon_team(getattr(row, "team", ""))

    for espn, row in store.items():
        team = team_by_espn.get(espn, "")
        red = row["splits"]["red_zone"]
        target_den = team_rz_targets.get(team) or 0
        carry_den = team_rz_carries.get(team) or 0
        red["rz_target_share"] = (red["rz_targets"] / target_den) if target_den else None
        red["rz_carry_share"] = (red["rz_carries"] / carry_den) if carry_den else None
        for split in row["splits"].values():
            for key, value in list(split.items()):
                if isinstance(value, float) and value.is_integer():
                    split[key] = int(value)
    return store


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--week", type=int, required=True)
    parser.add_argument("--season", type=int, default=2026)
    parser.add_argument("--season-type", default="")
    args = parser.parse_args()
    season_type = args.season_type or ("POST" if args.week > 18 else "REG")
    through = 18 if args.week > 18 else max(1, args.week - 1)
    pbp = pd.read_parquet(download_pbp(args.season))
    players_path = CACHE / "players.csv"
    if not players_path.exists():
        pd.read_csv("https://github.com/nflverse/nflverse-data/releases/download/players/players.csv").to_csv(players_path, index=False)
    players = pd.read_csv(players_path)
    roster_path = CACHE / f"roster_{args.season}.csv"
    if roster_path.exists():
        roster = pd.read_csv(roster_path)
        if "espn_id" in roster.columns:
            players = roster
    store = build_splits(pbp, players, args.season, through, season_type)
    out = DATA / f"play-art-splits-wk{args.week}.json"
    payload = {
        "meta": {
            "season": args.season,
            "week": args.week,
            "seasonType": season_type,
            "throughWeek": through,
            "source": f"nflverse play_by_play_{args.season}.parquet",
            "midfield": "own 30 to opponent 20 (20 < yardline_100 <= 70)",
            "redZone": "opponent 20 into the end zone (yardline_100 <= 20)",
        },
        "players": store,
    }
    out.write_text(json.dumps(payload) + "\n")
    print(f"wrote {out} players={len(store)}")


if __name__ == "__main__":
    main()
