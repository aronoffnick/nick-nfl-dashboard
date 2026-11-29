import json
import sys
import tempfile
import unittest
import urllib.parse
from datetime import date, datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from nflboard.logic import NO_SNAPSHOT_GAP, recompute_gaps  # noqa: E402
from odds_api import fill_odds  # noqa: E402
from prices import apply_parlay_prices  # noqa: E402
from team_odds import apply_saved_team_odds  # noqa: E402

KEPT = "Dashboard favors DET by 4.0 but the market favors CHI (51%)"
WHEN = "Nov 29, 1:00 PM ET"
NOW = datetime(2026, 11, 29, 16, 0, tzinfo=timezone.utc)
KICK = "2026-11-29T18:00:00Z"


def leg(priced, player="Jonah Coleman"):
    return {"kind": "prop", "player": player, "market": "Rush yds", "side": "Over", "line": 74.5, "priced": priced}


def game(snapshot, legs, gaps=None):
    payload = {"snapshot": snapshot, "legs": legs, "market": {"moneyline": {}, "spread": "set"}}
    if gaps is not None:
        payload["gaps"] = gaps
    return payload


def attached():
    return {"props_asof": WHEN, "fetched_at": WHEN, "note": "Refreshed from a static getoddy snapshot. Not a live price."}


class GapTest(unittest.TestCase):
    def test_priced_game_with_unpriced_legs_counts_them_and_keeps_later_notes(self):
        priced = game(attached(), [leg(True), leg(False), leg(False, "Nobody")], [NO_SNAPSHOT_GAP, KEPT])
        recompute_gaps(priced)
        self.assertEqual(priced["gaps"], ["2 legs had no book price", KEPT])

        singular = game(attached(), [leg(True), leg(False)], [NO_SNAPSHOT_GAP, KEPT])
        recompute_gaps(singular)
        self.assertEqual(singular["gaps"], ["1 leg had no book price", KEPT])

    def test_priced_game_with_every_leg_priced_drops_the_price_note(self):
        priced = game(attached(), [leg(True), leg(True)], [NO_SNAPSHOT_GAP, KEPT])
        recompute_gaps(priced)
        self.assertEqual(priced["gaps"], [KEPT])

        only_price_note = game(attached(), [leg(True)], ["3 legs had no book price"])
        recompute_gaps(only_price_note)
        self.assertEqual(only_price_note["gaps"], [])

    def test_missing_snapshot_keeps_the_blank_note(self):
        missing = game(
            {"props_asof": None, "game_asof": None, "fetched_at": None, "note": "No price source available. Prices left blank."},
            [leg(False), leg(False)],
            [NO_SNAPSHOT_GAP, KEPT],
        )
        recompute_gaps(missing)
        self.assertEqual(missing["gaps"], [NO_SNAPSHOT_GAP, KEPT])

        no_object = game(None, [leg(True)], [])
        recompute_gaps(no_object)
        self.assertEqual(no_object["gaps"], [NO_SNAPSHOT_GAP])

    def test_either_snapshot_timestamp_counts_as_attached(self):
        props_only = game({"props_asof": WHEN, "fetched_at": None}, [leg(False)], [NO_SNAPSHOT_GAP])
        recompute_gaps(props_only)
        self.assertEqual(props_only["gaps"], ["1 leg had no book price"])

        fetched_only = game({"props_asof": None, "fetched_at": WHEN}, [leg(True)], [NO_SNAPSHOT_GAP])
        recompute_gaps(fetched_only)
        self.assertEqual(fetched_only["gaps"], [])

    def test_a_different_gap_note_is_left_alone(self):
        other = game(attached(), [leg(False), leg(False)], [KEPT])
        recompute_gaps(other)
        self.assertEqual(other["gaps"], [KEPT])

    def test_pricing_step_rewrites_gaps_once_the_snapshot_is_attached(self):
        markets = {"rush_yds": [
            {"player": "Jonah Coleman", "point": 74.5, "over": {"bestAmerican": -110, "bestBook": "fanduel"}},
        ]}
        partial = {
            "snapshot": {"props_asof": None, "fetched_at": None},
            "gaps": [NO_SNAPSHOT_GAP, KEPT],
            "legs": [
                {"kind": "prop", "player": "Jonah Coleman", "market": "Rush yds", "side": "Over", "line": 74.5, "price": None, "priced": False},
                {"kind": "prop", "player": "Nobody", "market": "Rush yds", "side": "Over", "line": 10.5, "price": None, "priced": False},
                {"kind": "prop", "player": "Already", "market": "Rush yds", "side": "Over", "line": 40.5, "price": -120, "priced": True},
            ],
        }
        apply_parlay_prices(partial, markets, WHEN, {}, refresh=True)
        self.assertEqual(partial["snapshot"]["props_asof"], WHEN)
        self.assertEqual(partial["snapshot"]["fetched_at"], WHEN)
        self.assertEqual(partial["gaps"], ["1 leg had no book price", KEPT])

        full = {
            "gaps": [NO_SNAPSHOT_GAP],
            "legs": [
                {"kind": "prop", "player": "Jonah Coleman", "market": "Rush yds", "side": "Over", "line": 74.5, "price": None, "priced": False},
            ],
        }
        apply_parlay_prices(full, markets, WHEN, {}, refresh=True)
        self.assertEqual(full["snapshot"]["fetched_at"], WHEN)
        self.assertEqual(full["gaps"], [])

        blank = {
            "snapshot": {"props_asof": None, "fetched_at": None},
            "gaps": [NO_SNAPSHOT_GAP, KEPT],
            "legs": [
                {"kind": "prop", "player": "Nobody", "market": "Rush yds", "side": "Over", "line": 10.5, "price": None, "priced": False},
            ],
        }
        apply_parlay_prices(blank, {}, WHEN, {}, refresh=False)
        self.assertIsNone(blank["snapshot"]["props_asof"])
        self.assertIsNone(blank["snapshot"]["fetched_at"])
        self.assertEqual(blank["gaps"], [NO_SNAPSHOT_GAP, KEPT])

    def test_odds_api_fill_makes_the_unpriced_count_final(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            kept_partial = "No dashboard margin; favored side taken from the market"
            save_week(root, {
                "BUF-MIA": {
                    "snapshot": {"props_asof": "Nov 29, 10:00 AM ET", "fetched_at": "Nov 29, 10:00 AM ET"},
                    "gaps": ["2 legs had no book price", kept_partial],
                    "legs": [
                        blank_leg("James Cook", 64.5),
                        blank_leg("Ray Davis", 20.5),
                    ],
                },
                "NYJ-NE": {
                    "snapshot": {"props_asof": None, "fetched_at": None, "note": "No price source available. Prices left blank."},
                    "gaps": [NO_SNAPSHOT_GAP, KEPT],
                    "legs": [blank_leg("Breece Hall", 70.5)],
                },
            })

            def handler(url):
                if "/odds?" not in url:
                    return 200, headers(), [
                        event("buf-mia", "Buffalo Bills", "Miami Dolphins"),
                        event("nyj-ne", "New York Jets", "New England Patriots"),
                    ]
                markets = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)["markets"][0]
                if markets == "player_rush_yds":
                    return 200, headers(), {"bookmakers": [book("DraftKings", [market("player_rush_yds", [
                        over("James Cook", 64.5, -115),
                        over("Breece Hall", 70.5, -110),
                    ])])]}
                if markets == "player_rush_yds_alternate":
                    return 200, headers(), {"bookmakers": []}
                raise AssertionError(url)

            self.assertEqual(run(root, handler), 2)
            parlays = json.loads((root / "dashboard" / "src" / "data" / "parlays-wk13.json").read_text())
            partial = parlays["games"]["BUF-MIA"]
            self.assertTrue(partial["legs"][0]["priced"])
            self.assertFalse(partial["legs"][1]["priced"])
            self.assertEqual(partial["gaps"], ["1 leg had no book price", kept_partial])
            filled = parlays["games"]["NYJ-NE"]
            self.assertTrue(filled["legs"][0]["priced"])
            self.assertIsNotNone(filled["snapshot"]["props_asof"])
            self.assertIsNotNone(filled["snapshot"]["fetched_at"])
            self.assertEqual(filled["gaps"], [KEPT])
            self.assertNotIn(NO_SNAPSHOT_GAP, filled["gaps"])

    def test_market_refresh_updates_the_count_after_a_moneyline_is_priced(self):
        board = {
            "market": None,
            "snapshot": attached(),
            "gaps": ["2 legs had no book price", KEPT],
            "legs": [
                {"kind": "ml", "market": "ML", "team": "NE", "price": None, "priced": False},
                {"kind": "prop", "market": "Rec yds", "team": "NE", "player": "Mack Hollins", "price": None, "priced": False},
            ],
        }
        odds = {
            "asOf": WHEN, "source": "ESPN scoreboard odds", "book": "DraftKings",
            "moneyline": {"NE": {"price": -178, "book": "DraftKings"}},
            "spread": {"homeLine": 3.0, "awayLine": -3.0, "NE": {"line": -3.0, "price": -118, "book": "DraftKings"}},
        }
        self.assertGreater(apply_saved_team_odds(board, odds, refresh=True), 0)
        self.assertEqual(board["market"]["moneyline"]["NE"]["price"], -178)
        self.assertTrue(board["legs"][0]["priced"])
        self.assertFalse(board["legs"][1]["priced"])
        self.assertEqual(board["gaps"], ["1 leg had no book price", KEPT])


def blank_leg(player, line):
    return {
        "kind": "prop", "player": player, "team": "BUF", "market": "Rush yds", "side": "Over",
        "line": line, "price": None, "priced": False,
    }


def save_week(root, parlays):
    data = root / "dashboard" / "src" / "data"
    data.mkdir(parents=True)
    games = [
        {"key": key.replace("-", "@"), "kickoffUtc": KICK, "sides": []}
        for key in parlays
    ]
    (data / "td-riskscale-wk13.json").write_text(json.dumps({"season": 2026, "week": 13, "games": games}) + "\n")
    (data / "parlays-wk13.json").write_text(json.dumps({"version": 2, "week": 13, "games": parlays}) + "\n")


def headers():
    return {"x-requests-last": "1", "x-requests-used": "1", "x-requests-remaining": "499"}


def event(event_id, away, home):
    return {"id": event_id, "away_team": away, "home_team": home, "commence_time": KICK}


def book(title, rows):
    return {"key": title.lower(), "title": title, "markets": rows}


def market(key, outcomes):
    return {"key": key, "last_update": "2026-11-29T15:30:00Z", "outcomes": outcomes}


def over(player, point, price):
    return {"name": "Over", "description": player, "price": price, "point": point}


def run(root, handler):
    return fill_odds(
        root,
        weeks=[13],
        config={"key": "test-key", "monthly_cap": 450, "run_cap": 80},
        only_date=date(2026, 11, 29),
        now=NOW,
        fetch=handler,
    )


if __name__ == "__main__":
    unittest.main()
