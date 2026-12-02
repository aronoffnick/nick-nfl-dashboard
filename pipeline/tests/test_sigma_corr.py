"""Sigma hit probabilities, nearest-line recompute, and the same-game corr table."""
import sys
from copy import deepcopy
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from line_match import clear_nearest_line, stamp_nearest_line  # noqa: E402
from nflboard.correlation import (  # noqa: E402
    CORR_RULES,
    R_HI,
    R_LO,
    build_corr,
    clamp_corr,
    corr_lookup,
    joint_probability,
    pair_correlation,
    pair_key,
)
from nflboard.distribution import (  # noqa: E402
    P_HI,
    P_LO,
    dispersion,
    hit_probability,
    inv_norm,
    normal_cdf,
    prior_sigma,
    recompute_at_line,
    restore_model_probability,
)
from nflboard.gameday import carry_parlay_prices  # noqa: E402
from nflboard.logic import build_week, name_key  # noqa: E402
from tests.test_logic import frames  # noqa: E402


def _leg(ident, player, team, pos, market, side, p=0.6):
    kind = "ml" if market == "ML" else "prop"
    return {
        "id": ident,
        "kind": kind,
        "player": player,
        "team": team,
        "pos": pos,
        "market": market,
        "side": side,
        "p": p,
        "label": f"{player} {side.lower()} {market}",
    }


def _books():
    return {"fanduel": "FanDuel"}


def test_normal_cdf_and_inverse_round_trip():
    assert normal_cdf(0) == pytest.approx(0.5)
    assert inv_norm(0.5) == pytest.approx(0.0, abs=1e-6)
    assert normal_cdf(inv_norm(0.2)) == pytest.approx(0.2, abs=1e-3)
    assert normal_cdf(inv_norm(0.8)) == pytest.approx(0.8, abs=1e-3)


def test_small_sample_sigma_falls_back_to_the_position_prior():
    prior = prior_sigma("WR", "Rec yds")
    empty, n, source = dispersion([], "WR", "Rec yds")
    assert n == 0
    assert source == "prior"
    assert empty == pytest.approx(prior)

    one, _, source = dispersion([48], "WR", "Rec yds")
    assert source == "prior"
    assert one == pytest.approx(prior)

    flat, n, source = dispersion([22, 22, 22, 22, 22, 22, 22, 22], "WR", "Rec yds")
    assert n == 8
    assert source == "prior"
    assert flat == pytest.approx(prior)

    tight, n, source = dispersion([39, 40, 41], "RB", "Rush yds")
    assert n == 3
    assert source == "shrunk"
    assert tight > 8
    assert tight < prior_sigma("RB", "Rush yds")

    wide = [10, 40, 20, 55, 15, 48, 22, 60, 18, 44, 30, 50]
    player, n, source = dispersion(wide, "WR", "Rec yds")
    assert n == 12
    assert source == "player"
    assert player < prior_sigma("WR", "Rec yds")
    assert player > 10


def test_hit_probability_is_bounded_and_uses_the_same_normal_at_a_new_line():
    values = [30, 28, 31, 29, 27, 32, 30, 100]
    fit = hit_probability(38.4, 38.5, "Under", values, "RB", "Rush yds")
    assert fit["sigmaSource"] == "player"
    assert P_LO <= fit["p"] <= P_HI
    assert fit["p"] == fit["modelP"]
    assert fit["p"] > 0.55
    assert fit["normalP"] < fit["p"]

    short = hit_probability(38.4, 38.5, "Under", values[:3], "RB", "Rush yds")
    assert short["sigmaSource"] == "shrunk"
    assert P_LO <= short["p"] <= P_HI
    assert short["sigma"] > fit["sigma"] * 0.5

    leg = {
        "id": "prop:james cook:Rush yds:Under:38.5",
        "side": "Under",
        "line": 38.5,
        "modelLine": fit["modelLine"],
        "modelP": fit["modelP"],
        "mu": fit["mu"],
        "sigma": fit["sigma"],
        "p": fit["p"],
        "rating": 50,
    }
    base = leg["p"]
    assert recompute_at_line(leg, 48.5) is True
    easier = leg["p"]
    assert easier > base
    assert leg["mu"] == fit["mu"]
    assert leg["sigma"] == fit["sigma"]
    assert leg["line"] == 38.5
    assert leg["id"].endswith(":38.5")
    assert recompute_at_line(leg, 28.5) is True
    assert leg["p"] < base
    assert leg["pLine"] == 28.5
    assert recompute_at_line(leg, 38.5) is True
    assert leg["p"] == fit["modelP"]
    assert recompute_at_line(leg, 38.5 - 250) is True
    assert leg["p"] == P_LO
    assert leg["line"] == 38.5
    assert restore_model_probability(leg) is True
    assert leg["p"] == fit["modelP"]
    assert leg["pLine"] == fit["modelLine"]


def test_a_legacy_leg_without_sigma_keeps_its_probability():
    legacy = {"id": "prop:old:Rush yds:Over:12.5", "p": 0.61, "line": 12.5, "side": "Over", "rating": 61}
    assert recompute_at_line(legacy, 20.5) is False
    assert legacy["p"] == 0.61
    assert restore_model_probability(legacy) is False
    assert legacy["p"] == 0.61


def test_corr_rules_cover_the_script_pairs_and_stay_inside_bounds():
    ids = {rule["id"] for rule in CORR_RULES}
    for required in (
        "qb_pass_wr_rec_yards",
        "qb_pass_te_rec_yards",
        "qb_pass_td_wr_td",
        "qb_pass_td_te_td",
        "rb_rush_team_margin",
        "rb_rush_qb_pass",
        "opposing_pass_catcher_yards",
        "opposing_moneylines",
    ):
        assert required in ids
    for rule in CORR_RULES:
        assert -1.0 <= rule["r"] <= 1.0
        assert R_LO <= clamp_corr(rule["r"]) <= R_HI


def test_pair_correlation_is_symmetric_signed_and_clamped():
    qb = _leg("qb", "Pat", "BUF", "QB", "Pass yds", "Over")
    wr = _leg("wr", "Cole", "BUF", "WR", "Rec yds", "Over")
    wr_under = _leg("wr-under", "Cole", "BUF", "WR", "Rec yds", "Under")
    te_td = _leg("te", "Dalton", "BUF", "TE", "TD", "Yes")
    qb_td = _leg("qbtd", "Pat", "BUF", "QB", "TD", "Yes")
    rb = _leg("rb", "James", "BUF", "RB", "Rush yds", "Over")
    ml = _leg("ml:BUF", "Bills moneyline", "BUF", "TEAM", "ML", "Yes")
    opp = _leg("opp", "Tyreek", "MIA", "WR", "Rec yds", "Over")
    other_ml = _leg("ml:MIA", "Dolphins moneyline", "MIA", "TEAM", "ML", "Yes")

    linked = pair_correlation(qb, wr)
    assert linked["rule"] == "qb_pass_wr_rec_yards"
    assert linked["r"] == pytest.approx(0.40)
    assert linked["n"] == "structural"
    flipped = pair_correlation(wr, qb)
    assert flipped["r"] == linked["r"]
    assert pair_correlation(qb, wr_under)["r"] == pytest.approx(-0.40)

    touchdowns = pair_correlation(qb_td, te_td)
    assert touchdowns["rule"] == "qb_pass_td_te_td"
    assert touchdowns["r"] == pytest.approx(0.30)
    assert pair_correlation(rb, ml)["rule"] == "rb_rush_team_margin"
    assert pair_correlation(rb, ml)["r"] == pytest.approx(0.28)
    assert pair_correlation(wr, opp)["rule"] == "opposing_pass_catcher_yards"
    assert pair_correlation(wr, opp)["r"] == pytest.approx(-0.18)

    moneylines = pair_correlation(ml, other_ml)
    assert moneylines["rule"] == "opposing_moneylines"
    assert moneylines["r"] == pytest.approx(R_LO)

    unrelated = pair_correlation(
        _leg("qbr", "Pat", "BUF", "QB", "Rush yds", "Over"),
        _leg("ter", "Mike", "MIA", "TE", "Receptions", "Over"),
    )
    assert unrelated["r"] == 0
    assert unrelated["n"] == "cross-team, set to 0"

    weeks = list(range(1, 9))
    roster = {
        ("BUF", "Pat"): {"team": "BUF", "name": "Pat", "weeks": weeks, "series": {"passYds": [200, 210, 220, 230, 240, 250, 260, 270]}},
        ("BUF", "Cole"): {"team": "BUF", "name": "Cole", "weeks": weeks, "series": {"recYds": [40, 50, 60, 70, 80, 90, 100, 110]}},
    }
    blended = pair_correlation(qb, wr, roster)
    assert blended["n"] == 8
    assert blended["empirical"] == pytest.approx(1.0)
    assert blended["r"] == pytest.approx(0.70)

    short = {
        ("BUF", "Pat"): {"team": "BUF", "name": "Pat", "weeks": [1, 2, 3, 4], "series": {"passYds": [200, 210, 220, 230]}},
        ("BUF", "Cole"): {"team": "BUF", "name": "Cole", "weeks": [1, 2, 3, 4], "series": {"recYds": [40, 50, 60, 70]}},
    }
    assert pair_correlation(qb, wr, short)["n"] == "structural"
    assert pair_correlation(qb, wr, short)["r"] == pytest.approx(0.40)

    opposing_roster = {
        ("BUF", "Cole"): {"team": "BUF", "name": "Cole", "weeks": weeks, "series": {"recYds": [40, 50, 60, 70, 80, 90, 100, 110]}},
        ("MIA", "Tyreek"): {"team": "MIA", "name": "Tyreek", "weeks": weeks, "series": {"recYds": [40, 50, 60, 70, 80, 90, 100, 110]}},
    }
    opposing = pair_correlation(wr, opp, opposing_roster)
    assert opposing["r"] == pytest.approx(-0.18)
    assert opposing["empirical"] is None


def test_corr_table_is_symmetric_and_joint_probability_respects_the_sign():
    qb = _leg("qb", "Pat", "BUF", "QB", "Pass yds", "Over", 0.62)
    wr = _leg("wr", "Cole", "BUF", "WR", "Rec yds", "Over", 0.66)
    te = _leg("te", "Dalton", "BUF", "TE", "Rec yds", "Over", 0.58)
    opp = _leg("opp", "Tyreek", "MIA", "WR", "Rec yds", "Under", 0.57)
    corr, detail = build_corr([qb, wr, te, opp])
    assert corr
    for key, value in corr.items():
        assert R_LO <= value <= R_HI
        left, right = key.split("|", 1)
        assert key == pair_key(left, right)
        assert f"{right}|{left}" not in corr
        assert corr_lookup(corr, right, left) == value
        assert detail[key]["r"] == value
        assert detail[key]["rule"]

    product = 0.62 * 0.66
    assert joint_probability([qb, wr], {}) == pytest.approx(product)
    positive = joint_probability([qb, wr], {pair_key("qb", "wr"): 0.55}, sims=12000)
    negative = joint_probability([qb, wr], {pair_key("qb", "wr"): -0.55}, sims=12000)
    assert product < positive <= min(0.62, 0.66)
    assert 0 < negative < product

    messy = joint_probability(
        [qb, wr, opp],
        {pair_key("qb", "wr"): 0.9, pair_key("qb", "opp"): 0.9, pair_key("wr", "opp"): -0.9},
        sims=1500,
    )
    assert 0 <= messy <= min(0.62, 0.66, 0.57)


def test_week_board_keeps_leg_ids_and_prices_correlation_adjusted_cards():
    stats, schedule = frames()
    bundle = build_week(stats, schedule, None, 2026, 5, {})
    parlays = bundle["parlays"]
    assert parlays["version"] == 2
    assert "correlation table" in parlays["method"]
    game = parlays["games"]["BUF-MIA"]
    assert game["legs"]
    assert any(leg["kind"] == "ml" for leg in game["legs"])
    assert all(leg["price"] is None and leg["priced"] is False for leg in game["legs"])
    assert isinstance(game["corr"], dict) and game["corr"]
    assert isinstance(game["corrDetail"], dict)

    for leg in game["legs"]:
        assert 0.02 <= leg["p"] <= 0.98
        assert leg["id"]
        if leg["kind"] != "prop":
            assert "sigma" not in leg
            continue
        assert leg["line"] == leg["modelLine"]
        assert leg["p"] == leg["modelP"]
        assert leg["pLine"] == leg["line"]
        assert leg["sigma"] > 0
        assert leg["sigmaSource"] in {"player", "shrunk", "prior"}
        assert leg["id"].rsplit(":", 1)[-1] == f"{leg['line']:g}"
        assert leg["id"].startswith(f"prop:{name_key(leg['player'])}:{leg['market']}:{leg['side']}:")

    for key, value in game["corr"].items():
        assert R_LO <= value <= R_HI
        left, right = key.split("|", 1)
        assert corr_lookup(game["corr"], right, left) == value

    qb = next(leg for leg in game["legs"] if leg["player"] == "Delta Passer" and leg["market"] == "Pass yds")
    wr = next(leg for leg in game["legs"] if leg["player"] == "Beta Wide" and leg["market"] == "Rec yds")
    sign = 1 if (qb["side"] in {"Over", "Yes"}) == (wr["side"] in {"Over", "Yes"}) else -1
    linked = corr_lookup(game["corr"], qb["id"], wr["id"])
    assert linked == pytest.approx(round(0.40 * sign, 4))
    detail = game["corrDetail"][pair_key(qb["id"], wr["id"])]
    assert detail["rule"] == "qb_pass_wr_rec_yards"

    rb = next(leg for leg in game["legs"] if leg["player"] == "Alpha Back" and leg["market"] == "Rush yds")
    ml = next(leg for leg in game["legs"] if leg["kind"] == "ml" and leg["team"] == "BUF")
    margin = game["corrDetail"][pair_key(rb["id"], ml["id"])]
    assert margin["rule"] == "rb_rush_team_margin"

    assert game["safe_overlap_cards"]
    for card in game["safe_overlap_cards"]:
        assert card["legs"]
        assert "combined" in card and "independent" in card
        assert isinstance(card["correlations"], list)
        assert len(card["correlations"]) == len(card["legs"]) * (len(card["legs"]) - 1) // 2

    product = qb["p"] * wr["p"]
    assert joint_probability([qb, wr], {}) == pytest.approx(product)
    adjusted = joint_probability([qb, wr], game["corr"], sims=12000)
    if sign > 0:
        assert adjusted > product
    else:
        assert adjusted < product


def test_nearest_line_recomputes_p_without_moving_the_leg_id_or_carry_key():
    stats, schedule = frames()
    game = build_week(stats, schedule, None, 2026, 5, {})["parlays"]["games"]["BUF-MIA"]
    original = next(leg for leg in game["legs"] if leg["player"] == "Delta Passer" and leg["market"] == "Pass yds")
    leg = deepcopy(original)
    step = 12 if leg["side"] == "Over" else -12
    book = leg["line"] + step
    side_key = "over" if leg["side"] == "Over" else "under"
    rows = [{"player": leg["player"], "point": book, side_key: {"bestAmerican": -110, "bestBook": "fanduel"}}]
    before = leg["p"]
    assert stamp_nearest_line(leg, rows, name_key=name_key, books=_books(), market=leg["market"]) == "wrote"
    assert leg["id"] == original["id"]
    assert leg["line"] == original["line"]
    assert leg["modelLine"] == original["modelLine"]
    assert leg["modelP"] == original["modelP"]
    assert leg["mu"] == original["mu"]
    assert leg["sigma"] == original["sigma"]
    assert leg["priceSource"] == "nearest-line"
    assert leg["bookLine"] == book
    assert leg["p"] < before
    assert leg["pLine"] == book
    assert P_LO <= leg["p"] <= P_HI

    carry_key = lambda item: (item.get("player"), item.get("market"), item.get("side"), item.get("line"), item.get("team"))
    assert carry_key(leg) == carry_key(original)

    saved = deepcopy(original)
    saved.update({"price": -115, "book": "FanDuel", "priced": True, "price_str": "-115 FanDuel", "asof": "old"})
    rebuilt = deepcopy(original)
    assert recompute_at_line(rebuilt, book) is True
    assert rebuilt["price"] is None
    assert rebuilt["p"] == leg["p"]
    merged = carry_parlay_prices(
        {"legs": [saved], "snapshot": {"props_asof": "old"}, "gaps": []},
        {"legs": [rebuilt], "snapshot": {}, "gaps": ["No sportsbook snapshot. Player and moneyline prices were left blank."]},
    )
    carried = merged["legs"][0]
    assert carried["id"] == original["id"]
    assert carried["line"] == original["line"]
    assert carried["price"] == -115
    assert carried["p"] == leg["p"]

    nearest_saved = deepcopy(leg)
    skipped = carry_parlay_prices(
        {"legs": [nearest_saved], "snapshot": {"props_asof": "old"}, "gaps": []},
        {"legs": [deepcopy(original)], "snapshot": {}, "gaps": ["No sportsbook snapshot. Player and moneyline prices were left blank."]},
    )
    assert skipped["legs"][0]["price"] is None
    assert skipped["legs"][0]["id"] == original["id"]

    assert clear_nearest_line(leg) is True
    assert leg["price"] is None
    assert leg["p"] == original["modelP"]
    assert leg["pLine"] == original["modelLine"]
    assert leg["id"] == original["id"]
    assert "bookLine" not in leg


def test_opposing_moneylines_are_clamped_to_zero_in_corr_and_the_joint():
    left = _leg("ml:BUF", "Bills moneyline", "BUF", "TEAM", "ML", "Yes", 0.62)
    right = _leg("ml:MIA", "Dolphins moneyline", "MIA", "TEAM", "ML", "Yes", 0.38)
    corr, detail = build_corr([left, right])
    key = pair_key(left["id"], right["id"])
    assert corr[key] == 0
    assert detail[key]["r"] == 0
    assert joint_probability([left, right], corr) == 0
