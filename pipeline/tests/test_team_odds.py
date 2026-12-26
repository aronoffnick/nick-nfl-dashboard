import json
import tempfile
import unittest
from pathlib import Path

from datetime import datetime, timezone

from team_odds import (
    LIVE_URL, PRICED_PARLAY_DISCLAIMER, apply_saved_team_odds, close_odds, current_and_next,
    fill_missing_started_spreads, fill_parlay_moneylines, parse_board, same_odds, save_week,
    sync_market_implied_points,
)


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

    def test_a_weekly_fill_replaces_a_stale_moneyline_from_the_team_odds_snapshot(self):
        # prices.py leaves moneyline legs alone. The weekly team-odds fill used
        # to do the same once a DraftKings price was saved, so the snapshot
        # could move and the leg stayed on the old clock.
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            path = root / "dashboard" / "src" / "data" / "parlays-wk14.json"
            path.parent.mkdir(parents=True)
            path.write_text(json.dumps({
                "disclaimer": "Model estimates. No sportsbook prices were available, so every price is blank. Entertainment, not advice.",
                "method": "Same-game parlays use the correlation table. Prices are blank.",
                "games": {"MIN-NE": {"legs": [
                    {"kind": "ml", "market": "ML", "team": "MIN", "price": -294, "book": "Draft Kings", "priced": True, "asof": "Dec 3, 6:38 AM ET", "oppositePrice": 240},
                    {"kind": "ml", "market": "ML", "team": "NE", "price": 240, "book": "Draft Kings", "priced": True, "asof": "Dec 3, 6:38 AM ET", "oppositePrice": -294},
                    {"kind": "prop", "market": "Rush yds", "team": "NE", "player": "Rhamondre Stevenson", "price": -114, "book": "betparx", "priced": True, "asof": "Dec 8, 8:25 AM ET"},
                ], "market": None, "snapshot": {"props_asof": "Dec 8, 8:25 AM ET", "game_asof": "Dec 8, 8:25 AM ET"}}},
            }))
            snapshot = {"games": {"MIN-NE": {
                "asOf": "Dec 8, 8:55 AM ET", "source": "ESPN scoreboard odds", "book": "DraftKings",
                "away": "MIN", "home": "NE",
                "moneyline": {"MIN": {"price": -237, "book": "DraftKings"}, "NE": {"price": 197, "book": "DraftKings"}},
            }}}
            self.assertGreater(fill_parlay_moneylines(root, 14, snapshot), 0)
            saved = json.loads(path.read_text())
            by_team = {leg["team"]: leg for leg in saved["games"]["MIN-NE"]["legs"] if leg["kind"] == "ml"}
            self.assertEqual(by_team["MIN"]["price"], -237)
            self.assertEqual(by_team["MIN"]["asof"], "Dec 8, 8:55 AM ET")
            self.assertEqual(by_team["NE"]["price"], 197)
            self.assertEqual(by_team["NE"]["oppositePrice"], -237)
            prop = next(leg for leg in saved["games"]["MIN-NE"]["legs"] if leg["kind"] == "prop")
            self.assertEqual(prop["price"], -114)
            self.assertEqual(prop["asof"], "Dec 8, 8:25 AM ET")
            self.assertEqual(saved["disclaimer"], PRICED_PARLAY_DISCLAIMER)
            self.assertNotIn("every price is blank", saved["disclaimer"])
            self.assertTrue(saved["method"].endswith("Prices stay blank until a saved snapshot is merged in."))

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

    def test_a_moved_total_updates_implied_points_on_later_games(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            data = root / "dashboard" / "src" / "data"
            data.mkdir(parents=True)
            odds = {"games": {
                "KC-CIN": {
                    "away": "KC", "home": "CIN",
                    "total": {"line": 47.5},
                    "spread": {"homeLine": 2.5},
                },
                "MIN-NE": {
                    "away": "MIN", "home": "NE",
                    "spread": {"homeLine": 4.5},
                },
                "ATL-CLE": {
                    "away": "ATL", "home": "CLE",
                    "total": {"line": 35.5},
                    "spread": {"homeLine": 3.0},
                },
            }}
            (data / "td-riskscale-wk14.json").write_text(json.dumps({"games": [
                {"key": "KC@CIN", "sides": [
                    {"offense": "KC", "impliedTeamPoints": 24.5, "impliedPointsSource": "market"},
                    {"offense": "CIN", "impliedTeamPoints": 22.0, "impliedPointsSource": "market"},
                ]},
                {"key": "MIN@NE", "sides": [
                    {"offense": "MIN", "impliedTeamPoints": 22.0, "impliedPointsSource": "market"},
                    {"offense": "NE", "impliedTeamPoints": 17.5, "impliedPointsSource": "market"},
                ]},
            ]}))
            (data / "parlays-wk14.json").write_text(json.dumps({"games": {
                "KC-CIN": {
                    "dashboard": {"awayPoints": 24.5, "homePoints": 22.0, "margin": 3.1},
                    "legs": [
                        {"kind": "ml", "market": "ML", "team": "KC", "center": 24.5, "center_kind": "implied points"},
                        {"kind": "ml", "market": "ML", "team": "CIN", "center": 22.0, "center_kind": "implied points"},
                        {"kind": "prop", "market": "Rec yds", "team": "KC", "player": "Rashee Rice", "line": 70.5, "center": 70.5},
                    ],
                },
                "ATL-CLE": {
                    "dashboard": {"awayPoints": 19.25, "homePoints": 16.25},
                    "legs": [
                        {"kind": "ml", "market": "ML", "team": "ATL", "center": 19.2, "center_kind": "implied points"},
                        {"kind": "ml", "market": "ML", "team": "CLE", "center": 16.2, "center_kind": "implied points"},
                    ],
                },
            }}))
            (data / "breakout-wk14.json").write_text(json.dumps({
                "players": [
                    {"name": "Kenneth Walker III", "team": "KC", "opponent": "CIN", "implied": 24.5, "score": 4},
                    {"name": "Chase Brown", "team": "CIN", "opponent": "KC", "implied": 22.0, "score": 3},
                ],
                "candidates": [
                    {"name": "Kenneth Walker III", "team": "KC", "opponent": "CIN", "implied": 24.5, "score": 4},
                ],
                "unvalidated": [
                    {"name": "Rashee Rice", "team": "KC", "opponent": "CIN", "points": 1, "flags": ["implied total"]},
                ],
            }))
            self.assertEqual(sync_market_implied_points(root, 14, odds), 1)
            td = json.loads((data / "td-riskscale-wk14.json").read_text())
            chiefs = {side["offense"]: side for side in td["games"][0]["sides"]}
            self.assertEqual(chiefs["KC"]["impliedTeamPoints"], 25.0)
            self.assertEqual(chiefs["CIN"]["impliedTeamPoints"], 22.5)
            self.assertEqual(chiefs["KC"]["impliedPointsSource"], "market")
            vikings = {side["offense"]: side["impliedTeamPoints"] for side in td["games"][1]["sides"]}
            self.assertEqual(vikings, {"MIN": 22.0, "NE": 17.5})
            parlay = json.loads((data / "parlays-wk14.json").read_text())["games"]["KC-CIN"]
            self.assertEqual(parlay["dashboard"]["awayPoints"], 25.0)
            self.assertEqual(parlay["dashboard"]["homePoints"], 22.5)
            self.assertEqual(parlay["dashboard"]["margin"], 3.1)
            self.assertEqual(parlay["legs"][0]["center"], 25.0)
            self.assertEqual(parlay["legs"][1]["center"], 22.5)
            self.assertEqual(parlay["legs"][2]["center"], 70.5)
            falcons = json.loads((data / "parlays-wk14.json").read_text())["games"]["ATL-CLE"]
            self.assertEqual(falcons["dashboard"]["awayPoints"], 19.25)
            self.assertEqual(falcons["legs"][0]["center"], 19.2)
            self.assertEqual(falcons["legs"][1]["center"], 16.2)
            breakout = json.loads((data / "breakout-wk14.json").read_text())
            self.assertEqual(breakout["players"][0]["implied"], 25.0)
            self.assertEqual(breakout["players"][1]["implied"], 22.5)
            self.assertEqual(breakout["candidates"][0]["implied"], 25.0)
            self.assertEqual(breakout["unvalidated"][0]["flags"], ["implied total"])
            self.assertNotIn("implied", breakout["unvalidated"][0])
            saved = (data / "td-riskscale-wk14.json").read_text()
            self.assertEqual(sync_market_implied_points(root, 14, odds), 0)
            self.assertEqual((data / "td-riskscale-wk14.json").read_text(), saved)

    def test_saving_odds_stamps_implied_points(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            path = root / "dashboard" / "src" / "data" / "parlays-wk14.json"
            path.parent.mkdir(parents=True)
            path.write_text(json.dumps({"games": {"KC-CIN": {
                "dashboard": {"awayPoints": 24.5, "homePoints": 22.0},
                "legs": [],
            }}}))
            board = {"events": [{"competitions": [{
                "status": {"type": {"state": "pre"}},
                "competitors": [
                    {"homeAway": "away", "team": {"abbreviation": "KC"}},
                    {"homeAway": "home", "team": {"abbreviation": "CIN"}},
                ],
                "odds": [{
                    "spread": 2.5,
                    "overUnder": 47.5,
                    "provider": {"displayName": "DraftKings"},
                    "moneyline": {"away": {"close": {"odds": "-130"}}, "home": {"close": {"odds": "+110"}}},
                    "pointSpread": {"away": {"close": {"odds": "-110"}}, "home": {"close": {"odds": "-110"}}},
                }],
            }]}]}
            save_week(root, 2026, 14, "Dec 10, 11:21 PM ET", board=board)
            saved = json.loads(path.read_text())["games"]["KC-CIN"]
            self.assertEqual(saved["dashboard"]["awayPoints"], 25.0)
            self.assertEqual(saved["dashboard"]["homePoints"], 22.5)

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
            self.assertEqual(bengals["closingSpread"]["homeLine"], 7.0)
            self.assertTrue(bengals["closingSpread"]["locked"])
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

    def test_started_game_keeps_closing_spread_when_refresh_is_blank(self):
        prior = {
            "away": "SEA", "home": "BUF", "status": "pre", "spread": {"homeLine": -3.5, "awayLine": 3.5},
        }
        snapshot = {"games": {}}
        board = {"events": [{"id": "1", "competitions": [{
            "status": {"type": {"state": "in"}},
            "competitors": [
                {"homeAway": "away", "team": {"abbreviation": "SEA"}},
                {"homeAway": "home", "team": {"abbreviation": "BUF"}},
            ],
        }]}]}
        kept = fill_missing_started_spreads(
            {"games": {"SEA-BUF": prior}},
            board,
            "Dec 25, 1:00 PM ET",
            get_summary=lambda event_id: {"pickcenter": [{"spread": -10.5, "details": "BUF -10.5"}]},
        )
        self.assertEqual(kept["games"]["SEA-BUF"]["spread"]["homeLine"], -3.5)
        self.assertEqual(kept["games"]["SEA-BUF"]["closingSpread"]["homeLine"], -3.5)

        filled = fill_missing_started_spreads(
            snapshot,
            board,
            "Dec 25, 1:00 PM ET",
            get_summary=lambda event_id: {"pickcenter": [{
                "spread": -3.5,
                "provider": {"name": "DraftKings"},
                "pointSpread": {"away": {"close": {"odds": "-110"}}, "home": {"close": {"odds": "-110"}}},
            }]},
        )
        self.assertEqual(filled["games"]["SEA-BUF"]["closingSpread"]["homeLine"], -3.5)


if __name__ == "__main__":
    unittest.main()
