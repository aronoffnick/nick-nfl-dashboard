"""Player-stat hit probabilities from a normal distribution.

Sigma is the player's game-to-game dispersion, shrunk toward a position and
market prior. Fewer than two usable games, or a flat series, uses that prior
alone. The mean starts at the projection. A larger sample shifts it, in sigma
units, toward how often the player has landed on this side of the line. The
same normal is what a nearest or shifted book line is re-evaluated with.

Probabilities stay inside 0.02–0.98. The leg id and the model ``line`` are not
touched here.
"""
from __future__ import annotations

import math

P_LO = 0.02
P_HI = 0.98
SIGMA_K = 4.0
ANCHOR_K = 8.0
# Same shrink the old hit count used, so a long sample still recognizes a
# player who clears a line near his average more often than a symmetric normal.
EMPIRICAL_K = 4.0
PLAYER_GAMES = 8

# Typical weekly residual, in the stat's own units. A short sample falls back here.
PRIOR_SIGMA = {
    ("QB", "Pass yds"): 68.0,
    ("QB", "Rush yds"): 18.0,
    ("QB", "TD"): 0.85,
    ("RB", "Rush yds"): 32.0,
    ("RB", "Rec yds"): 18.0,
    ("RB", "Receptions"): 1.7,
    ("RB", "TD"): 0.70,
    ("WR", "Rec yds"): 34.0,
    ("WR", "Receptions"): 2.2,
    ("WR", "Rush yds"): 6.0,
    ("WR", "TD"): 0.65,
    ("TE", "Rec yds"): 24.0,
    ("TE", "Receptions"): 1.6,
    ("TE", "Rush yds"): 3.0,
    ("TE", "TD"): 0.55,
}
MARKET_PRIOR = {
    "Pass yds": 70.0,
    "Rush yds": 28.0,
    "Rec yds": 30.0,
    "Receptions": 2.0,
    "TD": 0.70,
}


def prior_sigma(pos, market) -> float:
    """Position prior, then the market prior, then a small positive floor."""
    found = PRIOR_SIGMA.get((str(pos or ""), str(market or "")))
    if found is None:
        found = MARKET_PRIOR.get(str(market or ""))
    if found is None or not math.isfinite(float(found)) or float(found) <= 0:
        return 1.0
    return float(found)


def normal_cdf(z: float) -> float:
    return 0.5 * (1.0 + math.erf(float(z) / math.sqrt(2.0)))


def inv_norm(p: float) -> float:
    """Acklam's inverse normal, the same approximation the bet generator uses."""
    a = (
        -39.69683028665376, 220.9460984245205, -275.9285104469687,
        138.357751867269, -30.66479806614716, 2.506628277459239,
    )
    b = (
        -54.47609879822406, 161.5858368580409, -155.6989798598866,
        66.80131188771972, -13.28068155288572,
    )
    c = (
        -0.007784894002430293, -0.3223964580411365, -2.400758277161838,
        -2.549732539343734, 4.374664141464968, 2.938163982698783,
    )
    d = (0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416)
    q0 = min(max(float(p), 1e-12), 1.0 - 1e-12)
    if q0 < 0.02425:
        q = math.sqrt(-2.0 * math.log(q0))
        return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / (
            ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0)
        )
    if q0 > 1.0 - 0.02425:
        q = math.sqrt(-2.0 * math.log(1.0 - q0))
        return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / (
            ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0)
        )
    q = q0 - 0.5
    r = q * q
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (
        (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1.0)
    )


def clip_prob(value) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return 0.5
    if not math.isfinite(number):
        return 0.5
    return min(P_HI, max(P_LO, number))


def _overish(side) -> bool:
    return str(side or "").lower() in {"over", "yes"}


def _usable(values) -> list[float]:
    found = []
    for value in values or []:
        try:
            number = float(value)
        except (TypeError, ValueError):
            continue
        if math.isfinite(number):
            found.append(number)
    return found


def _bounded_sigma(sigma: float, prior: float) -> float:
    floor = max(0.25, 0.15 * prior)
    cap = 2.5 * prior
    if not math.isfinite(sigma) or sigma <= 0:
        return prior
    return min(cap, max(floor, sigma))


def sample_std(values) -> tuple[float | None, int]:
    """Sample standard deviation. Fewer than two games has no dispersion."""
    xs = _usable(values)
    n = len(xs)
    if n < 2:
        return None, n
    mean = sum(xs) / n
    var = sum((x - mean) ** 2 for x in xs) / (n - 1)
    if var < 0 or not math.isfinite(var):
        return None, n
    return math.sqrt(var), n


def dispersion(values, pos, market) -> tuple[float, int, str]:
    """``(sigma, n, source)``. Source is ``prior``, ``shrunk``, or ``player``."""
    prior = prior_sigma(pos, market)
    std, n = sample_std(values)
    if std is None or std == 0 or n < 2:
        return round(_bounded_sigma(prior, prior), 4), n, "prior"
    var = (n * std * std + SIGMA_K * prior * prior) / (n + SIGMA_K)
    sigma = _bounded_sigma(math.sqrt(var), prior)
    source = "player" if n >= PLAYER_GAMES else "shrunk"
    return round(sigma, 4), n, source


def normal_side(center, sigma, line, side) -> float:
    """Probability of ``side`` at ``line`` for a normal centered at ``center``."""
    try:
        scale = float(sigma)
        loc = float(center)
        target = float(line)
    except (TypeError, ValueError):
        return 0.5
    if not math.isfinite(scale) or scale <= 0 or not math.isfinite(loc) or not math.isfinite(target):
        return 0.5
    z = (target - loc) / scale
    if _overish(side):
        probability = 1.0 - normal_cdf(z)
    else:
        probability = normal_cdf(z)
    return clip_prob(probability)


def _hits(values, line, side) -> tuple[int, int]:
    try:
        target = float(line)
    except (TypeError, ValueError):
        return 0, 0
    if not math.isfinite(target):
        return 0, 0
    # Same operator as the side rule (projection on the line is an Over) and the
    # dashboard hit rate (`value >= line`). An Under is everything strictly below.
    over = _overish(side)
    xs = _usable(values)
    hits = 0
    for value in xs:
        if over and value >= target:
            hits += 1
        elif not over and value < target:
            hits += 1
    return hits, len(xs)


def mean_for_probability(line, sigma, side, probability) -> float:
    """Normal mean that puts ``probability`` on ``side`` of ``line``."""
    p = clip_prob(probability)
    scale = max(float(sigma), 1e-6)
    z = inv_norm(1.0 - p) if _overish(side) else inv_norm(p)
    return float(line) - z * scale


def hit_probability(center, line, side, values, pos, market) -> dict:
    """Sigma probability at ``line``, with a small-sample fallback to the prior.

    ``p`` and ``modelP`` match. ``mu`` is the calibrated mean, so a later line
    can be priced with ``normal_side(mu, sigma, other_line, side)``.
    """
    sigma, _n, source = dispersion(values, pos, market)
    sigma = round(float(sigma), 2)
    try:
        loc = float(center)
        target = float(line)
    except (TypeError, ValueError):
        loc, target = 0.0, 0.0
    if not math.isfinite(loc):
        loc = 0.0
    if not math.isfinite(target):
        target = loc
    raw = normal_side(loc, sigma, target, side)
    hits, used = _hits(values, target, side)
    if used <= 0:
        anchor = raw
    else:
        empirical = (hits + EMPIRICAL_K / 2.0) / (used + EMPIRICAL_K)
        weight = used / (used + ANCHOR_K)
        anchor = weight * empirical + (1.0 - weight) * raw
    anchor = clip_prob(anchor)
    mu = mean_for_probability(target, sigma, side, anchor)
    # Re-read the anchor through the stored normal so model and book lines share it.
    priced = normal_side(mu, sigma, target, side)
    rounded = round(priced, 3)
    return {
        "p": rounded,
        "modelP": rounded,
        "normalP": round(raw, 3),
        "sigma": round(float(sigma), 2),
        "sigmaSource": source,
        "sigmaN": used,
        "mu": round(mu, 4),
        "modelLine": target,
        "pLine": target,
        "hits": hits,
        "n": used,
    }


def _line_number(value):
    number = round(float(value), 2)
    if abs(number - round(number)) < 1e-9:
        return int(round(number))
    return number


def recompute_at_line(leg, target_line) -> bool:
    """Set ``p`` at ``target_line`` from the leg's stored normal.

    The model line, leg id, and side stay put. A leg from an older board,
    with no ``mu`` or ``sigma``, is left unchanged. The model line itself
    returns the stored ``modelP`` so rounding does not move it.
    """
    if not isinstance(leg, dict):
        return False
    if leg.get("mu") is None or leg.get("sigma") is None:
        return False
    try:
        target = float(target_line)
        mu = float(leg["mu"])
        sigma = float(leg["sigma"])
    except (TypeError, ValueError):
        return False
    if not math.isfinite(target) or not math.isfinite(mu) or not math.isfinite(sigma) or sigma <= 0:
        return False
    model_line = leg.get("modelLine", leg.get("line"))
    try:
        on_model = model_line is not None and abs(float(model_line) - target) <= 0.01
    except (TypeError, ValueError):
        on_model = False
    if on_model and leg.get("modelP") is not None:
        try:
            priced = float(leg["modelP"])
        except (TypeError, ValueError):
            priced = normal_side(mu, sigma, target, leg.get("side"))
    else:
        priced = normal_side(mu, sigma, target, leg.get("side"))
    priced = clip_prob(priced)
    leg["p"] = round(priced, 3)
    leg["pLine"] = _line_number(target)
    leg["rating"] = int(round(leg["p"] * 100))
    return True


def restore_model_probability(leg) -> bool:
    """Put ``p`` back on the model line after a nearest-line price is cleared."""
    if not isinstance(leg, dict) or leg.get("modelP") is None:
        return False
    try:
        priced = clip_prob(leg["modelP"])
    except (TypeError, ValueError):
        return False
    leg["p"] = round(priced, 3)
    if leg.get("modelLine") is not None:
        leg["pLine"] = leg["modelLine"]
    elif "line" in leg:
        leg["pLine"] = leg.get("line")
    leg["rating"] = int(round(leg["p"] * 100))
    return True
