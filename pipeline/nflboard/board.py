"""Freeze the pre-kickoff board the dashboard reads.

board-wkN.json schema (schemaVersion 1)
----------------------------------------
schemaVersion   int, currently 1
season          int
week            int
generatedAt     ISO-8601 UTC timestamp of this write
defaults        {halfLife: 3, homeAdvantage: 2, mode: "recent"}
games[]
  id            ESPN event id when the week file has one
  away, home    ESPN abbreviations (WSH, LAR)
  awayId, homeId
  kickoff       ISO-8601 UTC
  neutral       bool
  locked        bool. True once kickoff has passed.
  lockedAt      ISO-8601 UTC, present only while locked
  lockReason    set when kickoff passed before any pre-kickoff pick was saved
  pick          null, or {winnerId, winnerAbbr, margin, tie, awayPoints,
                homePoints, pWin, source: "pre-kickoff"}
  odds          null, or {asOf, book, moneyline: {away, home},
                spread: {homeLine, awayLine, awayPrice, homePrice}}

A game that is already locked is copied forward and never recomputed.
A game whose kickoff has passed, and that still has an unlocked pick, is
locked in place. A game that has kicked off with no saved pick is locked
with pick null. Open games are rewritten from the current pre-kickoff model.
"""
from __future__ import annotations

import json
import math
import subprocess
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from nflboard.game_predict import apply_pick
from nflboard.logic import name_key, norm_team
from nflboard.qb_starters import passing_scale, starter_for
from nflboard.store import data_dir, read_json, write_json

SCHEMA_VERSION = 1
DEFAULTS = {"halfLife": 3, "homeAdvantage": 2.0, "mode": "recent", "rulesVersion": "v3-2026-12-04", "pickHfa": 1.0}


def espn_abbr(abbr: str | None) -> str:
    key = str(abbr or "").upper()
    if key in {"WAS", "WSH"}:
        return "WSH"
    if key in {"LA", "LAR"}:
        return "LAR"
    return key


def parse_kickoff(value) -> datetime | None:
    if not value:
        return None
    text = str(value).strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    if len(text) == 16 and text[10] == "T":
        text += ":00+00:00"
    try:
        stamp = datetime.fromisoformat(text)
    except ValueError:
        return None
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=timezone.utc)
    return stamp.astimezone(timezone.utc)


def iso_utc(stamp: datetime) -> str:
    return stamp.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _quote_price(row: dict, market: str, abbrs: list[str]):
    block = row.get(market) if isinstance(row.get(market), dict) else {}
    for abbr in abbrs:
        quote = block.get(abbr)
        if isinstance(quote, dict) and quote.get("price") is not None:
            return quote.get("price")
    return None


def odds_for(team_odds: dict | None, away: str, home: str) -> dict | None:
    games = (team_odds or {}).get("games") if isinstance(team_odds, dict) else None
    if not isinstance(games, dict):
        return None
    row = None
    for pair in ((away, home), (espn_abbr(away), espn_abbr(home))):
        row = games.get(f"{pair[0]}-{pair[1]}")
        if isinstance(row, dict):
            break
    if not isinstance(row, dict):
        return None
    spread = row.get("spread") if isinstance(row.get("spread"), dict) else {}
    total = row.get("total") if isinstance(row.get("total"), dict) else {}
    away_names = [away, espn_abbr(away)]
    home_names = [home, espn_abbr(home)]
    return {
        "asOf": row.get("asOf") or (team_odds or {}).get("asOf"),
        "book": row.get("book"),
        "moneyline": {
            "away": _quote_price(row, "moneyline", away_names),
            "home": _quote_price(row, "moneyline", home_names),
        },
        "spread": {
            "homeLine": spread.get("homeLine"),
            "awayLine": spread.get("awayLine"),
            "awayPrice": _quote_price(row, "spread", away_names),
            "homePrice": _quote_price(row, "spread", home_names),
        },
        "total": total.get("line"),
    }


def slate_from_week(root: Path, week: int) -> list[dict]:
    """Kickoffs from the touchdown file, prices from team odds. Both are read only."""
    folder = data_dir(root)
    td = read_json(folder / f"td-riskscale-wk{week}.json") or {}
    odds = read_json(folder / f"team-odds-wk{week}.json") or {}
    slate = []
    for game in td.get("games") or []:
        if not isinstance(game, dict):
            continue
        key = str(game.get("key") or "")
        if "@" not in key:
            continue
        away, home = key.split("@", 1)
        kick = parse_kickoff(game.get("kickoffUtc"))
        slate.append({
            "id": str(game.get("espnEventId") or key),
            "away": espn_abbr(away),
            "home": espn_abbr(home),
            "kickoff": iso_utc(kick) if kick else None,
            "neutral": bool(game.get("neutral")),
            "odds": odds_for(odds, away, home),
        })
    return slate


def merge_games(previous: dict | None, fresh: list[dict], now: datetime) -> list[dict]:
    """Keep locked picks. Never replace one with a post-kickoff recomputation."""
    prior = {}
    for game in (previous or {}).get("games") or []:
        if isinstance(game, dict) and game.get("id") is not None:
            prior[str(game["id"])] = game
    now = now.astimezone(timezone.utc) if now.tzinfo else now.replace(tzinfo=timezone.utc)
    merged = []
    for game in fresh:
        old = prior.get(str(game.get("id")))
        kick = parse_kickoff(game.get("kickoff"))
        if old and old.get("locked"):
            merged.append(old)
            continue
        if kick is not None and now >= kick:
            if old and old.get("pick"):
                kept = dict(old)
                kept["locked"] = True
                kept["lockedAt"] = iso_utc(now)
                kept.pop("lockReason", None)
                merged.append(kept)
            else:
                locked = dict(game)
                locked["pick"] = None
                locked["locked"] = True
                locked["lockedAt"] = iso_utc(now)
                locked["lockReason"] = "kickoff passed before a pre-kickoff pick was saved"
                merged.append(locked)
            continue
        opened = dict(game)
        opened["locked"] = False
        opened.pop("lockedAt", None)
        opened.pop("lockReason", None)
        merged.append(opened)
    return merged


def board_document(season: int, week: int, games: list[dict], generated_at: datetime) -> dict:
    return {
        "schemaVersion": SCHEMA_VERSION,
        "season": season,
        "week": week,
        "generatedAt": iso_utc(generated_at),
        "defaults": dict(DEFAULTS),
        "games": games,
    }


def weeks_on_disk(root: Path) -> list[int]:
    weeks = []
    for path in sorted(data_dir(root).glob("td-riskscale-wk*.json")):
        digits = "".join(ch for ch in path.stem if ch.isdigit())
        if digits:
            weeks.append(int(digits))
    return weeks


def week_needs_freeze(root: Path, week: int, now: datetime) -> bool:
    """Open games, or an existing board that still needs its locks written."""
    slate = slate_from_week(root, week)
    existing = read_json(data_dir(root) / f"board-wk{week}.json")
    if any(kick and now < kick for kick in (parse_kickoff(game.get("kickoff")) for game in slate)):
        return True
    return existing is not None


def compute_picks(root: Path, season: int, week: int, slate: list[dict]) -> dict:
    """Ask the dashboard model for each pre-kickoff pick. One implementation."""
    history = data_dir(root) / f"history-{season}.json"
    if not history.exists():
        raise SystemExit(f"No {history.name}, so week {week} picks were not frozen.")
    payload = {
        "season": season,
        "week": week,
        "historyPath": str(history),
        "games": [
            {
                "id": game["id"],
                "away": game["away"],
                "home": game["home"],
                "kickoff": game["kickoff"],
                "neutral": game["neutral"],
            }
            for game in slate
        ],
    }
    script = Path(__file__).resolve().parents[1] / "freeze_board.mjs"
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as handle:
        json.dump(payload, handle)
        request_path = handle.name
    result = subprocess.run(
        ["node", str(script), request_path],
        capture_output=True,
        text=True,
        cwd=root,
    )
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "freeze_board failed").strip()
        raise SystemExit(detail)
    body = json.loads(result.stdout)
    return {str(item.get("id")): item for item in body.get("picks") or []}


def half_point(value) -> float:
    """Round to the nearest half point, matching the dashboard ``Math.round``."""
    return math.floor(float(value) * 2 + 0.5) / 2


def _passer_names(games, abbr: str) -> list[str]:
    target = norm_team(abbr)
    rows = []
    for game in games or []:
        if not isinstance(game, dict):
            continue
        for side in (game.get("away"), game.get("home")):
            if not isinstance(side, dict) or norm_team(side.get("abbr")) != target:
                continue
            best = None
            attempts = -1.0
            for player in ((side.get("playerBox") or {}).get("players") or []):
                try:
                    thrown = float(player.get("passAtt") or 0)
                except (TypeError, ValueError):
                    thrown = 0.0
                if thrown > attempts:
                    attempts = thrown
                    best = player.get("name")
            if attempts > 0 and best:
                rows.append((str(game.get("date") or ""), str(best)))
    rows.sort(key=lambda item: item[0])
    return [name for _date, name in rows]


def _name_weight_share(names: list[str], starter: str | None) -> float | None:
    if not names or not starter:
        return None
    target = name_key(starter)
    weights = [2 ** (-(len(names) - 1 - index) / 3.0) for index in range(len(names))]
    total = sum(weights)
    if total <= 0:
        return None
    owned = sum(weight for name, weight in zip(names, weights) if name_key(name) == target)
    return owned / total


def team_point_scale(games, abbr: str, season: int, week: int, starters_path=None) -> float:
    """Backup scoring factor applied to the whole team point total.

    Efficiency at or above 1 does not raise the team. A missing log keeps the
    raw efficiency, the same rule as ``passing_scale``.
    """
    spec = starter_for(season, week, norm_team(abbr) or abbr, starters_path)
    if not spec or spec.get("efficiency") is None:
        return 1.0
    try:
        efficiency = float(spec["efficiency"])
    except (TypeError, ValueError):
        return 1.0
    if not math.isfinite(efficiency) or efficiency >= 1:
        return 1.0
    share = _name_weight_share(_passer_names(games, abbr), spec.get("out"))
    return passing_scale(efficiency, share)


def scale_board_pick(pick, away_scale=1.0, home_scale=1.0, away_abbr=None, home_abbr=None, away_id=None, home_id=None):
    """Apply quarterback point scales to an unadjusted pre-kickoff pick."""
    if not isinstance(pick, dict) or pick.get("awayPoints") is None or pick.get("homePoints") is None:
        return pick
    try:
        away_scale = 1.0 if away_scale is None else float(away_scale)
        home_scale = 1.0 if home_scale is None else float(home_scale)
        away_points = half_point(max(0.0, float(pick["awayPoints"]) * away_scale))
        home_points = half_point(max(0.0, float(pick["homePoints"]) * home_scale))
    except (TypeError, ValueError):
        return pick
    if abs(away_scale - 1) < 1e-9 and abs(home_scale - 1) < 1e-9:
        return pick
    signed = home_points - away_points
    margin = half_point(abs(signed))
    tie = margin < 0.05
    updated = dict(pick)
    updated["awayPoints"] = away_points
    updated["homePoints"] = home_points
    updated["margin"] = margin
    updated["tie"] = tie
    updated["source"] = pick.get("source") or "pre-kickoff"
    if tie:
        updated["winnerId"] = None
        updated["winnerAbbr"] = None
        updated["pWin"] = 0.5
        return updated
    home_wins = signed >= 0
    updated["winnerAbbr"] = home_abbr if home_wins else away_abbr
    updated["winnerId"] = home_id if home_wins else away_id
    updated["pWin"] = 1 / (1 + math.exp(-margin / 7))
    return updated


def apply_quarterback_margins(games: list[dict], history: dict, season: int, week: int, starters_path=None) -> list[dict]:
    """Apply the v3 QB1-out downgrade and DraftKings blend to each open pick.

    The flat 0.90 backup efficiency is not applied here. It remains on player
    props. A measured file efficiency is also not used to rescale these points.
    """
    played = (history or {}).get("games") or []
    adjusted = []
    for game in games or []:
        row = dict(game)
        pick = row.get("pick")
        if not isinstance(pick, dict):
            adjusted.append(row)
            continue
        row["pick"] = apply_pick(
            pick,
            row.get("away"),
            row.get("home"),
            week,
            played,
            row.get("odds"),
            starters_path,
            away_id=row.get("awayId"),
            home_id=row.get("homeId"),
        )
        adjusted.append(row)
    return adjusted


def attach_picks(slate: list[dict], picks: dict) -> list[dict]:
    fresh = []
    for game in slate:
        item = picks.get(str(game["id"])) or {}
        row = dict(game)
        if item.get("awayId"):
            row["awayId"] = item["awayId"]
        if item.get("homeId"):
            row["homeId"] = item["homeId"]
        row["pick"] = item.get("pick")
        fresh.append(row)
    return fresh


def write_board(root: Path, season: int, week: int, now: datetime | None = None) -> Path | None:
    now = now or datetime.now(timezone.utc)
    slate = slate_from_week(root, week)
    if not slate:
        print(f"no touchdown slate for week {week}, so no board was written")
        return None
    folder = data_dir(root)
    previous = read_json(folder / f"board-wk{week}.json")
    picks = compute_picks(root, season, week, slate)
    fresh = attach_picks(slate, picks)
    history = read_json(data_dir(root) / f"history-{season}.json") or {}
    fresh = apply_quarterback_margins(fresh, history, season, week)
    games = merge_games(previous, fresh, now)
    document = board_document(season, week, games, now)
    path = folder / f"board-wk{week}.json"
    write_json(path, document)
    locked = sum(1 for game in games if game.get("locked"))
    print(f"wrote {path.relative_to(root)} ({len(games)} games, {locked} locked)")
    return path
