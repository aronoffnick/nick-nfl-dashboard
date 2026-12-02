#!/usr/bin/env python3
"""Apply the Week 13 roster, depth, quarterback, and market corrections.

Numbers come from the saved scatter file, nflverse game logs, and the ESPN
roster/depth dump already fetched for this run. No line, probability, or
injury status is invented.
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "pipeline"))

from nflboard.availability import parse_active_roster, parse_depth_roles, roster_reason  # noqa: E402
from nflboard.breakout import apply_slate_flags  # noqa: E402
from nflboard.logic import (  # noqa: E402
    STAT_COLS,
    _prop_leg,
    name_key,
    poisson_at_least,
)
from nflboard.store import read_json, write_json  # noqa: E402
from team_odds import apply_saved_team_odds  # noqa: E402

DATA = ROOT / "dashboard" / "src" / "data"
DUMP = Path("/tmp/espn-rosters.json")
WEEKLY = Path("/tmp/nflverse/stats_player_week_2026.csv")
SEASON = Path("/tmp/nflverse/player_stats.parquet")
BYE = {"BAL", "IND", "LV", "NYJ"}
REFRESH_GAMES = {"SF-NYG", "BUF-NE", "GB-NO"}
MARKET_STAT = {"Pass yds": "passYds", "Rush yds": "rushYds", "Rec yds": "recYds", "Receptions": "rec"}


def espn_payloads(dump: dict):
    active = {}
    depth = {}
    reasons = {}
    for abbr, data in dump.items():
        groups = {}
        for player in data["players"]:
            groups.setdefault(player["group"], []).append({
                "displayName": player["name"],
                "id": player["id"],
                "status": {"name": player.get("status") or ""},
                "injuries": [{"status": item.get("status") or ""} for item in player.get("injuries") or []],
                "position": {"abbreviation": player.get("pos") or ""},
            })
        roster = {"team": {"abbreviation": abbr}, "athletes": [
            {"position": name, "items": items} for name, items in groups.items()
        ]}
        active.update(parse_active_roster(roster))
        def as_athlete(athlete):
            return {**athlete, "displayName": athlete.get("displayName") or athlete.get("name") or ""}

        blocks = []
        for name, positions in (data.get("charts") or {}).items():
            blocks.append({"name": name, "positions": {
                key: {"athletes": [as_athlete(athlete) for athlete in athletes]} for key, athletes in positions.items()
            }})
        depth.update(parse_depth_roles({"team": {"abbreviation": abbr}, "depthchart": blocks}))
        labeled = {}
        for player in data["players"]:
            reason = roster_reason(
                {"status": {"name": player.get("status") or ""}, "injuries": [{"status": item.get("status") or ""} for item in player.get("injuries") or []]},
                player.get("group") or "",
            )
            if reason in {"Out", "Doubtful", "Injured Reserve", "Inactive"}:
                label = {"Injured Reserve": "IR", "Doubtful": "Doubtful", "Out": "Out", "Inactive": "Out"}[reason]
                labeled[name_key(player["name"])] = label
        reasons[abbr] = labeled
    return active, depth, reasons


def active_player(active, team, name, espn_id=None) -> bool:
    bucket = active.get(team)
    if bucket is None:
        return False
    keys = {name_key(name)}
    if espn_id:
        keys.add(str(espn_id))
    return bool(keys & bucket)


def iter_picks(row):
    for slot in ("confident", "relativelySafe"):
        pick = row.get(slot)
        if pick:
            yield pick
    for pick in row.get("upside") or []:
        yield pick


def pack_row(row, anytime, extras):
    """Rebuild confident / safe / upside from picks that already have model probabilities."""
    anytime = sorted(anytime, key=lambda pick: (-float(pick.get("modelProb") or 0), pick.get("player") or ""))
    if row.get("position") == "QB":
        starters = [pick for pick in anytime if str(pick.get("role") or "").upper() == "QB1"]
        rest = [pick for pick in anytime if pick not in starters]
        anytime = starters + rest
    for pick in anytime:
        pick.pop("flavor", None)
    confident = anytime[0] if anytime else None
    second = anytime[1] if len(anytime) > 1 and float(anytime[1].get("modelProb") or 0) >= 0.22 else None
    if second:
        backups = anytime[2:4]
    else:
        backups = anytime[1:3]
    for pick in backups:
        if pick.get("prop") == "Anytime TD":
            pick["flavor"] = "backup_1td"
    kept_extra = [pick for pick in extras if any(pick.get("player") == item.get("player") for item in anytime)]
    row["confident"] = confident
    row["relativelySafe"] = second
    row["upside"] = kept_extra + backups
    return row


def relabel(pick, depth):
    role = (depth.get(pick.get("team")) or {}).get(name_key(pick.get("player")))
    if role:
        pick["role"] = role
    return pick


def scrub_touchdowns(payload, active, depth):
    removed = []
    for game in payload.get("games") or []:
        for side in game.get("sides") or []:
            offense = side.get("offense")
            for row in side.get("rows") or []:
                anytime, extras = [], []
                for pick in iter_picks(row):
                    if not active_player(active, pick.get("team") or offense, pick.get("player"), pick.get("espnId")):
                        removed.append((offense, pick.get("player"), pick.get("position")))
                        continue
                    relabel(pick, depth)
                    if pick.get("prop") == "Anytime TD":
                        anytime.append(pick)
                    else:
                        extras.append(pick)
                pack_row(row, anytime, extras)
    return removed


def scatter_index(scatter):
    found = {}
    for game, block in (scatter.get("games") or {}).items():
        for player in block.get("players") or []:
            found[(game, player.get("t"), name_key(player.get("n")))] = player
    return found


def add_missing_starter(payload, scatter, depth, name, team, game_key, position):
    """Add a touchdown row from the scatter expectation when the starter is absent."""
    player = None
    for block in (scatter.get("games") or {}).values():
        for row in block.get("players") or []:
            if row.get("t") == team and name_key(row.get("n")) == name_key(name):
                player = row
                break
    if not player:
        return False
    lam = float((player.get("s") or {}).get("td", [None, 0])[1] or 0)
    prob = round(poisson_at_least(lam, 1), 3)
    role = (depth.get(team) or {}).get(name_key(name)) or f"{position}1"
    pick = {
        "player": player.get("n") or name,
        "team": team,
        "position": position,
        "role": role,
        "prop": "Anytime TD",
        "modelProb": prob,
        "price": None,
        "book": None,
        "estimate": int(player.get("g") or 0) < 4,
        "reason": (
            f"0 rushing plus receiving TDs in {int(player.get('g') or 0)} games "
            f"({lam:.2f} expected this week, from the Week 13 scatter)."
        ),
        "status": None,
    }
    two = round(poisson_at_least(lam, 2), 3)
    extra = []
    if two >= 0.04 or lam > 0:
        extra.append({
            **pick,
            "prop": "2+ TDs",
            "modelProb": two,
            "reason": f"Same Week 13 scatter expectation ({lam:.2f}). Poisson chance of two or more.",
            "flavor": "safer_2plus" if two >= 0.12 else "long_shot",
        })
    for game in payload.get("games") or []:
        if game.get("key") != game_key and game_key not in str(game.get("game") or ""):
            continue
        for side in game.get("sides") or []:
            if side.get("offense") != team:
                continue
            for row in side.get("rows") or []:
                if row.get("position") != position:
                    continue
                names = {item.get("player") for item in iter_picks(row)}
                if pick["player"] in names:
                    if extra and not any(item.get("player") == pick["player"] and item.get("prop") == "2+ TDs" for item in iter_picks(row)):
                        row.setdefault("upside", []).append(extra[0])
                    return True
                anytime, extras = [], []
                for item in iter_picks(row):
                    if item.get("prop") == "Anytime TD":
                        anytime.append(item)
                    else:
                        extras.append(item)
                anytime.append(pick)
                extras.extend(extra)
                pack_row(row, anytime, extras)
                return True
    return False


def scrub_parlay_legs(game, active):
    kept = []
    removed = []
    for leg in game.get("legs") or []:
        if leg.get("kind") in {"ml", "spread", "ats"} or leg.get("market") in {"ML", "Spread", "ATS"}:
            kept.append(leg)
            continue
        if leg.get("player") and not active_player(active, leg.get("team"), leg.get("player"), leg.get("espnId")):
            removed.append(leg)
            continue
        kept.append(leg)
    game["legs"] = kept
    ids = {leg.get("id") for leg in kept}
    by_id = {leg.get("id"): leg for leg in kept}
    cards = []
    for card in game.get("cards") or []:
        legs = [leg_id for leg_id in card.get("legs") or [] if leg_id in ids]
        if len(legs) < 2:
            continue
        product = 1.0
        for leg_id in legs:
            product *= float(by_id[leg_id].get("p") or 0)
        card = {**card, "legs": legs, "combined": round(product, 4), "independent": round(product, 4)}
        cards.append(card)
    game["cards"] = cards
    return [leg.get("player") for leg in removed]


def series_for(frame, name, team, stat):
    column = STAT_COLS[stat]
    rows = frame[(frame["player_display_name"].map(name_key) == name_key(name)) & (frame["team"] == team) & (frame["week"] < 13)]
    if "season_type" in rows.columns:
        rows = rows[rows["season_type"].isin(["REG", "reg"])]
    rows = rows.sort_values("week")
    return [float(value or 0) for value in rows[column].fillna(0).tolist()]


def refresh_prop_lines(game, scatter_players, frame):
    """Rebuild prop lines from the scatter projection and the player's own game log."""
    changed = []
    new_legs = []
    id_map = {}
    for leg in game.get("legs") or []:
        stat = MARKET_STAT.get(leg.get("market") or "")
        if not stat or leg.get("kind") == "ml":
            new_legs.append(leg)
            continue
        source = scatter_players.get((leg.get("team"), name_key(leg.get("player"))))
        if not source:
            new_legs.append(leg)
            continue
        triple = (source.get("s") or {}).get(stat)
        if not triple or triple[1] is None:
            new_legs.append(leg)
            continue
        values = series_for(frame, leg.get("player"), leg.get("team"), stat)
        rebuilt = _prop_leg({
            "name": leg["player"],
            "team": leg["team"],
            "pos": leg.get("pos") or source.get("p"),
            "games": len(values),
            "projected": {stat: triple},
            "series": {stat: values},
            "espnId": leg.get("espnId"),
        }, stat, leg.get("defense") or source.get("o") or "")
        if not rebuilt:
            new_legs.append(leg)
            continue
        old_line = leg.get("line")
        if rebuilt["line"] != old_line or rebuilt["side"] != leg.get("side"):
            rebuilt["price"] = None
            rebuilt["book"] = None
            rebuilt["priced"] = False
            rebuilt["price_str"] = "No price in the snapshot"
            rebuilt["asof"] = None
            changed.append((leg.get("player"), leg.get("market"), old_line, rebuilt["line"], triple[1]))
        else:
            for field in ("price", "book", "priced", "price_str", "asof", "source", "priceSource", "market_p"):
                if field in leg:
                    rebuilt[field] = leg[field]
        id_map[leg.get("id")] = rebuilt["id"]
        new_legs.append(rebuilt)
    game["legs"] = new_legs
    by_id = {leg.get("id"): leg for leg in new_legs}
    for card in game.get("cards") or []:
        card["legs"] = [id_map.get(leg_id, leg_id) for leg_id in card.get("legs") or []]
        probs = [by_id[leg_id].get("p") for leg_id in card["legs"] if leg_id in by_id]
        if probs and len(probs) == len(card["legs"]):
            product = 1.0
            for prob in probs:
                product *= float(prob or 0)
            card["combined"] = round(product, 4)
            card["independent"] = round(product, 4)
    return changed


def add_qb_leg(game, frame, name, team, projection, stat="passYds"):
    values = series_for(frame, name, team, stat)
    rebuilt = _prop_leg({
        "name": name,
        "team": team,
        "pos": "QB",
        "games": len(values),
        "projected": {stat: projection},
        "series": {stat: values},
    }, stat, "")
    if not rebuilt:
        return False
    game.setdefault("legs", []).append(rebuilt)
    return True


def rates(attempts, yards, tds, ints):
    attempts = float(attempts)
    return yards / attempts, tds / attempts, ints / attempts


def shrink(career, backup, attempts, prior=200.0):
    weight = attempts / (attempts + prior)
    return weight * career + (1 - weight) * backup


def points_per_attempt(ypa, td_rate, int_rate):
    return 0.04 * ypa + 4 * td_rate - 2 * int_rate


def rattler_spec(weekly, season):
    """Same regression as compute_backup_qb_overrides.py, Week 13 only."""
    car = season[(season.player_display_name == "Spencer Rattler") & (season.season_type == "REG") & (season.attempts.fillna(0) > 0) & (season.season < 2026)]
    q26 = weekly[(weekly.player_display_name == "Spencer Rattler") & (weekly.season_type == "REG") & (weekly.week < 13)]
    att = float(car.attempts.sum() + q26.attempts.sum())
    yds = float(car.passing_yards.sum() + q26.passing_yards.sum())
    tds = float(car.passing_tds.sum() + q26.passing_tds.sum())
    ints = float(car.interceptions.sum() + q26.passing_interceptions.sum())
    career = rates(att, yds, tds, ints)
    qbs = weekly[(weekly.position == "QB") & (weekly.season_type == "REG") & (weekly.attempts.fillna(0) > 0) & (weekly.week < 13)]
    leaders = qbs.groupby(["team", "player_display_name"]).attempts.sum().reset_index()
    idx = leaders.groupby("team").attempts.idxmax()
    top = set(zip(leaders.loc[idx].team, leaders.loc[idx].player_display_name))
    backup = qbs[~qbs.apply(lambda row: (row.team, row.player_display_name) in top, axis=1)]
    batt = float(backup.attempts.sum())
    base = rates(batt, backup.passing_yards.sum(), backup.passing_tds.sum(), backup.passing_interceptions.sum())
    ypa, tdr, intr = (shrink(c, b, att) for c, b in zip(career, base))
    out = qbs[qbs.player_display_name == "Tyler Shough"]
    out_rates = rates(out.attempts.sum(), out.passing_yards.sum(), out.passing_tds.sum(), out.passing_interceptions.sum())
    raw = points_per_attempt(ypa, tdr, intr) / points_per_attempt(*out_rates)
    eff = min(raw, 1.0)
    apg = float(qbs[qbs.team == "NO"].groupby("week").attempts.sum().mean())
    before = apg * ypa
    return {
        "careerAttempts": int(att),
        "attemptsPerGame": round(apg, 2),
        "yardsPerAttempt": round(ypa, 3),
        "passYdsBeforeDefense": round(before, 1),
        "efficiency": round(eff, 4),
        "rawEfficiency": round(raw, 4),
        "outYardsPerAttempt": round(out_rates[0], 3),
        "backupYardsPerAttempt": round(base[0], 3),
        "sample2026Attempts": int(q26.attempts.sum()),
        "sample2026Yards": float(q26.passing_yards.sum()),
        "careerYards": yds,
        "careerTd": tds,
        "careerInt": ints,
        "poolAttempts": int(batt),
        "shoughAttempts": int(out.attempts.sum()),
        "own": q26,
    }


def patch_scatter(scatter, spec, purdy_games):
    game = scatter["games"]["GB-NO"]
    factor = None
    kept = []
    for player in game["players"]:
        if player.get("t") == "NO" and player.get("p") == "QB" and player.get("n") == "Tyler Shough":
            factor = player["s"]["passYds"][2]
            rush_factor = player["s"]["rushYds"][2]
            td_factor = player["s"]["td"][2]
            own = spec["own"]
            games = max(int(own.week.nunique()) if len(own) else 0, 1)
            rush = float(own.rushing_yards.sum()) / games
            td = float(own.rushing_tds.fillna(0).sum() + own.receiving_tds.fillna(0).sum()) / games
            player = {
                "n": "Spencer Rattler",
                "p": "QB",
                "t": "NO",
                "o": player.get("o") or "GB",
                "g": int(own.week.nunique()) if len(own) else 0,
                "s": {
                    "passYds": [spec["passYdsBeforeDefense"], round(spec["passYdsBeforeDefense"] * factor, 1), factor],
                    "rushYds": [round(rush, 1), round(rush * (rush_factor or 1), 1), rush_factor],
                    "td": [round(td, 2), round(td * (td_factor or 1), 2), td_factor],
                },
                "qbOverride": "QB override: Rattler starting (Shough out)",
                "careerAttempts": spec["careerAttempts"],
            }
            if player["g"] < 4:
                player["uncertain"] = True
            kept.append(player)
            continue
        if player.get("t") == "NO" and player.get("n") == "Spencer Rattler":
            factor = (player.get("s") or {}).get("passYds", [None, None, None])[2]
            kept.append(player)
            continue
        kept.append(player)
    game["players"] = kept
    ny = scatter["games"]["SF-NYG"]
    rebuilt = []
    for player in ny["players"]:
        if player.get("t") == "SF" and player.get("n") == "Mac Jones":
            games = max(len(purdy_games), 1)
            pass_avg = float(purdy_games.passing_yards.sum()) / games
            rush_avg = float(purdy_games.rushing_yards.sum()) / games
            td_avg = float(purdy_games.rushing_tds.fillna(0).sum() + purdy_games.receiving_tds.fillna(0).sum()) / games
            pass_factor = player["s"]["passYds"][2]
            rush_factor = player["s"]["rushYds"][2]
            td_factor = player["s"]["td"][2]
            rebuilt.append({
                "n": "Brock Purdy",
                "p": "QB",
                "t": "SF",
                "o": player.get("o") or "NYG",
                "g": int(purdy_games.week.nunique()),
                "s": {
                    "passYds": [round(pass_avg, 1), round(pass_avg * pass_factor, 1), pass_factor],
                    "rushYds": [round(rush_avg, 1), round(rush_avg * (rush_factor or 1), 1), rush_factor],
                    "td": [round(td_avg, 2), round(td_avg * (td_factor or 1), 2), td_factor],
                },
            })
            continue
        rebuilt.append(player)
    ny["players"] = rebuilt
    return factor


def write_overrides(spec, factor):
    note = "QB override: Rattler starting (Shough out ~6 wks)"
    detail = (
        f"Career {spec['careerAttempts']} attempts, {spec['careerYards']:.0f} yards, {int(spec['careerTd'])} TD, {int(spec['careerInt'])} INT "
        f"(nflverse player_stats plus stats_player_week_2026), regressed toward the 2026 non-starter pool ({spec['poolAttempts']} attempts) "
        f"with a 200-attempt prior. 2026 alone is {spec['sample2026Attempts']} attempts and {spec['sample2026Yards']:.0f} yards. "
        f"Efficiency is points per attempt versus Tyler Shough's 2026 ({spec['shoughAttempts']} attempts, {spec['outYardsPerAttempt']:.2f} yards per attempt). "
        f"Week 13 pass yards use the GB pass-defense factor already on the Tyler Shough scatter projection ({factor}). "
        "Shough is Out for about six weeks (ESPN Dec 1). Rattler is the Saints depth-chart QB1."
    )
    if spec["rawEfficiency"] > 1:
        detail += (
            f" The formula gives {spec['rawEfficiency']:.4f} because the starter's 2026 points per attempt is low; "
            "efficiency is capped at 1.0 so the backup is not treated as an upgrade (no team-score boost)."
        )
    entry = {
        "season": 2026,
        "team": "NO",
        "qb": "Spencer Rattler",
        "out": "Tyler Shough",
        "note": note,
        "careerAttempts": spec["careerAttempts"],
        "attemptsPerGame": spec["attemptsPerGame"],
        "yardsPerAttempt": spec["yardsPerAttempt"],
        "defenseFactor": factor,
        "passYdsBeforeDefense": spec["passYdsBeforeDefense"],
        "passYds": round(spec["passYdsBeforeDefense"] * factor, 1),
        "efficiency": spec["efficiency"],
        "outYardsPerAttempt": spec["outYardsPerAttempt"],
        "backupYardsPerAttempt": spec["backupYardsPerAttempt"],
        "sample2026Attempts": spec["sample2026Attempts"],
        "detail": detail,
    }
    if spec["rawEfficiency"] > 1:
        entry["uncappedEfficiency"] = spec["rawEfficiency"]
    for path in (DATA / "qb-starters.json", ROOT / "pipeline" / "overrides" / "qb_starters.json"):
        doc = json.loads(path.read_text())
        week = doc.setdefault("weeks", {}).setdefault("13", {})
        week["NO"] = entry
        week["SF"] = None
        path.write_text(json.dumps(doc, indent=2) + "\n")
    return entry


def main():
    dump = json.loads(DUMP.read_text())
    active, depth, reasons = espn_payloads(dump)
    weekly = pd.read_csv(WEEKLY)
    season = pd.read_parquet(SEASON, columns=["player_display_name", "season", "season_type", "attempts", "passing_yards", "passing_tds", "interceptions"])
    spec = rattler_spec(weekly, season)
    td = read_json(DATA / "td-riskscale-wk13.json")
    parlays = read_json(DATA / "parlays-wk13.json")
    scatter = read_json(DATA / "scatter-wk13.json")
    odds = read_json(DATA / "team-odds-wk13.json")
    breakout = read_json(DATA / "breakout-wk13.json")
    purdy = weekly[(weekly.player_display_name == "Brock Purdy") & (weekly.season_type == "REG") & (weekly.week < 13) & (weekly.team == "SF")]
    factor = patch_scatter(scatter, spec, purdy)
    entry = write_overrides(spec, factor)
    removed = scrub_touchdowns(td, active, depth)
    add_missing_starter(td, scatter, depth, "J.J. McCarthy", "NYG", "SF@NYG", "QB")
    add_missing_starter(td, scatter, depth, "Spencer Rattler", "NO", "GB@NO", "QB")
    add_missing_starter(td, scatter, depth, "Zach Charbonnet", "SEA", "DAL@SEA", "RB")
    add_missing_starter(td, scatter, depth, "Mack Hollins", "NE", "BUF@NE", "WR")
    index = {}
    for game, block in scatter["games"].items():
        for player in block["players"]:
            index[(player.get("t"), name_key(player.get("n")))] = player
    parlay_removed = {}
    line_changes = {}
    for key, game in (parlays.get("games") or {}).items():
        parlay_removed[key] = scrub_parlay_legs(game, active)
        if key in REFRESH_GAMES:
            line_changes[key] = refresh_prop_lines(game, index, weekly)
            if key == "GB-NO":
                rattler = index.get(("NO", name_key("Spencer Rattler")))
                if rattler and not any(leg.get("player") == "Spencer Rattler" and leg.get("market") == "Pass yds" for leg in game.get("legs") or []):
                    add_qb_leg(game, weekly, "Spencer Rattler", "NO", rattler["s"]["passYds"])
            if key == "SF-NYG":
                purdy_row = index.get(("SF", name_key("Brock Purdy")))
                if purdy_row and not any(leg.get("player") == "Brock Purdy" and leg.get("market") == "Pass yds" for leg in game.get("legs") or []):
                    add_qb_leg(game, weekly, "Brock Purdy", "SF", purdy_row["s"]["passYds"])
    for key in ("CIN-CLE", "PHI-ARI"):
        book = (odds.get("games") or {}).get(key)
        if book and key in parlays["games"]:
            apply_saved_team_odds(parlays["games"][key], book, refresh=True)
    spreads = {}
    for game in (odds.get("games") or {}).values():
        spread = game.get("spread") or {}
        for abbr in (game.get("away"), game.get("home")):
            quote = spread.get(abbr) or {}
            if quote.get("line") is not None:
                spreads[abbr] = quote["line"]
    apply_slate_flags(breakout, spreads=spreads, bye=BYE, ruled_out=reasons, qb_change={"CLE"})

    def on_this_team(row):
        team, name = row.get("team"), row.get("name")
        if active_player(active, team, name):
            return True
        return name_key(name) in (reasons.get(team) or {})

    for key in ("players", "candidates", "unvalidated"):
        breakout[key] = [row for row in breakout.get(key) or [] if on_this_team(row)]
    breakout["candidates"] = [row for row in breakout["candidates"] if (row.get("score") or 0) > 0]
    write_json(DATA / "td-riskscale-wk13.json", td)
    write_json(DATA / "parlays-wk13.json", parlays)
    write_json(DATA / "scatter-wk13.json", scatter)
    write_json(DATA / "breakout-wk13.json", breakout)
    print(json.dumps({
        "rattlerPassYds": entry["passYds"],
        "rattlerEfficiency": entry["efficiency"],
        "tdRemoved": len(removed),
        "parlayRemoved": {key: names for key, names in parlay_removed.items() if names},
        "lineChanges": {key: rows for key, rows in line_changes.items() if rows},
        "markets": {key: parlays["games"][key].get("market") is not None for key in ("CIN-CLE", "PHI-ARI")},
    }, indent=2, default=str))


if __name__ == "__main__":
    main()
