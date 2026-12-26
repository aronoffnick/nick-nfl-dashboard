import json
import math
import unittest
from pathlib import Path

import pandas as pd

import prop_zones as pz

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "dashboard" / "src" / "data" / "prop-zones-wk16.json"
STATUS = ROOT / "pipeline" / ".cache" / "status-wk16.json"
BOARD = ROOT / "dashboard" / "src" / "data" / "board-wk16.json"
NFL_TEAMS = set(pz.NFL_TEAMS)
ZONE_ORDER = pz.ZONE_ORDER
TEAM_METRICS = list(pz.TEAM_METRICS)
PLAYER_METRICS = list(pz.PLAYER_METRICS)


def walk_numbers(payload, path="$"):
    if isinstance(payload, dict):
        for key, value in payload.items():
            yield from walk_numbers(value, f"{path}.{key}")
        return
    if isinstance(payload, list):
        for index, value in enumerate(payload):
            yield from walk_numbers(value, f"{path}[{index}]")
        return
    if isinstance(payload, float):
        yield path, payload


def load_payload():
    if not DATA.exists():
        raise unittest.SkipTest("prop-zones-wk16.json has not been generated")
    return json.loads(DATA.read_text())


class HelperTests(unittest.TestCase):
    def test_team_abbreviations_normalize_to_dashboard_codes(self):
        self.assertEqual(pz.canon_team("LA"), "LAR")
        self.assertEqual(pz.canon_team("WAS"), "WSH")
        self.assertEqual(pz.canon_team("LAR"), "LAR")
        self.assertEqual(pz.canon_team("WSH"), "WSH")

    def test_rank_bijection_is_exact_1_through_32(self):
        values = {team: float(index) for index, team in enumerate(pz.NFL_TEAMS)}
        ranks = pz.rank_bijection(values)
        self.assertEqual(sorted(ranks.values()), list(range(1, 33)))
        self.assertEqual(ranks["WSH"], 1)
        tied = {team: 10.0 for team in pz.NFL_TEAMS}
        tied_ranks = pz.rank_bijection(tied)
        self.assertEqual(sorted(tied_ranks.values()), list(range(1, 33)))

    def test_finite_replaces_nan_and_inf(self):
        self.assertEqual(pz.finite(float("nan")), 0.0)
        self.assertEqual(pz.finite(float("inf")), 0.0)
        self.assertEqual(pz.round_num(None), 0.0)

    def test_out_filter_catches_status_and_roster(self):
        status = {
            "teams": {
                "CIN": {
                    "abbr": "CIN",
                    "out": [
                        {"name": "Ja'Marr Chase", "id": "1", "status": "Out"},
                        {"name": "Tee Higgins", "id": "2", "status": "Questionable"},
                    ],
                    "active": [],
                }
            }
        }
        roster = pd.DataFrame([
            {"week": 16, "team": "CIN", "full_name": "Injured Guy", "espn_id": 3, "status": "RES"},
            {"week": 16, "team": "CIN", "full_name": "Tee Higgins", "espn_id": 2, "status": "ACT"},
        ])
        index = pz.availability_index(status, roster)
        self.assertTrue(pz.player_is_out(index, "CIN", "Ja'Marr Chase", "1"))
        self.assertTrue(pz.player_is_out(index, "CIN", "Injured Guy", "3"))
        self.assertFalse(pz.player_is_out(index, "CIN", "Tee Higgins", "2"))

    def test_week_16_and_2025_rows_are_dropped(self):
        stats = pd.DataFrame([
            {"season": 2026, "week": 15, "season_type": "REG", "team": "LA", "opponent_team": "WAS",
             "position": "QB", "player_id": "a", "player_display_name": "A", "passing_yards": 10,
             "passing_tds": 1, "passing_epa": 1, "attempts": 1, "completions": 1, "rushing_yards": 0,
             "rushing_tds": 0, "carries": 0, "receptions": 0, "targets": 0, "receiving_yards": 0,
             "receiving_tds": 0, "receiving_air_yards": 0, "game_id": "g15"},
            {"season": 2026, "week": 16, "season_type": "REG", "team": "LA", "opponent_team": "WAS",
             "position": "QB", "player_id": "a", "player_display_name": "A", "passing_yards": 400,
             "passing_tds": 4, "passing_epa": 9, "attempts": 1, "completions": 1, "rushing_yards": 0,
             "rushing_tds": 0, "carries": 0, "receptions": 0, "targets": 0, "receiving_yards": 0,
             "receiving_tds": 0, "receiving_air_yards": 0, "game_id": "g16"},
            {"season": 2025, "week": 15, "season_type": "REG", "team": "LA", "opponent_team": "WAS",
             "position": "QB", "player_id": "a", "player_display_name": "A", "passing_yards": 500,
             "passing_tds": 5, "passing_epa": 9, "attempts": 1, "completions": 1, "rushing_yards": 0,
             "rushing_tds": 0, "carries": 0, "receptions": 0, "targets": 0, "receiving_yards": 0,
             "receiving_tds": 0, "receiving_air_yards": 0, "game_id": "old"},
        ])
        kept = pz.prepare_stats(stats, 2026)
        self.assertEqual(list(kept["week"]), [15])
        self.assertEqual(list(kept["team"]), ["LAR"])
        self.assertEqual(list(kept["opponent_team"]), ["WSH"])


class PayloadTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.payload = load_payload()
        cls.board = json.loads(BOARD.read_text())

    def test_meta_and_sources(self):
        meta = self.payload["meta"]
        self.assertEqual(meta["season"], 2026)
        self.assertEqual(meta["week"], 16)
        self.assertEqual(meta["pbpWeeks"], [1, 15])
        self.assertEqual(meta["saturdayGames"], ["CIN-IND", "WSH-MIN"])
        self.assertEqual(meta["saturdayTeams"], ["CIN", "IND", "MIN", "WSH"])
        self.assertTrue(meta["generatedAtUtc"])
        self.assertTrue(meta["generatedAtEt"])
        self.assertIn("sources", meta)
        self.assertIn("methodology", meta)

    def test_team_eruption_covers_32_teams_and_5_metrics(self):
        block = self.payload["teamEruption"]
        self.assertEqual(block["windowGames"], 8)
        self.assertEqual(set(block["metrics"]), set(TEAM_METRICS))
        for key, metric in block["metrics"].items():
            teams = metric["teams"]
            self.assertEqual(len(teams), 32, key)
            self.assertEqual({row["team"] for row in teams}, NFL_TEAMS)
            for field in ("label", "unit", "window", "xMid", "yMid", "xMean", "yMean"):
                self.assertIn(field, metric)
            for row in teams:
                for field in ("team", "opp", "isHome", "gameKey", "matchupLabel", "isSaturdayGame",
                              "gamesOff", "gamesDef", "x", "y", "quadrant"):
                    self.assertIn(field, row)
                self.assertIn(row["quadrant"], [
                    "Eruption Spot", "Bad O vs. Bad D", "Good O vs. Good D", "Bad O vs. Good D",
                ])
                self.assertRegex(row["matchupLabel"], r"^(vs\.|@) [A-Z]{2,3}$")

    def test_player_matchups_have_required_fields(self):
        block = self.payload["playerMatchups"]
        self.assertEqual(block["windowPlayerGames"], 6)
        self.assertEqual(block["sosWindowWeeks"], [10, 15])
        self.assertEqual(set(block["metrics"]), set(PLAYER_METRICS))
        for metric in block["metrics"].values():
            self.assertGreater(metric["count"], 0)
            self.assertEqual(metric["count"], len(metric["players"]))
            for player in metric["players"]:
                self.assertTrue(player["espnId"])
                self.assertEqual(
                    player["headshotUrl"],
                    f"https://a.espncdn.com/i/headshots/nfl/players/full/{player['espnId']}.png",
                )
                self.assertEqual(player["x"], player["avgL6"])
                self.assertEqual(player["y"], player["sosAdjOppAllowed"])

    def test_field_zone_grid_is_complete(self):
        maps = self.payload["fieldZoneHeatMaps"]
        self.assertEqual(maps["zoneOrder"], ZONE_ORDER)
        board_keys = []
        for game in self.board["games"]:
            board_keys.append(f"{pz.canon_team(game['away'])}-{pz.canon_team(game['home'])}")
        self.assertEqual(set(maps["games"]), set(board_keys))
        self.assertEqual(len(maps["games"]), 16)
        for game in maps["games"].values():
            for side_name in ("awayOffense", "homeOffense"):
                side = game[side_name]
                self.assertEqual(set(side["zones"]), set(ZONE_ORDER))
                for zone in side["zones"].values():
                    self.assertEqual(set(zone["metrics"]), {"yards", "receptions", "tds"})
                    starter = zone["projectedStarter"]
                    for field in ("name", "position", "espnId", "headshotUrl", "usageNote"):
                        self.assertIn(field, starter)
                    self.assertTrue(starter["espnId"])
                    self.assertTrue(str(starter["headshotUrl"]).startswith("https://a.espncdn.com/i/headshots/nfl/players/full/"))
                    for cell in zone["metrics"].values():
                        self.assertIn("value", cell)
                        self.assertIn("unitLabel", cell)
                        self.assertIn("rank", cell)

    def test_zone_metric_ranks_are_exact_bijections(self):
        maps = self.payload["fieldZoneHeatMaps"]
        ranks = {(zone, metric): {} for zone in ZONE_ORDER for metric in ("yards", "receptions", "tds")}
        for game in maps["games"].values():
            for side_name in ("awayOffense", "homeOffense"):
                defense = game[side_name]["defense"]
                for zone, payload in game[side_name]["zones"].items():
                    for metric, cell in payload["metrics"].items():
                        ranks[(zone, metric)][defense] = cell["rank"]
        self.assertEqual(len(ranks), 24)
        for key, by_defense in ranks.items():
            self.assertEqual(len(by_defense), 32, key)
            self.assertEqual(sorted(by_defense.values()), list(range(1, 33)), key)

    def test_payload_has_zero_nan_or_infinity(self):
        bad = [
            path for path, value in walk_numbers(self.payload)
            if math.isnan(value) or math.isinf(value)
        ]
        self.assertEqual(bad, [])
        text = DATA.read_text()
        self.assertNotIn("NaN", text)
        self.assertNotIn("Infinity", text)

    def test_zero_out_ir_doubtful_bleed(self):
        status = None
        if STATUS.exists():
            status = json.loads(STATUS.read_text())
        else:
            try:
                status = pz.load_status()
            except Exception as exc:  # noqa: BLE001
                self.skipTest(f"status feed unavailable: {exc}")
        index = pz.availability_index(status, pd.DataFrame())
        bleed = []
        for metric in self.payload["playerMatchups"]["metrics"].values():
            for player in metric["players"]:
                if pz.player_is_out(index, player["team"], player["name"], player["espnId"]):
                    bleed.append(("player", player["name"], player["team"]))
        for game in self.payload["fieldZoneHeatMaps"]["games"].values():
            for side_name in ("awayOffense", "homeOffense"):
                team = game[side_name]["offense"]
                for zone in game[side_name]["zones"].values():
                    starter = zone["projectedStarter"]
                    if pz.player_is_out(index, team, starter["name"], starter["espnId"]):
                        bleed.append(("starter", starter["name"], team))
        self.assertEqual(bleed, [])

    def test_matchup_lab_covers_every_game_with_five_starters(self):
        lab = self.payload["matchupLab"]
        self.assertEqual(lab["zoneOrder"], ["air_deep", "air_mid", "air_short", "runDefense"])
        self.assertEqual(len(lab["games"]), 16)
        slots = ("wrDeep", "wrMid", "teShort", "qb", "rb")
        for game in lab["games"].values():
            self.assertTrue(game["badge"])
            for side_name in ("awayOffense", "homeOffense"):
                side = game[side_name]
                self.assertIn("offense vs.", side["headline"])
                self.assertEqual(set(side["zones"]), set(lab["zoneOrder"]))
                self.assertEqual(set(side["players"]), set(slots))
                for zone in side["zones"].values():
                    self.assertIn(zone["tier"], ["FAVORABLE", "NEUTRAL", "DIFFICULT"])
                    self.assertGreaterEqual(zone["rank"], 1)
                    self.assertLessEqual(zone["rank"], 32)
                for slot in slots:
                    card = side["players"][slot]
                    self.assertTrue(card["espnId"], slot)
                    self.assertTrue(card["headshotUrl"].startswith("https://a.espncdn.com/i/headshots/nfl/players/full/"))
                    self.assertGreaterEqual(len(card["stats"]), 3)
                    for stat in card["stats"]:
                        self.assertTrue(math.isfinite(stat["value"]))
                        self.assertNotEqual(str(stat["value"]), "X")

    def test_matchup_lab_zone_ranks_are_bijections_and_bands_do_not_overlap(self):
        lab = self.payload["matchupLab"]
        for band in lab["zoneOrder"]:
            ranks = {}
            for game in lab["games"].values():
                for side_name in ("awayOffense", "homeOffense"):
                    side = game[side_name]
                    ranks[side["defense"]] = side["zones"][band]["rank"]
            self.assertEqual(sorted(ranks.values()), list(range(1, 33)), band)
        self.assertEqual(pz.lab_pass_mask.__name__, "lab_pass_mask")
        frame = pd.DataFrame({
            "pass_attempt": [1, 1, 1, 1],
            "receiver_player_id": ["a", "b", "c", "d"],
            "air_yards": [22.0, 14.0, 9.0, -2.0],
            "two_point_attempt": [0, 0, 0, 0],
        })
        deep = pz.lab_pass_mask(frame, "air_deep")
        mid = pz.lab_pass_mask(frame, "air_mid")
        short = pz.lab_pass_mask(frame, "air_short")
        self.assertEqual(list(deep), [True, False, False, False])
        self.assertEqual(list(mid), [False, True, False, False])
        self.assertEqual(list(short), [False, False, True, True])
        self.assertFalse(bool((deep & mid).any() or (deep & short).any() or (mid & short).any()))

    def test_cin_ind_header_matches_verified_week_15_rates(self):
        side = self.payload["matchupLab"]["games"]["CIN-IND"]["awayOffense"]
        self.assertEqual(side["headline"], "Bengals offense vs. Colts defense")
        self.assertEqual(side["offenseSeason"]["passYdsG"], 276.1)
        self.assertEqual(side["offenseSeason"]["passRank"], 1)
        self.assertEqual(side["offenseSeason"]["rushYdsG"], 86.9)
        self.assertEqual(side["offenseSeason"]["rushRank"], 30)
        self.assertEqual(side["defenseSeason"]["passYdsAllowedG"], 212.6)
        self.assertEqual(side["defenseSeason"]["passRank"], 11)
        self.assertEqual(side["defenseSeason"]["rushYdsAllowedG"], 131.5)
        self.assertEqual(side["defenseSeason"]["rushRank"], 28)
        self.assertEqual(side["players"]["qb"]["name"], "Joe Burrow")

    def test_qb_starters_honor_week_16_overrides(self):
        found = {}
        for game in self.payload["fieldZoneHeatMaps"]["games"].values():
            for side_name in ("awayOffense", "homeOffense"):
                found[game[side_name]["offense"]] = game[side_name]["zones"]["qb_pass"]["projectedStarter"]["name"]
        self.assertEqual(found["PIT"], "Will Howard")
        self.assertEqual(found["ATL"], "Daniel Jones")
        self.assertNotEqual(found["PIT"], "Aaron Rodgers")
        self.assertNotEqual(found["ATL"], "Andy Dalton")


if __name__ == "__main__":
    unittest.main()
