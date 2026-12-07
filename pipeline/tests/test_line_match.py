import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from line_match import max_line_gap, nearest_line_quote, stamp_nearest_line  # noqa: E402
from nflboard.gameday import carry_parlay_prices  # noqa: E402
from nflboard.logic import name_key  # noqa: E402
from prices import apply_parlay_prices  # noqa: E402

BOOKS = {"fanduel": "FanDuel", "draftkings": "DraftKings"}


def row(player, point, over=None, under=None):
    body = {"player": player, "point": point, "over": {}, "under": {}}
    if over:
        body["over"] = {"bestAmerican": over[0], "bestBook": over[1]}
    if under:
        body["under"] = {"bestAmerican": under[0], "bestBook": under[1]}
    return body


def quote(player, side, line, rows, market="Rush yds"):
    return nearest_line_quote(rows, player, side, line, name_key=name_key, books=BOOKS, market=market)


class LineMatchTest(unittest.TestCase):
    def test_exact_line_is_not_labeled_nearest_and_a_gap_is_labeled(self):
        rows = [
            row("Christian McCaffrey", 56.5, over=(-110, "fanduel")),
            row("Christian McCaffrey", 45.5, over=(-140, "draftkings")),
        ]
        exact = quote("Christian McCaffrey", "Over", 45.5, rows)
        self.assertEqual(exact["priceSource"], "exact")
        self.assertEqual(exact["price"], -140)
        self.assertEqual(exact["book"], "DraftKings")
        self.assertNotIn("nearest", exact["priceSource"])
        nearest = quote("Christian McCaffrey", "Over", 48.5, rows)
        self.assertEqual(nearest["priceSource"], "nearest-line")
        self.assertEqual(nearest["price"], -140)
        self.assertEqual(nearest["bookLine"], 45.5)
        self.assertEqual(nearest["lineDiff"], -3)

    def test_nearest_uses_the_quoted_line_and_does_not_invent_a_missing_player(self):
        rows = [
            row("Christian McCaffrey", 50.5),
            row("Christian McCaffrey", 56.5, over=(-105, "fanduel")),
            row("Someone Else", 45.5, over=(-110, "fanduel")),
        ]
        found = quote("Christian McCaffrey", "over", 45.5, rows)
        self.assertEqual(found["priceSource"], "too-far")
        self.assertEqual(found["bookLine"], 56.5)
        self.assertEqual(found["lineDiff"], 11)
        close = quote("Christian McCaffrey", "over", 50.5, [rows[1]])
        self.assertEqual(close["priceSource"], "nearest-line")
        self.assertEqual(close["bookLine"], 56.5)
        self.assertEqual(close["lineDiff"], 6)
        self.assertEqual(close["price"], -105)
        self.assertIsNone(quote("Nobody", "over", 45.5, rows))
        self.assertIsNone(quote("Christian McCaffrey", "over", 45.5, [row("Christian McCaffrey", 56.5)]))

    def test_an_exact_line_with_no_price_is_not_replaced_by_a_neighbor(self):
        rows = [
            row("Christian McCaffrey", 45.5),
            row("Christian McCaffrey", 56.5, over=(-110, "fanduel")),
        ]
        self.assertIsNone(quote("Christian McCaffrey", "Over", 45.5, rows))

    def test_under_uses_the_under_quote_and_a_tie_keeps_the_first_line(self):
        rows = [
            row("D'Andre Swift Jr.", 45.5, under=(120, "draftkings"), over=(-140, "fanduel")),
            row("Dandre Swift", 55.5, under=(-130, "fanduel")),
        ]
        found = quote("Dandre Swift", "Under", 50.5, rows)
        self.assertEqual(found["bookLine"], 45.5)
        self.assertEqual(found["price"], 120)
        self.assertEqual(found["book"], "DraftKings")
        self.assertEqual(found["lineDiff"], -5)

    def test_stamp_writes_the_label_and_leaves_a_saved_price_alone(self):
        rows = [row("Christian McCaffrey", 56.5, over=(-110, "fanduel"))]
        blank = {"player": "Christian McCaffrey", "market": "Rush yds", "side": "Over", "line": 50.5, "price": None, "flags": "getoddy snapshot line is 56.5"}
        self.assertEqual(stamp_nearest_line(blank, rows, name_key=name_key, books=BOOKS, asof="Nov 29, 1:00 PM ET"), "wrote")
        self.assertEqual(blank["priceSource"], "nearest-line")
        self.assertEqual(blank["source"], "nearest-line")
        self.assertEqual(blank["bookLine"], 56.5)
        self.assertEqual(blank["lineDiff"], 6)
        self.assertEqual(blank["price"], -110)
        self.assertEqual(blank["priced"], True)
        self.assertEqual(blank["price_str"], "-110 FanDuel · nearest line 56.5 (model 50.5, +6)")
        self.assertEqual(blank["flags"], "nearest line, not the model line")
        self.assertNotEqual(blank["price_str"], "-110 FanDuel")
        saved = {"player": "Christian McCaffrey", "market": "Rush yds", "side": "Over", "line": 50.5, "price": -125, "book": "BetMGM", "price_str": "-125 BetMGM"}
        self.assertEqual(stamp_nearest_line(saved, rows, name_key=name_key, books=BOOKS), "rejected")
        self.assertEqual(saved["price"], -125)
        self.assertNotIn("priceSource", saved)

    def test_stamp_keeps_another_flag_and_apply_does_not_touch_an_exact_or_a_blank_player(self):
        rows = [row("Christian McCaffrey", 56.5, over=(-110, "fanduel"))]
        flagged = {"player": "Christian McCaffrey", "market": "Rush yds", "side": "Over", "line": 50.5, "price": "", "flags": "player Questionable"}
        stamp_nearest_line(flagged, rows, name_key=name_key, books=BOOKS, asof="Nov 29, 1:00 PM ET")
        self.assertEqual(flagged["flags"], "player Questionable · nearest line, not the model line")
        game = {"legs": [
            {"kind": "prop", "player": "Christian McCaffrey", "market": "Rush yds", "side": "Over", "line": 50.5, "price": None},
            {"kind": "prop", "player": "Christian McCaffrey", "market": "Rush yds", "side": "Over", "line": 56.5, "price": None},
            {"kind": "prop", "player": "Nobody", "market": "Rush yds", "side": "Over", "line": 10.5, "price": None},
            {"kind": "ml", "team": "SF", "price": None},
            {"kind": "prop", "player": "Christian McCaffrey", "market": "Rush yds", "side": "Over", "line": 40.5, "price": -130, "book": "BetMGM", "price_str": "-130 BetMGM", "priced": True},
        ]}
        markets = {"rush_yds": rows}
        filled = apply_parlay_prices(game, markets, "Nov 29, 1:00 PM ET", {})
        nearest, exact, missing, money, saved = game["legs"]
        self.assertEqual(filled, 2)
        self.assertEqual(nearest["priceSource"], "nearest-line")
        self.assertEqual(nearest["bookLine"], 56.5)
        self.assertEqual(nearest["lineDiff"], 6)
        self.assertIn("nearest line", nearest["price_str"])
        self.assertEqual(exact["price"], -110)
        self.assertNotIn("priceSource", exact)
        self.assertEqual(exact["price_str"], "-110 FanDuel")
        self.assertIsNone(missing["price"])
        self.assertFalse(missing.get("priced", False))
        self.assertIsNone(money["price"])
        self.assertEqual(saved["price"], -130)
        self.assertEqual(saved["price_str"], "-130 BetMGM")

    def test_gap_uses_the_larger_of_fifteen_percent_and_the_market_floor(self):
        self.assertEqual(max_line_gap(62.5, "Rush yds"), 9.375)
        self.assertEqual(max_line_gap(62.5, "Rec yds"), 9.375)
        self.assertEqual(max_line_gap(40, "Pass yds"), 15)
        self.assertEqual(max_line_gap(200, "Pass yds"), 30)
        self.assertEqual(max_line_gap(2.5, "Receptions"), 1)
        rush = [row("Aaron Jones", 36.5, under=(-113, "fanduel"))]
        too_far = quote("Aaron Jones", "Under", 62.5, rush)
        self.assertEqual(too_far["priceSource"], "too-far")
        self.assertEqual(too_far["lineDiff"], -26)
        edge = quote("Aaron Jones", "Under", 50, [row("Aaron Jones", 57.5, under=(-110, "fanduel"))])
        self.assertEqual(edge["priceSource"], "nearest-line")
        self.assertEqual(edge["lineDiff"], 7.5)
        past = quote("Aaron Jones", "Under", 50, [row("Aaron Jones", 58, under=(-110, "fanduel"))])
        self.assertEqual(past["priceSource"], "too-far")
        receptions = [row("Drake London", 6.5, over=(117, "novig"))]
        self.assertEqual(quote("Drake London", "Over", 4.5, receptions, "Receptions")["priceSource"], "too-far")
        self.assertEqual(quote("Drake London", "Over", 5.5, receptions, "Receptions")["priceSource"], "nearest-line")
        self.assertEqual(quote("Jared Goff", "Over", 230, [row("Jared Goff", 260, over=(-115, "fanduel"))], "Pass yds")["priceSource"], "nearest-line")
        self.assertEqual(quote("Jared Goff", "Over", 230, [row("Jared Goff", 270, over=(-115, "fanduel"))], "Pass yds")["priceSource"], "too-far")
        short_pass = quote("Jared Goff", "Over", 40, [row("Jared Goff", 55, over=(-110, "fanduel"))], "Pass yds")
        self.assertEqual(short_pass["priceSource"], "nearest-line")
        self.assertEqual(quote("Jared Goff", "Over", 40, [row("Jared Goff", 56, over=(-110, "fanduel"))], "Pass yds")["priceSource"], "too-far")

    def test_a_gap_past_the_floor_stays_blank(self):
        rows = [row("Aaron Jones", 36.5, under=(-113, "fanduel"))]
        leg = {"player": "Aaron Jones", "market": "Rush yds", "side": "Under", "line": 62.5, "price": None}
        self.assertEqual(stamp_nearest_line(leg, rows, name_key=name_key, books=BOOKS, market="Rush yds"), "rejected")
        self.assertIsNone(leg["price"])
        self.assertNotIn("priceSource", leg)

    def test_refresh_overwrites_a_nearest_line_and_clears_one_that_is_now_too_far(self):
        when = "Nov 29, 3:00 PM ET"
        near = {"kind": "prop", "player": "Aaron Jones", "market": "Rush yds", "side": "Under", "line": 50.5,
                "price": -105, "book": "Old Book", "bookLine": 56.5, "lineDiff": 6, "priceSource": "nearest-line",
                "source": "nearest-line", "priced": True, "asof": "Nov 27, 2:23 PM ET", "price_str": "-105 Old Book · nearest line 56.5"}
        far = {"kind": "prop", "player": "Bijan Robinson", "market": "Rush yds", "side": "Under", "line": 62.5,
               "price": -113, "book": "FanDuel", "bookLine": 36.5, "lineDiff": -26, "priceSource": "nearest-line",
               "source": "nearest-line", "priced": True, "asof": "Nov 27, 2:23 PM ET", "flags": "nearest line, not the model line"}
        exact = {"kind": "prop", "player": "Jordan Mason", "market": "Rush yds", "side": "Over", "line": 70.5,
                 "price": -130, "book": "BetMGM", "priced": True, "asof": "Nov 27, 2:23 PM ET", "price_str": "-130 BetMGM"}
        gone = {"kind": "prop", "player": "Gone Player", "market": "Rush yds", "side": "Over", "line": 40.5,
                "price": -110, "book": "FanDuel", "bookLine": 44.5, "lineDiff": 4, "priceSource": "nearest-line",
                "source": "nearest-line", "priced": True, "asof": "Nov 27, 2:23 PM ET"}
        game = {"legs": [near, far, exact, gone]}
        markets = {"rush_yds": [
            row("Aaron Jones", 54.5, under=(-118, "draftkings")),
            row("Bijan Robinson", 36.5, under=(-113, "fanduel")),
            row("Jordan Mason", 80.5, over=(-110, "fanduel")),
        ]}
        apply_parlay_prices(game, markets, when, {}, refresh=True)
        self.assertEqual(near["price"], -118)
        self.assertEqual(near["book"], "DraftKings")
        self.assertEqual(near["bookLine"], 54.5)
        self.assertEqual(near["lineDiff"], 4)
        self.assertEqual(near["asof"], when)
        self.assertIn("nearest line", near["price_str"])
        self.assertIsNone(far["price"])
        self.assertFalse(far["priced"])
        self.assertNotIn("priceSource", far)
        self.assertEqual(far["flags"], "getoddy snapshot line is 36.5")
        self.assertEqual(exact["price"], -130)
        self.assertEqual(exact["book"], "BetMGM")
        self.assertEqual(exact["asof"], when)
        self.assertIsNone(gone["price"])
        self.assertFalse(gone["priced"])
        self.assertNotIn("priceSource", gone)
        fresh = {"legs": [dict(near)]}
        apply_parlay_prices(fresh, markets, when, {}, refresh=False)
        self.assertEqual(fresh["legs"][0]["price"], -118)
        self.assertEqual(fresh["legs"][0]["book"], "DraftKings")

    def test_refresh_replaces_a_nearest_line_when_the_exact_line_is_back(self):
        when = "Nov 29, 3:00 PM ET"
        leg = {"kind": "prop", "player": "Aaron Jones", "market": "Rush yds", "side": "Over", "line": 56.5,
               "price": -110, "book": "FanDuel", "bookLine": 50.5, "lineDiff": -6, "priceSource": "nearest-line",
               "source": "nearest-line", "priced": True, "asof": "Nov 27, 2:23 PM ET",
               "price_str": "-110 FanDuel · nearest line 50.5", "flags": "nearest line, not the model line"}
        markets = {"rush_yds": [row("Aaron Jones", 56.5, over=(-125, "draftkings"))]}
        apply_parlay_prices({"legs": [leg]}, markets, when, {}, refresh=True)
        self.assertEqual(leg["price"], -125)
        self.assertEqual(leg["book"], "DraftKings")
        self.assertEqual(leg["price_str"], "-125 DraftKings")
        self.assertNotIn("priceSource", leg)
        self.assertNotIn("bookLine", leg)
        self.assertNotIn("nearest", leg.get("flags") or "")

    def test_a_rebuild_does_not_carry_a_nearest_line_price(self):
        old = {"legs": [
            {"player": "Aaron Jones", "team": "MIN", "market": "Rush yds", "side": "Under", "line": 62.5,
             "price": -113, "book": "FanDuel", "priceSource": "nearest-line", "source": "nearest-line",
             "price_str": "-113 FanDuel · nearest line 36.5", "priced": True, "asof": "old"},
            {"player": "Bijan Robinson", "team": "ATL", "market": "Rush yds", "side": "Over", "line": 80.5,
             "price": -140, "book": "DraftKings", "price_str": "-140 DraftKings", "priced": True, "asof": "old"},
        ]}
        new = {"legs": [
            {"player": "Aaron Jones", "team": "MIN", "market": "Rush yds", "side": "Under", "line": 62.5, "price": None, "priced": False},
            {"player": "Bijan Robinson", "team": "ATL", "market": "Rush yds", "side": "Over", "line": 80.5, "price": None, "priced": False},
        ]}
        merged = carry_parlay_prices(old, new)
        jones, bijan = merged["legs"]
        self.assertIsNone(jones["price"])
        self.assertFalse(jones["priced"])
        self.assertEqual(bijan["price"], -140)
        self.assertEqual(bijan["book"], "DraftKings")
        self.assertTrue(bijan["priced"])

    def test_a_one_sided_nearest_line_clears_a_stale_opposite_price(self):
        rows = [row("Christian McCaffrey", 56.5, over=(-110, "fanduel"))]
        leg = {
            "player": "Christian McCaffrey", "market": "Rush yds", "side": "Over", "line": 50.5,
            "price": None, "oppositePrice": -130, "market_p": 0.55,
        }
        self.assertEqual(stamp_nearest_line(leg, rows, name_key=name_key, books=BOOKS), "wrote")
        self.assertEqual(leg["price"], -110)
        self.assertNotIn("oppositePrice", leg)


if __name__ == "__main__":
    unittest.main()
