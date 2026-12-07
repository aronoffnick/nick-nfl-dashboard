import json
import tempfile
import unittest
from pathlib import Path

from datetime import datetime, timezone

from team_odds import LIVE_URL, apply_saved_team_odds, close_odds, current_and_next, fill_parlay_moneylines, parse_board, same_odds, save_week


class TeamOddsTest(unittest.TestCase):
    def test_draft_kings_spelling_is_one_word(self):
        board = {"events": [{"competitions": [{
            "status": {"type": {"state": "pre"}},
            "competitors": [
                {"homeAway": "away", "team": {"abbreviation": "GB"}},
                {"homeAway": "home", "team": {"abbreviation": "NO"}},
            ],
            "odds": [{"spread": -3.5, "provider": {"displayName": "Draft Kings"},
                      "moneyline": {"away": {"close": {"odds": "-170"}}, "home": {"close": {"odds": "+150"}}},
                      "pointSpread": {"away": {"close": {"odds": "-110"}}, "home": {"close": {"odds": "-110"}}}}],
        }]}]}
        parsed = parse_board(board, 2026, 13, "Dec 5, 1:30 AM ET")
        self.assertEqual(parsed["games"]["GB-NO"]["book"], "DraftKings")
        self.assertEqual(parsed["games"]["GB-NO"]["moneyline"]["GB"]["book"], "DraftKings")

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

    def test_game_day_refresh_overwrites_moneyline_and_spread(self):
        game = {"market": None, "snapshot": {"game_asof": "Nov 27, 2:23 PM ET"}, "legs": [
            {"kind": "ml", "market": "ML", "team": "NE", "price": -136, "book": "DraftKings", "priced": True, "asof": "Nov 27, 2:23 PM ET"},
            {"kind": "spread", "market": "Spread", "team": "NE", "line": -2.5, "price": -110, "book": "DraftKings", "priced": True, "asof": "Nov 27, 2:23 PM ET"},
            {"kind": "prop", "market": "Rec yds", "team": "NE", "player": "Mack Hollins", "price": -113, "book": "Novig", "priced": True},
        ]}
        odds = {
            "away": "NE", "home": "LAC", "asOf": "Nov 29, 12:45 PM ET", "source": "ESPN scoreboard odds", "book": "DraftKings",
            "moneyline": {"NE": {"price": -178, "book": "DraftKings"}, "LAC": {"price": 150, "book": "DraftKings"}},
            "spread": {"homeLine": 3.0, "awayLine": -3.0, "NE": {"line": -3.0, "price": -118, "book": "DraftKings"}},
        }
        self.assertGreater(apply_saved_team_odds(game, odds, refresh=True), 0)
        self.assertEqual(game["legs"][0]["price"], -178)
        self.assertEqual(game["legs"][0]["asof"], "Nov 29, 12:45 PM ET")
        self.assertEqual(game["legs"][1]["price"], -118)
        self.assertEqual(game["legs"][1]["line"], -3.0)
        self.assertEqual(game["legs"][2]["price"], -113)
        self.assertEqual(game["snapshot"]["game_asof"], "Nov 29, 12:45 PM ET")
        self.assertEqual(game["market"]["moneyline"]["NE"]["price"], -178)
        self.assertIn("NE -3 -118 at DraftKings", game["market"]["spread"])

    def test_a_year_only_scoreboard_is_not_the_live_week(self):
        def get_json(url):
            self.assertEqual(url, LIVE_URL)
            self.assertNotIn("dates=", url)
            return {
                "week": {"number": 18},
                "leagues": [{"calendar": [{"value": "2", "entries": [
                    {"value": "12", "startDate": "2026-11-25T08:00Z", "endDate": "2026-12-02T07:59Z"},
                    {"value": "13", "startDate": "2026-12-02T08:00Z", "endDate": "2026-12-09T07:59Z"},
                    {"value": "18", "startDate": "2027-01-06T08:00Z", "endDate": "2027-01-13T07:59Z"},
                ]}]}],
            }
        moment = datetime(2026, 12, 1, 11, 38, tzinfo=timezone.utc)
        self.assertEqual(current_and_next(2026, get_json, today=moment), [12, 13])

    def test_an_empty_odds_board_is_not_written(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            board = {"events": [{"competitions": [{
                "status": {"type": {"state": "pre"}},
                "competitors": [
                    {"homeAway": "away", "team": {"abbreviation": "NYJ"}},
                    {"homeAway": "home", "team": {"abbreviation": "BUF"}},
                ],
            }]}]}
            snapshot = save_week(root, 2026, 18, "Dec 1, 6:38 AM ET", board=board)
            self.assertEqual(snapshot["games"], {})
            self.assertFalse((root / "dashboard" / "src" / "data" / "team-odds-wk18.json").exists())

    def test_refresh_updates_moneyline_and_spread_and_leaves_props(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            path = root / "dashboard" / "src" / "data" / "parlays-wk13.json"
            path.parent.mkdir(parents=True)
            path.write_text(json.dumps({"games": {"KC-LAR": {"legs": [
                {"kind": "ml", "market": "ML", "team": "LAR", "price": -136, "book": "DraftKings", "priced": True, "line": None, "asof": "Nov 27, 2:23 PM ET"},
                {"kind": "spread", "market": "Spread", "team": "LAR", "line": -1.5, "price": -110, "book": "DraftKings", "priced": True},
                {"kind": "prop", "market": "Rec yds", "team": "LAR", "player": "Puka Nacua", "price": -113, "book": "Novig", "priced": True, "line": 80.5},
            ], "market": None, "snapshot": {}}}}))
            board = {"events": [{"competitions": [{
                "status": {"type": {"state": "pre"}},
                "competitors": [
                    {"homeAway": "away", "team": {"abbreviation": "KC"}},
                    {"homeAway": "home", "team": {"abbreviation": "LAR"}},
                ],
                "odds": [{"spread": 2.5, "provider": {"displayName": "DraftKings"},
                          "moneyline": {"away": {"close": {"odds": "-130"}}, "home": {"close": {"odds": "+110"}}},
                          "pointSpread": {"away": {"close": {"odds": "-106"}}, "home": {"close": {"odds": "-113"}}}}],
            }]}]}
            save_week(root, 2026, 13, "Dec 1, 2:30 PM ET", board=board, refresh=True)
            saved = json.loads(path.read_text())["games"]["KC-LAR"]
            by_kind = {leg["kind"]: leg for leg in saved["legs"]}
            self.assertEqual(by_kind["ml"]["price"], 110)
            self.assertEqual(by_kind["ml"]["line"], None)
            self.assertEqual(by_kind["spread"]["line"], 2.5)
            self.assertEqual(by_kind["spread"]["price"], -113)
            self.assertEqual(by_kind["prop"]["price"], -113)
            self.assertEqual(by_kind["prop"]["line"], 80.5)
            self.assertIn("LAR", saved["market"]["spread"])

    def test_game_day_refresh_keeps_pre_kickoff_odds_for_started_games(self):
        def quote(home_line, away, home, as_of):
            return {
                "away": away, "home": home, "status": "pre", "source": "ESPN scoreboard odds",
                "book": "DraftKings", "asOf": as_of,
                "moneyline": {
                    away: {"price": -180, "book": "DraftKings"},
                    home: {"price": 150, "book": "DraftKings"},
                },
                "spread": {
                    "homeLine": home_line, "awayLine": -home_line,
                    away: {"line": -home_line, "price": -110, "book": "DraftKings"},
                    home: {"line": home_line, "price": -110, "book": "DraftKings"},
                },
            }

        def event(away, home, state, spread):
            return {"competitions": [{
                "status": {"type": {"state": state}},
                "competitors": [
                    {"homeAway": "away", "team": {"abbreviation": away}},
                    {"homeAway": "home", "team": {"abbreviation": home}},
                ],
                "odds": [{"spread": spread, "provider": {"displayName": "DraftKings"},
                          "moneyline": {"away": {"close": {"odds": "-200"}}, "home": {"close": {"odds": "+170"}}},
                          "pointSpread": {"away": {"close": {"odds": "-108"}}, "home": {"close": {"odds": "-112"}}}}],
            }]}

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            path = root / "dashboard" / "src" / "data" / "team-odds-wk13.json"
            path.parent.mkdir(parents=True)
            prior = "Dec 6, 11:40 AM ET"
            path.write_text(json.dumps({
                "season": 2026, "week": 13, "source": "ESPN scoreboard odds", "asOf": prior,
                "games": {
                    "CIN-CLE": quote(7.0, "CIN", "CLE", prior),
                    "WAS-TEN": quote(3.5, "WAS", "TEN", prior),
                    "MIA-DEN": quote(-16.0, "MIA", "DEN", prior),
                    "GB-NO": quote(6.5, "GB", "NO", prior),
                },
            }))
            board = {"events": [
                event("CIN", "CLE", "in", -3.0),
                event("WSH", "TEN", "post", 1.0),
                event("MIA", "DEN", "pre", -16.5),
            ]}
            save_week(root, 2026, 13, "Dec 6, 2:10 PM ET", board=board)
            saved = json.loads(path.read_text())
            self.assertEqual(saved["asOf"], "Dec 6, 2:10 PM ET")
            self.assertEqual(list(saved["games"]), ["CIN-CLE", "WAS-TEN", "MIA-DEN"])
            bengals = saved["games"]["CIN-CLE"]
            self.assertEqual(bengals["asOf"], prior)
            self.assertEqual(bengals["spread"]["homeLine"], 7.0)
            self.assertEqual(bengals["spread"]["awayLine"], -7.0)
            self.assertEqual(bengals["spread"]["CIN"]["line"], -7.0)
            washington = saved["games"]["WAS-TEN"]
            self.assertEqual(washington["asOf"], prior)
            self.assertEqual(washington["spread"]["homeLine"], 3.5)
            dolphins = saved["games"]["MIA-DEN"]
            self.assertEqual(dolphins["asOf"], "Dec 6, 2:10 PM ET")
            self.assertEqual(dolphins["spread"]["homeLine"], -16.5)
            self.assertNotIn("GB-NO", saved["games"])

            untouched = path.read_text()
            save_week(root, 2026, 13, "Dec 6, 2:11 PM ET", board={"events": [
                event("CIN", "CLE", "in", -3.0),
                event("WSH", "TEN", "post", 1.0),
                event("MIA", "DEN", "pre", -16.5),
            ]})
            self.assertEqual(path.read_text(), untouched)

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            path = root / "dashboard" / "src" / "data" / "team-odds-wk13.json"
            snapshot = save_week(root, 2026, 13, "Dec 6, 2:10 PM ET", board={"events": [
                event("CIN", "CLE", "post", 7.0),
            ]})
            self.assertEqual(snapshot["games"], {})
            self.assertFalse(path.exists())


if __name__ == "__main__":
    unittest.main()
