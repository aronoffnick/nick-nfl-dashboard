"""Matchup Lab v3 enrichments from free public 2026 HTML pages.

Sharp Football coverage schemes, Sharp Football positional YPT allowed, and
SumerSports WR/TE route efficiency. No paid APIs and no API keys. A failed
fetch logs a warning and leaves the affected fields null.
"""
from __future__ import annotations

import html as htmlmod
import math
import re
import urllib.request
from datetime import datetime, timezone
from html.parser import HTMLParser

from nflboard.aliases import alias_keys
from nflboard.logic import name_key

UTC = timezone.utc
CHROME_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
SHARP_SCHEMES_URL = "https://www.sharpfootballanalysis.com/stats-nfl/nfl-coverage-schemes/"
SHARP_POSITION_URL = "https://www.sharpfootballanalysis.com/stats-nfl/nfl-coverage-stats-by-position/"
SUMER_WR_URL = "https://sumersports.com/players/wide-receiver/"
SUMER_TE_URL = "https://sumersports.com/players/tight-end/"
NFL_TEAMS = (
    "ARI", "ATL", "BAL", "BUF", "CAR", "CHI", "CIN", "CLE", "DAL", "DEN", "DET", "GB",
    "HOU", "IND", "JAX", "KC", "LAC", "LAR", "LV", "MIA", "MIN", "NE", "NO", "NYG",
    "NYJ", "PHI", "PIT", "SEA", "SF", "TB", "TEN", "WSH",
)
TEAM_FROM_NAME = {
    "arizona cardinals": "ARI", "atlanta falcons": "ATL", "baltimore ravens": "BAL",
    "buffalo bills": "BUF", "carolina panthers": "CAR", "chicago bears": "CHI",
    "cincinnati bengals": "CIN", "cleveland browns": "CLE", "dallas cowboys": "DAL",
    "denver broncos": "DEN", "detroit lions": "DET", "green bay packers": "GB",
    "houston texans": "HOU", "indianapolis colts": "IND", "jacksonville jaguars": "JAX",
    "kansas city chiefs": "KC", "las vegas raiders": "LV", "los angeles chargers": "LAC",
    "los angeles rams": "LAR", "miami dolphins": "MIA", "minnesota vikings": "MIN",
    "new england patriots": "NE", "new orleans saints": "NO", "new york giants": "NYG",
    "new york jets": "NYJ", "philadelphia eagles": "PHI", "pittsburgh steelers": "PIT",
    "seattle seahawks": "SEA", "san francisco 49ers": "SF", "tampa bay buccaneers": "TB",
    "tennessee titans": "TEN", "washington commanders": "WSH",
}
TEAM_ALIASES = {
    "LA": "LAR", "LAR": "LAR", "WAS": "WSH", "WSH": "WSH", "JAC": "JAX", "JAX": "JAX",
    "ARZ": "ARI", "ARI": "ARI", "BLT": "BAL", "BAL": "BAL", "CLV": "CLE", "CLE": "CLE",
    "HST": "HOU", "HOU": "HOU",
}
SCHEME_RANK_CONVENTION = "1 = highest rate"
YPT_RANK_CONVENTION = "1 = highest YPT allowed (most favorable for offense / softest defense)"
ROUTE_FIELDS = (
    "routesRun", "yprr", "tprr", "targetSharePct", "adot", "yac", "catchPct", "totalEpa",
)
MONTHS = {
    "january": "Jan", "february": "Feb", "march": "Mar", "april": "Apr",
    "may": "May", "june": "Jun", "july": "Jul", "august": "Aug",
    "september": "Sep", "october": "Oct", "november": "Nov", "december": "Dec",
    "jan": "Jan", "feb": "Feb", "mar": "Mar", "apr": "Apr", "jun": "Jun",
    "jul": "Jul", "aug": "Aug", "sep": "Sep", "sept": "Sep", "oct": "Oct",
    "nov": "Nov", "dec": "Dec",
}


def canon_team(value) -> str | None:
    if value is None or (isinstance(value, float) and math.isnan(value)):
        return None
    text = str(value).strip().upper()
    if not text or text == "NAN":
        return None
    if text in TEAM_ALIASES:
        return TEAM_ALIASES[text]
    named = TEAM_FROM_NAME.get(str(value).strip().lower())
    if named:
        return named
    return text if text in NFL_TEAMS else TEAM_ALIASES.get(text, text if len(text) <= 3 else None)


def optional_num(value, places=3):
    if value is None or value == "":
        return None
    if isinstance(value, str):
        text = htmlmod.unescape(value).strip().replace(",", "").replace("%", "")
        if not text or text in {"—", "-", "–"}:
            return None
        value = text
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if math.isnan(number) or math.isinf(number):
        return None
    if places is None:
        return number
    return round(number, places)


def optional_int(value):
    number = optional_num(value, places=None)
    if number is None:
        return None
    return int(round(number))


def rank_high_best(values: dict[str, float]) -> dict[str, int]:
    clean = {team: float(value) for team, value in values.items() if value is not None}
    ordered = sorted(clean.items(), key=lambda item: (-item[1], item[0]))
    return {team: rank for rank, (team, _) in enumerate(ordered, start=1)}


def parse_updated_label(html: str, fallback: str | None = None) -> str | None:
    text = html or ""
    match = re.search(r"Updated:\s*([A-Za-z]+)\s+(\d{1,2})(?:,\s*(\d{4}))?", text)
    if match:
        month = MONTHS.get(match.group(1).lower(), match.group(1)[:3].title())
        return f"{month} {int(match.group(2))}"
    match = re.search(r">((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2}(?:,\s*\d{4})?)<", text)
    if match:
        raw = match.group(1).replace(".", "")
        parts = raw.replace(",", "").split()
        month = MONTHS.get(parts[0].lower(), parts[0][:3].title())
        return f"{month} {int(parts[1])}"
    if re.search(r"2026 Season", text):
        return "2026 Season"
    return fallback


class _TableParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.tables: list[list[list[str]]] = []
        self._table: list[list[str]] | None = None
        self._row: list[str] | None = None
        self._cell: list[str] | None = None
        self._skip = 0

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style"}:
            self._skip += 1
            return
        if self._skip:
            return
        if tag == "table":
            self._table = []
        elif tag == "tr" and self._table is not None:
            self._row = []
        elif tag in {"td", "th"} and self._row is not None:
            self._cell = []

    def handle_endtag(self, tag):
        if tag in {"script", "style"} and self._skip:
            self._skip -= 1
            return
        if self._skip:
            return
        if tag in {"td", "th"} and self._cell is not None and self._row is not None:
            self._row.append(re.sub(r"\s+", " ", "".join(self._cell)).strip())
            self._cell = None
        elif tag == "tr" and self._row is not None and self._table is not None:
            if any(self._row):
                self._table.append(self._row)
            self._row = None
        elif tag == "table" and self._table is not None:
            self.tables.append(self._table)
            self._table = None

    def handle_data(self, data):
        if self._skip or self._cell is None:
            return
        self._cell.append(data)


def _parse_tables(html: str) -> list[list[list[str]]]:
    parser = _TableParser()
    parser.feed(html or "")
    parser.close()
    return parser.tables


def _header_index(header: list[str], *needles: str) -> int | None:
    lowered = [re.sub(r"\s+", " ", cell).strip().lower() for cell in header]
    for needle in needles:
        target = needle.lower()
        for index, cell in enumerate(lowered):
            if cell == target or target in cell:
                return index
    return None


def parse_sharp_coverage_schemes(html: str) -> dict:
    tables = _parse_tables(html)
    chosen = None
    for table in tables:
        if not table:
            continue
        header = table[0]
        if _header_index(header, "man rate") is not None and _header_index(header, "zone rate") is not None:
            chosen = table
            break
    teams = {}
    if chosen:
        header = chosen[0]
        team_i = _header_index(header, "team") or 0
        man_i = _header_index(header, "man rate")
        zone_i = _header_index(header, "zone rate")
        closed_i = _header_index(header, "middle closed rate")
        open_i = _header_index(header, "middle open rate")
        for row in chosen[1:]:
            if max(filter(lambda n: n is not None, [team_i, man_i, zone_i, closed_i, open_i]), default=0) >= len(row):
                continue
            team = canon_team(row[team_i])
            if team not in NFL_TEAMS:
                continue
            teams[team] = {
                "manRatePct": optional_num(row[man_i], 1) if man_i is not None else None,
                "zoneRatePct": optional_num(row[zone_i], 1) if zone_i is not None else None,
                "singleHighRatePct": optional_num(row[closed_i], 1) if closed_i is not None else None,
                "twoHighRatePct": optional_num(row[open_i], 1) if open_i is not None else None,
            }
    _attach_scheme_ranks(teams)
    return {
        "updatedLabel": parse_updated_label(html),
        "teams": teams,
        "teamCount": len(teams),
    }


def parse_sharp_positional_ypt(html: str) -> dict:
    tables = _parse_tables(html)
    chosen = None
    for table in tables:
        if not table:
            continue
        header = table[0]
        if _header_index(header, "ypt allowed wr") is not None:
            chosen = table
            break
    teams = {}
    if chosen:
        header = chosen[0]
        team_i = _header_index(header, "team") or 0
        columns = {
            "wr": _header_index(header, "ypt allowed wr"),
            "te": _header_index(header, "ypt allowed te"),
            "rb": _header_index(header, "ypt allowed rb"),
            "outside": _header_index(header, "ypt allowed outside"),
            "slot": _header_index(header, "ypt allowed slot"),
        }
        for row in chosen[1:]:
            if team_i >= len(row):
                continue
            team = canon_team(row[team_i])
            if team not in NFL_TEAMS:
                continue
            packed = {}
            for key, index in columns.items():
                packed[key] = {
                    "yptAllowed": optional_num(row[index], 1) if index is not None and index < len(row) else None,
                    "rank": None,
                }
            teams[team] = packed
    _attach_ypt_ranks(teams)
    return {
        "updatedLabel": parse_updated_label(html),
        "teams": teams,
        "teamCount": len(teams),
        "rankConvention": YPT_RANK_CONVENTION,
    }


def _attach_scheme_ranks(teams: dict) -> None:
    mapping = {
        "manRatePct": "manRank",
        "zoneRatePct": "zoneRank",
        "singleHighRatePct": "singleHighRank",
        "twoHighRatePct": "twoHighRank",
    }
    for metric, rank_key in mapping.items():
        ranks = rank_high_best({team: row.get(metric) for team, row in teams.items()})
        for team, row in teams.items():
            row[rank_key] = ranks.get(team)
            row["rankConvention"] = SCHEME_RANK_CONVENTION


def _attach_ypt_ranks(teams: dict) -> None:
    for key in ("wr", "te", "rb", "outside", "slot"):
        ranks = rank_high_best({
            team: (row.get(key) or {}).get("yptAllowed")
            for team, row in teams.items()
        })
        for team, row in teams.items():
            if key in row:
                row[key]["rank"] = ranks.get(team)


def _sumer_rows_from_html(html: str) -> list[dict]:
    rows = []
    for block in re.findall(r"<tr[^>]*>([\s\S]*?)</tr>", html or "", flags=re.I):
        name_match = re.search(
            r'hidden md:inline[^>]*>([^<]+)</span>',
            block,
        )
        if not name_match:
            continue
        name = htmlmod.unescape(name_match.group(1)).strip()
        team_match = re.search(r'bg-muted text-xs">([A-Z]{2,3})</span>', block)
        team = canon_team(team_match.group(1)) if team_match else None
        values = re.findall(
            r'justify-end whitespace-nowrap[^>]*>([^<]*)</div>',
            block,
        )
        if len(values) < 11:
            continue
        rows.append({
            "name": name,
            "team": team if team in NFL_TEAMS else None,
            "routesRun": optional_int(values[0]),
            "targetSharePct": optional_num(values[3], 2),
            "yac": optional_num(values[5], 1),
            "adot": optional_num(values[6], 2),
            "catchPct": optional_num(values[7], 2),
            "totalEpa": optional_num(values[8], 2),
            "tprr": optional_num(values[9], 2),
            "yprr": optional_num(values[10], 2),
        })
    return rows


def parse_sumer_receiving(html: str, position: str) -> dict:
    players = _sumer_rows_from_html(html)
    return {
        "updatedLabel": parse_updated_label(html, fallback="2026 Season"),
        "position": position,
        "players": players,
        "playerCount": len(players),
    }


def fetch_html(url: str, timeout: int = 30) -> str:
    request = urllib.request.Request(
        url,
        headers={"User-Agent": CHROME_UA, "Accept": "text/html,application/xhtml+xml"},
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        charset = response.headers.get_content_charset() or "utf-8"
        return response.read().decode(charset, errors="replace")


def _source_stamp(name: str, url: str, updated: str | None, fetched_at: str, ok: bool, extra: dict | None = None) -> dict:
    stamp = {
        "name": name,
        "url": url,
        "updatedLabel": updated,
        "fetchedAt": fetched_at,
        "ok": ok,
    }
    if extra:
        stamp.update(extra)
    return stamp


def empty_route_efficiency() -> dict:
    return {field: None for field in ROUTE_FIELDS} | {"source": None}


def empty_scheme() -> dict:
    return {
        "manRatePct": None, "zoneRatePct": None, "singleHighRatePct": None, "twoHighRatePct": None,
        "manRank": None, "zoneRank": None, "singleHighRank": None, "twoHighRank": None,
        "rankConvention": SCHEME_RANK_CONVENTION,
    }


def empty_ypt() -> dict:
    packed = {
        key: {"yptAllowed": None, "rank": None}
        for key in ("wr", "te", "rb", "outside", "slot")
    }
    packed["rankConvention"] = YPT_RANK_CONVENTION
    return packed


def load_v3_sources(fetcher=fetch_html, now: datetime | None = None) -> dict:
    fetched_at = (now or datetime.now(tz=UTC)).astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    sources = {}
    schemes = {"updatedLabel": None, "teams": {}, "teamCount": 0}
    positional = {"updatedLabel": None, "teams": {}, "teamCount": 0, "rankConvention": YPT_RANK_CONVENTION}
    wr = {"updatedLabel": None, "players": [], "playerCount": 0}
    te = {"updatedLabel": None, "players": [], "playerCount": 0}

    def _load(key, name, url, parser):
        try:
            html = fetcher(url)
            parsed = parser(html)
            sources[key] = _source_stamp(name, url, parsed.get("updatedLabel"), fetched_at, True, {
                "teamCount": parsed.get("teamCount"),
                "playerCount": parsed.get("playerCount"),
            })
            return parsed
        except Exception as exc:  # noqa: BLE001 — future runs must not crash
            print(f"warning: {name} fetch/parse failed ({exc}); leaving v3 fields null")
            sources[key] = _source_stamp(name, url, None, fetched_at, False)
            return None

    parsed = _load("sharpCoverageSchemes", "Sharp Football Analysis Coverage Schemes", SHARP_SCHEMES_URL, parse_sharp_coverage_schemes)
    if parsed:
        schemes = parsed
    parsed = _load("sharpPositionalYpt", "Sharp Football Analysis Positional Coverage Stats", SHARP_POSITION_URL, parse_sharp_positional_ypt)
    if parsed:
        positional = parsed
    parsed = _load("sumerWideReceiver", "SumerSports Wide Receiver Efficiency", SUMER_WR_URL, lambda html: parse_sumer_receiving(html, "WR"))
    if parsed:
        wr = parsed
    parsed = _load("sumerTightEnd", "SumerSports Tight End Efficiency", SUMER_TE_URL, lambda html: parse_sumer_receiving(html, "TE"))
    if parsed:
        te = parsed
    return {
        "fetchedAt": fetched_at,
        "externalSources": sources,
        "schemes": schemes,
        "positional": positional,
        "receivers": wr.get("players", []) + te.get("players", []),
        "sumerUpdatedLabel": wr.get("updatedLabel") or te.get("updatedLabel") or "2026 Season",
    }


def _first_last(name: str) -> tuple[str, str]:
    parts = name_key(name).split()
    if not parts:
        return "", ""
    if len(parts) == 1:
        return parts[0], parts[0]
    return parts[0], parts[-1]


def _route_index(players: list[dict]) -> dict:
    by_team_name: dict[tuple[str, str], dict] = {}
    by_name: dict[str, list[dict]] = {}
    by_team_last: dict[tuple[str, str], list[dict]] = {}
    by_team_rows: dict[str, list[dict]] = {}
    for row in players:
        key = name_key(row.get("name"))
        if not key:
            continue
        team = canon_team(row.get("team"))
        first, last = _first_last(row.get("name") or "")
        if team:
            by_team_name[(team, key)] = row
            by_team_last.setdefault((team, last), []).append(row)
            by_team_rows.setdefault(team, []).append(row)
        by_name.setdefault(key, []).append(row)
        for alias in alias_keys(key):
            by_name.setdefault(alias, []).append(row)
            if team:
                by_team_name.setdefault((team, alias), row)
    return {
        "byTeamName": by_team_name,
        "byName": by_name,
        "byTeamLast": by_team_last,
        "byTeamRows": by_team_rows,
    }


def _unique(rows: list[dict] | None) -> dict | None:
    if not rows:
        return None
    ids = {id(row) for row in rows}
    if len(ids) == 1:
        return rows[0]
    return None


def lookup_route_efficiency(index: dict, team: str, name: str) -> dict:
    key = name_key(name)
    canon = canon_team(team)
    first, last = _first_last(name)
    row = None
    candidates = [key, *alias_keys(key)]
    if canon:
        for candidate in candidates:
            row = index["byTeamName"].get((canon, candidate))
            if row:
                break
        if row is None and last:
            same_last = index["byTeamLast"].get((canon, last)) or []
            row = _unique(same_last)
            if row is None and first:
                initial = [
                    item for item in same_last
                    if _first_last(item.get("name") or "")[0][:1] == first[:1]
                    and (
                        _first_last(item.get("name") or "")[0].startswith(first)
                        or first.startswith(_first_last(item.get("name") or "")[0])
                    )
                ]
                row = _unique(initial)
    if row is None and key:
        matches = []
        for candidate in candidates:
            matches.extend(index["byName"].get(candidate) or [])
        row = _unique(matches)
        if row is None and canon:
            row = _unique([item for item in matches if canon_team(item.get("team")) in {canon, None}])
    if not row:
        return empty_route_efficiency()
    packed = {field: row.get(field) for field in ROUTE_FIELDS}
    packed["source"] = "SumerSports 2026"
    return packed


def _attach_route(card: dict, offense: str, index: dict) -> dict:
    out = dict(card)
    position = str(out.get("position") or "").upper()
    if position in {"WR", "TE"}:
        out["routeEfficiency"] = lookup_route_efficiency(index, offense, out.get("name") or "")
    return out


def attach_v3(payload: dict, sources: dict | None = None) -> dict:
    loaded = sources or load_v3_sources()
    schemes = (loaded.get("schemes") or {}).get("teams") or {}
    positional = (loaded.get("positional") or {}).get("teams") or {}
    index = _route_index(loaded.get("receivers") or [])
    lab = dict(payload.get("matchupLab") or {})
    games = {}
    for key, game in (lab.get("games") or {}).items():
        packed = dict(game)
        for side_name in ("awayOffense", "homeOffense"):
            side = dict(game[side_name])
            defense = canon_team(side.get("defense"))
            overlay = dict(side.get("tacticalOverlay") or {})
            overlay["coverageScheme"] = dict(schemes.get(defense) or empty_scheme())
            ypt_src = positional.get(defense) or empty_ypt()
            overlay["positionalYpt"] = {
                key: (dict(value) if isinstance(value, dict) else value)
                for key, value in ypt_src.items()
            }
            overlay["positionalYpt"]["rankConvention"] = overlay["positionalYpt"].get("rankConvention") or YPT_RANK_CONVENTION
            side["tacticalOverlay"] = overlay
            offense = side.get("offense")
            side["players"] = {
                slot: _attach_route(card, offense, index)
                for slot, card in (side.get("players") or {}).items()
            }
            backups = {}
            for zone, rows in (side.get("backups") or {}).items():
                backups[zone] = [_attach_route(row, offense, index) for row in rows]
            side["backups"] = backups
            packed[side_name] = side
        games[key] = packed
    lab["games"] = games
    lab["schemaVersion"] = 3
    lab["heldForV3"] = [
        "Cover 1/2/3/4 play-call labels (only man/zone and 1-high/2-high rates are sourced)",
    ]
    out = dict(payload)
    out["matchupLab"] = lab
    stamps = loaded.get("externalSources") or {}
    if "sumerWideReceiver" in stamps or "sumerTightEnd" in stamps:
        stamps = dict(stamps)
        stamps["sumerSports"] = {
            "name": "SumerSports WR & TE Receiving Efficiency",
            "url": SUMER_WR_URL,
            "urls": [SUMER_WR_URL, SUMER_TE_URL],
            "updatedLabel": loaded.get("sumerUpdatedLabel") or "2026 Season",
            "fetchedAt": loaded.get("fetchedAt"),
            "ok": bool((stamps.get("sumerWideReceiver") or {}).get("ok") or (stamps.get("sumerTightEnd") or {}).get("ok")),
        }
    out["externalSources"] = stamps
    meta = dict(out.get("meta") or {})
    meta["schemaVersion"] = 3
    sources_meta = dict(meta.get("sources") or {})
    sources_meta["sharpCoverageSchemes"] = SHARP_SCHEMES_URL
    sources_meta["sharpPositionalYpt"] = SHARP_POSITION_URL
    sources_meta["sumerSports"] = f"{SUMER_WR_URL} and {SUMER_TE_URL}"
    meta["sources"] = sources_meta
    methodology = str(meta.get("methodology") or "")
    methodology = methodology.replace(
        " Coverage shells and alignment stay held for v3 because pbp_participation_2026 is unavailable.",
        "",
    )
    if "Matchup Lab v3" not in methodology:
        methodology += (
            " Matchup Lab v3 adds Sharp Football man/zone and 1-high/2-high coverage rates, "
            "Sharp Football positional yards per target allowed, and SumerSports WR/TE route efficiency. "
            "Coverage-scheme ranks use 1 = highest rate. Positional YPT ranks use 1 = highest YPT allowed. "
            "Unmatched players stay null. Cover 1/2/3/4 play calls are never inferred."
        )
    meta["methodology"] = methodology.strip()
    out["meta"] = meta
    return out
