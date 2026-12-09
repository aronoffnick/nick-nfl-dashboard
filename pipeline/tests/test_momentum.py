import json
import tempfile
import unittest
from pathlib import Path

import pandas as pd

from nflboard.logic import defense_factors, history_stats, player_pool, prepare, project_player
from nflboard.momentum import build_momentum, momentum_multiple, net_multiple, trend_z


def row(pid, name, pos, team, opp, week, rush=40, carries=10, targets=2, rec=1, rec_yds=8, attempts=0, pass_yds=0):
    return {
        "player_id": pid, "player_display_name": name, "position": pos, "season": 2026, "week": week,
        "season_type": "REG", "game_id": f"2026_{week}_{team}", "team": team, "opponent_team": opp,
        "attempts": attempts, "passing_yards": pass_yds, "passing_tds": 0, "carries": carries,
        "rushing_yards": rush, "rushing_tds": 0, "receptions": rec, "targets": targets,
        "receiving_yards": rec_yds, "receiving_tds": 0,
    }


def schedule(weeks=6):
    return pd.DataFrame([
        {"season": 2026, "game_type": "REG", "week": week, "away_team": "BUF", "home_team": "MIA",
         "away_score": 21, "home_score": 17, "gameday": "2026-09-07", "gametime": "13:00"}
        for week in range(1, weeks + 1)
    ])


class MomentumTest(unittest.TestCase):
    def test_recent_hot_streak_is_positive_and_capped(self):
        self.assertGreater(trend_z([10, 10, 10, 10, 30, 40]), 0)
        series = {"position": "RB", "rushYds": [10, 10, 10, 80, 90, 100], "ypc": [2, 2, 2, 6, 7, 8], "carries": [10, 10, 10, 14, 14, 14]}
        self.assertLessEqual(momentum_multiple(series), 1.05)
        self.assertGreater(momentum_multiple(series), 1)
        self.assertEqual(net_multiple(1.05, 1.05), 1.08)

    def test_the_scored_week_does_not_leak(self):
        rows = [row("rb", "Steady Back", "RB", "BUF", "MIA", week, rush=50) for week in range(1, 6)]
        slate = pd.concat([
            schedule(5),
            pd.DataFrame([{"season": 2026, "game_type": "REG", "week": 6, "away_team": "BUF", "home_team": "MIA",
                           "away_score": None, "home_score": None, "gameday": "2026-10-12", "gametime": "13:00"}]),
        ], ignore_index=True)
        quiet = build_momentum(pd.DataFrame(rows), slate, 2026, 6)
        boom = build_momentum(pd.DataFrame(rows + [row("rb", "Steady Back", "RB", "BUF", "MIA", 6, rush=400)]), slate, 2026, 6)
        before = next(player for player in quiet["players"] if player["name"] == "Steady Back")
        after = next(player for player in boom["players"] if player["name"] == "Steady Back")
        self.assertEqual(before["momentumMultiple"], after["momentumMultiple"])

    def test_published_pass_yards_come_from_scatter(self):
        rows = []
        for week in range(1, 6):
            rows.append(row("penix", "Michael Penix Jr.", "QB", "ATL", "MIA", week, attempts=30, pass_yds=250))
            rows.append(row("dalton", "Andy Dalton", "QB", "ATL", "MIA", week, attempts=2, pass_yds=10))
            rows.append(row("wide", "Drake London", "WR", "ATL", "MIA", week, targets=8, rec=5, rec_yds=60))
            rows.append(row("tago", "Tua Tagovailoa", "QB", "MIA", "ATL", week, attempts=30, pass_yds=220))
        stats = pd.DataFrame(rows)
        slate = pd.DataFrame(
            [{"season": 2026, "game_type": "REG", "week": week, "away_team": "ATL", "home_team": "MIA",
              "away_score": 21, "home_score": 17, "gameday": "2026-09-07", "gametime": "13:00"} for week in range(1, 6)]
            + [{"season": 2026, "game_type": "REG", "week": 6, "away_team": "ATL", "home_team": "MIA",
                "away_score": None, "home_score": None, "gameday": "2026-10-12", "gametime": "13:00"}]
        )
        prepared, schedule_p, _ = prepare(stats, slate, None)
        hist = history_stats(prepared, schedule_p, 6)
        pool = {player["name"]: player for player in player_pool(hist)}
        factors = defense_factors(hist)
        london_raw = project_player(pool["Drake London"], "MIA", factors, {})
        penix_raw = project_player(pool["Michael Penix Jr."], "MIA", factors, {})
        scatter = {
            "games": {
                "ATL-MIA": {"players": [
                    {"n": "Andy Dalton", "p": "QB", "t": "ATL", "s": {"passYds": [211.2, 204.9, 0.97]}},
                    {"n": "Tua Tagovailoa", "p": "QB", "t": "MIA", "s": {"passYds": [220.0, 111.1, 1.0]}},
                ]},
            },
        }
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "scatter-wk6.json"
            path.write_text(json.dumps(scatter))
            built = build_momentum(stats, slate, 2026, 6, scatter_path=path)
        by_name = {player["name"]: player for player in built["players"]}
        self.assertEqual(by_name["Andy Dalton"]["baseline"], 204.9)
        self.assertEqual(by_name["Tua Tagovailoa"]["baseline"], 111.1)
        self.assertEqual(by_name["Michael Penix Jr."]["baseline"], round(penix_raw["passYds"][1], 1))
        self.assertEqual(by_name["Drake London"]["baseline"], round(london_raw["recYds"][1], 1))
        self.assertNotEqual(by_name["Andy Dalton"]["baseline"], round(project_player(pool["Andy Dalton"], "MIA", factors, {})["passYds"][1], 1))

    def test_week_14_quarterback_baselines_match_scatter(self):
        root = Path(__file__).resolve().parents[2]
        data = root / "dashboard" / "src" / "data"
        momentum = json.loads((data / "momentum-wk14.json").read_text())
        scatter = json.loads((data / "scatter-wk14.json").read_text())
        scatter_qb = {}
        for game in (scatter.get("games") or {}).values():
            for player in game.get("players") or []:
                if player.get("p") == "QB":
                    scatter_qb[(player["n"], player["t"])] = player["s"]["passYds"][1]
        momentum_qb = {
            (player["name"], player["team"]): player["baseline"]
            for player in momentum["players"]
            if player["position"] == "QB"
        }
        both = sorted(set(scatter_qb) & set(momentum_qb))
        # Fifteen games, two quarterbacks each. Scatter has no third quarterback.
        self.assertEqual(len(scatter_qb), 30)
        self.assertEqual(len(both), 30)
        mismatches = [
            (name, team, momentum_qb[(name, team)], scatter_qb[(name, team)])
            for name, team in both
            if momentum_qb[(name, team)] != scatter_qb[(name, team)]
        ]
        self.assertEqual(mismatches, [])


if __name__ == "__main__":
    unittest.main()
