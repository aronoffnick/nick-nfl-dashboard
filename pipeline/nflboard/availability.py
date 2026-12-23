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
    """Out, Inactive, IR, PUP, NFI, suspension, Exempt/CEL, and Doubtful. Questionable stays.

    Same labels the dashboard status route treats as ruled out, including a
    roster row whose status is Injured Reserve, PUP, NFI, or Commissioner's
    Exempt List. ESPN files Bateman as roster status News with injury Out and
    fantasy RESERVE-CEL; Exempt / CEL / SUSP alone must still rule the player out.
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
    exempt_tokens = {"exempt", "cel", "reserve-cel", "reserve/cel", "exe"}
    if (
        status_l in exempt_tokens
        or fantasy_l in exempt_tokens
        or "exempt" in blob
        or "commissioner" in blob
        or "reserve-cel" in blob
        or "reserve/cel" in blob
    ):
        return "Out"
    if (
        "suspended" in blob
        or status_l in {"susp", "sus"}
        or fantasy_l in {"susp", "sus"}
    ):
        return "Inactive"
    if status_l == "doubtful" or status_l.startswith("doubtful") or fantasy_l == "doubtful":
        return "Doubtful"
    if status_l == "out" or status_l.startswith("out") or fantasy_l == "out":
        return "Out"
    return None


def questionable_label(status, fantasy=None) -> str | None:
    """ESPN's own words when the player is questionable and not ruled out."""
    if unavailable_reason(status, fantasy):
        return None
    text = str(status or "").strip()
    fantasy_text = str(fantasy or "").strip()
    if "questionable" in text.lower():
        return text
    if "questionable" in fantasy_text.lower():
        return text or "Questionable"
    return None


def team_abbr(team: dict | None) -> str | None:
    team = team or {}
    if team.get("abbreviation"):
        return norm_team(team.get("abbreviation"))
    return BY_NAME.get(str(team.get("displayName") or "").strip().lower())


class Availability(dict):
    """Team → name or ESPN id → reason, plus the live questionable table.

    `questionable` is team → name or ESPN id → ESPN's status text. It is not
    merged into the unavailable map, so a questionable player is not dropped
    from the touchdown board or the scatter.
    """

    def __init__(self, table=None, questionable=None):
        super().__init__(table or {})
        self.questionable = questionable or {}


def _put(table: dict, abbr: str | None, athlete: dict | None, reason: str | None) -> None:
    if not abbr or not reason:
        return
    athlete = athlete or {}
    slots = []
    key = name_key(athlete.get("displayName") or athlete.get("fullName"))
    if key:
        slots.append(key)
    espn = athlete.get("id")
    if espn is not None and str(espn).strip() and str(espn).strip().lower() != "nan":
        slots.append(str(espn).strip())
    if not slots:
        return
    bucket = table.setdefault(abbr, {})
    for slot in slots:
        current = bucket.get(slot)
        if current is None or reason == "Inactive":
            bucket[slot] = reason


def _rows(payload) -> list[tuple[str | None, dict]]:
    found = []
    for group in (payload or {}).get("injuries") or []:
        team = group.get("team") or group
        abbr = team_abbr(team)
        for row in group.get("injuries") or []:
            found.append((abbr, row))
    return found


def _fantasy(row: dict) -> str | None:
    return ((row.get("details") or {}).get("fantasyStatus") or {}).get("abbreviation")


def parse_injuries(payload) -> dict[str, dict[str, str]]:
    table: dict[str, dict[str, str]] = {}
    for abbr, row in _rows(payload):
        _put(table, abbr, row.get("athlete") or {}, unavailable_reason(row.get("status"), _fantasy(row)))
    return table


def reported_active(payload) -> dict[str, dict[str, str]]:
    """Players the current injury report lists as Active or Probable.

    Those rows are not questionable and are not out. A later merge uses them
    to drop a stale Questionable or Out tag.
    """
    table: dict[str, dict[str, str]] = {}
    for abbr, row in _rows(payload):
        status = str(row.get("status") or "").strip()
        if status.lower() not in {"active", "probable"}:
            continue
        if unavailable_reason(status, _fantasy(row)) or questionable_label(status, _fantasy(row)):
            continue
        _put(table, abbr, row.get("athlete") or {}, "Active")
    return table


def parse_questionable(payload) -> dict[str, dict[str, str]]:
    """Questionable rows from an injury payload, keyed by name and ESPN id."""
    table: dict[str, dict[str, str]] = {}
    for abbr, row in _rows(payload):
        _put(table, abbr, row.get("athlete") or {}, questionable_label(row.get("status"), _fantasy(row)))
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


# A dated injury older than this is last month's designation. ESPN leaves it
# on the roster after the player is Active, Day-To-Day, or on the practice squad.
# An undated injury still counts, and a designation from the last 10 days counts.
INJURY_FRESH_SECONDS = 10 * 24 * 60 * 60


def _long_term_designation(injury: dict | None) -> bool:
    """IR, PUP, and NFI stay until ESPN clears them. Age does not make them leftover."""
    injury = injury or {}
    kind = injury.get("type") if isinstance(injury.get("type"), dict) else {}
    text = f"{injury.get('status') or ''} {kind.get('description') or ''} {kind.get('abbreviation') or ''}".lower()
    return (
        "injured reserve" in text
        or "pup" in text
        or "nfi" in text
        or "physically unable" in text
        or "exempt" in text
        or "commissioner" in text
        or "reserve-cel" in text
        or "reserve/cel" in text
        or text.strip() in {"ir", "cel", "susp"}
        or " ir" in f" {text} "
    )


def _injury_is_current(injury: dict | None, now=None) -> bool:
    from datetime import datetime, timezone

    if _long_term_designation(injury):
        return True
    stamp = (injury or {}).get("date")
    if not stamp:
        return True
    text = str(stamp).replace("Z", "+00:00")
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return True
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    moment = now or datetime.now(timezone.utc)
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return (moment - parsed).total_seconds() <= INJURY_FRESH_SECONDS


def _injury_text(item: dict | None) -> str:
    bits = []
    for injury in (item or {}).get("injuries") or []:
        if not _injury_is_current(injury):
            continue
        bits.append(str(injury.get("status") or ""))
        kind = injury.get("type") or {}
        if isinstance(kind, dict):
            bits.append(str(kind.get("description") or kind.get("abbreviation") or ""))
    return " ".join(bit for bit in bits if bit).strip()


def _soft_status(named: str) -> bool:
    """Day-To-Day and Questionable are not Out, even inside the IR roster group."""
    text = str(named or "").strip().lower()
    return text in {"day-to-day", "day to day", "questionable", "probable"}


def _group_name(group: dict) -> str:
    position = group.get("position")
    if isinstance(position, str):
        return position
    return ((position or {}).get("abbreviation") or "")


def roster_reason(item: dict, group_name: str, *, long_term: bool = False) -> str | None:
    """Out / IR / Doubtful for one roster row. Day-To-Day and Questionable stay available.

    A blank name inside injuredReserveOrOut is still reserve. An injury array
    that says Injured Reserve wins over a Day-To-Day status name. Weekly Out
    is omitted when `long_term` is set.
    """
    named = ((item.get("status") or {}).get("name") or "")
    injury = _injury_text(item)
    injury_reason = unavailable_reason(injury)
    named_reason = unavailable_reason(named)
    if long_term:
        if injury_reason == "Injured Reserve" or named_reason == "Injured Reserve":
            return "Injured Reserve"
        if _soft_status(named) or "questionable" in injury.lower():
            return None
        if named_reason in {"Out", "Doubtful", "Inactive"}:
            return None
        if group_name == "suspended" or "suspended" in named.lower():
            return "Inactive"
        if group_name == "injuredReserveOrOut":
            return "Injured Reserve"
        return None
    reason = injury_reason or named_reason
    if reason:
        return reason
    if _soft_status(named) or "questionable" in injury.lower():
        return None
    if group_name == "suspended":
        return "Inactive"
    if group_name == "injuredReserveOrOut":
        return "Injured Reserve"
    return None


def parse_roster(payload) -> dict[str, dict[str, str]]:
    """Roster rows ESPN files under injured reserve, PUP, NFI, or suspension.

    Matches dashboard/api/statusCore.js parseRosterOut: the injured-reserve
    and suspended groups count even when the status name is blank. Day-To-Day
    and Questionable players in that group stay available unless an injury
    row says otherwise. An active or questionable player in a normal group
    stays available.
    """
    team = (payload or {}).get("team") or {}
    abbr = team_abbr(team)
    table: dict[str, dict[str, str]] = {}
    if not abbr:
        return table
    for group in (payload or {}).get("athletes") or []:
        group_name = _group_name(group)
        for item in group.get("items") or []:
            _put(table, abbr, item, roster_reason(item, group_name))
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
                    if not _injury_is_current(injury):
                        continue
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


def questionable_from_roster(payload) -> dict[str, dict[str, str]]:
    team = (payload or {}).get("team") or {}
    abbr = team_abbr(team)
    table: dict[str, dict[str, str]] = {}
    if not abbr:
        return table
    for group in (payload or {}).get("athletes") or []:
        for item in group.get("items") or []:
            named = ((item.get("status") or {}).get("name") or "")
            injury = _injury_text(item)
            _put(table, abbr, item, questionable_label(injury) or questionable_label(named))
    return table


def questionable_from_depth(payload) -> dict[str, dict[str, str]]:
    abbr = team_abbr((payload or {}).get("team") or {})
    table: dict[str, dict[str, str]] = {}
    if not abbr:
        return table
    for chart in (payload or {}).get("depthchart") or []:
        for block in (chart.get("positions") or {}).values():
            for athlete in (block or {}).get("athletes") or []:
                for injury in athlete.get("injuries") or []:
                    status = injury.get("status") or ((injury.get("type") or {}).get("description") or "")
                    _put(table, abbr, athlete, questionable_label(status))
    return table


def _long_term_reason(named: str, forced_ir: bool, forced_susp: bool, injury: str = "") -> str | None:
    """Roster IR, PUP, NFI, or suspension. A weekly Out, Day-To-Day, or Questionable stays off this list."""
    return roster_reason(
        {"status": {"name": named}, "injuries": ([{"status": injury}] if injury else [])},
        "suspended" if forced_susp else ("injuredReserveOrOut" if forced_ir else ""),
        long_term=True,
    )


def parse_long_term_roster(payload) -> dict[str, dict[str, str]]:
    """Season-long roster statuses. Weekly Out and Questionable are left for game day."""
    team = (payload or {}).get("team") or {}
    abbr = team_abbr(team)
    table: dict[str, dict[str, str]] = {}
    if not abbr:
        return table
    for group in (payload or {}).get("athletes") or []:
        group_name = _group_name(group)
        for item in group.get("items") or []:
            _put(table, abbr, item, roster_reason(item, group_name, long_term=True))
    return table


_ACTIVE_GROUPS = {"offense", "defense", "specialTeam"}
_SKILL_KEYS = {"qb": "QB", "rb": "RB", "te": "TE", "fb": "FB"}


def parse_active_roster(payload) -> dict[str, set[str]]:
    """Names and ESPN ids on the 53-man roster. Practice squad and true IR stay out.

    Day-To-Day and Questionable players are active even when ESPN files them
    in injuredReserveOrOut. A player whose injury row says Out, Doubtful, or
    Injured Reserve is not active.
    """
    team = (payload or {}).get("team") or {}
    abbr = team_abbr(team)
    found: set[str] = set()
    if not abbr:
        return {}
    for group in (payload or {}).get("athletes") or []:
        group_name = _group_name(group)
        for item in group.get("items") or []:
            if group_name == "practiceSquad":
                continue
            if group_name not in _ACTIVE_GROUPS and roster_reason(item, group_name):
                continue
            if group_name in _ACTIVE_GROUPS and roster_reason(item, group_name) in {"Out", "Doubtful", "Injured Reserve", "Inactive"}:
                continue
            key = name_key(item.get("displayName"))
            if key:
                found.add(key)
            if item.get("id") is not None and str(item.get("id")).strip():
                found.add(str(item.get("id")).strip())
    return {abbr: found}


def parse_depth_roles(payload) -> dict[str, dict[str, str]]:
    """ESPN skill-position order, WR1/WR2/WR3 from the slot lists and the rest by chart order."""
    abbr = team_abbr((payload or {}).get("team") or {})
    if not abbr:
        return {}
    chart = None
    for block in (payload or {}).get("depthchart") or []:
        name = str(block.get("name") or "")
        positions = block.get("positions") or {}
        if "wr1" in positions or "WR" in name:
            chart = positions
            break
    if chart is None and (payload or {}).get("depthchart"):
        chart = (payload.get("depthchart") or [{}])[0].get("positions") or {}
    if not chart:
        return {abbr: {}}
    roles: dict[str, str] = {}

    def put(athlete, role: str) -> None:
        key = name_key((athlete or {}).get("displayName"))
        if key and key not in roles:
            roles[key] = role

    for key, label in _SKILL_KEYS.items():
        for index, athlete in enumerate((chart.get(key) or {}).get("athletes") or [], start=1):
            put(athlete, f"{label}{index}")
    primaries = []
    backups = []
    for slot in ("wr1", "wr2", "wr3"):
        athletes = (chart.get(slot) or {}).get("athletes") or []
        if athletes:
            primaries.append((slot.upper(), athletes[0]))
            backups.extend(athletes[1:])
    for slot, athlete in primaries:
        put(athlete, slot)
    number = 4
    for athlete in backups:
        put(athlete, f"WR{number}")
        number += 1
    return {abbr: roles}


def parse_long_term_depth(payload) -> dict[str, dict[str, str]]:
    """Depth-chart rows that are injured reserve, PUP, or NFI. Weekly Out is skipped."""
    abbr = team_abbr((payload or {}).get("team") or {})
    table: dict[str, dict[str, str]] = {}
    if not abbr:
        return table
    for chart in (payload or {}).get("depthchart") or []:
        for block in (chart.get("positions") or {}).values():
            for athlete in (block or {}).get("athletes") or []:
                for injury in athlete.get("injuries") or []:
                    status = injury.get("status") or ((injury.get("type") or {}).get("description") or "")
                    if unavailable_reason(status) == "Injured Reserve":
                        _put(table, abbr, athlete, "Injured Reserve")
    return table


def _without_ruled_out(questionable: dict, unavailable: dict) -> dict:
    """A player already ruled out is not also held as questionable."""
    kept = {}
    for abbr, players in (questionable or {}).items():
        gone = (unavailable or {}).get(abbr) or {}
        remain = {key: status for key, status in (players or {}).items() if key not in gone}
        if remain:
            kept[abbr] = remain
    return kept


def fetch_availability(today: date, get_json=fetch_json, long_term: bool = False) -> Availability:
    """League Out/IR list, today's game reports, and each team's roster.

    The weekly build and the game-day refresh both use the full list: Out,
    Inactive, Doubtful, and roster IR/PUP/NFI/suspension. `long_term` keeps
    only the roster IR group, for a caller that still wants that narrower map.
    Questionable is carried on `questionable` and is not part of the map
    (empty when `long_term` is set).
    """
    failure = None
    try:
        league_payload = get_json(LEAGUE_URL)
        league = parse_injuries(league_payload)
    except Exception as exc:  # noqa: BLE001 — do not rebuild boards without this list
        failure = exc
        if not long_term:
            raise SystemExit(f"ESPN injuries could not be fetched ({exc}). Game-day boards were not changed.") from exc
        print(f"ESPN injuries could not be fetched ({exc}).")
        league_payload = {}
        league = {}
    try:
        board = get_json(SCOREBOARD_URL.format(ymd=today.strftime("%Y%m%d")))
    except Exception as exc:  # noqa: BLE001 — the league list still applies
        failure = exc
        print(f"ESPN scoreboard could not be fetched ({exc}). Using the league injury list only.")
        board = None
    if long_term and not league_payload and board is None:
        raise SystemExit(f"ESPN availability could not be fetched ({failure}). No injury statuses were invented.")
    game_tables = []
    questionable_tables = []
    if not long_term:
        questionable_tables.append(parse_questionable(league_payload))
    for event in (board or {}).get("events") or []:
        event_id = event.get("id")
        if not event_id:
            continue
        try:
            summary = get_json(SUMMARY_URL.format(event_id=event_id))
        except Exception as exc:  # noqa: BLE001
            print(f"ESPN summary {event_id} could not be fetched ({exc}).")
            continue
        if long_term:
            continue
        game_tables.append(parse_injuries(summary))
        questionable_tables.append(parse_questionable(summary))
    rosters = []
    roster_payloads = []
    depth_payloads = []
    for team_id in _team_ids(league_payload, board):
        roster = None
        depth = None
        try:
            roster = get_json(ROSTER_URL.format(team_id=team_id))
        except Exception as exc:  # noqa: BLE001 — roster is extra; the injury report still applies
            print(f"ESPN roster {team_id} could not be fetched ({exc}). Injury report still applies.")
        try:
            depth = get_json(DEPTH_URL.format(team_id=team_id))
        except Exception as exc:  # noqa: BLE001
            print(f"ESPN depth chart {team_id} could not be fetched ({exc}). Injury report still applies.")
        if roster is not None:
            roster_payloads.append(roster)
        if depth is not None:
            depth_payloads.append(depth)
        if long_term:
            if roster is not None:
                rosters.append(parse_long_term_roster(roster))
            if depth is not None:
                rosters.append(parse_long_term_depth(depth))
            continue
        if roster is not None:
            rosters.append(parse_roster(roster))
            questionable_tables.append(questionable_from_roster(roster))
        if depth is not None:
            rosters.append(parse_depth(depth))
            questionable_tables.append(questionable_from_depth(depth))
    active: dict[str, set[str]] = {}
    for payload in roster_payloads:
        active.update(parse_active_roster(payload))
    depth_roles: dict[str, dict[str, str]] = {}
    for payload in depth_payloads:
        depth_roles.update(parse_depth_roles(payload))
    if long_term:
        result = Availability(merge_availability(*rosters), {})
    else:
        unavailable = merge_availability(league, *game_tables, *rosters)
        result = Availability(unavailable, _without_ruled_out(merge_availability(*questionable_tables), unavailable))
    result.active = active
    result.depth_roles = depth_roles
    return result
