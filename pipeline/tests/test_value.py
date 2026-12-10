import math
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from nflboard.logic import apply_board_implied_points, implied_team_points, parlay_game  # noqa: E402
from nflboard.value import (  # noqa: E402
    BOARD_SCALE,
    annotate_value,
    board_margins_from_document,
    load_board_margins,
    logistic_win_prob,
    resolve_moneyline,
)
from prices import apply_parlay_prices  # noqa: E402
from team_odds import apply_saved_team_odds  # noqa: E402


SCORING = {
    "KC": {"ppg": 30, "papg": 10, "record": "8-2"},
    "LAR": {"ppg": 10, "papg": 30, "record": "7-4"},
}


def _mls(game):
    return {leg["team"]: leg for leg in game["legs"] if leg["kind"] == "ml"}


class BoardMarginTest(unittest.TestCase):
    def test_board_margin_replaces_the_season_curve_and_keeps_ids_and_corr(self):
        season = parlay_game("KC", "LAR", {}, [], SCORING)
        board = parlay_game("KC", "LAR", {}, [], SCORING, board_margin={"margin": 2.5, "favorite": "LAR", "awayPoints": 19, "homePoints": 21.5})
        self.assertEqual([leg["id"] for leg in season["legs"]], [leg["id"] for leg in board["legs"]])
        self.assertEqual([leg["id"] for leg in board["legs"]], ["ml:KC", "ml:LAR"])
        self.assertEqual(season["corr"], board["corr"])
        self.assertIn("ml:KC|ml:LAR", board["corr"])

        season_p = 1 / (1 + math.exp(-20 / 3.5))
        board_p = logistic_win_prob(2.5, BOARD_SCALE)
        season_legs = _mls(season)
        board_legs = _mls(board)
        self.assertEqual(season_legs["KC"]["p"], round(season_p, 3))
        self.assertEqual(board_legs["LAR"]["p"], round(board_p, 3))
        self.assertEqual(board_legs["KC"]["p"], round(1 - board_p, 3))
        self.assertNotEqual(board_legs["LAR"]["p"], season_legs["LAR"]["p"])
        self.assertEqual(board["dashboard"]["marginSource"], "board")
        self.assertEqual(board["dashboard"]["favorite"], "LAR")
        self.assertEqual(board["dashboard"]["boardMargin"], 2.5)
        self.assertEqual(board["dashboard"]["awayPoints"], 19)
        self.assertEqual(board["dashboard"]["homePoints"], 21.5)
        self.assertEqual(board_legs["KC"]["center"], 19)
        self.assertEqual(board_legs["LAR"]["center"], 21.5)
        self.assertEqual(season["dashboard"]["awayPoints"], 30)
        self.assertEqual(season["dashboard"]["homePoints"], 10)
        parsed = parlay_game("KC", "LAR", {}, [], SCORING, board_margin={"margin": 2.5, "favorite": "LAR", "tie": False, "points": {"KC": 19, "LAR": 21.5}})
        self.assertEqual(parsed["dashboard"]["favorite"], "LAR")
        self.assertEqual(parsed["dashboard"]["awayPoints"], 19)
        self.assertEqual(parsed["dashboard"]["homePoints"], 21.5)
        self.assertIn("board margin", board["dashboard"]["note"])
        self.assertEqual(season["dashboard"]["marginSource"], "season")
        self.assertEqual(season["dashboard"]["favorite"], "KC")
        self.assertIsNone(season["dashboard"]["boardMargin"])

    def test_missing_board_margin_uses_the_season_curve(self):
        plain = parlay_game("KC", "LAR", {}, [], SCORING)
        blank = parlay_game("KC", "LAR", {}, [], SCORING, board_margin=None)
        broken = parlay_game("KC", "LAR", {}, [], SCORING, board_margin={"margin": "nope"})
        numberless = parlay_game("KC", "LAR", {}, [], SCORING, board_margin={"winnerAbbr": "LAR"})
        self.assertEqual(_mls(plain)["KC"]["p"], _mls(blank)["KC"]["p"])
        self.assertEqual(_mls(plain)["KC"]["p"], _mls(broken)["KC"]["p"])
        self.assertEqual(_mls(plain)["KC"]["p"], _mls(numberless)["KC"]["p"])
        self.assertEqual(plain["corr"], broken["corr"])
        self.assertEqual(plain["dashboard"]["note"], "Win chance is a logistic of the season-scoring margin, not a sportsbook price.")

    def test_board_margin_still_prices_a_moneyline_when_season_scoring_is_missing(self):
        empty = parlay_game("KC", "LAR", {}, [], {})
        self.assertEqual(empty["legs"], [])
        self.assertEqual(empty["corr"], {})
        priced = parlay_game("KC", "LAR", {}, [], {}, board_margin={"margin": 2.5, "winnerAbbr": "LAR"})
        self.assertEqual([leg["id"] for leg in priced["legs"]], ["ml:KC", "ml:LAR"])
        self.assertIn("ml:KC|ml:LAR", priced["corr"])
        self.assertEqual(priced["dashboard"]["marginSource"], "board")

    def test_board_pwin_is_the_only_win_chance_when_the_pick_has_one(self):
        board = parlay_game("BUF", "GB", {}, [], SCORING, board_margin={
            "margin": 3.862, "winnerAbbr": "BUF", "pWin": 0.6213,
            "awayPoints": 23, "homePoints": 22,
        })
        legs = _mls(board)
        self.assertEqual(legs["BUF"]["p"], 0.6213)
        self.assertEqual(legs["GB"]["p"], round(1 - 0.6213, 4))
        self.assertEqual(board["dashboard"]["win_prob_model"], 0.6213)
        self.assertIn("board pWin", board["dashboard"]["note"])
        logistic = logistic_win_prob(3.862, BOARD_SCALE)
        self.assertNotEqual(legs["BUF"]["p"], round(logistic, 3))

    def test_a_bare_number_borrows_the_season_favorite(self):
        resolved = resolve_moneyline("KC", "LAR", -20, 2.5)
        self.assertEqual(resolved["source"], "board")
        self.assertEqual(resolved["favorite"], "KC")
        self.assertAlmostEqual(resolved["favoriteProb"], logistic_win_prob(2.5, BOARD_SCALE))

    def test_a_tie_is_even_and_a_board_file_normalizes_washington(self):
        tied = parlay_game("KC", "LAR", {}, [], SCORING, board_margin={"margin": 0, "tie": True, "winnerAbbr": None})
        legs = _mls(tied)
        self.assertEqual(legs["KC"]["p"], 0.5)
        self.assertEqual(legs["LAR"]["p"], 0.5)
        self.assertIsNone(tied["dashboard"]["favorite"])
        table = board_margins_from_document({"games": [{
            "away": "WSH", "home": "TEN",
            "pick": {"winnerAbbr": "WSH", "margin": 3, "tie": False},
        }, {"away": "KC", "home": "LAR", "pick": None}]})
        self.assertEqual(list(table), ["WAS-TEN"])
        self.assertEqual(table["WAS-TEN"]["favorite"], "WAS")
        self.assertEqual(table["WAS-TEN"]["margin"], 3)

    def test_board_points_replace_the_season_touchdown_total(self):
        points, source = implied_team_points(SCORING, "KC", "LAR", {"KC": 23, "LAR": 22})
        self.assertEqual(points, 23)
        self.assertEqual(source, "board")
        season, season_source = implied_team_points(SCORING, "KC", "LAR", None)
        self.assertEqual(season, 30)
        self.assertEqual(season_source, "season")
        game = {"sides": [
            {"offense": "BUF", "impliedTeamPoints": 25.7},
            {"offense": "GB", "impliedTeamPoints": 21.5},
        ]}
        self.assertTrue(apply_board_implied_points(game, {"BUF": 23, "GB": 22}))
        self.assertEqual(game["sides"][0]["impliedTeamPoints"], 23.0)
        self.assertEqual(game["sides"][1]["impliedTeamPoints"], 22.0)
        self.assertEqual(game["sides"][0]["impliedPointsSource"], "board")

    def test_load_board_margins_is_empty_when_the_file_is_missing(self):
        with tempfile.TemporaryDirectory() as folder:
            self.assertEqual(load_board_margins(folder, 13), {})


class AnnotateValueTest(unittest.TestCase):
    def test_two_sided_prices_are_de_vigged(self):
        leg = {"kind": "ml", "p": 0.62, "price": 150, "oppositePrice": -170}
        value = annotate_value(leg)
        raw = 100 / 250
        other = 170 / 270
        devig = raw / (raw + other)
        self.assertAlmostEqual(value["devig"], round(devig, 4))
        self.assertAlmostEqual(value["edge"], round(0.62 - devig, 4))
        self.assertAlmostEqual(value["ev"], round(0.62 * 2.5 - 1, 4))
        self.assertTrue(value["vigRemoved"])
        self.assertTrue(value["mismatch"])
        self.assertEqual(value["tag"], "big")
        self.assertTrue(value["value"])
        self.assertEqual(leg["price"], 150)
        self.assertEqual(leg["oppositePrice"], -170)
        self.assertAlmostEqual(leg["market_p"], round(devig, 4))

    def test_one_sided_price_does_not_invent_the_other_side(self):
        leg = {"kind": "prop", "p": 0.62, "price": "+150"}
        value = annotate_value(leg)
        implied = 100 / 250
        self.assertIsNone(value["devig"])
        self.assertFalse(value["vigRemoved"])
        self.assertAlmostEqual(value["implied"], round(implied, 4))
        self.assertAlmostEqual(value["edge"], round(0.62 - implied, 4))
        self.assertTrue(value["mismatch"])
        self.assertNotIn("oppositePrice", leg)
        self.assertEqual(leg["price"], "+150")
        self.assertAlmostEqual(leg["market_p"], round(implied, 4))

    def test_a_stale_market_probability_is_cleared_or_replaced(self):
        stale = {"kind": "prop", "p": 0.62, "market_p": 0.55, "oppositePrice": -110}
        annotate_value(stale)
        self.assertNotIn("market_p", stale)
        replaced = {"kind": "prop", "p": 0.62, "price": 150, "market_p": 0.55}
        annotate_value(replaced)
        self.assertAlmostEqual(replaced["market_p"], round(100 / 250, 4))
        self.assertNotEqual(replaced["market_p"], 0.55)

    def test_missing_price_stays_blank(self):
        leg = {"kind": "prop", "p": 0.62}
        value = annotate_value(leg)
        self.assertIsNone(value["implied"])
        self.assertIsNone(value["devig"])
        self.assertIsNone(value["edge"])
        self.assertIsNone(value["ev"])
        self.assertIsNone(value["mismatch"])
        self.assertIsNone(value["value"])
        self.assertNotIn("price", leg)
        self.assertNotIn("oppositePrice", leg)
        self.assertNotIn("market_p", leg)
        junk = {"kind": "ml", "p": 0.62, "price": -110, "oppositePrice": "n/a"}
        noisy = annotate_value(junk)
        self.assertIsNone(noisy["devig"])
        self.assertEqual(junk["oppositePrice"], "n/a")
        self.assertEqual(junk["price"], -110)

    def test_sportsbook_quotes_attach_opposite_price_without_inventing_a_side(self):
        game = {
            "legs": [
                {"id": "ml:KC", "kind": "ml", "team": "KC", "market": "ML", "p": 0.6, "price": None, "priced": False},
                {"id": "ml:LAR", "kind": "ml", "team": "LAR", "market": "ML", "p": 0.4, "price": None, "priced": False},
                {"id": "prop:puka", "kind": "prop", "player": "Puka Nacua", "market": "Rec yds", "side": "Over", "line": 80.5, "p": 0.55, "price": None, "priced": False},
                {"id": "prop:solo", "kind": "prop", "player": "Solo Player", "market": "Rush yds", "side": "Over", "line": 70.5, "p": 0.57, "price": None, "priced": False},
                {"id": "prop:none", "kind": "prop", "player": "Nobody", "market": "Rec yds", "side": "Over", "line": 40.5, "p": 0.5, "price": None, "priced": False},
            ],
            "snapshot": {},
            "gaps": [],
            "corr": {},
        }
        markets = {
            "rec_yds": [{"player": "Puka Nacua", "point": 80.5, "over": {"bestAmerican": -110, "bestBook": "fanduel"}, "under": {"bestAmerican": -110, "bestBook": "draftkings"}}],
            "rush_yds": [{"player": "Solo Player", "point": 70.5, "over": {"bestAmerican": -105, "bestBook": "fanduel"}}],
        }
        apply_parlay_prices(game, markets, "Dec 1, 9:00 AM ET", {
            "KC": {"price": -130, "book": "DraftKings"},
            "LAR": {"price": 110, "book": "DraftKings"},
        })
        by_id = {leg["id"]: leg for leg in game["legs"]}
        self.assertEqual(by_id["ml:KC"]["price"], -130)
        self.assertEqual(by_id["ml:KC"]["oppositePrice"], 110)
        self.assertEqual(by_id["ml:LAR"]["oppositePrice"], -130)
        self.assertEqual(by_id["ml:KC"]["id"], "ml:KC")
        self.assertIsNotNone(by_id["ml:KC"]["value"]["devig"])
        self.assertEqual(by_id["prop:puka"]["price"], -110)
        self.assertEqual(by_id["prop:puka"]["oppositePrice"], -110)
        self.assertAlmostEqual(by_id["prop:puka"]["value"]["devig"], 0.5)
        self.assertEqual(by_id["prop:solo"]["price"], -105)
        self.assertNotIn("oppositePrice", by_id["prop:solo"])
        self.assertIsNone(by_id["prop:solo"]["value"]["devig"])
        self.assertIsNone(by_id["prop:none"]["price"])
        self.assertNotIn("oppositePrice", by_id["prop:none"])
        self.assertIsNone(by_id["prop:none"]["value"]["mismatch"])

    def test_a_one_sided_team_price_does_not_invent_the_other_team(self):
        game = {"legs": [{"kind": "ml", "market": "ML", "team": "NE", "p": 0.6, "price": None, "priced": False}], "snapshot": {}}
        odds = {"asOf": "Nov 29, 12:45 PM ET", "book": "DraftKings", "moneyline": {"NE": {"price": -178, "book": "DraftKings"}}}
        apply_saved_team_odds(game, odds)
        leg = game["legs"][0]
        self.assertEqual(leg["price"], -178)
        self.assertNotIn("oppositePrice", leg)
        self.assertIsNone(leg["value"]["devig"])
        self.assertIsNotNone(leg["value"]["implied"])


if __name__ == "__main__":
    unittest.main()
