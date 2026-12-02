import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pandas as pd  # noqa: E402

from nflboard.features import (  # noqa: E402
    BOOST_HI,
    BOOST_LO,
    DEFAULT_WEIGHTS,
    FEATURE_HI,
    FEATURE_LO,
    MOMENTUM_NET_CAP,
    PER_FEATURE_CAP,
    WEIGHTS_PATH,
    build_features,
    combine_boost,
    feature_multiplier,
    load_features,
    signal_parts,
    signal_score,
    trend_arrows,
    write_features,
)
from nflboard.logic import build_week, name_key  # noqa: E402
from nflboard.momentum import NET_CAP  # noqa: E402
from tests.test_logic import _board_signature, frames  # noqa: E402

DASHBOARD = Path(__file__).resolve().parents[2] / "dashboard"


def _logs_player(position, logs, defense):
    usage_js = "passAtt" if position == "QB" else "carries" if position in {"RB", "FB"} else "targets"
    usage = "attempts" if position == "QB" else usage_js
    output = "passYds" if position == "QB" else "rushYds" if position in {"RB", "FB"} else "recYds"
    touchdowns = []
    for game in logs:
        if position == "QB":
            touchdowns.append(game.get("rushTD"))
        else:
            rush, rec = game.get("rushTD"), game.get("recTD")
            touchdowns.append(None if rush is None or rec is None else rush + rec)
    return {
        "pos": position,
        "position": position,
        "series": {
            usage: [game.get(usage_js) for game in logs],
            output: [game.get(output) for game in logs],
            "td": touchdowns,
        },
        "stats": {output: {"defense": defense}},
    }


def _js_scores(players):
    script = (
        "import { betSignalScore } from './src/props/signals.js'\n"
        "import { readFileSync } from 'node:fs'\n"
        "const cases = JSON.parse(readFileSync(process.argv[1], 'utf8'))\n"
        "process.stdout.write(JSON.stringify(cases.map(player => betSignalScore(player))))\n"
    )
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "cases.json"
        path.write_text(json.dumps(players))
        result = subprocess.run(
            ["node", "--input-type=module", "-e", script, str(path)],
            cwd=DASHBOARD,
            check=True,
            capture_output=True,
            text=True,
        )
    return json.loads(result.stdout)


def _stat_row(pid, name, pos, week, **stats):
    row = {
        "player_id": pid, "player_display_name": name, "position": pos, "season": 2026, "week": week,
        "season_type": "REG", "game_id": f"2026_{week}_BUF", "team": "BUF", "opponent_team": "MIA",
        "attempts": 0, "passing_yards": 0, "passing_tds": 0, "carries": 0, "rushing_yards": 0,
        "rushing_tds": 0, "receptions": 2, "targets": 0, "receiving_yards": 0, "receiving_tds": 0,
    }
    row.update(stats)
    return row


class FeatureTest(unittest.TestCase):
    def test_weights_file_is_off_and_documents_the_caps(self):
        payload = json.loads(WEIGHTS_PATH.read_text())
        self.assertIs(payload["enabled"], False)
        self.assertEqual(payload["caps"]["perFeature"], PER_FEATURE_CAP)
        self.assertEqual(payload["caps"]["combined"], [BOOST_LO, BOOST_HI])
        self.assertEqual(payload["caps"]["momentumNet"], MOMENTUM_NET_CAP)
        self.assertEqual(payload["caps"]["momentumNet"], NET_CAP)
        self.assertEqual(set(payload["weights"]), set(DEFAULT_WEIGHTS))
        self.assertTrue(all(value == 0 for value in payload["weights"].values()))
        notes = " ".join(payload["notes"])
        self.assertIn("0.95", notes)
        self.assertIn("1.05", notes)
        self.assertIn("0.90", notes)
        self.assertIn("1.10", notes)
        self.assertIn("8%", notes)

    def test_each_feature_stays_inside_five_percent_and_the_product_stays_inside_ten(self):
        self.assertEqual(feature_multiplier(0, 100), 1.0)
        self.assertEqual(feature_multiplier(0.125, 0.25), 1.03125)
        self.assertEqual(feature_multiplier(10, 1), FEATURE_HI)
        self.assertEqual(feature_multiplier(-10, 1), FEATURE_LO)
        self.assertEqual(feature_multiplier(10, -1), FEATURE_LO)
        self.assertEqual(feature_multiplier(-10, -1), FEATURE_HI)
        scores = {key: 10 for key in DEFAULT_WEIGHTS}
        weights = {key: 10 for key in DEFAULT_WEIGHTS}
        self.assertEqual(combine_boost(scores, {"signal": 10}, True), FEATURE_HI)
        self.assertEqual(combine_boost({"signal": 10, "trendUsage": 10}, {"signal": 10, "trendUsage": 10}, True), BOOST_HI)
        self.assertEqual(combine_boost(scores, weights, True), BOOST_HI)
        self.assertEqual(combine_boost({key: -10 for key in DEFAULT_WEIGHTS}, weights, True), BOOST_LO)
        self.assertEqual(combine_boost(scores, {key: 0 for key in DEFAULT_WEIGHTS}, True), 1.0)
        self.assertEqual(combine_boost(scores, weights, False), 1.0)
        self.assertEqual(BOOST_LO, 0.90)
        self.assertEqual(BOOST_HI, 1.10)
        self.assertAlmostEqual(FEATURE_HI - 1, PER_FEATURE_CAP)
        self.assertAlmostEqual(1 - FEATURE_LO, PER_FEATURE_CAP)

    def test_flag_off_boost_is_one_and_baseline_output_matches(self):
        stats, schedule = frames()
        base = build_week(stats, schedule, None, 2026, 5, {})
        saved = build_features(stats, schedule, None, None, 2026, 5)
        self.assertFalse(saved.enabled)
        self.assertTrue(all(float(weight) == 0 for weight in saved.weights.values()))
        self.assertTrue(all(row["boost"] == 1.0 for row in saved.values()))
        built = build_week(stats, schedule, None, 2026, 5, {}, features=saved)
        self.assertEqual(_board_signature(built), _board_signature(base))
        forced = build_features(
            stats, schedule, None, None, 2026, 5,
            weights={"enabled": False, "weights": {key: 5 for key in DEFAULT_WEIGHTS}},
        )
        self.assertTrue(all(row["boost"] == 1.0 for row in forced.values()))
        self.assertEqual(_board_signature(build_week(stats, schedule, None, 2026, 5, {}, features=forced)), _board_signature(base))
        zeros = build_features(
            stats, schedule, None, None, 2026, 5,
            weights={"enabled": True, "weights": {key: 0 for key in DEFAULT_WEIGHTS}},
        )
        self.assertTrue(zeros.enabled)
        self.assertTrue(all(row["boost"] == 1.0 for row in zeros.values()))
        self.assertEqual(_board_signature(build_week(stats, schedule, None, 2026, 5, {}, features=zeros)), _board_signature(base))

        with tempfile.TemporaryDirectory() as folder:
            path = write_features(Path(folder), saved)
            loaded = load_features(json.loads(path.read_text()))
        self.assertEqual(set(loaded), set(saved))
        self.assertFalse(loaded.enabled)
        self.assertTrue(all(loaded[key]["boost"] == 1.0 for key in saved))
        for key in saved:
            self.assertAlmostEqual(loaded[key]["signal"], saved[key]["signal"], places=9)

    def test_signal_score_matches_the_javascript_bet_signal(self):
        rising = [
            {"carries": 10, "rushYds": 40, "rushTD": 0, "recTD": 0},
            {"carries": 10, "rushYds": 40, "rushTD": 1, "recTD": 0},
            {"carries": 10, "rushYds": 40, "rushTD": None, "recTD": 0},
            {"carries": 12, "rushYds": 50, "rushTD": 1, "recTD": 0},
            {"carries": 13, "rushYds": 55, "rushTD": 0, "recTD": 0},
            {"carries": 14, "rushYds": 60, "rushTD": 1, "recTD": 1},
        ]
        bounce = [
            {"targets": 10, "recYds": 80, "rushTD": 1, "recTD": 0},
            {"targets": 10, "recYds": 80, "rushTD": 0, "recTD": 0},
            {"targets": 10, "recYds": 80, "rushTD": 0, "recTD": 0},
            {"targets": 10, "recYds": 40, "rushTD": 0, "recTD": 0},
            {"targets": 9, "recYds": 40, "rushTD": 0, "recTD": 0},
            {"targets": 9, "recYds": 40, "rushTD": 0, "recTD": 0},
        ]
        short = [
            {"passAtt": 30, "passYds": 250, "rushTD": 1, "recTD": 0},
            {"passAtt": 32, "passYds": 260, "rushTD": 0, "recTD": 0},
            {"passAtt": 28, "passYds": 240, "rushTD": 1, "recTD": 0},
        ]
        cases = [
            ("RB", rising, {"adjusted": True, "factor": 1.08}),
            ("WR", bounce, {"adjusted": True, "factor": 1.04}),
            ("QB", short, {"adjusted": False, "factor": 1.2}),
        ]
        js_players = []
        py_players = []
        for position, logs, defense in cases:
            output = "passYds" if position == "QB" else "rushYds" if position == "RB" else "recYds"
            js_players.append({"position": position, "logs": logs, "stats": {output: {"defense": defense}}})
            py_players.append(_logs_player(position, logs, defense))
        expected = _js_scores(js_players)
        for player, score in zip(py_players, expected):
            self.assertAlmostEqual(signal_score(player), score, places=9)
        self.assertGreater(expected[0], 4)
        self.assertTrue(signal_parts(py_players[1])["bounce"])
        self.assertFalse(signal_parts(py_players[1])["favorable"])
        self.assertFalse(signal_parts(py_players[2])["rising"])
        self.assertFalse(signal_parts(py_players[2])["favorable"])

    def test_trend_arrows_follow_the_last_three_games(self):
        mild = {
            "pos": "RB",
            "series": {
                "carries": [20, 20, 20, 21, 21, 21],
                "rushYds": [50, 50, 50, 45, 45, 45],
                "td": [0, 0, 0, 0, 0, 0],
            },
        }
        self.assertEqual(trend_arrows(mild), {"usage": "up", "output": "down"})
        self.assertFalse(signal_parts(mild)["rising"])
        self.assertFalse(signal_parts(mild)["outputRising"])
        flat = {
            "pos": "WR",
            "series": {"targets": [8, 8, 8, 8, 8, 8], "recYds": [40, 40, 40, 40, 40, 40], "td": [0, 0, 0, 0, 0, 0]},
        }
        self.assertEqual(trend_arrows(flat), {"usage": "down", "output": "down"})
        short = {"pos": "QB", "series": {"attempts": [30, 32, 28], "passYds": [200, 210, 190], "td": [0, 1, 0]}}
        self.assertEqual(trend_arrows(short), {"usage": "down", "output": "down"})

    def test_rb_breakout_negatives_are_stored_and_receiver_flags_stay_out_of_the_boost(self):
        rows = []
        plays = []
        for week in range(1, 5):
            rows.append(_stat_row("rb", "Goal Line Back", "RB", week, carries=6, targets=2, rushing_yards=25, receiving_yards=10))
            rows.append(_stat_row("wr", "Wideout", "WR", week, targets=8, receiving_yards=15, receptions=4))
            rows.append(_stat_row("te", "End", "TE", week, targets=5, receiving_yards=12, receptions=3))
            rows.append(_stat_row("qb1", "Old Passer", "QB", week, attempts=35, passing_yards=250))
            plays.append({"season_type": "REG", "week": week, "posteam": "BUF", "yardline_100": 8, "rush_attempt": 1, "pass_attempt": 0, "rusher_player_id": "rb", "receiver_player_id": None})
            plays.append({"season_type": "REG", "week": week, "posteam": "BUF", "yardline_100": 40, "rush_attempt": 1, "pass_attempt": 0, "rusher_player_id": "other", "receiver_player_id": None})
        rows.append(_stat_row("rb", "Goal Line Back", "RB", 5, carries=6, targets=2, rushing_yards=90, receiving_yards=80, rushing_tds=2))
        rows.append(_stat_row("wr", "Wideout", "WR", 5, targets=8, receiving_yards=15, receptions=4))
        rows.append(_stat_row("te", "End", "TE", 5, targets=5, receiving_yards=12, receptions=3))
        rows.append(_stat_row("qb2", "New Passer", "QB", 5, attempts=35, passing_yards=240))
        plays.append({"season_type": "REG", "week": 5, "posteam": "BUF", "yardline_100": 8, "rush_attempt": 1, "pass_attempt": 0, "rusher_player_id": "rb", "receiver_player_id": None})
        plays.append({"season_type": "REG", "week": 5, "posteam": "BUF", "yardline_100": 40, "rush_attempt": 1, "pass_attempt": 0, "rusher_player_id": "other", "receiver_player_id": None})
        schedule = pd.DataFrame([
            {"season": 2026, "game_type": "REG", "week": week, "away_team": "BUF", "home_team": "MIA",
             "away_score": 7 if week < 6 else None, "home_score": 31 if week < 6 else None,
             "gameday": "2026-09-07", "gametime": "13:00"}
            for week in range(1, 7)
        ])
        table = build_features(
            pd.DataFrame(rows), schedule, pd.DataFrame(plays), None, 2026, 6,
            weights={"enabled": True, "weights": {**DEFAULT_WEIGHTS, "breakout": 10}},
        )
        back = table[("BUF", name_key("Goal Line Back"))]
        self.assertEqual(back["breakout"]["negative"], {"underdogBy3": 0.76, "priorSpike": 0.63, "qbChange": 0.82})
        self.assertTrue(back["breakout"]["ranked"])
        self.assertFalse(back["breakout"]["metadataOnly"])
        self.assertGreater(back["scores"]["breakout"], 0)
        self.assertEqual(back["boost"], FEATURE_HI)
        for name in ("Wideout", "End"):
            skill = table[("BUF", name_key(name))]
            self.assertTrue(skill["breakout"]["metadataOnly"])
            self.assertFalse(skill["breakout"]["ranked"])
            self.assertIn("low baseline", skill["breakout"]["flags"])
            self.assertNotIn("breakout", skill["scores"])
            self.assertEqual(skill["boost"], 1.0)


if __name__ == "__main__":
    unittest.main()
