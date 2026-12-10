"""Priced parlays keep their quotes and cannot cite a missing leg."""
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from nflboard.breakouts_board import guard_active_week  # noqa: E402
from nflboard.store import (  # noqa: E402
    _merge_parlays,
    backfill_parlay_game,
    dangling_card_ids,
    drop_ruled_out_legs,
    require_card_leg_ids,
)
from nflboard.value import MARKET_SHRINK, shrink_prob_to_market  # noqa: E402


class ParlayIntegrityTest(unittest.TestCase):
    def test_fill_backfills_model_fields_and_rejects_dangling_ids(self):
        existing = {
            "version": 2,
            "games": {
                "GB-NO": {
                    "game": "GB-NO",
                    "away": "GB",
                    "home": "NO",
                    "legs": [
                        {"id": "prop:kept", "kind": "prop", "player": "Jordan Love", "team": "GB", "pos": "QB", "market": "Pass yds", "side": "Over", "line": 240.5, "p": 0.56, "rating": 56, "price": -110, "priced": True, "book": "DraftKings"},
                        {"id": "prop:other", "kind": "prop", "player": "Chris Olave", "team": "NO", "pos": "WR", "market": "Rec yds", "side": "Over", "line": 60.5, "p": 0.54, "rating": 54, "price": -115, "priced": True, "book": "FanDuel"},
                    ],
                    "safe_overlap_cards": [{
                        "label": "2-LEG PARLAY 1",
                        "legs": ["prop:kept", "prop:gone"],
                        "combined": 0.3,
                        "independent": 0.3,
                    }],
                    "corr": {},
                },
            },
        }
        generated = {
            "version": 2,
            "games": {
                "GB-NO": {
                    "legs": [{
                        "id": "prop:kept",
                        "player": "Jordan Love",
                        "team": "GB",
                        "market": "Pass yds",
                        "side": "Over",
                        "line": 240.5,
                        "mu": 251.2,
                        "sigma": 48.0,
                        "modelP": 0.56,
                        "sigmaSource": "player",
                        "sigmaN": 8,
                        "modelLine": 240.5,
                        "pLine": 240.5,
                        "normalP": 0.58,
                    }],
                    "corr": {"prop:kept|prop:other": 0.4},
                    "corrDetail": {},
                },
            },
        }
        self.assertTrue(dangling_card_ids(existing["games"]["GB-NO"]))
        with self.assertRaises(ValueError):
            require_card_leg_ids(existing["games"]["GB-NO"])
        merged = _merge_parlays(existing, generated)
        game = merged["games"]["GB-NO"]
        kept = next(leg for leg in game["legs"] if leg["id"] == "prop:kept")
        self.assertEqual(kept["price"], -110)
        self.assertEqual(kept["mu"], 251.2)
        self.assertEqual(kept["sigma"], 48.0)
        self.assertEqual(kept["modelP"], 0.56)
        self.assertIsNotNone(kept.get("value"))
        self.assertEqual(dangling_card_ids(game), [])
        require_card_leg_ids(game)
        for card in game["safe_overlap_cards"]:
            self.assertTrue(set(card["legs"]) <= {leg["id"] for leg in game["legs"]})
            self.assertGreaterEqual(len(card["legs"]), 2)

    def test_a_fill_drops_out_and_roster_players_and_keeps_questionable(self):
        existing = {
            "game": "LAC-TB",
            "legs": [
                {"id": "prop:gainwell", "kind": "prop", "player": "Kenny Gainwell", "team": "TB", "market": "Rec yds", "side": "Under", "line": 14.5, "p": 0.55, "rating": 55, "price": -110, "priced": True},
                {"id": "prop:mayfield", "kind": "prop", "player": "Baker Mayfield", "team": "TB", "market": "Pass yds", "side": "Over", "line": 158.5, "p": 0.54, "rating": 54, "price": -115, "priced": True},
                {"id": "prop:q", "kind": "prop", "player": "Questionable Back", "team": "TB", "market": "Rush yds", "side": "Over", "line": 40.5, "p": 0.52, "rating": 52, "price": -110, "priced": True},
            ],
            "safe_overlap_cards": [{"label": "2-LEG", "legs": ["prop:gainwell", "prop:mayfield"], "combined": 0.3, "independent": 0.3}],
            "corr": {"prop:gainwell|prop:mayfield": 0.2},
            "dashboard": {"favorite": "TB", "awayPoints": 21.9, "homePoints": 20.5, "marginSource": "season"},
        }
        generated = {
            "dropped": [
                {"player": "Kenny Gainwell", "team": "TB", "reason": "not on the active roster"},
                {"player": "Questionable Back", "team": "TB", "reason": "Questionable"},
            ],
            "legs": [
                {"id": "prop:mayfield", "player": "Baker Mayfield", "team": "TB", "market": "Pass yds", "side": "Over", "line": 158.5, "mu": 170.0},
            ],
            "dashboard": {"favorite": "TB", "marginSource": "board", "awayPoints": 18.0, "homePoints": 24.0, "margin": 6, "boardMargin": 6, "win_prob_model": 0.7, "note": "board"},
            "corr": {},
        }
        filled = backfill_parlay_game(existing, generated)
        names = [leg["player"] for leg in filled["legs"]]
        self.assertNotIn("Kenny Gainwell", names)
        self.assertIn("Baker Mayfield", names)
        self.assertIn("Questionable Back", names)
        self.assertIn(("Kenny Gainwell", "not on the active roster"), {(row["player"], row["reason"]) for row in filled["dropped"]})
        self.assertEqual(dangling_card_ids(filled), [])
        self.assertEqual(filled["dashboard"]["awayPoints"], 18.0)
        self.assertEqual(filled["dashboard"]["marginSource"], "board")
        held = drop_ruled_out_legs({"legs": existing["legs"]}, {"dropped": [{"player": "Dallas Goedert", "team": "PHI", "reason": "Injured Reserve"}]})
        self.assertEqual(len(held["legs"]), 3)

    def test_backfill_refreshes_dropped_and_keeps_legs_and_prices(self):
        existing = {
            "version": 2,
            "games": {
                "NO-CAR": {
                    "game": "NO-CAR",
                    "legs": [
                        {"id": "ml:NO", "kind": "ml", "team": "NO", "market": "ML", "side": "Yes", "player": "Saints moneyline", "pos": "TEAM", "p": 0.4, "price": 206, "priced": True, "rating": 40, "book": "DraftKings"},
                        {"id": "ml:CAR", "kind": "ml", "team": "CAR", "market": "ML", "side": "Yes", "player": "Panthers moneyline", "pos": "TEAM", "p": 0.6, "price": -250, "priced": True, "rating": 60, "book": "DraftKings"},
                        {"id": "prop:kamara", "kind": "prop", "player": "Alvin Kamara", "team": "NO", "pos": "RB", "market": "Rush yds", "side": "Over", "line": 64.5, "p": 0.55, "price": -110, "priced": True, "rating": 55, "mu": 70.0},
                    ],
                    "dropped": [
                        {"player": "Spencer Rattler", "team": "NO", "reason": "not the starting quarterback", "label": "Spencer Rattler"},
                    ],
                    "safe_overlap_cards": [],
                    "corr": {},
                },
            },
        }
        generated = {
            "version": 2,
            "games": {
                "NO-CAR": {
                    "legs": [
                        {"id": "ml:NO", "kind": "ml", "team": "NO", "market": "ML", "player": "Saints moneyline", "price": 999, "center": 20.5},
                        {"id": "prop:kamara", "player": "Alvin Kamara", "team": "NO", "market": "Rush yds", "side": "Over", "line": 64.5, "mu": 72.4, "sigma": 18.0, "modelP": 0.57, "price": -130},
                    ],
                    "dropped": [
                        {"player": "Tyler Shough", "team": "NO", "reason": "not the starting quarterback", "label": "Tyler Shough"},
                        {"player": "Kenny Pickett", "team": "CAR", "reason": "not the starting quarterback", "label": "Kenny Pickett"},
                    ],
                    "corr": {},
                },
            },
        }
        merged = _merge_parlays(existing, generated)
        game = merged["games"]["NO-CAR"]
        reasons = [(row["player"], row["reason"]) for row in game["dropped"]]
        self.assertEqual(reasons, [
            ("Tyler Shough", "not the starting quarterback"),
            ("Kenny Pickett", "not the starting quarterback"),
        ])
        self.assertNotIn("Spencer Rattler", [row["player"] for row in game["dropped"]])
        identity = [(leg["id"], leg.get("player"), leg.get("market"), leg.get("side"), leg.get("line"), leg.get("price")) for leg in game["legs"]]
        self.assertEqual(identity, [
            ("ml:NO", "Saints moneyline", "ML", "Yes", None, 206),
            ("ml:CAR", "Panthers moneyline", "ML", "Yes", None, -250),
            ("prop:kamara", "Alvin Kamara", "Rush yds", "Over", 64.5, -110),
        ])
        kamara = next(leg for leg in game["legs"] if leg["id"] == "prop:kamara")
        self.assertEqual(kamara["mu"], 72.4)

    def test_backfill_replaces_a_stale_moneyline_probability(self):
        existing = {
            "game": "BUF-GB",
            "legs": [
                {"id": "ml:BUF", "kind": "ml", "team": "BUF", "market": "ML", "player": "Bills moneyline", "p": 0.819, "rating": 82, "price": -148, "priced": True},
            ],
            "safe_overlap_cards": [],
            "corr": {},
            "dashboard": {"marginSource": "season"},
        }
        generated = {
            "legs": [
                {"id": "ml:BUF", "kind": "ml", "team": "BUF", "market": "ML", "player": "Bills moneyline", "p": 0.6213, "rating": 62, "center": 23.0},
            ],
            "dashboard": {"marginSource": "board", "favorite": "BUF", "win_prob_model": 0.6213, "awayPoints": 23.0, "homePoints": 22.0, "margin": 3.9, "boardMargin": 3.9, "note": "board pWin"},
            "corr": {},
            "dropped": [],
        }
        filled = backfill_parlay_game(existing, generated)
        buf = next(leg for leg in filled["legs"] if leg["id"] == "ml:BUF")
        self.assertEqual(buf["p"], 0.6213)
        self.assertEqual(buf["rating"], 62)
        self.assertEqual(buf["price"], -148)
        self.assertEqual(filled["dashboard"]["win_prob_model"], 0.6213)

    def test_backfill_without_a_generated_game_still_scores_cards(self):
        game = {
            "game": "BUF-MIA",
            "legs": [
                {"id": "ml:BUF", "kind": "ml", "team": "BUF", "market": "ML", "side": "Yes", "player": "Bills moneyline", "pos": "TEAM", "p": 0.62, "price": -150, "priced": True, "rating": 62},
                {"id": "ml:MIA", "kind": "ml", "team": "MIA", "market": "ML", "side": "Yes", "player": "Dolphins moneyline", "pos": "TEAM", "p": 0.38, "price": 130, "priced": True, "rating": 38},
                {"id": "prop:a", "kind": "prop", "player": "A", "team": "BUF", "pos": "WR", "market": "Rec yds", "side": "Over", "line": 40.5, "p": 0.6, "price": -110, "priced": True, "rating": 60},
                {"id": "prop:b", "kind": "prop", "player": "B", "team": "BUF", "pos": "QB", "market": "Pass yds", "side": "Over", "line": 220.5, "p": 0.58, "price": -105, "priced": True, "rating": 58},
            ],
            "safe_overlap_cards": [{"label": "2-LEG", "legs": ["prop:a", "prop:missing"], "combined": 0.2, "independent": 0.2}],
            "corr": {},
        }
        filled = backfill_parlay_game(game, None)
        self.assertEqual(dangling_card_ids(filled), [])
        buf = next(leg for leg in filled["legs"] if leg["id"] == "ml:BUF")
        self.assertEqual(buf["oppositePrice"], 130)
        self.assertIsNotNone(buf["value"])
        linked = next(card for card in filled["safe_overlap_cards"] if set(card["legs"]) >= {"prop:a", "prop:b"} or set(card["legs"]) == {"prop:a", "prop:b"})
        self.assertNotEqual(linked["combined"], linked["independent"])

    def test_market_shrink_matches_the_touchdown_and_breakout_weight(self):
        self.assertEqual(MARKET_SHRINK, 0.65)
        implied = 100 / 650
        shrunk = shrink_prob_to_market(0.229, 550)
        self.assertAlmostEqual(shrunk, (1 - 0.65) * 0.229 + 0.65 * implied)

    def test_a_past_breakout_slate_cannot_be_emitted(self):
        stale = {"slate": {"week": 12, "game": "CAR @ TB"}, "picks": [{"player": "Bucky Irving", "week": 12}]}
        with self.assertRaises(ValueError):
            guard_active_week(stale, 13)
        current = {"slate": {"week": 13, "game": "KC @ LAR"}, "picks": [
            {"player": "Old", "week": 12},
            {"player": "Kenneth Walker III", "week": 13},
        ]}
        guarded = guard_active_week(current, 13)
        self.assertEqual([pick["player"] for pick in guarded["picks"]], ["Kenneth Walker III"])


if __name__ == "__main__":
    unittest.main()
