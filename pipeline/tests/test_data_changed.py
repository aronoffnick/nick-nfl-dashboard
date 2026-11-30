import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from data_changed import is_state_only, meaningful_change  # noqa: E402


class DataChangedTest(unittest.TestCase):
    def test_only_as_of_stamps_is_not_a_change(self):
        before = json.dumps({"asOf": "Nov 29, 7:57 PM ET", "legs": [{"price": -110, "asof": "7:57"}]})
        after = json.dumps({"asOf": "Nov 29, 8:27 PM ET", "legs": [{"price": -110, "asof": "8:27"}]})
        self.assertFalse(meaningful_change(before, after, "dashboard/src/data/parlays-wk12.json"))

    def test_a_price_move_is_a_change(self):
        before = json.dumps({"asOf": "a", "legs": [{"price": -110}]})
        after = json.dumps({"asOf": "b", "legs": [{"price": -120}]})
        self.assertTrue(meaningful_change(before, after, "dashboard/src/data/parlays-wk12.json"))

    def test_new_or_unparsable_files_count(self):
        self.assertTrue(meaningful_change(None, "{}", "dashboard/src/data/new.json"))
        self.assertTrue(meaningful_change("{", "{}", "dashboard/src/data/bad.json"))
        self.assertTrue(meaningful_change("a", "b", "pipeline/overrides/qb_starters.txt"))
        self.assertFalse(meaningful_change("same", "same", "x.json"))

    def test_state_and_pick_files_never_deploy_alone(self):
        self.assertTrue(is_state_only("pipeline/state/odds_api_usage.json"))
        self.assertTrue(is_state_only("pipeline/state/last_refresh_slot.json"))
        self.assertTrue(is_state_only("dashboard/src/data/picks-2026.json"))
        self.assertFalse(is_state_only("dashboard/src/data/parlays-wk12.json"))
        self.assertFalse(is_state_only("pipeline/overrides/qb_starters.json"))


if __name__ == "__main__":
    unittest.main()
