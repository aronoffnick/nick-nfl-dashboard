import json
import tempfile
import unittest
from pathlib import Path

from team_odds import close_odds, fill_parlay_moneylines, parse_board, same_odds


class TeamOddsTest(unittest.TestCase):
    def test_close_odds_and_unstarted_games_only(self):
        self.assertEqual(close_odds({"away": {"close": {"odds": "-110"}}}, "away"), -110)
        self.assertIsNone(close_odds({}, "home"))
        board = {"events": [
            {"competitions": [{
                "status": {"type": {"state": "post"}},
                "competitors": [
                    {"homeAway": "away", "team": {"abbreviation": "GB"}},
                    {"homeAway": "home", "team": {"abbreviation": "LAR"}},
                ],
                "odds": [{"spread": -3.5, "provider": {"displayName": "DraftKings"},
                          "moneyline": {"away": {"close": {"odds": "+150"}}, "home": {"close": {"odds": "-170"}}},
                          "pointSpread": {"away": {"close": {"odds": "-110"}}, "home": {"close": {"odds": "-110"}}}}],
            }]},
            {"competitions": [{
                "status": {"type": {"state": "pre"}},
                "competitors": [
                    {"homeAway": "away", "team": {"abbreviation": "WSH"}},
                    {"homeAway": "home", "team": {"abbreviation": "ARI"}},
                ],
                "odds": [{"spread": 2.5, "provider": {"displayName": "DraftKings"},
                          "moneyline": {"away": {"close": {"odds": "+120"}}, "home": {"close": {"odds": "-140"}}},
                          "pointSpread": {"away": {"close": {"odds": "-105"}}, "home": {"close": {"odds": "-115"}}}}],
            }]},
        ]}
        parsed = parse_board(board, 2026, 12, "Nov 27, 2:00 PM ET")
        self.assertEqual(list(parsed["games"]), ["WAS-ARI"])
        game = parsed["games"]["WAS-ARI"]
        self.assertEqual(game["moneyline"]["WAS"]["price"], 120)
        self.assertEqual(game["spread"]["homeLine"], 2.5)
        self.assertEqual(game["spread"]["ARI"]["line"], 2.5)
        self.assertEqual(game["source"], "ESPN scoreboard odds")

    def test_the_same_lines_ignore_the_fetch_time(self):
        left = {"season": 2026, "week": 12, "source": "ESPN scoreboard odds", "asOf": "Nov 29, 1:00 PM ET",
                "games": {"BUF-MIA": {"asOf": "Nov 29, 1:00 PM ET", "moneyline": {"BUF": {"price": 100}}}}}
        right = {"season": 2026, "week": 12, "source": "ESPN scoreboard odds", "asOf": "Nov 29, 1:30 PM ET",
                 "games": {"BUF-MIA": {"asOf": "Nov 29, 1:30 PM ET", "moneyline": {"BUF": {"price": 100}}}}}
        self.assertTrue(same_odds(left, right))
        right["games"]["BUF-MIA"]["moneyline"]["BUF"]["price"] = 110
        self.assertFalse(same_odds(left, right))

    def test_an_espn_moneyline_already_saved_is_left_alone(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            path = root / "dashboard" / "src" / "data" / "parlays-wk12.json"
            path.parent.mkdir(parents=True)
            payload = {"games": {"WAS-ARI": {"legs": [
                {"market": "ML", "team": "WAS", "price": 120, "book": "DraftKings", "priced": True, "asof": "old"},
            ]}}}
            path.write_text(json.dumps(payload))
            snapshot = {"games": {"WAS-ARI": {
                "asOf": "new", "source": "ESPN scoreboard odds",
                "moneyline": {"WAS": {"price": 120, "book": "DraftKings"}},
            }}}
            self.assertEqual(fill_parlay_moneylines(root, 12, snapshot), 0)
            saved = json.loads(path.read_text())
            self.assertEqual(saved["games"]["WAS-ARI"]["legs"][0]["asof"], "old")


if __name__ == "__main__":
    unittest.main()
