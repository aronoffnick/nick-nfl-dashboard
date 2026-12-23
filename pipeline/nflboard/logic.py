"""Projection, parlay, touchdown, and calibration math.

Every number comes from the frames passed in. Prices are always null.
Missing inputs stay null instead of being filled with a guess.
"""
from __future__ import annotations

import itertools
import math
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pandas as pd

from nflboard.aliases import alias_keys
from nflboard.correlation import build_corr, correlation_rows, joint_probability, team_margins
from nflboard.distribution import hit_probability

TEAM_NAMES = {
    "ARI": "Arizona Cardinals", "ATL": "Atlanta Falcons", "BAL": "Baltimore Ravens",
    "BUF": "Buffalo Bills", "CAR": "Carolina Panthers", "CHI": "Chicago Bears",
    "CIN": "Cincinnati Bengals", "CLE": "Cleveland Browns", "DAL": "Dallas Cowboys",
    "DEN": "Denver Broncos", "DET": "Detroit Lions", "GB": "Green Bay Packers",
    "HOU": "Houston Texans", "IND": "Indianapolis Colts", "JAX": "Jacksonville Jaguars",
    "KC": "Kansas City Chiefs", "LAC": "Los Angeles Chargers", "LAR": "Los Angeles Rams",
    "LV": "Las Vegas Raiders", "MIA": "Miami Dolphins", "MIN": "Minnesota Vikings",
    "NE": "New England Patriots", "NO": "New Orleans Saints", "NYG": "New York Giants",
    "NYJ": "New York Jets", "PHI": "Philadelphia Eagles", "PIT": "Pittsburgh Steelers",
    "SEA": "Seattle Seahawks", "SF": "San Francisco 49ers", "TB": "Tampa Bay Buccaneers",
    "TEN": "Tennessee Titans", "WAS": "Washington Commanders",
}
POSITIONS = ("QB", "RB", "WR", "TE")
STAT_COLS = {
    "passYds": "passing_yards",
    "rushYds": "rushing_yards",
    "rec": "receptions",
    "recYds": "receiving_yards",
    "td": None,
}
SHRINK_K = 4.0
FACTOR_LO = 0.75
FACTOR_HI = 1.35
SCALE_LO = 0.90
SCALE_HI = 1.10
# Same decay as dashboard/src/props/model.js `weighted`: latest game weighs 1,
# and a game this many appearances earlier weighs half. Byes are not games.
CARRY_HALF_LIFE = 3
# A skill player with no carries, targets, or attempts in this many of his
# team's most recent games is left off the role sheet, the touchdown board,
# and parlay legs. Byes are not games. Quarterbacks are not filtered here.
RECENT_USAGE_GAMES = 3
# Touches of league-average touchdown rate mixed in when a player has usage
# but zero touchdowns of his own. Forty touches is about three running-back games.
USAGE_TD_PRIOR_TOUCHES = 40
TD_RULES = {
    "questionableRankFactor": 0.85,
    "relativelySafeMinProb": 0.22,
    "upside2plusMinProb": 0.12,
    "upside3plusMinProb": 0.06,
    "longShotMinProb": 0.04,
    "maxBackups": 2,
    "probability": (
        "Poisson from expected rushing plus receiving touchdowns. "
        "Relatively safe starts at 22%. A 2+ look is upside only at 12% or higher, and 3+ only at 6% or higher. "
        "Below that, down to 4%, the label is Long shot. "
        "The Week 12 tier check is three finished games, so these floors are deliberately higher than that small sample. "
        "Team totals use the market implied points (total/2 ± spread/2) when a total and spread are posted, and season scoring otherwise. "
        "estimate=true means fewer than 4 games."
    ),
}
MIN_LINE = {"Pass yds": 99.5, "Rush yds": 10.5, "Rec yds": 10.5, "Receptions": 1.5}
MARKET_OF = {"passYds": "Pass yds", "rushYds": "Rush yds", "recYds": "Rec yds", "rec": "Receptions"}
ET = ZoneInfo("America/New_York")
UTC = ZoneInfo("UTC")


def norm_team(value) -> str | None:
    if value is None or (isinstance(value, float) and math.isnan(value)):
        return None
    text = str(value).strip().upper()
    return {"LA": "LAR", "WSH": "WAS", "JAC": "JAX"}.get(text, text)


def name_key(value) -> str:
    text = str(value or "").lower().replace("'", "").replace("'", "").replace(".", "").replace("’", "")
    parts, word = [], []
    for ch in text:
        if ch.isalnum():
            word.append(ch)
        elif word:
            parts.append("".join(word))
            word = []
    if word:
        parts.append("".join(word))
    skip = {"jr", "sr", "ii", "iii", "iv", "v"}
    return " ".join(part for part in parts if part not in skip)


def nickname(abbr: str) -> str:
    return TEAM_NAMES.get(abbr, abbr).split()[-1]


def round_num(value, places):
    if value is None or (isinstance(value, float) and (math.isnan(value) or math.isinf(value))):
        return None
    return round(float(value), places)


def poisson_at_least(lam: float, count: int) -> float:
    if lam <= 0:
        return 0.0
    base = math.exp(-lam)
    if count <= 1:
        return 1 - base
    if count == 2:
        return 1 - base * (1 + lam)
    return 1 - base * (1 + lam + (lam * lam) / 2)


def bounded_scale(ratio, n, prior=20, lo=SCALE_LO, hi=SCALE_HI) -> float:
    # A ratio of 0 is a real miss (nothing landed), not a missing sample.
    if n is None or n <= 0 or ratio is None or not math.isfinite(ratio) or ratio < 0:
        return 1.0
    weight = n / (n + prior)
    return max(lo, min(hi, 1 + weight * (ratio - 1)))


def shrink_factor(total, games, league_per_game, k=SHRINK_K, lo=FACTOR_LO, hi=FACTOR_HI):
    if games is None or games <= 0 or league_per_game is None or league_per_game <= 0:
        return None
    shrunk = (total + k * league_per_game) / ((games + k) * league_per_game)
    return max(lo, min(hi, float(shrunk)))


def prepare(stats: pd.DataFrame, schedule: pd.DataFrame, pbp: pd.DataFrame | None):
    stats = stats.copy()
    schedule = schedule.copy()
    for frame, cols in ((stats, ("team", "opponent_team")), (schedule, ("away_team", "home_team"))):
        for col in cols:
            if col in frame.columns:
                frame[col] = frame[col].map(norm_team)
    stats["pos"] = stats["position"].map(lambda pos: "RB" if pos == "FB" else pos)
    stats = stats[stats["pos"].isin(POSITIONS)].copy()
    stats["td"] = stats["rushing_tds"].fillna(0) + stats["receiving_tds"].fillna(0)
    schedule["final"] = schedule["away_score"].notna() & schedule["home_score"].notna()
    if pbp is not None and len(pbp):
        pbp = pbp.copy()
        pbp["posteam"] = pbp["posteam"].map(norm_team)
    else:
        pbp = None
    return stats, schedule, pbp


def final_team_weeks(schedule: pd.DataFrame, before_week: int) -> set[tuple[str, int]]:
    rows = schedule[(schedule["week"] < before_week) & schedule["final"]]
    found = set()
    for row in rows.itertuples(index=False):
        found.add((row.away_team, int(row.week)))
        found.add((row.home_team, int(row.week)))
    return found


def history_stats(stats: pd.DataFrame, schedule: pd.DataFrame, before_week: int) -> pd.DataFrame:
    allowed = final_team_weeks(schedule, before_week)
    if not allowed:
        return stats.iloc[0:0].copy()
    mask = [(team, int(week)) in allowed for team, week in zip(stats["team"], stats["week"])]
    return stats.loc[mask].copy()


def _current_roster(stats: pd.DataFrame) -> pd.DataFrame:
    if stats.empty:
        return stats
    order = stats.sort_values(["player_id", "week"])
    latest = order.groupby("player_id", as_index=False).tail(1)
    return latest[["player_id", "player_display_name", "pos", "team"]]


def player_pool(stats: pd.DataFrame) -> list[dict]:
    if stats.empty:
        return []
    current = _current_roster(stats).set_index("player_id")
    rows = []
    grouped = stats.groupby("player_id", sort=False)
    for player_id, frame in grouped:
        if player_id not in current.index:
            continue
        info = current.loc[player_id]
        team = info.team
        frame = frame[frame["team"] == team].sort_values("week")
        if frame.empty:
            continue
        games = int(len(frame))
        series = {}
        averages = {}
        for key, col in (
            ("passYds", "passing_yards"), ("rushYds", "rushing_yards"),
            ("rec", "receptions"), ("recYds", "receiving_yards"), ("td", "td"),
            ("attempts", "attempts"), ("carries", "carries"), ("targets", "targets"),
        ):
            values = [float(v or 0) for v in frame[col].fillna(0).tolist()]
            series[key] = values
            averages[key] = sum(values) / games
        rows.append({
            "id": str(player_id),
            "name": str(info.player_display_name),
            "pos": str(info.pos),
            "team": str(team),
            "games": games,
            "avg": averages,
            "series": series,
            "targets": float(frame["targets"].fillna(0).sum()),
            "carries": float(frame["carries"].fillna(0).sum()),
            "tds": float(frame["td"].fillna(0).sum()),
            "weeks": [int(w) for w in frame["week"].tolist()],
        })
    return rows


def _include(player: dict) -> bool:
    # A named starter can arrive by renaming the previous passer. He may have
    # no games for this team yet, and the previous passer’s carries can sit
    # under the thin-sample floor. Keep that starter on the touchdown board.
    if player.get("pos") == "QB" and player.get("qbOverride"):
        return True
    avg = player["avg"]
    volume = avg["attempts"] * player["games"] + player["carries"] + player["targets"]
    if player["games"] >= 3:
        return volume > 0
    return volume >= 8


def defense_factors(stats: pd.DataFrame) -> dict:
    """Shrunk allowed-per-game / league-per-game by position. No sample → null."""
    if stats.empty:
        return {}
    work = stats.copy()
    work["ppr"] = (
        work["receptions"].fillna(0)
        + work["receiving_yards"].fillna(0) / 10
        + work["rushing_yards"].fillna(0) / 10
        + work["passing_yards"].fillna(0) / 25
        + work["td"].fillna(0) * 6
    )
    metrics = {
        "passYds": "passing_yards",
        "rushYds": "rushing_yards",
        "recYds": "receiving_yards",
        "rec": "receptions",
        "td": "td",
        "ppr": "ppr",
    }
    game_pos = work.groupby(["opponent_team", "game_id", "pos"], as_index=False)[list(metrics.values())].sum()
    games_played = work.groupby("opponent_team")["game_id"].nunique().to_dict()
    league_games = int(work.groupby(["opponent_team", "game_id"]).ngroups) or 0
    league = {}
    for pos in POSITIONS:
        block = game_pos[game_pos["pos"] == pos]
        league[pos] = {}
        for label, col in metrics.items():
            league[pos][label] = float(block[col].sum()) / league_games if league_games else 0.0
    factors = {}
    for defense, n_games in games_played.items():
        factors[defense] = {}
        for pos in POSITIONS:
            block = game_pos[(game_pos["opponent_team"] == defense) & (game_pos["pos"] == pos)]
            entry = {"games": int(n_games)}
            for label, col in metrics.items():
                total = float(block[col].sum()) if len(block) else 0.0
                entry[label] = shrink_factor(total, n_games, league[pos][label])
                entry[f"{label}Allowed"] = round_num(total / n_games, 2) if n_games else None
                entry[f"{label}League"] = round_num(league[pos][label], 2)
            factors[defense][pos] = entry
    return factors


def team_scoring(schedule: pd.DataFrame, before_week: int) -> dict:
    rows = schedule[(schedule["week"] < before_week) & schedule["final"]]
    bucket = {abbr: {"points": [], "allowed": []} for abbr in TEAM_NAMES}
    for row in rows.itertuples(index=False):
        if row.away_team in bucket:
            bucket[row.away_team]["points"].append(float(row.away_score))
            bucket[row.away_team]["allowed"].append(float(row.home_score))
        if row.home_team in bucket:
            bucket[row.home_team]["points"].append(float(row.home_score))
            bucket[row.home_team]["allowed"].append(float(row.away_score))
    out = {}
    for abbr, item in bucket.items():
        n = len(item["points"])
        wins = sum(1 for pf, pa in zip(item["points"], item["allowed"]) if pf > pa)
        losses = sum(1 for pf, pa in zip(item["points"], item["allowed"]) if pf < pa)
        out[abbr] = {
            "games": n,
            "ppg": sum(item["points"]) / n if n else None,
            "papg": sum(item["allowed"]) / n if n else None,
            "record": f"{wins}-{losses}" if n else "",
        }
    return out


def inside5_shares(pbp: pd.DataFrame | None, stats: pd.DataFrame, before_week: int) -> dict[str, float] | None:
    if pbp is None or "rush_attempt" not in pbp.columns or "yardline_100" not in pbp.columns:
        return None
    ids = set(stats.loc[stats["pos"].isin(["RB"]), "player_id"].astype(str))
    rush = pbp[(pbp["season_type"] == "REG") & (pbp["week"] < before_week) & (pbp["rush_attempt"] == 1)]
    rush = rush[(rush["yardline_100"].notna()) & (rush["yardline_100"] <= 5) & rush["rusher_player_id"].notna()]
    if rush.empty:
        return {}
    rush = rush.copy()
    rush["rusher_player_id"] = rush["rusher_player_id"].astype(str)
    rush = rush[rush["rusher_player_id"].isin(ids)]
    if rush.empty:
        return {}
    counts = rush.groupby(["posteam", "rusher_player_id"]).size()
    shares = {}
    for team, group in counts.groupby(level=0):
        total = float(group.sum())
        if total <= 0:
            continue
        for (_, player_id), count in group.items():
            shares[str(player_id)] = float(count) / total
    for player_id in ids:
        shares.setdefault(player_id, 0.0)
    return shares


def _gl_role(share):
    if share is None:
        return None
    if share >= 0.45:
        return "primary"
    if share >= 0.20:
        return "shared"
    if share > 0:
        return "occasional"
    return "none"


def _game_weight(index: int, count: int, half_life: float = CARRY_HALF_LIFE) -> float:
    """Weight of one game in a chronological list. Matches model.js `weighted`."""
    if count <= 0 or half_life <= 0:
        return 0.0
    return 2 ** (-(count - 1 - index) / half_life)


def _team_weeks(stats: pd.DataFrame) -> dict[str, list[int]]:
    if stats is None or not len(stats) or "team" not in stats.columns or "week" not in stats.columns:
        return {}
    return stats.groupby("team")["week"].apply(lambda series: sorted({int(value) for value in series})).to_dict()


def _recent_touches(player: dict, team_weeks: list[int], n: int = RECENT_USAGE_GAMES) -> float | None:
    """Offensive touches in the team's last `n` games.

    None means the week log is missing, so the player is not treated as idle.
    A team game he did not play counts as zero. Byes are not in `team_weeks`.
    """
    series = player.get("series") or {}
    pos = player.get("pos")
    primary = "attempts" if pos == "QB" else "targets" if pos in {"WR", "TE"} else "carries"
    weeks = player.get("weeks") or []
    if not weeks or primary not in series:
        return None
    recent = [int(week) for week in team_weeks][-n:]
    if not recent:
        return 0.0
    wanted = set(recent)
    keys = ("attempts", "carries") if pos == "QB" else ("carries", "targets")
    columns = {key: series.get(key) or [] for key in keys}
    total = 0.0
    for index, week in enumerate(weeks):
        if int(week) not in wanted:
            continue
        for values in columns.values():
            if index < len(values):
                total += float(values[index] or 0)
    return total


def _has_recent_usage(player: dict, team_weeks: list[int]) -> bool:
    touches = _recent_touches(player, team_weeks)
    if touches is None:
        return True
    return touches > 0


def _touch_total(player: dict) -> float:
    if player.get("pos") == "QB":
        attempts = (player.get("series") or {}).get("attempts") or []
        attempt_total = float(sum(attempts)) if attempts else float(player.get("avg", {}).get("attempts") or 0) * float(player.get("games") or 0)
        return float(player.get("carries") or 0) + attempt_total
    return float(player.get("carries") or 0) + float(player.get("targets") or 0)


def _league_td_per_touch(stats: pd.DataFrame) -> dict[str, float]:
    """League touchdowns per offensive touch, by position. Empty sample → no rate."""
    if stats is None or not len(stats) or "td" not in getattr(stats, "columns", []):
        return {}
    rates = {}
    for pos in POSITIONS:
        block = stats[stats["pos"] == pos]
        if not len(block):
            continue
        if pos == "QB":
            touches = block["carries"].fillna(0) + block["attempts"].fillna(0)
        else:
            touches = block["carries"].fillna(0) + block["targets"].fillna(0)
        total = float(touches.sum())
        if total <= 0:
            continue
        rates[pos] = float(block["td"].fillna(0).sum()) / total
    return rates


def _usage_td_average(player: dict, league_rate: float | None) -> float | None:
    """Per-game touchdown prior for a player who has touches and zero touchdowns.

    His own zeros shrink the league per-touch rate. A player who has already
    scored keeps the touchdown average built from the games he played.
    """
    if league_rate is None or not math.isfinite(league_rate) or league_rate <= 0:
        return None
    if float(player.get("tds") or 0) > 0 or int(player.get("games") or 0) <= 0:
        return None
    touches = _touch_total(player)
    if touches <= 0:
        return None
    rate = (USAGE_TD_PRIOR_TOUCHES * float(league_rate)) / (touches + USAGE_TD_PRIOR_TOUCHES)
    return rate * (touches / float(player["games"]))


def _weighted_carries(players: list[dict], weeks: list[int]) -> tuple[dict[str, float], float]:
    """Season carry totals, weighted toward recent team games.

    Each team game weighs 2^(-games ago / half-life). A week the back did not
    play counts as zero carries, so his share is his weighted carries divided
    by the team's weighted RB carries. Byes are not in `weeks`.
    """
    ordered = [int(week) for week in weeks]
    weights = {week: _game_weight(index, len(ordered)) for index, week in enumerate(ordered)}
    totals: dict[str, float] = {}
    grand = 0.0
    for player in players:
        total = 0.0
        series = (player.get("series") or {}).get("carries") or []
        for week, carries in zip(player.get("weeks") or [], series):
            weight = weights.get(int(week))
            if weight is None:
                continue
            total += float(carries or 0) * weight
        totals[player["id"]] = total
        grand += total
    return totals, grand


def role_tables(players: list[dict], stats: pd.DataFrame, inside5: dict[str, float] | None):
    by_team: dict[str, list[dict]] = {}
    for player in players:
        by_team.setdefault(player["team"], []).append(player)
    team_weeks = _team_weeks(stats)
    rb_rows, usage_rows, wr_rows = [], [], []
    for team, group in sorted(by_team.items()):
        weeks = team_weeks.get(team, [])
        # Depth order follows recency-weighted carries, and a back with no
        # touches in the team's last few games does not take a role.
        rbs = [p for p in group if p["pos"] == "RB" and _has_recent_usage(p, weeks)]
        wrs = [p for p in group if p["pos"] == "WR" and _has_recent_usage(p, weeks)]
        rb_targets = sum(p["targets"] for p in rbs) or 0
        season_carries, season_total = _weighted_carries(rbs, weeks)
        rbs_sorted = sorted(rbs, key=lambda p: (-season_carries.get(p["id"], 0.0), -p["targets"], p["name"]))
        for index, player in enumerate(rbs_sorted, start=1):
            if player["carries"] + player["targets"] <= 0:
                continue
            target_share = player["targets"] / rb_targets if rb_targets else 0.0
            season_share = season_carries.get(player["id"], 0.0) / season_total if season_total else 0.0
            inside = None if inside5 is None else inside5.get(player["id"])
            gl = _gl_role(inside)
            if season_share >= 0.55:
                primary = "Workhorse"
            elif target_share >= 0.30 and season_share < 0.40:
                primary = "Pass-catching back"
            elif season_share < 0.12 and target_share < 0.15 and index > 1:
                primary = "Depth / minimal-use"
            else:
                primary = "Committee"
            secondary = []
            if target_share >= 0.25:
                secondary.append("3rd-down back")
            if gl == "primary":
                secondary.append("goal-line/short-yardage")
            rb_rows.append({
                "team": team,
                "name": player["name"],
                "sheetName": player["name"],
                "depth": f"RB{index}",
                "depthSrc": f"RB{index}",
                "primary": primary,
                "secondary": secondary,
                "glRole": gl,
                "glLabel": None if gl is None else gl,
                "glDetail": None if inside is None else f"inside-5 carry share {inside:.0%} of team RB inside-5 carries",
                "injury": "",
                "out": False,
                "statsMatched": True,
                "scatter": True,
            })
            usage_rows.append({
                "name": player["name"],
                "team": TEAM_NAMES.get(team, team),
                "targetShare": round_num(target_share, 2),
                "seasonCarryShare": round_num(season_share, 2),
                "inside5Share": None if inside is None else round_num(inside, 2),
                "injury": "",
            })
        wrs_sorted = sorted(wrs, key=lambda p: (-p["targets"], -p["avg"]["recYds"], p["name"]))
        rank = 0
        for player in wrs_sorted:
            if player["targets"] <= 0:
                continue
            rank += 1
            if rank > 3:
                break
            wr_rows.append({
                "team": TEAM_NAMES.get(team, team),
                "name": player["name"],
                "rank": f"WR{rank}",
                "slot": None,
                "alignment": "",
                "side": "",
            })
    return rb_rows, usage_rows, wr_rows


def _factor_for(factors, defense, pos, stat):
    if pos in {"WR", "TE"} and stat == "rushYds":
        return None
    if pos != "QB" and stat == "passYds":
        return None
    if pos == "QB" and stat in {"rec", "recYds"}:
        return None
    entry = factors.get(defense, {}).get(pos, {})
    return entry.get(stat)


def _lookup_scale(adjustments, pos, stat) -> float:
    if not adjustments:
        return 1.0
    try:
        value = float(adjustments.get("projection", {}).get(pos, {}).get(stat, 1.0))
    except (TypeError, ValueError):
        return 1.0
    if not math.isfinite(value):
        return 1.0
    return max(SCALE_LO, min(SCALE_HI, value))


def _td_scale(adjustments, pos) -> float:
    if not adjustments:
        return 1.0
    try:
        value = float(adjustments.get("tdLambda", {}).get(pos, 1.0))
    except (TypeError, ValueError):
        return 1.0
    if not math.isfinite(value):
        return 1.0
    return max(SCALE_LO, min(SCALE_HI, value))


def project_player(player, defense, factors, adjustments, momentum=None):
    """Baseline projection. `momentum` scales the primary stat only when its weight is non-zero."""
    projected = {}
    for stat in ("passYds", "rushYds", "rec", "recYds", "td"):
        if player["pos"] == "QB" and stat in {"rec", "recYds"}:
            continue
        if player["pos"] != "QB" and stat == "passYds":
            continue
        avg = player["avg"][stat]
        factor = _factor_for(factors, defense, player["pos"], stat)
        scale = _td_scale(adjustments, player["pos"]) if stat == "td" else _lookup_scale(adjustments, player["pos"], stat)
        places = 2 if stat == "td" else 1
        if factor is None:
            proj = avg * (scale if stat == "td" else 1.0)
            projected[stat] = [round_num(avg, places), round_num(proj, places), None]
        else:
            proj = avg * factor * scale
            projected[stat] = [round_num(avg, places), round_num(proj, places), round_num(factor, 2)]
    _apply_momentum(player, projected, momentum)
    return projected


def _momentum_weight(momentum) -> float:
    if not momentum:
        return 0.0
    try:
        weight = float(momentum.get("weight") or 0)
    except (TypeError, ValueError, AttributeError):
        return 0.0
    if not math.isfinite(weight):
        return 0.0
    return weight


def _apply_momentum(player, projected, momentum):
    """Multiply the primary stat by `1 + weight * (net - 1)`. Weight 0 is skipped entirely."""
    weight = _momentum_weight(momentum)
    if weight == 0:
        return
    from nflboard.momentum import NET_CAP, PRIMARY

    stat = PRIMARY.get(player.get("pos"))
    if not stat or stat not in projected or projected[stat][1] is None:
        return
    try:
        raw = momentum.get("net")
        if raw is None:
            raw = momentum.get("netMultiple")
        net = float(raw)
    except (TypeError, ValueError):
        return
    if not math.isfinite(net):
        return
    net = max(1 - NET_CAP, min(1 + NET_CAP, net))
    places = 2 if stat == "td" else 1
    projected[stat][1] = round_num(projected[stat][1] * (1 + weight * (net - 1)), places)


def market_implied_points(total, home_line, side: str):
    """Team points from the posted total and the home spread.

    ESPN homeLine is negative when the home team is favored.
    home = total/2 - homeLine/2. away = total/2 + homeLine/2.
    """
    try:
        total = float(total)
        home_line = float(home_line)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(total) or not math.isfinite(home_line):
        return None
    if side == "home":
        return total / 2 - home_line / 2
    if side == "away":
        return total / 2 + home_line / 2
    return None


def market_points_from_odds(document) -> dict[str, float]:
    """Team abbreviation to market implied points, for every game that has both lines."""
    found: dict[str, float] = {}
    games = (document or {}).get("games") if isinstance(document, dict) else None
    if not isinstance(games, dict):
        return found
    for game in games.values():
        if not isinstance(game, dict):
            continue
        spread = game.get("spread") if isinstance(game.get("spread"), dict) else {}
        total = game.get("total") if isinstance(game.get("total"), dict) else {}
        home = market_implied_points(total.get("line"), spread.get("homeLine"), "home")
        away = market_implied_points(total.get("line"), spread.get("homeLine"), "away")
        if home is None or away is None or not game.get("home") or not game.get("away"):
            continue
        found[str(game["home"])] = home
        found[str(game["away"])] = away
    return found


def implied_points(scoring, offense, defense, market=None):
    if market and offense in market:
        try:
            number = float(market[offense])
        except (TypeError, ValueError):
            number = None
        if number is not None and math.isfinite(number):
            return number
    off = scoring.get(offense, {}).get("ppg")
    allowed = scoring.get(defense, {}).get("papg")
    if off is None or allowed is None:
        return None
    return 0.5 * (off + allowed)


def implied_team_points(scoring, offense, defense, board_points=None, market=None):
    """Market implied points, then board projected points, then the season blend.

    A posted total and spread are the one team total. Board points are only
    the fallback when that game has no market line.
    """
    if market and offense in market:
        try:
            number = float(market[offense])
        except (TypeError, ValueError):
            number = None
        if number is not None and math.isfinite(number):
            return number, "market"
    if isinstance(board_points, dict) and board_points.get(offense) is not None:
        return board_points.get(offense), "board"
    return implied_points(scoring, offense, defense), "season"


def apply_board_implied_points(game, points) -> bool:
    """Write board projected points onto a saved touchdown game's captions."""
    if not isinstance(game, dict) or not isinstance(points, dict):
        return False
    changed = False
    for side in game.get("sides") or []:
        if not isinstance(side, dict):
            continue
        offense = side.get("offense")
        if offense not in points or points.get(offense) is None:
            continue
        shown = round_num(points[offense], 1)
        if side.get("impliedTeamPoints") != shown or side.get("impliedPointsSource") != "board":
            side["impliedTeamPoints"] = shown
            side["impliedPointsSource"] = "board"
            changed = True
    return changed


def _td_allowed(stats: pd.DataFrame, defense: str) -> dict:
    block = stats[stats["opponent_team"] == defense]
    games = int(block["game_id"].nunique()) if len(block) else 0
    by_pos = {pos: int(round(float(block.loc[block["pos"] == pos, "td"].sum()))) for pos in POSITIONS}
    by_role = {pos: {} for pos in POSITIONS}
    if len(block):
        ranks = {}
        for team, group in stats.groupby("team"):
            for pos in POSITIONS:
                ordered = group[group["pos"] == pos].groupby("player_id")["targets"].sum().sort_values(ascending=False)
                for index, player_id in enumerate(ordered.index, start=1):
                    ranks[(team, str(player_id))] = (pos, index)
        for row in block.itertuples(index=False):
            pos, index = ranks.get((row.team, str(row.player_id)), (row.pos, 9))
            label = f"{pos}1" if index == 1 else f"{pos}2+"
            tds = int(round(float(row.td or 0)))
            if tds:
                by_role[pos][label] = by_role[pos].get(label, 0) + tds
    return {"games": games, "byPos": by_pos, "byRole": by_role}


def rules_for(path=None) -> dict:
    """Defaults, overridden by pipeline/td-rules.json when that file exists."""
    rules = dict(TD_RULES)
    if path is not None and Path(path).exists():
        import json
        loaded = json.loads(Path(path).read_text())
        rules.update({key: loaded[key] for key in loaded if key in rules or key == "probability"})
    return rules


def _band_scale(prob, adjustments) -> float:
    for band in (adjustments or {}).get("bands") or []:
        if band.get("lo") is None:
            continue
        if float(band["lo"]) <= float(prob) < float(band["hi"]):
            return float(band.get("scale") or 1)
    return 1.0


def display_scale(prob, tier, adjustments) -> float:
    """Tier and probability-band scales, with the product clipped to 0.90–1.10."""
    if not adjustments or prob is None:
        return 1.0
    tier_scale = float((adjustments.get("tiers") or {}).get(tier) or 1)
    combined = tier_scale * _band_scale(prob, adjustments)
    if not math.isfinite(combined):
        return 1.0
    return max(SCALE_LO, min(SCALE_HI, combined))


def _scaled(pick, tier, adjustments):
    if not pick or pick.get("modelProb") is None:
        return pick
    scale = display_scale(pick["modelProb"], tier, adjustments)
    if abs(scale - 1) < 0.005:
        return pick
    updated = dict(pick)
    updated["modelProb"] = round_num(max(0.01, min(0.95, float(pick["modelProb"]) * scale)), 3)
    return updated


def _multi_looks(top, offense, two, three, adjustments):
    looks = []
    rules = TD_RULES
    player, _lam, _anytime, _reason, role = top
    if two >= rules["upside2plusMinProb"]:
        looks.append(_scaled({**_pick(player, offense, "2+ TDs", two, "Same expected touchdowns, Poisson chance of two or more.", role), "flavor": "safer_2plus"}, "upside", adjustments))
    elif two >= rules["longShotMinProb"]:
        looks.append(_scaled({**_pick(player, offense, "2+ TDs", two, "Below the upside floor. Long shot, not a relatively safe or upside look.", role), "flavor": "long_shot"}, "longShot", adjustments))
    if three >= rules["upside3plusMinProb"]:
        looks.append(_scaled({**_pick(player, offense, "3+ TDs", three, "Same expected touchdowns, Poisson chance of three or more.", role), "flavor": "safer_3plus"}, "upside", adjustments))
    elif three >= rules["longShotMinProb"]:
        looks.append(_scaled({**_pick(player, offense, "3+ TDs", three, "Below the upside floor. Long shot, not a relatively safe or upside look.", role), "flavor": "long_shot"}, "longShot", adjustments))
    return looks


def _pick(player, team, prop, prob, reason, role):
    pick = {
        "player": player["name"],
        "team": team,
        "position": player["pos"],
        "role": role,
        "prop": prop,
        "modelProb": round_num(prob, 3),
        "price": None,
        "book": None,
        "estimate": player["games"] < 4,
        "reason": reason,
        "status": player.get("status") or None,
    }
    if player.get("espnId"):
        pick["espnId"] = player["espnId"]
    if player.get("qbOverride") and player["games"] < 4:
        pick["uncertain"] = True
    return pick


def _chart_role(depth_roles, team: str, player: dict) -> str | None:
    if not depth_roles:
        return None
    table = depth_roles.get(team) or {}
    return table.get(name_key(player.get("name")))


def _on_active_roster(active, player: dict) -> bool:
    """True when this team's ESPN active list was not loaded, or the player is on it."""
    if not active or player.get("team") not in active:
        return True
    keys = {name_key(player.get("name"))}
    if player.get("espnId"):
        keys.add(str(player["espnId"]))
    return bool(keys & set(active[player["team"]]))


def _usage_td_multiplier(player, features):
    """Usage-trend touchdown multiplier. None means leave the lambda untouched.

    Weight 0, a disabled table, or a missing feature row is a no-op. A live
    weight moves the lambda by at most ±5% before team scale is applied.
    """
    if features is None or not getattr(features, "enabled", False):
        return None
    try:
        weight = float((getattr(features, "weights", {}) or {}).get("trendUsage") or 0)
    except (TypeError, ValueError):
        return None
    if weight == 0 or not math.isfinite(weight):
        return None
    row = features.get((player.get("team"), name_key(player.get("name"))))
    if not row:
        return None
    direction = 1.0 if (row.get("trend") or {}).get("usage") == "up" else -1.0
    from nflboard.features import feature_multiplier

    return feature_multiplier(weight, direction)


def touchdown_game(away, home, meta, players, factors, scoring, stats, adjustments, depth_roles=None, starters=None, features=None, market=None, board_points=None):
    # Keyed by the defense. The previous map stored each defense's totals under
    # the offense it was facing, then read them back by defense, which swapped
    # the two clubs on the touchdown card.
    allowed = {
        home: _td_allowed(stats, home),
        away: _td_allowed(stats, away),
    }
    sides = []
    for offense, defense in ((away, home), (home, away)):
        roster = [p for p in players if p["team"] == offense and _include(p)]
        td_rates = _league_td_per_touch(stats)
        lambdas = []
        prior_ids = set()
        for player in roster:
            usage_td = _usage_td_average(player, td_rates.get(player["pos"]))
            projected = player
            if usage_td is not None:
                projected = {**player, "avg": {**player["avg"], "td": usage_td}}
                prior_ids.add(_role_id(player))
            proj = project_player(projected, defense, factors, {"projection": {}, "tdLambda": {}})
            td = proj.get("td")
            if not td or td[1] is None:
                continue
            lam = float(td[1])
            mult = _usage_td_multiplier(player, features)
            if mult is not None:
                lam *= mult
            lambdas.append((player, lam))
        implied, implied_source = implied_team_points(scoring, offense, defense, board_points, market)
        implied_tds = None if implied is None else implied / 7
        total_lambda = sum(lam for _, lam in lambdas)
        team_scale = 1.0
        if implied_tds and total_lambda > 0:
            team_scale = max(0.75, min(1.25, implied_tds / total_lambda))
        learned = {pos: _td_scale(adjustments, pos) for pos in POSITIONS}
        tuned = []
        for player, lam in lambdas:
            tuned.append((player, lam * team_scale * learned[player["pos"]]))
        info = allowed[defense]
        rows = []
        skipped = []
        for pos in POSITIONS:
            starter_name = (starters or {}).get(offense) if pos == "QB" else None
            if pos == "QB" and starter_name:
                # Only the starting quarterback can be an anytime-touchdown pick.
                # A backup such as Case Keenum or Jameis Winston stays off this row.
                group = [
                    (player, lam)
                    for player, lam in tuned
                    if player.get("pos") == "QB" and player.get("name") == starter_name
                ]
            else:
                group = [(player, lam) for player, lam in tuned if player["pos"] == pos and lam > 0]
            group.sort(key=lambda item: -item[1])
            if not group:
                skipped.append(pos)
                continue
            role_name = {}
            for index, (player, _) in enumerate(group, start=1):
                chart = _chart_role(depth_roles, offense, player)
                # Backup quarterbacks are already off this row. The remaining
                # starter is QB1 even when ESPN still lists the injured passer first.
                if pos == "QB" and (not starter_name or player.get("name") == starter_name):
                    role_name[_role_id(player)] = "QB1"
                else:
                    role_name[_role_id(player)] = chart or f"{pos}{index}"
            made = []
            for player, lam in group[:6]:
                anytime = poisson_at_least(lam, 1)
                if _role_id(player) in prior_ids:
                    scored = (
                        f"{player['tds']:.0f} rushing plus receiving TDs in {player['games']} games. "
                        f"No touchdowns yet, so this uses the league {pos} touchdown-per-touch rate "
                        f"shrunk by the touches already played ({lam:.2f} expected this week). "
                    )
                else:
                    scored = (
                        f"{player['tds']:.0f} rushing plus receiving TDs in {player['games']} games "
                        f"({lam:.2f} expected this week). "
                    )
                reason = (
                    f"{scored}{defense} allowed {info['byPos'].get(pos, 0)} {pos} TDs "
                    f"in {info['games']} games."
                )
                made.append((player, lam, anytime, reason, role_name[_role_id(player)]))
            if starter_name:
                made.sort(key=lambda item: (item[0].get("name") != starter_name, -item[2]))
            else:
                made.sort(key=lambda item: -item[2])
            top = made[0]
            second = made[1] if len(made) > 1 and made[1][2] >= TD_RULES["relativelySafeMinProb"] else None
            backups = made[2:2 + TD_RULES["maxBackups"]] if second else made[1:1 + TD_RULES["maxBackups"]]
            upside = []
            two = poisson_at_least(top[1], 2)
            three = poisson_at_least(top[1], 3)
            upside.extend(_multi_looks(top, offense, two, three, adjustments))
            for player, lam, anytime, reason, role in backups:
                upside.append(_scaled({**_pick(player, offense, "Anytime TD", anytime, reason, role), "flavor": "backup_1td"}, "upside", adjustments))
            rows.append({
                "position": pos,
                "tdsAllowed": info["byPos"].get(pos, 0),
                "byRole": info["byRole"].get(pos) or {},
                "confident": _scaled(_pick(top[0], offense, "Anytime TD", top[2], top[3], top[4]), "confident", adjustments),
                "relativelySafe": None if second is None else _scaled(_pick(second[0], offense, "Anytime TD", second[2], second[3], second[4]), "relativelySafe", adjustments),
                "upside": upside,
            })
        rows.sort(key=lambda row: (-row["tdsAllowed"], row["position"]))
        sides.append({
            "offense": offense,
            "defense": defense,
            "impliedTeamPoints": round_num(implied, 2 if implied_source == "market" else 1),
            "impliedPointsSource": None if implied is None else implied_source,
            "defenseGames": info["games"],
            "tdsAllowedByPosition": info["byPos"],
            "positionsSkipped": skipped,
            "rows": rows,
        })
    return {
        "game": f"{away} at {home}",
        "key": f"{away}@{home}",
        "espnEventId": meta.get("espn"),
        "kickoff": meta.get("kickoff"),
        "kickoffUtc": meta.get("kickoffUtc"),
        "line": None,
        "priceSnapshot": {
            "source": None,
            "url": None,
            "asOf": None,
            "playersPriced": 0,
            "note": "No price source available. Prices left blank.",
        },
        "sides": sides,
    }


def _market_values(player, stat):
    return player["series"][stat]


def _prop_leg(player, stat, defense):
    market = MARKET_OF[stat]
    proj = player["projected"][stat][1]
    if proj is None:
        return None
    minimum = MIN_LINE[market]
    line = math.floor(float(proj)) + 0.5
    if line < minimum:
        return None
    side = "Over" if float(proj) >= line else "Under"
    values = _market_values(player, stat)
    n = len(values)
    if n < 4:
        return None
    priced = hit_probability(proj, line, side, values, player.get("pos"), market)
    hits = priced["hits"]
    prob = priced["p"]
    edge = (float(proj) - line) / line * 100 if line else None
    season = f"{side} in {hits} of {n}"
    label = f"{player['name']} {side.lower()} {line:g} {market}"
    leg = {
        "id": f"prop:{name_key(player['name'])}:{market}:{side}:{line:g}",
        "kind": "prop",
        "player": player["name"],
        "team": player["team"],
        "pos": player["pos"],
        "market": market,
        "side": side,
        "line": line,
        "label": label,
        "card_label": f"{player['name']} · {side.lower()} {line:g} {market.replace('yds', 'yards').replace('Pass yards', 'passing yards').replace('Rush yards', 'rushing yards').replace('Rec yards', 'receiving yards')}",
        "p": priced["p"],
        "modelP": priced["modelP"],
        "normalP": priced["normalP"],
        "mu": priced["mu"],
        "sigma": priced["sigma"],
        "sigmaSource": priced["sigmaSource"],
        "sigmaN": priced["sigmaN"],
        "modelLine": priced["modelLine"],
        "pLine": priced["pLine"],
        "center": round_num(proj, 2),
        "center_kind": "mean",
        "season": season,
        "price": None,
        "book": None,
        "price_str": "No price in the snapshot",
        "asof": None,
        "priced": False,
        "market_p": None,
        "direction": side.lower(),
        "rating": int(round(prob * 100)),
        "flags": "",
        "confidence": "thin sample" if n < 6 else "",
        "model_edge_pct": round_num(edge, 1),
        "defense": defense,
    }
    if player.get("espnId"):
        leg["espnId"] = player["espnId"]
    return leg


def _cards(legs, corr=None, detail=None):
    pool = sorted(legs, key=lambda leg: (-leg["p"], leg["player"], leg["market"]))[:14]
    cards = []
    used = set()
    table = corr or {}
    notes = detail or {}

    def take(size, count, title):
        found = 0
        ranked = []
        for combo in itertools.combinations(pool, size):
            if len({leg["player"] for leg in combo}) < size:
                continue
            ratings = [leg["rating"] for leg in combo]
            score = round(0.65 * min(ratings) + 0.35 * (sum(ratings) / len(ratings)))
            ranked.append((score, math.prod(leg["p"] for leg in combo), combo))
        ranked.sort(key=lambda item: (-item[0], -item[1]))
        for score, _product, combo in ranked:
            signature = tuple(sorted(leg["id"] for leg in combo))
            if signature in used:
                continue
            used.add(signature)
            found += 1
            product = 1.0
            for leg in combo:
                product *= leg["p"]
            cards.append({
                "label": f"{title} {found}" if count > 1 else title,
                "score": int(score),
                "legs": [leg["id"] for leg in combo],
                "combined": round_num(joint_probability(combo, table), 4),
                "independent": round_num(product, 4),
                "all_priced": False,
                "payout": None,
                "implied": None,
                "correlations": correlation_rows(combo, table, notes),
            })
            if found >= count:
                return

    take(3, 2, "3-LEG PARLAY")
    take(2, 2, "2-LEG PARLAY")
    take(4, 1, "4-LEG PARLAY")
    return cards


NO_SNAPSHOT_GAP = "No sportsbook snapshot. Player and moneyline prices were left blank."


def _snapshot_missing(game: dict) -> bool:
    """A props snapshot is missing when both props_asof and fetched_at are absent."""
    snap = game.get("snapshot")
    if not isinstance(snap, dict):
        return True
    return snap.get("props_asof") is None and snap.get("fetched_at") is None


def _unpriced_gap(count: int) -> str:
    if count == 1:
        return "1 leg had no book price"
    return f"{count} legs had no book price"


def _is_price_gap(text) -> bool:
    if text == NO_SNAPSHOT_GAP or text == "1 leg had no book price":
        return True
    if not isinstance(text, str):
        return False
    suffix = " legs had no book price"
    if not text.endswith(suffix):
        return False
    number = text[: -len(suffix)]
    return number.isdigit() and int(number) > 1


def recompute_gaps(game: dict) -> None:
    """Refresh the price note at gaps[0] after a snapshot or market is attached.

    Later gap notes are kept. A note that is not about the snapshot or the
    unpriced-leg count is left alone. The blank-snapshot sentence stays only
    when props_asof and fetched_at are both missing.
    """
    if not isinstance(game, dict):
        return
    current = game.get("gaps")
    current = list(current) if isinstance(current, list) else []
    if current and not _is_price_gap(current[0]):
        return
    rest = current[1:]
    if _snapshot_missing(game):
        game["gaps"] = [NO_SNAPSHOT_GAP, *rest]
        return
    legs = game.get("legs") if isinstance(game.get("legs"), list) else []
    count = sum(1 for leg in legs if isinstance(leg, dict) and leg.get("priced") is False)
    game["gaps"] = ([_unpriced_gap(count)] if count else []) + rest


def parlay_game(away, home, meta, players, scoring, margins=None, board_margin=None, market=None):
    legs = []
    for player in players:
        if player["team"] not in {away, home} or player["games"] < 4:
            continue
        defense = home if player["team"] == away else away
        stats = ["passYds"] if player["pos"] == "QB" else []
        if player["pos"] in {"QB", "RB"}:
            stats.append("rushYds")
        if player["pos"] in {"RB", "WR", "TE"}:
            stats.extend(["recYds", "rec"])
        for stat in stats:
            if stat not in player["projected"]:
                continue
            leg = _prop_leg(player, stat, defense)
            if leg:
                legs.append(leg)
    legs.sort(key=lambda leg: (-leg["p"], leg["team"], leg["player"]))
    from nflboard.value import annotate_value, resolve_moneyline

    off = scoring.get(away, {})
    home_s = scoring.get(home, {})
    away_pts = implied_points(scoring, away, home, market)
    home_pts = implied_points(scoring, home, away, market)
    season_margin = None if away_pts is None or home_pts is None else home_pts - away_pts
    resolved = resolve_moneyline(away, home, season_margin, board_margin)
    favorite = None
    win_prob = None
    margin = None
    margin_source = None
    if resolved is not None:
        favorite = resolved["favorite"]
        win_prob = resolved["favoriteProb"]
        margin = resolved["margin"]
        margin_source = resolved["source"]
        points = resolved.get("points") or {}

        def shown_points(abbr, season_pts):
            """Market implied points win when a total and spread are posted.

            Otherwise board points win when the favorite came from the board.
            Season scoring stays in place only when neither source carried a
            total for that side.
            """
            if market and abbr in market and market[abbr] is not None:
                return market[abbr]
            if margin_source == "board" and points.get(abbr) is not None:
                return points[abbr]
            return season_pts

        for abbr, pts in ((away, away_pts), (home, home_pts)):
            side_p = resolved["probs"][abbr]
            center = shown_points(abbr, pts)
            record = scoring.get(abbr, {}).get("record") or ""
            places = 4 if resolved.get("probSource") == "pWin" else 3
            legs.append({
                "id": f"ml:{abbr}",
                "kind": "ml",
                "player": f"{nickname(abbr)} moneyline",
                "team": abbr,
                "pos": "TEAM",
                "market": "ML",
                "side": "Yes",
                "line": None,
                "label": f"{nickname(abbr)} moneyline",
                "card_label": f"{nickname(abbr)} moneyline",
                "p": round_num(side_p, places),
                "center": round_num(center, 1),
                "center_kind": "implied points",
                "season": record,
                "price": None,
                "book": None,
                "price_str": "No price in the snapshot",
                "asof": None,
                "priced": False,
                "market_p": None,
                "direction": "over",
                "rating": int(round(side_p * 100)),
                "flags": "",
            })
    for leg in legs:
        annotate_value(leg)
    prop_legs = [leg for leg in legs if leg["kind"] == "prop"]
    corr, detail = build_corr(legs, players, margins)
    if resolved is not None and resolved.get("probSource") == "pWin":
        margin_note = "Win chance is the board pWin, the same number as the pre-kickoff board, not a sportsbook price."
    elif margin_source == "board":
        margin_note = "Win chance is a logistic of the board margin, not a sportsbook price."
    else:
        margin_note = "Win chance is a logistic of the season-scoring margin, not a sportsbook price."
    return {
        "game": f"{away}-{home}",
        "away": away,
        "home": home,
        "kickoff": meta.get("kickoff"),
        "kickoffUtc": meta.get("kickoffUtc"),
        "snapshot": {"props_asof": None, "game_asof": None, "fetched_at": None, "note": "No price source available. Prices left blank."},
        "dashboard": {
            "favorite": favorite,
            "margin": round_num(abs(margin), 1) if margin is not None else None,
            "marginSource": margin_source,
            "boardMargin": round_num(abs(margin), 1) if margin_source == "board" and margin is not None else None,
            "win_prob_model": round_num(win_prob, 4) if win_prob is not None else None,
            "awayPoints": round_num(shown_points(away, away_pts) if resolved is not None else away_pts, 2 if market and away in market else 1),
            "homePoints": round_num(shown_points(home, home_pts) if resolved is not None else home_pts, 2 if market and home in market else 1),
            "note": margin_note,
        },
        "market": None,
        "resolved": [],
        "gaps": [NO_SNAPSHOT_GAP],
        "dropped": [],
        "legs": legs,
        "safe_overlap_cards": _cards(prop_legs, corr, detail),
        "corr": corr,
        "corrDetail": detail,
        "scoringRecord": {"away": off.get("record"), "home": home_s.get("record")},
    }


def _kickoff(row):
    day = str(row.gameday)
    clock = str(row.gametime or "12:00")[:5]
    local = datetime.strptime(f"{day} {clock}", "%Y-%m-%d %H:%M").replace(tzinfo=ET)
    label = local.strftime("%a %b ") + str(local.day) + local.strftime(", ") + local.strftime("%I:%M %p").lstrip("0") + " ET"
    espn = getattr(row, "espn", None)
    if espn is not None and not (isinstance(espn, float) and math.isnan(espn)):
        espn = str(int(espn)) if isinstance(espn, float) else str(espn)
    else:
        espn = None
    return {
        "kickoff": label,
        "kickoffUtc": local.astimezone(UTC).strftime("%Y-%m-%dT%H:%MZ"),
        "espn": espn,
        "sort": local.isoformat(),
    }


def _season_slice(stats, schedule, pbp, season: int):
    if "season" in schedule.columns:
        schedule = schedule[schedule["season"] == season]
    if "game_type" in schedule.columns:
        schedule = schedule[schedule["game_type"] == "REG"]
    if stats is not None and "season" in stats.columns:
        stats = stats[stats["season"] == season]
    if stats is not None and "season_type" in stats.columns:
        stats = stats[stats["season_type"].isin(["REG", "reg"])]
    if pbp is not None and len(pbp) and "season" in pbp.columns:
        pbp = pbp[pbp["season"] == season]
    return stats, schedule, pbp


def _lookup_status(table, team: str, name: str, espn_id: str | None = None) -> str | None:
    """Id, then the exact name, then one first-name alias on that team.

    Two different players who share an alias match nobody.
    """
    if not table:
        return None
    bucket = table.get(team) or {}
    if espn_id and str(espn_id) in bucket:
        return bucket[str(espn_id)]
    key = name_key(name)
    if key in bucket:
        return bucket[key]
    found = [alt for alt in alias_keys(key) if alt in bucket]
    if len(found) == 1:
        return bucket[found[0]]
    return None


def _unavailable_reason(unavailable, team: str, name: str, espn_id: str | None = None) -> str | None:
    return _lookup_status(unavailable, team, name, espn_id)


def _hold_reason(parlay_skip, team: str, name: str, espn_id: str | None = None) -> str | None:
    """Questionable status text. A set of (team, name) pairs means Questionable."""
    if not parlay_skip:
        return None
    if isinstance(parlay_skip, dict):
        sample = next(iter(parlay_skip), None)
        if isinstance(sample, tuple):
            key = name_key(name)
            for pair, status in parlay_skip.items():
                if pair in {(team, name), (team, key)}:
                    return status or "Questionable"
            return None
        return _lookup_status(parlay_skip, team, name, espn_id)
    key = name_key(name)
    for pair in parlay_skip:
        if pair in {(team, name), (team, key)}:
            return "Questionable"
    return None


def _replacement_sample(hist, name: str | None, team: str) -> tuple[int, str | None]:
    """2026 games and gsis id for this name on this team. Missing name → 0 games and no id."""
    if hist is None or getattr(hist, "empty", True) or not name:
        return 0, None
    columns = set(getattr(hist, "columns", []))
    if not {"player_display_name", "team"}.issubset(columns):
        return 0, None
    rows = hist[(hist["player_display_name"] == name) & (hist["team"] == team)]
    if rows.empty:
        return 0, None
    games = int(rows["week"].nunique()) if "week" in columns else int(len(rows))
    if "player_id" not in columns:
        return games, None
    pid = rows["player_id"].iloc[-1]
    if pid is None or (isinstance(pid, float) and math.isnan(pid)) or str(pid).strip() in {"", "nan"}:
        return games, None
    return games, str(pid)


def _with_espn(player: dict, espn_ids) -> dict:
    if not espn_ids or not player.get("id"):
        return player
    eid = espn_ids.get(str(player["id"]))
    if not eid:
        return player
    return {**player, "espnId": str(eid)}


def _role_id(player: dict) -> str:
    ident = player.get("id")
    if ident:
        return str(ident)
    return str(player.get("name") or "")


def _projection_momentum(features, player):
    """Momentum argument for `project_player`. None keeps the baseline stat."""
    if features is None or not getattr(features, "enabled", False):
        return None
    try:
        weight = float((getattr(features, "weights", {}) or {}).get("momentum") or 0)
    except (TypeError, ValueError):
        return None
    if weight == 0 or not math.isfinite(weight):
        return None
    row = features.get((player.get("team"), name_key(player.get("name"))))
    block = (row or {}).get("momentum") or {}
    if block.get("net") is None:
        return None
    return {"weight": weight, "net": block.get("net"), "primary": block.get("primary")}


def _stamp_leg_features(game, features):
    """Attach the saved feature row and its boost. Lines, ids, and `p` stay as built."""
    if features is None or not isinstance(game, dict):
        return
    for leg in game.get("legs") or []:
        if not isinstance(leg, dict) or leg.get("kind") != "prop":
            if isinstance(leg, dict):
                leg["features"] = None
                leg["boost"] = 1.0
            continue
        row = features.get((leg.get("team"), name_key(leg.get("player"))))
        if not row:
            leg["features"] = None
            leg["boost"] = 1.0
            continue
        leg["features"] = {
            "signal": row.get("signal"),
            "signalParts": row.get("signalParts"),
            "trend": row.get("trend"),
            "momentum": row.get("momentum"),
            "stocks": row.get("stocks"),
            "breakout": row.get("breakout"),
            "scores": row.get("scores"),
        }
        leg["boost"] = row.get("boost", 1.0)


def build_week(stats, schedule, pbp, season: int, week: int, adjustments=None, only_keys: set[str] | None = None, unavailable: dict | None = None, drop_backup_qbs: bool = False, starters_path=None, parlay_skip=None, espn_ids=None, features=None, board_margins=None, market_points=None):
    adjustments = adjustments or {}
    stats, schedule, pbp = _season_slice(stats, schedule, pbp, season)
    stats, schedule, pbp = prepare(stats, schedule, pbp)
    slate = schedule[schedule["week"] == week].copy()
    hist = history_stats(stats, schedule, week)
    factors = defense_factors(hist)
    scoring = team_scoring(schedule, week)
    players = [p for p in player_pool(hist) if _include(p)]
    team_weeks = _team_weeks(hist)
    td_rates = _league_td_per_touch(hist)
    inside = inside5_shares(pbp, hist, week)
    rb_rows, usage_rows, wr_rows = role_tables(players, hist, inside)
    games = []
    for row in slate.sort_values(["gameday", "gametime", "away_team"]).itertuples(index=False):
        away, home = row.away_team, row.home_team
        if not away or not home:
            continue
        games.append((away, home, _kickoff(row)))
    if only_keys is not None:
        games = [item for item in games if f"{item[0]}@{item[1]}" in only_keys]
    scatter_games = {}
    td_games = []
    parlay_games = {}
    coverage_games = {}
    margins = team_margins(schedule, week)
    active = getattr(unavailable, "active", None)
    if unavailable or active:
        from nflboard.out_filter import stamp_role_rows

        rb_rows = stamp_role_rows(rb_rows, unavailable, active)
        usage_rows = stamp_role_rows(usage_rows, unavailable, active)
        wr_rows = stamp_role_rows(wr_rows, unavailable, active)
    depth_roles = getattr(unavailable, "depth_roles", None)
    qb_starter = {}
    if drop_backup_qbs or starters_path or depth_roles:
        from nflboard.qb_starters import starting_quarterbacks
        from nflboard.qb_starters import starter_for as named_starter
        overridden = set()
        if drop_backup_qbs or starters_path:
            qb_starter = starting_quarterbacks(players, season, week, starters_path, unavailable)
            for team in {player.get("team") for player in players if player.get("team")}:
                spec = named_starter(season, week, team, starters_path)
                if spec and spec.get("qb"):
                    overridden.add(team)
        if depth_roles:
            for player in players:
                # A week entry in qb-starters.json names the starter. The depth
                # chart must not replace him, or the named starter is dropped
                # as "not the starting quarterback".
                if player.get("team") in overridden:
                    continue
                table = depth_roles.get(player.get("team")) or {}
                if player.get("pos") != "QB" or table.get(name_key(player.get("name"))) != "QB1":
                    continue
                if _unavailable_reason(unavailable, player.get("team"), player.get("name"), player.get("espnId")):
                    continue
                qb_starter[player["team"]] = player["name"]
    for away, home, meta in games:
        key = f"{away}-{home}"
        roster = []
        dropped = []
        parlay_held = []
        named = {player["name"] for player in players if player["team"] in {away, home}}
        from nflboard.qb_starters import primary_passer_weeks, scale_projection, starter_for
        passer_weeks: dict[tuple[str, str], set[int] | None] = {}

        def weeks_for(team: str, spec: dict):
            key = (team, str(spec.get("out") or ""))
            if key not in passer_weeks:
                passer_weeks[key] = primary_passer_weeks(hist, team, spec.get("out"))
            return passer_weeks[key]

        for player in players:
            if player["team"] not in {away, home}:
                continue
            defense = home if player["team"] == away else away
            stats = project_player(player, defense, factors, adjustments, momentum=_projection_momentum(features, player))
            spec = starter_for(season, week, player["team"], starters_path)
            if spec and player.get("pos") == "QB" and player.get("name") == spec.get("out"):
                if spec.get("qb") in named:
                    if drop_backup_qbs:
                        dropped.append({"player": player["name"], "team": player["team"], "reason": "not the starting quarterback", "label": player["name"]})
                    continue
                played, repl_id = _replacement_sample(hist, spec.get("qb"), player["team"])
                renamed = {**player, "name": spec["qb"], "games": played, "qbOverride": spec.get("note")}
                if repl_id:
                    renamed["id"] = repl_id
                else:
                    renamed.pop("id", None)
                player = renamed
                stats["rushYds"] = [0.0, 0.0, None]
                stats["td"] = [0.0, 0.0, None]
            if spec:
                stats = scale_projection(player, stats, spec, weeks_for(player["team"], spec))
            player = _with_espn(player, espn_ids)
            if spec and player.get("pos") == "QB" and player.get("name") == spec.get("qb"):
                player = {**player, "qbOverride": player.get("qbOverride") or spec.get("note")}
            starter_name = qb_starter.get(player["team"]) if player.get("pos") == "QB" else None
            named_starter = bool(spec and spec.get("qb") and player.get("name") == spec.get("qb"))
            # ESPN can list a practice-squad elevation as depth-chart QB1 while
            # the roster row still says Practice Squad. Keep that starter.
            elevated_starter = player.get("pos") == "QB" and (
                named_starter or (starter_name and player.get("name") == starter_name)
            )
            if not _on_active_roster(active, player) and not elevated_starter:
                dropped.append({"player": player["name"], "team": player["team"], "reason": "not on the active roster", "label": player["name"]})
                continue
            if drop_backup_qbs and starter_name and player.get("name") != starter_name:
                dropped.append({"player": player["name"], "team": player["team"], "reason": "not the starting quarterback", "label": player["name"]})
                continue
            reason = _unavailable_reason(unavailable, player["team"], player.get("name"), player.get("espnId"))
            if reason:
                dropped.append({"player": player["name"], "team": player["team"], "reason": reason})
                continue
            if player.get("pos") != "QB" and not _has_recent_usage(player, team_weeks.get(player["team"], [])):
                dropped.append({
                    "player": player["name"],
                    "team": player["team"],
                    "reason": f"no offensive touches in the last {RECENT_USAGE_GAMES} team games",
                    "label": player["name"],
                })
                continue
            usage_td = _usage_td_average(player, td_rates.get(player.get("pos")))
            if usage_td is not None:
                player = {**player, "avg": {**player["avg"], "td": usage_td}}
                stats = project_player(player, defense, factors, adjustments, momentum=_projection_momentum(features, player))
                # The prior replaces the touchdown rate only. project_player
                # rebuilds every stat, which drops the quarterback override's
                # pass-yard formula and the catcher efficiency scale.
                if spec:
                    stats = scale_projection(player, stats, spec, weeks_for(player["team"], spec))
            row = {**player, "projected": stats}
            hold = _hold_reason(parlay_skip, player["team"], player.get("name"), player.get("espnId"))
            if hold:
                row["status"] = hold
                row["skipParlay"] = True
                parlay_held.append({"player": player["name"], "team": player["team"], "reason": hold, "label": player["name"]})
            roster.append(row)
            override = bool(spec and row["pos"] == "QB" and row["name"] == spec.get("qb"))
            scatter_row = {
                "n": row["name"],
                "p": row["pos"],
                "t": row["team"],
                "o": defense,
                "g": row["games"],
                "s": stats,
            }
            if row.get("espnId"):
                scatter_row["e"] = row["espnId"]
            if row["games"] < 3 or (override and row["games"] < 4):
                scatter_row["uncertain"] = True
            if override:
                if spec.get("note"):
                    scatter_row["qbOverride"] = spec["note"]
                if spec.get("careerAttempts") is not None:
                    scatter_row["careerAttempts"] = spec.get("careerAttempts")
            scatter_games.setdefault(key, {"players": []})
            scatter_games[key]["players"].append(scatter_row)
        margin = None if not board_margins else board_margins.get(key)
        touchdown = touchdown_game(
            away, home, meta, roster, factors, scoring, hist, adjustments,
            depth_roles=depth_roles, starters=qb_starter, features=features,
            market=market_points, board_points=None if not margin else margin.get("points"),
        )
        parlay = parlay_game(
            away, home, meta,
            [player for player in roster if not player.get("skipParlay")],
            scoring,
            margins=margins,
            board_margin=margin,
            market=market_points,
        )
        _stamp_leg_features(parlay, features)
        if parlay_held:
            parlay["dropped"] = list(parlay.get("dropped") or []) + parlay_held
        if dropped:
            touchdown["dropped"] = dropped
            parlay["dropped"] = list(parlay.get("dropped") or []) + dropped
        td_games.append(touchdown)
        parlay_games[key] = parlay
        coverage_games[key] = {"offenses": {
            away: {"defense": home, "mix": None, "mixNote": "unavailable"},
            home: {"defense": away, "mix": None, "mixNote": "unavailable"},
        }}
    defense_file = {"source": _source(season, week, adjustments), "defenses": {}}
    for abbr, pos_map in sorted(factors.items()):
        defense_file["defenses"][abbr] = {}
        for pos, entry in pos_map.items():
            defense_file["defenses"][abbr][pos] = {
                "pprAllowedPerGame": entry.get("pprAllowed"),
                "leaguePprPerGame": entry.get("pprLeague"),
                "pprFactor": round_num(entry.get("ppr"), 3),
                "rushYdsFactor": None if pos in {"WR", "TE"} else round_num(entry.get("rushYds"), 3),
                "rushYdsAllowedPerGame": None if pos in {"WR", "TE"} else entry.get("rushYdsAllowed"),
                "recYdsFactor": None if pos == "QB" else round_num(entry.get("recYds"), 3),
                "recYdsAllowedPerGame": None if pos == "QB" else entry.get("recYdsAllowed"),
                "passYdsFactor": round_num(entry.get("passYds"), 3) if pos == "QB" else None,
                "passYdsAllowedPerGame": entry.get("passYdsAllowed") if pos == "QB" else None,
                "tdFactor": round_num(entry.get("td"), 3),
            }
    through = week - 1
    return {
        "scatter": {
            "source": _source(season, week, adjustments),
            "week": week,
            "games": scatter_games,
        },
        "defense": defense_file,
        "td": {
            "season": season,
            "week": week,
            "disclaimer": "Model estimates for entertainment only, not betting advice. Prices are left blank when no snapshot is available.",
            "rules": TD_RULES,
            "games": td_games,
        },
        "parlays": {
            "week": week,
            "version": 2,
            "disclaimer": "Model estimates. No sportsbook prices were available, so every price is blank. Entertainment, not advice.",
            "method": (
                "Legs sit on the pipeline projection, on the side of a half-point line the projection favors. "
                "Hit chances are a normal distribution. Sigma is the player's game-to-game dispersion, "
                "shrunk toward a position prior when the sample is small. "
                "A nearest book line recomputes that probability at the posted line and leaves the leg id on the model line. "
                "Same-game parlays use the correlation table instead of treating the legs as independent. "
                "Prices stay blank until a saved snapshot is merged in."
            ),
            "rules": {"min_games": 4, "min_line": MIN_LINE, "prices": "blank unless a saved snapshot is merged in"},
            "games": parlay_games,
        },
        "coverage": {
            "week": week,
            "estimate": True,
            "unavailable": "nflverse has no 2026 participation file, so coverage mixes are left blank rather than copied from another season.",
            "coverages": [
                {"key": "COVER_0", "label": "Cover 0", "scheme": "man"},
                {"key": "COVER_1", "label": "Cover 1", "scheme": "man"},
                {"key": "2_MAN", "label": "2-Man", "scheme": "man"},
                {"key": "COVER_2", "label": "Cover 2", "scheme": "zone"},
                {"key": "COVER_3", "label": "Cover 3", "scheme": "zone"},
                {"key": "COVER_4", "label": "Cover 4", "scheme": "zone"},
                {"key": "COVER_6", "label": "Cover 6", "scheme": "zone"},
            ],
            "games": coverage_games,
        },
        "snapshot": {
            "week": week,
            "source": "No price source available. Cards are not invented.",
            "games": {},
        },
        "roles": {"rb": rb_rows, "usage": usage_rows, "wr": wr_rows},
        "throughWeek": through,
        "slate": [f"{away}@{home}" for away, home, _ in games],
    }


def _source(season, week, adjustments):
    scaled = " Learning scales from the prior week are applied within ±10%." if adjustments else ""
    return (
        f"nflverse player stats and schedule, {season} regular season, weeks before {week}. "
        f"Projection = current-team per-game average × shrunk defense factor (k={int(SHRINK_K)}, capped {FACTOR_LO}–{FACTOR_HI}). "
        f"Touchdowns are rushing plus receiving, not passing. No sportsbook prices.{scaled}"
    )


def game_has_price(game: dict) -> bool:
    if not isinstance(game, dict):
        return False
    for leg in game.get("legs") or []:
        if leg.get("priced") or leg.get("price") not in (None, "", 0):
            if leg.get("price") not in (None, ""):
                return True
    for side in game.get("sides") or []:
        for row in side.get("rows") or []:
            picks = []
            for slot in ("confident", "relativelySafe"):
                if row.get(slot):
                    picks.append(row[slot])
            picks.extend(row.get("upside") or [])
            for pick in picks:
                if isinstance(pick, dict) and pick.get("price") not in (None, ""):
                    return True
    return False


_STAT_LABELS = {
    "passyds": "passYds", "pass yards": "passYds", "passing yards": "passYds", "pass yds": "passYds",
    "rushyds": "rushYds", "rush yards": "rushYds", "rushing yards": "rushYds", "rush yds": "rushYds", "rush yd": "rushYds",
    "recyds": "recYds", "receiving yards": "recYds", "rec yards": "recYds", "rec yds": "recYds", "rec yd": "recYds",
    "rec": "rec", "receptions": "rec",
    "td": "td", "totaltd": "td", "anytime td": "td", "td scored": "td", "touchdowns": "td", "touchdown": "td",
}
_PICK_TIERS = ("confident", "relativelySafe", "upside")
_PICK_BANDS = ((0.0, 0.2), (0.2, 0.4), (0.4, 0.6), (0.6, 1.01))
_VOLUME_FIELDS = ("n", "sumPred", "sumActual", "wins", "losses", "pushes")
_HIT_FIELDS = ("n", "hits", "sumPred", "wins", "losses", "pushes")


def pooled_scale(numerator, predicted, n, pick_numerator=None, pick_predicted=0, pick_n=0, prior=20) -> float:
    """Pool a projection ratio with a pick ratio, then shrink and clip.

    Sums are added the way weekly rollups add, and the shrink uses the combined count.
    With no pick sample this is bounded_scale(numerator / predicted, n).
    """
    predicted = predicted or 0
    n = n or 0
    pick_predicted = pick_predicted or 0
    pick_n = pick_n or 0
    if pick_n <= 0 or pick_predicted <= 0 or pick_numerator is None:
        ratio = (numerator / predicted) if predicted and numerator is not None else None
        return bounded_scale(ratio, n, prior=prior)
    if n <= 0 or predicted <= 0 or numerator is None:
        return bounded_scale(pick_numerator / pick_predicted, pick_n, prior=prior)
    return bounded_scale(
        (numerator + pick_numerator) / (predicted + pick_predicted),
        n + pick_n,
        prior=prior,
    )


def _signal_parts(item, kind):
    if not item:
        return None, 0, 0
    numerator = item.get("hits") if kind == "hits" else item.get("sumActual")
    return numerator, item.get("sumPred") or 0, item.get("n") or 0


def _blended(item, pick_item, prior, kind):
    numerator, predicted, n = _signal_parts(item, kind)
    pick_numerator, pick_predicted, pick_n = _signal_parts(pick_item, kind)
    return pooled_scale(numerator, predicted, n, pick_numerator, pick_predicted, pick_n, prior=prior)


def empty_pick_rollup():
    return {"weeks": [], "byStat": {}, "tiers": {}, "bands": []}


def _sum_fields(left, right, fields):
    return {field: (left.get(field) or 0) + (right.get(field) or 0) for field in fields}


def add_pick_rollups(prior, fresh):
    """Add this week's pick sums onto the running pick sample. Empty input is a no-op."""
    if not prior or not ((prior.get("byStat") or prior.get("tiers") or prior.get("bands"))):
        return fresh or empty_pick_rollup()
    if not fresh or not ((fresh.get("byStat") or fresh.get("tiers") or fresh.get("bands"))):
        return prior
    by_stat = {}
    for source in (prior.get("byStat") or {}, fresh.get("byStat") or {}):
        for key, item in source.items():
            by_stat[key] = _sum_fields(by_stat.get(key, {}), item, _VOLUME_FIELDS)
    tiers = {}
    names = set((prior.get("tiers") or {}) | (fresh.get("tiers") or {}))
    for name in names:
        left = (prior.get("tiers") or {}).get(name) or {}
        right = (fresh.get("tiers") or {}).get(name) or {}
        tiers[name] = _sum_fields(left, right, _HIT_FIELDS)
    bands = []
    for lo, hi in _PICK_BANDS:
        left = next((band for band in prior.get("bands") or [] if band.get("lo") == lo), {})
        right = next((band for band in fresh.get("bands") or [] if band.get("lo") == lo), {})
        if not left and not right:
            continue
        merged = _sum_fields(left, right, _HIT_FIELDS)
        if not (merged["n"] or merged["wins"] or merged["losses"] or merged["pushes"]):
            continue
        merged["lo"] = lo
        merged["hi"] = min(hi, 1)
        bands.append(merged)
    weeks = list(prior.get("weeks") or [])
    for week in fresh.get("weeks") or []:
        if week not in weeks:
            weeks.append(week)
    return {"weeks": weeks, "byStat": by_stat, "tiers": tiers, "bands": bands}


def _finite(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number):
        return None
    return number


def _text_week(text):
    parts = str(text or "").replace("-", " ").split()
    for index, part in enumerate(parts):
        if part.lower() == "week" and index + 1 < len(parts) and parts[index + 1].isdigit():
            return int(parts[index + 1])
    return None


def _pick_week(item):
    if not isinstance(item, dict):
        return None
    labeled = _text_week(item.get("week"))
    if labeled is not None:
        return labeled
    for key in ("weekNumber", "week"):
        number = _finite(item.get(key))
        if number is not None and float(number).is_integer() and 1 <= int(number) <= 30:
            return int(number)
    return None


def _pick_season(item):
    if not isinstance(item, dict) or item.get("season") in (None, ""):
        text = str(item.get("week") or "") if isinstance(item, dict) else ""
        parts = text.split()
        if parts and parts[0].isdigit() and len(parts[0]) == 4:
            return int(parts[0])
        return None
    number = _finite(item.get("season"))
    if number is not None and float(number).is_integer():
        return int(number)
    return None


def _pick_stat(item):
    raw = item.get("stat") or item.get("metric") or ""
    key = str(raw).strip()
    if key in {"passYds", "rushYds", "recYds", "rec", "td"}:
        return key
    return _STAT_LABELS.get(key.lower())


def _pick_pos(item):
    pos = str(item.get("position") or item.get("pos") or "").strip().upper()
    if pos == "FB":
        pos = "RB"
    return pos if pos in POSITIONS else None


def _pick_side(item):
    raw = str(item.get("side") or item.get("pick") or "").strip().lower()
    if raw in {"over", "o"}:
        return "Over"
    if raw in {"under", "u"}:
        return "Under"
    return None


def _stored_result(value):
    text = str(value or "").strip().lower()
    return {"win": "Win", "w": "Win", "loss": "Loss", "l": "Loss", "push": "Push"}.get(text)


def _grade_line(actual, line, side):
    if actual is None or line is None or side not in {"Over", "Under"}:
        return None
    if actual == line:
        return "Push"
    landed_over = actual > line
    if side == "Over":
        return "Win" if landed_over else "Loss"
    return "Loss" if landed_over else "Win"


def _pseudo_actual(result, side, line, pred):
    """When the box score is missing, a wrong-side result is pinned at the line."""
    if result == "Push":
        return line
    landed_over = (side == "Over" and result == "Win") or (side == "Under" and result == "Loss")
    model_over = pred > line
    if landed_over == model_over:
        return pred
    return line


def _parse_matchup(text):
    parts = str(text or "").split("@")
    if len(parts) != 2:
        return None, None
    return norm_team(parts[0]), norm_team(parts[1])


def _locate_final(item, final_index, final_rows):
    away = norm_team(item.get("away"))
    home = norm_team(item.get("home"))
    if not away or not home:
        parsed_away, parsed_home = _parse_matchup(item.get("matchup"))
        away = away or parsed_away
        home = home or parsed_home
    if away and home and (away, home) in final_index:
        return final_index[(away, home)]
    team = norm_team(item.get("winnerAbbr") or item.get("team"))
    hits = [row for row in final_rows if team and team in (row.away_team, row.home_team)]
    if len(hits) == 1:
        return hits[0]
    return None


def _projection_index(scatter, final_keys):
    index = {}
    for key, game in ((scatter or {}).get("games") or {}).items():
        if key not in final_keys:
            continue
        for player in game.get("players") or []:
            name = name_key(player.get("n"))
            team = norm_team(player.get("t"))
            for stat, triple in (player.get("s") or {}).items():
                if not triple or len(triple) < 2 or triple[1] is None:
                    continue
                index[(name, team, stat)] = float(triple[1])
    return index


def _tier_index(td_board):
    found = {}
    games = td_board.get("games") if isinstance(td_board, dict) else None
    if isinstance(games, dict):
        game_list = list(games.values())
    else:
        game_list = games or []
    for game in game_list:
        for side in game.get("sides") or []:
            for row in side.get("rows") or []:
                for tier, picks in (
                    ("confident", [row.get("confident")] if row.get("confident") else []),
                    ("relativelySafe", [row.get("relativelySafe")] if row.get("relativelySafe") else []),
                    ("upside", [pick for pick in (row.get("upside") or []) if pick and pick.get("prop") == "Anytime TD"]),
                ):
                    for pick in picks:
                        if not pick or pick.get("prop") not in (None, "Anytime TD"):
                            continue
                        key = (name_key(pick.get("player")), norm_team(pick.get("team")))
                        found.setdefault(key, (tier, float(pick.get("modelProb") or 0)))
    return found


def _actual_stat(act, stat):
    if act is None:
        return None
    if stat == "td":
        return float(getattr(act, "rushing_tds", 0) or 0) + float(getattr(act, "receiving_tds", 0) or 0)
    column = {"passYds": "passing_yards", "rushYds": "rushing_yards", "recYds": "receiving_yards", "rec": "receptions"}.get(stat)
    if column is None:
        return None
    return float(getattr(act, column, 0) or 0)


def _volume_bucket():
    return {"n": 0, "sumPred": 0.0, "sumActual": 0.0, "wins": 0, "losses": 0, "pushes": 0}


def _hit_bucket():
    return {"n": 0, "hits": 0, "sumPred": 0.0, "wins": 0, "losses": 0, "pushes": 0}


def _mark(bucket, result):
    if result == "Win":
        bucket["wins"] += 1
    elif result == "Loss":
        bucket["losses"] += 1
    elif result == "Push":
        bucket["pushes"] += 1


def _add_ratio(bucket, pred, observed):
    if pred is None or pred <= 0 or observed is None:
        return
    bucket["n"] += 1
    bucket["sumPred"] += float(pred)
    bucket["sumActual"] += float(observed)


def _add_hit(bucket, prob, hit):
    if prob is None or prob <= 0 or hit is None:
        return
    bucket["n"] += 1
    bucket["hits"] += 1 if hit else 0
    bucket["sumPred"] += float(prob)
    bucket["wins" if hit else "losses"] += 1


def _band_for(prob):
    for lo, hi in _PICK_BANDS:
        if lo <= float(prob) < hi:
            return lo, min(hi, 1.0)
    return None


def _rate(wins, losses):
    graded = (wins or 0) + (losses or 0)
    if not graded:
        return None
    return round_num((wins or 0) / graded, 3)


def _audit_volume(bucket):
    wins, losses, pushes = bucket.get("wins") or 0, bucket.get("losses") or 0, bucket.get("pushes") or 0
    ratio = round_num(bucket["sumActual"] / bucket["sumPred"], 3) if bucket.get("sumPred") else None
    return {
        "n": wins + losses + pushes,
        "wins": wins,
        "losses": losses,
        "pushes": pushes,
        "hitRate": _rate(wins, losses),
        "ratio": ratio,
        "sample": bucket.get("n") or 0,
    }


def _audit_hits(bucket):
    wins, losses = bucket.get("wins") or 0, bucket.get("losses") or 0
    ratio = round_num((bucket.get("hits") or 0) / bucket["sumPred"], 3) if bucket.get("sumPred") else None
    return {
        "n": bucket.get("n") or 0,
        "hits": bucket.get("hits") or 0,
        "wins": wins,
        "losses": losses,
        "hitRate": _rate(wins, losses),
        "ratio": ratio,
    }


def empty_pick_audit():
    return {
        "n": 0,
        "wins": 0,
        "losses": 0,
        "pushes": 0,
        "hitRate": None,
        "byKey": {},
        "tiers": {},
        "bands": [],
        "winners": {"n": 0, "wins": 0, "losses": 0, "pushes": 0, "hitRate": None},
        "line": None,
    }


def pick_feedback(audit, pick_rollup=None):
    """One sentence for the accuracy note. None when nothing was graded and nothing is carried."""
    audit = audit or {}
    wins = audit.get("wins") or 0
    losses = audit.get("losses") or 0
    graded = wins + losses
    winners = audit.get("winners") or {}
    winner_graded = (winners.get("wins") or 0) + (winners.get("losses") or 0)
    bits = []
    for key, item in sorted((audit.get("byKey") or {}).items()):
        decided = (item.get("wins") or 0) + (item.get("losses") or 0)
        if decided:
            bits.append(f"{key} {item.get('wins') or 0}/{decided}")
    running = sum((item.get("n") or 0) for item in ((pick_rollup or {}).get("byStat") or {}).values())
    if not graded and not winner_graded:
        if running:
            return (
                f"Pick feedback: no new graded picks this week. "
                f"The running sample of {running} still adjusts the scales, inside 10%."
            )
        return None
    sentences = []
    if graded:
        rate = round(100 * wins / graded)
        detail = f" ({', '.join(bits)})" if bits else ""
        sentences.append(
            f"Pick feedback: {wins} of {graded} graded props hit ({rate}%){detail}. "
            "That sample is blended into next week's scales and stays inside 10%."
        )
    if winner_graded:
        sentences.append(
            f"Saved winners went {winners.get('wins') or 0}–{winners.get('losses') or 0}. "
            "Winner picks are recorded and do not move projection scales."
        )
    return " ".join(sentences)


def grade_tracked_picks(picks, actual_map, finals, scatter, td_board, season, week):
    """Grade stored props against nflverse for final games. Winner cards are counted, not scaled."""
    audit = empty_pick_audit()
    fresh = empty_pick_rollup()
    if isinstance(picks, list):
        picks = {"props": picks}
    if not isinstance(picks, dict) or not picks:
        return {"rollup": fresh, "audit": audit}
    final_rows = list(finals.itertuples(index=False))
    final_index = {(row.away_team, row.home_team): row for row in final_rows}
    final_teams = {team for row in final_rows for team in (row.away_team, row.home_team)}
    final_keys = {f"{row.away_team}-{row.home_team}" for row in final_rows}
    projections = _projection_index(scatter, final_keys)
    tiers_of = _tier_index(td_board)
    by_stat = {}
    tier_buckets = {}
    band_buckets = {}
    for item in picks.get("props") or []:
        if not isinstance(item, dict):
            continue
        item_season = _pick_season(item)
        if item_season is not None and item_season != season:
            continue
        if _pick_week(item) != week:
            continue
        pos = _pick_pos(item)
        stat = _pick_stat(item)
        side = _pick_side(item)
        team = norm_team(item.get("team"))
        line = _finite(item.get("line"))
        if pos is None or stat is None or side is None or team not in final_teams or line is None:
            continue
        name = name_key(item.get("player") or item.get("name"))
        actual = _actual_stat(actual_map.get((name, team)), stat)
        result = _grade_line(actual, line, side) or _stored_result(item.get("result"))
        if result not in {"Win", "Loss", "Push"}:
            continue
        bucket = by_stat.setdefault(f"{pos}:{stat}", _volume_bucket())
        _mark(bucket, result)
        pred = projections.get((name, team, stat))
        if item.get("projection") is not None and pred is None:
            pred = _finite(item.get("projection"))
        observed = actual
        if observed is None and pred is not None:
            observed = _pseudo_actual(result, side, line, pred)
        _add_ratio(bucket, pred, observed)
        if stat != "td":
            continue
        tier = item.get("tier")
        prob = _finite(item.get("modelProb"))
        found = tiers_of.get((name, team))
        if found:
            tier = tier or found[0]
            if prob is None:
                prob = found[1]
        hit = None
        if actual is not None:
            hit = 1 if actual >= 1 else 0
        elif result == "Win":
            hit = 1
        elif result == "Loss":
            hit = 0
        if tier in _PICK_TIERS:
            _add_hit(tier_buckets.setdefault(tier, _hit_bucket()), prob, hit)
        band = _band_for(prob) if prob is not None else None
        if band:
            lo, hi = band
            slot = band_buckets.setdefault(lo, {**_hit_bucket(), "lo": lo, "hi": hi})
            _add_hit(slot, prob, hit)
    winners = _volume_bucket()
    seen_games = set()
    for source in ("board", "moneylines"):
        for item in picks.get(source) or []:
            if not isinstance(item, dict):
                continue
            item_season = _pick_season(item)
            if item_season is not None and item_season != season:
                continue
            if _pick_week(item) != week:
                continue
            game = _locate_final(item, final_index, final_rows)
            if game is None:
                continue
            game_key = f"{game.away_team}-{game.home_team}"
            if game_key in seen_games:
                continue
            if item.get("tie"):
                _mark(winners, "Push")
                seen_games.add(game_key)
                continue
            picked = norm_team(item.get("winnerAbbr") or item.get("team"))
            if not picked:
                continue
            away_score = float(game.away_score)
            home_score = float(game.home_score)
            if away_score == home_score:
                result = "Push"
            else:
                winner = game.away_team if away_score > home_score else game.home_team
                result = "Win" if winner == picked else "Loss"
            _mark(winners, result)
            seen_games.add(game_key)
    if by_stat or tier_buckets or band_buckets or winners["wins"] or winners["losses"] or winners["pushes"]:
        fresh = {
            "weeks": [week],
            "byStat": by_stat,
            "tiers": tier_buckets,
            "bands": [band_buckets[lo] for lo in sorted(band_buckets)],
        }
    audit = {
        "n": sum((item["wins"] + item["losses"] + item["pushes"]) for item in by_stat.values()),
        "wins": sum(item["wins"] for item in by_stat.values()),
        "losses": sum(item["losses"] for item in by_stat.values()),
        "pushes": sum(item["pushes"] for item in by_stat.values()),
        "hitRate": _rate(sum(item["wins"] for item in by_stat.values()), sum(item["losses"] for item in by_stat.values())),
        "byKey": {key: _audit_volume(item) for key, item in sorted(by_stat.items())},
        "tiers": {name: _audit_hits(item) for name, item in sorted(tier_buckets.items())},
        "bands": [
            {**_audit_hits(band_buckets[lo]), "lo": band_buckets[lo]["lo"], "hi": band_buckets[lo]["hi"]}
            for lo in sorted(band_buckets)
        ],
        "winners": {
            "n": winners["wins"] + winners["losses"] + winners["pushes"],
            "wins": winners["wins"],
            "losses": winners["losses"],
            "pushes": winners["pushes"],
            "hitRate": _rate(winners["wins"], winners["losses"]),
        },
        "line": None,
    }
    return {"rollup": fresh, "audit": audit}


def score_week(scatter, td_board, coverage, td_coverage, wr_rows, stats, schedule, season, week, partial_prior=40, prior_rollup=None, picks=None, prior_pick_rollup=None, features=None):
    """Compare published projections to actuals for final games. Does not invent missing actuals.

    Tracked props, when present, are graded against those actuals and pooled into the same scales.
    `_feature_block` records each feature signal beside those actuals. It does not
    change scales, lines, or hit probabilities. A missing feature table leaves the
    signals empty and the rest of the grade as it was.
    """
    stats, schedule, _ = _season_slice(stats, schedule, None, season)
    stats, schedule, _ = prepare(stats, schedule, None)
    finals = schedule[(schedule["week"] == week) & schedule["final"]]
    final_keys = {f"{row.away_team}-{row.home_team}" for row in finals.itertuples(index=False)}
    actual = stats[stats["week"] == week]
    actual_map = {}
    for row in actual.itertuples(index=False):
        actual_map[(name_key(row.player_display_name), row.team)] = row
    slot_of = {}
    for row in wr_rows or []:
        team = row.get("team") or ""
        slot_of[(name_key(row.get("name")), team)] = row.get("slot")
    rows = []
    games = (scatter or {}).get("games") or {}
    for key, game in games.items():
        if key not in final_keys:
            continue
        for player in game.get("players") or []:
            act = actual_map.get((name_key(player.get("n")), player.get("t")))
            if act is None:
                continue
            actual_td = float(getattr(act, "rushing_tds", 0) or 0) + float(getattr(act, "receiving_tds", 0) or 0)
            actuals = {
                "passYds": float(getattr(act, "passing_yards", 0) or 0),
                "rushYds": float(getattr(act, "rushing_yards", 0) or 0),
                "recYds": float(getattr(act, "receiving_yards", 0) or 0),
                "rec": float(getattr(act, "receptions", 0) or 0),
                "td": actual_td,
            }
            full_team = TEAM_NAMES.get(player.get("t"), "")
            slot = slot_of.get((name_key(player.get("n")), full_team))
            for stat, triple in (player.get("s") or {}).items():
                if stat not in actuals or not triple or triple[1] is None:
                    continue
                pred = float(triple[1])
                rows.append({
                    "pos": player.get("p"), "stat": stat, "pred": pred, "actual": actuals[stat],
                    "slot": slot, "name": player.get("n"), "team": player.get("t"), "game": key,
                })
    by_stat = _group_error(rows)
    td_rows = [row for row in rows if row["stat"] == "td"]
    poisson = _poisson_block(td_rows)
    tiers = _tier_block(td_board, final_keys, actual_map)
    slots = _slot_block(td_rows)
    coverage_block = _coverage_block(td_rows, coverage, td_coverage, final_keys)
    prior = partial_prior if len(final_keys) < _slate_count(schedule, season, week) else 20
    fresh = _fresh_rollup(rows, tiers, poisson, week)
    rollup = add_rollups(prior_rollup, fresh)
    graded = grade_tracked_picks(picks, actual_map, finals, scatter, td_board, season, week)
    pick_rollup = add_pick_rollups(prior_pick_rollup, graded["rollup"])
    adjustments = scales_from_rollup(rollup, prior, coverage_block["damp"], pick_rollup)
    partial = len(final_keys) < _slate_count(schedule, season, week)
    lines = _lines(week, len(final_keys), _slate_count(schedule, season, week), by_stat, poisson, tiers, slots, coverage_block, adjustments, partial)
    if rollup.get("weeks") and len(rollup["weeks"]) < 3:
        lines.append(
            "Tier and probability-band scales use a small finished sample so far, including the Week 12 games. "
            "They stay inside 10% and carry forward when the next week is scored."
        )
    audit = graded["audit"]
    audit["line"] = pick_feedback(audit, pick_rollup)
    from nflboard.feature_grade import grade_rows

    feature_block = grade_rows(rows, features, season=season, week=week)
    return {
        "season": season,
        "week": week,
        "partial": partial,
        "gamesScored": len(final_keys),
        "gamesOnSlate": _slate_count(schedule, season, week),
        "matchedPlayers": len({(row["name"], row["team"], row["game"]) for row in rows}),
        "byStat": {f"{pos}:{stat}": item for (pos, stat), item in sorted(by_stat.items())},
        "touchdowns": {"anytime": poisson, "byTier": tiers, "bySlot": slots},
        "coverage": coverage_block,
        "adjustments": adjustments,
        "rollup": rollup,
        "picks": audit,
        "pickRollup": pick_rollup,
        "lines": lines,
        "_feature_block": feature_block,
        "note": (
            "Scored only where a final score and a player stat row both exist. "
            "The rollup adds this week to every earlier calibration. "
            "Scales shrink toward 1 and are clipped to 0.90–1.10. They feed the next week, not this one."
        ),
    }


def _fresh_rollup(rows, tiers, poisson, week):
    by_stat = {}
    for row in rows:
        key = f"{row['pos']}:{row['stat']}"
        bucket = by_stat.setdefault(key, {"n": 0, "sumPred": 0.0, "sumActual": 0.0, "sumAbs": 0.0})
        bucket["n"] += 1
        bucket["sumPred"] += float(row["pred"])
        bucket["sumActual"] += float(row["actual"])
        bucket["sumAbs"] += abs(float(row["actual"]) - float(row["pred"]))
    tier_roll = {}
    for name, item in (tiers or {}).items():
        n = int(item.get("n") or 0)
        predicted = item.get("predicted")
        tier_roll[name] = {
            "n": n,
            "hits": int(item.get("hits") or 0),
            "sumPred": float(predicted) * n if predicted is not None and n else 0.0,
        }
    bands = []
    for band in poisson.get("bins") or []:
        n = int(band.get("n") or 0)
        bands.append({
            "lo": band["lo"], "hi": band["hi"], "n": n,
            "hits": int(band.get("hits") if band.get("hits") is not None else round((band.get("actual") or 0) * n)),
            "sumPred": float(band["sumPred"]) if band.get("sumPred") is not None else float(band.get("predicted") or 0) * n,
        })
    return {"weeks": [week], "byStat": by_stat, "tiers": tier_roll, "bands": bands}


def add_rollups(prior, fresh):
    if not prior:
        return fresh
    if not fresh:
        return prior
    by_stat = {}
    for source in (prior.get("byStat") or {}, fresh.get("byStat") or {}):
        for key, item in source.items():
            bucket = by_stat.setdefault(key, {"n": 0, "sumPred": 0.0, "sumActual": 0.0, "sumAbs": 0.0})
            for field in bucket:
                bucket[field] += item.get(field) or 0
    tiers = {}
    names = set((prior.get("tiers") or {}) | (fresh.get("tiers") or {}))
    for name in names:
        left = (prior.get("tiers") or {}).get(name) or {}
        right = (fresh.get("tiers") or {}).get(name) or {}
        tiers[name] = {
            "n": (left.get("n") or 0) + (right.get("n") or 0),
            "hits": (left.get("hits") or 0) + (right.get("hits") or 0),
            "sumPred": (left.get("sumPred") or 0) + (right.get("sumPred") or 0),
        }
    bands = []
    for lo, hi in ((0, 0.2), (0.2, 0.4), (0.4, 0.6), (0.6, 1.01)):
        left = next((band for band in prior.get("bands") or [] if band.get("lo") == lo), {})
        right = next((band for band in fresh.get("bands") or [] if band.get("lo") == lo), {})
        n = (left.get("n") or 0) + (right.get("n") or 0)
        if not n:
            continue
        bands.append({
            "lo": lo, "hi": min(hi, 1), "n": n,
            "hits": (left.get("hits") or 0) + (right.get("hits") or 0),
            "sumPred": (left.get("sumPred") or 0) + (right.get("sumPred") or 0),
        })
    weeks = list(prior.get("weeks") or []) + [week for week in fresh.get("weeks") or [] if week not in (prior.get("weeks") or [])]
    return {"weeks": weeks, "byStat": by_stat, "tiers": tiers, "bands": bands}


def scales_from_rollup(rollup, prior, coverage_damp, pick_rollup=None):
    pick_by = (pick_rollup or {}).get("byStat") or {}
    pick_tiers = (pick_rollup or {}).get("tiers") or {}
    pick_bands = (pick_rollup or {}).get("bands") or []
    adjustments = {"projection": {}, "tdLambda": {}, "tiers": {}, "bands": [], "coverageDamp": coverage_damp}
    seen = set()
    for key, item in (rollup.get("byStat") or {}).items():
        seen.add(key)
        pos, stat = key.split(":", 1)
        scale = round_num(_blended(item, pick_by.get(key), prior, "volume"), 3)
        if stat == "td":
            adjustments["tdLambda"][pos] = scale
            continue
        adjustments["projection"].setdefault(pos, {})[stat] = scale
    for key, item in pick_by.items():
        if key in seen or not (item.get("n") or 0) or not (item.get("sumPred") or 0):
            continue
        pos, stat = key.split(":", 1)
        scale = round_num(_blended(None, item, prior, "volume"), 3)
        if stat == "td":
            adjustments["tdLambda"][pos] = scale
        else:
            adjustments["projection"].setdefault(pos, {})[stat] = scale
    for pos in POSITIONS:
        adjustments["tdLambda"].setdefault(pos, 1.0)
    seen_tiers = set()
    for name, item in (rollup.get("tiers") or {}).items():
        seen_tiers.add(name)
        adjustments["tiers"][name] = round_num(_blended(item, pick_tiers.get(name), max(prior, 30), "hits"), 3)
    for name, item in pick_tiers.items():
        if name in seen_tiers or name not in _PICK_TIERS:
            continue
        if not (item.get("n") or 0) or not (item.get("sumPred") or 0):
            continue
        adjustments["tiers"][name] = round_num(_blended(None, item, max(prior, 30), "hits"), 3)
    seen_bands = set()
    for band in rollup.get("bands") or []:
        seen_bands.add(band.get("lo"))
        pick_band = next((item for item in pick_bands if item.get("lo") == band.get("lo")), None)
        adjustments["bands"].append({
            "lo": band["lo"], "hi": band["hi"],
            "scale": round_num(_blended(band, pick_band, max(prior, 30), "hits"), 3),
        })
    for band in pick_bands:
        if band.get("lo") in seen_bands or not (band.get("n") or 0) or not (band.get("sumPred") or 0):
            continue
        adjustments["bands"].append({
            "lo": band["lo"], "hi": band["hi"],
            "scale": round_num(_blended(None, band, max(prior, 30), "hits"), 3),
        })
    return adjustments


def _slate_count(schedule, season, week):
    rows = schedule[schedule["week"] == week] if "week" in schedule.columns else schedule
    return int(len(rows))


def _group_error(rows):
    grouped = {}
    for row in rows:
        if row["stat"] == "td":
            continue
        key = (row["pos"], row["stat"])
        grouped.setdefault(key, []).append(row)
    out = {}
    for key, items in grouped.items():
        err = [item["actual"] - item["pred"] for item in items]
        out[key] = {
            "n": len(items),
            "mae": round_num(sum(abs(v) for v in err) / len(err), 2),
            "bias": round_num(sum(err) / len(err), 2),
            "meanPred": round_num(sum(item["pred"] for item in items) / len(items), 2),
            "meanActual": round_num(sum(item["actual"] for item in items) / len(items), 2),
            "clearedProjection": round_num(sum(1 for item in items if item["actual"] >= item["pred"]) / len(items), 3),
        }
    return out


def _poisson_block(td_rows):
    if not td_rows:
        return {"n": 0, "predictedRate": None, "actualRate": None, "brier": None, "bins": []}
    pairs = []
    for row in td_rows:
        prob = poisson_at_least(max(0.0, row["pred"]), 1)
        hit = 1 if row["actual"] >= 1 else 0
        pairs.append((prob, hit))
    brier = sum((prob - hit) ** 2 for prob, hit in pairs) / len(pairs)
    bins = []
    for lo, hi in ((0, 0.2), (0.2, 0.4), (0.4, 0.6), (0.6, 1.01)):
        group = [(prob, hit) for prob, hit in pairs if lo <= prob < hi]
        if not group:
            continue
        bins.append({
            "lo": lo, "hi": min(hi, 1), "n": len(group),
            "hits": int(sum(hit for _, hit in group)),
            "sumPred": float(sum(prob for prob, _ in group)),
            "predicted": round_num(sum(prob for prob, _ in group) / len(group), 3),
            "actual": round_num(sum(hit for _, hit in group) / len(group), 3),
        })
    return {
        "n": len(pairs),
        "predictedRate": round_num(sum(prob for prob, _ in pairs) / len(pairs), 3),
        "actualRate": round_num(sum(hit for _, hit in pairs) / len(pairs), 3),
        "brier": round_num(brier, 4),
        "bins": bins,
    }


def _tier_block(td_board, final_keys, actual_map):
    counts = {name: {"n": 0, "hits": 0, "predicted": 0.0} for name in ("confident", "relativelySafe", "upside")}
    games = td_board.get("games") if isinstance(td_board, dict) else None
    if isinstance(games, dict):
        game_list = [{"key": key.replace("-", "@"), **value} for key, value in games.items()]
    else:
        game_list = games or []
    for game in game_list:
        key = str(game.get("key") or "").replace("@", "-")
        if key not in final_keys:
            continue
        for side in game.get("sides") or []:
            for row in side.get("rows") or []:
                for tier, picks in (
                    ("confident", [row.get("confident")] if row.get("confident") else []),
                    ("relativelySafe", [row.get("relativelySafe")] if row.get("relativelySafe") else []),
                    ("upside", [pick for pick in (row.get("upside") or []) if pick and pick.get("prop") == "Anytime TD"]),
                ):
                    for pick in picks:
                        if not pick or pick.get("prop") not in (None, "Anytime TD"):
                            continue
                        act = actual_map.get((name_key(pick.get("player")), pick.get("team")))
                        if act is None:
                            continue
                        tds = float(getattr(act, "rushing_tds", 0) or 0) + float(getattr(act, "receiving_tds", 0) or 0)
                        counts[tier]["n"] += 1
                        counts[tier]["hits"] += 1 if tds >= 1 else 0
                        counts[tier]["predicted"] += float(pick.get("modelProb") or 0)
    for item in counts.values():
        item["predicted"] = round_num(item["predicted"] / item["n"], 3) if item["n"] else None
    return counts


def _slot_block(td_rows):
    groups = {"slot": [], "boundary": [], "unknown": []}
    for row in td_rows:
        if row["pos"] != "WR":
            continue
        slot = row["slot"]
        key = "unknown" if slot is None else "slot" if slot else "boundary"
        groups[key].append(row)
    out = {}
    for key, items in groups.items():
        if not items:
            out[key] = {"n": 0, "hits": 0, "predicted": None}
            continue
        hits = sum(1 for row in items if row["actual"] >= 1)
        pred = sum(poisson_at_least(max(0.0, row["pred"]), 1) for row in items) / len(items)
        out[key] = {"n": len(items), "hits": hits, "predicted": round_num(pred, 3)}
    return out


def _man_share(mix):
    if not mix:
        return None
    return sum(float(mix.get(key) or 0) for key in ("COVER_0", "COVER_1", "2_MAN"))


def _coverage_block(td_rows, coverage, td_coverage, final_keys):
    players = (td_coverage or {}).get("players") or {}
    games = (coverage or {}).get("games") or {}
    league_shares = []
    for game in games.values():
        for offense in (game.get("offenses") or {}).values():
            share = _man_share(offense.get("mix"))
            if share is not None:
                league_shares.append(share)
    league = sum(league_shares) / len(league_shares) if league_shares else None
    base_brier, adj_brier, n = 0.0, 0.0, 0
    if league is None or not players:
        return {"compared": 0, "brierBase": None, "brierAdjusted": None, "helped": None, "damp": 1}
    for row in td_rows:
        if row["game"] not in final_keys or row["pos"] == "QB":
            continue
        sample = players.get(f"{name_key(row['name'])}|{row['pos']}")
        mix = (((games.get(row["game"]) or {}).get("offenses") or {}).get(row["team"]) or {}).get("mix")
        man = _man_share(mix)
        if not sample or man is None:
            continue
        lam = max(0.0, row["pred"])
        base = poisson_at_least(lam, 1)
        m_adj = _coverage_madj(sample, man, 1 - man, league, 1 - league, row["pos"], mix_note=(((games.get(row["game"]) or {}).get("offenses") or {}).get(row["team"]) or {}).get("mixNote"))
        adjusted = poisson_at_least(lam * m_adj, 1)
        hit = 1 if row["actual"] >= 1 else 0
        base_brier += (base - hit) ** 2
        adj_brier += (adjusted - hit) ** 2
        n += 1
    if n < 12:
        return {"compared": n, "brierBase": round_num(base_brier / n, 4) if n else None, "brierAdjusted": round_num(adj_brier / n, 4) if n else None, "helped": None, "damp": 1}
    base_mean = base_brier / n
    adj_mean = adj_brier / n
    helped = adj_mean < base_mean
    if base_mean <= 0 or helped:
        damp = 1.0
    else:
        worse = (adj_mean - base_mean) / base_mean
        damp = max(0.5, min(1.0, 1 - worse))
    return {
        "compared": n,
        "brierBase": round_num(base_mean, 4),
        "brierAdjusted": round_num(adj_mean, 4),
        "helped": helped,
        "damp": round_num(damp, 3),
    }


def _coverage_madj(sample, man_def, zone_def, man_lg, zone_lg, position, mix_note=None):
    idx_man = float(sample.get("idxMan") or 1)
    idx_zone = float(sample.get("idxZone") or 1)
    denom = man_lg * idx_man + zone_lg * idx_zone
    m_raw = 1 if denom == 0 else (man_def * idx_man + zone_def * idx_zone) / denom
    m = m_raw
    if position == "RB":
        rec = float(sample.get("recTd2025") or 0)
        rush = float(sample.get("rushTd2025") or 0)
        share = (rec + 0.5) / (rec + rush + 2.5)
        m = 1 + share * (m_raw - 1)
    deviation = 0.5 * (m - 1)
    if mix_note == "clipped":
        deviation *= 0.5
    return min(1.1, max(0.9, 1 + deviation))


def _lines(week, scored, slate, by_stat, poisson, tiers, slots, coverage, adjustments, partial):
    state = f"{scored} of {slate} games final" if partial else f"{scored} games"
    lines = [f"Week {week} check ({state})."]
    if poisson.get("n"):
        lines.append(
            f"Anytime chance from expected touchdowns: predicted {poisson['predictedRate']:.0%} "
            f"versus actual {poisson['actualRate']:.0%} on {poisson['n']} players (Brier {poisson['brier']})."
        )
    tier_bits = []
    for name, label in (("confident", "confident"), ("relativelySafe", "relatively safe"), ("upside", "upside")):
        item = tiers.get(name) or {}
        if item.get("n"):
            tier_bits.append(f"{label} {item['hits']}/{item['n']}")
    if tier_bits:
        lines.append("Touchdown-board tiers that scored: " + ", ".join(tier_bits) + ".")
    slot_bits = []
    for key, label in (("slot", "slot"), ("boundary", "boundary"), ("unknown", "slot unknown")):
        item = (slots or {}).get(key) or {}
        if item.get("n"):
            slot_bits.append(f"{label} {item['hits']}/{item['n']}")
    if slot_bits:
        lines.append("Receiver touchdowns by listed slot: " + ", ".join(slot_bits) + ".")
    for stat, label in (("recYds", "Receiving yards"), ("rec", "Receptions"), ("rushYds", "Rushing yards"), ("passYds", "Passing yards")):
        pieces = []
        for pos in POSITIONS:
            item = by_stat.get((pos, stat))
            if item and item["n"] >= 8:
                pieces.append(f"{pos} bias {item['bias']:+.1f} (n={item['n']})")
        if pieces:
            lines.append(f"{label}: " + "; ".join(pieces) + ". Bias is actual minus projection.")
    if poisson.get("bins"):
        bits = [f"{int(b['lo']*100)}–{int(b['hi']*100)}% predicted {b['predicted']:.0%} actual {b['actual']:.0%} (n={b['n']})" for b in poisson["bins"]]
        lines.append("Poisson bins: " + "; ".join(bits) + ".")
    if coverage.get("compared"):
        if coverage.get("brierBase") is None:
            lines.append("Coverage multiplier was not compared.")
        else:
            lines.append(
                f"Coverage multiplier Brier {coverage['brierAdjusted']} versus {coverage['brierBase']} without it "
                f"on {coverage['compared']} players."
            )
    scales = []
    for pos, stats in (adjustments.get("projection") or {}).items():
        for stat, value in stats.items():
            if value and abs(value - 1) >= 0.005:
                scales.append(f"{pos} {stat} ×{value:.2f}")
    for pos, value in (adjustments.get("tdLambda") or {}).items():
        if value and abs(value - 1) >= 0.005:
            scales.append(f"{pos} TDs ×{value:.2f}")
    if scales:
        lines.append("Next week uses bounded scales: " + ", ".join(scales) + ".")
    else:
        lines.append("Next week's scales stay at 1.00. The sample is shrunk toward no change and clipped within 10%.")
    damp = (adjustments.get("coverageDamp") or 1)
    if damp < 0.999:
        lines.append(f"Coverage adjustments on the next week are damped to {damp:.2f} of the usual move.")
    return lines


def select_weeks(schedule: pd.DataFrame, season: int, today: datetime | None = None) -> dict:
    """Tuesday builds the upcoming week. Thursday and Sunday refresh the open week and the next one."""
    today = today.astimezone(ET) if today else datetime.now(ET)
    rows = schedule[(schedule["season"] == season) & (schedule["game_type"] == "REG")].copy()
    rows["final"] = rows["away_score"].notna() & rows["home_score"].notna()
    weeks = sorted(int(w) for w in rows["week"].unique())
    incomplete = [week for week in weeks if not bool(rows.loc[rows["week"] == week, "final"].all())]
    current = incomplete[0] if incomplete else (weeks[-1] if weeks else None)
    if current is None:
        raise SystemExit(f"No {season} regular-season schedule in the nflverse games file.")
    nxt = current + 1 if (current + 1) in weeks else None
    weekday = today.weekday()  # Monday is 0
    if weekday == 1:
        targets = [current]
    else:
        targets = [current] + ([nxt] if nxt else [])
    previous = current - 1
    rescore = [previous] if previous in weeks else []
    return {"current": current, "next": nxt, "targets": targets, "rescore": rescore, "weekday": today.strftime("%A")}
