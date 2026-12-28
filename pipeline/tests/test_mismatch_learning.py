import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from nflboard.mismatch_learning import (  # noqa: E402
    CEILING_EDGE,
    DEFAULT_BIG_EDGE,
    DEFAULT_MIN_EDGE,
    DEFAULT_MIN_RATIO,
    FLOOR_BIG,
    FLOOR_RATIO,
    MIN_SAMPLE,
    classify_call,
    drift,
    extract_legs,
    grade_leg,
    refresh_archives,
    run,
    step_value,
    week_is_complete,
)
from nflboard.store import write_json  # noqa: E402


def call(tag, result, ratio=1.4, edge=0.08, market="ML", week=12):
    return {"tag": tag, "result": result, "ratio": ratio, "edge": edge, "market": market, "week": week}


def fill(tag, hits, misses, **kwargs):
    return [call(tag, "hit", **kwargs) for _ in range(hits)] + [call(tag, "miss", **kwargs) for _ in range(misses)]


def final_game(away, home, away_points, home_points, players=None):
    away_players, home_players = (players or ({}, {}))
    return {
        "week": 12,
        "away": {"abbr": away, "points": away_points, "playerBox": {"players": away_players}},
        "home": {"abbr": home, "points": home_points, "playerBox": {"players": home_players}},
    }


class ClassifyParityTest(unittest.TestCase):
    def test_the_same_examples_the_dashboard_uses(self):
        self.assertIsNone(classify_call(0.55, -110, -110, None))
        big = classify_call(0.3, 400, None, None, "prop")
        self.assertEqual(big["tag"], "big")
        self.assertTrue(big["big"])
        self.assertIsNone(classify_call(0.25, 350, None, None))
        both = classify_call(0.7, 150, None, None, "td")
        self.assertEqual(both["tag"], "high_confidence")
        self.assertGreaterEqual(both["edge"], DEFAULT_MIN_EDGE)
        self.assertGreaterEqual(both["ratio"], DEFAULT_MIN_RATIO)
        regular = classify_call(0.7, 150, None, None, "prop")
        self.assertEqual(regular["tag"], "big")

    def test_no_thresholds_match_the_constants(self):
        result = drift([], None)
        self.assertEqual(result["minEdge"], DEFAULT_MIN_EDGE)
        self.assertEqual(result["minRatio"], DEFAULT_MIN_RATIO)
        self.assertEqual(result["bigEdge"], DEFAULT_BIG_EDGE)
        self.assertIsNone(result["tunedWeek"])
        self.assertFalse(result["moved"])
        self.assertIn("5 points, 1.25×, and 10 points", result["note"])


class GradeTest(unittest.TestCase):
    def setUp(self):
        self.game = final_game("CHI", "DET", 39, 35, (
            [{"name": "Kalif Raymond", "rec": 4, "recYds": 40, "rushTD": 0, "recTD": 1}],
            [{"name": "Kenneth Walker", "rushYds": 20, "rushTD": 0, "recTD": 0}],
        ))

    def test_props_touchdowns_and_moneylines(self):
        self.assertEqual(grade_leg({"kind": "prop", "player": "Kalif Raymond", "team": "CHI", "market": "Receptions", "side": "Over", "line": 2.5}, self.game), "hit")
        self.assertEqual(grade_leg({"kind": "prop", "player": "Kalif Raymond", "team": "CHI", "market": "Receptions", "side": "Over", "line": 4.5}, self.game), "miss")
        self.assertEqual(grade_leg({"kind": "prop", "player": "Kalif Raymond", "team": "CHI", "market": "Receptions", "side": "Over", "line": 4}, self.game), "push")
        self.assertEqual(grade_leg({"kind": "prop", "player": "Kenneth Walker III", "team": "DET", "market": "Rush yds", "side": "Under", "line": 27.5}, self.game), "hit")
        self.assertEqual(grade_leg({"kind": "td", "player": "Kalif Raymond", "team": "CHI"}, self.game), "hit")
        self.assertEqual(grade_leg({"kind": "td", "player": "Kenneth Walker", "team": "DET"}, self.game), "miss")
        self.assertEqual(grade_leg({"kind": "ml", "team": "CHI"}, self.game), "hit")
        self.assertEqual(grade_leg({"kind": "ml", "team": "DET"}, self.game), "miss")

    def test_a_tie_pushes_and_a_missing_player_is_not_a_miss(self):
        tied = final_game("PHI", "DAL", 20, 20, ([], []))
        self.assertEqual(grade_leg({"kind": "ml", "team": "PHI"}, tied), "push")
        self.assertIsNone(grade_leg({"kind": "prop", "player": "CeeDee Lamb", "team": "DAL", "market": "Receptions", "side": "Over", "line": 5.5}, tied))
        self.assertIsNone(grade_leg({"kind": "ml", "team": "GB"}, self.game))
        self.assertIsNone(grade_leg({"kind": "prop", "player": "Kalif Raymond", "team": "CHI", "market": "Receptions", "side": "Over", "line": 2.5}, None))


class DriftTest(unittest.TestCase):
    def test_big_ahead_raises_the_edge_by_ten_percent_and_not_more(self):
        calls = fill("big", 16, 4, ratio=1.8, edge=0.16) + fill("mismatch", 10, 10, ratio=1.3, edge=0.06)
        result = drift(calls, None)
        self.assertEqual(result["minEdge"], 0.055)
        self.assertEqual(result["minRatio"], 1.375)
        self.assertEqual(result["bigEdge"], DEFAULT_BIG_EDGE)
        self.assertTrue(result["moved"])
        self.assertEqual(result["tunedWeek"], 12)
        self.assertLessEqual(result["minEdge"], result["bigEdge"] - 0.02)

    def test_similar_ratios_do_not_move_the_ratio_floor(self):
        calls = fill("big", 16, 4, ratio=1.32) + fill("mismatch", 10, 10, ratio=1.30)
        result = drift(calls, None)
        self.assertEqual(result["minEdge"], 0.055)
        self.assertEqual(result["minRatio"], DEFAULT_MIN_RATIO)

    def test_a_tie_lowers_the_big_cutoff(self):
        calls = fill("big", 12, 8, edge=0.14) + fill("mismatch", 12, 8, edge=0.06)
        result = drift(calls, None)
        self.assertEqual(result["bigEdge"], 0.09)
        self.assertEqual(result["minEdge"], DEFAULT_MIN_EDGE)
        self.assertEqual(result["minRatio"], DEFAULT_MIN_RATIO)
        self.assertIn("holding up", result["note"])

    def test_mismatch_ahead_lowers_the_big_cutoff(self):
        calls = fill("big", 8, 12) + fill("mismatch", 16, 4)
        result = drift(calls, None)
        self.assertEqual(result["bigEdge"], 0.09)
        self.assertEqual(result["minEdge"], DEFAULT_MIN_EDGE)

    def test_a_short_sample_and_pushes_do_not_move(self):
        short = fill("big", MIN_SAMPLE, 0) + fill("mismatch", MIN_SAMPLE - 1, 0)
        self.assertFalse(drift(short, None)["moved"])
        self.assertEqual(drift(short, None)["minEdge"], DEFAULT_MIN_EDGE)
        pushes = [call("big", "push") for _ in range(30)] + [call("mismatch", "push") for _ in range(30)]
        pushes += fill("big", 5, 0) + fill("mismatch", 5, 0)
        self.assertFalse(drift(pushes, None)["moved"])

    def test_high_confidence_alone_does_not_move_the_three_cutoffs(self):
        calls = fill("high_confidence", 20, 0, ratio=2.0, edge=0.2)
        result = drift(calls, None)
        self.assertEqual(result["minEdge"], DEFAULT_MIN_EDGE)
        self.assertEqual(result["minRatio"], DEFAULT_MIN_RATIO)
        self.assertEqual(result["bigEdge"], DEFAULT_BIG_EDGE)

    def test_an_unclear_gap_stays_put(self):
        calls = fill("big", 12, 8) + fill("mismatch", 11, 9)
        result = drift(calls, None)
        self.assertFalse(result["moved"])
        self.assertIn("not large enough", result["note"])

    def test_floors_ceilings_and_the_gap_between_edge_and_big(self):
        self.assertEqual(step_value(1.06, -1, FLOOR_RATIO, 2), FLOOR_RATIO)
        self.assertEqual(step_value(FLOOR_RATIO, -1, FLOOR_RATIO, 2), FLOOR_RATIO)
        self.assertEqual(step_value(1.9, 1, FLOOR_RATIO, 2), 2)
        self.assertEqual(step_value(0.05, 1, 0.02, CEILING_EDGE), 0.055)
        capped = drift(fill("big", 16, 4, ratio=1.4) + fill("mismatch", 10, 10, ratio=1.4), {"minEdge": CEILING_EDGE, "minRatio": 1.25, "bigEdge": 0.25})
        self.assertEqual(capped["minEdge"], CEILING_EDGE)
        self.assertFalse(capped["moved"])
        floored = drift(fill("big", 12, 8) + fill("mismatch", 12, 8), {"minEdge": 0.05, "minRatio": 1.25, "bigEdge": 0.07})
        self.assertEqual(floored["bigEdge"], 0.07)
        self.assertFalse(floored["moved"])
        blocked = drift(fill("big", 16, 4, ratio=1.4) + fill("mismatch", 10, 10, ratio=1.4), {"minEdge": 0.14, "minRatio": 1.25, "bigEdge": 0.16})
        self.assertEqual(blocked["minEdge"], 0.14)
        self.assertGreaterEqual(blocked["bigEdge"], blocked["minEdge"] + 0.02)
        self.assertGreaterEqual(floored["bigEdge"], FLOOR_BIG)

    def test_one_market_can_move_when_the_pool_is_short_and_a_split_cannot(self):
        market = fill("big", 16, 4, market="Receptions") + fill("mismatch", 10, 10, market="Receptions", ratio=1.3)
        thin = fill("big", 2, 0, market="ML") + fill("mismatch", 2, 0, market="ML")
        result = drift(market + thin, None)
        self.assertEqual(result["minEdge"], 0.055)
        self.assertIn("Receptions", result["note"])
        opposite = fill("big", 10, 10, market="Rush yds", ratio=1.3) + fill("mismatch", 16, 4, market="Rush yds")
        split = drift(market + opposite, None)
        self.assertFalse(split["moved"])
        self.assertIn("disagree", split["note"])


class ArchiveTest(unittest.TestCase):
    def test_priced_legs_are_kept_and_blank_prices_are_not(self):
        parlay = {"games": {"CHI-DET": {"legs": [
            {"kind": "prop", "player": "Kalif Raymond", "team": "CHI", "market": "Receptions", "side": "Over", "line": 2.5, "price": -110, "p": 0.62},
            {"kind": "prop", "player": "Nobody", "team": "CHI", "market": "Receptions", "side": "Over", "line": 2.5, "price": None, "p": 0.7},
            {"kind": "td", "player": "Kalif Raymond", "team": "CHI", "market": "TD", "side": "Yes", "line": 0.5, "price": 150, "p": 0.45},
            {"kind": "ml", "player": "Bears moneyline", "team": "CHI", "market": "ML", "side": "Yes", "price": -104, "p": 0.51},
            {"kind": "ml", "player": "Lions moneyline", "team": "DET", "market": "ML", "side": "Yes", "price": 102, "p": 0.49},
        ]}}}
        legs = extract_legs(parlay)
        self.assertEqual(len(legs), 4)
        self.assertFalse(any(leg["player"] == "Nobody" for leg in legs))
        moneylines = [leg for leg in legs if leg["kind"] == "ml"]
        self.assertEqual(moneylines[0]["oppositePrice"], 102)
        self.assertEqual(moneylines[1]["oppositePrice"], -104)

    def test_a_finished_week_freezes_and_a_later_run_does_not_rewrite_it(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data = root / "dashboard" / "src" / "data"
            data.mkdir(parents=True)
            parlay = {"week": 12, "games": {"CHI-DET": {"legs": [
                {"kind": "ml", "player": "Bears moneyline", "team": "CHI", "market": "ML", "side": "Yes", "price": -104, "p": 0.6},
                {"kind": "ml", "player": "Lions moneyline", "team": "DET", "market": "ML", "side": "Yes", "price": 102, "p": 0.4},
            ]}}}
            write_json(data / "parlays-wk12.json", parlay)
            history = {"games": [final_game("CHI", "DET", 39, 35)]}
            history["games"][0]["week"] = 12
            self.assertTrue(week_is_complete(parlay, { (12, "CHI-DET"): history["games"][0] }, 12))
            first = refresh_archives(root, history, 2026)
            self.assertTrue(first[0]["frozen"])
            saved = json.loads((data / "parlay-archive-wk12.json").read_text())
            parlay["games"]["CHI-DET"]["legs"][0]["price"] = -500
            write_json(data / "parlays-wk12.json", parlay)
            refresh_archives(root, history, 2026)
            again = json.loads((data / "parlay-archive-wk12.json").read_text())
            self.assertEqual(again["legs"][0]["price"], saved["legs"][0]["price"])

    def test_finished_games_freeze_before_the_week_is_complete(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data = root / "dashboard" / "src" / "data"
            data.mkdir(parents=True)
            write_json(data / "parlays-wk16.json", {"week": 16, "games": {
                "HOU-PHI": {"legs": [
                    {"kind": "ml", "player": "Texans moneyline", "team": "HOU", "market": "ML", "side": "Yes", "price": -120, "p": 0.55},
                    {"kind": "ml", "player": "Eagles moneyline", "team": "PHI", "market": "ML", "side": "Yes", "price": 100, "p": 0.45},
                ]},
                "NYG-DET": {"legs": [
                    {"kind": "ml", "player": "Giants moneyline", "team": "NYG", "market": "ML", "side": "Yes", "price": 150, "p": 0.4},
                    {"kind": "ml", "player": "Lions moneyline", "team": "DET", "market": "ML", "side": "Yes", "price": -170, "p": 0.6},
                ]},
            }})
            history = {"games": [
                {"week": 16, "away": {"abbr": "HOU", "points": 17}, "home": {"abbr": "PHI", "points": 13}},
            ]}
            first = refresh_archives(root, history, 2026)
            self.assertFalse(first[0]["frozen"])
            self.assertEqual(first[0]["frozenGames"], ["HOU-PHI"])
            saved = json.loads((data / "parlay-archive-wk16.json").read_text())
            self.assertEqual(saved["legs"][0]["price"], -120)
            parlay = json.loads((data / "parlays-wk16.json").read_text())
            parlay["games"]["HOU-PHI"]["legs"][0]["price"] = -500
            parlay["games"]["NYG-DET"]["legs"][0]["price"] = 200
            write_json(data / "parlays-wk16.json", parlay)
            refresh_archives(root, history, 2026)
            again = json.loads((data / "parlay-archive-wk16.json").read_text())
            hou = next(leg for leg in again["legs"] if leg["game"] == "HOU-PHI" and leg["team"] == "HOU")
            nyg = next(leg for leg in again["legs"] if leg["game"] == "NYG-DET" and leg["team"] == "NYG")
            self.assertEqual(hou["price"], -120)
            self.assertEqual(nyg["price"], 200)
            self.assertFalse(again["frozen"])

    def test_a_partial_week_stays_open_and_an_empty_slate_does_not_move(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data = root / "dashboard" / "src" / "data"
            data.mkdir(parents=True)
            write_json(data / "parlays-wk13.json", {"week": 13, "games": {"KC-LAR": {"legs": [
                {"kind": "prop", "player": "Kyren Williams", "team": "LAR", "market": "Receptions", "side": "Under", "line": 4.5, "price": None, "p": 0.67},
                {"kind": "ml", "player": "Chiefs moneyline", "team": "KC", "market": "ML", "side": "Yes", "price": -108, "p": 0.64},
                {"kind": "ml", "player": "Rams moneyline", "team": "LAR", "market": "ML", "side": "Yes", "price": -109, "p": 0.36},
            ]}}})
            write_json(data / "history-2026.json", {"games": []})
            summary = run(root, 2026)
            archive = json.loads((data / "parlay-archive-wk13.json").read_text())
            self.assertFalse(archive["frozen"])
            self.assertEqual(len(archive["legs"]), 2)
            self.assertEqual(archive.get("frozenGames"), [])
            thresholds = summary["thresholds"]
            self.assertEqual(thresholds["minEdge"], 0.05)
            self.assertEqual(thresholds["minRatio"], 1.25)
            self.assertEqual(thresholds["bigEdge"], 0.1)
            self.assertIsNone(thresholds["tunedWeek"])


if __name__ == "__main__":
    unittest.main()
