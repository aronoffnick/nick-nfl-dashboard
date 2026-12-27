#!/usr/bin/env python3
"""Build flyers-inputs-wkN.json from the stats already on disk.

Candidates come from history box scores (and nflverse snaps when the public
file downloads). Scatter is used only for the defense factor and the ESPN id.
No Odds API call is made. Missing numbers stay missing.
"""
from __future__ import annotations

import json
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "pipeline"))

from flyers_books import book_key  # noqa: E402
from nflboard.distribution import dispersion  # noqa: E402
from nflboard.game_predict import qb1_situation  # noqa: E402
from nflboard.logic import CARRY_HALF_LIFE, ET, RECENT_USAGE_GAMES, _game_weight, market_implied_points, name_key  # noqa: E402
from nflboard.store import data_dir, read_json, write_json  # noqa: E402

ESPN = "https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?dates={season}&seasontype=2&week={week}&limit=100"
SNAP_URL = "https://github.com/nflverse/nflverse-data/releases/download/stats_player/snap_counts_{season}.csv"
MARKET_NAME = {"recYds": "Rec yds", "rec": "Receptions", "rushYds": "Rush yds", "passYds": "Pass yds"}
SKILL = {"QB", "RB", "WR", "TE", "FB"}


def implied_points(total, home_line, side: str):
    """ESPN homeLine is negative when the home team is favored."""
    return market_implied_points(total, home_line, side)


def redistribute(outs: list[dict], actives: list[dict]) -> dict[str, dict]:
    """Give an out teammate's recent usage to active teammates. No haircut."""
    deltas = {row["key"]: {"deltaTargetsPg": 0.0, "deltaCarriesPg": 0.0, "deltaRzPg": 0.0, "outPlayers": []} for row in actives}

    def hand_out(amount, pool, weight_of, boost_pos):
        if amount <= 0 or not pool:
            return
        boosted = max((row for row in pool if row["pos"] == boost_pos), key=lambda row: weight_of(row), default=None)
        weights = []
        for row in pool:
            weight = weight_of(row)
            if boosted is not None and row is boosted:
                weight *= 1.5
            weights.append(weight)
        scale = sum(weights)
        if scale <= 0:
            return
        for row, weight in zip(pool, weights):
            yield row, amount * weight / scale

    for gone in outs:
        target_pool = [row for row in actives if row["pos"] in {"WR", "TE", "RB"}]
        carry_pool = [row for row in actives if row["pos"] == "RB"]
        for row, share in hand_out(gone.get("targets") or 0, target_pool, lambda row: row.get("targets") or 0, gone.get("pos")):
            deltas[row["key"]]["deltaTargetsPg"] += share
            _note(deltas[row["key"]], gone)
        if gone.get("pos") == "RB":
            for row, share in hand_out(gone.get("carries") or 0, carry_pool, lambda row: row.get("carries") or 0, "RB"):
                deltas[row["key"]]["deltaCarriesPg"] += share
                _note(deltas[row["key"]], gone)
        for row, share in hand_out(gone.get("rz") or 0, target_pool, lambda row: row.get("rz") or row.get("targets") or 0, gone.get("pos")):
            deltas[row["key"]]["deltaRzPg"] += share
    return deltas


def _note(bucket, gone):
    names = {item["name"] for item in bucket["outPlayers"]}
    if gone.get("name") and gone["name"] not in names:
        bucket["outPlayers"].append({"name": gone["name"], "pos": gone.get("pos"), "status": gone.get("status") or "Out"})


def _fetch(url: str):
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(request, timeout=20) as response:
        return response.read()


def _mean(values):
    usable = [float(value) for value in values if value is not None]
    if not usable:
        return None
    return sum(usable) / len(usable)


def _tier(pos: str, rank: int) -> str:
    if pos == "QB":
        return "QB"
    if pos == "WR":
        return "WR5+" if rank >= 5 else f"WR{rank}"
    if pos == "RB":
        return "RB3+" if rank >= 3 else f"RB{rank}"
    if pos == "TE":
        return "TE3+" if rank >= 3 else f"TE{rank}"
    return pos


def build_inputs(root: Path, season: int, week: int, fetch=True) -> dict:
    folder = data_dir(root)
    history = read_json(folder / f"history-{season}.json") or {}
    scatter = read_json(folder / f"scatter-wk{week}.json") or {}
    td = read_json(folder / f"td-riskscale-wk{week}.json") or {}
    odds = read_json(folder / f"team-odds-wk{week}.json") or {}
    coverage = read_json(folder / f"coverage-wk{week}.json") or {}
    td_cov = read_json(folder / f"td-coverage-wk{week}.json") or {}
    anytime = read_json(folder / f"anytime-td-wk{week}.json") or {}
    games = _games(td, odds, coverage, season, week, fetch)
    factors, ids = _scatter_index(scatter)
    ids = {**_pick_ids(td), **{key: value for key, value in ids.items() if value}}
    logs = _logs(history, week)
    statuses = _statuses(fetch) if fetch else {}
    players = _players(logs, factors, ids, games, td_cov, coverage, _with_dropped(statuses, td), season, week, history)
    quotes = _quotes(td, anytime, ids, week)
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    quote_files = [f"td-riskscale-wk{week}.json"]
    if anytime:
        quote_files.append(f"anytime-td-wk{week}.json")
    return {
        "schemaVersion": 1,
        "season": season,
        "week": week,
        "generatedAt": now,
        "holdByMarket": {"atd": 0.12, "td2": 0.15, "rushYds": 0.12, "recYds": 0.12, "rec": 0.10, "passYds": 0.10},
        "quotesSource": {
            "files": quote_files,
            "note": "Each quote is copied from the saved week files named here. This build does not fetch a sportsbook. asOf is the timestamp already stored on that saved price.",
            "count": len(quotes),
        },
        "games": list(games.values()),
        "players": players,
        "quotes": quotes,
    }


def _games(td, odds, coverage, season, week, fetch):
    live = {}
    if fetch:
        try:
            payload = json.loads(_fetch(ESPN.format(season=season, week=week)))
            for event in payload.get("events") or []:
                comp = (event.get("competitions") or [{}])[0]
                odd = (comp.get("odds") or [None])[0] or {}
                live[str(event.get("id"))] = odd.get("overUnder")
        except Exception as exc:  # noqa: BLE001 — season totals remain the fallback
            print(f"ESPN scoreboard was not used ({exc}).")
    table = {}
    saved = odds.get("games") or {}
    for game in td.get("games") or []:
        key = str(game.get("key") or "")
        if "@" not in key:
            continue
        away, home = key.split("@", 1)
        pair = f"{away}-{home}"
        saved_row = saved.get(pair) or {}
        spread = (saved_row.get("spread") or {})
        home_line = spread.get("homeLine")
        total = (saved_row.get("total") or {}).get("line")
        if total is None:
            total = live.get(str(game.get("espnEventId")))
        source = "market" if total is not None and home_line is not None else "season"
        sides = {}
        for side in game.get("sides") or []:
            abbr = side.get("offense")
            if source == "market":
                which = "home" if abbr == home else "away"
                points = implied_points(total, home_line, which)
            else:
                points = side.get("impliedTeamPoints")
            if points is None:
                continue
            sides[abbr] = {
                "opp": side.get("defense"),
                "impliedPts": round(float(points), 2),
                "impliedSource": source,
                "book": saved_row.get("book"),
                "asOf": saved_row.get("asOf"),
                "ptsSeason": side.get("impliedTeamPoints"),
            }
        defense = {}
        for side in game.get("sides") or []:
            defense[side.get("defense")] = {"factors": {}, "coverage": _coverage(coverage, away, home, side.get("offense"))}
        table[str(game.get("espnEventId") or pair)] = {
            "gameId": str(game.get("espnEventId") or pair),
            "away": away,
            "home": home,
            "kickoffUtc": _utc(game.get("kickoffUtc")),
            "kickoffEt": game.get("kickoff"),
            "status": "pre",
            "teams": sides,
            "defense": defense,
            "_pair": pair,
        }
    return table


def _utc(value):
    text = str(value or "")
    if text.endswith("Z"):
        return text
    if len(text) == 16:
        return text + ":00Z"
    return text or None


def _coverage(doc, away, home, offense):
    game = (doc.get("games") or {}).get(f"{away}-{home}") or {}
    block = ((game.get("offenses") or {}).get(offense) or {})
    mix = block.get("mix") or {}
    if not mix:
        return {"man": None, "zone": None, "stale": block.get("mixNote") == "stale"}
    man = float(mix.get("COVER_0") or 0) + float(mix.get("COVER_1") or 0) + float(mix.get("2_MAN") or 0)
    return {"man": round(man, 4), "zone": round(max(0.0, 1 - man), 4), "stale": block.get("mixNote") == "stale"}


def _pick_ids(td):
    ids = {}
    for game in td.get("games") or []:
        for side in game.get("sides") or []:
            for block in side.get("rows") or []:
                picks = [block.get("confident"), block.get("relativelySafe"), *(block.get("upside") or [])]
                for pick in picks:
                    if isinstance(pick, dict) and pick.get("espnId") and pick.get("player"):
                        ids[(name_key(pick.get("player")), pick.get("team"))] = str(pick.get("espnId"))
    return ids


def _scatter_index(scatter):
    factors = {}
    ids = {}
    for game in (scatter.get("games") or {}).values():
        for player in game.get("players") or []:
            key = (name_key(player.get("n")), player.get("t"))
            stats = {}
            for stat, triple in (player.get("s") or {}).items():
                if isinstance(triple, list) and len(triple) >= 3 and isinstance(triple[2], (int, float)):
                    stats[stat] = triple[2]
            factors[key] = stats
            if player.get("e"):
                ids[key] = str(player.get("e"))
    return factors, ids


def _logs(history, week):
    by_player = {}
    for game in history.get("games") or []:
        if int(game.get("week") or 0) >= int(week):
            continue
        for side_name in ("away", "home"):
            side = game.get(side_name) or {}
            abbr = side.get("abbr")
            points = side.get("points")
            for player in ((side.get("playerBox") or {}).get("players") or []):
                pos = player.get("position")
                if pos not in SKILL:
                    continue
                if pos == "FB":
                    pos = "RB"
                key = (name_key(player.get("name")), abbr)
                by_player.setdefault(key, []).append({
                    "week": game.get("week"),
                    "pos": pos,
                    "name": player.get("name"),
                    "gsisId": player.get("id"),
                    "team": abbr,
                    "points": points,
                    "targets": player.get("targets") or 0,
                    "carries": player.get("carries") or 0,
                    "rec": player.get("rec") or 0,
                    "recYds": player.get("recYds") or 0,
                    "rushYds": player.get("rushYds") or 0,
                    "passYds": player.get("passYds") or 0,
                    "rushTD": player.get("rushTD") or 0,
                    "recTD": player.get("recTD") or 0,
                })
    return by_player


def _with_dropped(statuses, td):
    merged = dict(statuses)
    for game in td.get("games") or []:
        for row in game.get("dropped") or []:
            reason = str(row.get("reason") or "")
            if "quarterback" in reason:
                continue
            if not any(token in reason.lower() for token in ("out", "inactive", "reserve", "suspended", "doubtful", "roster")):
                continue
            key = (name_key(row.get("player")), row.get("team"))
            incoming = {"state": "out" if "roster" not in reason.lower() else "inactive", "label": reason}
            prior = merged.get(key) or {}
            # A same-day Out / roster drop wins over a stale Questionable tag.
            if not prior or not _is_out(prior.get("state")):
                merged[key] = incoming
    return merged


def _statuses(fetch):
    if not fetch:
        return {}
    try:
        from nflboard.availability import fetch_availability
        availability = fetch_availability(datetime.now(ET).date())
    except (Exception, SystemExit) as exc:  # noqa: BLE001 — keep the previous board when ESPN is down
        print(f"ESPN injuries were not used ({exc}).")
        return {}
    out = {}
    for abbr, players in (availability or {}).items():
        for name, status in (players or {}).items():
            if str(name).isdigit():
                continue
            out[(name_key(name), abbr)] = {"state": str(status).lower(), "label": status}
    for abbr, players in (getattr(availability, "questionable", None) or {}).items():
        for name, status in (players or {}).items():
            if str(name).isdigit():
                continue
            out.setdefault((name_key(name), abbr), {"state": "questionable", "label": status or "Questionable"})
    try:
        from nflboard.availability import LEAGUE_URL, fetch_json, reported_active
        payload = fetch_json(LEAGUE_URL)
    except Exception as exc:  # noqa: BLE001 — keep the statuses already read
        print(f"ESPN Active lines were not used ({exc}).")
        return out
    # An Active line on the current injury report clears a stale Questionable tag.
    # A current Out or inactive designation still wins.
    for abbr, players in (reported_active(payload) or {}).items():
        for name, status in (players or {}).items():
            if str(name).isdigit():
                continue
            key = (name_key(name), abbr)
            if key in out and _is_out(out[key]["state"]):
                continue
            out[key] = {"state": "active", "label": status or "Active"}
    return out


def _players(logs, factors, ids, games, td_cov, coverage_doc, statuses, season, week, history):
    cov_index = {}
    for key, row in (td_cov.get("players") or {}).items():
        cov_index[name_key(row.get("name"))] = {"idxMan": row.get("idxMan"), "idxZone": row.get("idxZone")}
    team_games = {}
    for key, rows in logs.items():
        team_games.setdefault(rows[-1]["team"], []).append((key, rows))
    priors = _td_priors(logs)
    played = history.get("games") or []
    rows = []
    for team, members in team_games.items():
        game = next((item for item in games.values() if team in (item.get("teams") or {})), None)
        if not game:
            continue
        team_weeks = _logged_weeks(members)
        ranked = _ranks(
            [(key, series) for key, series in members if not _idle(series, team_weeks)],
            team_weeks,
        )
        actives = []
        outs = []
        prepared = []
        for key, series in members:
            series = sorted(series, key=lambda row: int(row["week"]))
            if _idle(series, team_weeks):
                continue
            last = series[-3:]
            status = statuses.get(key) or {"state": "unknown", "label": "n/a"}
            record = {
                "key": name_key(series[-1]["name"]),
                "name": series[-1]["name"],
                "pos": series[-1]["pos"],
                "team": team,
                "targets": _mean([row["targets"] for row in last]) or 0,
                "carries": _mean([row["carries"] for row in last]) or 0,
                "rz": 0,
                "status": status,
                "series": series,
            }
            prepared.append(record)
            if _is_out(status["state"]) and _recent(series):
                outs.append({**record, "status": status["label"]})
            elif not _is_out(status["state"]):
                actives.append(record)
        vacated = redistribute(outs, actives)
        leader = qb1_situation(team, week, played)
        for record in prepared:
            if _is_out(record["status"]["state"]):
                continue
            factor = factors.get((record["key"], team)) or {}
            espn = ids.get((record["key"], team))
            if not espn or not factor:
                continue
            pos = record["pos"]
            series = record["series"]
            baseline = {}
            for market, label in MARKET_NAME.items():
                if market == "passYds" and pos != "QB":
                    continue
                if market == "rushYds" and pos not in {"RB", "QB"}:
                    continue
                if market in {"rec", "recYds"} and pos == "QB":
                    continue
                values = [row[market] for row in series]
                mu = _mean(values)
                if mu is None:
                    continue
                sigma, _n, _source = dispersion(values, pos, label)
                baseline[market] = {"mu0": round(mu, 2), "sigma": sigma}
            player_tds = sum((row["rushTD"] if pos == "QB" else row["rushTD"] + row["recTD"]) for row in series)
            team_td = sum((row["points"] or 0) / 7 for row in series)
            prior = priors.get(pos)
            share = None if prior is None or team_td <= 0 else (player_tds + 3 * prior) / (team_td + 3)
            opp = game["teams"][team]["opp"]
            defense = dict(game["defense"].get(opp) or {})
            defense["factors"] = {
                "rushYds": factor.get("rushYds"),
                "rec": factor.get("rec"),
                "recYds": factor.get("recYds"),
                "passYds": factor.get("passYds"),
                "td": factor.get("td"),
            }
            side = game["teams"][team]
            qb_primary = leader.get("qb1") and name_key(leader.get("starter")) == name_key(leader.get("qb1"))
            rows.append({
                "espnId": espn,
                "gsisId": series[-1].get("gsisId"),
                "name": record["name"],
                "team": team,
                "pos": pos,
                "gameId": game["gameId"],
                "opp": opp,
                "tier": _tier(pos, ranked.get(record["key"], 9)),
                "gamesPlayed": len(series),
                "starter": pos == "QB" and name_key(record["name"]) == name_key(leader.get("starter")),
                "qbNotPrimary": pos != "QB" and not qb_primary,
                "qbUncertain": pos != "QB" and bool(leader.get("uncertain")),
                "status": record["status"],
                "snap": {"last3": None, "season": None},
                "usage": {"last3": {"targetsPg": round(record["targets"], 2), "carriesPg": round(record["carries"], 2), "rzPg": 0}, "season": {"targetsPg": round(_mean([row["targets"] for row in series]) or 0, 2), "carriesPg": round(_mean([row["carries"] for row in series]) or 0, 2), "rzPg": 0}},
                "baseline": baseline,
                "tdShare": None if share is None else round(share, 4),
                "priorTdShare": prior,
                "coverage": cov_index.get(record["key"]),
                "defense": defense,
                "vacated": vacated.get(record["key"]) or {"deltaTargetsPg": 0, "deltaCarriesPg": 0, "deltaRzPg": 0, "outPlayers": []},
                "impliedPts": side["impliedPts"],
                "impliedSource": side["impliedSource"],
                "kickoffUtc": game["kickoffUtc"],
                "kickoffEt": game["kickoffEt"],
            })
    return rows


def _td_priors(logs):
    nums = {}
    dens = {}
    for series in logs.values():
        if not series:
            continue
        pos = series[-1]["pos"]
        tds = sum(row["rushTD"] + (0 if pos == "QB" else row["recTD"]) for row in series)
        denom = sum((row["points"] or 0) / 7 for row in series)
        nums[pos] = nums.get(pos, 0) + tds
        dens[pos] = dens.get(pos, 0) + denom
    return {pos: (nums[pos] / dens[pos] if dens.get(pos) else None) for pos in nums}


def _logged_weeks(members) -> list[int]:
    found = set()
    for _key, series in members:
        for row in series:
            found.add(int(row["week"]))
    return sorted(found)


def _log_touches(row) -> float:
    return float(row.get("carries") or 0) + float(row.get("targets") or 0) + (1.0 if float(row.get("passYds") or 0) else 0.0)


def _recent_log_touches(series, team_weeks) -> float:
    recent = set(team_weeks[-RECENT_USAGE_GAMES:])
    return sum(_log_touches(row) for row in series if int(row["week"]) in recent)


def _idle(series, team_weeks) -> bool:
    """A non-quarterback with no touches in the team's last few games.

    Same window as the role sheet. Quarterbacks stay, and a missing log is not
    treated as idle. Byes are not in `team_weeks`.
    """
    if not series or not team_weeks:
        return False
    if series[-1].get("pos") == "QB":
        return False
    return _recent_log_touches(series, team_weeks) <= 0


def _weighted_carry_total(series, team_weeks) -> float:
    """Carry total weighted toward recent team games. A missed week is zero."""
    weights = {week: _game_weight(index, len(team_weeks), CARRY_HALF_LIFE) for index, week in enumerate(team_weeks)}
    by_week = {int(row["week"]): float(row.get("carries") or 0) for row in series}
    return sum(by_week.get(week, 0.0) * weight for week, weight in weights.items())


def _ranks(members, team_weeks=None):
    """RB order follows recency-weighted carries. Receivers keep season targets."""
    weeks = list(team_weeks or _logged_weeks(members))
    groups = {}
    for key, series in members:
        pos = series[-1]["pos"]
        if pos == "RB":
            weight = _weighted_carry_total(series, weeks)
        elif pos in {"WR", "TE"}:
            weight = sum(row["targets"] for row in series)
        else:
            weight = sum(row["carries"] for row in series)
        groups.setdefault(pos, []).append((weight, name_key(series[-1]["name"])))
    ranks = {}
    for pos, group in groups.items():
        ordered = sorted(group, key=lambda item: (-item[0], item[1]))
        for index, (_weight, key) in enumerate(ordered, start=1):
            ranks[key] = index
    return ranks


def _recent(series) -> bool:
    last = series[-3:]
    played = 0
    for row in last:
        if (row["targets"] or 0) + (row["carries"] or 0) + (row["passYds"] or 0) > 0:
            played += 1
    return played >= 2 and len(series) >= 3


def _is_out(state: str) -> bool:
    text = str(state or "").strip().lower()
    if not text or text in {"active", "probable", "questionable", "unknown", "n/a"}:
        return False
    if text in {"out", "ir", "pup", "nfi", "doubtful", "inactive", "suspended"}:
        return True
    return any(token in text for token in (
        "out", "injured reserve", "doubtful", "inactive", "suspended",
        "pup", "nfi", "exempt", "physically unable", "commissioner",
    ))


def _quotes(td, anytime, ids, week=None):
    quotes = []
    anytime_file = f"anytime-td-wk{week}.json" if week else "anytime-td"
    td_file = f"td-riskscale-wk{week}.json" if week else "td-riskscale"
    for row in anytime.get("quotes") or []:
        key = book_key(row.get("book") or row.get("bookKey"))
        if not key or row.get("price") is None:
            continue
        quotes.append({**row, "bookKey": key, "market": row.get("market") or "atd", "sourceFile": anytime_file})
    for game in td.get("games") or []:
        snapshot_asof = (game.get("priceSnapshot") or {}).get("asOf")
        for side in game.get("sides") or []:
            for block in side.get("rows") or []:
                for slot in ("confident", "relativelySafe"):
                    _take_pick(quotes, block.get(slot), ids, snapshot_asof, td_file, game.get("key"))
                for pick in block.get("upside") or []:
                    _take_pick(quotes, pick, ids, snapshot_asof, td_file, game.get("key"))
    return quotes


def _take_pick(quotes, pick, ids, snapshot_asof=None, source_file=None, source_game=None):
    if not isinstance(pick, dict):
        return
    # Touchdowns keep the overall best book. Flyers use the saved supported-book
    # price when prices.py recorded one from the same snapshot.
    price = pick.get("flyersPrice")
    book = pick.get("flyersBook")
    if price in (None, "") or not book:
        price = pick.get("price")
        book = pick.get("book")
    if price in (None, ""):
        return
    key = book_key(book)
    if not key:
        return
    prop = str(pick.get("prop") or "")
    market = "td2" if prop.startswith("2") else "atd" if "TD" in prop else None
    if market is None:
        return
    try:
        price = int(str(price).replace("+", ""))
    except (TypeError, ValueError):
        return
    joined = ids.get((name_key(pick.get("player")), pick.get("team")))
    quotes.append({
        "espnId": str(joined or pick.get("espnId") or ""),
        "market": market,
        "threshold": None,
        "lineType": "plus",
        "side": "over",
        "price": price,
        "book": book,
        "bookKey": key,
        "asOf": pick.get("asOf") or snapshot_asof,
        "source": pick.get("priceSource") or "pipeline",
        "sourceFile": source_file,
        "sourceGame": source_game,
        "oppositePrice": None,
    })


def main():
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--season", type=int, default=2026)
    parser.add_argument("--week", type=int)
    parser.add_argument("--auto", action="store_true")
    parser.add_argument("--offline", action="store_true")
    args = parser.parse_args()
    weeks = [args.week] if args.week else []
    if args.auto or not weeks:
        folder = data_dir(ROOT)
        for path in folder.glob("td-riskscale-wk*.json"):
            digits = "".join(ch for ch in path.stem if ch.isdigit())
            if digits:
                weeks.append(int(digits))
        weeks = sorted(set(weeks))[-2:]
    for week in weeks:
        payload = build_inputs(ROOT, args.season, week, fetch=not args.offline)
        path = data_dir(ROOT) / f"flyers-inputs-wk{week}.json"
        write_json(path, payload)
        print(f"wrote {path.name} ({len(payload['players'])} players, {len(payload['quotes'])} quotes)")


if __name__ == "__main__":
    main()
