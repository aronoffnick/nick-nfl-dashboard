import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import run as run_mod  # noqa: E402
from tests.test_logic import _row, frames  # noqa: E402


class Clock(datetime):
    @classmethod
    def now(cls, tz=None):
        stamp = datetime(2026, 11, 3, 11, 23)
        return stamp.replace(tzinfo=tz) if tz else stamp


class RunTest(unittest.TestCase):
    def test_auto_rescores_the_finished_week_before_building_the_next(self):
        stats, schedule = frames()
        schedule = schedule.copy()
        schedule["game_id"] = schedule["week"].map(lambda week: f"g{week}")
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            data = root / "dashboard" / "src" / "data"
            data.mkdir(parents=True)
            (data / "scatter-wk4.json").write_text(json.dumps({"games": {"BUF-MIA": {"players": []}}}) + "\n")
            seen = []
            original = run_mod.build_one

            def spy(*args, **kwargs):
                week = kwargs.get("week", args[5])
                if int(week) == 5:
                    seen.append(json.loads((data / "calibration-wk4.json").read_text()))
                return original(*args, **kwargs)

            def frames_only(*_args, **_kwargs):
                return stats, schedule, None, {}

            def down(*_args, **_kwargs):
                raise SystemExit("no espn")

            argv = ["run.py", "--auto", "--season", "2026", "--root", str(root)]
            with patch.object(sys, "argv", argv), \
                    patch("nflboard.logic.datetime", Clock), \
                    patch.object(run_mod, "load_frames", frames_only), \
                    patch.object(run_mod, "build_one", spy), \
                    patch("nflboard.availability.fetch_availability", down):
                output = io.StringIO()
                with redirect_stdout(output):
                    run_mod.main()
            self.assertEqual(len(seen), 1)
            self.assertEqual(seen[0]["gamesScored"], seen[0]["gamesOnSlate"])
            self.assertEqual(seen[0]["gamesScored"], 1)
            self.assertIs(seen[0]["partial"], False)
            payload = json.loads(output.getvalue().strip().splitlines()[-1])
            self.assertEqual(payload["rescored"], [4])
            self.assertEqual(payload["weeks"][0]["week"], 5)

    def test_build_one_drops_ir_and_a_failed_fetch_keeps_the_player(self):
        stats, schedule = frames()
        extra = [_row("backup", "Backup Passer", "QB", "BUF", "MIA", week, attempts=8, pass_yds=40, rush_td=0) for week in (1, 2, 3, 4)]
        import pandas as pd
        stats = pd.concat([stats, pd.DataFrame(extra)], ignore_index=True)

        def names(root):
            scatter = json.loads((root / "dashboard/src/data/scatter-wk5.json").read_text())
            td = json.loads((root / "dashboard/src/data/td-riskscale-wk5.json").read_text())
            parlays = json.loads((root / "dashboard/src/data/parlays-wk5.json").read_text())
            scatter_names = [player["n"] for player in scatter["games"]["BUF-MIA"]["players"]]
            td_names = [
                pick["player"]
                for game in td["games"]
                for side in game["sides"]
                for row in side["rows"]
                for pick in [row.get("confident"), row.get("relativelySafe"), *(row.get("upside") or [])]
                if pick
            ]
            leg_names = [leg.get("player") for leg in parlays["games"]["BUF-MIA"]["legs"]]
            return scatter_names, td_names, leg_names

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            run_mod.build_one(root, stats, schedule, None, 2026, 5, availability={"BUF": {"alpha back": "Injured Reserve"}})
            scatter_names, td_names, leg_names = names(root)
            self.assertNotIn("Alpha Back", scatter_names)
            self.assertNotIn("Alpha Back", td_names)
            self.assertNotIn("Alpha Back", leg_names)
            self.assertNotIn("Backup Passer", scatter_names)
            self._assert_features_written(root)

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)

            def down(*_args, **_kwargs):
                raise SystemExit("espn down")

            output = io.StringIO()
            with patch("nflboard.availability.fetch_availability", down), redirect_stdout(output):
                run_mod.build_one(root, stats, schedule, None, 2026, 5)
            self.assertIn("will not drop injured players", output.getvalue())
            scatter_names, td_names, leg_names = names(root)
            self.assertIn("Alpha Back", scatter_names)
            self.assertIn("Alpha Back", td_names)
            self.assertIn("Alpha Back", leg_names)
            self.assertNotIn("Backup Passer", scatter_names)
            self.assertNotIn("Backup Passer", td_names)
            self.assertNotIn("Backup Passer", leg_names)
            self._assert_features_written(root)

    def _assert_features_written(self, root):
        payload = json.loads((root / "dashboard/src/data/features-wk5.json").read_text())
        self.assertIs(payload["enabled"], False)
        self.assertEqual(payload["week"], 5)
        self.assertTrue(payload["players"])
        self.assertTrue(all(row["boost"] == 1.0 for row in payload["players"]))
        self.assertTrue(all(value == 0 for value in payload["weights"].values()))


if __name__ == "__main__":
    unittest.main()
