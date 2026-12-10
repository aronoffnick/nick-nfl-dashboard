import json
import math
import sys
import unittest
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from nflboard.logic import (  # noqa: E402
    add_pick_rollups,
    add_rollups,
    bounded_scale,
    build_week,
    display_scale,
    game_has_price,
    name_key,
    poisson_at_least,
    pooled_scale,
    project_player,
    role_tables,
    score_week,
    select_weeks,
    shrink_factor,
    touchdown_game,
)
from datetime import datetime
from zoneinfo import ZoneInfo


def frames():
    stats = pd.DataFrame([
        _row("p1", "Alpha Back", "RB", "BUF", "MIA", 1, carries=20, rush_yds=100, rush_td=1, targets=4, rec=3, rec_yds=30),
        _row("p1", "Alpha Back", "RB", "BUF", "MIA", 2, carries=18, rush_yds=80, rush_td=1, targets=5, rec=4, rec_yds=40),
        _row("p1", "Alpha Back", "RB", "BUF", "MIA", 3, carries=16, rush_yds=90, rush_td=0, targets=4, rec=3, rec_yds=20),
        _row("p1", "Alpha Back", "RB", "BUF", "MIA", 4, carries=22, rush_yds=110, rush_td=1, targets=3, rec=2, rec_yds=15),
        _row("p2", "Beta Wide", "WR", "BUF", "MIA", 1, targets=8, rec=5, rec_yds=70, rec_td=1),
        _row("p2", "Beta Wide", "WR", "BUF", "MIA", 2, targets=9, rec=6, rec_yds=80, rec_td=0),
        _row("p2", "Beta Wide", "WR", "BUF", "MIA", 3, targets=7, rec=4, rec_yds=50, rec_td=1),
        _row("p2", "Beta Wide", "WR", "BUF", "MIA", 4, targets=8, rec=5, rec_yds=60, rec_td=0),
        _row("q1", "Gamma Back", "RB", "MIA", "BUF", 1, carries=15, rush_yds=60, rush_td=0, targets=2, rec=2, rec_yds=10),
        _row("q1", "Gamma Back", "RB", "MIA", "BUF", 2, carries=14, rush_yds=55, rush_td=1, targets=2, rec=1, rec_yds=8),
        _row("q1", "Gamma Back", "RB", "MIA", "BUF", 3, carries=12, rush_yds=40, rush_td=0, targets=3, rec=2, rec_yds=12),
        _row("q1", "Gamma Back", "RB", "MIA", "BUF", 4, carries=16, rush_yds=70, rush_td=1, targets=1, rec=1, rec_yds=5),
        _row("qb", "Delta Passer", "QB", "BUF", "MIA", 1, attempts=30, pass_yds=250, pass_td=2, carries=4, rush_yds=20, rush_td=0),
        _row("qb", "Delta Passer", "QB", "BUF", "MIA", 2, attempts=28, pass_yds=240, pass_td=1, carries=3, rush_yds=10, rush_td=1),
        _row("qb", "Delta Passer", "QB", "BUF", "MIA", 3, attempts=32, pass_yds=260, pass_td=2, carries=5, rush_yds=25, rush_td=0),
        _row("qb", "Delta Passer", "QB", "BUF", "MIA", 4, attempts=30, pass_yds=230, pass_td=1, carries=2, rush_yds=8, rush_td=0),
    ])
    schedule = pd.DataFrame([
        _game(1, "BUF", "MIA", 24, 17),
        _game(2, "MIA", "BUF", 20, 21),
        _game(3, "BUF", "MIA", 28, 14),
        _game(4, "MIA", "BUF", 10, 27),
        _game(5, "BUF", "MIA", None, None),
    ])
    return stats, schedule


def _row(pid, name, pos, team, opp, week, **stats):
    return {
        "player_id": pid, "player_display_name": name, "position": pos, "season": 2026, "week": week,
        "season_type": "REG", "game_id": f"g{week}", "team": team, "opponent_team": opp,
        "attempts": stats.get("attempts", 0), "passing_yards": stats.get("pass_yds", 0), "passing_tds": stats.get("pass_td", 0),
        "carries": stats.get("carries", 0), "rushing_yards": stats.get("rush_yds", 0), "rushing_tds": stats.get("rush_td", 0),
        "receptions": stats.get("rec", 0), "targets": stats.get("targets", 0), "receiving_yards": stats.get("rec_yds", 0),
        "receiving_tds": stats.get("rec_td", 0),
    }


def _back(pid, name, weeks, carries, targets):
    return {
        "id": pid, "name": name, "pos": "RB", "team": "BUF",
        "carries": float(sum(carries)), "targets": float(targets * len(weeks)),
        "weeks": weeks, "series": {"carries": carries},
    }


def _game(week, away, home, away_score, home_score):
    return {
        "season": 2026, "game_type": "REG", "week": week, "gameday": f"2026-10-{week:02d}", "gametime": "13:00",
        "weekday": "Sunday", "away_team": away, "home_team": home, "away_score": away_score, "home_score": home_score,
        "espn": 1000 + week,
    }


class LogicTest(unittest.TestCase):
    def test_touchdown_allowed_counts_the_defense_being_faced(self):
        stats, schedule = frames()
        built = build_week(stats, schedule, None, 2026, 5, {})
        sides = {side["offense"]: side for side in built["td"]["games"][0]["sides"]}
        self.assertEqual(sides["BUF"]["defense"], "MIA")
        self.assertEqual(sides["BUF"]["tdsAllowedByPosition"]["WR"], 2)
        self.assertEqual(sides["MIA"]["tdsAllowedByPosition"]["WR"], 0)
        self.assertGreater(sides["BUF"]["tdsAllowedByPosition"]["RB"], sides["MIA"]["tdsAllowedByPosition"]["RB"])
    def test_shrink_and_scale_stay_inside_bounds(self):
        self.assertAlmostEqual(shrink_factor(100, 4, 25), 1.0, places=6)
        self.assertEqual(shrink_factor(0, 0, 25), None)
        self.assertEqual(shrink_factor(10000, 4, 10), 1.35)
        self.assertEqual(bounded_scale(2, 1000), 1.1)
        self.assertEqual(bounded_scale(0.1, 1000), 0.9)
        self.assertEqual(bounded_scale(0, 1000), 0.9)
        self.assertEqual(bounded_scale(1.2, 0), 1.0)
        self.assertEqual(bounded_scale(-1, 1000), 1.0)
        self.assertAlmostEqual(poisson_at_least(0.5, 1), 1 - math.exp(-0.5))

    def test_week_build_has_a_game_and_blank_prices(self):
        stats, schedule = frames()
        bundle = build_week(stats, schedule, None, 2026, 5, {})
        self.assertEqual(bundle["slate"], ["BUF@MIA"])
        game = bundle["td"]["games"][0]
        self.assertEqual(game["key"], "BUF@MIA")
        pick = game["sides"][0]["rows"][0]["confident"]
        self.assertIsNone(pick["price"])
        self.assertIsNone(pick["book"])
        self.assertGreater(pick["modelProb"], 0)
        parlay = bundle["parlays"]["games"]["BUF-MIA"]
        self.assertTrue(parlay["legs"])
        self.assertTrue(all(leg["price"] is None and leg["priced"] is False for leg in parlay["legs"]))
        self.assertTrue(parlay["safe_overlap_cards"])
        self.assertIsNone(bundle["coverage"]["games"]["BUF-MIA"]["offenses"]["BUF"]["mix"])
        alpha = next(player for player in bundle["scatter"]["games"]["BUF-MIA"]["players"] if player["n"] == "Alpha Back")
        self.assertEqual(alpha["t"], "BUF")
        self.assertGreater(alpha["s"]["rushYds"][0], 0)
        self.assertIsNotNone(alpha["s"]["rushYds"][1])

    def test_learning_scale_moves_the_next_projection_and_stops_at_ten_percent(self):
        stats, schedule = frames()
        base = build_week(stats, schedule, None, 2026, 5, {})
        boosted = build_week(stats, schedule, None, 2026, 5, {"projection": {"RB": {"rushYds": 1.5}}, "tdLambda": {"RB": 1.5}})
        base_y = next(p for p in base["scatter"]["games"]["BUF-MIA"]["players"] if p["n"] == "Alpha Back")["s"]["rushYds"][1]
        next_y = next(p for p in boosted["scatter"]["games"]["BUF-MIA"]["players"] if p["n"] == "Alpha Back")["s"]["rushYds"][1]
        self.assertAlmostEqual(next_y, round(base_y * 1.1, 1))

    def test_priced_games_are_detectable_and_blank_games_are_not(self):
        self.assertFalse(game_has_price({"legs": [{"price": None, "priced": False}]}))
        self.assertTrue(game_has_price({"legs": [{"price": -110, "priced": True}]}))
        self.assertTrue(game_has_price({"sides": [{"rows": [{"confident": {"price": "+140"}}]}]}))

    def test_score_week_reports_a_real_result_and_a_bounded_scale(self):
        stats, schedule = frames()
        bundle = build_week(stats, schedule, None, 2026, 4, {})
        # Week 4 is already final in the fixture, so scoring it is an in-sample check of the math.
        report = score_week(bundle["scatter"], bundle["td"], bundle["coverage"], {}, [], stats, schedule, 2026, 4, partial_prior=1)
        self.assertEqual(report["gamesScored"], 1)
        self.assertGreater(report["touchdowns"]["anytime"]["n"], 0)
        self.assertTrue(report["lines"])
        for pos, stats_map in report["adjustments"]["projection"].items():
            for value in stats_map.values():
                self.assertGreaterEqual(value, 0.9)
                self.assertLessEqual(value, 1.1)
        for value in report["adjustments"]["tdLambda"].values():
            self.assertGreaterEqual(value, 0.9)
            self.assertLessEqual(value, 1.1)

    def test_tier_and_band_scales_stay_inside_ten_percent_and_roll_forward(self):
        self.assertEqual(display_scale(0.4, "confident", {"tiers": {"confident": 1.2}, "bands": [{"lo": 0.2, "hi": 0.6, "scale": 1.2}]}), 1.1)
        self.assertEqual(display_scale(0.4, "confident", None), 1.0)
        rolled = add_rollups(
            {"weeks": [11], "byStat": {"RB:rushYds": {"n": 10, "sumPred": 100, "sumActual": 90, "sumAbs": 20}}, "tiers": {"confident": {"n": 4, "hits": 2, "sumPred": 2}}, "bands": [{"lo": 0, "hi": 0.2, "n": 3, "hits": 1, "sumPred": 0.4}]},
            {"weeks": [12], "byStat": {"RB:rushYds": {"n": 5, "sumPred": 40, "sumActual": 50, "sumAbs": 12}}, "tiers": {"confident": {"n": 2, "hits": 2, "sumPred": 1}}, "bands": [{"lo": 0, "hi": 0.2, "n": 1, "hits": 0, "sumPred": 0.1}]},
        )
        self.assertEqual(rolled["weeks"], [11, 12])
        self.assertEqual(rolled["byStat"]["RB:rushYds"]["n"], 15)
        self.assertEqual(rolled["tiers"]["confident"]["hits"], 4)

    def test_rb_carry_share_uses_the_full_season_weighted_toward_recent_games(self):
        # Early fades and Late takes over. The old table kept only weeks 3–6.
        weeks = [1, 2, 3, 4, 5, 6]
        early = [20, 18, 10, 8, 6, 4]
        late = [2, 4, 10, 12, 14, 16]
        players = [
            _back("e", "Early Back", weeks, early, targets=2),
            _back("l", "Late Back", weeks, late, targets=8),
            {"id": "w", "name": "Wide Out", "pos": "WR", "team": "BUF", "carries": 0, "targets": 10,
             "weeks": weeks, "series": {"carries": [0] * 6}, "avg": {"recYds": 40}},
        ]
        stats = pd.DataFrame([{"team": "BUF", "week": week} for week in weeks])
        _rb, usage, wr = role_tables(players, stats, None)
        by_name = {row["name"]: row for row in usage}
        weights = [2 ** (-(len(weeks) - 1 - index) / 3) for index in range(len(weeks))]
        early_w = sum(carries * weight for carries, weight in zip(early, weights))
        late_w = sum(carries * weight for carries, weight in zip(late, weights))
        total = early_w + late_w
        last4_early = sum(early[-4:]) / (sum(early[-4:]) + sum(late[-4:]))
        plain_early = sum(early) / (sum(early) + sum(late))
        self.assertEqual(by_name["Early Back"]["seasonCarryShare"], round(early_w / total, 2))
        self.assertEqual(by_name["Late Back"]["seasonCarryShare"], round(late_w / total, 2))
        self.assertNotEqual(by_name["Early Back"]["seasonCarryShare"], round(last4_early, 2))
        self.assertNotEqual(by_name["Early Back"]["seasonCarryShare"], round(plain_early, 2))
        self.assertNotIn("recentCarryShare", by_name["Early Back"])
        self.assertAlmostEqual(
            by_name["Early Back"]["seasonCarryShare"] + by_name["Late Back"]["seasonCarryShare"],
            1.0,
            places=2,
        )
        roles = {row["name"]: row["primary"] for row in _rb}
        self.assertEqual(roles["Late Back"], "Workhorse")
        self.assertEqual(roles["Early Back"], "Committee")
        depth = {row["name"]: row["depth"] for row in _rb}
        self.assertEqual(depth["Late Back"], "RB1")
        self.assertEqual(depth["Early Back"], "RB2")
        self.assertEqual(wr, [{"team": "Buffalo Bills", "name": "Wide Out", "rank": "WR1", "slot": None, "alignment": "", "side": ""}])
        # A bye is not a game, and a missed week counts as zero carries that week.
        skipped = [1, 2, 4, 5, 6, 7]
        partial = [
            _back("a", "Alpha", skipped, [10, 10, 10, 10, 10, 10], targets=1),
            _back("b", "Bravo", [4, 5, 6, 7], [0, 0, 0, 30], targets=1),
        ]
        partial_stats = pd.DataFrame([{"team": "BUF", "week": week} for week in skipped])
        _, partial_usage, _ = role_tables(partial, partial_stats, None)
        partial_by = {row["name"]: row["seasonCarryShare"] for row in partial_usage}
        skipped_weights = [2 ** (-(len(skipped) - 1 - index) / 3) for index in range(len(skipped))]
        alpha_w = 10 * sum(skipped_weights)
        bravo_w = 30 * skipped_weights[-1]
        self.assertEqual(partial_by["Alpha"], round(alpha_w / (alpha_w + bravo_w), 2))
        self.assertGreater(partial_by["Bravo"], 0)

    def test_a_back_with_no_recent_touches_is_not_the_lead_back(self):
        weeks = [1, 2, 3, 4, 5, 6]
        players = [
            _back("early", "Emanuel Wilson", [1, 2, 3], [22, 20, 18], targets=2),
            _back("late", "Zach Charbonnet", [4, 5, 6], [12, 16, 18], targets=2),
        ]
        stats = pd.DataFrame([{"team": "BUF", "week": week} for week in weeks])
        rows, usage, _wr = role_tables(players, stats, None)
        self.assertEqual([row["name"] for row in rows], ["Zach Charbonnet"])
        self.assertEqual(rows[0]["depth"], "RB1")
        self.assertEqual([row["name"] for row in usage], ["Zach Charbonnet"])

    def test_a_cold_recent_back_gets_a_touchdown_look_and_a_stale_scorer_does_not(self):
        stats = pd.DataFrame(
            [_row("early", "Emanuel Wilson", "RB", "SEA", "DAL", week, carries=20, rush_yds=80, rush_td=1, targets=1, rec=1, rec_yds=8) for week in (1, 2, 3)]
            + [_row("late", "Zach Charbonnet", "RB", "SEA", "DAL", week, carries=15, rush_yds=70, rush_td=0, targets=2, rec=1, rec_yds=6) for week in (3, 4, 5, 6)]
        )
        schedule = pd.DataFrame(
            [_game(week, "DAL", "SEA", 20, 24) for week in range(1, 7)]
            + [_game(7, "DAL", "SEA", None, None)]
        )
        built = build_week(stats, schedule, None, 2026, 7, {})
        game = built["td"]["games"][0]
        names = []
        for side in game["sides"]:
            if side["offense"] != "SEA":
                continue
            for row in side["rows"]:
                if row["position"] != "RB":
                    continue
                pick = row["confident"]
                names.append(pick["player"])
                self.assertEqual(pick["player"], "Zach Charbonnet")
                self.assertEqual(pick["role"], "RB1")
                self.assertGreater(pick["modelProb"], 0)
                self.assertIn("league RB touchdown-per-touch", pick["reason"])
        self.assertEqual(names, ["Zach Charbonnet"])
        dropped = {(row["player"], row["reason"]) for row in game["dropped"]}
        self.assertIn(("Emanuel Wilson", "no offensive touches in the last 3 team games"), dropped)
        legs = [leg for leg in built["parlays"]["games"]["DAL-SEA"]["legs"] if leg.get("player") in {"Emanuel Wilson", "Zach Charbonnet"}]
        self.assertFalse(any(leg["player"] == "Emanuel Wilson" for leg in legs))
        rush = next(leg for leg in legs if leg["player"] == "Zach Charbonnet" and leg["market"] == "Rush yds")
        self.assertGreater(rush["line"], 10.5)

    def _week_four(self):
        stats, schedule = frames()
        bundle = build_week(stats, schedule, None, 2026, 4, {})
        return stats, schedule, bundle

    def _score(self, picks=None, prior_pick_rollup=None):
        stats, schedule, bundle = self._week_four()
        return score_week(
            bundle["scatter"], bundle["td"], bundle["coverage"], {}, [],
            stats, schedule, 2026, 4, picks=picks, prior_pick_rollup=prior_pick_rollup,
        )

    def test_no_picks_leaves_scales_and_lines_unchanged(self):
        plain = self._score()
        empty = self._score(picks={"props": [], "board": [], "moneylines": []})
        self.assertEqual(plain["adjustments"], empty["adjustments"])
        self.assertEqual(plain["lines"], empty["lines"])
        self.assertEqual(plain["byStat"], empty["byStat"])
        self.assertEqual(plain["touchdowns"], empty["touchdowns"])
        self.assertEqual(plain["rollup"], empty["rollup"])
        self.assertEqual(plain["note"], empty["note"])
        self.assertEqual(empty["picks"]["n"], 0)
        self.assertIsNone(empty["picks"]["line"])
        self.assertEqual(empty["pickRollup"]["byStat"], {})
        self.assertFalse(any("Pick feedback" in line for line in empty["lines"]))
        for value in (0.5, 1, 1.2, 2):
            self.assertEqual(pooled_scale(value, 1, 12, None, 0, 0, prior=20), bounded_scale(value, 12, prior=20))
            self.assertEqual(pooled_scale(value, 1, 12, 0, 0, 0, prior=20), bounded_scale(value, 12, prior=20))

    def test_pick_results_blend_into_the_scale_and_stay_capped(self):
        self.assertEqual(pooled_scale(1, 1, 10, 100, 10, 5000, prior=1), 1.1)
        self.assertEqual(pooled_scale(1, 1, 10, 1, 10000, 5000, prior=1), 0.9)
        plain = self._score()
        # Stored Loss is wrong: Alpha rushed for 110, so Over 50 is a win.
        graded = self._score(picks={"props": [{
            "id": "alpha-rush", "week": 4, "player": "Alpha Back", "team": "BUF", "position": "RB",
            "stat": "rushYds", "line": 50, "side": "Over", "result": "Loss",
        }]})
        rush = graded["adjustments"]["projection"]["RB"]["rushYds"]
        self.assertGreaterEqual(rush, 0.9)
        self.assertLessEqual(rush, 1.1)
        self.assertNotEqual(rush, plain["adjustments"]["projection"]["RB"]["rushYds"])
        key = graded["picks"]["byKey"]["RB:rushYds"]
        self.assertEqual(key["wins"], 1)
        self.assertEqual(key["losses"], 0)
        self.assertEqual(key["hitRate"], 1)
        self.assertGreater(key["ratio"], 1)
        self.assertIn("Pick feedback", graded["picks"]["line"])
        capped = self._score(prior_pick_rollup={
            "weeks": [3],
            "byStat": {"RB:rushYds": {"n": 4000, "sumPred": 1000, "sumActual": 20000, "wins": 4000, "losses": 0, "pushes": 0}},
            "tiers": {},
            "bands": [],
        })
        self.assertEqual(capped["adjustments"]["projection"]["RB"]["rushYds"], 1.1)
        floored = self._score(prior_pick_rollup={
            "byStat": {"RB:rushYds": {"n": 4000, "sumPred": 20000, "sumActual": 100, "wins": 0, "losses": 4000, "pushes": 0}},
            "tiers": {},
            "bands": [],
        })
        self.assertEqual(floored["adjustments"]["projection"]["RB"]["rushYds"], 0.9)
        self.assertLess(plain["adjustments"]["projection"]["RB"]["rushYds"], 1.1)
        self.assertGreater(plain["adjustments"]["projection"]["RB"]["rushYds"], 0.9)

    def test_stored_result_is_used_when_the_player_has_no_stat_row(self):
        plain = self._score()
        graded = self._score(picks={"props": [{
            "week": "2026 Week 4", "player": "Ghost Back", "team": "BUF", "position": "FB",
            "metric": "Rush yards", "line": 10, "pick": "Over", "result": "Win",
        }]})
        self.assertEqual(graded["adjustments"], plain["adjustments"])
        key = graded["picks"]["byKey"]["RB:rushYds"]
        self.assertEqual(key["wins"], 1)
        self.assertEqual(key["sample"], 0)
        self.assertIsNone(key["ratio"])

    def test_winner_picks_are_counted_and_do_not_move_scales(self):
        plain = self._score()
        graded = self._score(picks={
            "board": [{"id": "g4", "week": 4, "away": "MIA", "home": "BUF", "winnerAbbr": "BUF"}],
            "moneylines": [{"id": "g4-again", "week": 4, "matchup": "MIA @ BUF", "team": "MIA", "result": "Win"}],
        })
        self.assertEqual(graded["adjustments"], plain["adjustments"])
        self.assertEqual(graded["lines"], plain["lines"])
        self.assertEqual(graded["picks"]["winners"]["wins"], 1)
        self.assertEqual(graded["picks"]["winners"]["losses"], 0)
        self.assertEqual(graded["picks"]["n"], 0)
        self.assertIn("do not move projection scales", graded["picks"]["line"])

    def test_touchdown_picks_feed_lambda_tier_and_band(self):
        graded = self._score(picks={"props": [{
            "week": 4, "player": "Alpha Back", "team": "BUF", "position": "RB",
            "stat": "td", "line": 0.5, "side": "Over", "result": "Pending",
        }]})
        key = graded["picks"]["byKey"]["RB:td"]
        self.assertEqual(key["wins"], 1)
        self.assertGreater(key["sample"], 0)
        self.assertTrue(graded["picks"]["tiers"])
        self.assertTrue(graded["picks"]["bands"])
        for value in graded["adjustments"]["tdLambda"].values():
            self.assertGreaterEqual(value, 0.9)
            self.assertLessEqual(value, 1.1)
        for band in graded["adjustments"]["bands"]:
            self.assertGreaterEqual(band["scale"], 0.9)
            self.assertLessEqual(band["scale"], 1.1)

    def test_pick_rollups_add_and_an_empty_week_keeps_the_prior(self):
        rolled = add_pick_rollups(
            {"weeks": [3], "byStat": {"RB:rushYds": {"n": 2, "sumPred": 100, "sumActual": 80, "wins": 1, "losses": 1, "pushes": 0}}, "tiers": {}, "bands": []},
            {"weeks": [4], "byStat": {"RB:rushYds": {"n": 1, "sumPred": 40, "sumActual": 50, "wins": 1, "losses": 0, "pushes": 0}}, "tiers": {}, "bands": []},
        )
        self.assertEqual(rolled["weeks"], [3, 4])
        self.assertEqual(rolled["byStat"]["RB:rushYds"]["n"], 3)
        self.assertEqual(rolled["byStat"]["RB:rushYds"]["wins"], 2)
        kept = add_pick_rollups(rolled, {"weeks": [], "byStat": {}, "tiers": {}, "bands": []})
        self.assertEqual(kept["byStat"]["RB:rushYds"]["n"], 3)

    def test_tuesday_targets_the_open_week_only(self):
        _, schedule = frames()
        tuesday = datetime(2026, 11, 3, 7, 0, tzinfo=ZoneInfo("America/New_York"))
        friday = datetime(2026, 11, 6, 7, 0, tzinfo=ZoneInfo("America/New_York"))
        tuesday_plan = select_weeks(schedule, 2026, tuesday)
        self.assertEqual(tuesday_plan["targets"], [5])
        self.assertEqual(tuesday_plan["rescore"], [4])
        self.assertEqual(select_weeks(schedule, 2026, friday)["targets"], [5])
        self.assertEqual(select_weeks(schedule, 2026, friday)["rescore"], [4])
        later = pd.concat([schedule, pd.DataFrame([_game(6, "BUF", "MIA", None, None)])], ignore_index=True)
        friday_plan = select_weeks(later, 2026, friday)
        self.assertEqual(friday_plan["targets"], [5, 6])
        self.assertEqual(friday_plan["rescore"], [4])
        opening = pd.DataFrame([_game(1, "BUF", "MIA", None, None)])
        self.assertEqual(select_weeks(opening, 2026, tuesday)["targets"], [1])
        self.assertEqual(select_weeks(opening, 2026, tuesday)["rescore"], [])

    def test_backup_quarterbacks_are_not_anytime_touchdown_picks(self):
        stats, schedule = frames()
        extra = []
        for pid, name, team, opp, attempts, rush_td in (
            ("caleb", "Caleb Williams", "BUF", "MIA", 40, 0),
            ("keenum", "Case Keenum", "BUF", "MIA", 8, 1),
            ("mccarthy", "J.J. McCarthy", "MIA", "BUF", 36, 0),
            ("winston", "Jameis Winston", "MIA", "BUF", 12, 1),
        ):
            extra.extend(
                _row(pid, name, "QB", team, opp, week, attempts=attempts, pass_yds=attempts * 7, carries=3, rush_yds=10, rush_td=rush_td)
                for week in (1, 2, 3, 4)
            )
        stats = pd.concat([stats, pd.DataFrame(extra)], ignore_index=True)
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "qb-starters.json"
            path.write_text(json.dumps({"weeks": {"5": {
                "BUF": {"season": 2026, "team": "BUF", "qb": "Caleb Williams", "efficiency": 1, "passYdsBeforeDefense": 200, "passYds": 200},
                "MIA": {"season": 2026, "team": "MIA", "qb": "J.J. McCarthy", "efficiency": 1, "passYdsBeforeDefense": 180, "passYds": 180},
            }}}))
            built = build_week(stats, schedule, None, 2026, 5, {}, drop_backup_qbs=False, starters_path=path)
        names = []
        for side in built["td"]["games"][0]["sides"]:
            for row in side["rows"]:
                if row.get("position") != "QB":
                    continue
                for pick in (row.get("confident"), row.get("relativelySafe"), *(row.get("upside") or [])):
                    if pick:
                        names.append(pick["player"])
        self.assertIn("Caleb Williams", names)
        self.assertIn("J.J. McCarthy", names)
        self.assertNotIn("Case Keenum", names)
        self.assertNotIn("Jameis Winston", names)

    def test_weekly_backup_drop_keeps_one_quarterback_and_an_override_wins(self):
        stats, schedule = frames()
        extra = []
        for pid, name, attempts in (("lead", "Lead Passer", 40), ("backup", "Backup Passer", 10)):
            extra.extend(_row(pid, name, "QB", "MIA", "BUF", week, attempts=attempts, pass_yds=attempts * 7, rush_td=1) for week in (1, 2, 3, 4))
        stats = pd.concat([stats, pd.DataFrame(extra)], ignore_index=True)
        open_names = [player["n"] for player in build_week(stats, schedule, None, 2026, 5, {})["scatter"]["games"]["BUF-MIA"]["players"] if player["p"] == "QB"]
        self.assertIn("Lead Passer", open_names)
        self.assertIn("Backup Passer", open_names)
        kept = [player["n"] for player in build_week(stats, schedule, None, 2026, 5, {}, drop_backup_qbs=True)["scatter"]["games"]["BUF-MIA"]["players"] if player["p"] == "QB"]
        self.assertEqual(sorted(name for name in kept if name != "Delta Passer"), ["Lead Passer"])
        import json
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "qb-starters.json"
            path.write_text(json.dumps({"weeks": {"5": {"MIA": {
                "season": 2026, "team": "MIA", "qb": "Backup Passer", "efficiency": 1,
                "passYdsBeforeDefense": 80, "passYds": 80,
            }}}}))
            overridden = [player["n"] for player in build_week(
                stats, schedule, None, 2026, 5, {}, drop_backup_qbs=True, starters_path=path,
            )["scatter"]["games"]["BUF-MIA"]["players"] if player["p"] == "QB" and player["t"] == "MIA"]
        self.assertEqual(overridden, ["Backup Passer"])

    def test_espn_ids_are_stamped_when_the_player_file_is_present(self):
        stats, schedule = frames()
        plain = build_week(stats, schedule, None, 2026, 5, {})
        alpha = next(player for player in plain["scatter"]["games"]["BUF-MIA"]["players"] if player["n"] == "Alpha Back")
        pick = next(side["rows"][0]["confident"] for side in plain["td"]["games"][0]["sides"] if side["offense"] == "BUF")
        leg = next(leg for leg in plain["parlays"]["games"]["BUF-MIA"]["legs"] if leg.get("player") == "Alpha Back")
        self.assertNotIn("e", alpha)
        self.assertNotIn("espnId", pick)
        self.assertNotIn("espnId", leg)
        stamped = build_week(stats, schedule, None, 2026, 5, {}, espn_ids={"p1": "4242433", "p2": "111"})
        alpha = next(player for player in stamped["scatter"]["games"]["BUF-MIA"]["players"] if player["n"] == "Alpha Back")
        self.assertEqual(alpha["e"], "4242433")
        pick = next(
            row["confident"]
            for side in stamped["td"]["games"][0]["sides"] if side["offense"] == "BUF"
            for row in side["rows"] if row.get("confident") and row["confident"]["player"] == "Alpha Back"
        )
        self.assertEqual(pick["espnId"], "4242433")
        leg = next(leg for leg in stamped["parlays"]["games"]["BUF-MIA"]["legs"] if leg.get("player") == "Alpha Back")
        self.assertEqual(leg["espnId"], "4242433")

    def test_a_renamed_quarterback_does_not_keep_the_out_quarterbacks_id(self):
        stats, schedule = frames()
        extra = [_row("rodgers", "Aaron Rodgers", "QB", "BUF", "MIA", week, attempts=30, pass_yds=250, rush_td=1) for week in (1, 2, 3, 4)]
        stats = pd.concat([stats, pd.DataFrame(extra)], ignore_index=True)
        import json
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "qb-starters.json"
            path.write_text(json.dumps({"weeks": {"5": {"BUF": {
                "season": 2026, "team": "BUF", "qb": "Mason Rudolph", "out": "Aaron Rodgers",
                "note": "Rudolph starting", "careerAttempts": 690, "efficiency": 1,
                "passYdsBeforeDefense": 200, "passYds": 200,
            }}}}))
            built = build_week(stats, schedule, None, 2026, 5, {}, starters_path=path, espn_ids={"rodgers": "111", "qb": "222"})
        row = next(player for player in built["scatter"]["games"]["BUF-MIA"]["players"] if player["n"] == "Mason Rudolph")
        self.assertNotEqual(row.get("e"), "111")
        self.assertNotIn("e", row)

    def test_a_zero_td_prior_keeps_the_quarterback_override_pass_yards(self):
        stats, schedule = frames()
        extra = [
            _row("zero", "Zero Touchdown", "QB", "MIA", "BUF", week, attempts=20, pass_yds=100, pass_td=0, rush_td=0, carries=1, rush_yds=2)
            for week in (1, 2, 3, 4)
        ]
        stats = pd.concat([stats, pd.DataFrame(extra)], ignore_index=True)
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "qb-starters.json"
            path.write_text(json.dumps({"weeks": {"5": {"MIA": {
                "season": 2026, "team": "MIA", "qb": "Zero Touchdown",
                "note": "QB override: Zero Touchdown starting",
                "passYdsBeforeDefense": 211.2, "passYds": 198.5, "defenseFactor": 0.94, "efficiency": 1,
            }}}}))
            built = build_week(stats, schedule, None, 2026, 5, {}, starters_path=path)
        row = next(player for player in built["scatter"]["games"]["BUF-MIA"]["players"] if player["n"] == "Zero Touchdown")
        before, yards, factor = row["s"]["passYds"]
        self.assertEqual(before, 100.0)
        self.assertEqual(yards, round(211.2 * factor, 1))
        self.assertNotEqual(yards, 100.0)
        self.assertGreater(row["s"]["td"][1], 0)

    def test_week_14_override_pass_yards_keep_the_formula(self):
        """A listed starter's week-14 pass yards stay on the override base times this defense."""
        root = Path(__file__).resolve().parents[2]
        scatter = json.loads((root / "dashboard" / "src" / "data" / "scatter-wk14.json").read_text())
        starters = root / "pipeline" / "overrides" / "qb_starters.json"
        from nflboard.qb_starters import starter_for

        checked = []
        for game in (scatter.get("games") or {}).values():
            for player in game.get("players") or []:
                if player.get("p") != "QB" or not player.get("qbOverride"):
                    continue
                spec = starter_for(2026, 14, player.get("t"), starters)
                if not spec or spec.get("qb") != player.get("n") or spec.get("passYdsBeforeDefense") is None:
                    continue
                yards = player["s"]["passYds"]
                self.assertEqual(
                    yards[1],
                    round(float(spec["passYdsBeforeDefense"]) * float(yards[2]), 1),
                    f"{player['n']} {player['t']}",
                )
                checked.append((player["n"], player["t"]))
        for name, team in (
            ("Mason Rudolph", "PIT"),
            ("Shedeur Sanders", "CLE"),
            ("Tommy DeVito", "NE"),
            ("Jacoby Brissett", "BAL"),
            ("Kirk Cousins", "MIN"),
            ("Andy Dalton", "ATL"),
            ("Spencer Rattler", "NO"),
        ):
            self.assertIn((name, team), checked)
        self.assertGreaterEqual(len(checked), 7)

    def test_momentum_hook_is_a_no_op_until_the_weight_is_set(self):
        back = {"pos": "RB", "avg": {"rushYds": 100, "rec": 4, "recYds": 30, "td": 0.5, "attempts": 0, "carries": 20, "targets": 4}}
        base = project_player(back, "MIA", {}, {})
        self.assertEqual(base["rushYds"][1], 100.0)
        self.assertEqual(project_player(back, "MIA", {}, {}, momentum=None), base)
        self.assertEqual(project_player(back, "MIA", {}, {}, momentum={"weight": 0, "net": 1.5}), base)
        moved = project_player(back, "MIA", {}, {}, momentum={"weight": 1, "net": 1.05, "primary": "recYds"})
        self.assertEqual(moved["rushYds"][1], 105.0)
        self.assertEqual(moved["recYds"], base["recYds"])
        self.assertEqual(moved["td"], base["td"])
        capped = project_player(back, "MIA", {}, {}, momentum={"weight": 1, "net": 1.5})
        self.assertEqual(capped["rushYds"][1], 108.0)
        passer = {"pos": "QB", "avg": {"passYds": 200, "rushYds": 20, "td": 0.2, "attempts": 30, "carries": 3, "targets": 0}}
        qb_base = project_player(passer, "MIA", {}, {})
        qb_moved = project_player(passer, "MIA", {}, {}, momentum={"weight": 1, "net": 1.05})
        self.assertEqual(qb_moved["passYds"][1], 210.0)
        self.assertEqual(qb_moved["rushYds"], qb_base["rushYds"])

    def test_usage_trend_scales_touchdowns_only_when_the_weight_is_set(self):
        from nflboard.features import DEFAULT_WEIGHTS, FeatureTable

        alpha = _td_player("Alpha Back", "BUF", "RB", 0.8)
        beta = _td_player("Beta Wide", "BUF", "WR", 0.4)
        stats = pd.DataFrame(columns=["opponent_team", "game_id", "pos", "td", "team", "player_id", "targets"])
        meta = {"kickoff": "Sun Oct 5, 1:00 PM ET", "kickoffUtc": "2026-10-05T17:00Z", "espn": "1"}

        def probs(features=None):
            game = touchdown_game("BUF", "MIA", meta, [alpha, beta], {}, {}, stats, {}, features=features)
            found = {}
            for side in game["sides"]:
                for row in side["rows"]:
                    for slot in ("confident", "relativelySafe"):
                        pick = row.get(slot)
                        if pick:
                            found[(pick["player"], pick["prop"])] = pick["modelProb"]
                    for pick in row.get("upside") or []:
                        found[(pick["player"], pick["prop"], pick.get("flavor"))] = pick["modelProb"]
            return game, found

        plain_game, plain = probs(None)
        zeros = FeatureTable(
            {("BUF", "alpha back"): {"trend": {"usage": "up", "output": "up"}, "boost": 1.0}},
            weights=dict(DEFAULT_WEIGHTS),
            enabled=True,
        )
        zero_game, zero_probs = probs(zeros)
        self.assertEqual(zero_game, plain_game)
        self.assertEqual(zero_probs, plain)
        disabled = FeatureTable(
            {("BUF", "alpha back"): {"trend": {"usage": "up", "output": "up"}, "boost": 1.0}},
            weights={**DEFAULT_WEIGHTS, "trendUsage": 1},
            enabled=False,
        )
        self.assertEqual(probs(disabled)[0], plain_game)

        up = FeatureTable(
            {("BUF", "alpha back"): {"trend": {"usage": "up", "output": "down"}, "boost": 1.0}},
            weights={**DEFAULT_WEIGHTS, "trendUsage": 1},
            enabled=True,
        )
        down = FeatureTable(
            {("BUF", "alpha back"): {"trend": {"usage": "down", "output": "up"}, "boost": 1.0}},
            weights={**DEFAULT_WEIGHTS, "trendUsage": 1},
            enabled=True,
        )
        _, up_probs = probs(up)
        _, down_probs = probs(down)
        self.assertGreater(up_probs[("Alpha Back", "Anytime TD")], plain[("Alpha Back", "Anytime TD")])
        self.assertLess(down_probs[("Alpha Back", "Anytime TD")], plain[("Alpha Back", "Anytime TD")])
        self.assertEqual(up_probs[("Beta Wide", "Anytime TD")], plain[("Beta Wide", "Anytime TD")])
        self.assertEqual(down_probs[("Beta Wide", "Anytime TD")], plain[("Beta Wide", "Anytime TD")])

    def test_zero_weights_keep_picks_lines_ids_and_probabilities(self):
        from nflboard.features import DEFAULT_WEIGHTS, FeatureTable, build_features

        stats, schedule = frames()
        base = build_week(stats, schedule, None, 2026, 5, {})
        for label, weights in (
            ("file", None),
            ("disabled", {"enabled": False, "weights": {key: 5 for key in DEFAULT_WEIGHTS}}),
            ("zeros", {"enabled": True, "weights": dict(DEFAULT_WEIGHTS)}),
        ):
            features = build_features(stats, schedule, None, None, 2026, 5, weights=weights)
            built = build_week(stats, schedule, None, 2026, 5, {}, features=features)
            self.assertEqual(_board_signature(built), _board_signature(base), label)
            self.assertTrue(all(row["boost"] == 1.0 for row in features.values()), label)
            legs = built["parlays"]["games"]["BUF-MIA"]["legs"]
            self.assertTrue(all(leg.get("boost") == 1.0 for leg in legs), label)
            tagged = next(leg for leg in legs if leg.get("player") == "Alpha Back")
            self.assertEqual(tagged["features"]["trend"]["usage"] in {"up", "down"}, True)
        bare = next(leg for leg in base["parlays"]["games"]["BUF-MIA"]["legs"] if leg.get("player") == "Alpha Back")
        self.assertNotIn("boost", bare)
        self.assertNotIn("features", bare)

        wired = FeatureTable(
            {("BUF", name_key("Alpha Back")): {"trend": {"usage": "up", "output": "up"}, "boost": 1.0, "signal": 3}},
            weights={**DEFAULT_WEIGHTS, "trendUsage": 1},
            enabled=True,
        )
        moved = build_week(stats, schedule, None, 2026, 5, {}, features=wired)
        base_sig = _board_signature(base)
        moved_sig = _board_signature(moved)
        self.assertEqual(moved_sig[0], base_sig[0])
        self.assertEqual(moved_sig[2], base_sig[2])
        self.assertEqual(moved_sig[3], base_sig[3])
        self.assertNotEqual(moved_sig[1], base_sig[1])
        base_td = _pick_prob(base, "Alpha Back", "Anytime TD")
        moved_td = _pick_prob(moved, "Alpha Back", "Anytime TD")
        self.assertGreater(moved_td, base_td)


def _td_player(name, team, pos, td):
    return {
        "id": name, "name": name, "pos": pos, "team": team, "games": 4, "tds": td * 4,
        "carries": 40, "targets": 16,
        "avg": {"passYds": 0, "rushYds": 40, "rec": 3, "recYds": 25, "td": td, "attempts": 0, "carries": 10, "targets": 4},
    }


def _board_signature(bundle):
    parlays = []
    cards = []
    for key, game in sorted((bundle["parlays"]["games"] or {}).items()):
        for leg in game.get("legs") or []:
            parlays.append((key, leg.get("id"), leg.get("line"), leg.get("p"), leg.get("side"), leg.get("market"), leg.get("player"), leg.get("team"), leg.get("center")))
        for card in game.get("safe_overlap_cards") or []:
            cards.append((key, card.get("label"), tuple(card.get("legs") or []), card.get("combined")))
    picks = []
    for game in bundle["td"]["games"]:
        for side in game.get("sides") or []:
            for row in side.get("rows") or []:
                for slot in ("confident", "relativelySafe"):
                    pick = row.get(slot)
                    if pick:
                        picks.append((game.get("key"), pick.get("player"), pick.get("prop"), pick.get("modelProb"), pick.get("role")))
                for pick in row.get("upside") or []:
                    picks.append((game.get("key"), pick.get("player"), pick.get("prop"), pick.get("modelProb"), pick.get("role"), pick.get("flavor")))
    scatter = []
    for key, game in sorted((bundle["scatter"]["games"] or {}).items()):
        for player in game.get("players") or []:
            scatter.append((key, player.get("n"), player.get("p"), json.dumps(player.get("s"), sort_keys=True)))
    return parlays, picks, scatter, cards


def _pick_prob(bundle, name, prop):
    for game in bundle["td"]["games"]:
        for side in game.get("sides") or []:
            for row in side.get("rows") or []:
                for slot in ("confident", "relativelySafe"):
                    pick = row.get(slot)
                    if pick and pick.get("player") == name and pick.get("prop") == prop:
                        return pick["modelProb"]
                for pick in row.get("upside") or []:
                    if pick.get("player") == name and pick.get("prop") == prop:
                        return pick["modelProb"]
    raise AssertionError(f"{name} {prop} missing")


if __name__ == "__main__":
    unittest.main()
