"""Rebuild and reprice only the games kicking off today."""
from __future__ import annotations

import json
from datetime import date, datetime

from line_match import is_nearest_line
from nflboard.availability import fetch_availability
from nflboard.logic import ET, prepare, recompute_gaps


def schedule_on(schedule, season: int, today: date):
    rows = schedule[(schedule["season"] == season) & (schedule["game_type"] == "REG")].copy()
    rows = rows[rows["gameday"].map(_date_text) == today.isoformat()]
    return rows


def _date_text(value) -> str:
    if value is None:
        return ""
    try:
        if value != value:  # NaN
            return ""
    except Exception:  # noqa: BLE001
        pass
    if hasattr(value, "strftime"):
        return value.strftime("%Y-%m-%d")
    return str(value)[:10]


def kickoff_date(game: dict) -> date | None:
    raw = (game or {}).get("kickoffUtc")
    if not raw:
        return None
    stamp = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=ET)
    return stamp.astimezone(ET).date()


def _blank(value) -> bool:
    return value in (None, "")


def _copy_price(target: dict, source: dict | None, fields: tuple[str, ...]) -> None:
    if not source or not _blank(target.get("price")) or _blank(source.get("price")):
        return
    for field in fields:
        if field in source:
            target[field] = source[field]


def _td_picks(game: dict):
    for side in game.get("sides") or []:
        for row in side.get("rows") or []:
            for slot in ("confident", "relativelySafe"):
                pick = row.get(slot)
                if isinstance(pick, dict):
                    yield pick
            for pick in row.get("upside") or []:
                if isinstance(pick, dict):
                    yield pick


def carry_touchdown_prices(old: dict | None, new: dict) -> dict:
    """Keep a saved price on the same player and prop. New players stay blank."""
    if not old:
        return new
    updated = json.loads(json.dumps(new))
    saved = {}
    for pick in _td_picks(old):
        if not _blank(pick.get("price")):
            saved[(pick.get("player"), pick.get("prop"))] = pick
    for pick in _td_picks(updated):
        source = saved.get((pick.get("player"), pick.get("prop")))
        _copy_price(pick, source, ("price", "book", "priceSource", "asOf"))
    old_snap = old.get("priceSnapshot") or {}
    new_snap = updated.get("priceSnapshot") or {}
    if old_snap.get("asOf") and not new_snap.get("asOf"):
        updated["priceSnapshot"] = old_snap
    return updated


def carry_parlay_prices(old: dict | None, new: dict) -> dict:
    if not old:
        return new
    updated = json.loads(json.dumps(new))
    saved = {}
    for leg in old.get("legs") or []:
        if _blank(leg.get("price")) or is_nearest_line(leg):
            continue
        saved[(leg.get("player"), leg.get("market"), leg.get("side"), leg.get("line"), leg.get("team"))] = leg
    for leg in updated.get("legs") or []:
        key = (leg.get("player"), leg.get("market"), leg.get("side"), leg.get("line"), leg.get("team"))
        _copy_price(leg, saved.get(key), ("price", "book", "price_str", "asof", "asOf", "priced", "source", "priceSource", "oppositePrice"))
    old_snap = old.get("snapshot") or {}
    new_snap = updated.get("snapshot") or {}
    if (old_snap.get("props_asof") or old_snap.get("game_asof")) and not (new_snap.get("props_asof") or new_snap.get("game_asof")):
        updated["snapshot"] = old_snap
    from nflboard.value import annotate_value, fill_sibling_opposite

    fill_sibling_opposite(updated)
    for leg in updated.get("legs") or []:
        if isinstance(leg, dict):
            annotate_value(leg)
    recompute_gaps(updated)
    return updated


def _board_margins(root, week):
    from nflboard.value import load_board_margins

    return load_board_margins(root, week)


def merge_touchdowns(existing, generated) -> dict:
    """Replace today's rebuilt games. Every other game stays as it was saved."""
    if not existing:
        return generated
    incoming = {game.get("key"): game for game in generated.get("games") or []}
    games = []
    seen = set()
    for game in existing.get("games") or []:
        key = game.get("key")
        if key in incoming:
            games.append(carry_touchdown_prices(game, incoming[key]))
            seen.add(key)
        else:
            games.append(game)
    for key, game in incoming.items():
        if key not in seen:
            games.append(game)
    games.sort(key=lambda game: game.get("kickoffUtc") or game.get("key") or "")
    merged = dict(existing)
    merged["games"] = games
    return merged


def trim_idle_scatter(existing, bundle) -> dict:
    """Drop players who had no recent touches. Other scatter rows stay as saved."""
    if not isinstance(existing, dict):
        return existing
    from nflboard.logic import RECENT_USAGE_GAMES, name_key

    idle = {}
    reason = f"no offensive touches in the last {RECENT_USAGE_GAMES} team games"
    for game in (bundle.get("td") or {}).get("games") or []:
        key = str(game.get("key") or "").replace("@", "-")
        names = {
            name_key(row.get("player"))
            for row in game.get("dropped") or []
            if isinstance(row, dict) and row.get("reason") == reason and row.get("player")
        }
        if names:
            idle[key] = names
    if not idle:
        return existing
    updated = json.loads(json.dumps(existing))
    for key, names in idle.items():
        game = (updated.get("games") or {}).get(key)
        if not isinstance(game, dict):
            continue
        game["players"] = [
            row for row in game.get("players") or []
            if name_key(row.get("n")) not in names
        ]
    return updated


def _with_saved_goal_line(existing, generated) -> list:
    """Keep a saved inside-5 label when this rebuild had no play-by-play.

    Depth order and the role name still come from the new table. A back the
    new table dropped stays dropped.
    """
    old = {(row.get("team"), row.get("name")): row for row in existing or [] if isinstance(row, dict)}
    merged = []
    for row in generated or []:
        if not isinstance(row, dict):
            continue
        prev = old.get((row.get("team"), row.get("name")))
        if row.get("glRole") is None and isinstance(prev, dict) and prev.get("glRole") is not None:
            secondary = list(row.get("secondary") or [])
            if prev.get("glRole") == "primary" and "goal-line/short-yardage" not in secondary:
                secondary.append("goal-line/short-yardage")
            row = {
                **row,
                "secondary": secondary,
                "glRole": prev.get("glRole"),
                "glLabel": prev.get("glLabel"),
                "glDetail": prev.get("glDetail"),
            }
        merged.append(row)
    return merged


def _with_saved_inside5(existing, generated) -> list:
    old = {(row.get("team"), row.get("name")): row for row in existing or [] if isinstance(row, dict)}
    merged = []
    for row in generated or []:
        if not isinstance(row, dict):
            continue
        prev = old.get((row.get("team"), row.get("name")))
        if row.get("inside5Share") is None and isinstance(prev, dict) and prev.get("inside5Share") is not None:
            row = {**row, "inside5Share": prev.get("inside5Share")}
        merged.append(row)
    return merged


def merge_parlays(existing, generated) -> dict:
    if not existing or int(existing.get("version") or 0) < 2:
        return generated
    games = dict(existing.get("games") or {})
    for key, game in (generated.get("games") or {}).items():
        games[key] = carry_parlay_prices(games.get(key), game)
    merged = dict(existing)
    merged["games"] = games
    return merged


def _write_today_context(root, week: int, bundle: dict) -> list[str]:
    """Drop idle players from today's scatter rows and refresh the role sheets.

    Scatter rows for players who still have recent usage stay as saved, and
    games that are not being rebuilt are left alone. Role sheets are rewritten
    from the same build. A sheet that is not already on disk is left alone,
    and a missing play-by-play file does not erase saved inside-5 labels.
    """
    from nflboard.store import data_dir, props_dir, read_json, write_json

    written = []
    scatter_path = data_dir(root) / f"scatter-wk{week}.json"
    existing_scatter = read_json(scatter_path)
    if isinstance(existing_scatter, dict):
        trimmed = trim_idle_scatter(existing_scatter, bundle)
        if trimmed is not existing_scatter:
            write_json(scatter_path, trimmed)
            written.append(str(scatter_path.relative_to(root)))
    props = props_dir(root)
    roles = (bundle.get("roles") or {})
    specs = (
        (f"rb-starters-week{week}.json", "rb", _with_saved_goal_line),
        (f"rb-usage-week{week}.json", "usage", _with_saved_inside5),
        (f"wr-starters-week{week}.json", "wr", None),
    )
    for name, key, merge in specs:
        path = props / name
        existing = read_json(path)
        if not isinstance(existing, list):
            continue
        generated = roles.get(key) or []
        write_json(path, merge(existing, generated) if merge else generated)
        written.append(str(path.relative_to(root)))
    return written


def questionable_players(board: dict | None) -> set[tuple[str, str]]:
    """Players the saved touchdown board already tags Questionable."""
    found = set()
    for game in (board or {}).get("games") or []:
        for pick in _td_picks(game):
            if str(pick.get("status") or "").strip().lower() != "questionable":
                continue
            if pick.get("team") and pick.get("player"):
                found.add((pick["team"], pick["player"]))
    return found


def _labeled_players(game: dict, kind: str) -> set[tuple]:
    found = set()
    if kind == "td":
        for side in game.get("sides") or []:
            team = side.get("offense") or ""
            for row in side.get("rows") or []:
                for slot in ("confident", "relativelySafe"):
                    pick = row.get(slot) or {}
                    if pick.get("player"):
                        found.add((pick.get("team") or team, pick["player"], slot, pick.get("prop")))
                for pick in row.get("upside") or []:
                    if pick.get("player"):
                        found.add((pick.get("team") or team, pick["player"], "upside", pick.get("prop")))
        return found
    for leg in game.get("legs") or []:
        if leg.get("kind") == "ml" or not leg.get("player"):
            continue
        found.add((leg.get("team") or "", leg["player"], leg.get("market"), leg.get("side"), leg.get("line")))
    return found


def dry_run_report(root, week: int, bundle: dict) -> dict:
    """Players today's rebuild would drop. Nothing is written."""
    from nflboard.store import data_dir, read_json

    folder = data_dir(root)
    saved_td = {game.get("key"): game for game in (read_json(folder / f"td-riskscale-wk{week}.json") or {}).get("games") or []}
    saved_parlays = (read_json(folder / f"parlays-wk{week}.json") or {}).get("games") or {}
    removed = []
    for game in bundle["td"]["games"]:
        key = game.get("key")
        old = _labeled_players(saved_td.get(key) or {}, "td")
        new = _labeled_players(game, "td")
        for team, player, slot, prop in sorted(old - new, key=lambda row: tuple(str(part) for part in row)):
            removed.append({"game": key, "board": "td", "team": team, "player": player, "slot": slot, "prop": prop})
    for key, game in (bundle.get("parlays") or {}).get("games", {}).items():
        old = _labeled_players(saved_parlays.get(key) or {}, "parlay")
        new = _labeled_players(game, "parlay")
        for team, player, market, side, line in sorted(old - new, key=lambda row: tuple(str(part) for part in row)):
            removed.append({"game": key, "board": "parlay", "team": team, "player": player, "market": market, "side": side, "line": line})
    return {"week": week, "removed": removed, "dropped": [
        row for game in bundle["td"]["games"] for row in (game.get("dropped") or [])
    ]}


def refresh_today(root, stats, schedule, pbp, season: int, week: int | None = None, today: date | None = None, availability=None, dry_run: bool = False, espn_ids=None):
    """Rebuild touchdown and parlay entries for today's games, even when prices are saved.

    Availability comes from the ESPN injury report and each team's roster, so a
    long-term IR player who is missing from the injury report is still dropped.
    The same list is applied to parlays, the touchdown board, scatter, breakout
    candidates, anytime-TD quotes, safe-overlap cards, and the homepage
    breakouts board before those files are left on disk.
    """
    from nflboard.features import load_features
    from nflboard.logic import build_week
    from nflboard.qb_starters import DASHBOARD_FILE
    from nflboard.store import data_dir, load_adjustments, read_json, write_bundle

    today = today or datetime.now(ET).date()
    live_ok = True
    if availability is None:
        try:
            availability = fetch_availability(today)
        except (Exception, SystemExit) as exc:  # noqa: BLE001 — saved Questionable tags still hold
            live_ok = False
            availability = None
            print(f"Live availability fetch failed ({exc}). Using saved Questionable tags as a fallback.")
    stats, schedule, pbp = prepare(stats, schedule, pbp)
    rows = schedule_on(schedule, season, today)
    if week is not None:
        rows = rows[rows["week"].astype(int) == int(week)]
    if rows.empty:
        print(f"No {season} games on {today.isoformat()}. Boards were left as saved.")
        return {"date": today.isoformat(), "games": [], "files": []}
    reports = []
    files = []
    for week_number in sorted({int(value) for value in rows["week"].tolist()}):
        group = rows[rows["week"].astype(int) == week_number]
        keys = {f"{away}@{home}" for away, home in zip(group["away_team"], group["home_team"])}
        saved_td = read_json(data_dir(root) / f"td-riskscale-wk{week_number}.json")
        if live_ok:
            parlay_skip = getattr(availability, "questionable", None) or {}
        else:
            parlay_skip = questionable_players(saved_td)
            print("Questionable hold fallback: saved touchdown tags.")
        feature_path = data_dir(root) / f"features-wk{week_number}.json"
        saved_features = read_json(feature_path)
        if saved_features is None:
            print(f"no features-wk{week_number}.json; game-day rebuild will not attach feature tags.")
        from nflboard.logic import market_points_from_odds

        market_points = market_points_from_odds(read_json(data_dir(root) / f"team-odds-wk{week_number}.json") or {})
        bundle = build_week(
            stats, schedule, pbp, season, week_number,
            load_adjustments(root, week_number),
            only_keys=keys,
            unavailable=availability,
            drop_backup_qbs=True,
            starters_path=DASHBOARD_FILE,
            parlay_skip=parlay_skip,
            espn_ids=espn_ids,
            features=load_features(saved_features),
            board_margins=_board_margins(root, week_number),
            market_points=market_points,
        )
        from team_odds import apply_saved_team_odds

        odds = read_json(data_dir(root) / f"team-odds-wk{week_number}.json") or {}
        for key, parlay in (bundle.get("parlays") or {}).get("games", {}).items():
            book = (odds.get("games") or {}).get(key)
            if book:
                apply_saved_team_odds(parlay, book, refresh=True)
        if dry_run:
            report = dry_run_report(root, week_number, bundle)
            files.append(f"dry-run week {week_number}")
            reports.append({"week": week_number, "games": sorted(keys), "dropped": report["dropped"], "removed": report["removed"], "files": []})
            print(f"dry-run week {week_number}: {', '.join(sorted(keys))}; would drop {len(report['removed'])} saved legs")
            print(json.dumps(report["removed"]))
            continue
        written = write_bundle(root, season, week_number, bundle, "game-day")
        written.extend(_write_today_context(root, week_number, bundle))
        if availability is not None:
            from nflboard.out_filter import filter_saved_week

            written.extend(filter_saved_week(root, week_number, availability))
        files.extend(written)
        dropped = []
        for game in bundle["td"]["games"]:
            dropped.extend(game.get("dropped") or [])
        reports.append({"week": week_number, "games": sorted(keys), "dropped": dropped, "files": written})
        print(f"game-day week {week_number}: {', '.join(sorted(keys))}; dropped {len(dropped)}")
    summary = {"date": today.isoformat(), "games": reports, "files": files}
    print(json.dumps(summary))
    return summary
