import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from flyers_books import book_key  # noqa: E402
from flyers_inputs import implied_points, redistribute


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


if __name__ == "__main__":
    unittest.main()
