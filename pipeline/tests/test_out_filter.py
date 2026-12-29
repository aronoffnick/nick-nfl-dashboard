"""Out, IR, inactive, and doubtful players leave every pick file on a refresh."""
import json
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from nflboard.out_filter import (  # noqa: E402
    availability_from_drops,
    filter_anytime,
    filter_breakout,
    filter_breakouts_board,
    filter_parlay_game,
    filter_saved_week,
    filter_scatter,
    filter_td_game,
    out_reason,
    stamp_role_rows,
)
from tests.test_logic import frames  # noqa: E402


OUT = {
    "BUF": {"alpha back": "Out", "4242433": "Injured Reserve", "joshua palmer": "Inactive"},
    "DAL": {"jake ferguson": "Injured Reserve"},
    "NYG": {"theo johnson": "Inactive"},
    "GB": {"marshawn lloyd": "Out"},
    "CLE": {"mike gesicki": "Doubtful"},
}


def _leg(player, team, market="Rush yds", prob=0.6, espn_id=None):
    leg = {
        "id": f"prop:{player.lower()}:{market}:Over:10.5",
        "kind": "prop",
        "player": player,
        "team": team,
        "pos": "RB",
        "market": market,
        "side": "Over",
        "line": 10.5,
        "p": prob,
        "rating": int(round(prob * 100)),
        "priced": False,
    }
    if espn_id:
        leg["espnId"] = espn_id
    return leg


class OutFilterTest(unittest.TestCase):
    def test_questionable_is_not_a_reason_and_one_alias_is(self):
        self.assertEqual(out_reason(OUT, "GB", "MarShawn Lloyd"), "Out")
        self.assertEqual(out_reason(OUT, "WSH", "MarShawn Lloyd"), None)
        self.assertEqual(out_reason(OUT, "BUF", "Josh Palmer"), "Inactive")
        self.assertEqual(out_reason({"BUF": {"4242433": "Injured Reserve"}}, "BUF", "Josh Palmer", "4242433"), "Injured Reserve")
        self.assertIsNone(out_reason(OUT, "BUF", "Beta Wide"))
        self.assertIsNone(out_reason(OUT, None, "alpha back"))
        self.assertIsNone(out_reason(OUT, None, "mike williams"))
        self.assertEqual(out_reason({"WAS": {"jayden daniels": "Out"}}, "WSH", "Jayden Daniels"), "Out")

    def test_the_cleveland_linebacker_does_not_remove_the_minnesota_receiver(self):
        feed = {
            "CLE": {"justin jefferson": "Out", "4362257": "Out"},
            "MIN": {},
        }
        self.assertEqual(out_reason(feed, "CLE", "Justin Jefferson"), "Out")
        self.assertEqual(out_reason(feed, None, "Justin Jefferson", "4362257"), "Out")
        self.assertIsNone(out_reason(feed, "MIN", "Justin Jefferson"))
        self.assertIsNone(out_reason(feed, "MIN", "Justin Jefferson", "4360352"))
        self.assertIsNone(out_reason(feed, None, "Justin Jefferson"))
        self.assertIsNone(out_reason(feed, "", "justin jefferson"))
        quotes, changed = filter_anytime({
            "quotes": [
                {"player": "justin jefferson", "bookKey": "draftkings", "price": -140},
                {"player": "Justin Jefferson", "team": "CLE", "bookKey": "fanduel", "price": 450},
                {"player": "Justin Jefferson", "team": "MIN", "espnId": "4360352", "bookKey": "betmgm", "price": -135},
            ],
        }, feed)
        self.assertTrue(changed)
        kept = [(row.get("team"), row["player"]) for row in quotes["quotes"]]
        self.assertEqual(kept, [(None, "justin jefferson"), ("MIN", "Justin Jefferson")])

    def test_a_card_that_used_an_out_player_is_rebuilt_and_recorded(self):
        alpha = _leg("Alpha Back", "BUF", prob=0.7)
        beta = _leg("Beta Wide", "BUF", "Rec yds", 0.55)
        gamma = _leg("Gamma Back", "MIA", "Rush yds", 0.5)
        money = {"id": "ml:BUF", "kind": "ml", "player": "Bills moneyline", "team": "BUF", "market": "ML", "p": 0.6, "rating": 60}
        game = {
            "game": "BUF-MIA",
            "legs": [alpha, beta, gamma, money],
            "safe_overlap_cards": [{"label": "3-LEG PARLAY 1", "legs": [alpha["id"], beta["id"], gamma["id"]], "combined": 0.2}],
            "dropped": [{"player": "Alpha Back", "team": "BUF", "reason": "Out"}],
            "corr": {f"{alpha['id']}|{beta['id']}": 0.2},
            "gaps": ["No sportsbook snapshot. Player and moneyline prices were left blank."],
        }
        updated, changed = filter_parlay_game(game, OUT)
        self.assertTrue(changed)
        names = [leg["player"] for leg in updated["legs"]]
        self.assertNotIn("Alpha Back", names)
        self.assertIn("Beta Wide", names)
        self.assertIn("Bills moneyline", names)
        self.assertEqual(updated["dropped"], [{"player": "Alpha Back", "team": "BUF", "reason": "Out"}])
        cited = [leg_id for card in updated["safe_overlap_cards"] for leg_id in card["legs"]]
        self.assertNotIn(alpha["id"], cited)
        self.assertTrue(updated["safe_overlap_cards"])
        self.assertTrue(all("Beta Wide" not in card["label"] for card in updated["safe_overlap_cards"]))
        again, again_changed = filter_parlay_game(updated, OUT)
        self.assertFalse(again_changed)
        self.assertEqual(again["dropped"], updated["dropped"])

    def test_a_removed_player_on_no_card_leaves_the_cards_unchanged(self):
        alpha = _leg("Alpha Back", "BUF", prob=0.7)
        beta = _leg("Beta Wide", "BUF", "Rec yds", 0.55)
        gamma = _leg("Gamma Back", "MIA", "Rush yds", 0.5)
        cards = [
            {"label": "2-LEG PARLAY", "legs": [beta["id"], gamma["id"]], "combined": 0.31, "independent": 0.28, "score": 61},
        ]
        game = {
            "game": "BUF-MIA",
            "legs": [alpha, beta, gamma],
            "safe_overlap_cards": json.loads(json.dumps(cards)),
            "dropped": [],
            "corr": {f"{beta['id']}|{gamma['id']}": 0.1},
            "gaps": [],
        }
        updated, changed = filter_parlay_game(game, OUT)
        self.assertTrue(changed)
        self.assertNotIn("Alpha Back", [leg["player"] for leg in updated["legs"]])
        self.assertEqual(updated["safe_overlap_cards"], cards)

    def test_a_removed_player_on_a_card_rebuilds_or_drops_only_that_card(self):
        alpha = _leg("Alpha Back", "BUF", prob=0.7)
        beta = _leg("Beta Wide", "BUF", "Rec yds", 0.55)
        gamma = _leg("Gamma Back", "MIA", "Rush yds", 0.5)
        untouched = {"label": "KEEP", "legs": [beta["id"], gamma["id"]], "combined": 0.31, "independent": 0.28, "score": 61}
        affected = {"label": "DROP", "legs": [alpha["id"], beta["id"], gamma["id"]], "combined": 0.2, "independent": 0.19}
        game = {
            "game": "BUF-MIA",
            "legs": [alpha, beta, gamma],
            "safe_overlap_cards": [untouched, affected],
            "dropped": [],
            "corr": {},
            "gaps": [],
        }
        updated, changed = filter_parlay_game(game, OUT)
        self.assertTrue(changed)
        labels = [card["label"] for card in updated["safe_overlap_cards"]]
        self.assertIn("KEEP", labels)
        kept = next(card for card in updated["safe_overlap_cards"] if card["label"] == "KEEP")
        self.assertEqual(kept, untouched)
        cited = [leg_id for card in updated["safe_overlap_cards"] for leg_id in card["legs"]]
        self.assertNotIn(alpha["id"], cited)
        rebuilt = next(card for card in updated["safe_overlap_cards"] if card["label"] == "DROP")
        self.assertEqual(rebuilt["legs"], [beta["id"], gamma["id"]])

    def test_an_inactive_player_rebuilds_or_drops_only_the_cards_that_cite_him(self):
        nabers = _leg("Malik Nabers", "NYG", "Receptions", 0.57)
        gibbs = _leg("Jahmyr Gibbs", "DET", "Receptions", 0.44)
        teslaa = _leg("Isaac TeSlaa", "DET", "Receptions", 0.51)
        williams = _leg("Jameson Williams", "DET", "Receptions", 0.42)
        keep_three = {"label": "3-LEG PARLAY 2", "legs": [nabers["id"], gibbs["id"], williams["id"]], "combined": 0.21, "score": 63}
        keep_two = {"label": "2-LEG PARLAY 1", "legs": [nabers["id"], gibbs["id"]], "combined": 0.32, "score": 60}
        rebuild = {"label": "3-LEG PARLAY 1", "legs": [nabers["id"], gibbs["id"], teslaa["id"]], "combined": 0.20, "score": 64}
        drop = {"label": "2-LEG PARLAY 2", "legs": [nabers["id"], teslaa["id"]], "combined": 0.29, "score": 58}
        unavailable = {"DET": {"isaac teslaa": "Inactive", "5123663": "Inactive"}}
        teslaa["espnId"] = "5123663"
        updated, changed = filter_parlay_game({
            "game": "NYG-DET",
            "legs": [nabers, gibbs, teslaa, williams],
            "safe_overlap_cards": [rebuild, keep_three, keep_two, drop],
            "dropped": [],
            "corr": {},
            "gaps": [],
        }, unavailable)
        self.assertTrue(changed)
        self.assertNotIn("Isaac TeSlaa", [leg["player"] for leg in updated["legs"]])
        labels = [card["label"] for card in updated["safe_overlap_cards"]]
        self.assertEqual(labels, ["3-LEG PARLAY 1", "3-LEG PARLAY 2", "2-LEG PARLAY 1"])
        self.assertEqual(updated["safe_overlap_cards"][1], keep_three)
        self.assertEqual(updated["safe_overlap_cards"][2], keep_two)
        self.assertEqual(updated["safe_overlap_cards"][0]["legs"], [nabers["id"], gibbs["id"]])
        self.assertIn(("Isaac TeSlaa", "Inactive"), {(row["player"], row["reason"]) for row in updated["dropped"]})

    def test_a_card_with_one_leg_left_is_removed(self):
        alpha = _leg("Alpha Back", "BUF")
        beta = _leg("Beta Wide", "BUF", "Rec yds")
        updated, changed = filter_parlay_game({
            "legs": [alpha, beta],
            "safe_overlap_cards": [{"label": "2-LEG PARLAY", "legs": [alpha["id"], beta["id"]]}],
            "dropped": [],
        }, OUT)
        self.assertTrue(changed)
        self.assertEqual(updated["safe_overlap_cards"], [])
        self.assertEqual([leg["player"] for leg in updated["legs"]], ["Beta Wide"])

    def test_questionable_players_stay_on_touchdowns_scatter_breakout_and_prop_zones(self):
        import pandas as pd
        import prop_zones as pz

        questionable = {
            "DET": {},
        }
        td, td_changed = filter_td_game({
            "key": "NYG@DET",
            "sides": [{"offense": "DET", "rows": [{
                "confident": {"player": "Amon-Ra St. Brown", "team": "DET", "prop": "Anytime TD", "status": "Questionable"},
                "relativelySafe": {"player": "Isiah Pacheco", "team": "DET", "prop": "Anytime TD", "status": "Questionable"},
                "upside": [],
            }]}],
            "dropped": [],
        }, questionable)
        self.assertFalse(td_changed)
        row = td["sides"][0]["rows"][0]
        self.assertEqual(row["confident"]["status"], "Questionable")
        self.assertEqual(row["relativelySafe"]["status"], "Questionable")

        scatter, scatter_changed = filter_scatter({
            "games": {"NYG-DET": {"players": [
                {"n": "Amon-Ra St. Brown", "t": "DET", "e": "4374302"},
                {"n": "Isiah Pacheco", "t": "DET", "e": "4361529"},
            ]}},
        }, questionable)
        self.assertFalse(scatter_changed)
        self.assertEqual(
            [row["n"] for row in scatter["games"]["NYG-DET"]["players"]],
            ["Amon-Ra St. Brown", "Isiah Pacheco"],
        )

        breakout, breakout_changed = filter_breakout({
            "candidates": [],
            "players": [],
            "unvalidated": [
                {"name": "Amon-Ra St. Brown", "team": "DET"},
                {"name": "Isiah Pacheco", "team": "DET"},
            ],
        }, questionable)
        self.assertFalse(breakout_changed)
        self.assertEqual(
            [row["name"] for row in breakout["unvalidated"]],
            ["Amon-Ra St. Brown", "Isiah Pacheco"],
        )

        status = {"teams": {"DET": {"abbr": "DET", "out": [
            {"name": "Amon-Ra St. Brown", "id": "4374302", "status": "Questionable"},
            {"name": "Isiah Pacheco", "id": "4361529", "status": "Questionable"},
            {"name": "Ruled Out", "id": "1", "status": "Out"},
        ], "active": []}}}
        roster = pd.DataFrame([
            {"week": 16, "team": "DET", "full_name": "Amon-Ra St. Brown", "espn_id": 4374302, "status": "ACT"},
            {"week": 16, "team": "DET", "full_name": "Isiah Pacheco", "espn_id": 4361529, "status": "ACT"},
        ])
        index = pz.availability_index(status, roster)
        self.assertFalse(pz.player_is_out(index, "DET", "Amon-Ra St. Brown", "4374302"))
        self.assertFalse(pz.player_is_out(index, "DET", "Isiah Pacheco", "4361529"))
        self.assertTrue(pz.player_is_out(index, "DET", "Ruled Out", "1"))
        self.assertFalse(pz.status_is_out("Questionable"))

    def test_touchdowns_scatter_breakout_anytime_and_the_homepage_board(self):
        td, changed = filter_td_game({
            "key": "GB@DAL",
            "sides": [{"offense": "GB", "rows": [{
                "confident": {"player": "MarShawn Lloyd", "team": "GB", "prop": "Anytime TD"},
                "relativelySafe": {"player": "Josh Jacobs", "team": "GB", "prop": "Anytime TD", "status": "Questionable"},
                "upside": [{"player": "Theo Johnson", "team": "NYG", "prop": "Anytime TD"}],
            }]}],
            "dropped": [],
        }, OUT)
        self.assertTrue(changed)
        row = td["sides"][0]["rows"][0]
        self.assertIsNone(row["confident"])
        self.assertEqual(row["relativelySafe"]["player"], "Josh Jacobs")
        self.assertEqual(row["upside"], [])
        reasons = {(item["player"], item["reason"]) for item in td["dropped"]}
        self.assertEqual(reasons, {("MarShawn Lloyd", "Out"), ("Theo Johnson", "Inactive")})

        scatter, changed = filter_scatter({
            "games": {"GB-DAL": {"players": [
                {"n": "MarShawn Lloyd", "t": "GB", "e": "1"},
                {"n": "Jake Ferguson", "t": "DAL"},
                {"n": "Josh Jacobs", "t": "GB"},
            ]}},
        }, OUT)
        self.assertTrue(changed)
        self.assertEqual([row["n"] for row in scatter["games"]["GB-DAL"]["players"]], ["Josh Jacobs"])

        breakout, changed = filter_breakout({
            "candidates": [{"name": "Jake Ferguson", "team": "DAL", "score": 4}, {"name": "Josh Jacobs", "team": "GB", "score": 5}],
            "players": [{"name": "Mike Gesicki", "team": "CLE", "score": 1}, {"name": "Josh Jacobs", "team": "GB", "score": 5}],
        }, OUT)
        self.assertTrue(changed)
        self.assertEqual([row["name"] for row in breakout["candidates"]], ["Josh Jacobs"])
        self.assertEqual([row["name"] for row in breakout["players"]], ["Josh Jacobs"])

        quotes, changed = filter_anytime({
            "quotes": [
                {"player": "MarShawn Lloyd", "team": "GB", "bookKey": "draftkings", "price": 180},
                {"player": "marshawn lloyd", "bookKey": "draftkings", "price": 175},
                {"player": "josh jacobs", "team": "GB", "bookKey": "draftkings", "price": -140},
            ],
        }, OUT)
        self.assertTrue(changed)
        self.assertEqual([(row.get("team"), row["player"]) for row in quotes["quotes"]], [
            (None, "marshawn lloyd"),
            ("GB", "josh jacobs"),
        ])

        board, changed = filter_breakouts_board({
            "slate": {"week": 13},
            "picks": [{"player": "MarShawn Lloyd", "team": "GB"}, {"player": "Josh Jacobs", "team": "GB"}],
            "longshots": {"props": [{"player": "Theo Johnson", "team": "NYG"}, {"player": "Josh Jacobs", "team": "GB"}]},
            "milestones": {"boards": [{"title": "Rec", "rows": [
                {"player": "Jake Ferguson", "team": "DAL"},
                {"player": "Josh Jacobs", "team": "GB"},
            ]}]},
        }, OUT)
        self.assertTrue(changed)
        self.assertEqual([row["player"] for row in board["picks"]], ["Josh Jacobs"])
        self.assertEqual([row["player"] for row in board["longshots"]["props"]], ["Josh Jacobs"])
        self.assertEqual([row["player"] for row in board["milestones"]["boards"][0]["rows"]], ["Josh Jacobs"])

    def test_a_priced_week_and_a_same_day_refresh_strip_files_the_merge_keeps(self):
        from nflboard.availability import Availability
        from nflboard.gameday import refresh_today
        import run as run_mod

        stats, schedule = frames()
        schedule = schedule.copy()
        schedule.loc[schedule["week"] == 5, "gameday"] = "2026-10-05"
        feed = {"BUF": {"alpha back": "Out"}}

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            data = root / "dashboard" / "src" / "data"
            data.mkdir(parents=True)
            (data / "td-riskscale-wk5.json").write_text(json.dumps({
                "season": 2026, "week": 5, "games": [{
                    "key": "BUF@MIA",
                    "sides": [{"offense": "BUF", "rows": [{
                        "confident": {"player": "Alpha Back", "team": "BUF", "prop": "Anytime TD", "price": "-110"},
                        "relativelySafe": {"player": "Beta Wide", "team": "BUF", "prop": "Anytime TD"},
                        "upside": [],
                    }]}],
                    "dropped": [],
                }],
            }))
            (data / "scatter-wk5.json").write_text(json.dumps({
                "week": 5, "games": {"BUF-MIA": {"players": [
                    {"n": "Alpha Back", "t": "BUF"},
                    {"n": "Beta Wide", "t": "BUF"},
                ]}},
            }))
            (data / "breakout-wk5.json").write_text(json.dumps({
                "week": 5,
                "candidates": [{"name": "Alpha Back", "team": "BUF", "score": 4}, {"name": "Beta Wide", "team": "BUF", "score": 3}],
                "players": [{"name": "Alpha Back", "team": "BUF", "score": 4}],
            }))
            (data / "anytime-td-wk5.json").write_text(json.dumps({
                "week": 5, "quotes": [
                    {"player": "Alpha Back", "team": "BUF", "bookKey": "draftkings", "price": 150},
                    {"player": "alpha back", "bookKey": "draftkings", "price": 140},
                    {"player": "beta wide", "team": "BUF", "bookKey": "draftkings", "price": 200},
                ],
            }))
            (data / "breakouts-board.json").write_text(json.dumps({
                "slate": {"week": 5},
                "picks": [{"player": "Alpha Back", "team": "BUF"}, {"player": "Beta Wide", "team": "BUF"}],
                "longshots": {"props": []},
                "milestones": {"boards": []},
            }))
            (data / "parlays-wk5.json").write_text(json.dumps({
                "version": 2, "week": 5, "games": {"BUF-MIA": {
                    "legs": [
                        {**_leg("Alpha Back", "BUF"), "price": -110, "priced": True},
                        _leg("Beta Wide", "BUF", "Rec yds"),
                        _leg("Gamma Back", "MIA"),
                    ],
                    "safe_overlap_cards": [{"label": "3-LEG PARLAY 1", "legs": [
                        "prop:alpha back:Rush yds:Over:10.5",
                        "prop:beta wide:Rec yds:Over:10.5",
                        "prop:gamma back:Rush yds:Over:10.5",
                    ]}],
                    "dropped": [],
                }},
            }))

            run_mod.build_one(root, stats, schedule, None, 2026, 5, availability=feed)
            td = json.loads((data / "td-riskscale-wk5.json").read_text())
            picks = [
                pick["player"]
                for game in td["games"]
                for side in game["sides"]
                for row in side["rows"]
                for pick in [row.get("confident"), row.get("relativelySafe"), *(row.get("upside") or [])]
                if pick
            ]
            self.assertNotIn("Alpha Back", picks)
            self.assertIn("Beta Wide", picks)
            self.assertIn(("Alpha Back", "Out"), {(row["player"], row["reason"]) for row in td["games"][0]["dropped"]})
            scatter = json.loads((data / "scatter-wk5.json").read_text())
            self.assertEqual([row["n"] for row in scatter["games"]["BUF-MIA"]["players"]], ["Beta Wide"])
            breakout = json.loads((data / "breakout-wk5.json").read_text())
            self.assertNotIn("Alpha Back", [row["name"] for row in breakout["candidates"]])
            quotes = json.loads((data / "anytime-td-wk5.json").read_text())
            self.assertEqual([(row.get("team"), row["player"]) for row in quotes["quotes"]], [
                (None, "alpha back"),
                ("BUF", "beta wide"),
            ])
            board = json.loads((data / "breakouts-board.json").read_text())
            self.assertEqual([row["player"] for row in board["picks"]], ["Beta Wide"])
            parlays = json.loads((data / "parlays-wk5.json").read_text())
            leg_names = [leg["player"] for leg in parlays["games"]["BUF-MIA"]["legs"]]
            self.assertNotIn("Alpha Back", leg_names)
            cited = [leg_id for card in parlays["games"]["BUF-MIA"]["safe_overlap_cards"] for leg_id in card["legs"]]
            self.assertFalse(any("alpha back" in leg_id for leg_id in cited))

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            data = root / "dashboard" / "src" / "data"
            data.mkdir(parents=True)
            (data / "scatter-wk5.json").write_text(json.dumps({
                "games": {"BUF-MIA": {"players": [{"n": "Alpha Back", "t": "BUF"}, {"n": "Beta Wide", "t": "BUF"}]}},
            }))
            (data / "breakout-wk5.json").write_text(json.dumps({
                "candidates": [{"name": "Alpha Back", "team": "BUF"}, {"name": "Beta Wide", "team": "BUF"}],
            }))
            (data / "anytime-td-wk5.json").write_text(json.dumps({
                "quotes": [
                    {"player": "Alpha Back", "team": "BUF", "price": 100},
                    {"player": "alpha back", "price": 90},
                    {"player": "beta wide", "team": "BUF", "price": 120},
                ],
            }))
            (data / "breakouts-board.json").write_text(json.dumps({
                "slate": {"week": 12},
                "picks": [{"player": "Alpha Back", "team": "BUF"}],
            }))
            refresh_today(
                root, stats, schedule, None, 2026, today=date(2026, 10, 5),
                availability=Availability(feed),
            )
            scatter = json.loads((data / "scatter-wk5.json").read_text())
            self.assertEqual([row["n"] for row in scatter["games"]["BUF-MIA"]["players"]], ["Beta Wide"])
            breakout = json.loads((data / "breakout-wk5.json").read_text())
            self.assertEqual([row["name"] for row in breakout["candidates"]], ["Beta Wide"])
            quotes = json.loads((data / "anytime-td-wk5.json").read_text())
            self.assertEqual([(row.get("team"), row["player"]) for row in quotes["quotes"]], [
                (None, "alpha back"),
                ("BUF", "beta wide"),
            ])
            board = json.loads((data / "breakouts-board.json").read_text())
            self.assertEqual(board["picks"], [{"player": "Alpha Back", "team": "BUF"}])
            parlays = json.loads((data / "parlays-wk5.json").read_text())
            self.assertNotIn("Alpha Back", [leg.get("player") for leg in parlays["games"]["BUF-MIA"]["legs"]])
            self.assertIn(("Alpha Back", "Out"), {(row["player"], row["reason"]) for row in parlays["games"]["BUF-MIA"]["dropped"]})
            other = filter_saved_week(root, 12, feed)
            self.assertTrue(any(path.endswith("breakouts-board.json") for path in other))


    def test_role_sheets_take_the_same_out_list_as_the_boards(self):
        documents = [{
            "games": {
                "NYG-SEA": {"dropped": [
                    {"player": "Jadarian Price", "team": "SEA", "reason": "Inactive"},
                    {"player": "Jadarian Price", "team": "SEA", "reason": "not on the active roster"},
                    {"player": "Backup Passer", "team": "SEA", "reason": "not the starting quarterback"},
                    {"player": "Still Listed", "team": "SEA", "reason": "not on the active roster"},
                ]},
            },
        }]
        feed = availability_from_drops(documents)
        self.assertEqual(feed["SEA"]["jadarian price"], "Inactive")
        self.assertNotIn("backup passer", feed["SEA"])
        self.assertNotIn("still listed", feed["SEA"])
        starters = stamp_role_rows([
            {"team": "SEA", "name": "Zach Charbonnet", "depth": "RB1", "injury": "", "out": False, "scatter": True},
            {"team": "SEA", "name": "Jadarian Price", "depth": "RB3", "injury": "", "out": False, "scatter": True},
        ], feed)
        price = starters[1]
        self.assertEqual(price["injury"], "Inactive")
        self.assertTrue(price["out"])
        self.assertFalse(price["scatter"])
        self.assertFalse(starters[0]["out"])
        usage = stamp_role_rows([
            {"name": "Jadarian Price", "team": "Seattle Seahawks", "targetShare": 0.42, "injury": ""},
        ], feed)
        self.assertEqual(usage[0]["injury"], "Inactive")
        self.assertNotIn("out", usage[0])


if __name__ == "__main__":
    unittest.main()
