import json
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from nflboard.board import (  # noqa: E402
    board_document,
    merge_games,
    odds_for,
    scale_board_pick,
    slate_from_week,
    week_needs_freeze,
)


def game(game_id, kickoff, pick, locked=False):
    row = {
        "id": game_id,
        "away": "KC",
        "home": "LAR",
        "kickoff": kickoff,
        "neutral": False,
        "locked": locked,
        "pick": pick,
        "odds": {"book": "DraftKings"},
    }
    if locked:
        row["lockedAt"] = "2026-12-04T01:15:00Z"
    return row


class BoardMergeTest(unittest.TestCase):
    def test_open_games_take_the_fresh_pick_and_passed_games_lock(self):
        now = datetime(2026, 12, 5, 18, 0, tzinfo=timezone.utc)
        previous = {"games": [
            game("open", "2026-12-07T18:00:00Z", {"winnerAbbr": "OLD", "margin": 1}),
            game("live", "2026-12-04T01:15:00Z", {"winnerAbbr": "KC", "margin": 2.5}),
            game("kept", "2026-12-04T01:15:00Z", {"winnerAbbr": "BUF", "margin": 3}, locked=True),
        ]}
        fresh = [
            game("open", "2026-12-07T18:00:00Z", {"winnerAbbr": "NEW", "margin": 4}),
            game("live", "2026-12-04T01:15:00Z", {"winnerAbbr": "RECOMPUTED", "margin": 9}),
            game("kept", "2026-12-04T01:15:00Z", {"winnerAbbr": "RECOMPUTED", "margin": 9}),
            game("missed", "2026-12-04T01:15:00Z", {"winnerAbbr": "LATE", "margin": 8}),
        ]
        merged = {row["id"]: row for row in merge_games(previous, fresh, now)}
        self.assertEqual(merged["open"]["pick"]["winnerAbbr"], "NEW")
        self.assertFalse(merged["open"]["locked"])
        self.assertEqual(merged["live"]["pick"]["winnerAbbr"], "KC")
        self.assertTrue(merged["live"]["locked"])
        self.assertEqual(merged["live"]["lockedAt"], "2026-12-05T18:00:00Z")
        self.assertEqual(merged["kept"]["pick"]["winnerAbbr"], "BUF")
        self.assertTrue(merged["kept"]["locked"])
        self.assertIsNone(merged["missed"]["pick"])
        self.assertTrue(merged["missed"]["locked"])
        self.assertIn("kickoff passed", merged["missed"]["lockReason"])

    def test_document_uses_the_schema_and_an_iso_timestamp(self):
        stamp = datetime(2026, 12, 1, 19, 40, tzinfo=timezone.utc)
        document = board_document(2026, 13, [game("1", "2026-12-04T01:15:00Z", {"winnerAbbr": "KC"})], stamp)
        self.assertEqual(document["schemaVersion"], 1)
        self.assertEqual(document["generatedAt"], "2026-12-01T19:40:00Z")
        self.assertEqual(document["defaults"]["halfLife"], 3)
        self.assertEqual(document["week"], 13)

    def test_odds_follow_the_posted_side_and_a_finished_week_without_a_file_is_skipped(self):
        odds = odds_for({
            "asOf": "Dec 1, 9:33 AM ET",
            "games": {
                "WAS-TEN": {
                    "book": "DraftKings",
                    "asOf": "Dec 1, 9:33 AM ET",
                    "moneyline": {"WAS": {"price": 120}, "TEN": {"price": -140}},
                    "spread": {"homeLine": 2.5, "awayLine": -2.5, "WAS": {"price": -110}, "TEN": {"price": -110}},
                },
            },
        }, "WAS", "TEN")
        self.assertEqual(odds["moneyline"]["away"], 120)
        self.assertEqual(odds["spread"]["homeLine"], 2.5)
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            data = root / "dashboard" / "src" / "data"
            data.mkdir(parents=True)
            (data / "td-riskscale-wk12.json").write_text(json.dumps({
                "games": [{"key": "GB@LAR", "espnEventId": "1", "kickoffUtc": "2026-11-24T01:15Z"}],
            }))
            now = datetime(2026, 12, 1, tzinfo=timezone.utc)
            self.assertFalse(week_needs_freeze(root, 12, now))
            (data / "board-wk12.json").write_text("{}")
            self.assertTrue(week_needs_freeze(root, 12, now))
            self.assertEqual(slate_from_week(root, 12)[0]["away"], "GB")
            self.assertEqual(slate_from_week(root, 12)[0]["kickoff"], "2026-11-24T01:15:00Z")

    def test_quarterback_scales_move_the_unadjusted_pick(self):
        base = {
            "winnerAbbr": "NO", "winnerId": "18", "margin": 0.5, "tie": False,
            "awayPoints": 21, "homePoints": 21.5, "pWin": 0.52, "source": "pre-kickoff",
        }
        saints = scale_board_pick(base, away_scale=1, home_scale=0.8263, away_abbr="GB", home_abbr="NO", away_id="9", home_id="18")
        self.assertEqual(saints["winnerAbbr"], "GB")
        self.assertGreater(saints["margin"], 0.5)
        self.assertEqual(saints["awayPoints"], 21)
        self.assertLess(saints["homePoints"], 21.5)

        steelers = scale_board_pick(
            {"winnerAbbr": "PIT", "winnerId": "23", "margin": 1.5, "tie": False, "awayPoints": 21, "homePoints": 22.5, "source": "pre-kickoff"},
            home_scale=0.946, away_abbr="HOU", home_abbr="PIT", away_id="34", home_id="23",
        )
        self.assertLess(steelers["margin"], 1.0)

        bills = scale_board_pick(
            {"winnerAbbr": "BUF", "winnerId": "2", "margin": 3, "tie": False, "awayPoints": 24, "homePoints": 21, "source": "pre-kickoff"},
            home_scale=0.803, away_abbr="BUF", home_abbr="NE", away_id="2", home_id="17",
        )
        self.assertEqual(bills["winnerAbbr"], "BUF")
        self.assertGreater(bills["margin"], 4.5)
        self.assertLess(bills["homePoints"], 21)


if __name__ == "__main__":
    unittest.main()
