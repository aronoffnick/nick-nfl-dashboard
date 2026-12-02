"""Per-player feature rows for one week. Weights of 0 leave every baseline line alone.

`build_features` reuses the momentum, stock, and breakout builders. The boost is
the product of `1 + weight * score`, with each term inside ±5% and the product
inside 0.90–1.10. Wide receiver and tight end breakout flags are stored and
are not part of that product. The momentum net multiple stays inside ±8%.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

WEIGHTS_PATH = Path(__file__).resolve().parents[1] / "feature-weights.json"

# Hard caps. The weights file documents the same numbers. A wider file cannot loosen them.
PER_FEATURE_CAP = 0.05
FEATURE_LO = 1.0 - PER_FEATURE_CAP
FEATURE_HI = 1.0 + PER_FEATURE_CAP
BOOST_LO = 0.90
BOOST_HI = 1.10
MOMENTUM_NET_CAP = 0.08

DEFAULT_WEIGHTS = {
    "signal": 0.0,
    "trendUsage": 0.0,
    "trendOutput": 0.0,
    "momentum": 0.0,
    "breakout": 0.0,
    "stocks": 0.0,
}
STOCK_KEYS = (
    "meanExcess", "volatility", "sharpe", "upsideCapture", "downsideCapture",
    "beta", "skew", "tailRate", "qbCorrelation",
)
_USAGE = {"QB": "attempts", "RB": "carries", "FB": "carries"}
_OUTPUT = {"QB": "passYds", "RB": "rushYds", "FB": "rushYds"}
_SERIES_ALIAS = {"attempts": ("passAtt",), "passAtt": ("attempts",)}


def default_caps() -> dict:
    return {
        "perFeature": PER_FEATURE_CAP,
        "combined": [BOOST_LO, BOOST_HI],
        "momentumNet": MOMENTUM_NET_CAP,
    }


def load_weights(path: Path | None = None) -> dict:
    """File weights, with every known feature present. Missing file → all zeros, disabled."""
    loaded = {"enabled": False, "caps": default_caps(), "weights": dict(DEFAULT_WEIGHTS)}
    file = path or WEIGHTS_PATH
    if file.exists():
        raw = json.loads(file.read_text())
        if isinstance(raw, dict):
            loaded["enabled"] = bool(raw.get("enabled", False))
            if isinstance(raw.get("caps"), dict):
                loaded["caps"] = {**default_caps(), **raw["caps"]}
            if isinstance(raw.get("weights"), dict):
                loaded["weights"] = {**DEFAULT_WEIGHTS, **raw["weights"]}
            if raw.get("notes"):
                loaded["notes"] = raw["notes"]
    return loaded


class FeatureTable(dict):
    """`(team, name_key)` → feature row, plus the weights used to build it."""

    def __init__(self, rows=None, *, weights=None, enabled=False, caps=None, season=None, week=None):
        super().__init__()
        self.weights = {str(key): float(value or 0) for key, value in (weights or {}).items()}
        self.enabled = bool(enabled)
        self.caps = dict(caps or default_caps())
        self.season = season
        self.week = week
        for key, row in (rows or {}).items():
            self[key] = row


def feature_multiplier(weight, score) -> float:
    """`1 + weight * score`, clamped to ±5%. A zero weight is exactly 1."""
    if weight is None or score is None:
        return 1.0
    try:
        weight = float(weight)
        score = float(score)
    except (TypeError, ValueError):
        return 1.0
    if weight == 0 or not math.isfinite(weight) or not math.isfinite(score):
        return 1.0
    raw = 1.0 + weight * score
    if raw >= FEATURE_HI:
        return FEATURE_HI
    if raw <= FEATURE_LO:
        return FEATURE_LO
    return raw


def combine_boost(scores, weights, enabled) -> float:
    """Product of per-feature multipliers, clamped to [0.90, 1.10].

    Disabled, or every weight at 0, returns exactly 1. A score that is not on
    the player (receiver breakout flags) is left out of the product.
    """
    if not enabled:
        return 1.0
    if not weights or all(float(value or 0) == 0 for value in weights.values()):
        return 1.0
    product = 1.0
    for key, weight in weights.items():
        if float(weight or 0) == 0 or key not in (scores or {}):
            continue
        product *= feature_multiplier(weight, scores.get(key))
    if not math.isfinite(product) or product >= BOOST_HI:
        return BOOST_HI if math.isfinite(product) else 1.0
    if product <= BOOST_LO:
        return BOOST_LO
    return product


def clamp_net(net):
    """Momentum net multiple, held inside ±8%."""
    if net is None:
        return None
    try:
        net = float(net)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(net):
        return None
    return max(1.0 - MOMENTUM_NET_CAP, min(1.0 + MOMENTUM_NET_CAP, net))


def _finite(value) -> bool:
    if isinstance(value, bool) or value is None:
        return False
    if isinstance(value, (int, float)):
        return math.isfinite(float(value))
    return False


def _position(player) -> str:
    return str(player.get("position") or player.get("pos") or "")


def _usage_key(position: str) -> str:
    return _USAGE.get(position, "targets")


def _output_key(position: str) -> str:
    return _OUTPUT.get(position, "recYds")


def _series(player, key) -> list:
    series = player.get("series") or {}
    if key in series:
        return list(series[key])
    for alias in _SERIES_ALIAS.get(key, ()):
        if alias in series:
            return list(series[alias])
    return []


def _average(values) -> float | None:
    """Same rule as signals.js `average`: one invalid game blanks the window."""
    if not values:
        return None
    cleaned = []
    for value in values:
        if not _finite(value):
            return None
        cleaned.append(float(value))
    return sum(cleaned) / len(cleaned)


def _weighted(values, half_life: float) -> float | None:
    """Same index weights as model.js `weighted`. Invalid rows stay in the index and add nothing."""
    count = len(values)
    if count == 0 or half_life <= 0:
        return None
    total = 0.0
    acc = 0.0
    for index, value in enumerate(values):
        if not _finite(value):
            continue
        weight = 2 ** (-(count - 1 - index) / half_life)
        acc += float(value) * weight
        total += weight
    if total == 0:
        return None
    return acc / total


def _defense_for(player, stat) -> dict:
    stats = player.get("stats") or {}
    block = stats.get(stat) if isinstance(stats, dict) else None
    defense = block.get("defense") if isinstance(block, dict) else None
    if isinstance(defense, dict):
        return defense
    raw = player.get("defense")
    return raw if isinstance(raw, dict) else {}


def _td_flags(player) -> list:
    """1 when the game's rushing (plus receiving, for non-QBs) touchdowns are at least 1.

    `player_pool` already stores that total on `series["td"]`. Quarterback passing
    touchdowns are not part of it, matching signals.js `totalTD`.
    """
    flags = []
    for value in _series(player, "td"):
        if not _finite(value):
            flags.append(None)
        else:
            flags.append(1.0 if float(value) >= 1 else 0.0)
    return flags


def signal_parts(player, half_life: float = 3) -> dict:
    """Last-3 versus prior-3 windows shared by `signal_score` and the trend arrows."""
    position = _position(player)
    usage_now = _average(_series(player, _usage_key(position))[-3:])
    usage_before = _average(_series(player, _usage_key(position))[-6:-3])
    output_key = _output_key(position)
    output_now = _average(_series(player, output_key)[-3:])
    output_before = _average(_series(player, output_key)[-6:-3])
    rising = (
        usage_now is not None and usage_before is not None and usage_before > 0
        and usage_now >= usage_before * 1.15
    )
    output_rising = (
        output_now is not None and output_before is not None and output_before > 0
        and output_now >= output_before * 1.15
    )
    bounce = (
        usage_now is not None and usage_before is not None and usage_before > 0
        and usage_now >= usage_before * 0.9
        and output_now is not None and output_before is not None and output_before > 0
        and output_now <= output_before * 0.8
    )
    defense = _defense_for(player, output_key)
    factor = defense.get("factor")
    favorable = bool(defense.get("adjusted")) and _finite(factor) and float(factor) >= 1.05
    return {
        "rising": rising,
        "outputRising": output_rising,
        "bounce": bounce,
        "favorable": favorable,
        "tdRate": _weighted(_td_flags(player), half_life),
        "usageNow": usage_now,
        "usageBefore": usage_before,
        "outputNow": output_now,
        "outputBefore": output_before,
    }


def signal_score(player, half_life: float = 3) -> float:
    """Port of dashboard `betSignalScore`, read from `player["series"]`.

    Rising usage is a last-3 average at least 1.15× the prior 3. Rising output
    uses that same bar. Bounce-back is usage at least 0.9× and output at most
    0.8×. A favorable defense factor is at least 1.05 when the factor was
    actually applied. Touchdown rate is the recency-weighted share of games
    with a touchdown, half-life 3.
    """
    parts = signal_parts(player, half_life)
    score = (
        (2 if parts["rising"] else 0)
        + (2 if parts["outputRising"] else 0)
        + (1 if parts["bounce"] else 0)
        + (2 if parts["favorable"] else 0)
    )
    if parts["tdRate"] is not None:
        score += parts["tdRate"]
    return float(score)


def _arrow(now, before) -> str:
    if now is None or before is None or not (now > before):
        return "down"
    return "up"


def trend_arrows(player) -> dict:
    """`up` when the last 3 games average more than the prior 3. Otherwise `down`."""
    parts = signal_parts(player)
    return {
        "usage": _arrow(parts["usageNow"], parts["usageBefore"]),
        "output": _arrow(parts["outputNow"], parts["outputBefore"]),
    }


def _resolve(weights) -> tuple[bool, dict, dict]:
    if weights is None:
        loaded = load_weights()
    elif isinstance(weights, dict) and any(key in weights for key in ("enabled", "weights", "caps")):
        loaded = {
            "enabled": bool(weights.get("enabled", False)),
            "weights": {**DEFAULT_WEIGHTS, **(weights.get("weights") or {})},
            "caps": {**default_caps(), **(weights.get("caps") or {})},
        }
    else:
        loaded = {"enabled": False, "weights": {**DEFAULT_WEIGHTS, **(weights or {})}, "caps": default_caps()}
    caps = loaded["caps"]
    # The file can describe the caps. It cannot widen them.
    caps = {
        "perFeature": min(float(caps.get("perFeature", PER_FEATURE_CAP)), PER_FEATURE_CAP),
        "combined": [BOOST_LO, BOOST_HI],
        "momentumNet": min(float(caps.get("momentumNet", MOMENTUM_NET_CAP)), MOMENTUM_NET_CAP),
    }
    return loaded["enabled"], loaded["weights"], caps


def _num(value):
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number):
        return None
    return number


def _index(rows, name_key) -> dict:
    found = {}
    for row in rows or []:
        team = row.get("team")
        key = name_key(row.get("name"))
        if team and key:
            found[(team, key)] = row
    return found


def _momentum_block(row) -> dict | None:
    if not row:
        return None
    return {
        "net": clamp_net(row.get("netMultiple")),
        "offense": _num(row.get("momentumMultiple")),
        "defense": _num(row.get("defenseMultiple")),
        "primary": row.get("primary"),
    }


def _stocks_block(row) -> dict | None:
    if not row:
        return None
    return {key: _num(row.get(key)) for key in STOCK_KEYS}


def _breakout_block(ranked, flags) -> dict | None:
    if ranked:
        return {
            "ranked": True,
            "metadataOnly": False,
            "position": ranked.get("position") or "RB",
            "score": ranked.get("score"),
            "signals": ranked.get("signals") or {},
            "flags": list(ranked.get("flags") or []),
            "negative": dict(ranked.get("negative") or {}),
            "opponent": ranked.get("opponent"),
        }
    if not flags:
        return None
    return {
        "ranked": False,
        "metadataOnly": True,
        "position": flags.get("position"),
        "flags": list(flags.get("flags") or []),
        "points": flags.get("points"),
        "opponent": flags.get("opponent"),
    }


def _scores(signal, trend, momentum, breakout, stocks) -> dict:
    scores = {
        "signal": float(signal or 0),
        "trendUsage": 1.0 if trend.get("usage") == "up" else -1.0,
        "trendOutput": 1.0 if trend.get("output") == "up" else -1.0,
        "momentum": 0.0 if not momentum or momentum.get("net") is None else float(momentum["net"]) - 1.0,
        "stocks": 0.0,
    }
    sharpe = None if not stocks else stocks.get("sharpe")
    if sharpe is not None:
        scores["stocks"] = max(-1.0, min(1.0, float(sharpe)))
    # Receiver and tight-end flags stay off this dict, so a breakout weight cannot rank them.
    if breakout and breakout.get("ranked") and breakout.get("position") in {"RB", "FB"}:
        scores["breakout"] = float(breakout.get("score") or 0)
    return scores


def _public_parts(parts) -> dict:
    return {
        "rising": bool(parts["rising"]),
        "outputRising": bool(parts["outputRising"]),
        "bounce": bool(parts["bounce"]),
        "favorable": bool(parts["favorable"]),
        "tdRate": parts["tdRate"],
    }


def build_features(stats, schedule, pbp, snaps, season: int, week: int, weights=None) -> FeatureTable:
    """One row per player on the week, keyed by `(team, name_key)`.

    Momentum, stocks, and breakout are imported here so this module can load
    without a cycle through the week builder. `weights` replaces the file when
    it is passed. The returned table serializes with `to_document`.
    """
    from nflboard.breakout import build_breakout
    from nflboard.logic import defense_factors, history_stats, name_key, player_pool, prepare
    from nflboard.momentum import build_momentum
    from nflboard.stocks import build_stocks

    enabled, weight_map, caps = _resolve(weights)
    momentum_rows = _index(build_momentum(stats, schedule, season, week).get("players"), name_key)
    stock_rows = _index(build_stocks(stats, schedule, season, week).get("players"), name_key)
    breakout = build_breakout(stats, schedule, pbp, snaps, season, week)
    ranked_rows = _index(breakout.get("players"), name_key)
    flag_rows = _index(breakout.get("unvalidated"), name_key)

    stats, schedule, _pbp = prepare(stats, schedule, pbp)
    if stats is not None and "season" in stats.columns:
        stats = stats[stats["season"] == season]
    if stats is not None and "season_type" in stats.columns:
        stats = stats[stats["season_type"].isin(["REG", "reg"])]
    if schedule is not None and "season" in schedule.columns:
        schedule = schedule[schedule["season"] == season]
    if schedule is not None and "game_type" in schedule.columns:
        schedule = schedule[schedule["game_type"] == "REG"]
    hist = history_stats(stats, schedule, week) if stats is not None else stats
    pool = player_pool(hist) if hist is not None else []
    factors = defense_factors(hist) if hist is not None and len(hist) else {}
    opponents = {}
    slate = schedule[schedule["week"] == week] if schedule is not None and "week" in schedule.columns else None
    if slate is not None:
        for row in slate.itertuples(index=False):
            opponents[row.away_team] = row.home_team
            opponents[row.home_team] = row.away_team

    rows = {}
    for player in sorted(pool, key=lambda item: (item["team"], item["name"])):
        if player["team"] not in opponents:
            continue
        key = (player["team"], name_key(player["name"]))
        position = player["pos"]
        stat = _output_key(position)
        factor = ((factors.get(opponents[player["team"]], {}) or {}).get(position) or {}).get(stat)
        view = {
            "pos": position,
            "position": position,
            "series": player.get("series") or {},
            "stats": {stat: {"defense": {
                "factor": 1.0 if factor is None else float(factor),
                "adjusted": factor is not None,
            }}},
        }
        parts = signal_parts(view)
        signal = signal_score(view)
        trend = trend_arrows(view)
        momentum = _momentum_block(momentum_rows.get(key))
        stocks = _stocks_block(stock_rows.get(key))
        if position == "RB":
            breakout_row = _breakout_block(ranked_rows.get(key), None)
        else:
            # Receiver and tight-end flags are metadata. They are never a ranked score.
            breakout_row = _breakout_block(None, flag_rows.get(key))
        scores = _scores(signal, trend, momentum, breakout_row, stocks)
        rows[key] = {
            "team": player["team"],
            "name": player["name"],
            "nameKey": key[1],
            "position": position,
            "signal": signal,
            "signalParts": _public_parts(parts),
            "trend": trend,
            "momentum": momentum,
            "stocks": stocks,
            "breakout": breakout_row,
            "scores": scores,
            "boost": combine_boost(scores, weight_map, enabled),
        }
    return FeatureTable(rows, weights=weight_map, enabled=enabled, caps=caps, season=season, week=week)


def to_document(table: FeatureTable) -> dict:
    """JSON object for `features-wkN.json`. Tuple keys become `team` + `nameKey` on each row."""
    players = sorted(table.values(), key=lambda row: (row.get("team") or "", row.get("name") or ""))
    return {
        "season": table.season,
        "week": table.week,
        "enabled": table.enabled,
        "caps": table.caps,
        "weights": table.weights,
        "players": players,
    }


def load_features(payload) -> FeatureTable | None:
    """Rebuild a `(team, name_key)` table from a saved `features-wkN.json` document."""
    if not payload:
        return None
    if isinstance(payload, FeatureTable):
        return payload
    from nflboard.logic import name_key

    rows = {}
    for row in payload.get("players") or []:
        team = row.get("team")
        key = row.get("nameKey") or name_key(row.get("name"))
        if team and key:
            rows[(team, key)] = row
    weights = {**DEFAULT_WEIGHTS, **(payload.get("weights") or {})}
    return FeatureTable(
        rows,
        weights=weights,
        enabled=bool(payload.get("enabled", False)),
        caps=payload.get("caps") or default_caps(),
        season=payload.get("season"),
        week=payload.get("week"),
    )


def write_features(root: Path, table: FeatureTable) -> Path:
    from nflboard.store import data_dir, write_json

    path = data_dir(root) / f"features-wk{table.week}.json"
    write_json(path, to_document(table))
    return path
