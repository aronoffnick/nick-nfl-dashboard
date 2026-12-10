"""Read and write the dashboard JSON files. Priced games are kept as saved snapshots."""
from __future__ import annotations

import json
import math
from pathlib import Path

from nflboard.logic import game_has_price, name_key


def data_dir(root: Path) -> Path:
    return root / "dashboard" / "src" / "data"


def props_dir(root: Path) -> Path:
    return root / "dashboard" / "src" / "props"


def read_json(path: Path):
    if not path.exists():
        return None
    return json.loads(path.read_text())


def clean(value):
    if isinstance(value, dict):
        return {str(key): clean(item) for key, item in value.items()}
    if isinstance(value, list):
        return [clean(item) for item in value]
    if isinstance(value, float):
        if math.isnan(value) or math.isinf(value):
            return None
        return value
    if hasattr(value, "item"):
        return clean(value.item())
    return value


def write_json(path: Path, payload) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(clean(payload), indent=2) + "\n")


def week_has_priced_board(root: Path, week: int) -> bool:
    td = read_json(data_dir(root) / f"td-riskscale-wk{week}.json")
    parlays = read_json(data_dir(root) / f"parlays-wk{week}.json")
    games = []
    if isinstance(td, dict):
        games.extend(td.get("games") or [])
    if isinstance(parlays, dict):
        games.extend((parlays.get("games") or {}).values())
    return any(game_has_price(game) for game in games)


def _future_kickoff(game, now=None) -> bool:
    """True only when the game has a kickoff timestamp that is still ahead.

    A missing or human-readable kickoff is not enough. Callers then keep the
    saved priced game, which is what the fill tests cover.
    """
    from datetime import datetime, timezone

    now = now or datetime.now(timezone.utc)
    raw = (game or {}).get("kickoffUtc") or ""
    text = str(raw).replace("Z", "+00:00")
    if len(text) == 16:
        text += ":00+00:00"
    try:
        stamp = datetime.fromisoformat(text) if text else None
    except ValueError:
        stamp = None
    if stamp is None:
        return False
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=timezone.utc)
    return stamp > now


def _merge_td(existing, generated):
    if not existing:
        return generated
    from nflboard.gameday import carry_touchdown_prices

    incoming = {game.get("key"): game for game in (generated or {}).get("games") or []}
    kept, keys = [], set()
    for game in existing.get("games") or []:
        key = game.get("key")
        fresh = incoming.get(key)
        # A priced game that has not kicked off takes the new model and keeps
        # saved prices. Leaving it untouched is why a later refresh never moved
        # implied points, injuries, or the spread-driven totals.
        if game_has_price(game) and fresh is not None and (_future_kickoff(game) or _future_kickoff(fresh)):
            kept.append(carry_touchdown_prices(game, fresh))
            keys.add(key)
        elif game_has_price(game):
            kept.append(game)
            keys.add(key)
    for game in (generated or {}).get("games") or []:
        if game.get("key") not in keys:
            kept.append(game)
    kept.sort(key=lambda game: game.get("kickoffUtc") or game.get("key") or "")
    merged = dict(existing)
    merged["games"] = kept
    merged["pipeline"] = {"keptPricedGames": sorted(key for key in keys if key), "gameCount": len(kept)}
    return merged


MODEL_FIELDS = ("mu", "sigma", "modelP", "normalP", "sigmaSource", "sigmaN", "modelLine", "pLine")


def _leg_identity(leg) -> tuple:
    return (
        leg.get("team"),
        leg.get("player"),
        leg.get("market"),
        leg.get("side"),
        leg.get("line"),
    )


def dangling_card_ids(game) -> list:
    """Leg ids a card cites that are not on ``game.legs``."""
    if not isinstance(game, dict):
        return []
    ids = {leg.get("id") for leg in game.get("legs") or [] if isinstance(leg, dict) and leg.get("id")}
    missing = []
    for card in game.get("safe_overlap_cards") or []:
        if not isinstance(card, dict):
            continue
        for leg_id in card.get("legs") or []:
            if leg_id not in ids:
                missing.append(leg_id)
    return missing


def require_card_leg_ids(game) -> None:
    """Fail when a parlay card points at a leg that was removed."""
    missing = dangling_card_ids(game)
    if missing:
        label = game.get("game") or game.get("key") or "game"
        sample = ", ".join(str(item) for item in missing[:5])
        raise ValueError(f"{label} card cites leg ids missing from game.legs: {sample}")


def attach_series_distribution(leg, values) -> None:
    """Fill mu, sigma, and modelP from the player's own games at the saved line."""
    from nflboard.distribution import hit_probability

    if not isinstance(leg, dict):
        return
    if leg.get("kind") == "ml" or leg.get("market") in {None, "ML"}:
        return
    if leg.get("line") is None or not leg.get("side"):
        return
    center = leg.get("center")
    if center is None:
        center = leg.get("line")
    priced = hit_probability(center, leg.get("line"), leg.get("side"), values or [], leg.get("pos"), leg.get("market"))
    for field in MODEL_FIELDS:
        if field in priced and priced[field] is not None:
            leg[field] = priced[field]
    leg["p"] = priced["p"]
    leg["rating"] = int(round(float(priced["p"]) * 100))


def _copy_model_fields(leg, source) -> None:
    if not source:
        return
    for field in MODEL_FIELDS:
        if source.get(field) is not None:
            leg[field] = source[field]
    if leg.get("oppositePrice") in (None, "") and source.get("oppositePrice") not in (None, ""):
        leg["oppositePrice"] = source["oppositePrice"]


def revalidate_cards(game) -> dict:
    """Drop card leg ids that are not on the game, then rescore the copula.

    A card that loses every paired leg is rebuilt from the legs that remain
    so ``combined`` is the Gaussian copula and not a copy of ``independent``.
    """
    from nflboard.correlation import build_corr, rescore_parlay
    from nflboard.logic import _cards

    if not isinstance(game, dict):
        return game
    ids = {leg.get("id") for leg in game.get("legs") or [] if isinstance(leg, dict) and leg.get("id")}
    kept_cards = []
    for card in game.get("safe_overlap_cards") or []:
        if not isinstance(card, dict):
            continue
        legs = [leg_id for leg_id in (card.get("legs") or []) if leg_id in ids]
        if len(legs) < 2:
            continue
        updated = dict(card)
        updated["legs"] = legs
        kept_cards.append(updated)
    if not kept_cards:
        props = [
            leg for leg in game.get("legs") or []
            if isinstance(leg, dict) and leg.get("kind") != "ml" and leg.get("market") != "ML" and leg.get("id")
        ]
        corr = game.get("corr") if isinstance(game.get("corr"), dict) else {}
        detail = game.get("corrDetail") if isinstance(game.get("corrDetail"), dict) else {}
        kept_cards = _cards(props, corr, detail)
    game["safe_overlap_cards"] = kept_cards
    if not isinstance(game.get("corr"), dict) or not game.get("corr"):
        corr, detail = build_corr(game.get("legs") or [])
        game["corr"] = corr
        game["corrDetail"] = detail
    rescore_parlay(game)
    return game


# Reasons a fresh build uses when it refuses to write a leg. Questionable is
# not in this set: those players are held, not ruled out. "not on the active
# roster" is how an Out or IR player is dropped when the active roster omits them.
RULED_OUT_REASONS = {
    "out",
    "inactive",
    "injured reserve",
    "doubtful",
    "not on the active roster",
}


def ruled_out_keys(generated) -> set:
    """(team, name key) pairs the fresh build dropped as out, IR, or off the roster."""
    keys = set()
    if not isinstance(generated, dict):
        return keys
    for row in generated.get("dropped") or []:
        if not isinstance(row, dict):
            continue
        reason = str(row.get("reason") or "").strip().lower()
        if reason not in RULED_OUT_REASONS:
            continue
        name = name_key(row.get("player") or row.get("label") or "")
        if name:
            keys.add((str(row.get("team") or ""), name))
    return keys


def drop_ruled_out_legs(game, generated) -> dict:
    """Remove saved prop legs the fresh build dropped for out, IR, or roster status.

    Priced weeks used to keep every saved leg. A player ruled out after that
    snapshot came back the next time the week was filled in. Moneyline legs
    stay. Questionable players stay.
    """
    banned = ruled_out_keys(generated)
    if not banned or not isinstance(game, dict):
        return game
    kept = []
    removed_ids = set()
    removed = []
    for leg in game.get("legs") or []:
        if not isinstance(leg, dict):
            kept.append(leg)
            continue
        if leg.get("kind") == "ml" or leg.get("market") == "ML":
            kept.append(leg)
            continue
        key = (str(leg.get("team") or ""), name_key(leg.get("player") or ""))
        if key in banned:
            if leg.get("id"):
                removed_ids.add(leg["id"])
            removed.append(leg)
            continue
        kept.append(leg)
    if not removed:
        return game
    game["legs"] = kept
    dropped = list(game.get("dropped") or [])
    seen = {(str(row.get("team") or ""), name_key(row.get("player") or "")) for row in dropped if isinstance(row, dict)}
    for row in generated.get("dropped") or []:
        if not isinstance(row, dict):
            continue
        key = (str(row.get("team") or ""), name_key(row.get("player") or row.get("label") or ""))
        if key in banned and key not in seen and any(
            name_key(leg.get("player") or "") == key[1] and str(leg.get("team") or "") == key[0] for leg in removed
        ):
            dropped.append(row)
            seen.add(key)
    game["dropped"] = dropped
    if removed_ids:
        for field in ("corr", "corrDetail"):
            table = game.get(field)
            if not isinstance(table, dict):
                continue
            game[field] = {
                pair: value
                for pair, value in table.items()
                if removed_ids.isdisjoint(str(pair).split("|"))
            }
    return game


def backfill_parlay_game(existing, generated=None) -> dict:
    """Keep a priced game's quotes and fill model fields from the new build.

    ``mu``, ``sigma``, ``modelP``, ``value``, and ``oppositePrice`` are written
    onto the saved legs. ``dropped`` is replaced from the new build so a stale
    starter list does not survive a priced moneyline. Cards are revalidated
    so every cited id exists.
    """
    from nflboard.value import annotate_value, fill_sibling_opposite

    if not isinstance(existing, dict):
        return generated or existing
    updated = json.loads(json.dumps(existing))
    drop_ruled_out_legs(updated, generated)
    by_id = {}
    by_key = {}
    for leg in (generated or {}).get("legs") or []:
        if not isinstance(leg, dict):
            continue
        if leg.get("id"):
            by_id[leg["id"]] = leg
        by_key.setdefault(_leg_identity(leg), leg)
    for leg in updated.get("legs") or []:
        if not isinstance(leg, dict):
            continue
        source = by_id.get(leg.get("id")) or by_key.get(_leg_identity(leg))
        _copy_model_fields(leg, source)
        if source and (leg.get("kind") == "ml" or leg.get("market") == "ML"):
            # A priced week used to keep the old moneyline p after the board
            # moved. The fresh build is the source of that probability.
            if source.get("p") is not None:
                leg["p"] = source["p"]
                leg["rating"] = source.get("rating") if source.get("rating") is not None else int(round(float(source["p"]) * 100))
            if source.get("center") is not None:
                leg["center"] = source["center"]
    fill_sibling_opposite(updated)
    for leg in updated.get("legs") or []:
        if isinstance(leg, dict):
            annotate_value(leg)
    if isinstance(generated, dict) and isinstance(generated.get("corr"), dict) and generated.get("corr"):
        updated["corr"] = generated["corr"]
        updated["corrDetail"] = generated.get("corrDetail") or {}
    gen_dash = (generated or {}).get("dashboard") if isinstance(generated, dict) else None
    if isinstance(gen_dash, dict) and gen_dash.get("marginSource") == "board":
        dash = dict(updated.get("dashboard") or {})
        for key in ("favorite", "margin", "marginSource", "boardMargin", "win_prob_model", "awayPoints", "homePoints", "note"):
            if key in gen_dash:
                dash[key] = gen_dash[key]
        updated["dashboard"] = dash
    if isinstance(generated, dict) and isinstance(generated.get("dropped"), list):
        updated["dropped"] = json.loads(json.dumps(generated["dropped"]))
    return revalidate_cards(updated)


def _merge_parlays(existing, generated):
    if not existing or int(existing.get("version") or 0) < 2:
        return generated
    from nflboard.gameday import carry_parlay_prices

    games = {}
    generated_games = (generated or {}).get("games") or {}
    for key, game in (existing.get("games") or {}).items():
        fresh = generated_games.get(key)
        if game_has_price(game) and fresh is not None and (_future_kickoff(game) or _future_kickoff(fresh)):
            games[key] = carry_parlay_prices(game, fresh)
        elif game_has_price(game):
            games[key] = backfill_parlay_game(game, fresh)
    for key, game in generated_games.items():
        games.setdefault(key, game)
    for game in games.values():
        require_card_leg_ids(game)
    merged = dict(existing)
    merged["games"] = games
    merged["pipeline"] = {"keptPricedGames": sorted(key for key, game in games.items() if game_has_price(game))}
    return merged


def _latest_real_coverage(data: Path, before_week: int):
    chosen = None
    chosen_week = -1
    for path in data.glob("coverage-wk*.json"):
        digits = "".join(ch for ch in path.stem if ch.isdigit())
        if not digits or int(digits) >= before_week:
            continue
        payload = read_json(path)
        if _coverage_has_mix(payload) and int(digits) > chosen_week:
            chosen = payload
            chosen_week = int(digits)
    return chosen


def carry_coverage_mix(coverage: dict, prior: dict | None) -> dict:
    """Copy the latest real defensive mix forward and mark it stale. No mix is invented."""
    if not prior or _coverage_has_mix(coverage):
        return coverage
    by_defense = {}
    for game in (prior.get("games") or {}).values():
        for info in (game.get("offenses") or {}).values():
            if info.get("mix") and info.get("defense"):
                by_defense[info["defense"]] = info["mix"]
    if not by_defense:
        return coverage
    carried = json.loads(json.dumps(coverage))
    used = 0
    for game in (carried.get("games") or {}).values():
        for info in (game.get("offenses") or {}).values():
            mix = by_defense.get(info.get("defense"))
            if not mix:
                info["mix"] = None
                info["mixNote"] = "unavailable"
                continue
            info["mix"] = mix
            info["mixNote"] = "stale"
            info["staleFrom"] = f"week {prior.get('week')}"
            used += 1
    carried["stale"] = True
    carried["staleFromWeek"] = prior.get("week")
    carried["unavailable"] = None if used else carried.get("unavailable")
    carried["staleNote"] = (
        f"2026 participation is not published. Mixes are the week {prior.get('week')} "
        "defensive mix, carried forward and labeled stale. Defenses with no earlier mix stay blank."
    )
    return carried


def _coverage_has_mix(payload) -> bool:
    for game in (payload or {}).get("games", {}).values():
        for offense in (game.get("offenses") or {}).values():
            if offense.get("mix"):
                return True
    return False


def _snapshot_has_price(payload) -> bool:
    for game in (payload or {}).get("games", {}).values():
        for card in game.get("cards") or []:
            for leg in card.get("legs") or []:
                if leg.get("price") not in (None, ""):
                    return True
    return False


def write_bundle(root: Path, season: int, week: int, bundle: dict, mode: str) -> list[str]:
    data = data_dir(root)
    props = props_dir(root)
    written = []
    if mode == "game-day":
        from nflboard.gameday import merge_parlays, merge_touchdowns

        td_path = data / f"td-riskscale-wk{week}.json"
        parlay_path = data / f"parlays-wk{week}.json"
        write_json(td_path, merge_touchdowns(read_json(td_path), bundle["td"]))
        write_json(parlay_path, merge_parlays(read_json(parlay_path), bundle["parlays"]))
        written.extend([str(td_path.relative_to(root)), str(parlay_path.relative_to(root))])
        return written
    full = mode == "full"

    td_path = data / f"td-riskscale-wk{week}.json"
    write_json(td_path, _merge_td(read_json(td_path), bundle["td"]))
    written.append(str(td_path.relative_to(root)))

    parlay_path = data / f"parlays-wk{week}.json"
    write_json(parlay_path, _merge_parlays(read_json(parlay_path), bundle["parlays"]))
    written.append(str(parlay_path.relative_to(root)))

    if full:
        scatter_path = data / f"scatter-wk{week}.json"
        write_json(scatter_path, bundle["scatter"])
        written.append(str(scatter_path.relative_to(root)))

        defense_path = data / f"defense-vs-opponents-wk{week}.json"
        write_json(defense_path, bundle["defense"])
        written.append(str(defense_path.relative_to(root)))

        for name, rows in (
            (f"rb-starters-week{week}.json", bundle["roles"]["rb"]),
            (f"rb-usage-week{week}.json", bundle["roles"]["usage"]),
            (f"wr-starters-week{week}.json", bundle["roles"]["wr"]),
        ):
            path = props / name
            write_json(path, rows)
            written.append(str(path.relative_to(root)))

        coverage_path = data / f"coverage-wk{week}.json"
        existing_coverage = read_json(coverage_path)
        if not _coverage_has_mix(existing_coverage):
            carried = carry_coverage_mix(bundle["coverage"], _latest_real_coverage(data, week))
            write_json(coverage_path, carried)
            written.append(str(coverage_path.relative_to(root)))

        _copy_td_coverage(data, week)
        written.append(f"dashboard/src/data/td-coverage-wk{week}.json")
    return written


def _copy_td_coverage(data: Path, week: int) -> None:
    target = data / f"td-coverage-wk{week}.json"
    sources = sorted(data.glob("td-coverage-wk*.json"), key=lambda path: path.name)
    sources = [path for path in sources if path != target]
    if target.exists() or not sources:
        return
    payload = read_json(sources[-1])
    payload["week"] = week
    payload["copiedFrom"] = sources[-1].name
    payload["stale"] = True
    payload.pop("staleNote", None)
    payload["copyNote"] = "2025 man/zone touchdown indexes carried forward. Not refit, and not a 2026 coverage mix."
    write_json(target, payload)


def load_picks(root: Path, season: int) -> dict:
    payload = read_json(data_dir(root) / f"picks-{season}.json")
    return payload or {}


def load_adjustments(root: Path, week: int) -> dict:
    data = data_dir(root)
    files = sorted(data.glob("calibration-wk*.json"))
    chosen = None
    for path in files:
        digits = "".join(ch for ch in path.stem if ch.isdigit())
        if not digits or int(digits) >= week:
            continue
        payload = read_json(path) or {}
        # A calibration file can be written while a week is still in progress.
        # Never let that partial sample tune the following week's projections.
        if payload.get("partial") is True:
            continue
        chosen = path
    if chosen is None:
        return {}
    payload = read_json(chosen) or {}
    return payload.get("adjustments") or {}


def write_calibration(root: Path, payload: dict) -> Path:
    path = data_dir(root) / f"calibration-wk{payload['week']}.json"
    write_json(path, payload)
    return path
