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


def starting_quarterbacks(players, season: int, week: int, path: Path | None = None) -> dict[str, str]:
    """Team -> quarterback who stays on a game-day board.

    A qb-starters.json entry names the starter and beats season volume.
    With no entry, the quarterback with the most pass attempts stays and
    the other quarterbacks on that team are backups.
    """
    by_team: dict[str, list] = {}
    for player in players:
        if player.get("pos") == "QB" and player.get("team"):
            by_team.setdefault(player["team"], []).append(player)
    chosen: dict[str, str] = {}
    for team, quarterbacks in by_team.items():
        spec = starter_for(season, week, team, path)
        if spec and spec.get("qb"):
            chosen[team] = spec["qb"]
            continue
        if len(quarterbacks) < 2:
            continue
        starter = max(quarterbacks, key=lambda qb: (_pass_attempts(qb), int(qb.get("games") or 0), qb.get("name") or ""))
        chosen[team] = starter["name"]
    return chosen


def scale_projection(player: dict, projected: dict, spec: dict) -> dict:
    """Replace the listed starter's pass yards and scale catchers. Other quarterbacks stay."""
    if not spec or player.get("team") != spec.get("team"):
        return projected
    updated = {key: list(value) if isinstance(value, list) else value for key, value in projected.items()}
    ratio = float(spec["efficiency"])
    if player.get("pos") == "QB" and player.get("name") == spec.get("qb"):
        base = float(spec["passYdsBeforeDefense"])
        triple = updated.get("passYds") or [None, None, None]
        factor = triple[2] if len(triple) > 2 and triple[2] is not None else spec.get("defenseFactor")
        yards = round(base * float(factor), 1) if factor is not None else float(spec["passYds"])
        updated["passYds"] = [round(base, 1), yards, factor]
    elif player.get("pos") in {"WR", "TE", "RB"}:
        for stat in ("recYds", "td"):
            triple = updated.get(stat)
            if not triple or triple[1] is None:
                continue
            updated[stat] = [None if triple[0] is None else round(float(triple[0]) * ratio, 2 if stat == "td" else 1),
                             round(float(triple[1]) * ratio, 2 if stat == "td" else 1), triple[2]]
    return updated
