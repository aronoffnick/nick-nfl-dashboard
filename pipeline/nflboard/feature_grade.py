"""Grade feature signals against results and propose weights inside the PR 1 caps.

`grade_rows` records a `_feature_block` next to a week's actuals. Scales, lines, leg
ids, and hit probabilities do not read it. A missing feature row is counted and
left out of every signal.

The offline fit is a shrunk through-origin slope of actual/projected on each
score. It proposes weights only. `feature-weights.json` stays disabled until
someone copies a proposal on purpose. Per-feature multipliers stay inside ±5%
(0.95–1.05), the product stays inside [0.90, 1.10], and the momentum net
multiple stays inside ±8% (0.92–1.08).
"""
from __future__ import annotations

import json
import math
from pathlib import Path

from nflboard.features import (
    BOOST_HI,
    BOOST_LO,
    DEFAULT_WEIGHTS,
    FEATURE_HI,
    FEATURE_LO,
    MOMENTUM_NET_CAP,
    PER_FEATURE_CAP,
    FeatureTable,
    clamp_net,
    combine_boost,
    default_caps,
    feature_multiplier,
    load_features,
)

FIT_PRIOR = 40
MIN_FIT_SAMPLES = 8
RATIO_LO = 0.25
RATIO_HI = 4.0
PROB_CLIP = 1e-6
METRIC_PLACES = 6

# Largest score each weight is allowed to see. The fit tightens a cap when a
# real score is larger, and it never loosens these.
SCORE_CEILINGS = {
    "signal": 8.0,  # rising 2 + output 2 + bounce 1 + favorable 2 + td rate 1
    "trendUsage": 1.0,
    "trendOutput": 1.0,
    "momentum": MOMENTUM_NET_CAP,
    "breakout": 5.0,  # red zone 2 + inside-10 1 + snap 1 + opportunities 1
    "stocks": 1.0,
}

_NUMERIC = "numeric"
_ARROW = "arrow"
_FLAG = "flag"
_BUCKET_ORDER = {
    _NUMERIC: ("low", "mid", "high"),
    _ARROW: ("down", "up"),
    _FLAG: ("off", "on"),
}
_LIFT_ENDS = {
    _NUMERIC: ("high", "low"),
    _ARROW: ("up", "down"),
    _FLAG: ("on", "off"),
}
_RB_FLAGS = ("underdogBy3", "priorSpike", "qbChange")
_SIGNAL_SPECS = (
    {"key": "signal_score", "kind": _NUMERIC, "edges": (2.0, 4.0), "source": "signal_score"},
    {"key": "trendUsage", "kind": _ARROW, "source": "trendUsage"},
    {"key": "trendOutput", "kind": _ARROW, "source": "trendOutput"},
    {"key": "momentum", "kind": _NUMERIC, "edges": (-0.02, 0.02), "source": "momentum_score"},
    {"key": "stocks", "kind": _NUMERIC, "edges": (-0.25, 0.25), "source": "stocks"},
    {"key": "breakout", "kind": _NUMERIC, "edges": (1.0, 3.0), "source": "breakout"},
    {"key": "boost", "kind": _NUMERIC, "edges": (0.999, 1.001), "source": "boost"},
    {"key": "rbNegative.underdogBy3", "kind": _FLAG, "source": "underdogBy3"},
    {"key": "rbNegative.priorSpike", "kind": _FLAG, "source": "priorSpike"},
    {"key": "rbNegative.qbChange", "kind": _FLAG, "source": "qbChange"},
    {"key": "receiverFlags", "kind": _FLAG, "source": "receiverFlags"},
)


def _finite(value) -> bool:
    if isinstance(value, bool) or value is None:
        return False
    if isinstance(value, (int, float)):
        return math.isfinite(float(value))
    return False


def _number(value):
    if isinstance(value, bool) or value is None:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number):
        return None
    return number


def _round(value, places=METRIC_PLACES):
    if value is None or not _finite(value):
        return None
    return round(float(value), places)


def clip_probability(probability: float) -> float:
    """Keep log-loss finite when a bucket is all hits or all misses."""
    if probability <= PROB_CLIP:
        return PROB_CLIP
    if probability >= 1.0 - PROB_CLIP:
        return 1.0 - PROB_CLIP
    return float(probability)


def clipped_ratio(ratio: float) -> float:
    """Cap a single game so one outlier does not set the weight."""
    if ratio < RATIO_LO:
        return RATIO_LO
    if ratio > RATIO_HI:
        return RATIO_HI
    return float(ratio)


def brier_score(pairs) -> float | None:
    """Mean squared error of `(probability, hit)` pairs. Empty → None."""
    rows = [(float(prob), float(hit)) for prob, hit in pairs or []]
    if not rows:
        return None
    return sum((prob - hit) ** 2 for prob, hit in rows) / len(rows)


def log_loss(pairs) -> float | None:
    """Mean log-loss. Probabilities are clipped to `(1e-6, 1-1e-6)`."""
    rows = [(clip_probability(float(prob)), float(hit)) for prob, hit in pairs or []]
    if not rows:
        return None
    total = 0.0
    for prob, hit in rows:
        total += -(hit * math.log(prob) + (1.0 - hit) * math.log(1.0 - prob))
    return total / len(rows)


def regression_slope(pairs) -> float:
    """Through-origin slope of `(ratio - 1)` on score. No spread → 0.

    Ratios are clipped to `[0.25, 4]` before the slope is taken. A score that
    does not vary has no lift, so the slope is 0 even when every ratio is high.
    """
    clean = []
    for score, ratio in pairs or []:
        score = _number(score)
        ratio = _number(ratio)
        if score is None or ratio is None or ratio <= 0:
            continue
        clean.append((score, clipped_ratio(ratio)))
    if len(clean) < 2:
        return 0.0
    scores = [score for score, _ in clean]
    if max(scores) - min(scores) <= 1e-12:
        return 0.0
    denom = sum(score * score for score, _ in clean)
    if denom <= 0:
        return 0.0
    slope = sum(score * (ratio - 1.0) for score, ratio in clean) / denom
    if not math.isfinite(slope):
        return 0.0
    return slope


def shrink_weight(slope: float, n: int, prior: int = FIT_PRIOR) -> float:
    """Pull the slope toward 0. `n / (n + prior)`, same shape as the week scales."""
    slope = _number(slope)
    if slope is None or n <= 0:
        return 0.0
    return slope * (n / (n + prior))


def numeric_label(value: float, low_edge: float, high_edge: float) -> str:
    if value < low_edge:
        return "low"
    if value < high_edge:
        return "mid"
    return "high"


def raw_multiplier(weight, score) -> float:
    """`1 + weight * score` before the ±5% clamp."""
    weight = _number(weight) or 0.0
    score = _number(score) or 0.0
    return 1.0 + weight * score


def _ceilings(observed=None) -> dict:
    ceilings = dict(SCORE_CEILINGS)
    for key, value in (observed or {}).items():
        if key not in ceilings:
            continue
        magnitude = abs(_number(value) or 0.0)
        if magnitude > ceilings[key]:
            ceilings[key] = magnitude
    return ceilings


def _directed_score(weight: float, ceiling: float, high: bool) -> float:
    if weight > 0:
        return ceiling if high else -ceiling
    if weight < 0:
        return -ceiling if high else ceiling
    return 0.0


def extreme_product(weights, ceilings=None, high: bool = True) -> float:
    """Product of raw multipliers at each feature's worst legal score."""
    ceilings = _ceilings(ceilings)
    product = 1.0
    for key in DEFAULT_WEIGHTS:
        weight = _number((weights or {}).get(key)) or 0.0
        if weight == 0:
            continue
        score = _directed_score(weight, ceilings[key], high)
        product *= raw_multiplier(weight, score)
    return product


def cap_report(weights, ceilings=None) -> dict:
    """Whether these weights stay inside the caps without relying on the clamp.

    `feature_multiplier` and `combine_boost` would hide a too-large weight.
    This report looks at `1 + weight * score` itself.
    """
    ceilings = _ceilings(ceilings)
    terms = []
    per_ok = True
    for key in DEFAULT_WEIGHTS:
        weight = _number((weights or {}).get(key)) or 0.0
        ceiling = ceilings[key]
        for score in (ceiling, -ceiling):
            raw = raw_multiplier(weight, score)
            if raw < FEATURE_LO - 1e-9 or raw > FEATURE_HI + 1e-9:
                per_ok = False
        terms.append({
            "key": key,
            "weight": weight,
            "ceiling": ceiling,
            "high": raw_multiplier(weight, ceiling if weight >= 0 else -ceiling),
            "low": raw_multiplier(weight, -ceiling if weight >= 0 else ceiling),
        })
    high = extreme_product(weights, ceilings, True)
    low = extreme_product(weights, ceilings, False)
    # Strict on the product. A millionth over 1.10 is still over the cap, and the
    # search below walks back until the computed product is inside.
    combined_ok = math.isfinite(high) and math.isfinite(low) and low >= BOOST_LO and high <= BOOST_HI
    return {
        "perFeature": {"ok": per_ok, "bounds": [FEATURE_LO, FEATURE_HI], "terms": terms},
        "combined": {"ok": combined_ok, "low": low, "high": high, "bounds": [BOOST_LO, BOOST_HI]},
        "momentumNet": {
            "ok": True,
            "cap": MOMENTUM_NET_CAP,
            "bounds": [1.0 - MOMENTUM_NET_CAP, 1.0 + MOMENTUM_NET_CAP],
        },
    }


def _inside(weights, ceilings) -> bool:
    report = cap_report(weights, ceilings)
    return bool(report["perFeature"]["ok"] and report["combined"]["ok"])


def enforce_weight_caps(weights, ceilings=None) -> dict:
    """Shrink weights until every legal score stays inside the PR 1 caps.

    Unknown keys are dropped. A non-finite weight becomes 0. Each feature is
    capped on its own first (`|weight * ceiling| <= 5%`). If the product of
    those six extremes is still outside `[0.90, 1.10]`, every weight is scaled
    by the same factor. The returned weights do not need the runtime clamp.
    """
    ceilings = _ceilings(ceilings)
    capped = {}
    for key in DEFAULT_WEIGHTS:
        weight = _number((weights or {}).get(key)) or 0.0
        limit = PER_FEATURE_CAP / ceilings[key]
        if weight > limit:
            weight = limit
        elif weight < -limit:
            weight = -limit
        capped[key] = weight
    if _inside(capped, ceilings):
        return capped
    best = {key: 0.0 for key in DEFAULT_WEIGHTS}
    lo, hi = 0.0, 1.0
    for _ in range(60):
        mid = (lo + hi) / 2.0
        trial = {key: value * mid for key, value in capped.items()}
        if _inside(trial, ceilings):
            best = trial
            lo = mid
        else:
            hi = mid
    if not _inside(best, ceilings):
        return {key: 0.0 for key in DEFAULT_WEIGHTS}
    return best


def _empty_signals() -> dict:
    return {
        "attached": False,
        "signal_score": None,
        "trendUsage": None,
        "trendOutput": None,
        "momentum": None,
        "stocks": None,
        "breakout": None,
        "boost": None,
        "rbNegative": None,
        "receiverFlags": None,
        "scores": {key: None for key in DEFAULT_WEIGHTS},
    }


def _arrow(value):
    if value in ("up", "down"):
        return value
    return None


def _clamped_sharpe(stocks) -> float | None:
    if not isinstance(stocks, dict):
        return None
    sharpe = _number(stocks.get("sharpe"))
    if sharpe is None:
        return None
    return max(-1.0, min(1.0, sharpe))


def signals_from_feature(row) -> dict:
    """Copy one feature row into the fields the grade and the fit both read.

    Momentum nets outside ±8% are clamped before they are stored. Receiver and
    tight-end flags stay on `receiverFlags` and do not become a breakout score.
    """
    parsed = _empty_signals()
    if not isinstance(row, dict):
        return parsed
    parsed["attached"] = True
    trend = row.get("trend") if isinstance(row.get("trend"), dict) else {}
    usage = _arrow(trend.get("usage"))
    output = _arrow(trend.get("output"))
    signal = _number(row.get("signal"))
    if signal is None and isinstance(row.get("scores"), dict):
        signal = _number(row["scores"].get("signal"))
    momentum = row.get("momentum") if isinstance(row.get("momentum"), dict) else {}
    net = clamp_net(momentum.get("net"))
    stocks = _clamped_sharpe(row.get("stocks") if isinstance(row.get("stocks"), dict) else None)
    breakout = row.get("breakout") if isinstance(row.get("breakout"), dict) else {}
    ranked = bool(breakout.get("ranked")) and breakout.get("position") in {"RB", "FB"}
    breakout_score = float(breakout.get("score") or 0.0) if ranked else None
    negatives = None
    if ranked:
        negatives = {}
        raw_neg = breakout.get("negative") if isinstance(breakout.get("negative"), dict) else {}
        for name in _RB_FLAGS:
            value = _number(raw_neg.get(name))
            if value is not None:
                negatives[name] = value
    receiver = None
    if breakout.get("metadataOnly"):
        flags = breakout.get("flags") if isinstance(breakout.get("flags"), list) else []
        receiver = [str(flag) for flag in flags if flag]
    boost = _number(row.get("boost"))
    parsed.update({
        "signal_score": signal,
        "trendUsage": usage,
        "trendOutput": output,
        "momentum": net,
        "stocks": stocks,
        "breakout": breakout_score,
        "boost": boost,
        "rbNegative": negatives,
        "receiverFlags": receiver,
        "scores": {
            "signal": signal,
            "trendUsage": None if usage is None else (1.0 if usage == "up" else -1.0),
            "trendOutput": None if output is None else (1.0 if output == "up" else -1.0),
            "momentum": None if net is None else net - 1.0,
            "stocks": stocks,
            "breakout": breakout_score,
        },
    })
    return parsed


def _lookup(table, team, name):
    if table is None or not team or not name:
        return None
    from nflboard.logic import name_key

    return table.get((team, name_key(name)))


def _prediction(row):
    if not isinstance(row, dict):
        return None
    if "pred" in row and row.get("pred") is not None:
        return _number(row.get("pred"))
    return _number(row.get("baseline"))


def coerce_features(features):
    """FeatureTable, a saved features document, or None. Anything else is missing."""
    if features is None:
        return None
    if isinstance(features, FeatureTable):
        return features
    if isinstance(features, dict) and any(key in features for key in ("players", "weights", "enabled")):
        players = features.get("players")
        if players is not None and not isinstance(players, list):
            return None
        try:
            return load_features(features)
        except (TypeError, ValueError):
            return None
    return None


def features_for_week(root, week):
    """Load `features-wkN.json`. A missing or unreadable file grades as no features."""
    from nflboard.store import data_dir, read_json

    path = data_dir(Path(root)) / f"features-wk{week}.json"
    try:
        payload = read_json(path)
    except (OSError, json.JSONDecodeError, ValueError, TypeError):
        return None
    return coerce_features(payload)


def _caps_block() -> dict:
    return {
        "perFeature": PER_FEATURE_CAP,
        "feature": [FEATURE_LO, FEATURE_HI],
        "combined": [BOOST_LO, BOOST_HI],
        "momentumNet": MOMENTUM_NET_CAP,
        "momentumMultiple": [1.0 - MOMENTUM_NET_CAP, 1.0 + MOMENTUM_NET_CAP],
    }


def _clamp_momentum_score(score):
    """Momentum's fit score is `net - 1`, and the net multiple stays inside ±8%."""
    score = _number(score)
    if score is None:
        return None
    return max(-MOMENTUM_NET_CAP, min(MOMENTUM_NET_CAP, score))


def _signal_value(outcome, source):
    if source == "momentum_score":
        scores = outcome.get("scores") if isinstance(outcome.get("scores"), dict) else {}
        if scores.get("momentum") is not None:
            return _clamp_momentum_score(scores.get("momentum"))
        net = clamp_net(outcome.get("momentum"))
        return None if net is None else net - 1.0
    if source in _RB_FLAGS:
        negatives = outcome.get("rbNegative")
        if not isinstance(negatives, dict):
            return None
        if source not in negatives:
            return "off"
        return "on"
    if source == "receiverFlags":
        flags = outcome.get("receiverFlags")
        if flags is None:
            return None
        return "on" if flags else "off"
    return outcome.get(source)


def _sample(outcome, spec) -> dict:
    raw = _signal_value(outcome, spec["source"])
    base = {
        "label": None,
        "value": None,
        "hit": outcome.get("hit"),
        "td_hit": outcome.get("tdHit"),
        "residual": outcome.get("residual"),
    }
    kind = spec["kind"]
    if kind == _ARROW:
        if raw not in ("up", "down"):
            return base
        base["label"] = raw
        base["value"] = 1.0 if raw == "up" else -1.0
        return base
    if kind == _FLAG:
        if raw not in ("on", "off"):
            return base
        base["label"] = raw
        if spec["source"] in _RB_FLAGS:
            # Off means the penalty did not fire, so the multiplier is 1.
            base["value"] = 1.0 if raw == "off" else _number((outcome.get("rbNegative") or {}).get(spec["source"]))
        elif spec["source"] == "receiverFlags":
            base["value"] = float(len(outcome.get("receiverFlags") or []))
        else:
            base["value"] = 1.0 if raw == "on" else 0.0
        return base
    value = _number(raw)
    if value is None:
        return base
    low_edge, high_edge = spec["edges"]
    base["label"] = numeric_label(value, low_edge, high_edge)
    base["value"] = value
    return base


def _empty_binary() -> dict:
    return {
        "n": 0,
        "hits": 0,
        "hitRate": None,
        "baselineHitRate": None,
        "lift": None,
        "residualLift": None,
        "brier": None,
        "logLoss": None,
        "baselineBrier": None,
        "baselineLogLoss": None,
        "buckets": [],
    }


def _binary_summary(samples, hit_key: str, kind: str) -> dict:
    usable = [sample for sample in samples if sample.get("label") and _finite(sample.get(hit_key))]
    if not usable:
        return _empty_binary()
    groups = {label: [] for label in _BUCKET_ORDER[kind]}
    for sample in usable:
        if sample["label"] in groups:
            groups[sample["label"]].append(sample)
    buckets = []
    rates = {}
    residual_means = {}
    for label in _BUCKET_ORDER[kind]:
        group = groups[label]
        if not group:
            continue
        hits = sum(int(sample[hit_key]) for sample in group)
        rate = hits / len(group)
        rates[label] = rate
        residuals = [sample["residual"] for sample in group if _finite(sample.get("residual"))]
        values = [sample["value"] for sample in group if _finite(sample.get("value"))]
        mean_residual = sum(residuals) / len(residuals) if residuals else None
        residual_means[label] = mean_residual
        buckets.append({
            "label": label,
            "n": len(group),
            "hits": hits,
            "hitRate": _round(rate),
            "meanValue": _round(sum(values) / len(values) if values else None),
            "meanResidual": _round(mean_residual),
        })
    pairs = [(rates[sample["label"]], float(sample[hit_key])) for sample in usable if sample["label"] in rates]
    hits = sum(hit for _, hit in pairs)
    baseline = hits / len(pairs)
    baseline_pairs = [(baseline, hit) for _, hit in pairs]
    high_label, low_label = _LIFT_ENDS[kind]
    lift = None
    if high_label in rates and low_label in rates:
        lift = rates[high_label] - rates[low_label]
    residual_lift = None
    if residual_means.get(high_label) is not None and residual_means.get(low_label) is not None:
        residual_lift = residual_means[high_label] - residual_means[low_label]
    return {
        "n": len(usable),
        "hits": int(hits),
        "hitRate": _round(baseline),
        "baselineHitRate": _round(baseline),
        "lift": _round(lift),
        "residualLift": _round(residual_lift),
        "brier": _round(brier_score(pairs)),
        "logLoss": _round(log_loss(pairs)),
        "baselineBrier": _round(brier_score(baseline_pairs)),
        "baselineLogLoss": _round(log_loss(baseline_pairs)),
        "buckets": buckets,
    }


def measure_signal(samples, kind: str) -> dict:
    """Hit-rate buckets, lift, Brier, and log-loss for one signal.

    Bucket probabilities are the in-sample hit rate of that bucket. Rows with
    no label are missing and do not enter the rates. `touchdown` uses anytime
    scoring (`actual >= 1`) and only rows that have a touchdown result.
    """
    cleared = _binary_summary(samples, "hit", kind)
    values = [sample["value"] for sample in samples if sample.get("label") and _finite(sample.get("value"))]
    td_rows = [sample for sample in samples if sample.get("td_hit") is not None]
    touchdown = _binary_summary(td_rows, "td_hit", kind)
    touchdown["missing"] = sum(1 for sample in td_rows if not sample.get("label"))
    touchdown.pop("residualLift", None)
    missing = sum(1 for sample in samples if not sample.get("label"))
    return {
        "n": cleared["n"],
        "missing": missing,
        "mean": _round(sum(values) / len(values) if values else None),
        "hitRate": cleared["hitRate"],
        "baselineHitRate": cleared["baselineHitRate"],
        "lift": cleared["lift"],
        "residualLift": cleared["residualLift"],
        "brier": cleared["brier"],
        "logLoss": cleared["logLoss"],
        "baselineBrier": cleared["baselineBrier"],
        "baselineLogLoss": cleared["baselineLogLoss"],
        "buckets": cleared["buckets"],
        "touchdown": touchdown,
    }


def measure_outcomes(outcomes) -> dict:
    """Recompute every signal summary from graded outcome rows."""
    rows = [row for row in outcomes or [] if isinstance(row, dict)]
    measured = {}
    for spec in _SIGNAL_SPECS:
        samples = [_sample(row, spec) for row in rows]
        measured[spec["key"]] = measure_signal(samples, spec["kind"])
    return measured


def grade_rows(rows, features=None, season=None, week=None) -> dict:
    """Grade projection rows and attach one `_feature_block`.

    Each row needs a player, a team, a stat, a projection (`pred`, or
    `baseline` for a backtest sample), and an `actual`. The block is additive:
    callers keep their existing grade and store this under `_feature_block`.
    """
    table = coerce_features(features)
    outcomes = []
    skipped = 0
    for row in rows or []:
        if not isinstance(row, dict):
            skipped += 1
            continue
        pred = _prediction(row)
        actual = _number(row.get("actual"))
        if pred is None or actual is None:
            skipped += 1
            continue
        found = _lookup(table, row.get("team"), row.get("name"))
        signals = signals_from_feature(found) if found is not None else _empty_signals()
        stat = row.get("stat")
        td_hit = None
        if stat == "td":
            td_hit = 1 if actual >= 1 else 0
        outcomes.append({
            "season": season,
            "week": week,
            "game": row.get("game"),
            "name": row.get("name"),
            "team": row.get("team"),
            "pos": row.get("pos"),
            "stat": stat,
            "pred": pred,
            "actual": actual,
            "hit": 1 if actual >= pred else 0,
            "tdHit": td_hit,
            "residual": actual - pred,
            **signals,
        })
    attached = sum(1 for row in outcomes if row["attached"])
    return {
        "version": 1,
        "present": table is not None,
        "season": season,
        "week": week,
        "rows": len(outcomes),
        "attached": attached,
        "missing": len(outcomes) - attached,
        "skipped": skipped,
        "caps": _caps_block(),
        "signals": measure_outcomes(outcomes),
        "outcomes": outcomes,
        "note": (
            "Diagnostic only. Scales, lines, leg ids, and hit probabilities ignore this block. "
            "A player with no feature row is counted in missing and left out of every signal."
        ),
    }


def _outcome_key(outcome) -> tuple:
    return (
        outcome.get("season"),
        outcome.get("week"),
        outcome.get("game"),
        outcome.get("team"),
        outcome.get("name"),
        outcome.get("stat"),
        outcome.get("pos"),
    )


def iter_outcomes(payloads) -> tuple[list, list]:
    """Flatten `_feature_block` outcomes. The same player-stat in one week is kept once."""
    rows = []
    skipped = []
    seen = set()
    for index, payload in enumerate(payloads or []):
        if not isinstance(payload, dict):
            skipped.append({"index": index, "reason": "not a document"})
            continue
        block = payload.get("_feature_block") if isinstance(payload.get("_feature_block"), dict) else None
        if block is None and isinstance(payload.get("outcomes"), list) and isinstance(payload.get("signals"), dict):
            block = payload
        if block is None:
            skipped.append({
                "index": index,
                "season": payload.get("season"),
                "week": payload.get("week"),
                "reason": "no _feature_block",
            })
            continue
        season = block.get("season", payload.get("season"))
        week = block.get("week", payload.get("week"))
        for outcome in block.get("outcomes") or []:
            if not isinstance(outcome, dict):
                continue
            row = dict(outcome)
            row.setdefault("season", season)
            row.setdefault("week", week)
            key = _outcome_key(row)
            if key in seen:
                continue
            seen.add(key)
            rows.append(row)
    return rows, skipped


def collect_fit_pairs(outcomes) -> dict:
    """`(score, actual/projected)` pairs per weight. Missing scores and non-positive projections are skipped."""
    pairs = {key: [] for key in DEFAULT_WEIGHTS}
    for outcome in outcomes or []:
        if not outcome.get("attached"):
            continue
        pred = _number(outcome.get("pred"))
        actual = _number(outcome.get("actual"))
        if pred is None or actual is None or pred <= 0:
            continue
        ratio = actual / pred
        if not math.isfinite(ratio) or ratio <= 0:
            continue
        scores = outcome.get("scores") if isinstance(outcome.get("scores"), dict) else {}
        for key in DEFAULT_WEIGHTS:
            score = _number(scores.get(key))
            if key == "momentum":
                score = _clamp_momentum_score(score)
            if score is None:
                continue
            pairs[key].append((score, ratio))
    return pairs


def _observed_ceilings(pairs) -> dict:
    observed = {}
    for key, rows in pairs.items():
        if not rows:
            continue
        observed[key] = max(abs(score) for score, _ in rows)
    return _ceilings(observed)


def fit_weights(outcomes) -> dict:
    """Propose capped weights from graded outcomes. Does not turn the feature flag on."""
    pairs = collect_fit_pairs(outcomes)
    ceilings = _observed_ceilings(pairs)
    shrunk = {}
    detail = {}
    for key in DEFAULT_WEIGHTS:
        rows = pairs[key]
        slope = regression_slope(rows)
        weight = 0.0 if len(rows) < MIN_FIT_SAMPLES else shrink_weight(slope, len(rows))
        shrunk[key] = weight
        detail[key] = {
            "n": len(rows),
            "slope": _round(slope),
            "shrunk": _round(weight),
        }
    weights = enforce_weight_caps(shrunk, ceilings)
    for key in DEFAULT_WEIGHTS:
        detail[key]["weight"] = weights[key]
    nets = []
    clamped = 0
    for outcome in outcomes or []:
        if outcome.get("momentum") is None:
            continue
        raw = _number(outcome.get("momentum"))
        if raw is None:
            clamped += 1
            continue
        held = clamp_net(raw)
        nets.append(held)
        if held is None or abs(held - raw) > 1e-9:
            clamped += 1
    net_ok = all(1.0 - MOMENTUM_NET_CAP - 1e-9 <= net <= 1.0 + MOMENTUM_NET_CAP + 1e-9 for net in nets)
    report = cap_report(weights, ceilings)
    report["momentumNet"] = {
        "ok": net_ok,
        "cap": MOMENTUM_NET_CAP,
        "bounds": [1.0 - MOMENTUM_NET_CAP, 1.0 + MOMENTUM_NET_CAP],
        "n": len(nets),
        "clamped": clamped,
    }
    # The live helpers, evaluated at the score vector that pushes every weight the same way.
    def _aligned(high: bool) -> dict:
        scores = {}
        for key in DEFAULT_WEIGHTS:
            weight = weights[key]
            ceiling = ceilings[key]
            if weight > 0:
                scores[key] = ceiling if high else -ceiling
            elif weight < 0:
                scores[key] = -ceiling if high else ceiling
            else:
                scores[key] = 0.0
        return scores

    return {
        "enabled": False,
        "apply": False,
        "weights": {key: weights[key] for key in DEFAULT_WEIGHTS},
        "caps": default_caps(),
        "ceilings": ceilings,
        "fit": detail,
        "checks": report,
        "applied": {
            "high": combine_boost(_aligned(True), weights, True),
            "low": combine_boost(_aligned(False), weights, True),
            "perFeature": {
                key: {
                    "high": feature_multiplier(weights[key], ceilings[key]),
                    "low": feature_multiplier(weights[key], -ceilings[key]),
                }
                for key in DEFAULT_WEIGHTS
            },
        },
    }


def propose_from_payloads(payloads) -> dict:
    """Pool graded weeks, measure lift and calibration, and propose capped weights.

    `enabled` is always false. Copying the weights into `feature-weights.json`
    and setting `enabled` is a separate decision.
    """
    outcomes, skipped = iter_outcomes(payloads)
    fitted = fit_weights(outcomes)
    weeks = []
    seen = set()
    for outcome in outcomes:
        stamp = (outcome.get("season"), outcome.get("week"))
        if stamp in seen:
            continue
        seen.add(stamp)
        weeks.append({"season": stamp[0], "week": stamp[1], "rows": sum(
            1 for row in outcomes if (row.get("season"), row.get("week")) == stamp
        )})
    fitted.update({
        "version": 1,
        "weeks": weeks,
        "rows": len(outcomes),
        "skipped": skipped,
        "evaluation": measure_outcomes(outcomes),
        "method": {
            "hit": "actual >= projection",
            "touchdown": "actual touchdowns >= 1",
            "buckets": "in-sample hit rate of low/mid/high, up/down, or on/off",
            "lift": "high-bucket hit rate minus low-bucket hit rate",
            "brier": "mean squared error of the bucket hit rate",
            "logLoss": f"bucket hit rate clipped to [{PROB_CLIP}, {1 - PROB_CLIP}]",
            "weight": (
                "through-origin slope of clipped actual/projected on the score, "
                f"shrunk by n/(n+{FIT_PRIOR}), and 0 when the score does not vary or n < {MIN_FIT_SAMPLES}"
            ),
            "caps": "per-feature ±5%, combined [0.90, 1.10], momentum net ±8%",
        },
        "note": (
            "Proposal only. pipeline/feature-weights.json stays disabled with zero weights "
            "until these numbers are copied on purpose."
        ),
    })
    return fitted


def json_ready(value):
    """Drop non-finite floats so the proposal is strict JSON."""
    if isinstance(value, dict):
        return {str(key): json_ready(item) for key, item in value.items()}
    if isinstance(value, list):
        return [json_ready(item) for item in value]
    if isinstance(value, float):
        if not math.isfinite(value):
            return None
        return value
    return value
