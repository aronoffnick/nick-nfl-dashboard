import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from compute_backup_qb_overrides import merge_override_docs, override_paths, save_override_docs  # noqa: E402
from nflboard.qb_starters import passing_scale, primary_passer_weeks, scale_projection, starter_for, starter_weight_share, starting_quarterbacks  # noqa: E402


class QbStarterTest(unittest.TestCase):
    def test_an_override_carries_forward_until_a_later_week_replaces_it(self):
        payload = {
            "weeks": {
                "12": {"PIT": {"season": 2026, "team": "PIT", "qb": "Mason Rudolph", "efficiency": 0.9305}},
                "15": {"PIT": {"season": 2026, "team": "PIT", "qb": "Next Passer", "efficiency": 1}},
            }
        }
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "qb_starters.json"
            path.write_text(json.dumps(payload))
            self.assertIsNone(starter_for(2026, 11, "PIT", path))
            self.assertEqual(starter_for(2026, 12, "PIT", path)["qb"], "Mason Rudolph")
            self.assertEqual(starter_for(2026, 14, "PIT", path)["qb"], "Mason Rudolph")
            self.assertEqual(starter_for(2026, 15, "PIT", path)["qb"], "Next Passer")
            self.assertEqual(starter_for(2026, 16, "PIT", path)["qb"], "Next Passer")
            self.assertIsNone(starter_for(2026, 16, "HOU", path))

    def test_an_explicit_null_clears_the_override(self):
        payload = {"weeks": {"12": {"LAC": {"season": 2026, "team": "LAC", "qb": "DJ Uiagalelei", "efficiency": 1}}, "13": {"LAC": None}}}
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "qb_starters.json"
            path.write_text(json.dumps(payload))
            self.assertEqual(starter_for(2026, 12, "LAC", path)["qb"], "DJ Uiagalelei")
            self.assertIsNone(starter_for(2026, 13, "LAC", path))
            self.assertIsNone(starter_for(2026, 14, "LAC", path))

    def test_pass_yards_use_this_opponents_defense_factor(self):
        spec = {"team": "PIT", "qb": "Mason Rudolph", "passYdsBeforeDefense": 242.9, "passYds": 252.6, "defenseFactor": 1.04, "efficiency": 0.9305}
        updated = scale_projection(
            {"team": "PIT", "pos": "QB", "name": "Mason Rudolph"},
            {"passYds": [224.1, 234.9, 1.05]},
            spec,
        )
        self.assertEqual(updated["passYds"], [224.1, 255.0, 1.05])
        named_only = scale_projection(
            {"team": "ARI", "pos": "QB", "name": "Kedon Slovis"},
            {"passYds": [180.0, 190.0, 1.02]},
            {"team": "ARI", "qb": "Kedon Slovis", "efficiency": 1.0},
        )
        self.assertEqual(named_only["passYds"], [180.0, 190.0, 1.02])
        catcher = scale_projection(
            {"team": "PIT", "pos": "WR", "name": "DK Metcalf"},
            {"recYds": [43.4, 47.5, 1.11], "td": [0.2, 0.2, 0.99]},
            spec,
        )
        self.assertEqual(catcher["recYds"][0], 43.4)
        self.assertEqual(catcher["recYds"][1], round(47.5 * 0.9305, 1))
        self.assertEqual(catcher["td"][0], 0.2)
        self.assertEqual(catcher["td"][1], round(0.2 * 0.9305, 2))

    def test_backup_recent_starts_are_not_scaled_again(self):
        # Eleven games, the listed starter only in the first four. Half-life 3.
        # The raw Baltimore ratio is 0.575. Recent backup starts already sit in the sample.
        share = starter_weight_share(list(range(1, 12)), {1, 2, 3, 4})
        scale = passing_scale(0.575, share)
        self.assertAlmostEqual(share, 0.1299, places=3)
        self.assertAlmostEqual(scale, 0.9448, places=3)
        self.assertGreater(scale, 0.575)
        # Ten games, the backup only started the last one. Raw New England ratio is 0.6709.
        share = starter_weight_share(list(range(1, 11)), set(range(1, 10)))
        scale = passing_scale(0.6709, share)
        self.assertAlmostEqual(share, 0.7710, places=3)
        self.assertAlmostEqual(scale, 0.7463, places=3)
        self.assertNotAlmostEqual(scale, 0.671, places=3)
        self.assertEqual(passing_scale(0.575, None), 0.575)
        self.assertEqual(passing_scale(0.575, 0), 1)
        self.assertEqual(passing_scale(0.575, 1), 0.575)
        catcher = scale_projection(
            {"team": "BAL", "pos": "WR", "name": "Zay Flowers", "weeks": list(range(1, 12))},
            {"recYds": [40.0, 50.0, 1.0], "td": [0.2, 0.2, 1.0]},
            {"team": "BAL", "qb": "Jacoby Brissett", "efficiency": 0.575},
            {1, 2, 3, 4},
        )
        self.assertEqual(catcher["recYds"][1], round(50.0 * passing_scale(0.575, starter_weight_share(list(range(1, 12)), {1, 2, 3, 4})), 1))
        self.assertNotEqual(catcher["recYds"][1], round(50.0 * 0.575, 1))

    def test_a_missing_passer_log_keeps_the_raw_ratio(self):
        import pandas as pd
        frame = pd.DataFrame([
            {"team": "BAL", "week": 1, "pos": "QB", "attempts": 30, "player_display_name": "Someone Else"},
        ])
        self.assertIsNone(primary_passer_weeks(frame, "BAL", "Lamar Jackson"))
        self.assertEqual(primary_passer_weeks(frame, "BAL", "Someone Else"), {1})

    def test_backup_overrides_merge_into_both_files(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            dashboard, pipeline = override_paths(root)
            dashboard.parent.mkdir(parents=True)
            pipeline.parent.mkdir(parents=True)
            dashboard.write_text(json.dumps({
                "source": "dash",
                "weeks": {"12": {"MIA": {"qb": "Kyle McCord"}, "PIT": {"qb": "Mason Rudolph"}}},
            }))
            pipeline.write_text(json.dumps({
                "source": "pipe",
                "weeks": {"12": {"PIT": {"qb": "Old"}, "GB": {"qb": "Only Here"}}, "13": {"LAC": None}},
            }))
            doc = json.loads(dashboard.read_text())
            doc["weeks"]["13"] = {"LAC": None, "NE": {"qb": "Tommy DeVito"}}
            written = save_override_docs(root, doc)
            self.assertEqual(sorted(written), sorted([
                "dashboard/src/data/qb-starters.json",
                "pipeline/overrides/qb_starters.json",
            ]))
            saved = json.loads(pipeline.read_text())
            self.assertEqual(saved["weeks"]["12"]["PIT"]["qb"], "Mason Rudolph")
            self.assertEqual(saved["weeks"]["12"]["GB"]["qb"], "Only Here")
            self.assertEqual(saved["weeks"]["12"]["MIA"]["qb"], "Kyle McCord")
            self.assertIsNone(saved["weeks"]["13"]["LAC"])
            self.assertEqual(saved["weeks"]["13"]["NE"]["qb"], "Tommy DeVito")
            self.assertEqual(json.loads(dashboard.read_text()), saved)
            self.assertEqual(merge_override_docs({"weeks": {"12": {"GB": {"qb": "Only Here"}}}}, doc)["weeks"]["12"]["GB"]["qb"], "Only Here")
            self.assertEqual(save_override_docs(root, doc), [])

    def test_an_explicit_null_clears_the_earlier_override(self):
        payload = {
            "weeks": {
                "12": {"LAC": {"season": 2026, "team": "LAC", "qb": "DJ Uiagalelei", "efficiency": 1}},
                "13": {"LAC": None, "NE": {"season": 2026, "team": "NE", "qb": "Tommy DeVito", "efficiency": 0.67}},
            }
        }
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "qb_starters.json"
            path.write_text(json.dumps(payload))
            self.assertEqual(starter_for(2026, 12, "LAC", path)["qb"], "DJ Uiagalelei")
            self.assertIsNone(starter_for(2026, 13, "LAC", path))
            self.assertIsNone(starter_for(2026, 14, "LAC", path))
            self.assertEqual(starter_for(2026, 13, "NE", path)["qb"], "Tommy DeVito")

    def test_an_override_backup_uses_his_own_games_and_stays_off_parlays_until_four(self):
        import pandas as pd
        from nflboard.logic import build_week
        from tests.test_logic import _game, _row

        def row(pid, name, week, attempts=30, rush_td=1):
            return _row(pid, name, "QB", "BUF", "MIA", week, attempts=attempts, pass_yds=220, carries=2, rush_yds=8, rush_td=rush_td)

        stats = pd.DataFrame(
            [row("rodgers", "Aaron Rodgers", week) for week in (1, 2, 3, 4)]
            + [row("rudolph", "Mason Rudolph", 1, attempts=2, rush_td=0)]
        )
        schedule = pd.DataFrame([
            _game(1, "BUF", "MIA", 20, 17),
            _game(2, "MIA", "BUF", 14, 21),
            _game(3, "BUF", "MIA", 24, 10),
            _game(4, "MIA", "BUF", 17, 20),
            _game(5, "BUF", "MIA", None, None),
        ])
        spec = {
            "season": 2026, "team": "BUF", "qb": "Mason Rudolph", "out": "Aaron Rodgers",
            "note": "Rudolph starting", "careerAttempts": 690, "efficiency": 1,
            "passYdsBeforeDefense": 242.9, "passYds": 252.6, "defenseFactor": 1.04,
        }
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "qb-starters.json"
            path.write_text(json.dumps({"weeks": {"5": {"BUF": spec}}}))
            built = build_week(
                stats, schedule, None, 2026, 5, {},
                starters_path=path, espn_ids={"rodgers": "111", "rudolph": "222"},
            )
        scatter = next(player for player in built["scatter"]["games"]["BUF-MIA"]["players"] if player["n"] == "Mason Rudolph")
        self.assertEqual(scatter["g"], 1)
        self.assertNotEqual(scatter["g"], 690)
        self.assertTrue(scatter["uncertain"])
        self.assertEqual(scatter["careerAttempts"], 690)
        self.assertEqual(scatter["e"], "222")
        self.assertNotEqual(scatter.get("e"), "111")
        self.assertNotIn("Aaron Rodgers", [player["n"] for player in built["scatter"]["games"]["BUF-MIA"]["players"]])
        self.assertNotIn("Mason Rudolph", [leg.get("player") for leg in built["parlays"]["games"]["BUF-MIA"]["legs"]])
        picks = [
            pick for side in built["td"]["games"][0]["sides"] for row in side["rows"]
            for pick in [row.get("confident"), row.get("relativelySafe"), *(row.get("upside") or [])]
            if pick and pick["player"] == "Mason Rudolph"
        ]
        self.assertTrue(picks)
        self.assertTrue(all(pick.get("uncertain") is True for pick in picks))
        self.assertTrue(all(pick.get("espnId") == "222" for pick in picks))

        missing = dict(spec)
        missing["qb"] = "Nobody New"
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "qb-starters.json"
            path.write_text(json.dumps({"weeks": {"5": {"BUF": missing}}}))
            built = build_week(stats, schedule, None, 2026, 5, {}, starters_path=path, espn_ids={"rodgers": "111"})
        scatter = next(player for player in built["scatter"]["games"]["BUF-MIA"]["players"] if player["n"] == "Nobody New")
        self.assertEqual(scatter["g"], 0)
        self.assertTrue(scatter["uncertain"])
        self.assertEqual(scatter["careerAttempts"], 690)
        self.assertNotIn("e", scatter)
        self.assertNotIn("Nobody New", [leg.get("player") for leg in built["parlays"]["games"]["BUF-MIA"]["legs"]])

    def test_an_injured_attempt_leader_does_not_take_the_job(self):
        players = [
            {"pos": "QB", "team": "ARI", "name": "Gardner Minshew", "games": 2, "avg": {"attempts": 26.5}},
            {"pos": "QB", "team": "ARI", "name": "Carson Beck", "games": 1, "avg": {"attempts": 18}},
            {"pos": "QB", "team": "ARI", "name": "Kedon Slovis", "games": 1, "avg": {"attempts": 11}},
        ]
        missing = Path("/tmp/nick-nfl-no-qb-starters.json")
        open_room = starting_quarterbacks(players, 2026, 13, missing)
        self.assertEqual(open_room["ARI"], "Gardner Minshew")
        held = starting_quarterbacks(players, 2026, 13, missing, {"ARI": {"gardner minshew": "Injured Reserve"}})
        self.assertEqual(held["ARI"], "Carson Beck")
