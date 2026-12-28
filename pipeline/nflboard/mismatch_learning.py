"""Tune mismatch cutoffs from archived parlay prices, without a call log.

Each week the pipeline keeps one compact archive of the priced parlay legs
(props, anytime touchdowns, and moneylines). After games are final, those
legs are classified with the same edge and ratio test the bet generator uses,
graded against the history file, and grouped by the label the generator shows:
mismatch, big mismatch, or mismatch + high confidence.

A cutoff moves only when two tags each have enough graded results and one
hit rate pulls clearly ahead. The step is at most 10% of the current value,
and hard floors and ceilings keep the numbers from running away. With no
graded sample the cutoffs stay at 5 points, 1.25×, and 10 points.
"""
from __future__ import annotations

import argparse
import math
import sys
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT / "pipeline") not in sys.path:
    sys.path.insert(0, str(ROOT / "pipeline"))

from nflboard.logic import name_key, norm_team  # noqa: E402
from nflboard.store import data_dir, read_json, write_json  # noqa: E402

DEFAULT_MIN_EDGE = 0.05
DEFAULT_MIN_RATIO = 1.25
DEFAULT_BIG_EDGE = 0.10
HIGH_CONFIDENCE_MIN = 0.40

FLOOR_EDGE = 0.02
CEILING_EDGE = 0.15
FLOOR_RATIO = 1.05
CEILING_RATIO = 2.0
FLOOR_BIG = 0.06
CEILING_BIG = 0.30
SEPARATION = 0.02

MIN_SAMPLE = 20
CLEAR_GAP = 0.08
TIE_GAP = 0.03
STEP = Decimal("0.10")
RATIO_LEAD = 0.10

STAT_OF = {
    "pass yds": "passYds",
    "rush yds": "rushYds",
    "rec yds": "recYds",
    "receptions": "rec",
}
TAGS = ("mismatch", "big", "high_confidence")


def defaults():
    return {
        "minEdge": DEFAULT_MIN_EDGE,
        "minRatio": DEFAULT_MIN_RATIO,
        "bigEdge": DEFAULT_BIG_EDGE,
        "tunedWeek": None,
        "note": "",
    }


def _finite(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number):
        return None
    return number


def normalize_thresholds(raw):
    """Return cutoffs inside the floors and ceilings. Missing values use the defaults."""
    raw = raw or {}
    base = defaults()

    def pick(key, floor, ceiling):
        number = _finite(raw.get(key))
        if number is None:
            return base[key]
        return min(ceiling, max(floor, number))

    edge = pick("minEdge", FLOOR_EDGE, CEILING_EDGE)
    ratio = pick("minRatio", FLOOR_RATIO, CEILING_RATIO)
    big = pick("bigEdge", FLOOR_BIG, CEILING_BIG)
    if big < edge + SEPARATION:
        big = min(CEILING_BIG, edge + SEPARATION)
    tuned = raw.get("tunedWeek")
    try:
        tuned = int(tuned) if tuned is not None else None
    except (TypeError, ValueError):
        tuned = None
    return {
        "minEdge": edge,
        "minRatio": ratio,
        "bigEdge": big,
        "tunedWeek": tuned,
        "note": raw.get("note") or "",
    }


def step_value(value, direction, floor, ceiling):
    """Move by 10% and stop at the floor or ceiling. direction is 1 or -1."""
    factor = Decimal("1") + STEP if direction > 0 else Decimal("1") - STEP
    stepped = (Decimal(str(value)) * factor).quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP)
    clamped = min(Decimal(str(ceiling)), max(Decimal(str(floor)), stepped))
    return float(clamped)


def american_implied(price):
    number = _finite(price)
    if number is None or number == 0:
        return None
    if number < 0:
        return (-number) / (-number + 100)
    return 100 / (number + 100)


def book_gap(probability, price, opposite, thresholds):
    """Same arithmetic as dashboard/src/props/tdScorers.js bookGap."""
    model = _finite(probability)
    raw = american_implied(price)
    if model is None or raw is None or raw <= 0:
        return None
    book = raw
    other = american_implied(opposite)
    if other is not None and other > 0:
        book = raw / (raw + other)
    if not book > 0:
        return None
    limits = normalize_thresholds(thresholds)
    edge = model - book
    return {
        "edge": edge,
        "ratio": model / book,
        "bookProb": book,
        "likely": model + 1e-9 >= HIGH_CONFIDENCE_MIN,
        "big": edge + 1e-9 >= limits["bigEdge"],
    }


def classify_call(probability, price, opposite, thresholds, kind=None):
    limits = normalize_thresholds(thresholds)
    gap = book_gap(probability, price, opposite, limits)
    if gap is None:
        return None
    if gap["edge"] + 1e-9 < limits["minEdge"] or gap["ratio"] + 1e-9 < limits["minRatio"]:
        return None
    gap["tag"] = tag_for(kind, probability, gap)
    return gap


def tag_for(kind, probability, gap):
    """Match the bet-generator badge: high confidence wins over big mismatch."""
    model = _finite(probability) or 0
    if kind == "td" and model + 1e-9 >= HIGH_CONFIDENCE_MIN:
        return "high_confidence"
    if gap.get("big"):
        return "big"
    return "mismatch"


def _price(value):
    if isinstance(value, str):
        value = value.strip().replace("+", "")
        if not value:
            return None
    number = _finite(value)
    if number is None or number == 0:
        return None
    if number == int(number):
        return int(number)
    return number


def _probability(value):
    number = _finite(value)
    if number is None or number <= 0 or number >= 1:
        return None
    return number


def extract_legs(parlay):
    """Priced props, touchdowns, and moneylines. A blank price is left out."""
    legs = []
    for game_key, game in (parlay or {}).get("games", {}).items():
        raw = game.get("legs") or []
        priced_sides = [leg for leg in raw if leg.get("kind") == "ml" and _price(leg.get("price")) is not None]
        for leg in raw:
            kind = leg.get("kind")
            if kind not in {"prop", "td", "ml"}:
                continue
            price = _price(leg.get("price"))
            probability = _probability(leg.get("p"))
            if price is None or probability is None:
                continue
            item = {
                "game": game_key,
                "kind": kind,
                "player": leg.get("player") or "",
                "team": leg.get("team") or "",
                "market": leg.get("market") or "",
                "side": leg.get("side") or "",
                "price": price,
                "p": probability,
            }
            line = _finite(leg.get("line"))
            if line is not None:
                item["line"] = line
            if kind == "ml":
                other = next((side for side in priced_sides if side is not leg and side.get("team") != leg.get("team")), None)
                opposite = _price(other.get("price")) if other else None
                if opposite is not None:
                    item["oppositePrice"] = opposite
            legs.append(item)
    return legs


def index_history(history):
    found = {}
    for game in (history or {}).get("games") or []:
        try:
            week = int(game.get("week"))
        except (TypeError, ValueError):
            continue
        away = norm_team((game.get("away") or {}).get("abbr"))
        home = norm_team((game.get("home") or {}).get("abbr"))
        if not away or not home:
            continue
        found[(week, f"{away}-{home}")] = game
    return found


def _scored(game):
    if not game:
        return False
    for side in ("away", "home"):
        if _finite((game.get(side) or {}).get("points")) is None:
            return False
    return True


def week_is_complete(parlay, history_index, week):
    keys = list((parlay or {}).get("games") or {})
    if not keys:
        return False
    return all(_scored(history_index.get((week, key))) for key in keys)


def _find_player(game, team, name):
    wanted = norm_team(team)
    side = None
    for which in ("away", "home"):
        block = game.get(which) or {}
        if norm_team(block.get("abbr")) == wanted:
            side = block
            break
    if side is None:
        return None
    target = name_key(name)
    for player in (side.get("playerBox") or {}).get("players") or []:
        if name_key(player.get("name")) == target:
            return player
    return None


def grade_leg(leg, game):
    """hit, miss, push, or None when the actual is not in the history file."""
    if not _scored(game):
        return None
    kind = leg.get("kind")
    if kind == "ml":
        team = norm_team(leg.get("team"))
        away = game.get("away") or {}
        home = game.get("home") or {}
        if team == norm_team(away.get("abbr")):
            ours, theirs = away.get("points"), home.get("points")
        elif team == norm_team(home.get("abbr")):
            ours, theirs = home.get("points"), away.get("points")
        else:
            return None
        if ours > theirs:
            return "hit"
        if ours < theirs:
            return "miss"
        return "push"
    player = _find_player(game, leg.get("team"), leg.get("player"))
    if player is None:
        return None
    if kind == "td":
        scored = float(player.get("rushTD") or 0) + float(player.get("recTD") or 0)
        return "hit" if scored >= 1 else "miss"
    if kind != "prop":
        return None
    stat = STAT_OF.get(str(leg.get("market") or "").strip().lower())
    if stat is None or stat not in player or _finite(player.get(stat)) is None:
        return None
    line = _finite(leg.get("line"))
    if line is None:
        return None
    actual = float(player[stat])
    if actual == line:
        return "push"
    side = str(leg.get("side") or "").strip().lower()
    if side == "over":
        return "hit" if actual > line else "miss"
    if side == "under":
        return "hit" if actual < line else "miss"
    return None


def grade_archive(archive, history_index, thresholds):
    week = int(archive.get("week"))
    calls = []
    for leg in archive.get("legs") or []:
        gap = classify_call(leg.get("p"), leg.get("price"), leg.get("oppositePrice"), thresholds, leg.get("kind"))
        if gap is None:
            continue
        result = grade_leg(leg, history_index.get((week, leg.get("game"))))
        if result is None:
            continue
        calls.append({
            "week": week,
            "game": leg.get("game"),
            "kind": leg.get("kind"),
            "market": leg.get("market") or "",
            "tag": gap["tag"],
            "result": result,
            "edge": gap["edge"],
            "ratio": gap["ratio"],
        })
    return calls


def _decided(calls):
    return [call for call in calls if call.get("result") in {"hit", "miss"}]


def _rate(calls):
    decided = _decided(calls)
    if not decided:
        return None
    return sum(1 for call in decided if call["result"] == "hit") / len(decided)


def _median(values):
    ordered = sorted(values)
    count = len(ordered)
    if not count:
        return None
    mid = count // 2
    if count % 2:
        return ordered[mid]
    return (ordered[mid - 1] + ordered[mid]) / 2


def _bucket(calls):
    found = {tag: [] for tag in TAGS}
    for call in calls or []:
        if call.get("tag") in found and call.get("result") in {"hit", "miss", "push"}:
            found[call["tag"]].append(call)
    return found


def _compare(mismatch, big):
    left = _decided(mismatch)
    right = _decided(big)
    if len(left) < MIN_SAMPLE or len(right) < MIN_SAMPLE:
        return "short"
    gap = _rate(right) - _rate(left)
    if gap >= CLEAR_GAP:
        return "big_ahead"
    if gap <= -CLEAR_GAP:
        return "mismatch_ahead"
    if abs(gap) <= TIE_GAP:
        return "tie"
    return "unclear"


def select_pair(calls):
    """Use one market when it has a full sample. Otherwise pool every market.

    Two markets that are each large enough and point different ways do not move.
    """
    buckets = _bucket(calls)
    markets = {}
    for tag in ("mismatch", "big"):
        for call in buckets[tag]:
            markets.setdefault(call.get("market") or "", {"mismatch": [], "big": []})[tag].append(call)
    ready = []
    for market, groups in markets.items():
        verdict = _compare(groups["mismatch"], groups["big"])
        if verdict in {"big_ahead", "mismatch_ahead", "tie"}:
            size = len(_decided(groups["mismatch"])) + len(_decided(groups["big"]))
            ready.append((verdict, groups["mismatch"], groups["big"], market, size))
    if len(ready) == 1:
        verdict, mismatch, big, market, _size = ready[0]
        return verdict, mismatch, big, market
    if len(ready) > 1:
        if len({item[0] for item in ready}) != 1:
            return "split", buckets["mismatch"], buckets["big"], "mixed"
        ready.sort(key=lambda item: -item[4])
        verdict, mismatch, big, market, _size = ready[0]
        return verdict, mismatch, big, market
    pooled = _compare(buckets["mismatch"], buckets["big"])
    return pooled, buckets["mismatch"], buckets["big"], "all"


def _points(edge):
    points = round(float(edge) * 100, 1)
    if abs(points - round(points)) < 1e-9:
        return str(int(round(points)))
    return f"{points:.1f}"


def _percent(rate):
    if rate is None:
        return "—"
    return f"{int(round(rate * 100))}%"


def _counts(calls):
    buckets = _bucket(calls)
    summary = {}
    for tag, rows in buckets.items():
        decided = _decided(rows)
        summary[tag] = {"n": len(decided), "hits": sum(1 for row in decided if row["result"] == "hit"), "pushes": sum(1 for row in rows if row["result"] == "push")}
    return summary


def drift(calls, current=None):
    """One weekly step from the tag hit rates. Short samples leave the cutoffs alone."""
    current = normalize_thresholds(current)
    verdict, mismatch, big, scope = select_pair(calls)
    counts = _counts(calls)
    edge = current["minEdge"]
    ratio = current["minRatio"]
    big_edge = current["bigEdge"]
    new_edge, new_ratio, new_big = edge, ratio, big_edge
    mismatch_rate = _rate(mismatch)
    big_rate = _rate(big)

    if verdict == "big_ahead":
        cap = min(CEILING_EDGE, big_edge - SEPARATION)
        nudged = step_value(edge, 1, FLOOR_EDGE, cap)
        if nudged > edge + 1e-9:
            new_edge = nudged
        winner_ratio = _median([call["ratio"] for call in _decided(big)])
        loser_ratio = _median([call["ratio"] for call in _decided(mismatch)])
        if winner_ratio is not None and loser_ratio is not None and winner_ratio >= loser_ratio + RATIO_LEAD:
            cap_ratio = min(CEILING_RATIO, winner_ratio)
            nudged_ratio = step_value(ratio, 1, FLOOR_RATIO, cap_ratio)
            if nudged_ratio > ratio + 1e-9:
                new_ratio = nudged_ratio
    elif verdict in {"mismatch_ahead", "tie"}:
        floor = max(FLOOR_BIG, edge + SEPARATION)
        nudged = step_value(big_edge, -1, floor, CEILING_BIG)
        if nudged < big_edge - 1e-9:
            new_big = nudged

    moved = (new_edge, new_ratio, new_big) != (edge, ratio, big_edge)
    tuned = current["tunedWeek"]
    if moved:
        weeks = [call.get("week") for call in list(mismatch) + list(big) if call.get("week") is not None]
        if weeks:
            tuned = max(weeks)
    note = _note(verdict, scope, counts, mismatch_rate, big_rate, edge, new_edge, ratio, new_ratio, big_edge, new_big)
    return {
        "minEdge": new_edge,
        "minRatio": new_ratio,
        "bigEdge": new_big,
        "tunedWeek": tuned,
        "note": note,
        "moved": moved,
        "verdict": verdict,
        "counts": counts,
    }


def _note(verdict, scope, counts, mismatch_rate, big_rate, edge, new_edge, ratio, new_ratio, big_edge, new_big):
    mismatch_n = counts["mismatch"]["n"]
    big_n = counts["big"]["n"]
    prefix = "" if scope in {None, "all"} else f"On {scope}, "
    if verdict == "short":
        if mismatch_n == 0 and big_n == 0 and counts["high_confidence"]["n"] == 0:
            return "No graded mismatch calls yet, so the cutoffs stay at 5 points, 1.25×, and 10 points."
        def counted(count):
            return f"{count} graded call" if count == 1 else f"{count} graded calls"
        return (
            f"{prefix}Mismatch has {counted(mismatch_n)} and big mismatch has {counted(big_n)}. "
            f"Each needs {MIN_SAMPLE} before a cutoff can move."
        )
    if verdict == "split":
        return "Markets disagree, so the cutoffs stay put."
    rates = (
        f"{prefix}Big mismatch hit {_percent(big_rate)} (n={big_n}) and "
        f"mismatch hit {_percent(mismatch_rate)} (n={mismatch_n})"
    )
    if verdict == "unclear":
        return f"{rates}. The gap is not large enough to move a cutoff."
    if verdict == "big_ahead":
        if new_edge > edge + 1e-9:
            text = f"{rates}, so the edge floor moved from {_points(edge)} points to {_points(new_edge)} points."
        else:
            text = f"{rates}. The edge floor is already at its limit."
        if new_ratio > ratio + 1e-9:
            text += f" The ratio floor moved from {ratio:g}× to {new_ratio:g}×."
        return text
    if new_big < big_edge - 1e-9:
        reason = "close enough that" if verdict == "tie" else "so"
        lead = "Mismatch is holding up with big mismatch" if verdict == "tie" else rates
        if verdict == "tie":
            return f"{prefix}{lead}, {reason} the big-mismatch edge moved from {_points(big_edge)} points to {_points(new_big)} points."
        return f"{rates}, so the big-mismatch edge moved from {_points(big_edge)} points to {_points(new_big)} points."
    if verdict == "tie":
        return f"{prefix}Mismatch is holding up with big mismatch, and the big-mismatch edge stayed put so it does not cross its floor."
    return f"{rates}. The big-mismatch edge is already at its floor."


def archive_path(root: Path, week: int) -> Path:
    return data_dir(root) / f"parlay-archive-wk{week}.json"


def threshold_path(root: Path) -> Path:
    return data_dir(root) / "mismatch-thresholds.json"


def _completed_games(parlay, history_index, week):
    done = []
    for key in (parlay or {}).get("games") or {}:
        if _scored(history_index.get((week, key))):
            done.append(key)
    return done


def refresh_archives(root: Path, history, season: int):
    """Keep priced legs for finished games, and freeze the week when every game is final.

    A completed game's archived prices stay put even while later games that week
    are still open. Unplayed games stay unfrozen and ungraded.
    """
    index = index_history(history)
    written = []
    folder = data_dir(root)
    for path in sorted(folder.glob("parlays-wk*.json")):
        digits = "".join(ch for ch in path.stem if ch.isdigit())
        if not digits or not path.name.startswith("parlays-wk"):
            continue
        week = int(digits)
        existing = read_json(archive_path(root, week))
        if existing and existing.get("frozen"):
            written.append({
                "week": week,
                "frozen": True,
                "legs": len(existing.get("legs") or []),
                "frozenGames": list(existing.get("frozenGames") or []),
            })
            continue
        parlay = read_json(path) or {}
        current_legs = extract_legs(parlay)
        frozen_games = []
        for key in list((existing or {}).get("frozenGames") or []) + _completed_games(parlay, index, week):
            if key not in frozen_games:
                frozen_games.append(key)
        if existing and frozen_games:
            kept = [leg for leg in existing.get("legs") or [] if leg.get("game") in frozen_games]
            fresh = [leg for leg in current_legs if leg.get("game") not in frozen_games]
            legs = kept + fresh
        else:
            legs = current_legs
        frozen = week_is_complete(parlay, index, week)
        payload = {
            "season": season,
            "week": week,
            "frozen": frozen,
            "frozenGames": frozen_games,
            "legs": legs,
        }
        write_json(archive_path(root, week), payload)
        written.append({"week": week, "frozen": frozen, "legs": len(legs), "frozenGames": frozen_games})
    return written


def load_archives(root: Path):
    archives = []
    for path in sorted(data_dir(root).glob("parlay-archive-wk*.json")):
        payload = read_json(path)
        if payload:
            archives.append(payload)
    return archives


def public_thresholds(result):
    return {
        "minEdge": result["minEdge"],
        "minRatio": result["minRatio"],
        "bigEdge": result["bigEdge"],
        "tunedWeek": result["tunedWeek"],
        "note": result["note"],
    }


def run(root: Path, season: int = 2026, tune: bool = True):
    root = Path(root)
    history = read_json(data_dir(root) / f"history-{season}.json") or {"games": []}
    archives = refresh_archives(root, history, season)
    current = normalize_thresholds(read_json(threshold_path(root)))
    index = index_history(history)
    calls = []
    for archive in load_archives(root):
        calls.extend(grade_archive(archive, index, current))
    graded = len([call for call in calls if call["result"] != "push"])
    if not tune:
        return {"season": season, "archives": archives, "graded": graded, "thresholds": public_thresholds(current), "tuned": False}
    updated = drift(calls, current)
    payload = public_thresholds(updated)
    write_json(threshold_path(root), payload)
    return {"season": season, "archives": archives, "graded": graded, "thresholds": payload, "tuned": True}


def main(argv=None):
    parser = argparse.ArgumentParser(description="Archive priced parlay legs and tune mismatch cutoffs")
    parser.add_argument("--season", type=int, default=2026)
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--no-tune", action="store_true", help="Freeze and grade archives without moving mismatch cutoffs")
    args = parser.parse_args(argv)
    import json
    summary = run(args.root.resolve(), args.season, tune=not args.no_tune)
    print(json.dumps(summary, indent=2))
    return summary


if __name__ == "__main__":
    main()
