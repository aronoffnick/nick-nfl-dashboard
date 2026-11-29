"""Players ESPN lists as Out, Inactive, Injured Reserve, or Doubtful.

Questionable players stay. The injury report misses long-term IR players who
appear only on the team roster, so game day also reads each roster. A failed
injury request does not guess who is active. A failed roster request leaves
the injury report in place.
"""
from __future__ import annotations

import json
import urllib.request
from datetime import date

from nflboard.logic import TEAM_NAMES, name_key, norm_team

API = "https://site.api.espn.com/apis/site/v2/sports/football/nfl"
LEAGUE_URL = f"{API}/injuries"
SCOREBOARD_URL = f"{API}/scoreboard?dates={{ymd}}&seasontype=2&limit=100"
SUMMARY_URL = f"{API}/summary?event={{event_id}}"
ROSTER_URL = f"{API}/teams/{{team_id}}/roster"
DEPTH_URL = f"{API}/teams/{{team_id}}/depthcharts"
# ESPN rejects HeadlessChrome. A normal Chrome agent is what the site accepts.
CHROME_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
BY_NAME = {name.lower(): abbr for abbr, name in TEAM_NAMES.items()}


def fetch_json(url: str):
    request = urllib.request.Request(url, headers={"User-Agent": CHROME_UA, "Accept": "application/json"})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def unavailable_reason(status, fantasy=None) -> str | None:
    """Out, Inactive, IR, PUP, NFI, suspension, and Doubtful. Questionable stays.

    Same labels the dashboard status route treats as ruled out, including a
    roster row whose status is Injured Reserve, PUP, or NFI.
    """
    status_l = str(status or "").strip().lower()
    fantasy_l = str(fantasy or "").strip().lower()
    blob = f"{status_l} {fantasy_l}".strip()
    if not blob:
        return None
    if status_l in {"active", "questionable", "probable"} and fantasy_l in {"", "active", "questionable", "probable"}:
        return None
    if "inactive" in blob:
        return "Inactive"
    if (
        status_l in {"ir", "pup", "nfi"}
        or fantasy_l in {"ir", "ir-r", "pup", "pup-r", "nfi"}
        or any(token in blob for token in ("injured reserve", "pup", "nfi", "non-football", "physically unable"))
    ):
        return "Injured Reserve"
    if "suspended" in blob:
        return "Inactive"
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


def parse_roster(payload) -> dict[str, dict[str, str]]:
    """Roster rows ESPN files under injured reserve, PUP, NFI, or suspension.

    Matches dashboard/api/statusCore.js parseRosterOut: the injured-reserve
    and suspended groups count even when the status name is blank. An active
    or questionable player in a normal group stays available.
    """
    team = (payload or {}).get("team") or {}
    abbr = team_abbr(team)
    table: dict[str, dict[str, str]] = {}
    if not abbr:
        return table
    for group in (payload or {}).get("athletes") or []:
        group_name = group.get("position") if isinstance(group.get("position"), str) else ((group.get("position") or {}).get("abbreviation") or "")
        forced_ir = group_name == "injuredReserveOrOut"
        forced_susp = group_name == "suspended"
        for item in group.get("items") or []:
            named = ((item.get("status") or {}).get("name") or "")
            reason = unavailable_reason(named)
            if forced_susp and reason is None:
                reason = "Inactive"
            elif forced_ir and reason is None:
                reason = "Injured Reserve"
            _put(table, abbr, item, reason)
    return table


def parse_depth(payload) -> dict[str, dict[str, str]]:
    """Depth-chart injuries. Matches statusCore.parseDepthOut.

    Jalen Brooks is Active on the Cardinals roster and Injured Reserve only
    on the depth chart, so the roster group alone does not catch him.
    """
    abbr = team_abbr((payload or {}).get("team") or {})
    table: dict[str, dict[str, str]] = {}
    if not abbr:
        return table
    for chart in (payload or {}).get("depthchart") or []:
        for block in (chart.get("positions") or {}).values():
            for athlete in (block or {}).get("athletes") or []:
                for injury in athlete.get("injuries") or []:
                    status = injury.get("status") or ((injury.get("type") or {}).get("description") or "")
                    _put(table, abbr, athlete, unavailable_reason(status))
    return table


def _team_ids(*payloads) -> list[str]:
    found = []
    seen = set()

    def add(value):
        if value is None or value == "":
            return
        text = str(value)
        if text in seen:
            return
        seen.add(text)
        found.append(text)

    for payload in payloads:
        if not isinstance(payload, dict):
            continue
        for group in payload.get("injuries") or []:
            team = group.get("team") if isinstance(group.get("team"), dict) else group
            add((team or {}).get("id"))
        for event in payload.get("events") or []:
            comp = (event.get("competitions") or [{}])[0]
            for side in comp.get("competitors") or []:
                add((side.get("team") or {}).get("id"))
    return found


def fetch_availability(today: date, get_json=fetch_json) -> dict[str, dict[str, str]]:
    """League Out/IR list, today's game reports, and each team's roster."""
    try:
        league_payload = get_json(LEAGUE_URL)
        league = parse_injuries(league_payload)
    except Exception as exc:  # noqa: BLE001 — do not rebuild boards without this list
        raise SystemExit(f"ESPN injuries could not be fetched ({exc}). Game-day boards were not changed.") from exc
    try:
        board = get_json(SCOREBOARD_URL.format(ymd=today.strftime("%Y%m%d")))
    except Exception as exc:  # noqa: BLE001 — the league list still applies
        print(f"ESPN scoreboard could not be fetched ({exc}). Using the league injury list only.")
        board = None
    game_tables = []
    for event in (board or {}).get("events") or []:
        event_id = event.get("id")
        if not event_id:
            continue
        try:
            summary = get_json(SUMMARY_URL.format(event_id=event_id))
        except Exception as exc:  # noqa: BLE001
            print(f"ESPN summary {event_id} could not be fetched ({exc}).")
            continue
        game_tables.append(parse_injuries(summary))
    rosters = []
    for team_id in _team_ids(league_payload, board):
        try:
            rosters.append(parse_roster(get_json(ROSTER_URL.format(team_id=team_id))))
        except Exception as exc:  # noqa: BLE001 — roster is extra; the injury report still applies
            print(f"ESPN roster {team_id} could not be fetched ({exc}). Injury report still applies.")
        try:
            rosters.append(parse_depth(get_json(DEPTH_URL.format(team_id=team_id))))
        except Exception as exc:  # noqa: BLE001
            print(f"ESPN depth chart {team_id} could not be fetched ({exc}). Injury report still applies.")
    return merge_availability(league, *game_tables, *rosters)
