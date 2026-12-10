"""Starting quarterback overrides. Rates come from nflverse, never a guessed line."""
from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FILE = ROOT / "overrides" / "qb_starters.json"
DASHBOARD_FILE = ROOT.parent / "dashboard" / "src" / "data" / "qb-starters.json"


def load_starters(path: Path | None = None) -> dict:
    file = path or FILE
    if not file.exists():
        return {}
    return json.loads(file.read_text())


def starter_for(season: int, week: int, team: str, path: Path | None = None) -> dict | None:
    """The latest override for this team at or before `week`. A later week replaces it.

    An explicit null clears an earlier override, matching the dashboard loader.
    """
    chosen = None
    chosen_week = -1
    for key, teams in (load_starters(path).get("weeks") or {}).items():
        try:
            number = int(key)
        except (TypeError, ValueError):
            continue
        if number > int(week) or number < chosen_week:
            continue
        if not isinstance(teams, dict) or team not in teams:
            continue
        spec = teams.get(team)
        # An explicit null in a later week clears an earlier override, matching the dashboard.
        if spec is None:
            chosen = None
            chosen_week = number
            continue
        if spec.get("season") not in (None, season):
            continue
        chosen = spec
        chosen_week = number
    return chosen


def _pass_attempts(player: dict) -> float:
    avg = player.get("avg") or {}
    return float(avg.get("attempts") or 0) * int(player.get("games") or 0)


def starting_quarterbacks(players, season: int, week: int, path: Path | None = None, unavailable=None) -> dict[str, str]:
    """Team -> quarterback who stays on a game-day board.

    A qb-starters.json entry names the starter and beats season volume.
    With no entry, the available quarterback with the most pass attempts stays.
    An injured-reserve leader does not take the job and then get removed.
    """
    from nflboard.logic import _unavailable_reason

    def available(team: str, player: dict) -> bool:
        return _unavailable_reason(unavailable, team, player.get("name"), player.get("espnId")) is None

    by_team: dict[str, list] = {}
    for player in players:
        if player.get("pos") == "QB" and player.get("team"):
            by_team.setdefault(player["team"], []).append(player)
    chosen: dict[str, str] = {}
    for team, quarterbacks in by_team.items():
        spec = starter_for(season, week, team, path)
        if spec and spec.get("qb") and available(team, {"name": spec["qb"]}):
            chosen[team] = spec["qb"]
            continue
        eligible = [qb for qb in quarterbacks if available(team, qb)]
        if len(quarterbacks) < 2 or not eligible:
            continue
        if len(eligible) == 1:
            chosen[team] = eligible[0]["name"]
            continue
        starter = max(eligible, key=lambda qb: (_pass_attempts(qb), int(qb.get("games") or 0), qb.get("name") or ""))
        chosen[team] = starter["name"]
    return chosen


def passing_scale(efficiency: float, starter_weight: float | None) -> float:
    """Haircut only the share of the sample the listed starter still owns.

    The efficiency ratio is backup production versus the quarterback who is out.
    Games the backup already started are already in the weighted sample. Multiplying
    those games by the ratio again is why a full-sample scale comes out as the raw
    ratio (Baltimore 0.575, New England 0.671). `starter_weight` is the half-life
    share of games that quarterback started, from 0 to 1. None means the game log
    was not available, so the raw ratio is kept.
    """
    ratio = float(efficiency)
    if starter_weight is None:
        return ratio
    share = min(1.0, max(0.0, float(starter_weight)))
    return 1.0 - share * (1.0 - ratio)


def starter_weight_share(weeks: list[int], starter_weeks: set[int] | None, half_life: float = 3.0) -> float | None:
    """Recency weight of `weeks` that the listed starter played, over the whole sample.

    The latest game weighs 1. A game `half_life` appearances earlier weighs half.
    Same decay as the dashboard `weighted` helper. An unknown starter log is None.
    """
    if starter_weeks is None:
        return None
    ordered = [int(week) for week in weeks]
    if not ordered or half_life <= 0:
        return None
    weights = [2 ** (-(len(ordered) - 1 - index) / half_life) for index in range(len(ordered))]
    total = sum(weights)
    if total <= 0:
        return None
    owned = sum(weight for week, weight in zip(ordered, weights) if week in starter_weeks)
    return owned / total


def primary_passer_weeks(stats, team: str, name: str | None) -> set[int] | None:
    """Weeks `name` was this team's primary passer. None when he has no attempts on the frame.

    None keeps the raw efficiency. An empty set means he is on the frame and never
    led a game, so the sample is already the backup's.
    """
    if stats is None or not name or getattr(stats, "empty", True):
        return None
    from nflboard.logic import name_key

    needed = {"team", "week", "attempts", "player_display_name"}
    if not needed.issubset(set(getattr(stats, "columns", []))):
        return None
    block = stats[stats["team"] == team]
    if "pos" in block.columns:
        block = block[block["pos"] == "QB"]
    attempts = block["attempts"].fillna(0) if len(block) else block
    block = block[attempts > 0] if len(block) else block
    if block.empty:
        return None
    target = name_key(name)
    names = block["player_display_name"].map(name_key)
    if not (names == target).any():
        return None
    weeks: set[int] = set()
    keyed = block.assign(_name=names)
    for week, group in keyed.groupby("week"):
        totals = group.groupby("_name")["attempts"].sum()
        if float(totals.max() or 0) <= 0:
            continue
        if target in set(totals[totals == totals.max()].index):
            weeks.add(int(week))
    return weeks


def scale_projection(player: dict, projected: dict, spec: dict, starter_weeks: set[int] | None = None) -> dict:
    """Replace the listed starter's pass yards and scale catchers. Other quarterbacks stay."""
    if not spec or player.get("team") != spec.get("team"):
        return projected
    updated = {key: list(value) if isinstance(value, list) else value for key, value in projected.items()}
    share = starter_weight_share(player.get("weeks") or [], starter_weeks)
    ratio = passing_scale(float(spec["efficiency"]), share)
    if player.get("pos") == "QB" and player.get("name") == spec.get("qb"):
        if spec.get("passYdsBeforeDefense") is None and spec.get("passYds") is None:
            return updated
        base = float(spec["passYdsBeforeDefense"])
        triple = updated.get("passYds") or [None, None, None]
        factor = triple[2] if len(triple) > 2 and triple[2] is not None else spec.get("defenseFactor")
        yards = round(base * float(factor), 1) if factor is not None else float(spec["passYds"])
        # Index 0 is the season average the scatter chart labels as 2026 avg.
        # The override is a projection, so it replaces index 1 only.
        season = None if not triple or triple[0] is None else round(float(triple[0]), 1)
        updated["passYds"] = [season, yards, factor]
    elif player.get("pos") in {"WR", "TE", "RB"}:
        for stat in ("recYds", "td"):
            triple = updated.get(stat)
            if not triple or triple[1] is None:
                continue
            places = 2 if stat == "td" else 1
            updated[stat] = [
                None if triple[0] is None else round(float(triple[0]), places),
                round(float(triple[1]) * ratio, places),
                triple[2],
            ]
    return updated
