import json
import math
import shutil
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

import prop_zones as pz
import prop_zones_v2 as v2
import prop_zones_v31 as v31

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

    def test_v2_role_badges_and_ngs_nulls(self):
        self.assertEqual(v2.role_badge_for("WR", 1), "WR1")
        self.assertEqual(v2.role_badge_for("WR", 2), "WR2")
        self.assertEqual(v2.role_badge_for("WR", 3), "WR3")
        self.assertEqual(v2.role_badge_for("TE", 1), "TE1")
        self.assertEqual(v2.role_badge_for("RB", 1), "RB1")
        self.assertEqual(v2.role_badge_for("QB", 1), "QB1")
        missing = v2.ngs_for_player({}, "00-0000000", "WR")
        self.assertIsNone(missing["avgSeparation"])
        self.assertIsNone(missing["avgCushion"])
        self.assertIsNone(missing["source"])

    def test_v2_rank_helpers_are_bijections(self):
        values = {team: float(index) for index, team in enumerate(pz.NFL_TEAMS)}
        high = v2.rank_high_best(values)
        low = v2.rank_low_best(values)
        self.assertEqual(sorted(high.values()), list(range(1, 33)))
        self.assertEqual(sorted(low.values()), list(range(1, 33)))
        self.assertEqual(high["WSH"], 1)
        self.assertEqual(low["ARI"], 1)

    def test_missing_latest_roster_players_are_excluded_from_pool(self):
        stats = pd.DataFrame([
            {"player_id": "cut-1", "player_display_name": "Cut Guy", "team": "MIN", "position": "WR", "week": 15},
            {"player_id": "act-1", "player_display_name": "Active Guy", "team": "MIN", "position": "WR", "week": 15},
            {"player_id": "dev-1", "player_display_name": "Daniel Jones", "team": "ATL", "position": "QB", "week": 15},
        ])
        roster = pd.DataFrame([
            {"week": 15, "team": "MIN", "full_name": "Cut Guy", "espn_id": 11, "gsis_id": "cut-1", "status": "CUT", "position": "WR"},
            {"week": 16, "team": "MIN", "full_name": "Active Guy", "espn_id": 12, "gsis_id": "act-1", "status": "ACT", "position": "WR"},
            {"week": 16, "team": "ATL", "full_name": "Daniel Jones", "espn_id": 13, "gsis_id": "dev-1", "status": "DEV", "position": "QB"},
        ])
        lookup = {
            "cut-1": {"name": "Cut Guy", "position": "WR", "espnId": "11", "team": "MIN"},
            "act-1": {"name": "Active Guy", "position": "WR", "espnId": "12", "team": "MIN"},
            "dev-1": {"name": "Daniel Jones", "position": "QB", "espnId": "13", "team": "ATL"},
        }
        index = {"outIds": set(), "outNames": set(), "activeIds": set()}
        pool = pz.healthy_skill_players(stats, roster, lookup, index, {"MIN", "ATL"}, {"ATL": "Daniel Jones"})
        names = {row["name"] for row in pool}
        self.assertNotIn("Cut Guy", names)
        self.assertIn("Active Guy", names)
        self.assertIn("Daniel Jones", names)
        without_override = pz.healthy_skill_players(stats, roster, lookup, index, {"MIN", "ATL"})
        self.assertNotIn("Daniel Jones", {row["name"] for row in without_override})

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
        path = ROOT / "dashboard" / "src" / "data" / "prop-zones-wk17.json"
        if not path.exists():
            self.skipTest("prop-zones-wk17.json has not been generated")
        payload = json.loads(path.read_text())
        status = None
        status_path = ROOT / "pipeline" / ".cache" / "status-wk17.json"
        if status_path.exists():
            status = json.loads(status_path.read_text())
        else:
            try:
                status = pz.load_status()
            except Exception as exc:  # noqa: BLE001
                self.skipTest(f"status feed unavailable: {exc}")
        index = pz.availability_index(status, pd.DataFrame())
        bleed = []
        for metric in payload["playerMatchups"]["metrics"].values():
            for player in metric["players"]:
                if pz.player_is_out(index, player["team"], player["name"], player["espnId"]):
                    bleed.append(("player", player["name"], player["team"]))
        for game in payload["fieldZoneHeatMaps"]["games"].values():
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

    def test_v2_matchup_lab_fields_ranks_and_backups(self):
        lab = self.payload["matchupLab"]
        self.assertEqual(lab.get("schemaVersion"), 3)
        self.assertGreaterEqual(self.payload["meta"].get("ftnJoinRate", 0), 0.95)
        blitz, box, pressure, rz = {}, {}, {}, {}
        slots = ("wrDeep", "wrMid", "teShort", "qb", "rb")
        for game in lab["games"].values():
            for side_name in ("awayOffense", "homeOffense"):
                side = game[side_name]
                overlay = side["tacticalOverlay"]
                for field in ("blitzRatePct", "blitzRateRank", "heavyBoxRatePct", "heavyBoxRateRank",
                              "pressureRatePct", "pressureRateRank", "blitzYpaAllowed", "heavyBoxYpcAllowed"):
                    self.assertIn(field, overlay)
                    self.assertTrue(math.isfinite(overlay[field]))
                blitz[side["defense"]] = overlay["blitzRateRank"]
                box[side["defense"]] = overlay["heavyBoxRateRank"]
                pressure[side["defense"]] = overlay["pressureRateRank"]
                rz[side["defense"]] = side["rzSplits"]["rzTdRateRank"]
                for field in ("rzTdRateAllowed", "i10TdRateAllowed", "i5TdRateAllowed",
                              "blitzRzTdRateAllowed", "heavyBoxRzTdRateAllowed"):
                    self.assertIn(field, side["rzSplits"])
                self.assertEqual(set(side["backups"]), {"deep", "intermediate", "short", "run"})
                starter_ids = {side["players"][slot]["espnId"] for slot in slots}
                for zone, rows in side["backups"].items():
                    self.assertGreaterEqual(len(rows), 1, (game["gameKey"], side["offense"], zone))
                    self.assertLessEqual(len(rows), 4, (game["gameKey"], side["offense"], zone))
                    for row in rows:
                        self.assertTrue(row["espnId"])
                        self.assertTrue(row["headshotUrl"].startswith("https://a.espncdn.com/i/headshots/nfl/players/full/"))
                        self.assertTrue(row["roleBadge"])
                        self.assertNotIn(row["espnId"], starter_ids)
                        for field in ("snapPctL4", "targetsOrCarries", "rzTouches", "ydsPerGame"):
                            self.assertTrue(math.isfinite(row[field]))
                for slot in slots:
                    card = side["players"][slot]
                    self.assertTrue(card.get("roleBadge"), (card["name"], slot))
                    self.assertIn("rzSplits", card)
                    self.assertIn("ngs", card)
                    ngs = card["ngs"]
                    for field in ("avgSeparation", "avgCushion", "avgIntendedAirYards", "ryoe", "avgTimeToThrow"):
                        self.assertIn(field, ngs)
                        if ngs[field] is not None:
                            self.assertTrue(math.isfinite(ngs[field]))
        for ranks in (blitz, box, pressure, rz):
            self.assertEqual(sorted(ranks.values()), list(range(1, 33)))
        chase = lab["games"]["CIN-IND"]["awayOffense"]["players"]["wrDeep"]
        self.assertEqual(chase["name"], "Ja'Marr Chase")
        self.assertEqual(chase["roleBadge"], "WR1")
        self.assertIsNotNone(chase["ngs"]["avgSeparation"])
        self.assertGreater(chase["rzSplits"]["rzTargets"], 0)

    def test_v2_zero_out_ir_doubtful_bleed_includes_backups(self):
        path = ROOT / "dashboard" / "src" / "data" / "prop-zones-wk17.json"
        if not path.exists():
            self.skipTest("prop-zones-wk17.json has not been generated")
        payload = json.loads(path.read_text())
        status = None
        status_path = ROOT / "pipeline" / ".cache" / "status-wk17.json"
        if status_path.exists():
            status = json.loads(status_path.read_text())
        else:
            try:
                status = pz.load_status()
            except Exception as exc:  # noqa: BLE001
                self.skipTest(f"status feed unavailable: {exc}")
        roster = pd.DataFrame()
        roster_path = ROOT / "pipeline" / ".cache" / "roster_2026.csv"
        if roster_path.exists():
            roster = pd.read_csv(roster_path)
        index = pz.availability_index(status, roster)
        bleed = []
        for game in payload["matchupLab"]["games"].values():
            for side_name in ("awayOffense", "homeOffense"):
                team = game[side_name]["offense"]
                for card in game[side_name]["players"].values():
                    if pz.player_is_out(index, team, card["name"], card["espnId"]):
                        bleed.append(("starter", card["name"], team))
                for rows in game[side_name]["backups"].values():
                    for row in rows:
                        if pz.player_is_out(index, team, row["name"], row["espnId"]):
                            bleed.append(("backup", row["name"], team))
        self.assertEqual(bleed, [])

    def test_payload_has_zero_empty_strings(self):
        empty = []

        def walk(payload, path="$"):
            if isinstance(payload, dict):
                for key, value in payload.items():
                    walk(value, f"{path}.{key}")
                return
            if isinstance(payload, list):
                for index, value in enumerate(payload):
                    walk(value, f"{path}[{index}]")
                return
            if payload == "":
                empty.append(path)

        walk(self.payload)
        self.assertEqual(empty, [])

    def test_free_agents_missing_from_latest_roster_are_absent(self):
        banned = {
            ("MIN", "Jauan Jennings"),
            ("ATL", "Beaux Collins"),
            ("PIT", "Aaron Rodgers"),
            ("NYG", "Najee Harris"),
            ("HOU", "Dare Ogunbowale"),
            ("PHI", "Marquise Brown"),
            ("PHI", "Elijah Mitchell"),
            ("ATL", "Tua Tagovailoa"),
        }
        found = []
        for metric in self.payload["playerMatchups"]["metrics"].values():
            for player in metric["players"]:
                if (player["team"], player["name"]) in banned:
                    found.append(("playerMatchups", player["team"], player["name"]))
        for game in self.payload["fieldZoneHeatMaps"]["games"].values():
            for side_name in ("awayOffense", "homeOffense"):
                team = game[side_name]["offense"]
                for zone in game[side_name]["zones"].values():
                    starter = zone["projectedStarter"]
                    if (team, starter["name"]) in banned:
                        found.append(("fieldStarter", team, starter["name"]))
        for game in self.payload["matchupLab"]["games"].values():
            for side_name in ("awayOffense", "homeOffense"):
                team = game[side_name]["offense"]
                for card in game[side_name]["players"].values():
                    if (team, card["name"]) in banned:
                        found.append(("labStarter", team, card["name"]))
                for rows in game[side_name]["backups"].values():
                    for row in rows:
                        if (team, row["name"]) in banned:
                            found.append(("backup", team, row["name"]))
        self.assertEqual(found, [])
        atl = None
        for game in self.payload["matchupLab"]["games"].values():
            for side_name in ("awayOffense", "homeOffense"):
                if game[side_name]["offense"] == "ATL":
                    atl = game[side_name]["players"]["qb"]
        self.assertIsNotNone(atl)
        self.assertEqual(atl["name"], "Daniel Jones")
        self.assertEqual(atl["roleBadge"], "QB1")

    def test_v3_external_sources_and_coverage_coverage(self):
        sources = self.payload.get("externalSources") or {}
        for key in ("sharpCoverageSchemes", "sharpPositionalYpt", "sumerSports", "edgehalla"):
            self.assertIn(key, sources)
            self.assertTrue(sources[key]["url"])
            self.assertTrue(sources[key]["updatedLabel"])
        for key in ("sharpCoverageSchemes", "sharpPositionalYpt", "sumerSports"):
            self.assertTrue(sources[key]["fetchedAt"])
        edgehalla = sources["edgehalla"]
        if edgehalla.get("fallback"):
            self.assertFalse(edgehalla["ok"])
            if edgehalla.get("fetchedAtUnknown"):
                self.assertIsNone(edgehalla["fetchedAt"])
            else:
                self.assertTrue(edgehalla["fetchedAt"])
        else:
            self.assertTrue(edgehalla["ok"])
            self.assertTrue(edgehalla["fetchedAt"])
            self.assertFalse(edgehalla.get("fetchedAtUnknown"))
        self.assertEqual(sources["edgehalla"]["matchupRows"], 161)
        self.assertEqual(sources["edgehalla"]["cornerbackRows"], 176)
        self.assertEqual(sources["sharpCoverageSchemes"]["teamCount"], 32)
        self.assertEqual(sources["sharpPositionalYpt"]["teamCount"], 32)
        lab = self.payload["matchupLab"]
        self.assertEqual(lab.get("schemaVersion"), 3)
        schemes, ypt = {}, {}
        for game in lab["games"].values():
            for side_name in ("awayOffense", "homeOffense"):
                side = game[side_name]
                overlay = side["tacticalOverlay"]
                scheme = overlay["coverageScheme"]
                positional = overlay["positionalYpt"]
                for field in ("manRatePct", "zoneRatePct", "singleHighRatePct", "twoHighRatePct",
                              "manRank", "zoneRank", "singleHighRank", "twoHighRank"):
                    self.assertIsNotNone(scheme[field], (side["defense"], field))
                schemes[side["defense"]] = scheme
                ypt[side["defense"]] = positional
                for slot in ("wr", "te", "rb", "outside", "slot"):
                    self.assertIsNotNone(positional[slot]["yptAllowed"], (side["defense"], slot))
                    self.assertIsNotNone(positional[slot]["rank"], (side["defense"], slot))
                for card in list(side["players"].values()) + [row for rows in side["backups"].values() for row in rows]:
                    if card.get("position") in {"WR", "TE"}:
                        self.assertIn("routeEfficiency", card)
                        for field in ("routesRun", "yprr", "tprr", "targetSharePct", "adot", "yac", "catchPct", "totalEpa"):
                            self.assertIn(field, card["routeEfficiency"])
                            value = card["routeEfficiency"][field]
                            if value is not None:
                                self.assertTrue(math.isfinite(value))
        self.assertEqual(len(schemes), 32)
        self.assertEqual(len(ypt), 32)
        self.assertEqual(sorted(row["manRank"] for row in schemes.values()), list(range(1, 33)))
        self.assertEqual(sorted(row["wr"]["rank"] for row in ypt.values()), list(range(1, 33)))
        indy = lab["games"]["CIN-IND"]["awayOffense"]["tacticalOverlay"]
        self.assertEqual(indy["coverageScheme"]["manRatePct"], 22.7)
        self.assertEqual(indy["coverageScheme"]["zoneRatePct"], 70.3)
        minnesota = lab["games"]["WSH-MIN"]["awayOffense"]["tacticalOverlay"]
        self.assertEqual(minnesota["coverageScheme"]["zoneRatePct"], 84.6)
        self.assertEqual(minnesota["coverageScheme"]["twoHighRatePct"], 63.6)
        chase = lab["games"]["CIN-IND"]["awayOffense"]["players"]["wrDeep"]["routeEfficiency"]
        self.assertEqual(chase["yprr"], 2.58)
        self.assertEqual(chase["routesRun"], 503)
        diggs = lab["games"]["WSH-MIN"]["awayOffense"]["players"]["wrMid"]["routeEfficiency"]
        self.assertEqual(diggs["yprr"], 1.79)

    def test_v31_edgehalla_covers_all_16_games_and_32_teams(self):
        lab = self.payload["matchupLab"]
        self.assertEqual(len(lab["games"]), 16)
        teams = set()
        matched = unmatched = 0
        shadow = set()
        for game in lab["games"].values():
            for side_name in ("awayOffense", "homeOffense"):
                side = game[side_name]
                teams.add(side["offense"])
                teams.add(side["defense"])
                overlay = side["tacticalOverlay"]
                self.assertIn("shadowRiskProxy", overlay)
                self.assertTrue(overlay.get("isProxy"))
                if overlay.get("shadowRiskProxy"):
                    shadow.add(side["defense"])
                    self.assertTrue(overlay.get("shadowRiskReason"))
                    self.assertTrue(overlay.get("isProxy"))
                cards = list(side["players"].values()) + [row for rows in side["backups"].values() for row in rows]
                for card in cards:
                    if card.get("position") != "WR":
                        continue
                    self.assertIn("primaryCorner", card)
                    corner = card["primaryCorner"]
                    if corner is None:
                        unmatched += 1
                        continue
                    matched += 1
                    self.assertTrue(corner["name"])
                    for field in ("yptAllowed", "passerRatingAllowed", "cmpPct", "adotAllowed"):
                        value = corner[field]
                        if value is not None:
                            self.assertTrue(math.isfinite(value))
        self.assertEqual(teams, NFL_TEAMS)
        self.assertGreaterEqual(matched, 200)
        chase = lab["games"]["CIN-IND"]["awayOffense"]["players"]["wrDeep"]["primaryCorner"]
        self.assertEqual(chase["name"], "Charvarius Ward")
        self.assertEqual(chase["yptAllowed"], 7.3)
        self.assertEqual(chase["passerRatingAllowed"], 79.7)
        self.assertEqual(chase["rank"], 12)
        higgins = lab["games"]["CIN-IND"]["awayOffense"]["players"]["wrMid"]["primaryCorner"]
        self.assertEqual(higgins["name"], "Cam Taylor-Britt")
        treadwell = lab["games"]["CIN-IND"]["homeOffense"]["players"]["wrMid"]["primaryCorner"]
        self.assertEqual(treadwell["name"], "DJ Turner II")
        diggs = lab["games"]["WSH-MIN"]["awayOffense"]["players"]["wrMid"]["primaryCorner"]
        self.assertEqual(diggs["name"], "Byron Murphy Jr.")
        self.assertEqual(diggs["yptAllowed"], 6.4)
        self.assertEqual(diggs["rank"], 107)
        self.assertEqual(lab["games"]["WSH-MIN"]["homeOffense"]["players"]["wrDeep"]["primaryCorner"]["name"], "Trey Amos")
        self.assertEqual(lab["games"]["WSH-MIN"]["homeOffense"]["players"]["wrMid"]["primaryCorner"]["name"], "Amik Robertson")
        self.assertIsNone(lab["games"]["WSH-MIN"]["awayOffense"]["players"]["wrDeep"]["primaryCorner"])
        self.assertIn("IND", shadow)
        self.assertNotIn("MIN", shadow)


FIXTURES = Path(__file__).resolve().parent / "fixtures"
MATCHUPS_HTML = (FIXTURES / "edgehalla-wr-cb-matchups.html").read_text()
CORNERS_HTML = (FIXTURES / "edgehalla-cornerbacks.html").read_text()
CHECKPOINT_HTML = "<html><body>Vercel Security Checkpoint</body></html>"


def _live_fixture_fetcher(url):
    return {
        v31.EDGEHALLA_MATCHUPS_URL: MATCHUPS_HTML,
        v31.EDGEHALLA_CORNERS_URL: CORNERS_HTML,
    }[url]


class EdgehallaFallbackMetadataTests(unittest.TestCase):
    def test_live_success_records_real_fetch_time(self):
        now = datetime(2026, 12, 26, 17, 27, 12, tzinfo=timezone.utc)
        loaded = pz.load_edgehalla_sources(fetcher=_live_fixture_fetcher, now=now)
        stamp = loaded["externalSources"]["edgehalla"]
        self.assertTrue(loaded["ok"])
        self.assertFalse(loaded["fallback"])
        self.assertTrue(stamp["ok"])
        self.assertFalse(stamp["fallback"])
        self.assertEqual(stamp["fetchedAt"], "2026-12-26T17:27:12Z")
        self.assertFalse(stamp["fetchedAtUnknown"])
        self.assertEqual(stamp["matchupRows"], 161)
        self.assertEqual(stamp["cornerbackRows"], 176)

    def test_checkpoint_fallback_records_fallback_and_unknown_original_time(self):
        def blocked(url):
            return CHECKPOINT_HTML

        now = datetime(2026, 12, 26, 23, 24, 41, tzinfo=timezone.utc)
        loaded = pz.load_edgehalla_sources(fetcher=blocked, now=now)
        stamp = loaded["externalSources"]["edgehalla"]
        self.assertFalse(loaded["ok"])
        self.assertTrue(loaded["fallback"])
        self.assertFalse(stamp["ok"])
        self.assertTrue(stamp["fallback"])
        self.assertEqual(stamp["fallbackSource"], v31.EDGEHALLA_FIXTURE_SOURCE)
        self.assertIsNone(stamp["fetchedAt"])
        self.assertTrue(stamp["fetchedAtUnknown"])
        self.assertNotEqual(stamp["fetchedAt"], "2026-12-26T23:24:41Z")
        self.assertEqual(stamp["liveFetchedAt"], "2026-12-26T23:24:41Z")
        self.assertEqual(stamp["matchupRows"], 161)
        self.assertEqual(stamp["cornerbackRows"], 176)
        self.assertEqual(len(loaded["matchups"]["rows"]), 161)

    def test_fixture_fallback_preserves_known_original_fetch_time(self):
        def boom(url):
            raise TimeoutError(f"offline {url}")

        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            shutil.copy(FIXTURES / "edgehalla-wr-cb-matchups.html", folder / "edgehalla-wr-cb-matchups.html")
            shutil.copy(FIXTURES / "edgehalla-cornerbacks.html", folder / "edgehalla-cornerbacks.html")
            (folder / "edgehalla-source.json").write_text(json.dumps({
                "fetchedAt": "2026-12-26T17:27:12Z",
            }))
            now = datetime(2026, 12, 26, 23, 24, 41, tzinfo=timezone.utc)
            loaded = pz.load_edgehalla_sources(fetcher=boom, now=now, fixture_dir=folder)
        stamp = loaded["externalSources"]["edgehalla"]
        self.assertTrue(stamp["fallback"])
        self.assertFalse(stamp["ok"])
        self.assertEqual(stamp["fetchedAt"], "2026-12-26T17:27:12Z")
        self.assertFalse(stamp["fetchedAtUnknown"])
        self.assertNotEqual(stamp["fetchedAt"], stamp["liveFetchedAt"])

    def test_missing_fixtures_leave_fetch_time_unknown(self):
        def boom(url):
            raise TimeoutError(f"offline {url}")

        with tempfile.TemporaryDirectory() as tmp:
            loaded = pz.load_edgehalla_sources(
                fetcher=boom,
                now=datetime(2026, 12, 26, 23, 24, 41, tzinfo=timezone.utc),
                fixture_dir=Path(tmp),
            )
        stamp = loaded["externalSources"]["edgehalla"]
        self.assertFalse(loaded["ok"])
        self.assertFalse(loaded["fallback"])
        self.assertFalse(stamp["ok"])
        self.assertIsNone(stamp["fetchedAt"])
        self.assertTrue(stamp["fetchedAtUnknown"])
        self.assertEqual(loaded["matchups"]["rows"], [])


if __name__ == "__main__":
    unittest.main()
