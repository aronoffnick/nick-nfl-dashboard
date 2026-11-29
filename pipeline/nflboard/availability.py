"""Players ESPN lists as Out, Inactive, Injured Reserve, or Doubtful.

Questionable players stay. A failed injury request does not guess who is active.
"""
from __future__ import annotations

import json
import urllib.request
from datetime import date

from nflboard.logic import TEAM_NAMES, name_key, norm_team

LEAGUE_URL = "https://site.api.espn.com/apis/site/v2/sports/football/nfl/injuries"
SCOREBOARD_URL = (
    "https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard"
    "?dates={ymd}&seasontype=2&limit=100"
)
SUMMARY_URL = "https://site.api.espn.com/apis/site/v2/sports/football/nfl/summary?event={event_id}"
BY_NAME = {name.lower(): abbr for abbr, name in TEAM_NAMES.items()}


def fetch_json(url: str):
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def unavailable_reason(status, fantasy=None) -> str | None:
    """Out, Inactive, Injured Reserve, and Doubtful. Questionable is not out."""
    status_l = str(status or "").strip().lower()
    fantasy_l = str(fantasy or "").strip().lower()
    if fantasy_l == "inactive" or status_l == "inactive":
        return "Inactive"
    if status_l in {"injured reserve", "ir", "pup"} or fantasy_l in {"ir", "ir-r", "pup", "pup-r"}:
        return "Injured Reserve"
    if status_l == "doubtful" or status_l.startswith("doubtful") or fantasy_l == "doubtful":
        return "Doubtful"
    if status_l == "out" or status_l.startswith("out") or fantasy_l == "out":
        return "Out"
    return None


def team_abbr(team: dict | None) -> str | None:
    team = team or {}
    if team.get("abbreviation"):
        return norm_team(team.get("abbreviation"))
    return BY_NAME.get(str(team.get("displayName") or "").strip().lower())


def _put(table: dict, abbr: str | None, athlete: dict | None, reason: str | None) -> None:
    if not abbr or not reason:
        return
    name = (athlete or {}).get("displayName") or (athlete or {}).get("fullName")
    key = name_key(name)
    if not key:
        return
    current = table.setdefault(abbr, {}).get(key)
    if current is None or reason == "Inactive":
        table[abbr][key] = reason


def _rows(payload) -> list[tuple[str | None, dict]]:
    found = []
    for group in (payload or {}).get("injuries") or []:
        team = group.get("team") or group
        abbr = team_abbr(team)
        for row in group.get("injuries") or []:
            found.append((abbr, row))
    return found


def parse_injuries(payload) -> dict[str, dict[str, str]]:
    table: dict[str, dict[str, str]] = {}
    for abbr, row in _rows(payload):
        fantasy = ((row.get("details") or {}).get("fantasyStatus") or {}).get("abbreviation")
        _put(table, abbr, row.get("athlete") or {}, unavailable_reason(row.get("status"), fantasy))
    return table


def merge_availability(*tables: dict) -> dict[str, dict[str, str]]:
    """Union of team → name → reason maps. Keys are already name keys."""
    merged: dict[str, dict[str, str]] = {}
    for table in tables:
        for abbr, players in (table or {}).items():
            bucket = merged.setdefault(abbr, {})
            for key, reason in (players or {}).items():
                if key not in bucket or reason == "Inactive":
                    bucket[key] = reason
    return merged


def fetch_availability(today: date, get_json=fetch_json) -> dict[str, dict[str, str]]:
    """League Out/IR list, plus each of today's game injury reports."""
    try:
        league = parse_injuries(get_json(LEAGUE_URL))
    except Exception as exc:  # noqa: BLE001 — do not rebuild boards without this list
        raise SystemExit(f"ESPN injuries could not be fetched ({exc}). Game-day boards were not changed.") from exc
    try:
        board = get_json(SCOREBOARD_URL.format(ymd=today.strftime("%Y%m%d")))
    except Exception as exc:  # noqa: BLE001 — the league list still applies
        print(f"ESPN scoreboard could not be fetched ({exc}). Using the league injury list only.")
        return league
    game_tables = []
    for event in board.get("events") or []:
        event_id = event.get("id")
        if not event_id:
            continue
        try:
            summary = get_json(SUMMARY_URL.format(event_id=event_id))
        except Exception as exc:  # noqa: BLE001
            print(f"ESPN summary {event_id} could not be fetched ({exc}).")
            continue
        game_tables.append(parse_injuries(summary))
    return merge_availability(league, *game_tables)
