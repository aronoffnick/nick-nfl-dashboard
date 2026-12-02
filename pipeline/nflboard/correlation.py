"""Same-game correlation table and Gaussian-copula parlay probabilities.

``corr`` is the flat map the bet generator already reads: ``"{idA}|{idB}"`` →
correlation, one key per pair, ids in lexicographic order. Missing keys are
independent. An under (versus an over or a moneyline Yes) flips the sign,
because the table is the correlation of the underlying stats.

The number is a structural prior for that role pair, shrunk toward the
players' overlapping weeks when at least six games line up. Cross-team pairs
with no rule stay at 0. Every value is clamped to ±0.75 so a four-leg matrix
can still be factored.
"""
from __future__ import annotations

import math

from nflboard.distribution import inv_norm

R_LO = -0.75
R_HI = 0.75
EMPIRICAL_MIN = 6
EMPIRICAL_K = 8.0
SIMS = 8000

# (id, scope, left positions, left market, right positions, right market, r, note)
# scope: same-player, same-team, opposing. Positions are matched either way.
_RAW_RULES = (
    ("same_player_rec_yards_receptions", "same-player", ("RB", "WR", "TE"), "Rec yds", ("RB", "WR", "TE"), "Receptions", 0.50,
     "Receptions and receiving yards for the same player move together."),
    ("same_player_rush_rec_yards", "same-player", ("QB", "RB"), "Rush yds", ("QB", "RB"), "Rec yds", 0.12,
     "A player's rushing and receiving yards share a mild usage correlation."),
    ("same_player_rush_receptions", "same-player", ("RB",), "Rush yds", ("RB",), "Receptions", 0.10,
     "Backfield usage lifts rushing yards and receptions together."),
    ("same_player_pass_rush", "same-player", ("QB",), "Pass yds", ("QB",), "Rush yds", -0.08,
     "A quarterback who runs more tends to throw for fewer yards in that game."),
    ("qb_pass_wr_rec_yards", "same-team", ("QB",), "Pass yds", ("WR",), "Rec yds", 0.40,
     "Quarterback passing yards move with his wide receivers' receiving yards."),
    ("qb_pass_te_rec_yards", "same-team", ("QB",), "Pass yds", ("TE",), "Rec yds", 0.32,
     "Quarterback passing yards move with his tight end's receiving yards."),
    ("qb_pass_rb_rec_yards", "same-team", ("QB",), "Pass yds", ("RB",), "Rec yds", 0.14,
     "Checkdown yards are a smaller share of a quarterback's passing yards."),
    ("qb_pass_wr_receptions", "same-team", ("QB",), "Pass yds", ("WR",), "Receptions", 0.26,
     "Quarterback passing yards move with wide receiver receptions."),
    ("qb_pass_te_receptions", "same-team", ("QB",), "Pass yds", ("TE",), "Receptions", 0.20,
     "Quarterback passing yards move with tight end receptions."),
    ("qb_pass_rb_receptions", "same-team", ("QB",), "Pass yds", ("RB",), "Receptions", 0.10,
     "Running back receptions are weakly tied to passing yards."),
    ("qb_pass_td_wr_td", "same-team", ("QB",), "TD", ("WR",), "TD", 0.36,
     "Quarterback passing touchdowns and wide receiver anytime touchdowns land in the same games."),
    ("qb_pass_td_te_td", "same-team", ("QB",), "TD", ("TE",), "TD", 0.30,
     "Quarterback passing touchdowns and tight end anytime touchdowns land in the same games."),
    ("qb_pass_td_rb_td", "same-team", ("QB",), "TD", ("RB",), "TD", 0.12,
     "Quarterback touchdowns and running back touchdowns share a weak positive link."),
    ("qb_pass_wr_td", "same-team", ("QB",), "Pass yds", ("WR",), "TD", 0.16,
     "Bigger passing games produce more wide receiver touchdowns."),
    ("qb_pass_te_td", "same-team", ("QB",), "Pass yds", ("TE",), "TD", 0.12,
     "Bigger passing games produce more tight end touchdowns."),
    ("rb_rush_team_margin", "same-team", ("RB",), "Rush yds", ("TEAM",), "ML", 0.28,
     "Running back rushing yards rise with a positive team margin and a run-heavy script."),
    ("qb_pass_team_margin", "same-team", ("QB",), "Pass yds", ("TEAM",), "ML", 0.16,
     "Passing yards lean with the team winning, less tightly than the rushing script."),
    ("wr_rec_team_margin", "same-team", ("WR",), "Rec yds", ("TEAM",), "ML", 0.12,
     "Wide receiver yards lean mildly with the team result."),
    ("te_rec_team_margin", "same-team", ("TE",), "Rec yds", ("TEAM",), "ML", 0.10,
     "Tight end yards lean mildly with the team result."),
    ("rb_rush_qb_pass", "same-team", ("RB",), "Rush yds", ("QB",), "Pass yds", -0.12,
     "A run-heavy script and a pass-heavy script pull in opposite directions."),
    ("wr_wr_rec_yards", "same-team", ("WR",), "Rec yds", ("WR",), "Rec yds", -0.16,
     "Teammate wide receivers compete for the same targets."),
    ("wr_wr_receptions", "same-team", ("WR",), "Receptions", ("WR",), "Receptions", -0.18,
     "Teammate wide receivers compete for receptions."),
    ("te_wr_rec_yards", "same-team", ("TE",), "Rec yds", ("WR",), "Rec yds", -0.10,
     "Tight end and wide receiver yards share the passing pie."),
    ("te_wr_receptions", "same-team", ("TE",), "Receptions", ("WR",), "Receptions", -0.12,
     "Tight end and wide receiver receptions share the passing pie."),
    ("rb_wr_rec_yards", "same-team", ("RB",), "Rec yds", ("WR",), "Rec yds", -0.08,
     "Backfield targets and wide receiver targets compete."),
    ("opposing_pass_catcher_yards", "opposing", ("RB", "WR", "TE"), "Rec yds", ("RB", "WR", "TE"), "Rec yds", -0.18,
     "Opposing pass catchers move against each other: one offense is usually playing from ahead."),
    ("opposing_pass_catcher_receptions", "opposing", ("RB", "WR", "TE"), "Receptions", ("RB", "WR", "TE"), "Receptions", -0.12,
     "Opposing pass-catcher receptions lean negative with game script."),
    ("opposing_qb_pass", "opposing", ("QB",), "Pass yds", ("QB",), "Pass yds", -0.15,
     "The two quarterbacks' passing yards lean negative with game script."),
    ("opposing_rb_rush_margin", "opposing", ("RB",), "Rush yds", ("TEAM",), "ML", -0.22,
     "A back's rushing yards fall when the other team is the one pulling ahead."),
    ("opposing_moneylines", "opposing", ("TEAM",), "ML", ("TEAM",), "ML", -0.90,
     "The two moneylines cannot both win outside a tie."),
)

STAT_OF = {
    "Pass yds": "passYds",
    "Rush yds": "rushYds",
    "Rec yds": "recYds",
    "Receptions": "rec",
    "TD": "td",
}


def _rule(row) -> dict:
    ident, scope, left_pos, left_market, right_pos, right_market, rho, note = row
    return {
        "id": ident,
        "scope": scope,
        "leftPos": frozenset(left_pos),
        "leftMarket": left_market,
        "rightPos": frozenset(right_pos),
        "rightMarket": right_market,
        "r": float(rho),
        "note": note,
    }


CORR_RULES = tuple(_rule(row) for row in _RAW_RULES)


def clamp_corr(value) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return 0.0
    if not math.isfinite(number):
        return 0.0
    return min(R_HI, max(R_LO, number))


def pair_key(left_id, right_id) -> str:
    a, b = str(left_id), str(right_id)
    if b < a:
        a, b = b, a
    return f"{a}|{b}"


def corr_lookup(table, left_id, right_id) -> float:
    """Correlation of two leg ids. Either key order works. A leg with itself is 1."""
    if left_id == right_id:
        return 1.0
    if not isinstance(table, dict):
        return 0.0
    key = pair_key(left_id, right_id)
    flipped = f"{right_id}|{left_id}"
    if key in table:
        return clamp_corr(table[key])
    if flipped in table:
        return clamp_corr(table[flipped])
    return 0.0


def _overish(side) -> bool:
    return str(side or "").lower() in {"over", "yes"}


def _side_sign(left, right) -> int:
    return 1 if _overish(left.get("side")) == _overish(right.get("side")) else -1


def _slot(leg, positions, market) -> bool:
    return str(leg.get("pos") or "") in positions and str(leg.get("market") or "") == market


def _ordered_match(rule, left, right) -> bool:
    direct = _slot(left, rule["leftPos"], rule["leftMarket"]) and _slot(right, rule["rightPos"], rule["rightMarket"])
    swap = _slot(right, rule["leftPos"], rule["leftMarket"]) and _slot(left, rule["rightPos"], rule["rightMarket"])
    same_slot = rule["leftMarket"] == rule["rightMarket"] and rule["leftPos"] == rule["rightPos"]
    if same_slot:
        return direct
    return direct or swap


def _same_player(left, right) -> bool:
    if str(left.get("kind") or "") == "ml" or str(right.get("kind") or "") == "ml":
        return False
    return left.get("team") == right.get("team") and left.get("player") and left.get("player") == right.get("player")


def match_rule(left, right) -> dict | None:
    """First structural rule that fits this pair, or None."""
    if not isinstance(left, dict) or not isinstance(right, dict):
        return None
    if left.get("id") and left.get("id") == right.get("id"):
        return None
    same = _same_player(left, right)
    teammates = left.get("team") == right.get("team")
    for rule in CORR_RULES:
        scope = rule["scope"]
        if scope == "same-player" and not same:
            continue
        if scope == "same-team" and (not teammates or same):
            continue
        if scope == "opposing" and teammates:
            continue
        if _ordered_match(rule, left, right):
            return rule
    return None


def _pearson(xs, ys) -> float | None:
    n = len(xs)
    if n < 2 or n != len(ys):
        return None
    mx = sum(xs) / n
    my = sum(ys) / n
    num = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    dx = math.sqrt(sum((x - mx) ** 2 for x in xs))
    dy = math.sqrt(sum((y - my) ** 2 for y in ys))
    if dx == 0 or dy == 0:
        return None
    rho = num / (dx * dy)
    if not math.isfinite(rho):
        return None
    return max(-1.0, min(1.0, rho))


def _series(leg, players, margins) -> tuple[list, list]:
    if str(leg.get("market") or "") == "ML":
        block = (margins or {}).get(leg.get("team")) or {}
        return list(block.get("weeks") or []), [float(v) for v in (block.get("margin") or [])]
    player = (players or {}).get((leg.get("team"), leg.get("player")))
    stat = STAT_OF.get(leg.get("market"))
    if not player or not stat:
        return [], []
    weeks = list(player.get("weeks") or [])
    values = list((player.get("series") or {}).get(stat) or [])
    return weeks, values


def _aligned(left, right, players, margins) -> tuple[list[float], list[float]]:
    weeks_a, values_a = _series(left, players, margins)
    weeks_b, values_b = _series(right, players, margins)
    if not weeks_a or not weeks_b or len(weeks_a) != len(values_a) or len(weeks_b) != len(values_b):
        return [], []
    right_map = {}
    for week, value in zip(weeks_b, values_b):
        try:
            right_map[int(week)] = float(value)
        except (TypeError, ValueError):
            continue
    xs, ys = [], []
    for week, value in zip(weeks_a, values_a):
        try:
            key = int(week)
            number = float(value)
        except (TypeError, ValueError):
            continue
        if key not in right_map or not math.isfinite(number) or not math.isfinite(right_map[key]):
            continue
        xs.append(number)
        ys.append(right_map[key])
    return xs, ys


def pair_correlation(left, right, players=None, margins=None) -> dict:
    """Structural correlation for two legs, blended with overlapping weeks when n ≥ 6.

    Opposing pairs stay on the prior: those season series are not the same games.
    """
    rule = match_rule(left, right)
    if rule is None:
        teammates = isinstance(left, dict) and isinstance(right, dict) and left.get("team") == right.get("team")
        return {
            "r": 0.0,
            "rule": None,
            "n": "no paired rule" if teammates else "cross-team, set to 0",
            "scope": "same-team" if teammates else "opposing",
            "empirical": None,
        }
    rho = float(rule["r"])
    sample_n = 0
    empirical = None
    if rule["scope"] != "opposing":
        xs, ys = _aligned(left, right, players, margins)
        sample_n = len(xs)
        if sample_n >= EMPIRICAL_MIN:
            empirical = _pearson(xs, ys)
            if empirical is not None:
                rho = (sample_n * empirical + EMPIRICAL_K * float(rule["r"])) / (sample_n + EMPIRICAL_K)
    signed = clamp_corr(_side_sign(left, right) * rho)
    return {
        "r": round(signed, 4),
        "rule": rule["id"],
        "n": sample_n if empirical is not None else "structural",
        "scope": rule["scope"],
        "empirical": None if empirical is None else round(empirical, 4),
    }


def team_margins(schedule, before_week: int) -> dict:
    """Final-game margin (team score minus opponent) before ``before_week``."""
    table: dict = {}
    if schedule is None or getattr(schedule, "empty", True):
        return table
    rows = schedule[(schedule["week"] < before_week) & schedule["final"]]
    for row in rows.itertuples(index=False):
        try:
            away_score = float(row.away_score)
            home_score = float(row.home_score)
            week = int(row.week)
        except (TypeError, ValueError):
            continue
        if not math.isfinite(away_score) or not math.isfinite(home_score):
            continue
        for team, margin in ((row.away_team, away_score - home_score), (row.home_team, home_score - away_score)):
            bucket = table.setdefault(team, {"weeks": [], "margin": []})
            bucket["weeks"].append(week)
            bucket["margin"].append(margin)
    return table


def build_corr(legs, players=None, margins=None) -> tuple[dict, dict]:
    """``(corr, corrDetail)`` for one game. Zeros are omitted from ``corr``."""
    roster = {}
    for player in players or []:
        if isinstance(player, dict) and player.get("team") and player.get("name"):
            roster[(player["team"], player["name"])] = player
    usable = [leg for leg in legs or [] if isinstance(leg, dict) and leg.get("id")]
    corr = {}
    detail = {}
    for index, left in enumerate(usable):
        for right in usable[index + 1:]:
            described = pair_correlation(left, right, roster, margins)
            if described.get("rule") == "opposing_moneylines":
                # Both moneylines cannot cash except on a tie. The stored pair is 0
                # so a same-game parlay does not keep a leftover negative prior.
                described = {**described, "r": 0.0, "n": "same-game moneylines clamped to 0"}
            key = pair_key(left["id"], right["id"])
            detail[key] = {
                "r": described["r"],
                "rule": described["rule"],
                "n": described["n"],
                "scope": described["scope"],
            }
            if described["empirical"] is not None:
                detail[key]["empirical"] = described["empirical"]
            if described["r"] != 0 or described.get("rule") == "opposing_moneylines":
                corr[key] = described["r"]
    return corr, detail


def correlation_rows(legs, corr, detail=None) -> list[dict]:
    """Card rows for every pair, including zeros the flat map omits."""
    rows = []
    chosen = [leg for leg in legs or [] if isinstance(leg, dict)]
    detail = detail or {}
    for index, left in enumerate(chosen):
        for right in chosen[index + 1:]:
            key = pair_key(left.get("id"), right.get("id"))
            meta = detail.get(key) or {}
            rho = corr_lookup(corr, left.get("id"), right.get("id"))
            if meta:
                sample = meta.get("n")
            elif rho == 0:
                sample = "cross-team, set to 0" if left.get("team") != right.get("team") else "no paired rule"
            else:
                sample = "table"
            rows.append({
                "a": left.get("label") or left.get("id"),
                "b": right.get("label") or right.get("id"),
                "r": rho,
                "n": sample,
                "rule": meta.get("rule"),
            })
    return rows


def _cholesky(matrix: list[list[float]]):
    n = len(matrix)
    lower = [[0.0] * n for _ in range(n)]
    for i in range(n):
        for j in range(i + 1):
            total = matrix[i][j]
            for k in range(j):
                total -= lower[i][k] * lower[j][k]
            if i == j:
                if total <= 1e-12:
                    return None
                lower[i][i] = math.sqrt(total)
            else:
                pivot = lower[j][j]
                if pivot == 0:
                    return None
                lower[i][j] = total / pivot
    return lower


def _matrix(legs, corr) -> list[list[float]]:
    n = len(legs)
    matrix = [[0.0] * n for _ in range(n)]
    for i, left in enumerate(legs):
        matrix[i][i] = 1.0
        for j in range(i):
            rho = corr_lookup(corr, left.get("id"), legs[j].get("id"))
            matrix[i][j] = rho
            matrix[j][i] = rho
    return matrix


def _factor(matrix):
    """Cholesky, shrinking off-diagonals until the matrix factors."""
    current = [row[:] for row in matrix]
    for _ in range(8):
        lower = _cholesky(current)
        if lower is not None:
            return lower
        for i in range(len(current)):
            for j in range(len(current)):
                if i != j:
                    current[i][j] *= 0.5
    return None


def _gauss(rand):
    u = max(rand(), 1e-12)
    v = rand()
    radius = math.sqrt(-2.0 * math.log(u))
    return radius * math.cos(2.0 * math.pi * v), radius * math.sin(2.0 * math.pi * v)


def joint_probability(legs, corr, sims: int = SIMS) -> float:
    """Probability every leg hits, under the Gaussian copula in ``corr``.

    Independent pairs return the plain product. A matrix that will not factor
    falls back to that product too, so a card always has a number.
    """
    chosen = [leg for leg in legs or [] if isinstance(leg, dict)]
    if not chosen:
        return 1.0
    probs = []
    for leg in chosen:
        try:
            probs.append(float(leg.get("p")))
        except (TypeError, ValueError):
            return 0.0
        if not math.isfinite(probs[-1]):
            return 0.0
    if any(p <= 0 for p in probs):
        return 0.0
    if len(chosen) == 1:
        return min(1.0, max(0.0, probs[0]))
    moneylines = [
        leg for leg in chosen
        if str(leg.get("market") or "") == "ML" or str(leg.get("kind") or "") == "ml"
    ]
    if len({leg.get("team") for leg in moneylines if leg.get("team")}) >= 2:
        return 0.0
    product = 1.0
    for prob in probs:
        product *= prob
    matrix = _matrix(chosen, corr)
    if all(abs(matrix[i][j]) < 1e-12 for i in range(len(chosen)) for j in range(len(chosen)) if i != j):
        return product
    lower = _factor(matrix)
    if lower is None:
        return product
    cuts = [inv_norm(1.0 - min(max(p, 1e-6), 1.0 - 1e-6)) for p in probs]
    seed = 12345
    spare = None

    def rand():
        nonlocal seed
        seed = (seed * 1103515245 + 12345) % 2147483648
        return (seed + 0.5) / 2147483648

    hits = 0
    draws = max(200, int(sims))
    for _ in range(draws):
        z = []
        while len(z) < len(chosen):
            if spare is None:
                a, b = _gauss(rand)
                z.append(a)
                spare = b
            else:
                z.append(spare)
                spare = None
        ok = True
        for i in range(len(chosen)):
            value = 0.0
            for j in range(i + 1):
                value += lower[i][j] * z[j]
            if value <= cuts[i]:
                ok = False
                break
        if ok:
            hits += 1
    estimate = hits / draws
    return min(estimate, min(probs))


def rescore_parlay(game) -> dict:
    """Refresh card joint probabilities from the legs' current ``p`` and ``corr``.

    Which legs sit on a card does not change. ``independent`` stays the product.
    ``combined`` is the copula. Older boards with an empty ``corr`` keep the product.
    """
    if not isinstance(game, dict):
        return game
    by_id = {}
    for leg in game.get("legs") or []:
        if isinstance(leg, dict) and leg.get("id"):
            by_id[leg["id"]] = leg
    corr = game.get("corr") if isinstance(game.get("corr"), dict) else {}
    detail = game.get("corrDetail") if isinstance(game.get("corrDetail"), dict) else {}
    for card in game.get("safe_overlap_cards") or []:
        if not isinstance(card, dict):
            continue
        ids = card.get("legs") or []
        chosen = [by_id[ident] for ident in ids if ident in by_id]
        if len(chosen) != len(ids) or not chosen:
            continue
        product = 1.0
        for leg in chosen:
            try:
                product *= float(leg.get("p"))
            except (TypeError, ValueError):
                product = 0.0
                break
        card["independent"] = round(product, 4)
        card["combined"] = round(joint_probability(chosen, corr), 4)
        card["correlations"] = correlation_rows(chosen, corr, detail)
    return game
