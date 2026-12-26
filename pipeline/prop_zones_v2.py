"""Matchup Lab v2 enrichments from free 2026 nflverse files.

Depth-chart badges, FTN/PFR tactical splits, red-zone opportunity, Next Gen
Stats, and healthy backup flyers. Coverage shells and alignment stay unset:
pbp_participation_2026 is unavailable and is never guessed.
"""
from __future__ import annotations

import math
from pathlib import Path

import pandas as pd

from nflboard.fetch import download
from nflboard.logic import name_key

RELEASE = "https://github.com/nflverse/nflverse-data/releases/download"
PBP_WEEKS = (1, 15)
BACKUP_ZONES = ("deep", "intermediate", "short", "run")
LAB_TO_BACKUP = {
    "air_deep": "deep",
    "air_mid": "intermediate",
    "air_short": "short",
    "runDefense": "run",
}
ROLE_POS = {"WR": "WR", "TE": "TE", "RB": "RB", "QB": "QB", "FB": "RB", "HB": "RB"}
MAX_BLITZERS = 8
MAX_PASS_RUSHERS = 8
HEAVY_BOX = 8


def canon_team(value) -> str | None:
    if value is None or (isinstance(value, float) and math.isnan(value)):
        return None
    text = str(value).strip().upper()
    if not text or text == "NAN":
        return None
    return {"LA": "LAR", "LAR": "LAR", "WAS": "WSH", "WSH": "WSH", "JAC": "JAX"}.get(text, text)


def finite(value, default=0.0) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return float(default)
    if math.isnan(number) or math.isinf(number):
        return float(default)
    return number


def optional_num(value, places=3):
    if value is None or (isinstance(value, float) and (math.isnan(value) or math.isinf(value))):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if math.isnan(number) or math.isinf(number):
        return None
    return round(number, places)


def espn_id_text(value) -> str:
    if value is None or (isinstance(value, float) and math.isnan(value)):
        return ""
    if isinstance(value, float) and value == int(value):
        return str(int(value))
    text = str(value).strip()
    if text.endswith(".0") and text[:-2].isdigit():
        text = text[:-2]
    return text if text.isdigit() else ""


def headshot_url(espn_id: str) -> str:
    return f"https://a.espncdn.com/i/headshots/nfl/players/full/{espn_id}.png"


def rank_high_best(values: dict[str, float]) -> dict[str, int]:
    ordered = sorted(values.items(), key=lambda item: (-finite(item[1]), item[0]))
    return {team: rank for rank, (team, _) in enumerate(ordered, start=1)}


def rank_low_best(values: dict[str, float]) -> dict[str, int]:
    ordered = sorted(values.items(), key=lambda item: (finite(item[1]), item[0]))
    return {team: rank for rank, (team, _) in enumerate(ordered, start=1)}


def v2_sources(season: int) -> dict[str, str]:
    return {
        "depth": f"{RELEASE}/depth_charts/depth_charts_{season}.parquet",
        "ftn": f"{RELEASE}/ftn_charting/ftn_charting_{season}.parquet",
        "pfr_def": f"{RELEASE}/pfr_advstats/advstats_week_def_{season}.parquet",
        "ngs_receiving": f"{RELEASE}/nextgen_stats/ngs_receiving.parquet",
        "ngs_rushing": f"{RELEASE}/nextgen_stats/ngs_rushing.parquet",
        "ngs_passing": f"{RELEASE}/nextgen_stats/ngs_passing.parquet",
        "snaps_parquet": f"{RELEASE}/snap_counts/snap_counts_{season}.parquet",
    }


def ensure_v2_files(season: int, cache: Path) -> dict[str, Path]:
    files = {}
    for name, url in v2_sources(season).items():
        dest = cache / url.rsplit("/", 1)[-1]
        files[name] = download(url, dest, required=True)
    return files


def filter_weeks(frame: pd.DataFrame, season: int, week_col="week") -> pd.DataFrame:
    out = frame.copy()
    if "season" in out.columns:
        out = out[out["season"] == season]
    type_col = "season_type" if "season_type" in out.columns else "game_type" if "game_type" in out.columns else None
    if type_col:
        out = out[out[type_col].astype(str).str.upper().isin(["REG", "REGULAR"])]
    if week_col in out.columns:
        weeks = pd.to_numeric(out[week_col], errors="coerce")
        out = out[(weeks >= PBP_WEEKS[0]) & (weeks <= PBP_WEEKS[1])]
    return out


def latest_depth_chart(depth: pd.DataFrame) -> pd.DataFrame:
    frame = depth.copy()
    frame["team"] = frame["team"].map(canon_team)
    frame["espn_id"] = frame["espn_id"].map(espn_id_text)
    frame["pos_abb"] = frame["pos_abb"].astype(str).str.upper().replace({"FB": "RB", "HB": "RB"})
    frame["pos_rank"] = pd.to_numeric(frame["pos_rank"], errors="coerce")
    if "dt" in frame.columns and not frame.empty:
        frame = frame[frame["dt"] == frame["dt"].max()]
    offense = frame[frame["pos_grp"].astype(str).str.contains("WR", na=False) | frame["pos_abb"].isin(["QB", "RB", "WR", "TE"])]
    return offense[offense["pos_abb"].isin(["QB", "RB", "WR", "TE"])]


def role_badge_for(position: str, rank) -> str | None:
    pos = ROLE_POS.get(str(position or "").upper())
    if not pos:
        return None
    try:
        number = int(rank)
    except (TypeError, ValueError):
        return None
    if pos == "WR" and number in {1, 2, 3}:
        return f"WR{number}"
    if pos in {"TE", "RB", "QB"} and number == 1:
        return f"{pos}1"
    if pos in {"TE", "RB", "QB"} and number in {2, 3, 4}:
        return f"{pos}{number}"
    if pos == "WR" and number >= 4:
        return f"WR{number}"
    return None


def depth_role_index(depth: pd.DataFrame, roster: pd.DataFrame, player_is_out, index: dict, confirmed_qbs: dict | None = None) -> dict:
    """(team, espn_id) and (team, name_key) → role badge from the latest chart."""
    chart = latest_depth_chart(depth)
    active = set()
    confirmed_qbs = confirmed_qbs or {}
    if roster is not None and not roster.empty:
        latest = roster
        if "week" in roster.columns:
            latest = roster[roster["week"] == roster["week"].max()]
        for rec in latest.itertuples(index=False):
            status = str(getattr(rec, "status", "") or "").upper()
            team = canon_team(getattr(rec, "team", None))
            name = str(getattr(rec, "full_name", "") or "")
            confirmed = confirmed_qbs.get(team or "")
            allowed = (not status) or status in {"ACT", "ACTIVE"} or (
                status == "DEV" and confirmed and name_key(name) == name_key(confirmed)
            )
            if not allowed:
                continue
            espn = espn_id_text(getattr(rec, "espn_id", None))
            if team and espn:
                active.add((team, espn))
    by_id = {}
    by_name = {}
    ordered = chart.sort_values(["team", "pos_abb", "pos_rank", "pos_slot"])
    for rec in ordered.itertuples(index=False):
        team = canon_team(getattr(rec, "team", None))
        espn = espn_id_text(getattr(rec, "espn_id", None))
        name = str(getattr(rec, "player_name", "") or "")
        badge = role_badge_for(getattr(rec, "pos_abb", ""), getattr(rec, "pos_rank", None))
        if not team or not badge:
            continue
        if espn and active and (team, espn) not in active:
            continue
        if player_is_out(index, team, name, espn):
            continue
        if espn and (team, espn) not in by_id:
            by_id[(team, espn)] = badge
        key = name_key(name)
        if key and (team, key) not in by_name:
            by_name[(team, key)] = badge
    return {"byId": by_id, "byName": by_name, "chart": chart}


def lookup_role(roles: dict, team: str, name: str, espn_id: str, position: str) -> str:
    espn = espn_id_text(espn_id)
    canon = canon_team(team)
    if canon and espn and (canon, espn) in roles["byId"]:
        return roles["byId"][(canon, espn)]
    key = name_key(name)
    if canon and key and (canon, key) in roles["byName"]:
        return roles["byName"][(canon, key)]
    pos = ROLE_POS.get(str(position or "").upper(), str(position or "").upper())
    return pos or "SKILL"


def prepare_ftn(ftn: pd.DataFrame, season: int) -> pd.DataFrame:
    frame = filter_weeks(ftn, season)
    frame["game_id"] = frame["nflverse_game_id"].astype(str)
    frame["play_id"] = pd.to_numeric(frame["nflverse_play_id"], errors="coerce")
    frame["n_blitzers"] = pd.to_numeric(frame["n_blitzers"], errors="coerce")
    frame["n_defense_box"] = pd.to_numeric(frame["n_defense_box"], errors="coerce")
    frame["n_pass_rushers"] = pd.to_numeric(frame["n_pass_rushers"], errors="coerce")
    frame.loc[frame["n_blitzers"] > MAX_BLITZERS, "n_blitzers"] = pd.NA
    frame.loc[frame["n_pass_rushers"] > MAX_PASS_RUSHERS, "n_pass_rushers"] = pd.NA
    return frame


def join_pbp_ftn(pbp: pd.DataFrame, ftn: pd.DataFrame) -> tuple[pd.DataFrame, float]:
    left = pbp.copy()
    left["play_id"] = pd.to_numeric(left["play_id"], errors="coerce")
    right = ftn[["game_id", "play_id", "n_blitzers", "n_defense_box", "n_pass_rushers"]].drop_duplicates(["game_id", "play_id"])
    merged = left.merge(right, on=["game_id", "play_id"], how="left")
    rate = float(merged["n_defense_box"].notna().mean()) if len(merged) else 0.0
    return merged, rate


def dropback_mask(frame: pd.DataFrame) -> pd.Series:
    drop = frame["qb_dropback"].fillna(0) == 1 if "qb_dropback" in frame.columns else False
    pass_att = frame["pass_attempt"].fillna(0) == 1
    sack = frame["sack"].fillna(0) == 1 if "sack" in frame.columns else False
    return drop | pass_att | sack


def rush_mask(frame: pd.DataFrame) -> pd.Series:
    rush = frame["rush_attempt"].fillna(0) == 1
    if "two_point_attempt" in frame.columns:
        rush = rush & (frame["two_point_attempt"].fillna(0) != 1)
    return rush


def prepare_pfr_def(pfr: pd.DataFrame, season: int) -> pd.DataFrame:
    frame = filter_weeks(pfr, season)
    frame["team"] = frame["team"].map(canon_team)
    for col in ("def_pressures", "def_times_blitzed", "def_times_hurried", "def_times_hitqb", "def_sacks"):
        if col in frame.columns:
            frame[col] = pd.to_numeric(frame[col], errors="coerce").fillna(0.0)
    return frame


def tactical_by_defense(joined: pd.DataFrame, pfr: pd.DataFrame, nfl_teams: tuple[str, ...]) -> dict:
    dropbacks = joined[dropback_mask(joined) & joined["defteam"].notna()]
    rushes = joined[rush_mask(joined) & joined["defteam"].notna()]
    pressures = pfr.groupby("team", as_index=False)["def_pressures"].sum() if pfr is not None and not pfr.empty else pd.DataFrame(columns=["team", "def_pressures"])
    pressure_map = {rec.team: finite(rec.def_pressures) for rec in pressures.itertuples(index=False)}
    rates = {}
    for team in nfl_teams:
        db = dropbacks[dropbacks["defteam"] == team]
        ru = rushes[rushes["defteam"] == team]
        charted_db = db[db["n_blitzers"].notna()]
        charted_ru = ru[ru["n_defense_box"].notna()]
        blitz_plays = charted_db[charted_db["n_blitzers"] >= 1]
        box_plays = charted_ru[charted_ru["n_defense_box"] >= HEAVY_BOX]
        pass_att = blitz_plays[blitz_plays["pass_attempt"].fillna(0) == 1]
        ypa = finite(pass_att["passing_yards"].fillna(pass_att["yards_gained"]).sum()) / len(pass_att) if len(pass_att) else 0.0
        ypc = finite(box_plays["rushing_yards"].fillna(box_plays["yards_gained"]).sum()) / len(box_plays) if len(box_plays) else 0.0
        rates[team] = {
            "blitzRatePct": round(100.0 * len(blitz_plays) / len(charted_db), 2) if len(charted_db) else 0.0,
            "heavyBoxRatePct": round(100.0 * len(box_plays) / len(charted_ru), 2) if len(charted_ru) else 0.0,
            "pressureRatePct": round(100.0 * pressure_map.get(team, 0.0) / len(db), 2) if len(db) else 0.0,
            "blitzYpaAllowed": round(ypa, 2),
            "heavyBoxYpcAllowed": round(ypc, 2),
            "dropbacks": int(len(db)),
            "rushes": int(len(ru)),
            "pressures": round(pressure_map.get(team, 0.0), 1),
            "blitzPlays": int(len(blitz_plays)),
            "heavyBoxPlays": int(len(box_plays)),
        }
    blitz_rank = rank_high_best({team: rates[team]["blitzRatePct"] for team in nfl_teams})
    box_rank = rank_high_best({team: rates[team]["heavyBoxRatePct"] for team in nfl_teams})
    pressure_rank = rank_high_best({team: rates[team]["pressureRatePct"] for team in nfl_teams})
    for team in nfl_teams:
        rates[team]["blitzRateRank"] = int(blitz_rank[team])
        rates[team]["heavyBoxRateRank"] = int(box_rank[team])
        rates[team]["pressureRateRank"] = int(pressure_rank[team])
        rates[team]["rankConvention"] = "1 = highest rate"
    return rates


def _drive_trips(plays: pd.DataFrame, threshold: int) -> tuple[int, int]:
    if plays.empty or "drive" not in plays.columns:
        return 0, 0
    inside = plays[plays["yardline_100"].notna() & (plays["yardline_100"] <= threshold)]
    if inside.empty:
        return 0, 0
    keys = inside.groupby(["game_id", "drive"], as_index=False).size()
    trips = int(len(keys))
    tds = 0
    td_col = "touchdown" if "touchdown" in plays.columns else None
    for rec in keys.itertuples(index=False):
        drive_plays = plays[(plays["game_id"] == rec.game_id) & (plays["drive"] == rec.drive)]
        scored = False
        if td_col:
            scored = bool((drive_plays[td_col].fillna(0) == 1).any())
        if not scored and "pass_touchdown" in drive_plays.columns:
            pass_td = drive_plays["pass_touchdown"].fillna(0) == 1
            rush_td = drive_plays["rush_touchdown"].fillna(0) == 1 if "rush_touchdown" in drive_plays.columns else False
            scored = bool((pass_td | rush_td).any())
        if scored:
            tds += 1
    return trips, tds


def rz_defense_splits(joined: pd.DataFrame, nfl_teams: tuple[str, ...]) -> dict:
    rates = {}
    for team in nfl_teams:
        rows = joined[joined["defteam"] == team]
        payload = {}
        for label, threshold in (("rz", 20), ("i10", 10), ("i5", 5)):
            trips, tds = _drive_trips(rows, threshold)
            payload[f"{label}Trips"] = trips
            payload[f"{label}Tds"] = tds
            payload[f"{label}TdRateAllowed"] = round(tds / trips, 3) if trips else 0.0
        rz_plays = rows[rows["yardline_100"].notna() & (rows["yardline_100"] <= 20)]
        blitz = rz_plays[rz_plays["n_blitzers"].fillna(0) >= 1]
        box = rz_plays[rz_plays["n_defense_box"].fillna(0) >= HEAVY_BOX]
        def td_rate(subset):
            if subset.empty:
                return 0.0
            tds = 0.0
            if "touchdown" in subset.columns:
                tds = finite(subset["touchdown"].fillna(0).sum())
            else:
                tds = finite(subset["pass_touchdown"].fillna(0).sum() + subset["rush_touchdown"].fillna(0).sum())
            return round(tds / len(subset), 3)
        payload["blitzRzTdRateAllowed"] = td_rate(blitz)
        payload["heavyBoxRzTdRateAllowed"] = td_rate(box)
        payload["blitzRzPlays"] = int(len(blitz))
        payload["heavyBoxRzPlays"] = int(len(box))
        rates[team] = payload
    for label in ("rz", "i10", "i5"):
        ranks = rank_low_best({team: rates[team][f"{label}TdRateAllowed"] for team in nfl_teams})
        for team in nfl_teams:
            rates[team][f"{label}TdRateRank"] = int(ranks[team])
    for team in nfl_teams:
        rates[team]["rankConvention"] = "1 = lowest TD rate allowed"
    return rates


def player_rz_splits(pbp: pd.DataFrame, gsis: str) -> dict:
    empty = {
        "rzCarries": 0, "rzTargets": 0, "rzTds": 0, "rzPassAttempts": 0,
        "i10Carries": 0, "i10Targets": 0, "i10Tds": 0, "i10PassAttempts": 0,
        "i5Carries": 0, "i5Targets": 0, "i5Tds": 0, "i5PassAttempts": 0,
    }
    if not gsis:
        return empty
    pid = str(gsis)
    out = dict(empty)
    for label, threshold in (("rz", 20), ("i10", 10), ("i5", 5)):
        zone = pbp[pbp["yardline_100"].notna() & (pbp["yardline_100"] <= threshold)]
        carries = zone[(zone["rush_attempt"].fillna(0) == 1) & (zone["rusher_player_id"].astype(str) == pid)]
        targets = zone[(zone["pass_attempt"].fillna(0) == 1) & (zone["receiver_player_id"].astype(str) == pid)]
        passes = zone[(zone["pass_attempt"].fillna(0) == 1) & (zone["passer_player_id"].astype(str) == pid)]
        rush_td = finite(carries["rush_touchdown"].fillna(0).sum()) if len(carries) and "rush_touchdown" in carries.columns else 0.0
        rec_td = finite(targets["pass_touchdown"].fillna(0).sum()) if len(targets) and "pass_touchdown" in targets.columns else 0.0
        pass_td = finite(passes["pass_touchdown"].fillna(0).sum()) if len(passes) and "pass_touchdown" in passes.columns else 0.0
        out[f"{label}Carries"] = int(len(carries))
        out[f"{label}Targets"] = int(len(targets))
        out[f"{label}PassAttempts"] = int(len(passes))
        out[f"{label}Tds"] = int(rush_td + rec_td + pass_td)
    return out


def player_tactical_context(joined: pd.DataFrame, gsis: str) -> dict:
    empty = {
        "blitzTargets": 0, "blitzCarries": 0, "blitzYards": 0.0,
        "heavyBoxTargets": 0, "heavyBoxCarries": 0, "heavyBoxYards": 0.0,
        "note": "Opponent looks from 2026 FTN charting joined to weeks 1-15 PBP",
    }
    if not gsis:
        return empty
    pid = str(gsis)
    rec = joined[(joined["pass_attempt"].fillna(0) == 1) & (joined["receiver_player_id"].astype(str) == pid)]
    rush = joined[(joined["rush_attempt"].fillna(0) == 1) & (joined["rusher_player_id"].astype(str) == pid)]
    blitz_rec = rec[rec["n_blitzers"].fillna(0) >= 1]
    box_rec = rec[rec["n_defense_box"].fillna(0) >= HEAVY_BOX]
    blitz_rush = rush[rush["n_blitzers"].fillna(0) >= 1]
    box_rush = rush[rush["n_defense_box"].fillna(0) >= HEAVY_BOX]
    return {
        "blitzTargets": int(len(blitz_rec)),
        "blitzCarries": int(len(blitz_rush)),
        "blitzYards": round(finite(blitz_rec["receiving_yards"].fillna(0).sum()) + finite(blitz_rush["rushing_yards"].fillna(0).sum()), 1),
        "heavyBoxTargets": int(len(box_rec)),
        "heavyBoxCarries": int(len(box_rush)),
        "heavyBoxYards": round(finite(box_rec["receiving_yards"].fillna(0).sum()) + finite(box_rush["rushing_yards"].fillna(0).sum()), 1),
        "note": "Opponent looks from 2026 FTN charting joined to weeks 1-15 PBP",
    }


def _weighted_mean(frame: pd.DataFrame, column: str, weight: str):
    if frame.empty or column not in frame.columns:
        return None
    values = pd.to_numeric(frame[column], errors="coerce")
    weights = pd.to_numeric(frame[weight], errors="coerce").fillna(0.0) if weight in frame.columns else pd.Series(1.0, index=frame.index)
    mask = values.notna() & (weights > 0)
    if not mask.any():
        clean = values.dropna()
        return optional_num(clean.mean(), 3) if len(clean) else None
    return optional_num((values[mask] * weights[mask]).sum() / weights[mask].sum(), 3)


def prepare_ngs(frame: pd.DataFrame, season: int) -> pd.DataFrame:
    out = filter_weeks(frame, season)
    if "week" in out.columns:
        out = out[pd.to_numeric(out["week"], errors="coerce") != 0]
    if "player_gsis_id" in out.columns:
        out["player_gsis_id"] = out["player_gsis_id"].astype(str)
    if "team_abbr" in out.columns:
        out["team_abbr"] = out["team_abbr"].map(canon_team)
    return out


def ngs_index(receiving: pd.DataFrame, rushing: pd.DataFrame, passing: pd.DataFrame, season: int) -> dict:
    rec = prepare_ngs(receiving, season)
    rush = prepare_ngs(rushing, season)
    pas = prepare_ngs(passing, season)
    index = {}
    for gsis, rows in rec.groupby("player_gsis_id"):
        index.setdefault(str(gsis), {})
        index[str(gsis)].update({
            "avgSeparation": _weighted_mean(rows, "avg_separation", "targets"),
            "avgCushion": _weighted_mean(rows, "avg_cushion", "targets"),
            "avgIntendedAirYards": _weighted_mean(rows, "avg_intended_air_yards", "targets"),
        })
    for gsis, rows in rush.groupby("player_gsis_id"):
        index.setdefault(str(gsis), {})
        index[str(gsis)]["ryoe"] = optional_num(pd.to_numeric(rows["rush_yards_over_expected"], errors="coerce").sum(), 2) if "rush_yards_over_expected" in rows.columns else None
        if index[str(gsis)].get("avgIntendedAirYards") is None:
            index[str(gsis)]["avgIntendedAirYards"] = None
    for gsis, rows in pas.groupby("player_gsis_id"):
        index.setdefault(str(gsis), {})
        index[str(gsis)]["avgTimeToThrow"] = _weighted_mean(rows, "avg_time_to_throw", "attempts")
        if index[str(gsis)].get("avgIntendedAirYards") is None:
            index[str(gsis)]["avgIntendedAirYards"] = _weighted_mean(rows, "avg_intended_air_yards", "attempts")
    return index


def ngs_for_player(index: dict, gsis: str, position: str) -> dict | None:
    row = index.get(str(gsis) or "")
    payload = {
        "avgSeparation": None,
        "avgCushion": None,
        "avgIntendedAirYards": None,
        "ryoe": None,
        "avgTimeToThrow": None,
        "source": None,
    }
    if not row:
        return payload
    payload["avgSeparation"] = row.get("avgSeparation")
    payload["avgCushion"] = row.get("avgCushion")
    payload["avgIntendedAirYards"] = row.get("avgIntendedAirYards")
    payload["ryoe"] = row.get("ryoe")
    payload["avgTimeToThrow"] = row.get("avgTimeToThrow")
    if any(payload[key] is not None for key in ("avgSeparation", "avgCushion", "avgIntendedAirYards", "ryoe", "avgTimeToThrow")):
        payload["source"] = "nflverse nextgen_stats 2026 REG weeks 1-15"
    pos = str(position or "").upper()
    if pos == "QB":
        payload["avgSeparation"] = None
        payload["avgCushion"] = None
        payload["ryoe"] = row.get("ryoe") if row.get("ryoe") is not None else None
    if pos in {"WR", "TE"}:
        payload["avgTimeToThrow"] = None
        payload["ryoe"] = None
    return payload


def snap_pct_l4(snaps: pd.DataFrame, team: str, name: str) -> float:
    rows = snaps[(snaps["team"] == team) & (snaps["player"].map(name_key) == name_key(name))]
    if rows.empty:
        return 0.0
    recent = rows.sort_values("week").tail(4)
    pct = pd.to_numeric(recent["offense_pct"], errors="coerce").fillna(0.0)
    value = float(pct.mean()) if len(pct) else 0.0
    if value <= 1.5:
        value *= 100.0
    return round(value, 1)


def player_season_usage(stats: pd.DataFrame, gsis: str, team: str) -> dict:
    hist = stats[(stats["player_id"] == gsis) & (stats["team"] == team)]
    if hist.empty:
        hist = stats[stats["player_id"] == gsis]
    games = max(int(hist["game_id"].nunique()) if "game_id" in hist.columns and len(hist) else int(len(hist)), 1)
    targets = finite(hist["targets"].sum()) if len(hist) else 0.0
    carries = finite(hist["carries"].sum()) if len(hist) else 0.0
    rec_yds = finite(hist["receiving_yards"].sum()) if len(hist) else 0.0
    rush_yds = finite(hist["rushing_yards"].sum()) if len(hist) else 0.0
    pass_yds = finite(hist["passing_yards"].sum()) if len(hist) else 0.0
    return {
        "games": games if len(hist) else 0,
        "targets": targets,
        "carries": carries,
        "targetsOrCarries": int(round(targets + carries)),
        "ydsPerGame": round((rec_yds + rush_yds + pass_yds) / games, 1) if len(hist) else 0.0,
    }


def zone_player_scores(pbp: pd.DataFrame, team: str) -> dict:
    offense = pbp[pbp["posteam"] == team]
    scores = {zone: {} for zone in BACKUP_ZONES}
    passes = offense[(offense["pass_attempt"].fillna(0) == 1) & offense["receiver_player_id"].notna() & offense["air_yards"].notna()]
    if "two_point_attempt" in passes.columns:
        passes = passes[passes["two_point_attempt"].fillna(0) != 1]
    deep = passes[passes["air_yards"] >= 20]
    mid = passes[(passes["air_yards"] >= 10) & (passes["air_yards"] <= 19)]
    short = passes[passes["air_yards"] <= 9]
    for zone, subset in (("deep", deep), ("intermediate", mid), ("short", short)):
        if subset.empty:
            continue
        counts = subset.groupby(subset["receiver_player_id"].astype(str)).size()
        scores[zone] = {str(key): int(value) for key, value in counts.items()}
    rushes = offense[rush_mask(offense) & offense["rusher_player_id"].notna()]
    if len(rushes):
        counts = rushes.groupby(rushes["rusher_player_id"].astype(str)).size()
        scores["run"] = {str(key): int(value) for key, value in counts.items()}
    return scores


def build_backups(
    *,
    team: str,
    starters: set[str],
    pool: list[dict],
    stats: pd.DataFrame,
    snaps: pd.DataFrame,
    pbp: pd.DataFrame,
    roles: dict,
    index: dict,
    player_is_out,
) -> dict:
    scores = zone_player_scores(pbp, team)
    healthy = [
        row for row in pool
        if row["team"] == team and row.get("gsis") not in starters and not player_is_out(index, team, row["name"], row["espnId"])
    ]
    by_gsis = {row["gsis"]: row for row in healthy}
    out = {}
    for zone in BACKUP_ZONES:
        ranked = []
        for gsis, player in by_gsis.items():
            pos = player["position"]
            if zone == "run" and pos not in {"RB", "QB"}:
                continue
            if zone != "run" and pos not in {"WR", "TE", "RB"}:
                continue
            usage = player_season_usage(stats, gsis, team)
            snap = snap_pct_l4(snaps, team, player["name"])
            ranked.append((
                scores[zone].get(gsis, 0),
                snap,
                usage["targetsOrCarries"],
                player["name"],
                player,
                usage,
            ))
        ranked.sort(key=lambda item: (-item[0], -item[1], -item[2], item[3]))
        picked = []
        seen = set()
        for _score, snap, _toc, _name, player, usage in ranked:
            if player["gsis"] in seen:
                continue
            if snap <= 0 and usage["targetsOrCarries"] <= 0:
                continue
            rz = player_rz_splits(pbp, player["gsis"])
            badge = lookup_role(roles, team, player["name"], player["espnId"], player["position"])
            picked.append({
                "name": player["name"],
                "position": player["position"],
                "espnId": player["espnId"],
                "headshotUrl": player["headshotUrl"] or headshot_url(player["espnId"]),
                "roleBadge": badge,
                "snapPctL4": snap,
                "targetsOrCarries": usage["targetsOrCarries"],
                "rzTouches": int(rz["rzCarries"] + rz["rzTargets"]),
                "ydsPerGame": usage["ydsPerGame"],
                "rzSplits": rz,
            })
            seen.add(player["gsis"])
            if len(picked) >= 4:
                break
        if len(picked) < 3:
            for player in healthy:
                if player["gsis"] in seen or player["gsis"] in starters:
                    continue
                usage = player_season_usage(stats, player["gsis"], team)
                snap = snap_pct_l4(snaps, team, player["name"])
                rz = player_rz_splits(pbp, player["gsis"])
                picked.append({
                    "name": player["name"],
                    "position": player["position"],
                    "espnId": player["espnId"],
                    "headshotUrl": player["headshotUrl"] or headshot_url(player["espnId"]),
                    "roleBadge": lookup_role(roles, team, player["name"], player["espnId"], player["position"]),
                    "snapPctL4": snap,
                    "targetsOrCarries": usage["targetsOrCarries"],
                    "rzTouches": int(rz["rzCarries"] + rz["rzTargets"]),
                    "ydsPerGame": usage["ydsPerGame"],
                    "rzSplits": rz,
                })
                seen.add(player["gsis"])
                if len(picked) >= 3:
                    break
        out[zone] = picked[:4]
    return out


def enrich_card(card: dict, player: dict | None, *, team: str, roles: dict, ngs: dict, pbp: pd.DataFrame, joined: pd.DataFrame, confirmed_qbs: dict | None = None) -> dict:
    out = dict(card)
    gsis = (player or {}).get("gsis") or ""
    position = out.get("position") or (player or {}).get("position") or ""
    out["roleBadge"] = lookup_role(roles, team, out.get("name") or "", out.get("espnId") or "", position)
    confirmed = (confirmed_qbs or {}).get(canon_team(team) or "")
    if confirmed and name_key(out.get("name")) == name_key(confirmed) and str(position or "").upper() == "QB":
        out["roleBadge"] = "QB1"
    out["rzSplits"] = player_rz_splits(pbp, gsis)
    out["ngs"] = ngs_for_player(ngs, gsis, position)
    out["tacticalContext"] = player_tactical_context(joined, gsis)
    return out


def attach_v2(
    lab: dict,
    *,
    pbp: pd.DataFrame,
    stats: pd.DataFrame,
    snaps: pd.DataFrame,
    roster: pd.DataFrame,
    lookup: dict,
    index: dict,
    pool: list[dict],
    depth: pd.DataFrame,
    ftn: pd.DataFrame,
    pfr: pd.DataFrame,
    ngs_receiving: pd.DataFrame,
    ngs_rushing: pd.DataFrame,
    ngs_passing: pd.DataFrame,
    nfl_teams: tuple[str, ...],
    player_is_out,
    season: int,
    confirmed_qbs: dict | None = None,
) -> tuple[dict, dict]:
    ftn_f = prepare_ftn(ftn, season)
    joined, join_rate = join_pbp_ftn(pbp, ftn_f)
    pfr_f = prepare_pfr_def(pfr, season)
    tactical = tactical_by_defense(joined, pfr_f, nfl_teams)
    rz_def = rz_defense_splits(joined, nfl_teams)
    ngs = ngs_index(ngs_receiving, ngs_rushing, ngs_passing, season)
    roles = depth_role_index(depth, roster, player_is_out, index, confirmed_qbs)
    gsis_by_espn = {}
    for gsis, info in lookup.items():
        espn = espn_id_text(info.get("espnId"))
        if espn:
            gsis_by_espn[espn] = gsis
    pool_by_espn = {(row["team"], row["espnId"]): row for row in pool}
    games = {}
    for key, game in lab["games"].items():
        packed = dict(game)
        for side_name in ("awayOffense", "homeOffense"):
            side = dict(game[side_name])
            offense = side["offense"]
            defense = side["defense"]
            side["tacticalOverlay"] = tactical[defense]
            side["rzSplits"] = rz_def[defense]
            players = {}
            starter_ids = set()
            for slot, card in side["players"].items():
                espn = espn_id_text(card.get("espnId"))
                player = pool_by_espn.get((offense, espn))
                if player is None and espn:
                    gsis = gsis_by_espn.get(espn, "")
                    player = {"gsis": gsis, "name": card.get("name"), "position": card.get("position"), "espnId": espn, "team": offense, "headshotUrl": card.get("headshotUrl")}
                if player and player.get("gsis"):
                    starter_ids.add(player["gsis"])
                players[slot] = enrich_card(
                    card, player, team=offense, roles=roles, ngs=ngs, pbp=pbp, joined=joined, confirmed_qbs=confirmed_qbs
                )
            side["players"] = players
            side["backups"] = build_backups(
                team=offense,
                starters=starter_ids,
                pool=pool,
                stats=stats,
                snaps=snaps,
                pbp=pbp,
                roles=roles,
                index=index,
                player_is_out=player_is_out,
            )
            packed[side_name] = side
        games[key] = packed
    out = dict(lab)
    out["games"] = games
    out["schemaVersion"] = 2
    out["rankLegend"] = "Capsules: #1 = best unit (fewest allowed on defense) · Zones: #1 = softest / most allowed"
    out["heldForV3"] = [
        "Cover 1/2/3/4 and man-zone shells (pbp_participation_2026 unavailable)",
        "Slot vs outside and X vs Z alignment",
    ]
    meta = {
        "ftnJoinRate": round(join_rate, 4),
        "sources": {
            "depthCharts": f"nflverse depth_charts_{season}.parquet latest snapshot, Week 16 roster/ESPN availability",
            "ftn": f"nflverse ftn_charting_{season}.parquet REG weeks 1-15",
            "pfrAdvstats": f"nflverse pfr_advstats advstats_week_def_{season} REG weeks 1-15",
            "nextgenStats": "nflverse nextgen_stats ngs_receiving/rushing/passing.parquet 2026 REG weeks 1-15 (week 0 season totals unused)",
            "snapCounts": f"nflverse snap_counts_{season} REG weeks 1-15",
        },
    }
    return out, meta
