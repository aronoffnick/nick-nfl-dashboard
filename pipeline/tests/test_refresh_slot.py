import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from refresh_slot import normalize_slot, record_slot, should_skip, slot_already_handled  # noqa: E402

SCRIPT = Path(__file__).resolve().parents[1] / "refresh_slot.py"
SLOT = "2026-11-29T18:30:00.000Z"
NEXT = "2026-11-29T19:00:00.000Z"


def script_env(slot="", state=None, output=None):
    env = {"PATH": os.environ.get("PATH", "")}
    env["REFRESH_SLOT"] = slot
    if state is not None:
        env["REFRESH_SLOT_STATE"] = str(state)
    if output is not None:
        env["GITHUB_OUTPUT"] = str(output)
    return env


class RefreshSlotTest(unittest.TestCase):
    def test_same_slot_is_already_handled(self):
        self.assertTrue(slot_already_handled(SLOT, SLOT))
        self.assertTrue(slot_already_handled(SLOT, {"slot": "2026-11-29T18:30:00Z"}))
        self.assertFalse(slot_already_handled(NEXT, SLOT))

    def test_missing_or_invalid_slot_still_runs(self):
        self.assertFalse(slot_already_handled("", SLOT))
        self.assertFalse(slot_already_handled(None, SLOT))
        self.assertFalse(slot_already_handled("   ", {"slot": SLOT}))
        self.assertFalse(slot_already_handled("$(rm -rf /)", SLOT))
        self.assertFalse(slot_already_handled("2026-11-29T18:23:00.000Z", SLOT))
        self.assertEqual(normalize_slot("not-a-slot"), "")
        self.assertEqual(normalize_slot("2026-11-29T18:30:00.000Z"), SLOT)

    def test_missing_or_corrupt_state_does_not_skip(self):
        with tempfile.TemporaryDirectory() as directory:
            missing = Path(directory) / "last_refresh_slot.json"
            self.assertFalse(should_skip(SLOT, missing))
            missing.write_text("{", encoding="utf-8")
            self.assertFalse(should_skip(SLOT, missing))
            missing.write_text("[]", encoding="utf-8")
            self.assertFalse(should_skip(SLOT, missing))

    def test_recorded_slot_skips_and_a_new_slot_does_not(self):
        with tempfile.TemporaryDirectory() as directory:
            state = Path(directory) / "last_refresh_slot.json"
            self.assertTrue(record_slot(SLOT, state))
            self.assertEqual(json.loads(state.read_text(encoding="utf-8")), {"slot": SLOT})
            self.assertTrue(should_skip(SLOT, state))
            self.assertTrue(should_skip("2026-11-29T18:30:00Z", state))
            self.assertFalse(should_skip(NEXT, state))
            self.assertFalse(should_skip("", state))
            self.assertFalse(record_slot("not-a-slot", state))
            self.assertEqual(json.loads(state.read_text(encoding="utf-8")), {"slot": SLOT})
            self.assertFalse(state.with_suffix(".json.tmp").exists())

    def test_cli_skips_a_handled_slot_and_records_a_new_one(self):
        with tempfile.TemporaryDirectory() as directory:
            state = Path(directory) / "last_refresh_slot.json"
            output = Path(directory) / "github_output.txt"
            state.write_text(json.dumps({"slot": SLOT}) + "\n", encoding="utf-8")
            skipped = subprocess.run(
                [sys.executable, str(SCRIPT)],
                env=script_env(SLOT, state, output),
                check=True,
                capture_output=True,
                text=True,
            )
            self.assertEqual(output.read_text(encoding="utf-8"), f"skip=true\nslot={SLOT}\n")
            self.assertIn(SLOT, skipped.stderr)
            self.assertNotIn("skip=", skipped.stdout)

            output.unlink()
            blank = subprocess.run(
                [sys.executable, str(SCRIPT)],
                env=script_env("", state, output),
                check=True,
                capture_output=True,
                text=True,
            )
            self.assertEqual(output.read_text(encoding="utf-8"), "skip=false\nslot=\n")
            self.assertEqual(blank.stdout, "")

            fresh = Path(directory) / "fresh.json"
            recorded = subprocess.run(
                [sys.executable, str(SCRIPT), "--record"],
                env=script_env(NEXT, fresh),
                check=True,
                capture_output=True,
                text=True,
            )
            self.assertEqual(recorded.stdout, "")
            self.assertEqual(json.loads(fresh.read_text(encoding="utf-8")), {"slot": NEXT})
            self.assertTrue(should_skip(NEXT, fresh))


if __name__ == "__main__":
    unittest.main()
