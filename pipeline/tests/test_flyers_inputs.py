import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from flyers_books import book_key  # noqa: E402
from flyers_inputs import _idle, _is_out, _quotes, _ranks, _with_dropped, implied_points, redistribute
from prices import apply_td_prices  # noqa: E402


class FlyersInputTest(unittest.TestCase):
    def test_regulated_books_ignore_offshore_and_exchanges(self):
        self.assertEqual(book_key("DraftKings"), "draftkings")
        self.assertEqual(book_key("Draft Kings"), "draftkings")
        self.assertEqual(book_key("theScore Bet"), "espnbet")
        for name in ("Pinnacle", "Polymarket", "Bovada", "Kalshi", "Novig", "ProphetX", "Fliff", "BetOnline"):
            self.assertIsNone(book_key(name), name)

    def test_implied_points_follow_the_espn_home_line(self):
        self.assertAlmostEqual(implied_points(38.5, 6.5, "home"), 16.0)
        self.assertAlmostEqual(implied_points(38.5, 6.5, "away"), 22.5)

    def test_vacated_usage_goes_to_active_teammates(self):
        outs = [{"key": "gone", "name": "Gone WR", "pos": "WR", "targets": 8, "carries": 0, "rz": 0, "status": "Out"}]
        actives = [
            {"key": "wr2", "name": "Next", "pos": "WR", "targets": 4, "carries": 0, "rz": 0},
            {"key": "te", "name": "Tight", "pos": "TE", "targets": 4, "carries": 0, "rz": 0},
        ]
        deltas = redistribute(outs, actives)
        self.assertGreater(deltas["wr2"]["deltaTargetsPg"], deltas["te"]["deltaTargetsPg"])
        self.assertAlmostEqual(deltas["wr2"]["deltaTargetsPg"] + deltas["te"]["deltaTargetsPg"], 8)
        self.assertEqual(deltas["wr2"]["outPlayers"][0]["name"], "Gone WR")

    def test_an_idle_back_is_dropped_and_the_recent_back_is_rb1(self):
        def row(week, name, carries, targets=0, pos="RB"):
            return {"week": week, "pos": pos, "name": name, "carries": carries, "targets": targets, "passYds": 0}

        early = [row(week, "Emanuel Wilson", carries) for week, carries in ((1, 21), (2, 20), (3, 18))]
        late = [row(week, "Zach Charbonnet", carries) for week, carries in ((8, 6), (9, 16), (10, 20), (12, 15))]
        weeks = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12]
        self.assertTrue(_idle(early, weeks))
        self.assertFalse(_idle(late, weeks))
        members = [(("e", "SEA"), early), (("z", "SEA"), late)]
        ranks = _ranks([(key, series) for key, series in members if not _idle(series, weeks)], weeks)
        self.assertEqual(ranks, {"zach charbonnet": 1})

    def test_out_doubtful_ir_and_inactive_are_unavailable_and_questionable_stays(self):
        for state in ("Out", "Doubtful", "Inactive", "Injured Reserve", "IR", "PUP"):
            self.assertTrue(_is_out(state), state)
        self.assertFalse(_is_out("Questionable"))
        self.assertFalse(_is_out("Active"))
        self.assertFalse(_is_out("n/a"))

    def test_touchdown_drops_override_a_stale_questionable_tag(self):
        statuses = {("pat freiermuth", "PIT"): {"state": "questionable", "label": "Questionable"}}
        td = {"games": [{"dropped": [{"player": "Pat Freiermuth", "team": "PIT", "reason": "Out"}]}]}
        merged = _with_dropped(statuses, td)
        self.assertEqual(merged[("pat freiermuth", "PIT")]["label"], "Out")
        self.assertTrue(_is_out(merged[("pat freiermuth", "PIT")]["state"]))

    def test_quotes_record_the_saved_touchdown_file_and_original_asof(self):
        td = {
            "games": [{
                "key": "CAR@PIT",
                "priceSnapshot": {"asOf": "Dec 25, 9:57 PM ET"},
                "sides": [{"rows": [{"confident": {
                    "player": "Example Receiver",
                    "team": "CAR",
                    "prop": "Anytime TD",
                    "price": "+450",
                    "book": "DraftKings",
                    "espnId": "1",
                }}]}],
            }],
        }
        quotes = _quotes(td, {}, {}, 16)
        self.assertEqual(len(quotes), 1)
        self.assertEqual(quotes[0]["asOf"], "Dec 25, 9:57 PM ET")
        self.assertEqual(quotes[0]["sourceFile"], "td-riskscale-wk16.json")
        self.assertEqual(quotes[0]["sourceGame"], "CAR@PIT")

    def test_flyers_use_the_saved_supported_book_when_touchdowns_keep_novig(self):
        td = {
            "games": [{
                "key": "TEN@LV",
                "priceSnapshot": {"asOf": "Dec 27, 7:05 AM ET"},
                "sides": [{"rows": [{"confident": {
                    "player": "Tre Tucker",
                    "team": "LV",
                    "prop": "Anytime TD",
                    "price": "+262",
                    "book": "Novig",
                    "flyersPrice": "+255",
                    "flyersBook": "FanDuel",
                    "espnId": "1",
                    "asOf": "Dec 27, 7:05 AM ET",
                }}]}],
            }],
        }
        quotes = _quotes(td, {}, {}, 16)
        self.assertEqual(len(quotes), 1)
        self.assertEqual(quotes[0]["price"], 255)
        self.assertEqual(quotes[0]["book"], "FanDuel")
        self.assertEqual(quotes[0]["bookKey"], "fanduel")
        self.assertEqual(quotes[0]["asOf"], "Dec 27, 7:05 AM ET")

    def test_a_later_refresh_still_feeds_flyers_the_supported_book_price(self):
        markets = {
            "td": [{
                "player": "Tre Tucker",
                "point": 0.5,
                "over": {
                    "bestAmerican": 262,
                    "bestBook": "novig",
                    "quotes": [
                        {"book": "novig", "american": 262},
                        {"book": "williamhill_us", "american": 250},
                        {"book": "fanduel", "american": 255},
                    ],
                },
            }],
            "td2": [],
        }
        td = {
            "games": [{
                "key": "TEN@LV",
                "sides": [{"rows": [{"confident": {
                    "player": "Tre Tucker",
                    "team": "LV",
                    "prop": "Anytime TD",
                    "price": "+260",
                    "book": "DraftKings",
                    "espnId": "1",
                }}]}],
            }],
        }
        apply_td_prices(td["games"][0], markets, "Dec 27, 7:05 AM ET", "https://getoddy.com/example", refresh=True)
        pick = td["games"][0]["sides"][0]["rows"][0]["confident"]
        self.assertEqual(pick["book"], "Novig")
        quotes = _quotes(td, {}, {}, 16)
        self.assertEqual(len(quotes), 1)
        self.assertEqual(quotes[0]["price"], 255)
        self.assertEqual(quotes[0]["book"], "FanDuel")
        apply_td_prices(td["games"][0], markets, "Dec 27, 9:23 AM ET", "https://getoddy.com/example", refresh=True)
        quotes = _quotes(td, {}, {}, 16)
        self.assertEqual(quotes[0]["price"], 255)
        self.assertEqual(quotes[0]["book"], "FanDuel")
        self.assertEqual(quotes[0]["asOf"], "Dec 27, 9:23 AM ET")


if __name__ == "__main__":
    unittest.main()
