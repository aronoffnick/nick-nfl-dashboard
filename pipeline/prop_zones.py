#!/usr/bin/env python3
"""Week 16 prop-zone generator from free nflverse files.

  python pipeline/prop_zones.py --week 16 --season 2026

Uses 2026 regular-season weeks 1–15 only. Team codes are normalized to the
dashboard abbreviations (LA → LAR, WAS → WSH). No paid APIs.
"""
from __future__ import annotations

import argparse
import json
import math
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "pipeline"))

from nflboard.fetch import cache_dir, download  # noqa: E402
from nflboard.logic import name_key  # noqa: E402
from nflboard.store import data_dir, write_json  # noqa: E402
from prop_zones_v2 import attach_v2, ensure_v2_files  # noqa: E402
from prop_zones_v3 import attach_v3, load_v3_sources  # noqa: E402
from prop_zones_v31 import attach_v31, load_v31_sources  # noqa: E402

ET = ZoneInfo("America/New_York")
UTC = timezone.utc
STATUS_URL = "https://nick-nfl-dashboard.vercel.app/api/status"
RELEASE = "https://github.com/nflverse/nflverse-data/releases/download"
PBP_WEEKS = (1, 15)
TEAM_WINDOW = 8
PLAYER_WINDOW = 6
SOS_WEEKS = (10, 15)


def set_stats_window(week: int) -> None:
    """Use completed weeks before the slate week. Week 16 stays weeks 1-15."""
    global PBP_WEEKS, SOS_WEEKS
    end = 18 if int(week) > 18 else max(1, int(week) - 1)
    start_sos = max(1, end - 5)
    PBP_WEEKS = (1, end)
    SOS_WEEKS = (start_sos, end)
    import prop_zones_v2 as v2
    v2.PBP_WEEKS = PBP_WEEKS
SATURDAY_GAMES = ["CIN-IND", "WSH-MIN"]
SATURDAY_TEAMS = ["CIN", "IND", "MIN", "WSH"]
SKILL = ("QB", "RB", "WR", "TE")
ZONE_ORDER = ["wr_deep", "wr_inter", "wr_short", "te", "qb_rush", "qb_pass", "rb_rush", "rb_rec"]
ZONE_LABELS = {
    "wr_deep": "WR Deep (>15 air yards)",
    "wr_inter": "WR Intermediate (5–20 air yards)",
    "wr_short": "WR Short (<10 air yards)",
    "te": "Tight End",
    "qb_rush": "QB Rushing",
    "qb_pass": "QB Passing",
    "rb_rush": "RB Rushing",
    "rb_rec": "RB Receiving",
}
RANK_CONVENTION = (
    "1 = most allowed (softest defense / darkest purple), "
    "32 = fewest allowed (toughest defense / lightest lavender)"
)
TEAM_METRICS = {
    "passing_epa": {"label": "Passing EPA", "unit": "EPA/G"},
    "passing_yards": {"label": "Passing Yards/G", "unit": "yd/G"},
    "receiving_tds": {"label": "Receiving TDs/G", "unit": "TD/G"},
    "rushing_yards": {"label": "Rushing Yards/G", "unit": "yd/G"},
    "rushing_tds": {"label": "Rushing TDs/G", "unit": "TD/G"},
}
PLAYER_METRICS = {
    "receiving_yards": {"label": "Receiving Yards", "unit": "yd/G", "positions": ("WR", "TE", "RB")},
    "receptions": {"label": "Receptions", "unit": "rec/G", "positions": ("WR", "TE", "RB")},
    "rushing_yards": {"label": "Rushing Yards", "unit": "yd/G", "positions": ("RB", "QB")},
    "passing_yards": {"label": "Passing Yards", "unit": "yd/G", "positions": ("QB",)},
    "tds": {"label": "TDs", "unit": "TD/G", "positions": ("QB", "RB", "WR", "TE")},
}
NFL_TEAMS = (
    "ARI", "ATL", "BAL", "BUF", "CAR", "CHI", "CIN", "CLE", "DAL", "DEN", "DET", "GB",
    "HOU", "IND", "JAX", "KC", "LAC", "LAR", "LV", "MIA", "MIN", "NE", "NO", "NYG",
    "NYJ", "PHI", "PIT", "SEA", "SF", "TB", "TEN", "WSH",
)
TEAM_NICKNAMES = {
    "ARI": "Cardinals", "ATL": "Falcons", "BAL": "Ravens", "BUF": "Bills", "CAR": "Panthers",
    "CHI": "Bears", "CIN": "Bengals", "CLE": "Browns", "DAL": "Cowboys", "DEN": "Broncos",
    "DET": "Lions", "GB": "Packers", "HOU": "Texans", "IND": "Colts", "JAX": "Jaguars",
    "KC": "Chiefs", "LAC": "Chargers", "LAR": "Rams", "LV": "Raiders", "MIA": "Dolphins",
    "MIN": "Vikings", "NE": "Patriots", "NO": "Saints", "NYG": "Giants", "NYJ": "Jets",
    "PHI": "Eagles", "PIT": "Steelers", "SEA": "Seahawks", "SF": "49ers", "TB": "Buccaneers",
    "TEN": "Titans", "WSH": "Commanders",
}
TEAM_COLORS = {
    "ARI": "#97233F", "ATL": "#A71930", "BAL": "#241773", "BUF": "#00338D", "CAR": "#0085CA",
    "CHI": "#0B162A", "CIN": "#FB4F14", "CLE": "#FF3C00", "DAL": "#869397", "DEN": "#FB4F14",
    "DET": "#0076B6", "GB": "#203731", "HOU": "#A71930", "IND": "#002C5F", "JAX": "#006778",
    "KC": "#E31837", "LAC": "#0080C6", "LAR": "#003594", "LV": "#A5ACAF", "MIA": "#008E97",
    "MIN": "#4F2683", "NE": "#002244", "NO": "#D3BC8D", "NYG": "#0B2265", "NYJ": "#125740",
    "PHI": "#004C54", "PIT": "#FFB612", "SEA": "#69BE28", "SF": "#AA0000", "TB": "#D50A0A",
    "TEN": "#4B92DB", "WSH": "#5A1414",
}
LAB_ZONES = ("air_deep", "air_mid", "air_short", "runDefense")
LAB_ZONE_LABELS = {
    "air_deep": "20+ AIR YARDS",
    "air_mid": "10–19 AIR YARDS",
    "air_short": "0–9 AIR YARDS",
    "runDefense": "RUN DEFENSE",
}
OUT_STATUSES = {
    "out", "ir", "injured reserve", "doubtful", "inactive", "pup", "nfi",
    "suspended", "reserve/injured", "physically unable",
}
ROSTER_OUT = {"RES", "INA", "CUT", "RET", "EXE", "PUP", "NFI", "SUS", "NON"}
CHROME_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)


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


def round_num(value, places=3) -> float:
    return round(finite(value), places)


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


def last_name(name: str) -> str:
    parts = [part for part in str(name or "").split() if part and part.lower().rstrip(".") not in {"jr", "sr", "ii", "iii", "iv", "v"}]
    return parts[-1] if parts else str(name or "")


def median(values: list[float]) -> float:
    ordered = sorted(finite(v) for v in values)
    if not ordered:
        return 0.0
    mid = len(ordered) // 2
    if len(ordered) % 2:
        return ordered[mid]
    return (ordered[mid - 1] + ordered[mid]) / 2.0


def mean(values: list[float]) -> float:
    clean = [finite(v) for v in values]
    return sum(clean) / len(clean) if clean else 0.0


def status_is_out(status) -> bool:
    text = str(status or "").strip().lower()
    if not text:
        return False
    if text in {"active", "questionable", "probable", "act"}:
        return False
    if any(token in text for token in OUT_STATUSES):
        return True
    return text.startswith("out") or text.startswith("doubtful")


def sources_for(season: int) -> dict[str, str]:
    return {
        "games": f"{RELEASE}/schedules/games.csv",
        "stats": f"{RELEASE}/stats_player/stats_player_week_{season}.csv",
        "snaps": f"{RELEASE}/snap_counts/snap_counts_{season}.csv",
        "pbp": f"{RELEASE}/pbp/play_by_play_{season}.parquet",
        "roster": f"{RELEASE}/rosters/roster_{season}.csv",
        "players": f"{RELEASE}/players/players.csv",
    }


def load_status(path: Path | None = None) -> dict:
    if path and Path(path).exists():
        return json.loads(Path(path).read_text())
    request = urllib.request.Request(
        STATUS_URL,
        headers={"User-Agent": CHROME_UA, "Accept": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def availability_index(status: dict, roster: pd.DataFrame) -> dict:
    """Ruled-out names and ids from /api/status plus roster RES/INA rows."""
    out_ids: set[str] = set()
    out_names: set[tuple[str, str]] = set()
    active_ids: set[str] = set()
    teams = (status or {}).get("teams") or {}
    for abbr, team in teams.items():
        canon = canon_team(abbr) or canon_team(team.get("abbr"))
        if not canon:
            continue
        for row in team.get("out") or []:
            if not status_is_out(row.get("status")):
                continue
            pid = espn_id_text(row.get("id"))
            if pid:
                out_ids.add(pid)
            key = name_key(row.get("name"))
            if key:
                out_names.add((canon, key))
        for row in team.get("active") or []:
            pid = espn_id_text(row.get("id"))
            if pid:
                active_ids.add(pid)
    if roster is not None and not roster.empty:
        latest = roster
        if "week" in roster.columns:
            latest = roster[roster["week"] == roster["week"].max()]
        for rec in latest.itertuples(index=False):
            status_code = str(getattr(rec, "status", "") or "").upper()
            team = canon_team(getattr(rec, "team", None))
            pid = espn_id_text(getattr(rec, "espn_id", None))
            key = name_key(getattr(rec, "full_name", None))
            if status_code in ROSTER_OUT:
                if pid:
                    out_ids.add(pid)
                if team and key:
                    out_names.add((team, key))
    return {"outIds": out_ids, "outNames": out_names, "activeIds": active_ids}


def player_is_out(index: dict, team: str, name: str, espn_id: str) -> bool:
    pid = espn_id_text(espn_id)
    if pid and pid in index["outIds"]:
        return True
    key = name_key(name)
    canon = canon_team(team)
    return bool(canon and key and (canon, key) in index["outNames"])


ACTIVE_ROSTER_STATUSES = {"ACT", "ACTIVE"}


def confirmed_qb_starters(starters: dict, status: dict, week: int) -> dict[str, str]:
    """Week 16 confirmed QB names from qb-starters.json, then live ESPN starter/expected."""
    chosen = {}
    for team in NFL_TEAMS:
        override = qb_override(starters, week, team)
        name = override.get("qb") if override else None
        live = ((status or {}).get("teams") or {}).get(team) or ((status or {}).get("teams") or {}).get({"WSH": "WAS", "LAR": "LA"}.get(team, team))
        if not name and live:
            name = ((live.get("starter") or {}).get("name")) or ((live.get("expected") or {}).get("name"))
        if name:
            chosen[team] = name
    return chosen


def roster_status_allows(status, team: str, name: str, confirmed_qbs: dict[str, str] | None = None) -> bool:
    text = str(status or "").strip().upper()
    if not text or text in ACTIVE_ROSTER_STATUSES:
        return True
    confirmed = (confirmed_qbs or {}).get(canon_team(team) or "")
    return bool(text == "DEV" and confirmed and name_key(name) == name_key(confirmed))


def qb_override(starters: dict, week: int, team: str) -> dict | None:
    weeks = (starters or {}).get("weeks") or {}
    chosen = None
    chosen_week = -1
    aliases = {team, {"LAR": "LA", "WSH": "WAS"}.get(team, team), {"LA": "LAR", "WAS": "WSH"}.get(team, team)}
    for key, bucket in weeks.items():
        number = int(key) if str(key).isdigit() else None
        if number is None or number > week or number < chosen_week or not isinstance(bucket, dict):
            continue
        spec = None
        found = False
        for alias in aliases:
            if alias in bucket:
                spec = bucket[alias]
                found = True
                break
        if not found:
            continue
        chosen = spec
        chosen_week = number
    return chosen if isinstance(chosen, dict) else None


def ensure_files(season: int, root: Path, cache: Path | None = None) -> dict[str, Path]:
    folder = cache or cache_dir(root)
    files = {}
    for name, url in sources_for(season).items():
        dest = folder / url.rsplit("/", 1)[-1]
        files[name] = download(url, dest, required=True)
    return files


def filter_reg(frame: pd.DataFrame, season: int, week_col="week") -> pd.DataFrame:
    out = frame.copy()
    if "season" in out.columns:
        out = out[out["season"] == season]
    type_col = "season_type" if "season_type" in out.columns else "game_type" if "game_type" in out.columns else None
    if type_col:
        out = out[out[type_col].astype(str).str.upper().isin(["REG", "REGULAR"])]
    out = out[(out[week_col] >= PBP_WEEKS[0]) & (out[week_col] <= PBP_WEEKS[1])]
    return out


def prepare_stats(stats: pd.DataFrame, season: int) -> pd.DataFrame:
    frame = filter_reg(stats, season)
    frame["team"] = frame["team"].map(canon_team)
    frame["opponent_team"] = frame["opponent_team"].map(canon_team)
    frame["position"] = frame["position"].replace({"FB": "RB", "HB": "RB"})
    for col in (
        "passing_yards", "passing_tds", "passing_epa", "attempts", "completions",
        "sack_yards_lost", "rushing_yards", "rushing_tds", "carries", "receptions", "targets",
        "receiving_yards", "receiving_tds", "receiving_air_yards",
    ):
        if col in frame.columns:
            frame[col] = pd.to_numeric(frame[col], errors="coerce").fillna(0.0)
    frame["player_display_name"] = frame["player_display_name"].fillna(frame.get("player_name"))
    return frame


def prepare_pbp(pbp: pd.DataFrame, season: int) -> pd.DataFrame:
    frame = filter_reg(pbp, season)
    frame["posteam"] = frame["posteam"].map(canon_team)
    frame["defteam"] = frame["defteam"].map(canon_team)
    for col in (
        "epa", "air_yards", "yards_gained", "receiving_yards", "passing_yards",
        "rushing_yards", "complete_pass", "pass_attempt", "rush_attempt",
        "pass_touchdown", "rush_touchdown", "pass", "rush", "sack", "qb_scramble",
        "two_point_attempt",
    ):
        if col in frame.columns:
            frame[col] = pd.to_numeric(frame[col], errors="coerce")
    return frame


def prepare_snaps(snaps: pd.DataFrame, season: int) -> pd.DataFrame:
    frame = filter_reg(snaps, season)
    frame["team"] = frame["team"].map(canon_team)
    frame["offense_pct"] = pd.to_numeric(frame.get("offense_pct"), errors="coerce").fillna(0.0)
    frame["offense_snaps"] = pd.to_numeric(frame.get("offense_snaps"), errors="coerce").fillna(0.0)
    return frame


def prepare_roster(roster: pd.DataFrame) -> pd.DataFrame:
    frame = roster.copy()
    frame["team"] = frame["team"].map(canon_team)
    frame["espn_id"] = frame["espn_id"].map(espn_id_text)
    frame["position"] = frame["position"].replace({"FB": "RB", "HB": "RB"})
    if "week" in frame.columns:
        latest = frame["week"].max()
        # Week 16 roster rows are availability, not Week 16 stats.
        frame = frame[frame["week"] == latest]
    return frame


def player_lookup(stats: pd.DataFrame, roster: pd.DataFrame, players: pd.DataFrame) -> dict:
    by_gsis = {}
    if players is not None and not players.empty:
        for rec in players.itertuples(index=False):
            gsis = str(getattr(rec, "gsis_id", "") or "")
            if not gsis or gsis == "nan":
                continue
            by_gsis[gsis] = {
                "name": getattr(rec, "display_name", None) or getattr(rec, "short_name", None),
                "position": str(getattr(rec, "position", "") or "").replace("FB", "RB"),
                "espnId": espn_id_text(getattr(rec, "espn_id", None)),
                "team": canon_team(getattr(rec, "latest_team", None)),
            }
    if roster is not None and not roster.empty:
        for rec in roster.itertuples(index=False):
            gsis = str(getattr(rec, "gsis_id", "") or "")
            if not gsis or gsis == "nan":
                continue
            current = by_gsis.get(gsis, {})
            current.update({
                "name": getattr(rec, "full_name", None) or current.get("name"),
                "position": str(getattr(rec, "position", "") or current.get("position") or "").replace("FB", "RB"),
                "espnId": espn_id_text(getattr(rec, "espn_id", None)) or current.get("espnId") or "",
                "team": canon_team(getattr(rec, "team", None)) or current.get("team"),
                "status": str(getattr(rec, "status", "") or ""),
            })
            by_gsis[gsis] = current
    latest_stats = stats.sort_values("week").groupby("player_id").tail(1)
    for rec in latest_stats.itertuples(index=False):
        gsis = str(getattr(rec, "player_id", "") or "")
        current = by_gsis.get(gsis, {})
        current.update({
            "name": getattr(rec, "player_display_name", None) or current.get("name"),
            "position": str(getattr(rec, "position", "") or current.get("position") or "").replace("FB", "RB"),
            "team": canon_team(getattr(rec, "team", None)) or current.get("team"),
        })
        by_gsis[gsis] = current
    return by_gsis


def team_game_table(stats: pd.DataFrame, pbp: pd.DataFrame) -> pd.DataFrame:
    grouped = stats.groupby(["team", "week", "game_id", "opponent_team"], as_index=False).agg(
        passing_yards=("passing_yards", "sum"),
        sack_yards_lost=("sack_yards_lost", "sum"),
        receiving_tds=("receiving_tds", "sum"),
        rushing_yards=("rushing_yards", "sum"),
        rushing_tds=("rushing_tds", "sum"),
        passing_epa_stats=("passing_epa", "sum"),
    )
    grouped["net_passing_yards"] = grouped["passing_yards"] + grouped["sack_yards_lost"]
    plays = pbp[pbp["posteam"].notna() & pbp["defteam"].notna()].copy()
    pass_plays = plays[(plays["pass"] == 1) | (plays["sack"] == 1)]
    epa = pass_plays.groupby(["posteam", "week", "game_id"], as_index=False)["epa"].sum()
    epa = epa.rename(columns={"posteam": "team", "epa": "passing_epa"})
    merged = grouped.merge(epa, on=["team", "week", "game_id"], how="left")
    merged["passing_epa"] = merged["passing_epa"].fillna(merged["passing_epa_stats"]).fillna(0.0)
    return merged.sort_values(["team", "week"])


def rolling_team_values(games: pd.DataFrame, team: str, window: int) -> dict:
    rows = games[games["team"] == team].sort_values("week").tail(window)
    defense = games[games["opponent_team"] == team].sort_values("week").tail(window)
    out = {"gamesOff": int(len(rows)), "gamesDef": int(len(defense))}
    for metric in TEAM_METRICS:
        out[metric] = {
            "off": mean(rows[metric].tolist()) if len(rows) else 0.0,
            "def": mean(defense[metric].tolist()) if len(defense) else 0.0,
        }
    return out


def quadrant_for(x: float, y: float, x_mid: float, y_mid: float) -> str:
    good_o = x >= x_mid
    bad_d = y >= y_mid
    if good_o and bad_d:
        return "Eruption Spot"
    if (not good_o) and bad_d:
        return "Bad O vs. Bad D"
    if good_o and (not bad_d):
        return "Good O vs. Good D"
    return "Bad O vs. Good D"


def week16_slate(board: dict, games: pd.DataFrame, season: int, week: int) -> list[dict]:
    slate = []
    board_games = board.get("games") or []
    if board_games:
        for row in board_games:
            away = canon_team(row.get("away"))
            home = canon_team(row.get("home"))
            if not away or not home:
                continue
            slate.append({
                "gameKey": f"{away}-{home}",
                "away": away,
                "home": home,
                "kickoffUtc": row.get("kickoff") or "",
            })
        return slate
    week_games = games[(games["season"] == season) & (games["game_type"] == "REG") & (games["week"] == week)]
    for rec in week_games.itertuples(index=False):
        away = canon_team(rec.away_team)
        home = canon_team(rec.home_team)
        kick = ""
        if getattr(rec, "gameday", None) and getattr(rec, "gametime", None):
            kick = f"{rec.gameday}T{rec.gametime}:00"
        slate.append({"gameKey": f"{away}-{home}", "away": away, "home": home, "kickoffUtc": kick})
    return slate


def team_opponents(slate: list[dict]) -> dict:
    mapping = {}
    for game in slate:
        mapping[game["away"]] = {
            "opp": game["home"], "isHome": False, "gameKey": game["gameKey"],
            "matchupLabel": f"@ {game['home']}", "isSaturdayGame": game["gameKey"] in SATURDAY_GAMES,
        }
        mapping[game["home"]] = {
            "opp": game["away"], "isHome": True, "gameKey": game["gameKey"],
            "matchupLabel": f"vs. {game['away']}", "isSaturdayGame": game["gameKey"] in SATURDAY_GAMES,
        }
    return mapping


def build_team_eruption(team_games: pd.DataFrame, slate: list[dict]) -> dict:
    opponents = team_opponents(slate)
    rolled = {team: rolling_team_values(team_games, team, TEAM_WINDOW) for team in NFL_TEAMS}
    metrics = {}
    for key, meta in TEAM_METRICS.items():
        xs = [rolled[team][key]["off"] for team in NFL_TEAMS]
        ys = [rolled[opponents[team]["opp"]][key]["def"] for team in NFL_TEAMS]
        x_mid, y_mid = median(xs), median(ys)
        x_mean, y_mean = mean(xs), mean(ys)
        teams = []
        for team in NFL_TEAMS:
            info = opponents[team]
            x = rolled[team][key]["off"]
            y = rolled[info["opp"]][key]["def"]
            teams.append({
                "team": team,
                "opp": info["opp"],
                "isHome": info["isHome"],
                "gameKey": info["gameKey"],
                "matchupLabel": info["matchupLabel"],
                "isSaturdayGame": info["isSaturdayGame"],
                "gamesOff": rolled[team]["gamesOff"],
                "gamesDef": rolled[info["opp"]]["gamesDef"],
                "x": round_num(x, 4 if key == "passing_epa" else 3),
                "y": round_num(y, 4 if key == "passing_epa" else 3),
                "quadrant": quadrant_for(x, y, x_mid, y_mid),
            })
        metrics[key] = {
            "label": meta["label"],
            "unit": meta["unit"],
            "window": TEAM_WINDOW,
            "xMid": round_num(x_mid, 4 if key == "passing_epa" else 3),
            "yMid": round_num(y_mid, 4 if key == "passing_epa" else 3),
            "xMean": round_num(x_mean, 4 if key == "passing_epa" else 3),
            "yMean": round_num(y_mean, 4 if key == "passing_epa" else 3),
            "teams": teams,
        }
    return {"windowGames": TEAM_WINDOW, "metrics": metrics}


def pos_group_game_allowed(stats: pd.DataFrame) -> dict:
    """(defense, week, pos, metric) → allowed total in that game."""
    skill = stats[stats["position"].isin(SKILL)].copy()
    skill["tds"] = skill["rushing_tds"] + skill["receiving_tds"]
    qb = skill["position"] == "QB"
    skill.loc[qb, "tds"] = skill.loc[qb, "passing_tds"] + skill.loc[qb, "rushing_tds"]
    allowed = {}
    grouped = skill.groupby(["opponent_team", "week", "position"], as_index=False).agg(
        receiving_yards=("receiving_yards", "sum"),
        receptions=("receptions", "sum"),
        rushing_yards=("rushing_yards", "sum"),
        passing_yards=("passing_yards", "sum"),
        tds=("tds", "sum"),
        offense=("team", "first"),
    )
    for rec in grouped.itertuples(index=False):
        allowed[(rec.opponent_team, int(rec.week), rec.position)] = {
            "receiving_yards": finite(rec.receiving_yards),
            "receptions": finite(rec.receptions),
            "rushing_yards": finite(rec.rushing_yards),
            "passing_yards": finite(rec.passing_yards),
            "tds": finite(rec.tds),
            "offense": rec.offense,
        }
    return allowed


def pos_group_season_avg(stats: pd.DataFrame) -> dict:
    skill = stats[stats["position"].isin(SKILL)].copy()
    skill["tds"] = skill["rushing_tds"] + skill["receiving_tds"]
    qb = skill["position"] == "QB"
    skill.loc[qb, "tds"] = skill.loc[qb, "passing_tds"] + skill.loc[qb, "rushing_tds"]
    game = skill.groupby(["team", "week", "position"], as_index=False).agg(
        receiving_yards=("receiving_yards", "sum"),
        receptions=("receptions", "sum"),
        rushing_yards=("rushing_yards", "sum"),
        passing_yards=("passing_yards", "sum"),
        tds=("tds", "sum"),
    )
    season = game.groupby(["team", "position"], as_index=False).mean(numeric_only=True)
    out = {}
    for rec in season.itertuples(index=False):
        out[(rec.team, rec.position)] = {
            "receiving_yards": finite(rec.receiving_yards),
            "receptions": finite(rec.receptions),
            "rushing_yards": finite(rec.rushing_yards),
            "passing_yards": finite(rec.passing_yards),
            "tds": finite(rec.tds),
        }
    return out


def sos_adjusted(defense: str, position: str, metric: str, allowed: dict, season_avg: dict, defense_weeks: dict) -> float:
    residuals = []
    for week in defense_weeks.get(defense, []):
        if week < SOS_WEEKS[0] or week > SOS_WEEKS[1]:
            continue
        row = allowed.get((defense, week, position))
        if not row:
            continue
        offense = row["offense"]
        baseline = (season_avg.get((offense, position)) or {}).get(metric, 0.0)
        residuals.append(finite(row.get(metric, 0.0)) - finite(baseline))
    return mean(residuals)


def player_metric_value(row, metric: str) -> float:
    if metric == "tds":
        if row.position == "QB":
            return finite(row.passing_tds) + finite(row.rushing_tds)
        return finite(row.rushing_tds) + finite(row.receiving_tds)
    return finite(getattr(row, metric, 0.0))


def healthy_skill_players(
    stats: pd.DataFrame,
    roster: pd.DataFrame,
    lookup: dict,
    index: dict,
    slate_teams: set[str],
    confirmed_qbs: dict[str, str] | None = None,
) -> list[dict]:
    latest_roster = {}
    if roster is not None and not roster.empty:
        latest = roster
        if "week" in roster.columns:
            latest = roster[roster["week"] == roster["week"].max()]
        for rec in latest.itertuples(index=False):
            team = canon_team(rec.team)
            name = getattr(rec, "full_name", "")
            latest_roster[(team, name_key(name))] = rec
            gsis = str(getattr(rec, "gsis_id", "") or "")
            if gsis:
                latest_roster[gsis] = rec
    players = []
    seen = set()
    skill = stats[stats["position"].isin(SKILL)]
    latest = skill.sort_values("week").groupby("player_id").tail(1)
    for rec in latest.itertuples(index=False):
        gsis = str(rec.player_id)
        info = lookup.get(gsis, {})
        team = canon_team(info.get("team") or rec.team)
        if team not in slate_teams:
            continue
        name = info.get("name") or rec.player_display_name
        espn = info.get("espnId") or ""
        position = str(info.get("position") or rec.position or "").replace("FB", "RB")
        if position not in SKILL:
            continue
        roster_row = latest_roster.get(gsis)
        if roster_row is None:
            roster_row = latest_roster.get((team, name_key(name)))
        # Cut/released players drop off the latest roster week entirely.
        if roster_row is None:
            continue
        roster_status = str(getattr(roster_row, "status", "") or "").upper()
        roster_team = canon_team(getattr(roster_row, "team", None)) or team
        roster_name = getattr(roster_row, "full_name", None) or name
        if not roster_status_allows(roster_status, roster_team, roster_name, confirmed_qbs):
            continue
        espn = espn_id_text(getattr(roster_row, "espn_id", None)) or espn
        team = roster_team
        name = roster_name
        if team not in slate_teams:
            continue
        if not espn:
            continue
        if player_is_out(index, team, name, espn):
            continue
        key = (team, gsis)
        if key in seen:
            continue
        seen.add(key)
        players.append({
            "gsis": gsis,
            "name": name,
            "lastName": last_name(name),
            "team": team,
            "position": position,
            "espnId": espn,
            "headshotUrl": headshot_url(espn),
        })
    return players


def build_player_matchups(
    stats: pd.DataFrame,
    roster: pd.DataFrame,
    lookup: dict,
    index: dict,
    slate: list[dict],
    confirmed_qbs: dict[str, str] | None = None,
) -> dict:
    opponents = team_opponents(slate)
    slate_teams = set(opponents)
    allowed = pos_group_game_allowed(stats)
    season_avg = pos_group_season_avg(stats)
    defense_weeks = {
        team: sorted({int(week) for week in stats.loc[stats["opponent_team"] == team, "week"].unique()})
        for team in NFL_TEAMS
    }
    pool = healthy_skill_players(stats, roster, lookup, index, slate_teams, confirmed_qbs)
    by_player = {row["gsis"]: stats[stats["player_id"] == row["gsis"]].sort_values("week") for row in pool}
    metrics = {}
    for key, meta in PLAYER_METRICS.items():
        rows = []
        for player in pool:
            if player["position"] not in meta["positions"]:
                continue
            hist = by_player[player["gsis"]]
            hist = hist[hist["team"] == player["team"]]
            if hist.empty:
                hist = by_player[player["gsis"]]
            recent = hist.tail(PLAYER_WINDOW)
            values = [player_metric_value(rec, key) for rec in recent.itertuples(index=False)]
            if not values:
                continue
            avg = mean(values)
            usage = 0.0
            if key in {"receiving_yards", "receptions"}:
                usage = mean([finite(rec.targets) for rec in recent.itertuples(index=False)])
            elif key == "rushing_yards":
                usage = mean([finite(rec.carries) for rec in recent.itertuples(index=False)])
            elif key == "passing_yards":
                usage = mean([finite(rec.attempts) for rec in recent.itertuples(index=False)])
            else:
                usage = mean([
                    finite(rec.attempts) + finite(rec.carries) + finite(rec.targets)
                    for rec in recent.itertuples(index=False)
                ])
            if usage <= 0 and avg <= 0:
                continue
            info = opponents[player["team"]]
            sos = sos_adjusted(info["opp"], player["position"], key, allowed, season_avg, defense_weeks)
            rows.append({
                "name": player["name"],
                "lastName": player["lastName"],
                "team": player["team"],
                "opp": info["opp"],
                "gameKey": info["gameKey"],
                "isSaturdayGame": info["isSaturdayGame"],
                "position": player["position"],
                "espnId": player["espnId"],
                "headshotUrl": player["headshotUrl"],
                "gamesL6": int(len(recent)),
                "avgL6": round_num(avg, 3),
                "sosAdjOppAllowed": round_num(sos, 3),
                "x": round_num(avg, 3),
                "y": round_num(sos, 3),
            })
        xs = [row["x"] for row in rows]
        ys = [row["y"] for row in rows]
        metrics[key] = {
            "label": meta["label"],
            "unit": meta["unit"],
            "xMid": round_num(median(xs), 3),
            "yMid": round_num(median(ys), 3),
            "xMean": round_num(mean(xs), 3),
            "yMean": round_num(mean(ys), 3),
            "count": len(rows),
            "saturdayCount": sum(1 for row in rows if row["isSaturdayGame"]),
            "players": rows,
        }
    return {
        "windowPlayerGames": PLAYER_WINDOW,
        "sosWindowWeeks": [SOS_WEEKS[0], SOS_WEEKS[1]],
        "metrics": metrics,
    }


def attach_positions(pbp: pd.DataFrame, lookup: dict) -> pd.DataFrame:
    frame = pbp.copy()
    rec_pos = []
    rush_pos = []
    pass_pos = []
    for rec in frame.itertuples(index=False):
        receiver = lookup.get(str(getattr(rec, "receiver_player_id", "") or ""), {})
        rusher = lookup.get(str(getattr(rec, "rusher_player_id", "") or ""), {})
        passer = lookup.get(str(getattr(rec, "passer_player_id", "") or ""), {})
        rec_pos.append(str(receiver.get("position") or "").replace("FB", "RB"))
        rush_pos.append(str(rusher.get("position") or "").replace("FB", "RB"))
        pass_pos.append(str(passer.get("position") or "QB"))
    frame["receiver_pos"] = rec_pos
    frame["rusher_pos"] = rush_pos
    frame["passer_pos"] = pass_pos
    return frame


def zone_mask(frame: pd.DataFrame, zone: str) -> pd.Series:
    two = frame["two_point_attempt"].fillna(0) == 1 if "two_point_attempt" in frame.columns else False
    if zone in {"wr_deep", "wr_inter", "wr_short"}:
        air = frame["air_yards"]
        base = (
            (frame["pass_attempt"].fillna(0) == 1)
            & frame["receiver_player_id"].notna()
            & (frame["receiver_pos"] == "WR")
            & air.notna()
            & ~two
        )
        if zone == "wr_deep":
            return base & (air > 15)
        if zone == "wr_inter":
            return base & (air >= 5) & (air <= 20)
        return base & (air < 10)
    if zone == "te":
        return (
            (frame["pass_attempt"].fillna(0) == 1)
            & frame["receiver_player_id"].notna()
            & (frame["receiver_pos"] == "TE")
            & ~two
        )
    if zone == "rb_rec":
        return (
            (frame["pass_attempt"].fillna(0) == 1)
            & frame["receiver_player_id"].notna()
            & (frame["receiver_pos"] == "RB")
            & ~two
        )
    if zone == "qb_pass":
        return ((frame["pass_attempt"].fillna(0) == 1) | (frame["sack"].fillna(0) == 1)) & ~two
    if zone == "qb_rush":
        return (frame["rush_attempt"].fillna(0) == 1) & (frame["rusher_pos"] == "QB") & ~two
    if zone == "rb_rush":
        return (frame["rush_attempt"].fillna(0) == 1) & (frame["rusher_pos"] == "RB") & ~two
    return pd.Series(False, index=frame.index)


def zone_game_totals(frame: pd.DataFrame, zone: str) -> pd.DataFrame:
    subset = frame[zone_mask(frame, zone)].copy()
    if subset.empty:
        return pd.DataFrame(columns=["defteam", "game_id", "yards", "receptions", "tds"])
    if zone == "qb_pass":
        subset["yards"] = subset["passing_yards"].fillna(subset["yards_gained"]).fillna(0.0)
        subset["receptions"] = subset["complete_pass"].fillna(0.0)
        subset["tds"] = subset["pass_touchdown"].fillna(0.0)
    elif zone in {"qb_rush", "rb_rush"}:
        subset["yards"] = subset["rushing_yards"].fillna(subset["yards_gained"]).fillna(0.0)
        subset["receptions"] = 1.0
        subset["tds"] = subset["rush_touchdown"].fillna(0.0)
    else:
        subset["yards"] = subset["receiving_yards"].fillna(0.0)
        subset["receptions"] = subset["complete_pass"].fillna(0.0)
        rec_td = subset["pass_touchdown"].fillna(0.0)
        subset["tds"] = rec_td
    grouped = subset.groupby(["defteam", "game_id"], as_index=False).agg(
        yards=("yards", "sum"),
        receptions=("receptions", "sum"),
        tds=("tds", "sum"),
    )
    return grouped


def defense_zone_rates(pbp: pd.DataFrame, defense_games: dict) -> dict:
    rates = {team: {} for team in NFL_TEAMS}
    for zone in ZONE_ORDER:
        totals = zone_game_totals(pbp, zone)
        for team in NFL_TEAMS:
            games = max(int(defense_games.get(team, 0)), 1)
            rows = totals[totals["defteam"] == team]
            rates[team][zone] = {
                "yards": finite(rows["yards"].sum()) / games if len(rows) else 0.0,
                "receptions": finite(rows["receptions"].sum()) / games if len(rows) else 0.0,
                "tds": finite(rows["tds"].sum()) / games if len(rows) else 0.0,
                "games": int(defense_games.get(team, 0)),
            }
    return rates


def rank_bijection(values: dict[str, float]) -> dict[str, int]:
    ordered = sorted(values.items(), key=lambda item: (-finite(item[1]), item[0]))
    return {team: rank for rank, (team, _) in enumerate(ordered, start=1)}


def unit_labels(zone: str) -> dict:
    if zone == "qb_pass":
        rec = "cmp/G"
    elif zone in {"qb_rush", "rb_rush"}:
        rec = "att/G"
    else:
        rec = "rec/G"
    return {"yards": "yd/G", "receptions": rec, "tds": "TD/G"}


def snap_share(snaps: pd.DataFrame, team: str, name: str) -> float:
    rows = snaps[(snaps["team"] == team) & (snaps["player"].map(name_key) == name_key(name))]
    if rows.empty:
        return 0.0
    recent = rows.sort_values("week").tail(PLAYER_WINDOW)
    return mean(recent["offense_pct"].tolist())


def usage_note(stats: pd.DataFrame, snaps: pd.DataFrame, player: dict, zone: str) -> str:
    hist = stats[(stats["player_id"] == player["gsis"]) & (stats["team"] == player["team"])].sort_values("week").tail(PLAYER_WINDOW)
    if hist.empty:
        hist = stats[stats["player_id"] == player["gsis"]].sort_values("week").tail(PLAYER_WINDOW)
    snaps_pct = snap_share(snaps, player["team"], player["name"])
    snap_txt = f"{round(snaps_pct * 100):.0f}% snaps" if snaps_pct <= 1.5 else f"{round(snaps_pct):.0f}% snaps"
    if zone in {"wr_deep", "wr_inter", "wr_short", "te", "rb_rec"}:
        tgt = mean(hist["targets"].tolist()) if len(hist) else 0.0
        rec = mean(hist["receptions"].tolist()) if len(hist) else 0.0
        return f"L6 {tgt:.1f} tgt/G · {rec:.1f} rec/G · {snap_txt}"
    if zone == "qb_pass":
        att = mean(hist["attempts"].tolist()) if len(hist) else 0.0
        yds = mean(hist["passing_yards"].tolist()) if len(hist) else 0.0
        return f"L6 {att:.1f} att/G · {yds:.1f} pass yd/G · {snap_txt}"
    if zone == "qb_rush":
        car = mean(hist["carries"].tolist()) if len(hist) else 0.0
        yds = mean(hist["rushing_yards"].tolist()) if len(hist) else 0.0
        return f"L6 {car:.1f} rush/G · {yds:.1f} rush yd/G · {snap_txt}"
    car = mean(hist["carries"].tolist()) if len(hist) else 0.0
    yds = mean(hist["rushing_yards"].tolist()) if len(hist) else 0.0
    return f"L6 {car:.1f} rush/G · {yds:.1f} rush yd/G · {snap_txt}"


def pick_starter(pool: list[dict], stats: pd.DataFrame, team: str, position: str, score_col: str, preferred_name: str | None = None) -> dict | None:
    candidates = [row for row in pool if row["team"] == team and row["position"] == position]
    if preferred_name:
        for row in candidates:
            if name_key(row["name"]) == name_key(preferred_name):
                return row
        # Named starter is missing from the recent stats pool; caller synthesizes.
        return None
    scored = []
    for row in candidates:
        hist = stats[(stats["player_id"] == row["gsis"]) & (stats["week"] >= 10)]
        scored.append((mean(hist[score_col].tolist()) if len(hist) else 0.0, row["name"], row))
    scored.sort(key=lambda item: (-item[0], item[1]))
    return scored[0][2] if scored else None


def resolve_qb(team: str, pool: list[dict], stats: pd.DataFrame, starters: dict, status: dict, week: int, index: dict, lookup: dict, roster: pd.DataFrame) -> dict | None:
    override = qb_override(starters, week, team)
    preferred = override.get("qb") if override else None
    ruled_out_name = override.get("out") if override else None
    live = ((status or {}).get("teams") or {}).get(team) or ((status or {}).get("teams") or {}).get({"WSH": "WAS", "LAR": "LA"}.get(team, team))
    if not preferred and live:
        preferred = ((live.get("starter") or {}).get("name")) or ((live.get("expected") or {}).get("name"))
    picked = pick_starter(pool, stats, team, "QB", "attempts", preferred)
    if picked and not player_is_out(index, team, picked["name"], picked["espnId"]):
        if not ruled_out_name or name_key(picked["name"]) != name_key(ruled_out_name):
            return picked
    if preferred:
        # Honor qb-starters.json even when the named QB is practice-squad or has
        # no Week 1-15 attempts for this team. Still drop Out/IR/Doubtful/Inactive.
        espn = ""
        gsis = ""
        name = preferred
        if live:
            for slot in ("starter", "expected"):
                row = live.get(slot) or {}
                if name_key(row.get("name")) == name_key(preferred):
                    espn = espn_id_text(row.get("id")) or espn
                    name = row.get("name") or name
        if roster is not None and not roster.empty:
            hit = roster[roster["full_name"].map(name_key) == name_key(preferred)]
            if not hit.empty:
                rec = hit.iloc[-1]
                espn = espn_id_text(rec.get("espn_id")) or espn
                gsis = str(rec.get("gsis_id") or "")
                name = rec.get("full_name") or name
        if not espn:
            for key, info in lookup.items():
                if name_key(info.get("name")) == name_key(preferred):
                    espn = info.get("espnId") or espn
                    gsis = key
                    name = info.get("name") or name
                    break
        if espn and not player_is_out(index, team, name, espn):
            return {
                "gsis": gsis,
                "name": name,
                "lastName": last_name(name),
                "team": team,
                "position": "QB",
                "espnId": espn,
                "headshotUrl": headshot_url(espn),
            }
    fallback_pool = [
        row for row in pool
        if not ruled_out_name or name_key(row["name"]) != name_key(ruled_out_name)
    ]
    return pick_starter(fallback_pool, stats, team, "QB", "attempts")


def projected_for_zone(zone: str, team: str, pool: list[dict], stats: pd.DataFrame, snaps: pd.DataFrame, qb: dict | None) -> dict:
    if zone in {"qb_pass", "qb_rush"}:
        player = qb
    elif zone in {"wr_deep", "wr_inter", "wr_short"}:
        wr_pool = [row for row in pool if row["team"] == team and row["position"] == "WR"]
        ranked = []
        for row in wr_pool:
            hist = stats[(stats["player_id"] == row["gsis"]) & (stats["week"] >= 10)]
            ranked.append((
                mean(hist["targets"].tolist()) if len(hist) else 0.0,
                mean(hist["receiving_air_yards"].tolist()) if len(hist) else 0.0,
                mean(hist["receptions"].tolist()) if len(hist) else 0.0,
                row["name"],
                row,
            ))
        ranked.sort(key=lambda item: (-item[0], item[3]))
        top = ranked[:3] or ranked
        if zone == "wr_deep" and top:
            player = sorted(top, key=lambda item: (-item[1], item[3]))[0][4]
        elif zone == "wr_short" and top:
            player = sorted(top, key=lambda item: (-item[2], item[3]))[0][4]
        else:
            player = top[0][4] if top else None
    elif zone == "te":
        player = pick_starter(pool, stats, team, "TE", "targets")
    elif zone == "rb_rush":
        player = pick_starter(pool, stats, team, "RB", "carries")
    else:
        player = pick_starter(pool, stats, team, "RB", "targets")
    if not player:
        return {"name": "Unavailable", "position": "—", "espnId": "", "headshotUrl": "", "usageNote": "No healthy starter on the active roster."}
    return {
        "name": player["name"],
        "position": player["position"],
        "espnId": player["espnId"],
        "headshotUrl": player["headshotUrl"] or (headshot_url(player["espnId"]) if player["espnId"] else ""),
        "usageNote": usage_note(stats, snaps, player, zone),
    }


def build_field_zones(pbp: pd.DataFrame, stats: pd.DataFrame, snaps: pd.DataFrame, roster: pd.DataFrame, lookup: dict, index: dict, slate: list[dict], starters: dict, status: dict, week: int) -> dict:
    defense_games = {
        team: int(stats.loc[stats["opponent_team"] == team, "game_id"].nunique())
        for team in NFL_TEAMS
    }
    rates = defense_zone_rates(pbp, defense_games)
    ranks = {}
    for zone in ZONE_ORDER:
        ranks[zone] = {}
        for metric in ("yards", "receptions", "tds"):
            ranks[zone][metric] = rank_bijection({team: rates[team][zone][metric] for team in NFL_TEAMS})
    pool = healthy_skill_players(stats, roster, lookup, index, set(NFL_TEAMS), confirmed_qb_starters(starters, status, week))
    qb_by_team = {
        team: resolve_qb(team, pool, stats, starters, status, week, index, lookup, roster)
        for team in NFL_TEAMS
    }
    games = {}
    for game in slate:
        sides = {}
        for offense, defense, side_key in (
            (game["away"], game["home"], "awayOffense"),
            (game["home"], game["away"], "homeOffense"),
        ):
            zones = {}
            labels = unit_labels
            for zone in ZONE_ORDER:
                units = labels(zone)
                metrics = {}
                for metric in ("yards", "receptions", "tds"):
                    places = 3 if metric == "tds" else 2
                    metrics[metric] = {
                        "value": round_num(rates[defense][zone][metric], places),
                        "unitLabel": units[metric],
                        "rank": int(ranks[zone][metric][defense]),
                    }
                zones[zone] = {
                    "label": ZONE_LABELS[zone],
                    "metrics": metrics,
                    "projectedStarter": projected_for_zone(zone, offense, pool, stats, snaps, qb_by_team.get(offense)),
                }
            sides[side_key] = {
                "offense": offense,
                "defense": defense,
                "defenseGames": defense_games.get(defense, 0),
                "zones": zones,
            }
        games[game["gameKey"]] = {
            "gameKey": game["gameKey"],
            "away": game["away"],
            "home": game["home"],
            "kickoffUtc": game["kickoffUtc"],
            "isSaturdayGame": game["gameKey"] in SATURDAY_GAMES,
            "awayOffense": sides["awayOffense"],
            "homeOffense": sides["homeOffense"],
        }
    return {
        "zoneOrder": ZONE_ORDER,
        "zoneLabels": ZONE_LABELS,
        "rankConvention": RANK_CONVENTION,
        "games": games,
    }


def rank_high_best(values: dict[str, float]) -> dict[str, int]:
    """#1 = highest value."""
    return rank_bijection(values)


def rank_low_best(values: dict[str, float]) -> dict[str, int]:
    """#1 = lowest value, the standard NFL defense rank."""
    ordered = sorted(values.items(), key=lambda item: (finite(item[1]), item[0]))
    return {team: rank for rank, (team, _) in enumerate(ordered, start=1)}


def zone_tier(rank: int) -> str:
    if rank <= 10:
        return "FAVORABLE"
    if rank <= 22:
        return "NEUTRAL"
    return "DIFFICULT"


def clamp_mult(value: float) -> float:
    return max(0.75, min(1.35, finite(value, 1.0)))


def kickoff_badge(kickoff_utc: str, week: int) -> str:
    text = str(kickoff_utc or "").replace("Z", "+00:00")
    try:
        stamp = datetime.fromisoformat(text)
    except ValueError:
        return f"WEEK {week}"
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=UTC)
    local = stamp.astimezone(ET)
    return f"{local.strftime('%b').upper()} {local.day} · WEEK {week}"


def season_team_rates(team_games: pd.DataFrame) -> dict:
    rates = {}
    for team in NFL_TEAMS:
        rows = team_games[team_games["team"] == team]
        allowed = team_games[team_games["opponent_team"] == team]
        rates[team] = {
            "games": int(len(rows)),
            "passOff": mean(rows["net_passing_yards"].tolist()) if len(rows) else 0.0,
            "rushOff": mean(rows["rushing_yards"].tolist()) if len(rows) else 0.0,
            "passDef": mean(allowed["net_passing_yards"].tolist()) if len(allowed) else 0.0,
            "rushDef": mean(allowed["rushing_yards"].tolist()) if len(allowed) else 0.0,
            "rushTdDef": finite(allowed["rushing_tds"].sum()) if len(allowed) else 0.0,
        }
    return rates


def lab_pass_mask(frame: pd.DataFrame, band: str) -> pd.Series:
    two = frame["two_point_attempt"].fillna(0) == 1 if "two_point_attempt" in frame.columns else False
    air = frame["air_yards"]
    base = (
        (frame["pass_attempt"].fillna(0) == 1)
        & frame["receiver_player_id"].notna()
        & air.notna()
        & ~two
    )
    if band == "air_deep":
        return base & (air >= 20)
    if band == "air_mid":
        return base & (air >= 10) & (air <= 19)
    if band == "air_short":
        return base & (air <= 9)
    return pd.Series(False, index=frame.index)


def lab_defense_rates(pbp: pd.DataFrame, defense_games: dict) -> dict:
    rates = {team: {} for team in NFL_TEAMS}
    for band in ("air_deep", "air_mid", "air_short"):
        subset = pbp[lab_pass_mask(pbp, band)].copy()
        if subset.empty:
            for team in NFL_TEAMS:
                rates[team][band] = {"recYdsAllowedG": 0.0, "recTdAllowedG": 0.0, "catchRateAllowed": 0.0, "targets": 0}
            continue
        subset["yards"] = subset["receiving_yards"].fillna(0.0)
        subset["tds"] = subset["pass_touchdown"].fillna(0.0)
        subset["catches"] = subset["complete_pass"].fillna(0.0)
        grouped = subset.groupby("defteam", as_index=False).agg(
            yards=("yards", "sum"), tds=("tds", "sum"), catches=("catches", "sum"), targets=("yards", "size"),
        )
        by_team = {rec.defteam: rec for rec in grouped.itertuples(index=False)}
        for team in NFL_TEAMS:
            games = max(int(defense_games.get(team, 0)), 1)
            rec = by_team.get(team)
            targets = int(rec.targets) if rec is not None else 0
            catches = finite(rec.catches) if rec is not None else 0.0
            rates[team][band] = {
                "recYdsAllowedG": (finite(rec.yards) / games) if rec is not None else 0.0,
                "recTdAllowedG": (finite(rec.tds) / games) if rec is not None else 0.0,
                "catchRateAllowed": (catches / targets) if targets else 0.0,
                "targets": targets,
            }
    rushes = pbp[(pbp["rush_attempt"].fillna(0) == 1)].copy()
    if "two_point_attempt" in rushes.columns:
        rushes = rushes[rushes["two_point_attempt"].fillna(0) != 1]
    rushes["yards"] = rushes["rushing_yards"].fillna(rushes["yards_gained"]).fillna(0.0)
    rushes["tds"] = rushes["rush_touchdown"].fillna(0.0)
    for team in NFL_TEAMS:
        games = max(int(defense_games.get(team, 0)), 1)
        rows = rushes[rushes["defteam"] == team]
        qb = rows[rows["rusher_pos"] == "QB"]
        rb = rows[rows["rusher_pos"] == "RB"]
        rates[team]["runDefense"] = {
            "rushYdsAllowedG": finite(rows["yards"].sum()) / games if len(rows) else 0.0,
            "rushTdAllowedSeason": finite(rows["tds"].sum()) if len(rows) else 0.0,
            "rushTdAllowedG": finite(rows["tds"].sum()) / games if len(rows) else 0.0,
            "qbRushYdsAllowedG": finite(qb["yards"].sum()) / games if len(qb) else 0.0,
            "rbRushYdsAllowedG": finite(rb["yards"].sum()) / games if len(rb) else 0.0,
            "rbRushTdAllowedG": finite(rb["tds"].sum()) / games if len(rb) else 0.0,
        }
    return rates


def player_l6(stats: pd.DataFrame, player: dict) -> pd.DataFrame:
    hist = stats[(stats["player_id"] == player.get("gsis")) & (stats["team"] == player.get("team"))].sort_values("week")
    if hist.empty and player.get("gsis"):
        hist = stats[stats["player_id"] == player.get("gsis")].sort_values("week")
    return hist.tail(PLAYER_WINDOW)


def l6_avg(hist: pd.DataFrame, column: str) -> float:
    if hist is None or hist.empty or column not in hist.columns:
        return 0.0
    return mean(hist[column].tolist())


def sos_multiplier(defense: str, position: str, metric: str, allowed: dict, season_avg: dict, defense_weeks: dict, league_pos: dict) -> float:
    residual = sos_adjusted(defense, position, metric, allowed, season_avg, defense_weeks)
    baseline = max(abs(finite(league_pos.get((position, metric), 0.0))), 1.0)
    return clamp_mult(1.0 + residual / baseline)


def league_pos_allowed(allowed: dict) -> dict:
    buckets: dict[tuple[str, str], list[float]] = {}
    for (_defense, _week, position), row in allowed.items():
        for metric in ("receiving_yards", "receptions", "rushing_yards", "passing_yards", "tds"):
            buckets.setdefault((position, metric), []).append(finite(row.get(metric, 0.0)))
    return {key: mean(values) for key, values in buckets.items()}


def band_target_counts(pbp: pd.DataFrame, team: str) -> dict:
    counts = {}
    recent_weeks = sorted(pbp.loc[pbp["posteam"] == team, "week"].dropna().unique())[-PLAYER_WINDOW:]
    recent = pbp[(pbp["posteam"] == team) & (pbp["week"].isin(recent_weeks))]
    for band in ("air_deep", "air_mid", "air_short"):
        subset = recent[lab_pass_mask(recent, band) & (recent["receiver_pos"] == "WR")]
        tallies = subset.groupby("receiver_player_id").size().to_dict() if len(subset) else {}
        counts[band] = {str(key): int(value) for key, value in tallies.items()}
    return counts


def pick_wr_for_band(pool: list[dict], team: str, band_counts: dict, used: set[str]) -> dict | None:
    wrs = [row for row in pool if row["team"] == team and row["position"] == "WR"]
    scored = []
    for row in wrs:
        scored.append((band_counts.get(row["gsis"], 0), row["name"], row))
    scored.sort(key=lambda item: (-item[0], item[1]))
    for count, _name, row in scored:
        if row["gsis"] not in used and count > 0:
            return row
    for _count, _name, row in scored:
        if row["gsis"] not in used:
            return row
    return scored[0][2] if scored else None


def projection_card(player: dict | None, stats: pd.DataFrame, defense: str, allowed: dict, season_avg: dict, defense_weeks: dict, league_pos: dict, kind: str) -> dict:
    if not player:
        return {
            "name": "Unavailable", "position": kind.upper(), "espnId": "", "headshotUrl": "",
            "stats": [], "baselineNote": "No healthy starter on the active roster.",
        }
    hist = player_l6(stats, player)
    position = player["position"]
    specs = {
        "wr": [("recYds", "REC YDS", "receiving_yards"), ("rec", "REC", "receptions"), ("recTd", "REC TD", "tds")],
        "te": [("recYds", "REC YDS", "receiving_yards"), ("rec", "REC", "receptions"), ("recTd", "REC TD", "tds")],
        "qb": [("passYds", "PASS YDS", "passing_yards"), ("passTd", "PASS TD", "tds"), ("rushYds", "RUSH YDS", "rushing_yards"), ("rushTd", "RUSH TD", "tds")],
        "rb": [("rushYds", "RUSH YDS", "rushing_yards"), ("recYds", "REC YDS", "receiving_yards"), ("rec", "REC", "receptions"), ("totalTd", "TOTAL TD", "tds")],
    }[kind]
    stats_out = []
    for key, label, sos_metric in specs:
        if key == "recTd":
            baseline = l6_avg(hist, "receiving_tds")
        elif key == "passTd":
            baseline = l6_avg(hist, "passing_tds")
        elif key == "rushTd":
            baseline = l6_avg(hist, "rushing_tds")
        elif key == "totalTd":
            baseline = l6_avg(hist, "rushing_tds") + l6_avg(hist, "receiving_tds")
        elif key == "passYds":
            baseline = l6_avg(hist, "passing_yards")
        elif key == "rushYds":
            baseline = l6_avg(hist, "rushing_yards")
        elif key == "recYds":
            baseline = l6_avg(hist, "receiving_yards")
        else:
            baseline = l6_avg(hist, "receptions")
        metric_for_sos = sos_metric
        if key in {"recTd", "passTd", "rushTd", "totalTd"}:
            metric_for_sos = "tds"
        mult = sos_multiplier(defense, position, metric_for_sos, allowed, season_avg, defense_weeks, league_pos)
        value = baseline * mult
        places = 2 if "Td" in key or key == "rec" else 1
        stats_out.append({
            "key": key,
            "label": label,
            "value": round_num(value, places),
            "baselineL6": round_num(baseline, places),
            "sosMultiplier": round_num(mult, 3),
        })
    return {
        "name": player["name"],
        "position": player["position"],
        "espnId": player["espnId"],
        "headshotUrl": player["headshotUrl"],
        "stats": stats_out,
        "baselineNote": "L6 usage × W10–W15 SOS-adjusted matchup multiplier",
    }


def build_matchup_lab(
    pbp: pd.DataFrame,
    stats: pd.DataFrame,
    roster: pd.DataFrame,
    lookup: dict,
    index: dict,
    slate: list[dict],
    starters: dict,
    status: dict,
    week: int,
    team_games: pd.DataFrame,
) -> dict:
    defense_games = {team: int(stats.loc[stats["opponent_team"] == team, "game_id"].nunique()) for team in NFL_TEAMS}
    season = season_team_rates(team_games)
    pass_off_rank = rank_high_best({team: season[team]["passOff"] for team in NFL_TEAMS})
    rush_off_rank = rank_high_best({team: season[team]["rushOff"] for team in NFL_TEAMS})
    pass_def_rank = rank_low_best({team: season[team]["passDef"] for team in NFL_TEAMS})
    rush_def_rank = rank_low_best({team: season[team]["rushDef"] for team in NFL_TEAMS})
    zone_rates = lab_defense_rates(pbp, defense_games)
    zone_ranks = {}
    for band in ("air_deep", "air_mid", "air_short"):
        zone_ranks[band] = rank_high_best({team: zone_rates[team][band]["recYdsAllowedG"] for team in NFL_TEAMS})
    zone_ranks["runDefense"] = rank_high_best({team: zone_rates[team]["runDefense"]["rushYdsAllowedG"] for team in NFL_TEAMS})
    pool = healthy_skill_players(stats, roster, lookup, index, set(NFL_TEAMS), confirmed_qb_starters(starters, status, week))
    allowed = pos_group_game_allowed(stats)
    season_avg = pos_group_season_avg(stats)
    defense_weeks = {
        team: sorted({int(value) for value in stats.loc[stats["opponent_team"] == team, "week"].unique()})
        for team in NFL_TEAMS
    }
    league_pos = league_pos_allowed(allowed)
    qb_by_team = {team: resolve_qb(team, pool, stats, starters, status, week, index, lookup, roster) for team in NFL_TEAMS}
    games = {}
    for game in slate:
        sides = {}
        for offense, defense, side_key in (
            (game["away"], game["home"], "awayOffense"),
            (game["home"], game["away"], "homeOffense"),
        ):
            bands = band_target_counts(pbp, offense)
            used = set()
            wr_deep = pick_wr_for_band(pool, offense, bands["air_deep"], used)
            if wr_deep:
                used.add(wr_deep["gsis"])
            wr_mid = pick_wr_for_band(pool, offense, bands["air_mid"], used)
            if wr_mid:
                used.add(wr_mid["gsis"])
            te = pick_starter(pool, stats, offense, "TE", "targets")
            rb = pick_starter(pool, stats, offense, "RB", "carries")
            qb = qb_by_team.get(offense)
            zones = {}
            for band in LAB_ZONES:
                rank = int(zone_ranks[band][defense])
                payload = {
                    "id": band,
                    "label": LAB_ZONE_LABELS[band],
                    "rank": rank,
                    "tier": zone_tier(rank),
                }
                payload.update({key: round_num(value, 3 if "Rate" in key or "Td" in key or "G" in key else 2) for key, value in zone_rates[defense][band].items() if key != "targets"})
                if band != "runDefense":
                    payload["catchRateAllowed"] = round_num(zone_rates[defense][band]["catchRateAllowed"], 3)
                zones[band] = payload
            sides[side_key] = {
                "offense": offense,
                "defense": defense,
                "offenseName": TEAM_NICKNAMES.get(offense, offense),
                "defenseName": TEAM_NICKNAMES.get(defense, defense),
                "offenseColor": TEAM_COLORS.get(offense, "#FB4F14"),
                "defenseColor": TEAM_COLORS.get(defense, "#7DD3FC"),
                "headline": f"{TEAM_NICKNAMES.get(offense, offense)} offense vs. {TEAM_NICKNAMES.get(defense, defense)} defense",
                "offenseSeason": {
                    "passYdsG": round_num(season[offense]["passOff"], 1),
                    "passRank": int(pass_off_rank[offense]),
                    "rushYdsG": round_num(season[offense]["rushOff"], 1),
                    "rushRank": int(rush_off_rank[offense]),
                    "rankConvention": "1 = most yards per game",
                },
                "defenseSeason": {
                    "passYdsAllowedG": round_num(season[defense]["passDef"], 1),
                    "passRank": int(pass_def_rank[defense]),
                    "rushYdsAllowedG": round_num(season[defense]["rushDef"], 1),
                    "rushRank": int(rush_def_rank[defense]),
                    "rankConvention": "1 = fewest yards allowed per game",
                },
                "zones": zones,
                "players": {
                    "wrDeep": projection_card(wr_deep, stats, defense, allowed, season_avg, defense_weeks, league_pos, "wr"),
                    "wrMid": projection_card(wr_mid, stats, defense, allowed, season_avg, defense_weeks, league_pos, "wr"),
                    "teShort": projection_card(te, stats, defense, allowed, season_avg, defense_weeks, league_pos, "te"),
                    "qb": projection_card(qb, stats, defense, allowed, season_avg, defense_weeks, league_pos, "qb"),
                    "rb": projection_card(rb, stats, defense, allowed, season_avg, defense_weeks, league_pos, "rb"),
                },
            }
        games[game["gameKey"]] = {
            "gameKey": game["gameKey"],
            "away": game["away"],
            "home": game["home"],
            "kickoffUtc": game["kickoffUtc"],
            "badge": kickoff_badge(game["kickoffUtc"], week),
            "isSaturdayGame": game["gameKey"] in SATURDAY_GAMES,
            "awayOffense": sides["awayOffense"],
            "homeOffense": sides["homeOffense"],
        }
    return {
        "zoneOrder": list(LAB_ZONES),
        "zoneLabels": LAB_ZONE_LABELS,
        "tierConvention": "FAVORABLE = ranks 1-10 most allowed, NEUTRAL = 11-22, DIFFICULT = 23-32 fewest allowed",
        "games": games,
    }


def assert_no_bad_numbers(payload) -> None:
    if isinstance(payload, dict):
        for value in payload.values():
            assert_no_bad_numbers(value)
        return
    if isinstance(payload, list):
        for value in payload:
            assert_no_bad_numbers(value)
        return
    if isinstance(payload, float) and (math.isnan(payload) or math.isinf(payload)):
        raise ValueError("NaN or Infinity leaked into prop-zones payload")


def build_payload(
    *,
    season: int,
    week: int,
    stats: pd.DataFrame,
    pbp: pd.DataFrame,
    snaps: pd.DataFrame,
    roster: pd.DataFrame,
    players: pd.DataFrame,
    games: pd.DataFrame,
    board: dict,
    starters: dict,
    status: dict,
    generated_at: datetime | None = None,
    depth: pd.DataFrame | None = None,
    ftn: pd.DataFrame | None = None,
    pfr: pd.DataFrame | None = None,
    ngs_receiving: pd.DataFrame | None = None,
    ngs_rushing: pd.DataFrame | None = None,
    ngs_passing: pd.DataFrame | None = None,
    v3_sources: dict | None = None,
    v31_sources: dict | None = None,
) -> dict:
    stats_f = prepare_stats(stats, season)
    pbp_f = prepare_pbp(pbp, season)
    snaps_f = prepare_snaps(snaps, season)
    roster_f = prepare_roster(roster)
    lookup = player_lookup(stats_f, roster_f, players)
    pbp_f = attach_positions(pbp_f, lookup)
    index = availability_index(status, roster)
    slate = week16_slate(board, games, season, week)
    confirmed_qbs = confirmed_qb_starters(starters, status, week)
    team_games = team_game_table(stats_f, pbp_f)
    now = generated_at or datetime.now(tz=UTC)
    if now.tzinfo is None:
        now = now.replace(tzinfo=UTC)
    payload = {
        "meta": {
            "season": season,
            "week": week,
            "pbpWeeks": [PBP_WEEKS[0], PBP_WEEKS[1]],
            "saturdayGames": SATURDAY_GAMES,
            "saturdayTeams": SATURDAY_TEAMS,
            "generatedAtUtc": now.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "generatedAtEt": now.astimezone(ET).strftime("%Y-%m-%d %I:%M %p ET"),
            "sources": {
                "pbp": f"nflverse play_by_play_{season}.parquet REG weeks {PBP_WEEKS[0]}-{PBP_WEEKS[1]}",
                "stats": f"nflverse stats_player_week_{season}.csv REG weeks {PBP_WEEKS[0]}-{PBP_WEEKS[1]}",
                "snaps": f"nflverse snap_counts_{season}.csv REG weeks {PBP_WEEKS[0]}-{PBP_WEEKS[1]}",
                "roster": f"nflverse roster_{season}.csv latest week for availability",
                "players": "nflverse players.csv ESPN ids",
                "games": "nflverse games.csv",
                "board": f"dashboard/src/data/board-wk{week}.json",
                "qbStarters": "dashboard/src/data/qb-starters.json",
                "status": STATUS_URL,
            },
            "methodology": (
                "Team eruption uses each offense's last 8 games versus the Week 16 opponent defense's last 8 games allowed. "
                "Player matchups plot a player's last 6 games against the opponent defense's weeks 10-15 allowed residual "
                "versus each facing offense's 2026 weeks 1-15 season average (positive = softer matchup). "
                "Field-zone rates are 2026 weeks 1-15 per-game allowed, ranked 1 = most allowed. "
                "Matchup Lab air-yard bands are non-overlapping: 20+, 10-19, and 0-9 including behind the line. "
                "Player cards are last-6 averages times a weeks 10-15 SOS multiplier. "
                "Out, IR, Doubtful, and Inactive players are removed from /api/status and roster_2026.csv. "
                "QB starters honor qb-starters.json. No 2025 rows and no Week 16 stats enter the rates."
            ),
        },
        "teamEruption": build_team_eruption(team_games, slate),
        "playerMatchups": build_player_matchups(stats_f, roster_f, lookup, index, slate, confirmed_qbs),
        "fieldZoneHeatMaps": build_field_zones(
            pbp_f, stats_f, snaps_f, roster_f, lookup, index, slate, starters, status, week
        ),
        "matchupLab": build_matchup_lab(
            pbp_f, stats_f, roster_f, lookup, index, slate, starters, status, week, team_games
        ),
    }
    if all(frame is not None for frame in (depth, ftn, pfr, ngs_receiving, ngs_rushing, ngs_passing)):
        pool = healthy_skill_players(stats_f, roster_f, lookup, index, set(NFL_TEAMS), confirmed_qbs)
        lab, v2_meta = attach_v2(
            payload["matchupLab"],
            pbp=pbp_f,
            stats=stats_f,
            snaps=snaps_f,
            roster=roster,
            lookup=lookup,
            index=index,
            pool=pool,
            depth=depth,
            ftn=ftn,
            pfr=pfr,
            ngs_receiving=ngs_receiving,
            ngs_rushing=ngs_rushing,
            ngs_passing=ngs_passing,
            nfl_teams=NFL_TEAMS,
            player_is_out=player_is_out,
            season=season,
            confirmed_qbs=confirmed_qbs,
        )
        payload["matchupLab"] = lab
        payload["meta"]["schemaVersion"] = 2
        payload["meta"]["ftnJoinRate"] = v2_meta["ftnJoinRate"]
        payload["meta"]["sources"].update(v2_meta["sources"])
        payload["meta"]["methodology"] = (
            payload["meta"]["methodology"]
            + " Matchup Lab v2 adds depth-chart role badges, FTN blitz/heavy-box rates, PFR pressure rates, "
            "red-zone / inside-10 / inside-5 opportunity, Next Gen Stats when a player meets the NGS minimum, "
            "and healthy backup flyers. Coverage shells and alignment stay held for v3 because "
            "pbp_participation_2026 is unavailable."
        )
    payload = attach_v3(payload, v3_sources if v3_sources is not None else load_v3_sources())
    payload = attach_v31(
        payload,
        v31_sources if v31_sources is not None else load_edgehalla_sources(week=week),
        availability=availability_index(status, roster),
    )
    assert_no_bad_numbers(payload)
    return payload


def load_edgehalla_sources(
    fetcher=None,
    now: datetime | None = None,
    fixture_dir: Path | None = None,
    fixture_fallback: bool = True,
    week: int | None = None,
) -> dict:
    """Load Edgehalla WR/CB sources for the prop-zone generator.

    A successful live fetch records the real fetch time and ``ok: true``.
    If the live pages fail or hit a checkpoint, Week 16 repo fixtures are
    used when they parse. That fallback is recorded on the stamp, the
    original fixture fetch time is preserved when the repo knows it, and
    an unknown original time stays unknown instead of being replaced with
    the current run time.
    """
    kwargs = {
        "now": now,
        "fixture_dir": fixture_dir,
        "fixture_fallback": fixture_fallback,
        "week": week,
    }
    if fetcher is not None:
        kwargs["fetcher"] = fetcher
    return load_v31_sources(**kwargs)


def load_json(path: Path) -> dict:
    return json.loads(path.read_text())


def main():
    parser = argparse.ArgumentParser(description="Build Week 16 prop-zone dashboard JSON")
    parser.add_argument("--week", type=int, default=16)
    parser.add_argument("--season", type=int, default=2026)
    parser.add_argument("--cache", type=Path)
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--status-file", type=Path)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    set_stats_window(args.week)
    root = args.root.resolve()
    files = ensure_files(args.season, root, args.cache)
    cache = args.cache or cache_dir(root)
    v2_files = ensure_v2_files(args.season, cache)
    stats = pd.read_csv(files["stats"])
    pbp = pd.read_parquet(files["pbp"])
    snaps = pd.read_csv(files["snaps"])
    roster = pd.read_csv(files["roster"])
    players = pd.read_csv(files["players"])
    games = pd.read_csv(files["games"])
    depth = pd.read_parquet(v2_files["depth"])
    ftn = pd.read_parquet(v2_files["ftn"])
    pfr = pd.read_parquet(v2_files["pfr_def"])
    ngs_receiving = pd.read_parquet(v2_files["ngs_receiving"])
    ngs_rushing = pd.read_parquet(v2_files["ngs_rushing"])
    ngs_passing = pd.read_parquet(v2_files["ngs_passing"])
    board = load_json(data_dir(root) / f"board-wk{args.week}.json")
    starters = load_json(data_dir(root) / "qb-starters.json")
    status = load_status(args.status_file)
    payload = build_payload(
        season=args.season,
        week=args.week,
        stats=stats,
        pbp=pbp,
        snaps=snaps,
        roster=roster,
        players=players,
        games=games,
        board=board,
        starters=starters,
        status=status,
        depth=depth,
        ftn=ftn,
        pfr=pfr,
        ngs_receiving=ngs_receiving,
        ngs_rushing=ngs_rushing,
        ngs_passing=ngs_passing,
    )
    out = args.out or (data_dir(root) / f"prop-zones-wk{args.week}.json")
    write_json(out, payload)
    print(f"wrote {out.relative_to(root) if out.is_relative_to(root) else out}")
    print(
        f"teams={len(payload['teamEruption']['metrics']['passing_yards']['teams'])} "
        f"games={len(payload['fieldZoneHeatMaps']['games'])} "
        f"lab={len(payload['matchupLab']['games'])} "
        f"playerCounts="
        + ",".join(f"{key}:{payload['playerMatchups']['metrics'][key]['count']}" for key in PLAYER_METRICS)
    )


if __name__ == "__main__":
    main()
