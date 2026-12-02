"""Grading and calibration for the disabled feature block."""
import json
import math
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from nflboard.feature_grade import (  # noqa: E402
    FIT_PRIOR,
    MIN_FIT_SAMPLES,
    PROB_CLIP,
    SCORE_CEILINGS,
    brier_score,
    cap_report,
    clipped_ratio,
    collect_fit_pairs,
    enforce_weight_caps,
    features_for_week,
    grade_rows,
    log_loss,
    measure_outcomes,
    propose_from_payloads,
    regression_slope,
    shrink_weight,
    signals_from_feature,
)
from nflboard.features import (  # noqa: E402
    BOOST_HI,
    BOOST_LO,
    DEFAULT_WEIGHTS,
    FEATURE_HI,
    FEATURE_LO,
    MOMENTUM_NET_CAP,
    WEIGHTS_PATH,
    FeatureTable,
    build_features,
    combine_boost,
    feature_multiplier,
    write_features,
)
from nflboard.logic import name_key, score_week  # noqa: E402
from tests.test_logic import frames  # noqa: E402

PUBLIC_GRADE_KEYS = {
    "season", "week", "partial", "gamesScored", "gamesOnSlate", "matchedPlayers",
    "byStat", "touchdowns", "coverage", "adjustments", "rollup", "picks",
    "pickRollup", "lines", "note",
}


def _scores(**values):
    scores = {key: None for key in DEFAULT_WEIGHTS}
    scores.update(values)
    return scores


def _outcome(name, score_map, ratio, *, stat="rushYds", week=1, **extra):
    pred = 10.0
    actual = pred * ratio
    scores = _scores(**score_map)
    row = {
        "season": 2026,
        "week": week,
        "game": "BUF-MIA",
        "name": name,
        "team": "BUF",
        "pos": "RB",
        "stat": stat,
        "pred": pred,
        "actual": actual,
        "hit": 1 if actual >= pred else 0,
        "tdHit": (1 if actual >= 1 else 0) if stat == "td" else None,
        "residual": actual - pred,
        "attached": True,
        "signal_score": scores["signal"],
        "trendUsage": None if scores["trendUsage"] is None else ("up" if scores["trendUsage"] > 0 else "down"),
        "trendOutput": None if scores["trendOutput"] is None else ("up" if scores["trendOutput"] > 0 else "down"),
        "momentum": None if scores["momentum"] is None else 1.0 + scores["momentum"],
        "stocks": scores["stocks"],
        "breakout": scores["breakout"],
        "boost": extra.pop("boost", 1.0),
        "rbNegative": extra.pop("rbNegative", None),
        "receiverFlags": extra.pop("receiverFlags", None),
        "scores": scores,
    }
    row.update(extra)
    return row


def _split(low_ratio, high_ratio, scores_low, scores_high, n=4, stat="rushYds"):
    rows = []
    for index in range(n):
        rows.append(_outcome(f"L{index}", scores_low, low_ratio, stat=stat, week=1))
        rows.append(_outcome(f"H{index}", scores_high, high_ratio, stat=stat, week=1))
    return rows


def _block(outcomes, season=2026, week=1):
    return {
        "season": season,
        "week": week,
        "_feature_block": {
            "season": season,
            "week": week,
            "signals": {},
            "outcomes": outcomes,
        },
    }


def _public(report):
    return {key: report[key] for key in PUBLIC_GRADE_KEYS}


def test_brier_and_log_loss_match_the_definition_and_clip_the_ends():
    pairs = [(0.25, 1), (0.25, 0), (0.75, 1)]
    expected_brier = ((0.25 - 1) ** 2 + (0.25 - 0) ** 2 + (0.75 - 1) ** 2) / 3
    expected_log = -(math.log(0.25) + math.log(0.75) + math.log(0.75)) / 3
    assert brier_score(pairs) == pytest.approx(expected_brier)
    assert log_loss(pairs) == pytest.approx(expected_log)
    assert brier_score([]) is None
    assert log_loss([]) is None
    clipped = log_loss([(0.0, 0), (1.0, 1)])
    manual = -(math.log(1 - PROB_CLIP) + math.log(1 - PROB_CLIP)) / 2
    assert clipped == pytest.approx(manual)
    assert math.isfinite(clipped)


def test_ratio_clip_and_flat_signal_have_no_slope():
    assert clipped_ratio(100) == 4
    assert clipped_ratio(0.01) == 0.25
    assert clipped_ratio(1.2) == 1.2
    assert regression_slope([(1, 100), (-1, 0.01)]) == pytest.approx(1.875)
    assert regression_slope([(1, 1.2), (1, 1.4), (1, 0.8)]) == 0.0
    assert regression_slope([(5, 2)]) == 0.0
    assert shrink_weight(0.5, 8) == pytest.approx(0.5 * 8 / (8 + FIT_PRIOR))


def test_signal_buckets_measure_lift_brier_and_log_loss():
    outcomes = []
    for index, score in enumerate((0, 0, 1, 5, 6, 7)):
        hit_ratio = 0.5 if score < 2 else 1.5
        outcomes.append(_outcome(f"P{index}", {"signal": score}, hit_ratio))
    summary = measure_outcomes(outcomes)["signal_score"]
    labels = [bucket["label"] for bucket in summary["buckets"]]
    assert labels == ["low", "high"]
    low = summary["buckets"][0]
    high = summary["buckets"][1]
    assert (low["n"], low["hits"], low["hitRate"]) == (3, 0, 0.0)
    assert (high["n"], high["hits"], high["hitRate"]) == (3, 3, 1.0)
    assert summary["lift"] == 1.0
    assert summary["hitRate"] == 0.5
    assert summary["brier"] == 0.0
    assert summary["baselineBrier"] == pytest.approx(0.25)
    assert summary["brier"] < summary["baselineBrier"]
    assert summary["logLoss"] == pytest.approx(0.0, abs=1e-5)
    assert summary["missing"] == 0
    assert summary["touchdown"]["n"] == 0


def test_missing_signal_values_do_not_move_the_hit_rate():
    present = [_outcome(f"P{index}", {"signal": 6}, 1.2) for index in range(2)]
    absent = _outcome("Ghost", {}, 0.5)
    absent["attached"] = False
    summary = measure_outcomes(present + [absent])["signal_score"]
    assert summary["n"] == 2
    assert summary["missing"] == 1
    assert summary["hitRate"] == 1.0
    arrows = measure_outcomes(present + [absent])["trendUsage"]
    assert arrows["n"] == 0
    assert arrows["lift"] is None
    assert arrows["brier"] is None


def test_trend_arrows_boost_and_rb_flags_bucket_on_their_own_scale():
    arrows = []
    for index in range(3):
        arrows.append(_outcome(f"U{index}", {"trendUsage": 1, "trendOutput": -1}, 1.4))
        arrows.append(_outcome(f"D{index}", {"trendUsage": -1, "trendOutput": 1}, 0.6))
    usage = measure_outcomes(arrows)["trendUsage"]
    output = measure_outcomes(arrows)["trendOutput"]
    assert usage["lift"] == pytest.approx(1.0)
    assert [bucket["label"] for bucket in usage["buckets"]] == ["down", "up"]
    assert output["lift"] == pytest.approx(-1.0)

    boosted = [
        _outcome("A", {"signal": 1}, 1.2, boost=1.04),
        _outcome("B", {"signal": 1}, 1.2, boost=1.04),
        _outcome("C", {"signal": 1}, 0.8, boost=0.96),
        _outcome("D", {"signal": 1}, 0.8, boost=0.96),
        _outcome("E", {"signal": 1}, 1.0, boost=1.0),
    ]
    boost = measure_outcomes(boosted)["boost"]
    assert [bucket["label"] for bucket in boost["buckets"]] == ["low", "mid", "high"]
    assert boost["lift"] == pytest.approx(1.0)

    flagged = []
    for index in range(2):
        flagged.append(_outcome(f"F{index}", {}, 0.7, rbNegative={"underdogBy3": 0.76}))
        flagged.append(_outcome(f"N{index}", {}, 1.3, rbNegative={}))
    flag = measure_outcomes(flagged)["rbNegative.underdogBy3"]
    assert flag["lift"] == pytest.approx(-1.0)
    on = next(bucket for bucket in flag["buckets"] if bucket["label"] == "on")
    off = next(bucket for bucket in flag["buckets"] if bucket["label"] == "off")
    assert on["meanValue"] == pytest.approx(0.76)
    assert off["meanValue"] == pytest.approx(1.0)
    assert measure_outcomes(flagged)["rbNegative.priorSpike"]["buckets"][0]["label"] == "off"


def test_touchdown_outcomes_score_anytime_separately_from_clearing_the_projection():
    made = _outcome("Scorer", {"signal": 6}, 2.0, stat="td")
    made["pred"] = 0.4
    made["actual"] = 1
    made["hit"] = 1
    made["tdHit"] = 1
    made["residual"] = 0.6
    quiet = _outcome("Quiet", {"signal": 0}, 0.5, stat="td")
    quiet["pred"] = 0.4
    quiet["actual"] = 0
    quiet["hit"] = 0
    quiet["tdHit"] = 0
    quiet["residual"] = -0.4
    summary = measure_outcomes([made, quiet])["signal_score"]
    assert summary["touchdown"]["n"] == 2
    assert summary["touchdown"]["lift"] == pytest.approx(1.0)
    assert summary["touchdown"]["brier"] == 0.0


def test_feature_row_clamps_momentum_and_keeps_receiver_flags_out_of_the_score():
    wide = signals_from_feature({
        "signal": 3,
        "trend": {"usage": "up", "output": "flat"},
        "momentum": {"net": 1.5},
        "stocks": {"sharpe": 4, "beta": 1.2},
        "breakout": {"ranked": False, "metadataOnly": True, "position": "WR", "flags": ["low baseline"], "score": 9},
        "boost": 1,
    })
    assert wide["attached"] is True
    assert wide["momentum"] == pytest.approx(1.0 + MOMENTUM_NET_CAP)
    assert wide["scores"]["momentum"] == pytest.approx(MOMENTUM_NET_CAP)
    assert wide["stocks"] == 1.0
    assert wide["breakout"] is None
    assert wide["scores"]["breakout"] is None
    assert wide["receiverFlags"] == ["low baseline"]
    assert wide["trendUsage"] == "up"
    assert wide["trendOutput"] is None
    low = signals_from_feature({"momentum": {"net": 0.5}})
    assert low["momentum"] == pytest.approx(1.0 - MOMENTUM_NET_CAP)
    assert low["scores"]["momentum"] == pytest.approx(-MOMENTUM_NET_CAP)
    ranked = signals_from_feature({
        "breakout": {
            "ranked": True,
            "position": "RB",
            "score": 4,
            "negative": {"underdogBy3": 0.76, "priorSpike": 0.63, "qbChange": 0.82},
        }
    })
    assert ranked["breakout"] == 4
    assert ranked["rbNegative"] == {"underdogBy3": 0.76, "priorSpike": 0.63, "qbChange": 0.82}
    assert ranked["receiverFlags"] is None
    assert signals_from_feature(None)["attached"] is False
    assert signals_from_feature({"signal": "n/a", "boost": float("nan")})["signal_score"] is None


def test_grade_rows_records_each_signal_and_a_backtest_baseline():
    table = FeatureTable({
        ("BUF", name_key("Alpha Back")): {
            "signal": 4.5,
            "trend": {"usage": "up", "output": "down"},
            "momentum": {"net": 1.03},
            "stocks": {"sharpe": 0.4},
            "breakout": {"ranked": True, "position": "RB", "score": 3, "negative": {"qbChange": 0.82}},
            "boost": 1.0,
        }
    })
    rows = [
        {"name": "Alpha Back", "team": "BUF", "pos": "RB", "stat": "rushYds", "pred": 80, "actual": 100, "game": "BUF-MIA"},
        {"name": "Alpha Back", "team": "BUF", "pos": "RB", "stat": "td", "baseline": 0.4, "actual": 1, "game": "BUF-MIA"},
        {"name": "Missing", "team": "BUF", "pos": "WR", "stat": "recYds", "pred": 40, "actual": 10, "game": "BUF-MIA"},
        {"name": "Broken", "team": "BUF", "pos": "WR", "stat": "rec", "pred": None, "actual": 2},
    ]
    block = grade_rows(rows, table, season=2026, week=4)
    assert block["present"] is True
    assert block["rows"] == 3
    assert block["attached"] == 2
    assert block["missing"] == 1
    assert block["skipped"] == 1
    alpha = next(row for row in block["outcomes"] if row["stat"] == "rushYds")
    assert alpha["signal_score"] == 4.5
    assert alpha["trendUsage"] == "up"
    assert alpha["trendOutput"] == "down"
    assert alpha["momentum"] == pytest.approx(1.03)
    assert alpha["scores"]["momentum"] == pytest.approx(0.03)
    assert alpha["stocks"] == pytest.approx(0.4)
    assert alpha["breakout"] == 3
    assert alpha["rbNegative"] == {"qbChange": 0.82}
    assert alpha["boost"] == 1.0
    assert alpha["hit"] == 1
    assert alpha["tdHit"] is None
    td = next(row for row in block["outcomes"] if row["stat"] == "td")
    assert td["pred"] == 0.4
    assert td["tdHit"] == 1
    missing = next(row for row in block["outcomes"] if row["name"] == "Missing")
    assert missing["attached"] is False
    assert missing["signal_score"] is None
    assert block["signals"]["signal_score"]["n"] == 2
    assert block["signals"]["signal_score"]["missing"] == 1
    assert block["signals"]["breakout"]["n"] == 2
    assert 1.0 - MOMENTUM_NET_CAP <= alpha["momentum"] <= 1.0 + MOMENTUM_NET_CAP


def test_unchecked_weights_fail_and_enforced_weights_stay_inside_every_cap():
    wild = {key: 10 for key in DEFAULT_WEIGHTS}
    wild["notAFeature"] = 3
    before = cap_report(wild)
    assert before["perFeature"]["ok"] is False
    assert before["combined"]["ok"] is False
    assert FEATURE_HI ** len(DEFAULT_WEIGHTS) > BOOST_HI
    fixed = enforce_weight_caps(wild)
    assert set(fixed) == set(DEFAULT_WEIGHTS)
    after = cap_report(fixed)
    assert after["perFeature"]["ok"] is True
    assert after["combined"]["ok"] is True
    assert after["momentumNet"]["ok"] is True
    assert BOOST_LO <= after["combined"]["low"] <= after["combined"]["high"] <= BOOST_HI
    for key, ceiling in SCORE_CEILINGS.items():
        assert abs(fixed[key] * ceiling) <= 0.05 + 1e-9
        assert FEATURE_LO <= feature_multiplier(fixed[key], ceiling) <= FEATURE_HI
        assert FEATURE_LO <= feature_multiplier(fixed[key], -ceiling) <= FEATURE_HI
        assert fixed[key] < 0.05 or ceiling < 1
    assert combine_boost({key: SCORE_CEILINGS[key] for key in DEFAULT_WEIGHTS}, fixed, True) <= BOOST_HI
    assert combine_boost({key: -SCORE_CEILINGS[key] for key in DEFAULT_WEIGHTS}, fixed, True) >= BOOST_LO
    # One feature at its own ceiling is already inside the product cap.
    only = enforce_weight_caps({"signal": 10})
    assert only["signal"] == pytest.approx(0.05 / SCORE_CEILINGS["signal"])
    assert feature_multiplier(only["signal"], SCORE_CEILINGS["signal"]) == pytest.approx(FEATURE_HI)
    assert all(only[key] == 0 for key in DEFAULT_WEIGHTS if key != "signal")
    zeros = enforce_weight_caps({key: 0 for key in DEFAULT_WEIGHTS})
    assert zeros == {key: 0.0 for key in DEFAULT_WEIGHTS}
    dirty = enforce_weight_caps({"signal": float("nan"), "trendUsage": "nope", "stocks": -10})
    assert dirty["signal"] == 0.0
    assert dirty["trendUsage"] == 0.0
    assert dirty["stocks"] == pytest.approx(-0.05)


def test_fit_uses_lift_shrinkage_and_then_the_caps():
    flat = [_outcome(f"S{index}", {"trendUsage": 1}, 1.2) for index in range(10)]
    flat_fit = propose_from_payloads([_block(flat)])
    assert flat_fit["weights"]["trendUsage"] == 0.0
    assert flat_fit["fit"]["trendUsage"]["slope"] == 0.0

    short = _split(0.5, 1.5, {"trendUsage": -1}, {"trendUsage": 1}, n=3)
    short_fit = propose_from_payloads([_block(short)])
    assert short_fit["fit"]["trendUsage"]["n"] == 6
    assert short_fit["fit"]["trendUsage"]["n"] < MIN_FIT_SAMPLES
    assert short_fit["weights"]["trendUsage"] == 0.0

    mild = _split(0.9, 1.1, {"trendUsage": -1}, {"trendUsage": 1})
    mild_fit = propose_from_payloads([_block(mild)])
    assert mild_fit["fit"]["trendUsage"]["n"] == 8
    assert mild_fit["fit"]["trendUsage"]["slope"] == pytest.approx(0.1)
    assert mild_fit["weights"]["trendUsage"] == pytest.approx(0.1 * 8 / (8 + FIT_PRIOR))

    strong = _split(0.5, 1.5, {"trendUsage": -1}, {"trendUsage": 1})
    strong_fit = propose_from_payloads([_block(strong)])
    assert strong_fit["fit"]["trendUsage"]["slope"] == pytest.approx(0.5)
    assert strong_fit["fit"]["trendUsage"]["shrunk"] > 0.05
    assert strong_fit["fit"]["trendUsage"]["weight"] == pytest.approx(0.05)
    assert strong_fit["weights"]["trendUsage"] == pytest.approx(0.05)
    assert strong_fit["enabled"] is False
    assert strong_fit["apply"] is False

    zero_pred = _outcome("ZeroPred", {"signal": 4}, 1.2)
    zero_pred["pred"] = 0
    zero_pred["actual"] = 5
    detached = _outcome("Detached", {"signal": 4}, 2)
    detached["attached"] = False
    pairs = collect_fit_pairs([
        _outcome("High", {"signal": 1}, 100),
        _outcome("Low", {"signal": -1}, 0.001),
        zero_pred,
        detached,
    ])
    assert pairs["signal"] == [(1.0, 100.0), (-1.0, 0.001)]
    assert regression_slope(pairs["signal"]) == pytest.approx(1.875)


def test_joint_proposal_obeys_the_live_multiplier_helpers_and_leaves_the_weights_file():
    scores_low = {
        "signal": 0, "trendUsage": -1, "trendOutput": -1,
        "momentum": -0.08, "breakout": 0, "stocks": -1,
    }
    scores_high = {
        "signal": 8, "trendUsage": 1, "trendOutput": 1,
        "momentum": 0.08, "breakout": 5, "stocks": 1,
    }
    # A score of 0 has no through-origin pull. Shift the low signal off zero
    # so every feature actually varies, then let the caps do the rest.
    scores_low["signal"] = 1
    scores_low["breakout"] = 1
    outcomes = _split(0.5, 1.5, scores_low, scores_high, n=6)
    for row in outcomes:
        row["week"] = 2
        if row["scores"]["momentum"] is not None:
            row["momentum"] = 1.0 + row["scores"]["momentum"]
    before = WEIGHTS_PATH.read_bytes()
    proposal = propose_from_payloads([_block(outcomes, week=2), _block(outcomes, week=2)])
    assert WEIGHTS_PATH.read_bytes() == before
    assert proposal["rows"] == len(outcomes)
    assert proposal["enabled"] is False
    assert set(proposal["weights"]) == set(DEFAULT_WEIGHTS)
    assert "receiverFlags" not in proposal["weights"]
    report = cap_report(proposal["weights"], proposal["ceilings"])
    assert report["perFeature"]["ok"] is True
    assert report["combined"]["ok"] is True
    assert proposal["checks"]["momentumNet"]["ok"] is True
    for key, ceiling in proposal["ceilings"].items():
        high = feature_multiplier(proposal["weights"][key], ceiling)
        low = feature_multiplier(proposal["weights"][key], -ceiling)
        assert FEATURE_LO <= low <= high <= FEATURE_HI
    assert BOOST_LO <= proposal["applied"]["low"] <= proposal["applied"]["high"] <= BOOST_HI
    assert proposal["evaluation"]["signal_score"]["n"] == len(outcomes)
    assert proposal["weeks"] == [{"season": 2026, "week": 2, "rows": len(outcomes)}]


def test_unclamped_momentum_is_pulled_inside_eight_percent_before_the_fit():
    hot = []
    for index in range(4):
        row = _outcome(f"H{index}", {"momentum": 0.4}, 1.4)
        row["momentum"] = 1.4
        row["scores"]["momentum"] = 0.4
        cold = _outcome(f"C{index}", {"momentum": -0.4}, 0.7)
        cold["momentum"] = 0.6
        cold["scores"]["momentum"] = -0.4
        hot.extend((row, cold))
    proposal = propose_from_payloads([_block(hot)])
    assert proposal["checks"]["momentumNet"]["clamped"] == 8
    assert proposal["checks"]["momentumNet"]["ok"] is True
    assert abs(proposal["weights"]["momentum"] * MOMENTUM_NET_CAP) <= 0.05 + 1e-9
    summary = proposal["evaluation"]["momentum"]
    assert summary["n"] == 8
    values = [bucket["meanValue"] for bucket in summary["buckets"]]
    assert max(abs(value) for value in values) <= MOMENTUM_NET_CAP + 1e-9


def test_payloads_without_a_block_propose_zeros():
    proposal = propose_from_payloads([
        {"season": 2026, "week": 12, "byStat": {}},
        None,
        {"outcomes": [{"attached": False}], "signals": {}},
    ])
    assert proposal["enabled"] is False
    assert proposal["weights"] == {key: 0.0 for key in DEFAULT_WEIGHTS}
    assert proposal["checks"]["combined"]["ok"] is True
    assert proposal["applied"]["high"] == 1.0
    assert any(item["reason"] == "no _feature_block" for item in proposal["skipped"])
    assert json.loads(json.dumps(proposal))["enabled"] is False


def test_score_week_adds_the_feature_block_without_changing_the_grade():
    stats, schedule = frames()
    from nflboard.logic import build_week

    bundle = build_week(stats, schedule, None, 2026, 4, {})
    bare = score_week(bundle["scatter"], bundle["td"], bundle["coverage"], {}, [], stats, schedule, 2026, 4)
    assert set(bare) == PUBLIC_GRADE_KEYS | {"_feature_block"}
    assert bare["_feature_block"]["present"] is False
    assert bare["_feature_block"]["attached"] == 0
    assert bare["_feature_block"]["missing"] == bare["_feature_block"]["rows"]
    assert bare["_feature_block"]["rows"] > 0
    for summary in bare["_feature_block"]["signals"].values():
        assert summary["n"] == 0
    garbage = score_week(
        bundle["scatter"], bundle["td"], bundle["coverage"], {}, [], stats, schedule, 2026, 4,
        features={"players": {"not": "a list"}},
    )
    assert garbage["_feature_block"]["present"] is False
    assert _public(garbage) == _public(bare)

    features = build_features(stats, schedule, None, None, 2026, 4)
    graded = score_week(
        bundle["scatter"], bundle["td"], bundle["coverage"], {}, [], stats, schedule, 2026, 4,
        features=features,
    )
    assert _public(graded) == _public(bare)
    assert graded["_feature_block"]["present"] is True
    assert graded["_feature_block"]["attached"] > 0
    assert all(row["boost"] == 1.0 for row in graded["_feature_block"]["outcomes"] if row["attached"])
    for row in graded["_feature_block"]["outcomes"]:
        if row["momentum"] is not None:
            assert 1.0 - MOMENTUM_NET_CAP <= row["momentum"] <= 1.0 + MOMENTUM_NET_CAP
    alpha = next(row for row in graded["_feature_block"]["outcomes"] if row["name"] == "Alpha Back" and row["stat"] == "rushYds")
    assert alpha["attached"] is True
    assert alpha["signal_score"] is not None
    assert alpha["trendUsage"] in {"up", "down"}

    kept = FeatureTable(dict(features))
    del kept[(alpha["team"], name_key(alpha["name"]))]
    partial = score_week(
        bundle["scatter"], bundle["td"], bundle["coverage"], {}, [], stats, schedule, 2026, 4,
        features=kept,
    )
    assert _public(partial) == _public(bare)
    dropped = [row for row in partial["_feature_block"]["outcomes"] if row["name"] == "Alpha Back"]
    assert dropped
    assert all(row["attached"] is False for row in dropped)
    assert partial["_feature_block"]["missing"] == bare["_feature_block"]["rows"] - graded["_feature_block"]["attached"] + len(dropped)


def test_score_existing_reads_saved_features_and_does_not_move_scales(tmp_path):
    from run import score_existing
    from nflboard.logic import build_week

    stats, schedule = frames()
    bundle = build_week(stats, schedule, None, 2026, 4, {})
    bare = score_week(bundle["scatter"], bundle["td"], bundle["coverage"], {}, [], stats, schedule, 2026, 4)
    root = tmp_path
    data = root / "dashboard" / "src" / "data"
    data.mkdir(parents=True)
    (data / "scatter-wk4.json").write_text(json.dumps(bundle["scatter"]))
    (data / "td-riskscale-wk4.json").write_text(json.dumps(bundle["td"]))
    (data / "coverage-wk4.json").write_text(json.dumps(bundle["coverage"]))
    before = WEIGHTS_PATH.read_bytes()
    missing = score_existing(root, stats, schedule, 2026, 4)
    assert missing["_feature_block"]["present"] is False
    assert _public(missing) == _public(bare)

    (data / "features-wk4.json").write_text("{")
    broken = features_for_week(root, 4)
    assert broken is None
    features = build_features(stats, schedule, None, None, 2026, 4)
    write_features(root, features)
    loaded = features_for_week(root, 4)
    assert loaded is not None and loaded.enabled is False
    scored = score_existing(root, stats, schedule, 2026, 4)
    assert WEIGHTS_PATH.read_bytes() == before
    assert json.loads(WEIGHTS_PATH.read_text())["enabled"] is False
    assert all(value == 0 for value in json.loads(WEIGHTS_PATH.read_text())["weights"].values())
    assert scored["_feature_block"]["present"] is True
    assert scored["_feature_block"]["attached"] > 0
    assert _public(scored) == _public(bare)
    saved = json.loads((data / "calibration-wk4.json").read_text())
    assert saved["_feature_block"]["present"] is True
    assert "byStat" in saved and "adjustments" in saved and "lines" in saved


def test_cli_writes_a_proposal_and_refuses_the_weights_file(tmp_path, capsys):
    from calibrate_features import main

    outcomes = _split(0.9, 1.1, {"trendUsage": -1}, {"trendUsage": 1})
    source = tmp_path / "calibration-wk3.json"
    source.write_text(json.dumps(_block(outcomes, week=3)))
    out = tmp_path / "proposal.json"
    before = WEIGHTS_PATH.read_bytes()
    proposal = main([str(source), "--out", str(out)])
    assert WEIGHTS_PATH.read_bytes() == before
    assert out.exists()
    saved = json.loads(out.read_text())
    assert saved["enabled"] is False
    assert saved["weights"]["trendUsage"] == pytest.approx(proposal["weights"]["trendUsage"])
    assert saved["checks"]["combined"]["ok"] is True
    capsys.readouterr()
    with pytest.raises(SystemExit):
        main([str(source), "--out", str(WEIGHTS_PATH)])
    assert WEIGHTS_PATH.read_bytes() == before
    empty = main(["--root", str(tmp_path)])
    assert empty["weights"] == {key: 0.0 for key in DEFAULT_WEIGHTS}
    assert empty["enabled"] is False
