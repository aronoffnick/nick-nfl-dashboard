import json
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from nflboard.availability import (  # noqa: E402
    fetch_availability,
    parse_active_roster,
    parse_injuries,
    roster_reason,
    unavailable_reason,
)
from nflboard.gameday import carry_touchdown_prices, merge_parlays, merge_touchdowns, schedule_on  # noqa: E402
from nflboard.logic import build_week  # noqa: E402
from nflboard.store import write_bundle  # noqa: E402
from prices import kickoff_on  # noqa: E402
from tests.test_logic import _game, _row, frames  # noqa: E402


def _echo():
    stats, schedule = frames()
    extra = [
        _row("p3", "Echo Back", "RB", "BUF", "MIA", week, carries=8, rush_yds=30, rush_td=td, targets=1, rec=1, rec_yds=5)
        for week, td in ((1, 0), (2, 0), (3, 1), (4, 0))
    ]
    return pd.concat([stats, pd.DataFrame(extra)], ignore_index=True), schedule


class GameDayTest(unittest.TestCase):
    def test_out_and_inactive_are_unavailable_and_questionable_is_not(self):
        self.assertEqual(unavailable_reason("Out", "OUT"), "Out")
        self.assertEqual(unavailable_reason("Out", "INACTIVE"), "Inactive")
        self.assertEqual(unavailable_reason("Injured Reserve", "IR"), "Injured Reserve")
        self.assertIsNone(unavailable_reason("Questionable", "QUESTIONABLE"))
        self.assertEqual(unavailable_reason("Doubtful", "DOUBTFUL"), "Doubtful")
        self.assertIsNone(unavailable_reason("Active", None))
        parsed = parse_injuries({"injuries": [
            {"displayName": "Washington Commanders", "injuries": [
                {"status": "Out", "athlete": {"displayName": "Jayden Daniels"}, "details": {"fantasyStatus": {"abbreviation": "OUT"}}},
                {"status": "Questionable", "athlete": {"displayName": "Terry McLaurin"}, "details": {"fantasyStatus": {"abbreviation": "QUESTIONABLE"}}},
                {"status": "Injured Reserve", "athlete": {"displayName": "Austin Ekeler"}, "details": {"fantasyStatus": {"abbreviation": "IR"}}},
            ]},
            {"team": {"abbreviation": "WSH", "displayName": "Washington Commanders"}, "injuries": [
                {"status": "Out", "athlete": {"displayName": "Zach Wilson"}, "details": {"fantasyStatus": {"abbreviation": "INACTIVE"}}},
            ]},
        ]})
        self.assertEqual(parsed["WAS"]["jayden daniels"], "Out")
        self.assertEqual(parsed["WAS"]["austin ekeler"], "Injured Reserve")
        self.assertEqual(parsed["WAS"]["zach wilson"], "Inactive")
        self.assertNotIn("terry mclaurin", parsed["WAS"])

    def test_today_game_reports_are_added_to_the_league_list(self):
        def get_json(url):
            if url.endswith("/injuries"):
                return {"injuries": [{"displayName": "Buffalo Bills", "injuries": [
                    {"status": "Out", "athlete": {"displayName": "Alpha Back"}, "details": {"fantasyStatus": {"abbreviation": "OUT"}}},
                ]}]}
            if "scoreboard" in url:
                self.assertIn("20261129", url)
                return {"events": [{"id": "99"}]}
            if "summary" in url:
                return {"injuries": [{"team": {"abbreviation": "BUF"}, "injuries": [
                    {"status": "Out", "athlete": {"displayName": "Beta Wide"}, "details": {"fantasyStatus": {"abbreviation": "INACTIVE"}}},
                ]}]}
            raise AssertionError(url)

        found = fetch_availability(date(2026, 11, 29), get_json)
        self.assertEqual(found["BUF"]["alpha back"], "Out")
        self.assertEqual(found["BUF"]["beta wide"], "Inactive")

    def test_day_to_day_in_the_ir_group_is_not_forced_out(self):
        self.assertIsNone(roster_reason({"status": {"name": "Day-To-Day"}, "injuries": [{"status": "Questionable"}]}, "injuredReserveOrOut"))
        self.assertIsNone(roster_reason({"status": {"name": "Day-To-Day"}, "injuries": []}, "injuredReserveOrOut"))
        self.assertIsNone(roster_reason({"status": {"name": "Questionable"}, "injuries": []}, "offense"))
        self.assertEqual(roster_reason({"status": {"name": "Day-To-Day"}, "injuries": [{"status": "Injured Reserve"}]}, "injuredReserveOrOut"), "Injured Reserve")
        self.assertEqual(
            roster_reason(
                {"status": {"name": "Day-To-Day"}, "injuries": [{"status": "Injured Reserve", "date": "2026-12-02T21:06Z"}]},
                "injuredReserveOrOut",
            ),
            "Injured Reserve",
        )
        self.assertEqual(roster_reason({"status": {"name": "Out"}, "injuries": []}, "offense"), "Out")
        self.assertEqual(roster_reason({"status": {"name": "Doubtful"}, "injuries": []}, "offense"), "Doubtful")
        self.assertEqual(roster_reason({"status": {"name": ""}, "injuries": []}, "injuredReserveOrOut"), "Injured Reserve")
        self.assertIsNone(roster_reason({"status": {"name": "Day-To-Day"}, "injuries": [{"status": "Questionable"}]}, "injuredReserveOrOut", long_term=True))
        self.assertEqual(roster_reason({"status": {"name": "Day-To-Day"}, "injuries": [{"status": "Injured Reserve"}]}, "injuredReserveOrOut", long_term=True), "Injured Reserve")
        active = parse_active_roster({
            "team": {"abbreviation": "CHI"},
            "athletes": [
                {"position": "offense", "items": [{"id": "1", "displayName": "Caleb Williams", "status": {"name": "Active"}}]},
                {"position": "practiceSquad", "items": [{"id": "2", "displayName": "Dameon Pierce", "status": {"name": "Practice Squad"}}]},
                {"position": "injuredReserveOrOut", "items": [
                    {"id": "3", "displayName": "Pat Bryant", "status": {"name": "Day-To-Day"}},
                    {"id": "4", "displayName": "Davis Allen", "status": {"name": "Day-To-Day"}, "injuries": [{"status": "Injured Reserve"}]},
                ]},
            ],
        })
        self.assertIn("caleb williams", active["CHI"])
        self.assertIn("pat bryant", active["CHI"])
        self.assertNotIn("dameon pierce", active["CHI"])
        self.assertNotIn("davis allen", active["CHI"])

    def test_roster_ir_is_unavailable_when_the_injury_report_omits_it(self):
        self.assertEqual(unavailable_reason("Physically Unable to Perform"), "Injured Reserve")
        self.assertEqual(unavailable_reason("Reserve/NFI"), "Injured Reserve")
        self.assertEqual(unavailable_reason("Suspended"), "Inactive")
        self.assertEqual(unavailable_reason("SUSP"), "Inactive")
        self.assertEqual(unavailable_reason("Exempt"), "Out")
        self.assertEqual(unavailable_reason("Commissioner's Exempt List"), "Out")
        self.assertEqual(unavailable_reason("Out", "RESERVE-CEL"), "Out")
        self.assertEqual(unavailable_reason("News", "RESERVE-CEL"), "Out")
        self.assertIsNone(unavailable_reason("Questionable"))
        self.assertIsNone(unavailable_reason("News"))
        rosters = {
            "28": {"team": {"abbreviation": "WSH", "id": "28"}, "athletes": [
                {"position": "injuredReserveOrOut", "items": [
                    {"displayName": "Terry McLaurin", "status": {"name": "Injured Reserve"}},
                ]},
                {"position": "offense", "items": [
                    {"displayName": "Jayden Daniels", "status": {"name": "Active"}},
                ]},
            ]},
            "22": {"team": {"abbreviation": "ARI", "id": "22"}, "athletes": [
                {"position": "injuredReserveOrOut", "items": [
                    {"displayName": "Michael Wilson", "status": {"name": "Injured Reserve"}},
                    {"displayName": "Kendrick Bourne", "status": {"name": "Physically Unable to Perform"}},
                    {"displayName": "Jalen Brooks", "status": {"name": "Reserve/NFI"}},
                ]},
                {"position": "offense", "items": [
                    {"displayName": "Marvin Harrison Jr.", "status": {"name": "Questionable"}},
                ]},
            ]},
            "17": {"team": {"abbreviation": "NE", "id": "17"}, "athletes": [
                {"position": "injuredReserveOrOut", "items": [
                    {"displayName": "TreVeyon Henderson", "status": {"name": "Injured Reserve"}},
                ]},
            ]},
            "24": {"team": {"abbreviation": "LAC", "id": "24"}, "athletes": [
                {"position": "suspended", "items": [
                    {"displayName": "Suspended Back", "status": {"name": ""}},
                ]},
            ]},
        }

        def get_json(url):
            if url.endswith("/injuries"):
                return {"injuries": [{"id": "28", "displayName": "Washington Commanders", "injuries": []}]}
            if "scoreboard" in url:
                return {"events": [{"id": "1", "competitions": [{"competitors": [
                    {"team": {"id": "28"}}, {"team": {"id": "22"}},
                    {"team": {"id": "17"}}, {"team": {"id": "24"}},
                ]}]}]}
            if url.endswith("/roster"):
                return rosters[url.split("/")[-2]]
            if url.endswith("/depthcharts"):
                if url.split("/")[-2] != "22":
                    return {"team": {"abbreviation": "ARI"}, "depthchart": []}
                return {"team": {"abbreviation": "ARI"}, "depthchart": [{"positions": {"wr2": {"athletes": [
                    {"displayName": "Jalen Brooks", "injuries": [{"status": "Injured Reserve", "type": {"description": "Injured Reserve"}}]},
                ]}}}]}
            if "summary" in url:
                return {"injuries": []}
            raise AssertionError(url)

        found = fetch_availability(date(2026, 11, 29), get_json)
        self.assertEqual(found["WAS"]["terry mclaurin"], "Injured Reserve")
        self.assertEqual(found["ARI"]["michael wilson"], "Injured Reserve")
        self.assertEqual(found["ARI"]["kendrick bourne"], "Injured Reserve")
        self.assertEqual(found["ARI"]["jalen brooks"], "Injured Reserve")
        self.assertEqual(found["NE"]["treveyon henderson"], "Injured Reserve")
        self.assertEqual(found["LAC"]["suspended back"], "Inactive")
        self.assertNotIn("jayden daniels", found["WAS"])
        self.assertNotIn("marvin harrison", found["ARI"])
        self.assertEqual(found.questionable["ARI"]["marvin harrison"], "Questionable")

    def test_weekly_availability_keeps_roster_ir_and_skips_a_weekly_out(self):
        def get_json(url):
            if url.endswith("/injuries"):
                return {"injuries": [{"id": "2", "displayName": "Buffalo Bills", "injuries": [
                    {"status": "Out", "athlete": {"displayName": "Alpha Back", "id": "111"}, "details": {"fantasyStatus": {"abbreviation": "OUT"}}},
                    {"status": "Questionable", "athlete": {"displayName": "Beta Wide"}, "details": {"fantasyStatus": {"abbreviation": "QUESTIONABLE"}}},
                ]}]}
            if "scoreboard" in url:
                return {"events": [{"id": "1", "competitions": [{"competitors": [{"team": {"id": "2"}}]}]}]}
            if url.endswith("/roster"):
                return {"team": {"abbreviation": "BUF"}, "athletes": [
                    {"position": "injuredReserveOrOut", "items": [
                        {"displayName": "Josh Palmer", "id": "4242433", "status": {"name": "Injured Reserve"}},
                    ]},
                    {"position": "offense", "items": [
                        {"displayName": "Alpha Back", "status": {"name": "Out"}},
                    ]},
                ]}
            if url.endswith("/depthcharts"):
                return {"team": {"abbreviation": "BUF"}, "depthchart": []}
            if "summary" in url:
                return {"injuries": []}
            raise AssertionError(url)

        found = fetch_availability(date(2026, 12, 1), get_json, long_term=True)
        self.assertEqual(found["BUF"]["josh palmer"], "Injured Reserve")
        self.assertEqual(found["BUF"]["4242433"], "Injured Reserve")
        self.assertNotIn("alpha back", found["BUF"])
        self.assertEqual(found.questionable, {})

    def test_a_failed_roster_fetch_keeps_the_injury_report(self):
        def get_json(url):
            if url.endswith("/injuries"):
                return {"injuries": [{"id": "2", "displayName": "Buffalo Bills", "injuries": [
                    {"status": "Out", "athlete": {"displayName": "Alpha Back"}, "details": {"fantasyStatus": {"abbreviation": "OUT"}}},
                ]}]}
            if "scoreboard" in url:
                return {"events": []}
            if url.endswith("/roster"):
                raise OSError("403")
            if "summary" in url:
                return {"injuries": []}
            raise AssertionError(url)

        found = fetch_availability(date(2026, 11, 29), get_json)
        self.assertEqual(found["BUF"]["alpha back"], "Out")

    def test_an_out_player_is_dropped_and_the_next_back_replaces_him(self):
        stats, schedule = _echo()
        base = build_week(stats, schedule, None, 2026, 5, {})
        offense = next(side for side in base["td"]["games"][0]["sides"] if side["offense"] == "BUF")
        self.assertEqual(next(row for row in offense["rows"] if row["position"] == "RB")["confident"]["player"], "Alpha Back")

        built = build_week(stats, schedule, None, 2026, 5, {}, unavailable={"BUF": {"alpha back": "Out"}})
        game = built["td"]["games"][0]
        names = [
            pick["player"]
            for side in game["sides"]
            for row in side["rows"]
            for pick in [row.get("confident"), row.get("relativelySafe"), *(row.get("upside") or [])]
            if pick
        ]
        self.assertNotIn("Alpha Back", names)
        offense = next(side for side in game["sides"] if side["offense"] == "BUF")
        self.assertEqual(next(row for row in offense["rows"] if row["position"] == "RB")["confident"]["player"], "Echo Back")
        legs = [leg["player"] for leg in built["parlays"]["games"]["BUF-MIA"]["legs"]]
        self.assertNotIn("Alpha Back", legs)
        self.assertIn("Echo Back", legs)
        self.assertEqual(game["dropped"], [{"player": "Alpha Back", "team": "BUF", "reason": "Out"}])
        self.assertNotIn("dropped", base["td"]["games"][0])

    def test_only_the_requested_game_is_rebuilt(self):
        stats, schedule = frames()
        schedule = pd.concat([schedule, pd.DataFrame([_game(5, "NYJ", "NE", None, None)])], ignore_index=True)
        bundle = build_week(stats, schedule, None, 2026, 5, {}, only_keys={"BUF@MIA"})
        self.assertEqual(bundle["slate"], ["BUF@MIA"])

    def test_a_saved_price_follows_the_player_and_the_other_game_stays(self):
        existing = {"season": 2026, "week": 12, "games": [
            {
                "key": "BUF@MIA",
                "kickoffUtc": "2026-11-29T18:00Z",
                "priceSnapshot": {"asOf": "Nov 29, 9:00 AM ET", "playersPriced": 1},
                "sides": [{"rows": [{
                    "confident": {"player": "Alpha Back", "prop": "Anytime TD", "price": "-120", "book": "DraftKings", "status": "Questionable"},
                    "relativelySafe": None,
                    "upside": [],
                }]}],
            },
            {
                "key": "NYJ@NE",
                "kickoffUtc": "2026-11-30T01:15Z",
                "sides": [{"rows": [{
                    "confident": {"player": "Stay Put", "prop": "Anytime TD", "price": "+150", "book": "FanDuel"},
                    "relativelySafe": None,
                    "upside": [],
                }]}],
            },
        ]}
        generated = {"games": [{
            "key": "BUF@MIA",
            "kickoffUtc": "2026-11-29T18:00Z",
            "priceSnapshot": {"asOf": None, "playersPriced": 0},
            "dropped": [{"player": "Alpha Back", "team": "BUF", "reason": "Out"}],
            "sides": [{"rows": [{
                "confident": {"player": "Echo Back", "prop": "Anytime TD", "price": None, "book": None},
                "relativelySafe": {"player": "Alpha Back", "prop": "Anytime TD", "price": None, "book": None},
                "upside": [],
            }]}],
        }]}
        merged = merge_touchdowns(existing, generated)
        self.assertEqual([game["key"] for game in merged["games"]], ["BUF@MIA", "NYJ@NE"])
        self.assertEqual(merged["games"][1]["sides"][0]["rows"][0]["confident"]["price"], "+150")
        row = merged["games"][0]["sides"][0]["rows"][0]
        self.assertEqual(row["confident"]["player"], "Echo Back")
        self.assertIsNone(row["confident"]["price"])
        self.assertEqual(row["relativelySafe"]["price"], "-120")
        self.assertIsNone(row["relativelySafe"].get("status"))
        self.assertIsNone(row["confident"].get("status"))
        self.assertEqual(merged["games"][0]["priceSnapshot"]["asOf"], "Nov 29, 9:00 AM ET")
        self.assertEqual(carry_touchdown_prices(None, generated["games"][0])["sides"][0]["rows"][0]["confident"]["player"], "Echo Back")

        parlays = merge_parlays(
            {"version": 2, "games": {
                "BUF-MIA": {"legs": [{"player": "Alpha Back", "team": "BUF", "market": "Rush yds", "side": "Over", "line": 70.5, "price": -110, "book": "FanDuel", "priced": True, "price_str": "-110 FanDuel", "asof": "old"}]},
                "NYJ-NE": {"legs": [{"player": "Stay Put", "team": "NE", "market": "Rec yds", "side": "Over", "line": 40.5, "price": -105, "priced": True}]},
            }},
            {"version": 2, "games": {"BUF-MIA": {"legs": [
                {"player": "Echo Back", "team": "BUF", "market": "Rush yds", "side": "Over", "line": 20.5, "price": None, "priced": False},
                {"player": "Alpha Back", "team": "BUF", "market": "Rush yds", "side": "Over", "line": 70.5, "price": None, "priced": False},
            ], "snapshot": {}}}},
        )
        self.assertEqual(parlays["games"]["NYJ-NE"]["legs"][0]["price"], -105)
        kept = {leg["player"]: leg for leg in parlays["games"]["BUF-MIA"]["legs"]}
        self.assertIsNone(kept["Echo Back"]["price"])
        self.assertEqual(kept["Alpha Back"]["price"], -110)
        self.assertTrue(kept["Alpha Back"]["priced"])

    def test_game_day_write_leaves_the_other_game_and_skips_scatter(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            data = root / "dashboard" / "src" / "data"
            data.mkdir(parents=True)
            td = {"season": 2026, "week": 12, "games": [
                {"key": "BUF@MIA", "kickoffUtc": "2026-11-29T18:00Z", "sides": []},
                {"key": "NYJ@NE", "kickoffUtc": "2026-11-30T01:15Z", "note": "leave me"},
            ]}
            parlays = {"version": 2, "week": 12, "games": {"NYJ-NE": {"note": "leave me"}, "BUF-MIA": {"legs": []}}}
            (data / "td-riskscale-wk12.json").write_text(json.dumps(td, indent=2) + "\n")
            (data / "parlays-wk12.json").write_text(json.dumps(parlays, indent=2) + "\n")
            bundle = {
                "td": {"games": [{"key": "BUF@MIA", "kickoffUtc": "2026-11-29T18:00Z", "sides": [], "dropped": [{"player": "Alpha Back"}]}]},
                "parlays": {"version": 2, "games": {"BUF-MIA": {"legs": [], "dropped": [{"player": "Alpha Back"}]}}},
                "scatter": {"games": {"BUF-MIA": {"players": []}}},
            }
            write_bundle(root, 2026, 12, bundle, "game-day")
            saved = json.loads((data / "td-riskscale-wk12.json").read_text())
            self.assertEqual(saved["games"][1]["note"], "leave me")
            self.assertEqual(saved["games"][0]["dropped"][0]["player"], "Alpha Back")
            self.assertEqual(json.loads((data / "parlays-wk12.json").read_text())["games"]["NYJ-NE"]["note"], "leave me")
            self.assertFalse((data / "scatter-wk12.json").exists())

    def test_schedule_and_kickoff_use_eastern_time(self):
        schedule = pd.DataFrame([
            _game(12, "BUF", "MIA", None, None),
            _game(12, "NYJ", "NE", None, None),
        ])
        schedule.loc[0, "gameday"] = "2026-11-29"
        schedule.loc[1, "gameday"] = "2026-11-30"
        rows = schedule_on(schedule, 2026, date(2026, 11, 29))
        self.assertEqual(rows.iloc[0]["away_team"], "BUF")
        # 01:15 UTC Monday is 8:15 PM Eastern on Sunday.
        self.assertTrue(kickoff_on({"kickoffUtc": "2026-11-30T01:15Z"}, date(2026, 11, 29)))
        self.assertFalse(kickoff_on({"kickoffUtc": "2026-11-30T01:15Z"}, date(2026, 11, 30)))

    def test_game_day_drops_nonstarting_quarterbacks_and_holds_questionable_legs(self):
        stats, schedule = frames()
        extra = []
        for pid, name, team, opp, attempts, yards in (
            ("darnold", "Sam Darnold", "MIA", "BUF", 40, 280),
            ("lock", "Drew Lock", "MIA", "BUF", 20, 140),
            ("winston", "Jameis Winston", "MIA", "BUF", 16, 112),
            ("jones", "Daniel Jones", "BUF", "MIA", 50, 350),
            ("richardson", "Anthony Richardson", "BUF", "MIA", 30, 210),
        ):
            extra.extend(_row(pid, name, "QB", team, opp, week, attempts=attempts, pass_yds=yards, rush_td=1) for week in (1, 2, 3, 4))
        stats = pd.concat([stats, pd.DataFrame(extra)], ignore_index=True)
        open_legs = [leg["player"] for leg in build_week(stats, schedule, None, 2026, 5, {})["parlays"]["games"]["BUF-MIA"]["legs"]]
        self.assertIn("Drew Lock", open_legs)
        self.assertIn("Jameis Winston", open_legs)
        self.assertIn("Daniel Jones", open_legs)

        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "qb-starters.json"
            path.write_text(json.dumps({"weeks": {"5": {"BUF": {
                "season": 2026, "team": "BUF", "qb": "Anthony Richardson", "out": "Daniel Jones",
                "note": "Richardson starting", "efficiency": 1.0,
                "passYdsBeforeDefense": 180.0, "passYds": 180.0,
            }}}}))
            built = build_week(
                stats, schedule, None, 2026, 5, {},
                drop_backup_qbs=True, starters_path=path, parlay_skip={("BUF", "Beta Wide")},
            )
        legs = [leg["player"] for leg in built["parlays"]["games"]["BUF-MIA"]["legs"]]
        self.assertIn("Sam Darnold", legs)
        self.assertIn("Anthony Richardson", legs)
        for name in ("Drew Lock", "Jameis Winston", "Daniel Jones", "Delta Passer", "Beta Wide"):
            self.assertNotIn(name, legs)
        reasons = {(row["player"], row["reason"]) for row in built["parlays"]["games"]["BUF-MIA"]["dropped"]}
        self.assertIn(("Drew Lock", "not the starting quarterback"), reasons)
        self.assertIn(("Jameis Winston", "not the starting quarterback"), reasons)
        self.assertIn(("Daniel Jones", "not the starting quarterback"), reasons)
        self.assertIn(("Beta Wide", "Questionable"), reasons)

        def tagged(team):
            side = next(item for item in built["td"]["games"][0]["sides"] if item["offense"] == team)
            found = []
            for row in side["rows"]:
                for slot in ("confident", "relativelySafe"):
                    pick = row.get(slot)
                    if pick:
                        found.append((pick["player"], pick.get("status")))
                for pick in row.get("upside") or []:
                    found.append((pick["player"], pick.get("status")))
            return found

        buf = tagged("BUF")
        mia = tagged("MIA")
        self.assertIn(("Beta Wide", "Questionable"), buf)
        self.assertNotIn("Daniel Jones", [name for name, _status in buf])
        self.assertNotIn("Drew Lock", [name for name, _status in mia])
        self.assertNotIn("Jameis Winston", [name for name, _status in mia])
        self.assertTrue(any(name == "Anthony Richardson" for name, _status in buf))
        self.assertTrue(any(name == "Sam Darnold" for name, _status in mia))

    def test_a_named_starter_beats_the_depth_chart_qb1(self):
        stats, schedule = frames()
        extra = []
        for pid, name, team, opp, attempts, yards in (
            ("jones", "Daniel Jones", "BUF", "MIA", 50, 350),
            ("richardson", "Anthony Richardson", "BUF", "MIA", 30, 210),
        ):
            extra.extend(_row(pid, name, "QB", team, opp, week, attempts=attempts, pass_yds=yards, rush_td=1) for week in (1, 2, 3, 4))
        stats = pd.concat([stats, pd.DataFrame(extra)], ignore_index=True)
        class Feed(dict):
            pass
        feed = Feed()
        feed.active = None
        feed.depth_roles = {"BUF": {"daniel jones": "QB1", "anthony richardson": "QB2"}}
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "qb-starters.json"
            path.write_text(json.dumps({"weeks": {"5": {"BUF": {
                "season": 2026, "team": "BUF", "qb": "Anthony Richardson", "out": "Daniel Jones",
                "efficiency": 1.0,
            }}}}))
            built = build_week(
                stats, schedule, None, 2026, 5, {},
                unavailable=feed, drop_backup_qbs=True, starters_path=path,
            )
        legs = [leg["player"] for leg in built["parlays"]["games"]["BUF-MIA"]["legs"]]
        reasons = {(row["player"], row["reason"]) for row in built["parlays"]["games"]["BUF-MIA"]["dropped"]}
        self.assertIn("Anthony Richardson", legs)
        self.assertNotIn(("Anthony Richardson", "not the starting quarterback"), reasons)
        self.assertIn(("Daniel Jones", "not the starting quarterback"), reasons)
        qb_pick = next(
            row["confident"]
            for side in built["td"]["games"][0]["sides"]
            if side["offense"] == "BUF"
            for row in side["rows"]
            if row["position"] == "QB"
        )
        self.assertEqual(qb_pick["player"], "Anthony Richardson")
        self.assertEqual(qb_pick["role"], "QB1")

    def test_a_named_starter_stays_when_espn_still_lists_him_off_the_active_roster(self):
        stats, schedule = frames()
        extra = []
        for pid, name, team, opp, attempts, yards in (
            ("dalton", "Andy Dalton", "BUF", "MIA", 40, 280),
            ("strand", "Jack Strand", "BUF", "MIA", 8, 40),
        ):
            extra.extend(_row(pid, name, "QB", team, opp, week, attempts=attempts, pass_yds=yards, rush_td=1) for week in (1, 2, 3, 4))
        stats = pd.concat([stats, pd.DataFrame(extra)], ignore_index=True)

        class Feed(dict):
            pass

        feed = Feed()
        feed.active = {"BUF": {"andy dalton", "jack strand", "alpha back", "beta wide"}, "MIA": {"delta passer"}}
        feed.depth_roles = {"BUF": {"daniel jones": "QB1", "andy dalton": "QB2"}}
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "qb-starters.json"
            path.write_text(json.dumps({"weeks": {"5": {"BUF": {
                "season": 2026, "team": "BUF", "qb": "Daniel Jones", "out": "Andy Dalton",
                "note": "QB override: Jones starting",
                "efficiency": 1.0,
            }}}}))
            built = build_week(
                stats, schedule, None, 2026, 5, {},
                unavailable=feed, drop_backup_qbs=True, starters_path=path,
            )
        names = [player["n"] for player in built["scatter"]["games"]["BUF-MIA"]["players"] if player["p"] == "QB" and player["t"] == "BUF"]
        reasons = {(row["player"], row["reason"]) for row in built["parlays"]["games"]["BUF-MIA"]["dropped"]}
        self.assertEqual(names, ["Daniel Jones"])
        self.assertNotIn(("Daniel Jones", "not on the active roster"), reasons)
        self.assertIn(("Jack Strand", "not the starting quarterback"), reasons)
        qb_pick = next(
            row["confident"]
            for side in built["td"]["games"][0]["sides"]
            if side["offense"] == "BUF"
            for row in side["rows"]
            if row["position"] == "QB"
        )
        self.assertEqual(qb_pick["player"], "Daniel Jones")
        self.assertEqual(qb_pick["role"], "QB1")

    def test_commissioners_exempt_and_susp_are_unavailable_on_the_roster(self):
        self.assertEqual(
            roster_reason({"status": {"name": "News"}, "injuries": [{"status": "Exempt"}]}, "offense"),
            "Out",
        )
        self.assertEqual(
            roster_reason({"status": {"name": "News"}, "injuries": [{"status": "Out"}]}, "offense"),
            "Out",
        )
        parsed = parse_injuries({"injuries": [
            {"team": {"abbreviation": "BAL"}, "injuries": [
                {"status": "Out", "athlete": {"displayName": "Rashod Bateman"}, "details": {"fantasyStatus": {"abbreviation": "RESERVE-CEL"}}},
            ]},
        ]})
        self.assertEqual(parsed["BAL"]["rashod bateman"], "Out")

    def test_live_questionable_text_holds_parlays_only_and_an_out_player_leaves_every_board(self):
        stats, schedule = frames()
        feed = "Questionable (Hamstring)"
        held = build_week(stats, schedule, None, 2026, 5, {}, parlay_skip={"BUF": {"beta wide": feed}})
        game = held["td"]["games"][0]
        scatter = [player["n"] for player in held["scatter"]["games"]["BUF-MIA"]["players"]]
        td_names = [
            pick["player"]
            for side in game["sides"]
            for row in side["rows"]
            for pick in [row.get("confident"), row.get("relativelySafe"), *(row.get("upside") or [])]
            if pick
        ]
        legs = [leg["player"] for leg in held["parlays"]["games"]["BUF-MIA"]["legs"]]
        self.assertIn("Beta Wide", scatter)
        self.assertIn("Beta Wide", td_names)
        self.assertNotIn("Beta Wide", legs)
        reasons = {row["reason"] for row in held["parlays"]["games"]["BUF-MIA"]["dropped"]}
        self.assertIn(feed, reasons)
        statuses = [
            pick.get("status")
            for side in game["sides"]
            for row in side["rows"]
            for pick in [row.get("confident"), row.get("relativelySafe"), *(row.get("upside") or [])]
            if pick and pick["player"] == "Beta Wide"
        ]
        self.assertIn(feed, statuses)

        ruled_out = build_week(stats, schedule, None, 2026, 5, {}, unavailable={"BUF": {"beta wide": "Inactive"}})
        self.assertNotIn("Beta Wide", [player["n"] for player in ruled_out["scatter"]["games"]["BUF-MIA"]["players"]])
        out_names = [
            pick["player"]
            for side in ruled_out["td"]["games"][0]["sides"]
            for row in side["rows"]
            for pick in [row.get("confident"), row.get("relativelySafe"), *(row.get("upside") or [])]
            if pick
        ]
        self.assertNotIn("Beta Wide", out_names)
        self.assertNotIn("Beta Wide", [leg["player"] for leg in ruled_out["parlays"]["games"]["BUF-MIA"]["legs"]])
        self.assertIn(("Beta Wide", "Inactive"), {(row["player"], row["reason"]) for row in ruled_out["td"]["games"][0]["dropped"]})

    def test_an_id_or_one_alias_drops_a_player_and_two_aliases_do_not(self):
        stats, schedule = frames()
        extra = []
        extra.extend(_row("palmer", "Josh Palmer", "WR", "BUF", "MIA", week, targets=8, rec=5, rec_yds=60, rec_td=1) for week in (1, 2, 3, 4))
        extra.extend(_row("rob", "Rob Smith", "WR", "BUF", "MIA", week, targets=8, rec=4, rec_yds=40) for week in (1, 2, 3, 4))
        stats = pd.concat([stats, pd.DataFrame(extra)], ignore_index=True)

        by_id = build_week(
            stats, schedule, None, 2026, 5, {},
            unavailable={"BUF": {"4242433": "Injured Reserve"}},
            espn_ids={"palmer": "4242433"},
        )
        names = [player["n"] for player in by_id["scatter"]["games"]["BUF-MIA"]["players"]]
        self.assertNotIn("Josh Palmer", names)
        self.assertIn(("Josh Palmer", "Injured Reserve"), {(row["player"], row["reason"]) for row in by_id["td"]["games"][0]["dropped"]})

        by_alias = build_week(stats, schedule, None, 2026, 5, {}, unavailable={"BUF": {"joshua palmer": "Injured Reserve"}})
        names = [player["n"] for player in by_alias["scatter"]["games"]["BUF-MIA"]["players"]]
        self.assertNotIn("Josh Palmer", names)
        self.assertIn("Rob Smith", names)

        ambiguous = build_week(
            stats, schedule, None, 2026, 5, {},
            unavailable={"BUF": {"robert smith": "Out", "bob smith": "Out"}},
        )
        names = [player["n"] for player in ambiguous["scatter"]["games"]["BUF-MIA"]["players"]]
        self.assertIn("Rob Smith", names)

    def test_saved_questionable_tag_loses_to_a_live_active_player_and_a_failed_fetch_falls_back(self):
        from contextlib import redirect_stdout
        from io import StringIO
        from nflboard.availability import Availability
        from nflboard.gameday import refresh_today

        stats, schedule = frames()
        schedule = schedule.copy()
        schedule.loc[schedule["week"] == 5, "gameday"] = "2026-10-05"

        def board(root):
            data = root / "dashboard" / "src" / "data"
            data.mkdir(parents=True)
            saved = {"season": 2026, "week": 5, "games": [{
                "key": "BUF@MIA",
                "sides": [{"offense": "BUF", "rows": [{
                    "confident": {"player": "Beta Wide", "team": "BUF", "prop": "Anytime TD", "status": "Questionable"},
                    "relativelySafe": None,
                    "upside": [],
                }]}],
            }]}
            (data / "td-riskscale-wk5.json").write_text(json.dumps(saved))
            return data

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            board(root)
            refresh_today(
                root, stats, schedule, None, 2026, today=date(2026, 10, 5),
                availability=Availability({}, {}),
            )
            legs = [leg["player"] for leg in json.loads((root / "dashboard/src/data/parlays-wk5.json").read_text())["games"]["BUF-MIA"]["legs"]]
            self.assertIn("Beta Wide", legs)

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            board(root)

            def explode(*_args, **_kwargs):
                raise SystemExit("espn down")

            import nflboard.gameday as gameday
            original = gameday.fetch_availability
            gameday.fetch_availability = explode
            try:
                output = StringIO()
                with redirect_stdout(output):
                    refresh_today(root, stats, schedule, None, 2026, today=date(2026, 10, 5))
            finally:
                gameday.fetch_availability = original
            text = output.getvalue()
            self.assertIn("fallback", text)
            legs = [leg["player"] for leg in json.loads((root / "dashboard/src/data/parlays-wk5.json").read_text())["games"]["BUF-MIA"]["legs"]]
            self.assertNotIn("Beta Wide", legs)
            dropped = json.loads((root / "dashboard/src/data/parlays-wk5.json").read_text())["games"]["BUF-MIA"]["dropped"]
            self.assertIn(("Beta Wide", "Questionable"), {(row["player"], row["reason"]) for row in dropped})

    def test_saved_features_survive_game_day_and_leg_ids_stay_put(self):
        from nflboard.availability import Availability
        from nflboard.features import build_features, write_features
        from nflboard.gameday import refresh_today
        from nflboard.qb_starters import DASHBOARD_FILE

        stats, schedule = frames()
        schedule = schedule.copy()
        schedule.loc[schedule["week"] == 5, "gameday"] = "2026-10-05"
        features = build_features(stats, schedule, None, None, 2026, 5)
        features[("BUF", "alpha back")]["signal"] = 7.77
        shared = dict(
            unavailable=Availability({}, {}),
            drop_backup_qbs=True,
            starters_path=DASHBOARD_FILE,
            parlay_skip={},
        )
        plain = build_week(stats, schedule, None, 2026, 5, {}, only_keys={"BUF@MIA"}, **shared)
        tagged = build_week(stats, schedule, None, 2026, 5, {}, only_keys={"BUF@MIA"}, features=features, **shared)

        def carry_keys(game):
            return [(leg.get("player"), leg.get("market"), leg.get("side"), leg.get("line"), leg.get("team")) for leg in game.get("legs") or []]

        def ids(game):
            return [leg.get("id") for leg in game.get("legs") or []]

        plain_game = plain["parlays"]["games"]["BUF-MIA"]
        tagged_game = tagged["parlays"]["games"]["BUF-MIA"]
        self.assertEqual(ids(tagged_game), ids(plain_game))
        self.assertEqual(carry_keys(tagged_game), carry_keys(plain_game))
        self.assertEqual(
            [(leg["id"], leg["line"], leg["p"]) for leg in tagged_game["legs"]],
            [(leg["id"], leg["line"], leg["p"]) for leg in plain_game["legs"]],
        )
        alpha = next(leg for leg in tagged_game["legs"] if leg.get("player") == "Alpha Back")
        self.assertEqual(alpha["boost"], 1.0)
        self.assertEqual(alpha["features"]["signal"], 7.77)

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            feature_path = write_features(root, features)
            data = root / "dashboard" / "src" / "data"
            priced = json.loads(json.dumps(tagged["parlays"]))
            for leg in priced["games"]["BUF-MIA"]["legs"]:
                if leg.get("kind") != "prop":
                    continue
                leg["price"] = -115
                leg["book"] = "FanDuel"
                leg["priced"] = True
                leg["price_str"] = "-115 FanDuel"
            (data / "parlays-wk5.json").write_text(json.dumps(priced))
            (data / "td-riskscale-wk5.json").write_text(json.dumps(tagged["td"]))
            before = carry_keys(priced["games"]["BUF-MIA"])
            refresh_today(
                root, stats, schedule, None, 2026,
                today=date(2026, 10, 5),
                availability=Availability({}, {}),
            )
            saved = json.loads((data / "parlays-wk5.json").read_text())
            refreshed = saved["games"]["BUF-MIA"]
            self.assertEqual(ids(refreshed), ids(tagged_game))
            self.assertEqual(carry_keys(refreshed), before)
            kept = [leg for leg in refreshed["legs"] if leg.get("kind") == "prop"]
            self.assertTrue(kept)
            self.assertTrue(all(leg.get("price") == -115 and leg.get("book") == "FanDuel" for leg in kept))
            survived = next(leg for leg in refreshed["legs"] if leg.get("player") == "Alpha Back")
            self.assertEqual(survived["features"]["signal"], 7.77)
            self.assertEqual(survived["boost"], 1.0)
            on_disk = json.loads(feature_path.read_text())
            sentinel = next(row["signal"] for row in on_disk["players"] if row["name"] == "Alpha Back")
            self.assertEqual(sentinel, 7.77)


if __name__ == "__main__":
    unittest.main()
