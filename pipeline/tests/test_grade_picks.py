import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from nflboard.grade_picks import grade_picks, merge_pick_files  # noqa: E402
from nflboard.store import write_json  # noqa: E402


def history_game(gid, week, away, home, away_pts, home_pts, players=None):
    away_players, home_players = players or ([], [])
    return {
        "id": gid,
        "week": week,
        "away": {"abbr": away, "points": away_pts, "playerBox": {"players": away_players}},
        "home": {"abbr": home, "points": home_pts, "playerBox": {"players": home_players}},
    }


class GradePicksTest(unittest.TestCase):
    def test_monday_night_board_results_and_props_grade_from_history(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data = root / "dashboard" / "src" / "data"
            data.mkdir(parents=True)
            write_json(data / "history-2026.json", {"games": [
                history_game("401873123", 14, "PIT", "JAX", 9, 27, (
                    [],
                    [{"name": "Travis Etienne", "rushYds": 88, "rec": 2, "recYds": 11, "rushTD": 1, "recTD": 0}],
                )),
                history_game("401873139", 15, "NE", "KC", 23, 20),
                history_game("401873155", 16, "NYG", "DET", None, None),
            ]})
            write_json(data / "board-wk14.json", {"week": 14, "games": [{
                "id": "401873123", "away": "PIT", "home": "JAX",
                "pick": {"winnerAbbr": "JAX", "winnerId": "30", "margin": 5.6, "pickType": "pick"},
            }]})
            write_json(data / "picks-2026.json", {
                "season": 2026,
                "props": [{
                    "id": "401873123:1:rushYds",
                    "week": 14,
                    "player": "Travis Etienne",
                    "team": "JAX",
                    "position": "RB",
                    "stat": "rushYds",
                    "line": 70.5,
                    "side": "Over",
                    "result": "Pending",
                }],
                "board": [
                    {"id": "401873123", "week": 14, "away": "PIT", "home": "JAX", "margin": 8.95},
                    {"id": "401873139", "week": 15, "away": "NE", "home": "KC", "winnerAbbr": "KC", "margin": 9.7},
                    {"id": "401873155", "week": 16, "away": "NYG", "home": "DET", "winnerAbbr": "DET", "margin": 6.8},
                    {"id": "done", "week": 14, "away": "MIN", "home": "NE", "winnerAbbr": "MIN", "result": "W"},
                ],
                "moneylines": [
                    {"id": "401873139", "week": 15, "away": "NE", "home": "KC", "team": "KC", "result": "Pending"},
                    {"id": "401873155", "week": 16, "away": "NYG", "home": "DET", "team": "DET", "result": "Pending"},
                ],
            })
            summary = grade_picks(root, 2026)
            saved = json.loads((data / "picks-2026.json").read_text())
            self.assertTrue(summary["changed"])
            self.assertEqual(saved["props"][0]["result"], "Win")
            board = {row["id"]: row for row in saved["board"]}
            self.assertEqual(board["401873123"]["winnerAbbr"], "JAX")
            self.assertEqual(board["401873123"]["result"], "W")
            self.assertEqual(board["401873139"]["result"], "L")
            self.assertIsNone(board["401873155"].get("result"))
            self.assertEqual(board["done"]["result"], "W")
            money = {row["id"]: row for row in saved["moneylines"]}
            self.assertEqual(money["401873139"]["result"], "Loss")
            self.assertEqual(money["401873155"]["result"], "Pending")

    def test_merge_keeps_settled_results_and_stored_props(self):
        current = {
            "season": 2026,
            "props": [{"id": "p1", "result": "Win"}],
            "board": [{"id": "g1", "result": "W", "winnerAbbr": "KC"}],
            "moneylines": [{"id": "g1", "result": "Win"}],
        }
        incoming = {
            "season": 2026,
            "props": [],
            "board": [{"id": "g1", "winnerAbbr": "KC"}],
            "moneylines": [{"id": "g1", "result": "Pending"}],
        }
        merged = merge_pick_files(current, incoming)
        self.assertEqual(merged["props"][0]["id"], "p1")
        self.assertEqual(merged["board"][0]["result"], "W")
        self.assertEqual(merged["moneylines"][0]["result"], "Win")


if __name__ == "__main__":
    unittest.main()
