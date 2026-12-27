import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from prices import apply_parlay_prices, apply_td_prices, quote_for  # noqa: E402


MARKETS = {
    "td": [{"player": "Jonah Coleman", "point": 0.5, "over": {"bestAmerican": -130, "bestBook": "espnbet"}}],
    "rush_yds": [
        {"player": "Jonah Coleman", "point": 74.5, "over": {"bestAmerican": -110, "bestBook": "fanduel"}},
    ],
}


class PriceTest(unittest.TestCase):
    def test_exact_line_is_used_and_a_different_line_is_not_invented(self):
        found = quote_for(MARKETS, "td", "Jonah Coleman", "over", 0.5)
        self.assertEqual(found["price"], -130)
        self.assertEqual(found["book"], "theScore Bet")
        missed = quote_for(MARKETS, "rush_yds", "Jonah Coleman", "over", 80.5)
        self.assertEqual(missed, {"mismatch": 74.5})
        self.assertIsNone(quote_for(MARKETS, "td", "Nobody", "over", 0.5))

    def test_a_saved_price_is_not_replaced(self):
        game = {"key": "DEN@PIT", "sides": [{"rows": [{
            "confident": {"player": "Jonah Coleman", "prop": "Anytime TD", "price": "-125", "book": "Polymarket"},
            "relativelySafe": None,
            "upside": [{"player": "Jonah Coleman", "prop": "2+ TDs", "price": None, "book": None}],
        }]}]}
        apply_td_prices(game, {"td": MARKETS["td"], "td2": []}, "Nov 27, 11:00 AM ET", "https://getoddy.com/example")
        self.assertEqual(game["sides"][0]["rows"][0]["confident"]["price"], "-125")
        self.assertEqual(game["sides"][0]["rows"][0]["confident"]["book"], "Polymarket")

    def test_refresh_overwrites_a_saved_price_and_updates_as_of(self):
        game = {"key": "DEN@PIT", "sides": [{"rows": [{
            "confident": {"player": "Jonah Coleman", "prop": "Anytime TD", "price": "-125", "book": "Polymarket"},
            "relativelySafe": None,
            "upside": [],
        }]}]}
        when = "Nov 29, 12:45 PM ET"
        apply_td_prices(game, {"td": MARKETS["td"], "td2": []}, when, "https://getoddy.com/example", refresh=True)
        pick = game["sides"][0]["rows"][0]["confident"]
        self.assertEqual(pick["price"], "-130")
        self.assertEqual(pick["book"], "theScore Bet")
        self.assertEqual(game["priceSnapshot"]["asOf"], when)
        self.assertEqual(game["priceSnapshot"]["playersPriced"], 1)
        self.assertEqual(pick["asOf"], when)

    def test_refresh_does_not_stamp_a_missing_quote_as_fresh(self):
        game = {
            "key": "DEN@PIT",
            "priceSnapshot": {"asOf": "Nov 27, 11:00 AM ET"},
            "sides": [{"rows": [{
                "confident": {"player": "Nobody", "prop": "Anytime TD", "price": "+400", "book": "DraftKings"},
                "relativelySafe": None,
                "upside": [],
            }]}],
        }
        apply_td_prices(game, {"td": MARKETS["td"], "td2": []}, "Nov 29, 12:45 PM ET", "https://getoddy.com/example", refresh=True)
        pick = game["sides"][0]["rows"][0]["confident"]
        self.assertEqual(pick["price"], "+400")
        self.assertEqual(pick["asOf"], "Nov 27, 11:00 AM ET")
        parlay = {"legs": [{
            "kind": "prop", "player": "Jonah Coleman", "market": "Rush yds", "side": "Over", "line": 74.5,
            "price": -105, "book": "Old Book", "priced": True, "asof": "Nov 27, 2:23 PM ET",
        }], "snapshot": {"props_asof": "Nov 27, 2:23 PM ET"}}
        when = "Nov 29, 12:45 PM ET"
        apply_parlay_prices(parlay, MARKETS, when, {}, refresh=True)
        self.assertEqual(parlay["legs"][0]["price"], -110)
        self.assertEqual(parlay["legs"][0]["book"], "FanDuel")
        self.assertEqual(parlay["legs"][0]["asof"], when)
        self.assertEqual(parlay["snapshot"]["props_asof"], when)
        apply_parlay_prices(parlay, MARKETS, when, {"DEN": {"price": -178, "book": "DraftKings"}}, refresh=True)
        self.assertEqual(parlay["legs"][0]["price"], -110)

    def test_refresh_keeps_touchdowns_on_the_overall_best_and_saves_the_flyers_book(self):
        markets = {
            "td": [{
                "player": "Tre Tucker",
                "point": 0.5,
                "over": {
                    "bestAmerican": 262,
                    "bestBook": "novig",
                    "quotes": [
                        {"book": "novig", "american": 262},
                        {"book": "fanduel", "american": 255},
                        {"book": "draftkings", "american": 250},
                        {"book": "betparx", "american": 260},
                    ],
                },
            }],
            "td2": [],
        }
        game = {"key": "TEN@LV", "sides": [{"rows": [{
            "confident": {"player": "Tre Tucker", "prop": "Anytime TD", "price": "+260", "book": "FanDuel"},
            "relativelySafe": None,
            "upside": [],
        }]}]}
        when = "Dec 27, 7:05 AM ET"
        apply_td_prices(game, markets, when, "https://getoddy.com/example", refresh=True)
        pick = game["sides"][0]["rows"][0]["confident"]
        self.assertEqual(pick["price"], "+262")
        self.assertEqual(pick["book"], "Novig")
        self.assertEqual(pick["flyersPrice"], "+255")
        self.assertEqual(pick["flyersBook"], "FanDuel")
        self.assertEqual(pick["asOf"], when)
        apply_td_prices(game, markets, "Dec 27, 8:05 AM ET", "https://getoddy.com/example", refresh=True)
        pick = game["sides"][0]["rows"][0]["confident"]
        self.assertEqual(pick["price"], "+262")
        self.assertEqual(pick["book"], "Novig")
        self.assertEqual(pick["flyersPrice"], "+255")
        self.assertEqual(pick["flyersBook"], "FanDuel")
        self.assertEqual(pick["asOf"], "Dec 27, 8:05 AM ET")

    def test_refresh_does_not_invent_a_flyers_price_when_only_unsupported_books_quote(self):
        markets = {
            "td": [{
                "player": "Jalen Coker",
                "point": 0.5,
                "over": {
                    "bestAmerican": 249,
                    "bestBook": "novig",
                    "quotes": [
                        {"book": "novig", "american": 249},
                        {"book": "betparx", "american": 245},
                    ],
                },
            }],
            "td2": [],
        }
        game = {"key": "CAR@PIT", "sides": [{"rows": [{
            "confident": {"player": "Jalen Coker", "prop": "Anytime TD", "price": "+260", "book": "BetMGM", "flyersPrice": "+260", "flyersBook": "BetMGM"},
            "relativelySafe": None,
            "upside": [],
        }]}]}
        apply_td_prices(game, markets, "Dec 27, 7:05 AM ET", "https://getoddy.com/example", refresh=True)
        pick = game["sides"][0]["rows"][0]["confident"]
        self.assertEqual(pick["price"], "+249")
        self.assertEqual(pick["book"], "Novig")
        self.assertNotIn("flyersPrice", pick)
        self.assertNotIn("flyersBook", pick)


if __name__ == "__main__":
    unittest.main()
