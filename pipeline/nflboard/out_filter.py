"""Drop Out, IR, inactive, and doubtful players from pick files before they are written.

The map is the one ``fetch_availability`` builds from the ESPN injury report,
game summaries, rosters, and depth charts. That is the same feed ``/api/status``
turns into each team's ``out`` list. Questionable is not in the map, so those
players stay. Team-winner picks in ``board-wkN.json`` are not player props.

Parlay and touchdown games record the removal on the ``dropped`` list they
already have. A safe-overlap card that cited a removed leg is rebuilt from the
legs that remain, or removed when fewer than two props are left. Cards that
did not cite a removed player stay as they were saved.
"""
from __future__ import annotations

from nflboard.logic import TEAM_NAMES, _lookup_status, name_key


def _espn(value) -> str | None:
    text = str(value or "").strip()
    return text if text.isdigit() else None


def _team_keys(team) -> list[str]:
    """Normalized abbr plus the ESPN form. Same WSH→WAS map as team_odds.norm."""
    from team_odds import norm

    text = str(team or "").strip().upper()
    if not text:
        return []
    primary = norm(text)
    keys = []
    for key in (primary, text, {"WAS": "WSH", "LAR": "LA", "JAX": "JAC"}.get(primary)):
        if key and key not in keys:
            keys.append(key)
    return keys


def _reason_by_id(unavailable, espn_id) -> str | None:
    ident = _espn(espn_id)
    if not ident:
        return None
    for bucket in unavailable.values():
        if isinstance(bucket, dict) and ident in bucket:
            return bucket[ident]
    return None


def out_reason(unavailable, team, name, espn_id=None) -> str | None:
    """Reason from the status map, or None when the player is not ruled out.

    A player matches by ESPN id, or by team plus name. A bare name matches
    nobody: Justin Jefferson the Cleveland linebacker is Out, and the
    Minnesota receiver who shares that name stays.
    """
    if not unavailable:
        return None
    by_id = _reason_by_id(unavailable, espn_id)
    if by_id:
        return by_id
    if not team or not str(name or "").strip():
        return None
    for abbr in _team_keys(team):
        reason = _lookup_status(unavailable, abbr, name, None)
        if reason:
            return reason
    return None


def _merge_dropped(existing, rows) -> list:
    dropped = [row for row in (existing or []) if isinstance(row, dict)]
    seen = {(str(row.get("team") or ""), name_key(row.get("player") or "")) for row in dropped}
    for row in rows:
        player = row.get("player")
        key = (str(row.get("team") or ""), name_key(player or ""))
        if not key[1] or key in seen:
            continue
        dropped.append({"player": player, "team": row.get("team") or "", "reason": row.get("reason")})
        seen.add(key)
    return dropped


def _team_leg(leg) -> bool:
    if not isinstance(leg, dict):
        return True
    return leg.get("kind") == "ml" or leg.get("market") == "ML" or leg.get("pos") == "TEAM"


def _card_leg(leg):
    if _team_leg(leg) or not leg.get("id") or not leg.get("player"):
        return None
    try:
        prob = float(leg.get("p"))
    except (TypeError, ValueError):
        return None
    try:
        rating = int(leg.get("rating"))
    except (TypeError, ValueError):
        rating = int(round(prob * 100))
    if rating == leg.get("rating"):
        return leg
    return {**leg, "p": prob, "rating": rating}


def _strip_pairs(game, removed_ids: set) -> None:
    if not removed_ids:
        return
    for field in ("corr", "corrDetail"):
        table = game.get(field)
        if not isinstance(table, dict):
            continue
        game[field] = {
            key: value
            for key, value in table.items()
            if removed_ids.isdisjoint(str(key).split("|"))
        }


def filter_parlay_game(game, unavailable):
    if not isinstance(game, dict) or not unavailable:
        return game, False
    kept = []
    removed_ids = set()
    removed = []
    for leg in game.get("legs") or []:
        if _team_leg(leg):
            if isinstance(leg, dict):
                kept.append(leg)
            continue
        reason = out_reason(unavailable, leg.get("team"), leg.get("player"), leg.get("espnId"))
        if not reason:
            kept.append(leg)
            continue
        if leg.get("id"):
            removed_ids.add(leg["id"])
        removed.append({"player": leg.get("player"), "team": leg.get("team") or "", "reason": reason})
    if not removed:
        return game, False
    from nflboard.correlation import rescore_parlay
    from nflboard.logic import _cards, recompute_gaps

    updated = dict(game)
    updated["legs"] = kept
    updated["dropped"] = _merge_dropped(game.get("dropped"), removed)
    _strip_pairs(updated, removed_ids)
    props = [leg for leg in (_card_leg(leg) for leg in kept) if leg]
    corr = updated.get("corr") if isinstance(updated.get("corr"), dict) else {}
    detail = updated.get("corrDetail") if isinstance(updated.get("corrDetail"), dict) else {}
    existing_cards = [card for card in (game.get("safe_overlap_cards") or []) if isinstance(card, dict)]
    next_cards = []
    rebuilt_cards = []
    affected = False
    for card in existing_cards:
        ids = list(card.get("legs") or [])
        if removed_ids.isdisjoint(ids):
            next_cards.append(card)
            continue
        affected = True
        remaining = [leg_id for leg_id in ids if leg_id not in removed_ids]
        if len(remaining) >= 2:
            rebuilt = dict(card)
            rebuilt["legs"] = remaining
            next_cards.append(rebuilt)
            rebuilt_cards.append(rebuilt)
    if not existing_cards or (affected and not next_cards):
        # No saved cards, or every saved card cited the removed player.
        updated["safe_overlap_cards"] = _cards(props, corr, detail)
        rescore_parlay(updated)
    else:
        if rebuilt_cards:
            rescore_parlay({
                "legs": kept,
                "safe_overlap_cards": rebuilt_cards,
                "corr": corr,
                "corrDetail": detail,
            })
        updated["safe_overlap_cards"] = next_cards
    recompute_gaps(updated)
    return updated, True


def filter_parlays(document, unavailable):
    if not isinstance(document, dict) or not unavailable:
        return document, False
    changed = False
    games = {}
    for key, game in (document.get("games") or {}).items():
        updated, did = filter_parlay_game(game, unavailable)
        games[key] = updated
        changed = changed or did
    if not changed:
        return document, False
    out = dict(document)
    out["games"] = games
    return out, True


def _clear_pick(pick, unavailable, fallback_team):
    if not isinstance(pick, dict) or not pick.get("player"):
        return pick, None
    reason = out_reason(unavailable, pick.get("team") or fallback_team, pick.get("player"), pick.get("espnId"))
    if not reason:
        return pick, None
    return None, {"player": pick.get("player"), "team": pick.get("team") or fallback_team or "", "reason": reason}


def filter_td_game(game, unavailable):
    if not isinstance(game, dict) or not unavailable:
        return game, False
    removed = []
    sides = []
    changed = False
    for side in game.get("sides") or []:
        if not isinstance(side, dict):
            sides.append(side)
            continue
        team = side.get("offense") or ""
        rows = []
        for row in side.get("rows") or []:
            if not isinstance(row, dict):
                rows.append(row)
                continue
            nxt = dict(row)
            removed_here = False
            for slot in ("confident", "relativelySafe"):
                pick, reason = _clear_pick(row.get(slot), unavailable, team)
                nxt[slot] = pick
                if reason:
                    removed_here = True
                    removed.append(reason)
            upside = []
            for pick in row.get("upside") or []:
                kept, reason = _clear_pick(pick, unavailable, team)
                if reason:
                    removed_here = True
                    removed.append(reason)
                    continue
                if kept:
                    upside.append(kept)
            nxt["upside"] = upside
            if removed_here:
                changed = True
            if nxt.get("confident") or nxt.get("relativelySafe") or upside or not removed_here:
                rows.append(nxt if removed_here else row)
        sides.append({**side, "rows": rows})
    if not changed:
        return game, False
    updated = dict(game)
    updated["sides"] = sides
    updated["dropped"] = _merge_dropped(game.get("dropped"), removed)
    return updated, True


def filter_touchdowns(document, unavailable):
    if not isinstance(document, dict) or not unavailable:
        return document, False
    changed = False
    games = []
    for game in document.get("games") or []:
        updated, did = filter_td_game(game, unavailable)
        games.append(updated)
        changed = changed or did
    if not changed:
        return document, False
    out = dict(document)
    out["games"] = games
    return out, True


def _keep_player(row, unavailable, name_field, team_field, id_field=None) -> bool:
    if not isinstance(row, dict):
        return True
    ident = _espn(row.get(id_field)) if id_field else None
    return out_reason(unavailable, row.get(team_field), row.get(name_field), ident) is None


def filter_scatter(document, unavailable):
    if not isinstance(document, dict) or not unavailable:
        return document, False
    changed = False
    games = {}
    for key, game in (document.get("games") or {}).items():
        if not isinstance(game, dict):
            games[key] = game
            continue
        kept = [row for row in (game.get("players") or []) if _keep_player(row, unavailable, "n", "t", "e")]
        if len(kept) != len(game.get("players") or []):
            changed = True
            games[key] = {**game, "players": kept}
        else:
            games[key] = game
    if not changed:
        return document, False
    out = dict(document)
    out["games"] = games
    return out, True


def _filter_rows(rows, unavailable, name_field, team_field):
    kept = []
    changed = False
    for row in rows or []:
        if _keep_player(row, unavailable, name_field, team_field):
            kept.append(row)
        else:
            changed = True
    return kept, changed


def filter_breakout(document, unavailable):
    """Remove ruled-out players from candidates and from the scored player list."""
    if not isinstance(document, dict) or not unavailable:
        return document, False
    changed = False
    out = dict(document)
    for field in ("candidates", "players", "unvalidated"):
        if field not in document:
            continue
        kept, did = _filter_rows(document.get(field), unavailable, "name", "team")
        if did:
            changed = True
            out[field] = kept
    if not changed:
        return document, False
    return out, True


def filter_anytime(document, unavailable):
    if not isinstance(document, dict) or not unavailable:
        return document, False
    kept = []
    changed = False
    for row in document.get("quotes") or []:
        if not isinstance(row, dict):
            kept.append(row)
            continue
        if out_reason(unavailable, row.get("team"), row.get("player"), row.get("espnId")):
            changed = True
            continue
        kept.append(row)
    if not changed:
        return document, False
    out = dict(document)
    out["quotes"] = kept
    return out, True


def filter_breakouts_board(document, unavailable):
    """Homepage breakouts, longshots, and milestone rows. Team-winner boards are separate."""
    if not isinstance(document, dict) or not unavailable:
        return document, False
    changed = False
    out = dict(document)
    picks, did = _filter_rows(document.get("picks"), unavailable, "player", "team")
    if did:
        changed = True
        out["picks"] = picks
    longshots = document.get("longshots")
    if isinstance(longshots, dict):
        props, did = _filter_rows(longshots.get("props"), unavailable, "player", "team")
        if did:
            changed = True
            out["longshots"] = {**longshots, "props": props}
    milestones = document.get("milestones")
    if isinstance(milestones, dict):
        boards = []
        milestone_changed = False
        for board in milestones.get("boards") or []:
            if not isinstance(board, dict):
                boards.append(board)
                continue
            rows, did = _filter_rows(board.get("rows"), unavailable, "player", "team")
            if did:
                milestone_changed = True
                boards.append({**board, "rows": rows})
            else:
                boards.append(board)
        if milestone_changed:
            changed = True
            out["milestones"] = {**milestones, "boards": boards}
    if not changed:
        return document, False
    return out, True


def _slate_week(document):
    slate = document.get("slate") if isinstance(document, dict) and isinstance(document.get("slate"), dict) else {}
    try:
        return int(slate.get("week"))
    except (TypeError, ValueError):
        return None


def filter_saved_week(root, week, unavailable) -> list[str]:
    """Rewrite this week's pick files in place. Missing files are left alone.

    The homepage breakouts board is included when it has no slate week or its
    slate week is the week being refreshed.
    """
    if unavailable is None:
        return []
    from nflboard.store import data_dir, read_json, write_json

    folder = data_dir(root)
    specs = (
        (f"parlays-wk{week}.json", filter_parlays, False),
        (f"td-riskscale-wk{week}.json", filter_touchdowns, False),
        (f"scatter-wk{week}.json", filter_scatter, False),
        (f"breakout-wk{week}.json", filter_breakout, False),
        (f"anytime-td-wk{week}.json", filter_anytime, False),
        ("breakouts-board.json", filter_breakouts_board, True),
    )
    written = []
    for name, fn, slate_gated in specs:
        path = folder / name
        payload = read_json(path)
        if payload is None:
            continue
        if slate_gated:
            slate = _slate_week(payload)
            if slate is not None and slate != int(week):
                continue
        updated, changed = fn(payload, unavailable)
        if not changed:
            continue
        write_json(path, updated)
        written.append(str(path.relative_to(root)))
    written.extend(stamp_saved_roles(root, week, unavailable))
    return written


_STATUS_PREFIXES = ("out", "inactive", "doubtful", "injured reserve", "suspended", "pup", "nfi", "exempt")
_NAME_TO_ABBR = {name.lower(): abbr for abbr, name in TEAM_NAMES.items()}


def _availability_label(reason) -> str | None:
    """A real status word. 'not on the active roster' is not one.

    That sentence is also on players the scatter still lists, so it cannot
    mark the role sheet by itself.
    """
    text = str(reason or "").strip()
    lower = text.lower()
    if any(lower == prefix or lower.startswith(prefix + " ") or lower.startswith(prefix + "(") for prefix in _STATUS_PREFIXES):
        return text
    return None


def _label_rank(label: str) -> int:
    return 1 if label == "Inactive" else 2


def availability_from_drops(documents) -> dict:
    """Team → name → reason, from the drop lists the boards already wrote.

    A status such as Out beats the generic roster sentence. Quarterbacks who
    are merely not the starter, and players with no recent touches, are not
    on this list.
    """
    found: dict[str, dict[str, str]] = {}
    for document in documents:
        games = []
        if isinstance(document, dict) and isinstance(document.get("games"), dict):
            games = list(document["games"].values())
        elif isinstance(document, dict) and isinstance(document.get("games"), list):
            games = document["games"]
        for game in games:
            if not isinstance(game, dict):
                continue
            for row in game.get("dropped") or []:
                if not isinstance(row, dict):
                    continue
                label = _availability_label(row.get("reason"))
                team = str(row.get("team") or "").strip()
                name = name_key(row.get("player") or row.get("label"))
                if not label or not team or not name:
                    continue
                bucket = found.setdefault(team, {})
                current = bucket.get(name)
                if current is None or _label_rank(label) > _label_rank(current):
                    bucket[name] = label
    return found


def _role_abbr(team) -> str:
    text = str(team or "").strip()
    if text in TEAM_NAMES:
        return text
    return _NAME_TO_ABBR.get(text.lower()) or text


def _missing_from_active(active, team, name) -> bool:
    if not active or not team:
        return False
    abbr = _role_abbr(team)
    if abbr not in active:
        return False
    from nflboard.logic import _on_active_roster

    return not _on_active_roster(active, {"team": abbr, "name": name})


def stamp_role_rows(rows, unavailable, active=None):
    """Mark sheet rows the boards already treat as out. Other rows stay.

    `unavailable` is the Out / Inactive / Doubtful / IR map. `active` is the
    roster the same build uses to drop players who are not on it. A team
    with no roster loaded does not mark anyone.
    """
    if not isinstance(rows, list) or not (unavailable or active):
        return rows
    changed = False
    updated = []
    for row in rows:
        if not isinstance(row, dict):
            updated.append(row)
            continue
        team = row.get("team")
        name = row.get("name") or row.get("sheetName")
        reason = out_reason(unavailable, _role_abbr(team), name) if unavailable else None
        if not reason and _missing_from_active(active, team, name):
            reason = "Inactive"
        if not reason:
            updated.append(row)
            continue
        nxt = dict(row)
        nxt["injury"] = reason
        if "out" in row:
            nxt["out"] = True
        if "scatter" in row:
            nxt["scatter"] = False
        if nxt != row:
            changed = True
        updated.append(nxt)
    return updated if changed else rows


def stamp_saved_roles(root, week, unavailable) -> list[str]:
    """Apply the board out list to the RB and WR sheets for this week."""
    if not unavailable:
        return []
    from nflboard.store import props_dir, read_json, write_json

    written = []
    props = props_dir(root)
    for name in (f"rb-starters-week{week}.json", f"rb-usage-week{week}.json", f"wr-starters-week{week}.json"):
        path = props / name
        rows = read_json(path)
        if not isinstance(rows, list):
            continue
        updated = stamp_role_rows(rows, unavailable)
        if updated is rows:
            continue
        write_json(path, updated)
        written.append(str(path.relative_to(root)))
    return written
