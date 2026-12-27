"""Matchup Lab v3.1: free Edgehalla WR/CB likely matchups and CB coverage stats.

Uses two public SSR HTML pages. No paid APIs and no API keys. A failed live
fetch falls back to the repo Week 16 fixtures when those files parse, and the
source stamp records that fallback instead of a fresh successful fetch.
"""
from __future__ import annotations

import html as htmlmod
import json
import re
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from nflboard.aliases import alias_keys
from nflboard.logic import name_key
from prop_zones_v3 import (
    CHROME_UA,
    NFL_TEAMS,
    canon_team,
    optional_int,
    optional_num,
    _header_index,
    _parse_tables,
)

UTC = timezone.utc
EDGEHALLA_MATCHUPS_URL = "https://www.edgehalla.com/nfl/cornerbacks/matchups"
EDGEHALLA_CORNERS_URL = "https://www.edgehalla.com/nfl/cornerbacks"
EDGEHALLA_FIXTURE_DIR = Path(__file__).resolve().parent / "tests" / "fixtures"
EDGEHALLA_MATCHUPS_FIXTURE = "edgehalla-wr-cb-matchups.html"
EDGEHALLA_CORNERS_FIXTURE = "edgehalla-cornerbacks.html"
EDGEHALLA_FIXTURE_META = "edgehalla-source.json"
EDGEHALLA_FIXTURE_SOURCE = (
    "pipeline/tests/fixtures/edgehalla-wr-cb-matchups.html and "
    "pipeline/tests/fixtures/edgehalla-cornerbacks.html"
)
SHADOW_MAN_RATE = 28.0
SHADOW_MAN_RANK = 10
SHADOW_ELITE_RANK = 25
SHADOW_ELITE_YPT = 6.8
SHADOW_ELITE_RATING = 82.0
SHADOW_ELITE_TARGETS = 30
CB_NICKNAMES = {
    "dax hill": "daxton hill",
    "dru phillips": "andru phillips",
    "pat surtain": "patrick surtain",
    "juju brents": "julius brents",
    "mike jackson": "michael jackson",
}
CORNER_BLOCK = re.compile(
    r"(?P<name>.+?)\s*\(\s*(?P<spot>Left corner|Right corner|Nickel \(slot\))\s*,\s*"
    r"(?P<tgt>\d+)\s*tgt\s*,\s*(?P<rating>\d+(?:\.\d+)?)\s*rating"
    r"(?:\s*,\s*#(?P<rank>\d+)\s*/\s*(?P<total>\d+))?\s*\)",
    re.I,
)
ALIGN_RE = re.compile(
    r"^(?P<align>Left outside|Right outside|Slot|Outside)\s*(?:\((?P<basis>[^)]+)\))?",
    re.I,
)
GAME_RE = re.compile(
    r"^\s*(?P<team>[A-Z]{2,3})\s+vs\.?\s+(?P<opp>[A-Z]{2,3})",
    re.I,
)
TIER_RE = re.compile(r"(Favorable|Neutral|Tough)", re.I)
WEEK_RE = re.compile(r"Week\s+(\d+)\s+(20\d{2})", re.I)
CHECKPOINT_MARKERS = ("vercel security checkpoint", "x-vercel-challenge", "too many requests")


def fetch_html(url: str, timeout: int = 30) -> str:
    request = urllib.request.Request(
        url,
        headers={"User-Agent": CHROME_UA, "Accept": "text/html,application/xhtml+xml"},
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        charset = response.headers.get_content_charset() or "utf-8"
        html = response.read().decode(charset, errors="replace")
    if looks_blocked(html):
        raise RuntimeError(f"blocked or checkpoint HTML from {url}")
    return html


def looks_blocked(html: str) -> bool:
    text = (html or "")[:4000].lower()
    return any(marker in text for marker in CHECKPOINT_MARKERS) and "<table" not in (html or "").lower()


def parse_week_label(html: str, fallback: str = "Week 16 2026") -> str:
    match = WEEK_RE.search(html or "")
    if match:
        return f"Week {int(match.group(1))} {match.group(2)}"
    if re.search(r"2026\s*[·.]\s*Week\s*16", html or "", re.I):
        return "Week 16 2026"
    return fallback


def _clean_cell(value: str) -> str:
    text = htmlmod.unescape(value or "")
    text = text.replace("↕", "").replace("▲", "").replace("▼", "")
    return re.sub(r"\s+", " ", text).strip()


def parse_alignment(value: str) -> tuple[str | None, str | None]:
    text = _clean_cell(value)
    match = ALIGN_RE.match(text)
    if not match:
        return (text or None), None
    align = match.group("align")
    if align.lower() == "left outside":
        align = "Left outside"
    elif align.lower() == "right outside":
        align = "Right outside"
    elif align.lower() == "slot":
        align = "Slot"
    else:
        align = "Outside"
    basis = (match.group("basis") or "").strip().lower() or None
    return align, basis


def parse_likely_corners(value: str) -> list[dict]:
    text = _clean_cell(value)
    rows = []
    for match in CORNER_BLOCK.finditer(text):
        rows.append({
            "name": match.group("name").strip(),
            "spot": match.group("spot"),
            "targets": optional_int(match.group("tgt")),
            "rating": optional_num(match.group("rating"), 1),
            "rank": optional_int(match.group("rank")),
            "rankTotal": optional_int(match.group("total")),
        })
    return rows


def parse_game(value: str) -> tuple[str | None, str | None]:
    match = GAME_RE.match(_clean_cell(value).upper().replace(" FINAL", ""))
    if not match:
        return None, None
    return canon_team(match.group("team")), canon_team(match.group("opp"))


def parse_tier(value: str) -> str | None:
    match = TIER_RE.search(_clean_cell(value))
    if not match:
        return None
    return match.group(1).title()


def parse_opp_pts(value: str) -> float | None:
    text = _clean_cell(value)
    match = re.match(r"(\d+(?:\.\d+)?)", text)
    return optional_num(match.group(1), 2) if match else None


def parse_edgehalla_matchups(html: str) -> dict:
    tables = _parse_tables(html)
    chosen = None
    for table in tables:
        if table and _header_index(table[0], "likely corner") is not None:
            chosen = table
            break
    rows = []
    if chosen:
        header = [_clean_cell(cell) for cell in chosen[0]]
        rec_i = _header_index(header, "receiver") or 0
        game_i = _header_index(header, "game")
        align_i = _header_index(header, "lines up")
        corner_i = _header_index(header, "likely corner")
        pts_i = _header_index(header, "opp pts")
        tier_i = _header_index(header, "likely matchup")
        for raw in chosen[1:]:
            if rec_i >= len(raw):
                continue
            receiver = _clean_cell(raw[rec_i])
            if not receiver or receiver.lower() == "receiver":
                continue
            team, opponent = parse_game(raw[game_i] if game_i is not None and game_i < len(raw) else "")
            alignment, basis = parse_alignment(raw[align_i] if align_i is not None and align_i < len(raw) else "")
            corners = parse_likely_corners(raw[corner_i] if corner_i is not None and corner_i < len(raw) else "")
            primary = corners[0] if corners else {}
            rows.append({
                "receiver": receiver,
                "team": team,
                "opponent": opponent,
                "alignment": alignment,
                "alignmentBasis": basis,
                "likelyCornerName": primary.get("name"),
                "likelyCornerSpot": primary.get("spot"),
                "cornerTargets": primary.get("targets"),
                "cornerRating": primary.get("rating"),
                "cornerRank": primary.get("rank"),
                "cornerTotal": primary.get("rankTotal"),
                "oppPtsPerTgt": parse_opp_pts(raw[pts_i] if pts_i is not None and pts_i < len(raw) else ""),
                "matchupTier": parse_tier(raw[tier_i] if tier_i is not None and tier_i < len(raw) else ""),
                "likelyCorners": corners,
            })
    return {
        "updatedLabel": parse_week_label(html),
        "rows": rows,
        "matchupRows": len(rows),
    }


def parse_edgehalla_cornerbacks(html: str) -> dict:
    tables = _parse_tables(html)
    chosen = None
    for table in tables:
        if not table:
            continue
        header = [_clean_cell(cell) for cell in table[0]]
        if _header_index(header, "corner") is not None and _header_index(header, "yds/tgt") is not None:
            chosen = table
            break
    rows = []
    if chosen:
        header = [_clean_cell(cell) for cell in chosen[0]]
        name_i = _header_index(header, "corner") or 1
        team_i = _header_index(header, "team")
        spot_i = _header_index(header, "spot")
        tgt_i = _header_index(header, "tgt")
        cmp_i = _header_index(header, "cmp %")
        ypt_i = _header_index(header, "yds/tgt")
        rtg_i = _header_index(header, "rating")
        adot_i = _header_index(header, "adot")
        td_i = _header_index(header, "td")
        int_i = _header_index(header, "int")
        for raw in chosen[1:]:
            if name_i >= len(raw):
                continue
            name = _clean_cell(raw[name_i])
            team = canon_team(raw[team_i] if team_i is not None and team_i < len(raw) else "")
            if not name or team not in NFL_TEAMS:
                continue
            spot = _clean_cell(raw[spot_i]) if spot_i is not None and spot_i < len(raw) else None
            if spot in {"–", "-", "—"}:
                spot = None
            rows.append({
                "name": name,
                "team": team,
                "spot": spot,
                "targets": optional_int(raw[tgt_i] if tgt_i is not None and tgt_i < len(raw) else None),
                "cmpPct": optional_num(raw[cmp_i] if cmp_i is not None and cmp_i < len(raw) else None, 1),
                "yptAllowed": optional_num(raw[ypt_i] if ypt_i is not None and ypt_i < len(raw) else None, 1),
                "passerRatingAllowed": optional_num(raw[rtg_i] if rtg_i is not None and rtg_i < len(raw) else None, 1),
                "adotAllowed": optional_num(raw[adot_i] if adot_i is not None and adot_i < len(raw) else None, 1),
                "tdAllowed": optional_int(raw[td_i] if td_i is not None and td_i < len(raw) else None),
                "intCount": optional_int(raw[int_i] if int_i is not None and int_i < len(raw) else None),
            })
    return {
        "updatedLabel": "2026 season through week 15" if rows else None,
        "rows": rows,
        "cornerbackRows": len(rows),
        "teamCount": len({row["team"] for row in rows}),
    }


def _cb_keys(name: str) -> list[str]:
    key = name_key(name)
    keys = [key, *alias_keys(key)]
    nick = CB_NICKNAMES.get(key)
    if nick:
        keys.append(nick)
        keys.extend(alias_keys(nick))
    # Map stored CB nicknames back to the longer form.
    for short, long in CB_NICKNAMES.items():
        if key == long:
            keys.append(short)
    return [item for item in dict.fromkeys(keys) if item]


def _cb_index(rows: list[dict]) -> dict:
    by_team_name: dict[tuple[str, str], dict] = {}
    by_team: dict[str, list[dict]] = {}
    for row in rows:
        team = canon_team(row.get("team"))
        if not team:
            continue
        by_team.setdefault(team, []).append(row)
        for key in _cb_keys(row.get("name") or ""):
            by_team_name[(team, key)] = row
    return {"byTeamName": by_team_name, "byTeam": by_team}


def lookup_corner(index: dict, team: str | None, name: str | None) -> dict | None:
    canon = canon_team(team)
    if not canon or not name:
        return None
    for key in _cb_keys(name):
        row = index["byTeamName"].get((canon, key))
        if row:
            return row
    last = name_key(name).split()[-1] if name_key(name) else ""
    if last:
        hits = [
            row for row in index["byTeam"].get(canon, [])
            if name_key(row.get("name") or "").split()[-1:] == [last]
        ]
        if len(hits) == 1:
            return hits[0]
    return None


def _matchup_index(rows: list[dict]) -> dict:
    by_team_name: dict[tuple[str, str], dict] = {}
    by_team_last: dict[tuple[str, str], list[dict]] = {}
    for row in rows:
        team = canon_team(row.get("team"))
        key = name_key(row.get("receiver") or "")
        if not team or not key:
            continue
        by_team_name[(team, key)] = row
        for alias in alias_keys(key):
            by_team_name.setdefault((team, alias), row)
        last = key.split()[-1]
        by_team_last.setdefault((team, last), []).append(row)
    return {"byTeamName": by_team_name, "byTeamLast": by_team_last}


def lookup_matchup(index: dict, team: str | None, name: str | None) -> dict | None:
    canon = canon_team(team)
    key = name_key(name or "")
    if not canon or not key:
        return None
    for candidate in [key, *alias_keys(key)]:
        row = index["byTeamName"].get((canon, candidate))
        if row:
            return row
    last = key.split()[-1]
    hits = index["byTeamLast"].get((canon, last)) or []
    unique = {id(row): row for row in hits}
    if len(unique) == 1:
        return next(iter(unique.values()))
    return None


def _quality_ranks(matchups: list[dict]) -> dict[tuple[str, str], dict]:
    ranks = {}
    for row in matchups:
        opponent = canon_team(row.get("opponent"))
        for corner in row.get("likelyCorners") or []:
            name = corner.get("name")
            if not opponent or not name or corner.get("rank") is None:
                continue
            packed = {"rank": corner.get("rank"), "rankTotal": corner.get("rankTotal") or 176}
            for key in _cb_keys(name):
                ranks[(opponent, key)] = packed
    return ranks


def _corner_quality(ranks: dict, team: str, name: str) -> dict:
    for key in _cb_keys(name):
        found = ranks.get((team, key))
        if found:
            return found
    return {"rank": None, "rankTotal": 176}


def is_outside_spot(spot: str | None) -> bool:
    text = (spot or "").lower()
    return "left corner" in text or "right corner" in text


def is_elite_outside_cb(row: dict, quality_rank: int | None) -> bool:
    if not is_outside_spot(row.get("spot")):
        return False
    if quality_rank is not None and quality_rank <= SHADOW_ELITE_RANK:
        return True
    ypt = row.get("yptAllowed")
    rating = row.get("passerRatingAllowed")
    targets = row.get("targets")
    return (
        ypt is not None and rating is not None and targets is not None
        and ypt <= SHADOW_ELITE_YPT
        and rating <= SHADOW_ELITE_RATING
        and targets >= SHADOW_ELITE_TARGETS
    )


def is_man_heavy(scheme: dict | None) -> bool:
    scheme = scheme or {}
    rate = scheme.get("manRatePct")
    rank = scheme.get("manRank")
    return (rate is not None and rate >= SHADOW_MAN_RATE) or (rank is not None and rank <= SHADOW_MAN_RANK)


def cb_unavailable(availability: dict | None, team: str | None, name: str | None) -> bool:
    """True when the CB is Out / IR / Doubtful / Inactive on the live injury map."""
    if not availability or not team or not name:
        return False
    canon = canon_team(team)
    if not canon:
        return False
    out_names = availability.get("outNames") or set()
    for key in _cb_keys(name):
        if (canon, key) in out_names:
            return True
        # availability_index stores name_key(); _cb_keys already includes that form.
        if (canon, name_key(name)) in out_names:
            return True
    return False


def available_matchup(matchup: dict | None, defense: str | None, availability: dict | None) -> dict | None:
    """Keep the first listed Edgehalla CB who is not Out/IR/Doubtful. Else None."""
    if not matchup:
        return None
    opponent = canon_team(matchup.get("opponent"))
    wanted = canon_team(defense)
    if opponent and wanted and opponent != wanted:
        return None
    corners = list(matchup.get("likelyCorners") or [])
    if not corners and matchup.get("likelyCornerName"):
        corners = [{
            "name": matchup.get("likelyCornerName"),
            "spot": matchup.get("likelyCornerSpot"),
            "targets": matchup.get("cornerTargets"),
            "rating": matchup.get("cornerRating"),
            "rank": matchup.get("cornerRank"),
            "rankTotal": matchup.get("cornerTotal"),
        }]
    for corner in corners:
        if cb_unavailable(availability, defense, corner.get("name")):
            continue
        chosen = dict(matchup)
        chosen["likelyCornerName"] = corner.get("name")
        chosen["likelyCornerSpot"] = corner.get("spot")
        chosen["cornerTargets"] = corner.get("targets")
        chosen["cornerRating"] = corner.get("rating")
        chosen["cornerRank"] = corner.get("rank")
        chosen["cornerTotal"] = corner.get("rankTotal")
        return chosen
    return None


def elite_outside_cb(team: str, corners: list[dict], ranks: dict, availability: dict | None = None) -> dict | None:
    elite = []
    for row in corners:
        if cb_unavailable(availability, team, row.get("name")):
            continue
        quality = _corner_quality(ranks, team, row.get("name") or "")
        if is_elite_outside_cb(row, quality.get("rank")):
            elite.append((quality.get("rank") if quality.get("rank") is not None else 999, row.get("yptAllowed") or 99, row, quality))
    if not elite:
        return None
    elite.sort(key=lambda item: (item[0], item[1], item[2].get("name") or ""))
    row = elite[0][2]
    quality = elite[0][3]
    packed = dict(row)
    packed["rank"] = quality.get("rank")
    packed["rankTotal"] = quality.get("rankTotal") or 176
    return packed


def shadow_reason(scheme: dict, corner: dict) -> str:
    rate = scheme.get("manRatePct")
    rank = scheme.get("manRank")
    man_bits = []
    if rate is not None:
        man_bits.append(f"{rate:.1f}% Man")
    if rank is not None:
        man_bits.append(f"#{rank}")
    man = ", ".join(man_bits) if man_bits else "man-heavy"
    ypt = corner.get("yptAllowed")
    rating = corner.get("passerRatingAllowed")
    ypt_txt = f"{ypt:.1f} YPT" if ypt is not None else "YPT n/a"
    rtg_txt = f"{rating:.1f} rtg" if rating is not None else "rtg n/a"
    return (
        f"Man-heavy defense ({man}) + elite outside CB "
        f"({corner.get('name')}, {ypt_txt}, {rtg_txt})"
    )


def build_primary_corner(matchup: dict | None, corner: dict | None) -> dict | None:
    if not matchup or not matchup.get("likelyCornerName"):
        return None
    stats = corner or {}
    return {
        "name": matchup.get("likelyCornerName"),
        "spot": matchup.get("likelyCornerSpot") or stats.get("spot"),
        "alignment": matchup.get("alignment"),
        "alignmentBasis": matchup.get("alignmentBasis"),
        "matchupTier": matchup.get("matchupTier"),
        "targets": stats.get("targets") if stats.get("targets") is not None else matchup.get("cornerTargets"),
        "cmpPct": stats.get("cmpPct"),
        "yptAllowed": stats.get("yptAllowed"),
        "passerRatingAllowed": stats.get("passerRatingAllowed") if stats.get("passerRatingAllowed") is not None else matchup.get("cornerRating"),
        "adotAllowed": stats.get("adotAllowed"),
        "tdAllowed": stats.get("tdAllowed"),
        "intCount": stats.get("intCount"),
        "rank": matchup.get("cornerRank"),
        "rankTotal": matchup.get("cornerTotal") or 176,
        "oppPtsPerTgt": matchup.get("oppPtsPerTgt"),
        "source": "Edgehalla",
    }


def _source_stamp(
    url: str,
    urls: list[str],
    updated: str | None,
    fetched_at: str | None,
    ok: bool,
    extra: dict | None = None,
) -> dict:
    stamp = {
        "name": "Edgehalla Likely WR/CB Matchups & CB Coverage",
        "url": url,
        "urls": urls,
        "updatedLabel": updated,
        "fetchedAt": fetched_at,
        "fetchedAtUnknown": fetched_at is None,
        "ok": ok,
        "fallback": False,
    }
    if extra:
        stamp.update(extra)
    return stamp


def _iso_utc(now: datetime | None = None) -> str:
    stamp = now or datetime.now(tz=UTC)
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=UTC)
    return stamp.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def _known_fetch_time(value) -> str | None:
    """Return a recorded fetch timestamp, or None when the time is unknown."""
    if value is None:
        return None
    text = str(value).strip()
    if not text or text.lower() in {"unknown", "null", "none"}:
        return None
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return None
    return parsed.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def fixture_original_fetched_at(fixture_dir: Path | None = None) -> str | None:
    """Original live-fetch time stored with the fixtures, if the repo recorded one."""
    folder = Path(fixture_dir) if fixture_dir is not None else EDGEHALLA_FIXTURE_DIR
    meta_path = folder / EDGEHALLA_FIXTURE_META
    if not meta_path.exists():
        return None
    try:
        meta = json.loads(meta_path.read_text())
    except (OSError, json.JSONDecodeError, TypeError, ValueError):
        return None
    if not isinstance(meta, dict):
        return None
    return _known_fetch_time(meta.get("fetchedAt"))


def load_edgehalla_fixtures(fixture_dir: Path | None = None) -> dict | None:
    """Parse the repo Week 16 Edgehalla HTML fixtures. None if they are missing or empty."""
    folder = Path(fixture_dir) if fixture_dir is not None else EDGEHALLA_FIXTURE_DIR
    matchups_path = folder / EDGEHALLA_MATCHUPS_FIXTURE
    corners_path = folder / EDGEHALLA_CORNERS_FIXTURE
    if not matchups_path.exists() or not corners_path.exists():
        return None
    try:
        matchups = parse_edgehalla_matchups(matchups_path.read_text())
        corners = parse_edgehalla_cornerbacks(corners_path.read_text())
    except OSError:
        return None
    if matchups.get("matchupRows", 0) == 0 or corners.get("cornerbackRows", 0) == 0:
        return None
    fetched_at = fixture_original_fetched_at(folder)
    return {
        "matchups": matchups,
        "corners": corners,
        "fetchedAt": fetched_at,
        "fetchedAtUnknown": fetched_at is None,
        "fixtureDir": str(folder),
    }


def fixture_week_number(label: str | None) -> int | None:
    match = re.search(r"Week\s+(\d+)", str(label or ""), re.I)
    return int(match.group(1)) if match else None


def load_v31_sources(
    fetcher=fetch_html,
    now: datetime | None = None,
    fixture_dir: Path | None = None,
    fixture_fallback: bool = True,
    week: int | None = None,
) -> dict:
    attempted_at = _iso_utc(now)
    matchups = {"updatedLabel": None, "rows": [], "matchupRows": 0}
    corners = {"updatedLabel": None, "rows": [], "cornerbackRows": 0, "teamCount": 0}
    ok = True
    errors = []

    def _load(url, parser):
        html = fetcher(url)
        if looks_blocked(html):
            raise RuntimeError(f"blocked or checkpoint HTML from {url}")
        return parser(html)

    try:
        matchups = _load(EDGEHALLA_MATCHUPS_URL, parse_edgehalla_matchups)
    except Exception as exc:  # noqa: BLE001 — future runs must not crash
        ok = False
        errors.append(str(exc))
        print(f"warning: Edgehalla matchups fetch/parse failed ({exc}); leaving primaryCorner null")
    try:
        corners = _load(EDGEHALLA_CORNERS_URL, parse_edgehalla_cornerbacks)
    except Exception as exc:  # noqa: BLE001
        ok = False
        errors.append(str(exc))
        print(f"warning: Edgehalla cornerbacks fetch/parse failed ({exc}); leaving CB stats null")
    if matchups.get("matchupRows", 0) == 0 or corners.get("cornerbackRows", 0) == 0:
        ok = False

    fallback = False
    fetched_at: str | None = attempted_at if ok else None
    if not ok and fixture_fallback:
        fixtures = load_edgehalla_fixtures(fixture_dir)
        fixture_week = fixture_week_number((fixtures or {}).get("matchups", {}).get("updatedLabel"))
        if fixtures and week is not None and fixture_week != int(week):
            print(
                f"warning: Edgehalla live fetch failed; Week {fixture_week} fixtures do not match Week {week}. "
                "Leaving likely cornerbacks unavailable."
            )
            matchups = {"updatedLabel": None, "rows": [], "matchupRows": 0}
            corners = {"updatedLabel": None, "rows": [], "cornerbackRows": 0, "teamCount": 0}
        elif fixtures:
            matchups = fixtures["matchups"]
            corners = fixtures["corners"]
            fallback = True
            fetched_at = fixtures["fetchedAt"]
            print(
                "warning: Edgehalla live fetch failed; using repo Week 16 fixtures "
                f"({EDGEHALLA_FIXTURE_SOURCE}). Original fetch time is "
                f"{fetched_at or 'unknown'}."
            )
        else:
            matchups = {"updatedLabel": None, "rows": [], "matchupRows": 0}
            corners = {"updatedLabel": None, "rows": [], "cornerbackRows": 0, "teamCount": 0}

    stamp = _source_stamp(
        EDGEHALLA_MATCHUPS_URL,
        [EDGEHALLA_MATCHUPS_URL, EDGEHALLA_CORNERS_URL],
        matchups.get("updatedLabel") or ("Week 16 2026" if ok or fallback else None),
        fetched_at,
        ok,
        {
            "matchupRows": matchups.get("matchupRows") or 0,
            "cornerbackRows": corners.get("cornerbackRows") or 0,
            "teamCount": corners.get("teamCount") or 0,
            "fallback": fallback,
            "fetchedAtUnknown": fetched_at is None,
        },
    )
    if fallback:
        stamp["fallbackSource"] = EDGEHALLA_FIXTURE_SOURCE
        stamp["liveFetchedAt"] = attempted_at
    return {
        "fetchedAt": fetched_at,
        "externalSources": {"edgehalla": stamp},
        "matchups": matchups,
        "corners": corners,
        "ok": ok,
        "fallback": fallback,
        "errors": errors,
    }


def _attach_wr(card: dict, offense: str, defense: str, match_index: dict, cb_index: dict, shadow: dict | None, availability: dict | None = None) -> dict:
    out = dict(card)
    if str(out.get("position") or "").upper() != "WR":
        return out
    matchup = available_matchup(lookup_matchup(match_index, offense, out.get("name") or ""), defense, availability)
    corner = lookup_corner(cb_index, defense, (matchup or {}).get("likelyCornerName"))
    if corner and cb_unavailable(availability, defense, corner.get("name")):
        matchup = None
        corner = None
    out["primaryCorner"] = build_primary_corner(matchup, corner)
    apply_shadow = bool(shadow and shadow.get("shadowRiskProxy"))
    alignment = (out["primaryCorner"] or {}).get("alignment") or ""
    role = str(out.get("roleBadge") or "")
    outside = alignment in {"Left outside", "Right outside", "Outside"}
    if apply_shadow and (role == "WR1" or outside):
        out["shadowRiskProxy"] = True
        out["shadowRiskReason"] = shadow.get("shadowRiskReason")
        out["isProxy"] = True
    else:
        out["shadowRiskProxy"] = False
        out["shadowRiskReason"] = None
        out["isProxy"] = True if apply_shadow else None
    return out


def attach_v31(payload: dict, sources: dict | None = None, availability: dict | None = None) -> dict:
    loaded = sources or load_v31_sources()
    match_rows = (loaded.get("matchups") or {}).get("rows") or []
    corner_rows = (loaded.get("corners") or {}).get("rows") or []
    match_index = _matchup_index(match_rows)
    cb_index = _cb_index(corner_rows)
    ranks = _quality_ranks(match_rows)
    lab = dict(payload.get("matchupLab") or {})
    games = {}
    for key, game in (lab.get("games") or {}).items():
        packed = dict(game)
        for side_name in ("awayOffense", "homeOffense"):
            side = dict(game[side_name])
            defense = canon_team(side.get("defense"))
            overlay = dict(side.get("tacticalOverlay") or {})
            scheme = overlay.get("coverageScheme") or {}
            elite = elite_outside_cb(defense, cb_index["byTeam"].get(defense, []), ranks, availability) if defense else None
            flagged = bool(defense and is_man_heavy(scheme) and elite)
            overlay["shadowRiskProxy"] = flagged
            overlay["shadowRiskReason"] = shadow_reason(scheme, elite) if flagged else None
            overlay["isProxy"] = True
            overlay["shadowCorner"] = {
                "name": elite.get("name"),
                "spot": elite.get("spot"),
                "yptAllowed": elite.get("yptAllowed"),
                "passerRatingAllowed": elite.get("passerRatingAllowed"),
                "targets": elite.get("targets"),
                "rank": elite.get("rank"),
                "rankTotal": elite.get("rankTotal"),
            } if elite and flagged else None
            side["tacticalOverlay"] = overlay
            offense = side.get("offense")
            shadow = overlay if flagged else None
            side["players"] = {
                slot: _attach_wr(card, offense, defense, match_index, cb_index, shadow, availability)
                for slot, card in (side.get("players") or {}).items()
            }
            backups = {}
            for zone, rows in (side.get("backups") or {}).items():
                backups[zone] = [_attach_wr(row, offense, defense, match_index, cb_index, shadow, availability) for row in rows]
            side["backups"] = backups
            packed[side_name] = side
        games[key] = packed
    lab["games"] = games
    out = dict(payload)
    out["matchupLab"] = lab
    stamps = dict(out.get("externalSources") or {})
    stamps.update(loaded.get("externalSources") or {})
    out["externalSources"] = stamps
    meta = dict(out.get("meta") or {})
    sources_meta = dict(meta.get("sources") or {})
    sources_meta["edgehalla"] = f"{EDGEHALLA_MATCHUPS_URL} and {EDGEHALLA_CORNERS_URL}"
    meta["sources"] = sources_meta
    methodology = str(meta.get("methodology") or "")
    if "Matchup Lab v3.1" not in methodology:
        methodology += (
            " Matchup Lab v3.1 adds Edgehalla likely WR/CB matchups and individual CB coverage stats. "
            "Unmatched receivers store primaryCorner null and fall back to Sharp Football Outside/Slot YPT Allowed. "
            "Likely Shadow Risk is a man-rate plus elite outside CB proxy, not per-play shadow charting. "
            "Out, IR, Doubtful, and Inactive CBs are dropped from primaryCorner and from the shadow proxy."
        )
    meta["methodology"] = methodology.strip()
    out["meta"] = meta
    return out
