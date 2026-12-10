import unittest

from nflboard.game_predict import apply_pick, finish_margin, normal_cdf, qb1_situation


def game(abbr, passer, attempts, points_for, points_against):
    return {
        "date": "2026-11-01T18:00:00Z",
        "away": {"abbr": "OTHER", "points": points_against, "playerBox": {"players": []}},
        "home": {
            "abbr": abbr,
            "points": points_for,
            "playerBox": {"players": [{"name": passer, "passAtt": attempts}]},
        },
    }


class GamePredictTest(unittest.TestCase):
    def test_phi_and_the_blend(self):
        self.assertAlmostEqual(normal_cdf(0), 0.5, places=6)
        self.assertGreater(normal_cdf(0.16), 0.5)
        done = finish_margin(1.0, -2.0, "HOME", "AWAY")
        self.assertAlmostEqual(done["blendedMargin"], 0.25 * 1 + 0.75 * 2)
        self.assertEqual(done["pickType"], "pick")
        self.assertEqual(done["spreadAtPick"], "HOME -2")
        toss = finish_margin(0.2, -0.2, "HOME", "AWAY")
        self.assertEqual(toss["pickType"], "no-pick")
        self.assertIsNone(toss["winnerAbbr"])
        self.assertFalse(toss["tie"])
        bare = finish_margin(4.0, None, "HOME", "AWAY")
        self.assertTrue(bare["modelOnly"])
        self.assertEqual(bare["pickType"], "no-pick")

    def test_herbert_week_12_is_a_three_point_downgrade_and_week_13_is_not(self):
        games = [game("LAC", "Justin Herbert", 274, 24, 17), game("LAC", "DJ Uiagalelei", 7, 10, 20)]
        week12 = qb1_situation("LAC", 12, games)
        week13 = qb1_situation("LAC", 13, games)
        self.assertEqual(week12["downgrade"], 3.0)
        self.assertEqual(week12["qb1"], "Justin Herbert")
        self.assertEqual(week13["downgrade"], 0.0)
        cousins = [game("MIN", "Kirk Cousins", 384, 20, 17)]
        self.assertEqual(qb1_situation("MIN", 12, cousins)["downgrade"], 0.0)
        questionable = qb1_situation("LAC", 13, games, status="Questionable")
        self.assertEqual(questionable["downgrade"], 0.0)
        self.assertTrue(questionable["uncertain"])

    def test_the_downgrade_hits_the_model_margin_before_the_blend(self):
        games = [game("LAC", "Justin Herbert", 200, 21, 14)]
        pick = apply_pick(
            {"modelMargin": 4.0, "awayPoints": 20, "homePoints": 24, "source": "pre-kickoff"},
            "LAC",
            "KC",
            12,
            games,
            {"spread": {"homeLine": -3.0}, "asOf": "Dec 1, 9:00 AM ET"},
            home_id="KC",
            away_id="LAC",
        )
        self.assertAlmostEqual(pick["modelMargin"], 4.0)
        self.assertAlmostEqual(pick["blendedMargin"], 0.25 * 4 + 0.75 * 3)
        self.assertEqual(pick["qb1Out"]["away"], 3.0)
        bare = apply_pick(
            {"modelMargin": 4.0, "awayPoints": 20, "homePoints": 24, "source": "pre-kickoff"},
            "LAC",
            "KC",
            12,
            games,
            None,
        )
        self.assertAlmostEqual(bare["modelMargin"], 7.0)
        self.assertEqual(pick["spreadAtPick"], "KC -3")
        self.assertEqual(pick["rulesVersion"], "v3-2026-12-04")


if __name__ == "__main__":
    unittest.main()
