"""Grade stored pick-tracker rows from verified final scores.

The browser writes picks-2026.json, but it only stamps a board result for the
week currently on screen. Monday-night games drop off that slate, so their
results stay blank. Props stay Pending unless someone marks them by hand, and
an empty props list never reaches calibration. This module fills those gaps
from the history file. It never invents a score, never grades an unfinished
game, and never overwrites a result that is already settled.
"""
from __future__ import annotations

from pathlib import Path

from nflboard.logic import name_key, norm_team
from nflboard.store import data_dir, read_json, write_json

SETTLED_BOARD = {"W", "L", "Win", "Loss", "Push", "–", "no-pick"}
SETTLED_PROP = {"Win", "Loss", "Push", "W", "L"}
SETTLED_ML = {"Win", "Loss", "Push", "W", "L"}
STAT_OF = {
    "passyds": "passYds",
    "rushyds": "rushYds",
    "recyds": "recYds",
    "rec": "rec",
    "td": "td",
    "pass yards": "passYds",
    "rush yards": "rushYds",
    "receiving yards": "recYds",
    "receptions": "rec",
    "td scored": "td",
    "anytime td": "td",
}


def _finite(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if number != number:
        return None
    return number


def _canon(value):
    return norm_team(value)


def _settled(value, allowed):
    text = str(value or "").strip()
    return text in allowed


def index_history(history):
    by_id = {}
    by_matchup = {}
    for game in (history or {}).get("games") or []:
        gid = str(game.get("id") or "")
        away = _canon((game.get("away") or {}).get("abbr"))
        home = _canon((game.get("home") or {}).get("abbr"))
        week = game.get("week")
        if gid:
            by_id[gid] = game
        if away and home and week is not None:
            by_matchup[(int(week), away, home)] = game
    return by_id, by_matchup


def _score_pair(game):
    if not game:
        return None
    away = _finite((game.get("away") or {}).get("points"))
    home = _finite((game.get("home") or {}).get("points"))
    if away is None or home is None:
        return None
    return away, home


def locate_game(item, by_id, by_matchup):
    raw_id = str(item.get("id") or "")
    found = by_id.get(raw_id) or by_id.get(raw_id.split(":")[0])
    if found:
        return found
    try:
        week = int(item.get("week"))
    except (TypeError, ValueError):
        week = None
    away = _canon(item.get("away"))
    home = _canon(item.get("home"))
    if week is None or not away or not home:
        parts = str(item.get("matchup") or "").split("@")
        if len(parts) == 2:
            away = away or _canon(parts[0])
            home = home or _canon(parts[1])
    if week is not None and away and home:
        return by_matchup.get((week, away, home))
    team = _canon(item.get("team"))
    if week is None or not team:
        return None
    for (game_week, game_away, game_home), game in by_matchup.items():
        if game_week == week and team in {game_away, game_home}:
            return game
    return None


def board_pick_for(root: Path, item):
    try:
        week = int(item.get("week"))
    except (TypeError, ValueError):
        return None
    board = read_json(data_dir(root) / f"board-wk{week}.json") or {}
    wanted = str(item.get("id") or "")
    for game in board.get("games") or []:
        if str(game.get("id") or "") == wanted:
            return game.get("pick") or {}
        if _canon(game.get("away")) == _canon(item.get("away")) and _canon(game.get("home")) == _canon(item.get("home")):
            return game.get("pick") or {}
    return None


def grade_board_row(item, game, frozen_pick=None):
    scores = _score_pair(game)
    if scores is None:
        return None
    away_points, home_points = scores
    pick = frozen_pick or {}
    winner = _canon(item.get("winnerAbbr") or pick.get("winnerAbbr"))
    no_pick = (
        item.get("tie")
        or pick.get("tie")
        or pick.get("modelOnly")
        or pick.get("pickType") == "no-pick"
        or (not winner and _finite(item.get("margin")) is not None and _finite(item.get("margin")) < 0.5)
    )
    if no_pick and not winner:
        return "no-pick"
    if away_points == home_points:
        return "–"
    if not winner:
        return None
    away = _canon((game.get("away") or {}).get("abbr") or item.get("away"))
    home = _canon((game.get("home") or {}).get("abbr") or item.get("home"))
    actual = away if away_points > home_points else home
    return "W" if winner == actual else "L"


def grade_moneyline_row(item, game):
    scores = _score_pair(game)
    if scores is None:
        return None
    away_points, home_points = scores
    team = _canon(item.get("team"))
    if not team:
        return None
    if away_points == home_points:
        return "Push"
    away = _canon((game.get("away") or {}).get("abbr") or item.get("away"))
    home = _canon((game.get("home") or {}).get("abbr") or item.get("home"))
    actual = away if away_points > home_points else home
    return "Win" if team == actual else "Loss"


def _player_box(game, team, name):
    wanted = _canon(team)
    target = name_key(name)
    for side in ("away", "home"):
        block = game.get(side) or {}
        if _canon(block.get("abbr")) != wanted:
            continue
        for player in (block.get("playerBox") or {}).get("players") or []:
            if name_key(player.get("name")) == target:
                return player
    return None


def _prop_stat(item):
    raw = item.get("stat") or item.get("metric") or ""
    key = str(raw).strip()
    if key in {"passYds", "rushYds", "recYds", "rec", "td"}:
        return key
    return STAT_OF.get(key.lower())


def grade_prop_row(item, game):
    if _score_pair(game) is None:
        return None
    player = _player_box(game, item.get("team"), item.get("player"))
    if player is None:
        return None
    stat = _prop_stat(item)
    if stat is None:
        return None
    if stat == "td":
        actual = float(player.get("rushTD") or 0) + float(player.get("recTD") or 0)
    elif stat not in player or _finite(player.get(stat)) is None:
        return None
    else:
        actual = float(player[stat])
    line = _finite(item.get("line"))
    side = str(item.get("side") or item.get("pick") or "").strip().lower()
    if line is None or side not in {"over", "under"}:
        return None
    if actual == line:
        return "Push"
    if side == "over":
        return "Win" if actual > line else "Loss"
    return "Win" if actual < line else "Loss"


def _fill_board_identity(item, frozen_pick):
    if not frozen_pick:
        return item
    next_item = dict(item)
    if not next_item.get("winnerAbbr") and frozen_pick.get("winnerAbbr"):
        next_item["winnerAbbr"] = frozen_pick["winnerAbbr"]
    if next_item.get("winnerId") in (None, "") and frozen_pick.get("winnerId") not in (None, ""):
        next_item["winnerId"] = frozen_pick["winnerId"]
    return next_item


def grade_picks(root: Path, season: int = 2026):
    root = Path(root)
    folder = data_dir(root)
    path = folder / f"picks-{season}.json"
    picks = read_json(path) or {"season": season, "props": [], "board": [], "moneylines": []}
    history = read_json(folder / f"history-{season}.json") or {"games": []}
    by_id, by_matchup = index_history(history)
    changed = False
    graded = {"board": 0, "moneylines": 0, "props": 0}

    props = []
    for item in picks.get("props") or []:
        row = dict(item)
        if not _settled(row.get("result"), SETTLED_PROP):
            game = locate_game(row, by_id, by_matchup)
            result = grade_prop_row(row, game) if game else None
            if result:
                row["result"] = result
                graded["props"] += 1
                changed = True
        props.append(row)

    board = []
    for item in picks.get("board") or []:
        frozen = board_pick_for(root, item)
        row = _fill_board_identity(item, frozen)
        if row != item:
            changed = True
        if not _settled(row.get("result"), SETTLED_BOARD):
            game = locate_game(row, by_id, by_matchup)
            result = grade_board_row(row, game, frozen) if game else None
            if result:
                row["result"] = result
                graded["board"] += 1
                changed = True
        board.append(row)

    moneylines = []
    for item in picks.get("moneylines") or []:
        row = dict(item)
        if not _settled(row.get("result"), SETTLED_ML) or str(row.get("result") or "") == "Pending":
            game = locate_game(row, by_id, by_matchup)
            result = grade_moneyline_row(row, game) if game else None
            if result:
                row["result"] = result
                graded["moneylines"] += 1
                changed = True
        moneylines.append(row)

    payload = {
        **picks,
        "season": picks.get("season") or season,
        "props": props,
        "board": board,
        "moneylines": moneylines,
    }
    if changed:
        write_json(path, payload)
    return {"changed": changed, "graded": graded, "props": len(props), "path": str(path)}


def merge_pick_files(current, incoming):
    """Keep settled results and any stored props when a later copy is thinner."""
    current = current or {}
    incoming = incoming or {}

    def merge_list(stored_rows, new_rows, settled):
        stored = {str(row.get("id")): row for row in stored_rows or [] if row.get("id") is not None}
        for row in new_rows or []:
            if row.get("id") is None:
                continue
            key = str(row.get("id"))
            prior = stored.get(key)
            if prior and _settled(prior.get("result"), settled) and not _settled(row.get("result"), settled):
                stored[key] = prior
                continue
            if prior and _settled(prior.get("result"), settled) and _settled(row.get("result"), settled):
                stored[key] = prior
                continue
            stored[key] = row
        return list(stored.values())

    props = merge_list(current.get("props"), incoming.get("props"), SETTLED_PROP)
    if not props and current.get("props"):
        props = list(current.get("props") or [])
    return {
        "season": incoming.get("season") or current.get("season") or 2026,
        "updatedAt": incoming.get("updatedAt") or current.get("updatedAt"),
        "note": incoming.get("note") or current.get("note"),
        "props": props,
        "board": merge_list(current.get("board"), incoming.get("board"), SETTLED_BOARD),
        "moneylines": merge_list(current.get("moneylines"), incoming.get("moneylines"), SETTLED_ML),
    }
