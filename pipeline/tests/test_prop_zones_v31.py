import json
import math
import unittest
from pathlib import Path

import pandas as pd

import prop_zones as pz
import prop_zones_v31 as v31

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "dashboard" / "src" / "data" / "prop-zones-wk16.json"
STATUS = ROOT / "pipeline" / ".cache" / "status-wk16.json"
FIXTURES = Path(__file__).resolve().parent / "fixtures"
MATCHUPS = (FIXTURES / "edgehalla-wr-cb-matchups.html").read_text()
CORNERS = (FIXTURES / "edgehalla-cornerbacks.html").read_text()


def _sources():
    def fetcher(url):
        return {
            v31.EDGEHALLA_MATCHUPS_URL: MATCHUPS,
            v31.EDGEHALLA_CORNERS_URL: CORNERS,
        }[url]

    return v31.load_v31_sources(fetcher=fetcher)


class ParserTests(unittest.TestCase):
    def test_matchups_parse_161_week_16_rows(self):
        parsed = v31.parse_edgehalla_matchups(MATCHUPS)
        self.assertEqual(parsed["matchupRows"], 161)
        self.assertEqual(parsed["updatedLabel"], "Week 16 2026")
        chase = next(row for row in parsed["rows"] if row["receiver"] == "Ja'Marr Chase")
        self.assertEqual(chase["team"], "CIN")
        self.assertEqual(chase["opponent"], "IND")
        self.assertEqual(chase["alignment"], "Left outside")
        self.assertEqual(chase["alignmentBasis"], "depth chart")
        self.assertEqual(chase["likelyCornerName"], "Charvarius Ward")
        self.assertEqual(chase["likelyCornerSpot"], "Right corner")
        self.assertEqual(chase["cornerTargets"], 51)
        self.assertEqual(chase["cornerRank"], 12)
        self.assertEqual(chase["cornerTotal"], 176)
        self.assertEqual(chase["matchupTier"], "Tough")
        nico = next(row for row in parsed["rows"] if row["receiver"] == "Nico Collins")
        self.assertEqual(nico["matchupTier"], "Tough")
        self.assertEqual(nico["opponent"], "PHI")
        treadwell = next(row for row in parsed["rows"] if row["receiver"] == "Laquon Treadwell")
        self.assertEqual(treadwell["team"], "IND")
        self.assertEqual(treadwell["likelyCornerName"], "DJ Turner II")
        diggs = next(row for row in parsed["rows"] if row["receiver"] == "Stefon Diggs")
        self.assertEqual(diggs["team"], "WSH")
        self.assertEqual(diggs["opponent"], "MIN")
        self.assertEqual(diggs["likelyCornerName"], "Byron Murphy Jr.")
        self.assertEqual(diggs["alignment"], "Slot")
        dual = next(row for row in parsed["rows"] if row["receiver"] == "Tyquan Thornton")
        self.assertEqual(len(dual["likelyCorners"]), 2)
        self.assertEqual(dual["likelyCorners"][1]["name"], "Deommodore Lenoir")
        self.assertEqual({row["team"] for row in parsed["rows"]}, set(v31.NFL_TEAMS))

    def test_cornerbacks_parse_176_rows_across_32_teams(self):
        parsed = v31.parse_edgehalla_cornerbacks(CORNERS)
        self.assertEqual(parsed["cornerbackRows"], 176)
        self.assertEqual(parsed["teamCount"], 32)
        ward = next(row for row in parsed["rows"] if row["name"] == "Charvarius Ward")
        self.assertEqual(ward["team"], "IND")
        self.assertEqual(ward["spot"], "Right corner")
        self.assertEqual(ward["targets"], 51)
        self.assertEqual(ward["cmpPct"], 49.0)
        self.assertEqual(ward["yptAllowed"], 7.3)
        self.assertEqual(ward["passerRatingAllowed"], 79.7)
        self.assertEqual(ward["tdAllowed"], 1)
        self.assertEqual(ward["intCount"], 0)
        murphy = next(row for row in parsed["rows"] if row["name"] == "Byron Murphy")
        self.assertEqual(murphy["team"], "MIN")
        self.assertEqual(murphy["yptAllowed"], 6.4)
        self.assertEqual(murphy["passerRatingAllowed"], 54.7)
        self.assertEqual(murphy["targets"], 71)

    def test_name_and_team_normalization_joins_suffixes_and_nicknames(self):
        corners = v31.parse_edgehalla_cornerbacks(CORNERS)
        index = v31._cb_index(corners["rows"])
        self.assertEqual(v31.lookup_corner(index, "CIN", "DJ Turner II")["name"], "DJ Turner")
        self.assertEqual(v31.lookup_corner(index, "MIN", "Byron Murphy Jr.")["name"], "Byron Murphy")
        self.assertEqual(v31.lookup_corner(index, "CIN", "Dax Hill")["name"], "Daxton Hill")
        self.assertEqual(v31.lookup_corner(index, "NYG", "Dru Phillips")["name"], "Andru Phillips")
        self.assertEqual(v31.lookup_corner(index, "DEN", "Pat Surtain II")["name"], "Patrick Surtain II")
        self.assertEqual(v31.lookup_corner(index, "MIA", "JuJu Brents")["name"], "Julius Brents")
        self.assertEqual(v31.lookup_corner(index, "CAR", "Will Lee III")["name"], "Will Lee")
        self.assertEqual(v31.lookup_corner(index, "ATL", "A.J. Terrell Jr.")["name"], "AJ Terrell")
        self.assertEqual(v31.canon_team("WAS"), "WSH")
        self.assertEqual(v31.canon_team("LA"), "LAR")
        self.assertIsNone(v31.lookup_corner(index, "IND", "Nobody Here"))

    def test_fetch_failure_returns_null_fields_without_crashing(self):
        def boom(url):
            raise TimeoutError(f"offline {url}")

        loaded = v31.load_v31_sources(fetcher=boom, fixture_fallback=False)
        self.assertFalse(loaded["ok"])
        self.assertFalse(loaded["fallback"])
        self.assertEqual(loaded["matchups"]["rows"], [])
        payload = {
            "meta": {"methodology": "base", "sources": {}},
            "externalSources": {},
            "matchupLab": {
                "games": {
                    "CIN-IND": {
                        "awayOffense": {
                            "offense": "CIN",
                            "defense": "IND",
                            "tacticalOverlay": {"coverageScheme": {"manRatePct": 22.7, "manRank": 10}},
                            "players": {
                                "wrDeep": {"name": "Ja'Marr Chase", "position": "WR", "roleBadge": "WR1"},
                                "qb": {"name": "Joe Burrow", "position": "QB"},
                            },
                            "backups": {"deep": [{"name": "Andrei Iosivas", "position": "WR"}]},
                        },
                        "homeOffense": {
                            "offense": "IND",
                            "defense": "CIN",
                            "tacticalOverlay": {"coverageScheme": {"manRatePct": 29.4, "manRank": 2}},
                            "players": {"wrMid": {"name": "Laquon Treadwell", "position": "WR", "roleBadge": "WR1"}},
                            "backups": {"deep": []},
                        },
                    }
                }
            },
        }
        out = v31.attach_v31(payload, loaded)
        chase = out["matchupLab"]["games"]["CIN-IND"]["awayOffense"]["players"]["wrDeep"]
        self.assertIsNone(chase["primaryCorner"])
        self.assertFalse(chase["shadowRiskProxy"])
        self.assertNotIn("primaryCorner", out["matchupLab"]["games"]["CIN-IND"]["awayOffense"]["players"]["qb"])
        self.assertFalse(out["externalSources"]["edgehalla"]["ok"])
        self.assertIsNone(out["externalSources"]["edgehalla"]["fetchedAt"])
        self.assertTrue(out["externalSources"]["edgehalla"]["fetchedAtUnknown"])

    def test_checkpoint_html_falls_back_to_repo_fixtures_without_faking_fetch_time(self):
        def blocked(url):
            return "<html><body>Vercel Security Checkpoint x-vercel-challenge</body></html>"

        loaded = v31.load_v31_sources(fetcher=blocked, week=16)
        stamp = loaded["externalSources"]["edgehalla"]
        self.assertFalse(loaded["ok"])
        self.assertTrue(loaded["fallback"])
        self.assertTrue(stamp["fallback"])
        self.assertFalse(stamp["ok"])
        self.assertIsNone(stamp["fetchedAt"])
        self.assertTrue(stamp["fetchedAtUnknown"])
        self.assertEqual(stamp["matchupRows"], 161)
        self.assertEqual(stamp["cornerbackRows"], 176)

        payload = {
            "meta": {"methodology": "base", "sources": {}},
            "externalSources": {},
            "matchupLab": {
                "games": {
                    "CIN-IND": {
                        "awayOffense": {
                            "offense": "CIN",
                            "defense": "IND",
                            "tacticalOverlay": {"coverageScheme": {"manRatePct": 22.7, "manRank": 10}},
                            "players": {"wrDeep": {"name": "Ja'Marr Chase", "position": "WR", "roleBadge": "WR1"}},
                            "backups": {"deep": []},
                        },
                        "homeOffense": {
                            "offense": "IND",
                            "defense": "CIN",
                            "tacticalOverlay": {},
                            "players": {},
                            "backups": {"deep": []},
                        },
                    }
                }
            },
        }
        out = v31.attach_v31(payload, loaded)
        chase = out["matchupLab"]["games"]["CIN-IND"]["awayOffense"]["players"]["wrDeep"]["primaryCorner"]
        self.assertEqual(chase["name"], "Charvarius Ward")
        self.assertTrue(out["externalSources"]["edgehalla"]["fallback"])
        self.assertIsNone(out["externalSources"]["edgehalla"]["fetchedAt"])

    def test_attach_wires_primary_corner_and_shadow_proxy(self):
        loaded = _sources()
        self.assertTrue(loaded["ok"])
        self.assertFalse(loaded["fallback"])
        self.assertEqual(loaded["externalSources"]["edgehalla"]["matchupRows"], 161)
        self.assertEqual(loaded["externalSources"]["edgehalla"]["cornerbackRows"], 176)
        self.assertTrue(loaded["externalSources"]["edgehalla"]["fetchedAt"])
        self.assertFalse(loaded["externalSources"]["edgehalla"]["fetchedAtUnknown"])
        self.assertFalse(loaded["externalSources"]["edgehalla"]["fallback"])
        payload = {
            "meta": {"methodology": "base", "sources": {}},
            "externalSources": {},
            "matchupLab": {
                "games": {
                    "CIN-IND": {
                        "awayOffense": {
                            "offense": "CIN",
                            "defense": "IND",
                            "tacticalOverlay": {"coverageScheme": {"manRatePct": 22.7, "manRank": 10}},
                            "players": {
                                "wrDeep": {"name": "Ja'Marr Chase", "position": "WR", "roleBadge": "WR1"},
                                "wrMid": {"name": "Tee Higgins", "position": "WR", "roleBadge": "WR2"},
                            },
                            "backups": {"short": [{"name": "Mitchell Tinsley", "position": "WR"}]},
                        },
                        "homeOffense": {
                            "offense": "IND",
                            "defense": "CIN",
                            "tacticalOverlay": {"coverageScheme": {"manRatePct": 29.4, "manRank": 2}},
                            "players": {
                                "wrMid": {"name": "Laquon Treadwell", "position": "WR", "roleBadge": "WR1"},
                            },
                            "backups": {"deep": []},
                        },
                    },
                    "WSH-MIN": {
                        "awayOffense": {
                            "offense": "WSH",
                            "defense": "MIN",
                            "tacticalOverlay": {"coverageScheme": {"manRatePct": 7.5, "manRank": 32}},
                            "players": {
                                "wrDeep": {"name": "Antonio Williams", "position": "WR", "roleBadge": "WR2"},
                                "wrMid": {"name": "Stefon Diggs", "position": "WR", "roleBadge": "WR1"},
                            },
                            "backups": {"deep": []},
                        },
                        "homeOffense": {
                            "offense": "MIN",
                            "defense": "WSH",
                            "tacticalOverlay": {"coverageScheme": {"manRatePct": 13.7, "manRank": 26}},
                            "players": {
                                "wrDeep": {"name": "Justin Jefferson", "position": "WR", "roleBadge": "WR1"},
                                "wrMid": {"name": "Jordan Addison", "position": "WR", "roleBadge": "WR2"},
                            },
                            "backups": {"deep": []},
                        },
                    },
                }
            },
        }
        out = v31.attach_v31(payload, loaded)
        chase = out["matchupLab"]["games"]["CIN-IND"]["awayOffense"]["players"]["wrDeep"]["primaryCorner"]
        self.assertEqual(chase["name"], "Charvarius Ward")
        self.assertEqual(chase["yptAllowed"], 7.3)
        self.assertEqual(chase["passerRatingAllowed"], 79.7)
        self.assertEqual(chase["targets"], 51)
        self.assertEqual(chase["rank"], 12)
        self.assertEqual(chase["rankTotal"], 176)
        higgins = out["matchupLab"]["games"]["CIN-IND"]["awayOffense"]["players"]["wrMid"]["primaryCorner"]
        self.assertEqual(higgins["name"], "Cam Taylor-Britt")
        treadwell = out["matchupLab"]["games"]["CIN-IND"]["homeOffense"]["players"]["wrMid"]["primaryCorner"]
        self.assertEqual(treadwell["name"], "DJ Turner II")
        self.assertEqual(treadwell["yptAllowed"], 7.9)
        diggs = out["matchupLab"]["games"]["WSH-MIN"]["awayOffense"]["players"]["wrMid"]["primaryCorner"]
        self.assertEqual(diggs["name"], "Byron Murphy Jr.")
        self.assertEqual(diggs["spot"], "Nickel (slot)")
        self.assertEqual(diggs["yptAllowed"], 6.4)
        self.assertEqual(diggs["passerRatingAllowed"], 54.7)
        self.assertEqual(diggs["rank"], 107)
        jefferson = out["matchupLab"]["games"]["WSH-MIN"]["homeOffense"]["players"]["wrDeep"]["primaryCorner"]
        self.assertEqual(jefferson["name"], "Trey Amos")
        addison = out["matchupLab"]["games"]["WSH-MIN"]["homeOffense"]["players"]["wrMid"]["primaryCorner"]
        self.assertEqual(addison["name"], "Amik Robertson")
        williams = out["matchupLab"]["games"]["WSH-MIN"]["awayOffense"]["players"]["wrDeep"]["primaryCorner"]
        self.assertEqual(williams["name"], "James Pierre")
        indy = out["matchupLab"]["games"]["CIN-IND"]["awayOffense"]["tacticalOverlay"]
        self.assertTrue(indy["shadowRiskProxy"])
        self.assertTrue(indy["isProxy"])
        self.assertIn("elite outside CB", indy["shadowRiskReason"])
        self.assertTrue(out["matchupLab"]["games"]["CIN-IND"]["awayOffense"]["players"]["wrDeep"]["shadowRiskProxy"])
        minnesota = out["matchupLab"]["games"]["WSH-MIN"]["awayOffense"]["tacticalOverlay"]
        self.assertFalse(minnesota["shadowRiskProxy"])
        self.assertIsNone(minnesota["shadowRiskReason"])
        self.assertEqual(out["externalSources"]["edgehalla"]["updatedLabel"], "Week 16 2026")

    def test_out_cb_falls_back_to_next_listed_or_null(self):
        loaded = _sources()
        availability = {
            "outIds": set(),
            "outNames": {("IND", "justin walley"), ("SF", "deommodore lenoir")},
            "activeIds": set(),
        }
        payload = {
            "meta": {"methodology": "base", "sources": {}},
            "externalSources": {},
            "matchupLab": {
                "games": {
                    "CIN-IND": {
                        "awayOffense": {
                            "offense": "CIN",
                            "defense": "IND",
                            "tacticalOverlay": {"coverageScheme": {"manRatePct": 22.7, "manRank": 10}},
                            "players": {"wrDeep": {"name": "Ja'Marr Chase", "position": "WR", "roleBadge": "WR1"}},
                            "backups": {"short": [{"name": "Andrei Iosivas", "position": "WR"}]},
                        },
                        "homeOffense": {
                            "offense": "IND",
                            "defense": "CIN",
                            "tacticalOverlay": {"coverageScheme": {"manRatePct": 29.4, "manRank": 2}},
                            "players": {},
                            "backups": {"deep": []},
                        },
                    },
                    "SF-KC": {
                        "awayOffense": {
                            "offense": "SF",
                            "defense": "KC",
                            "tacticalOverlay": {"coverageScheme": {"manRatePct": 18.3, "manRank": 16}},
                            "players": {},
                            "backups": {"deep": []},
                        },
                        "homeOffense": {
                            "offense": "KC",
                            "defense": "SF",
                            "tacticalOverlay": {"coverageScheme": {"manRatePct": 12.0, "manRank": 28}},
                            "players": {"wrMid": {"name": "Josh Downs", "position": "WR", "roleBadge": "WR3"}},
                            "backups": {"deep": []},
                        },
                    },
                    "KC-SF-DUAL": {
                        "awayOffense": {
                            "offense": "KC",
                            "defense": "SF",
                            "tacticalOverlay": {"coverageScheme": {"manRatePct": 12.0, "manRank": 28}},
                            "players": {"wrDeep": {"name": "Tyquan Thornton", "position": "WR", "roleBadge": "WR4"}},
                            "backups": {"deep": []},
                        },
                        "homeOffense": {
                            "offense": "SF",
                            "defense": "KC",
                            "tacticalOverlay": {},
                            "players": {},
                            "backups": {"deep": []},
                        },
                    },
                }
            },
        }
        out = v31.attach_v31(payload, loaded, availability=availability)
        iosivas = out["matchupLab"]["games"]["CIN-IND"]["awayOffense"]["backups"]["short"][0]
        self.assertIsNone(iosivas["primaryCorner"])
        chase = out["matchupLab"]["games"]["CIN-IND"]["awayOffense"]["players"]["wrDeep"]["primaryCorner"]
        self.assertEqual(chase["name"], "Charvarius Ward")
        downs = out["matchupLab"]["games"]["SF-KC"]["homeOffense"]["players"]["wrMid"]
        self.assertIsNone(downs["primaryCorner"])
        thornton = out["matchupLab"]["games"]["KC-SF-DUAL"]["awayOffense"]["players"]["wrDeep"]["primaryCorner"]
        self.assertEqual(thornton["name"], "Renardo Green")
        # Lenoir is the second listed SF corner on Thornton's Outside proxy row.
        self.assertNotEqual(thornton["name"], "Deommodore Lenoir")

    def test_payload_has_zero_out_ir_doubtful_primary_corners(self):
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
        shadow_bleed = []
        for game in payload["matchupLab"]["games"].values():
            for side_name in ("awayOffense", "homeOffense"):
                side = game[side_name]
                defense = side["defense"]
                overlay = side.get("tacticalOverlay") or {}
                shadow_cb = (overlay.get("shadowCorner") or {}).get("name")
                if shadow_cb and pz.player_is_out(index, defense, shadow_cb, ""):
                    shadow_bleed.append((defense, shadow_cb))
                cards = list(side["players"].values()) + [row for rows in side["backups"].values() for row in rows]
                for card in cards:
                    corner = card.get("primaryCorner") or {}
                    name = corner.get("name")
                    if name and pz.player_is_out(index, defense, name, ""):
                        bleed.append((card.get("name"), defense, name))
                    for field in ("yptAllowed", "passerRatingAllowed"):
                        value = corner.get(field)
                        if value is not None:
                            self.assertTrue(math.isfinite(value))
        self.assertEqual(bleed, [])
        self.assertEqual(shadow_bleed, [])

    def test_wrong_week_fixture_does_not_reuse_another_opponent(self):
        def blocked(url):
            raise TimeoutError(f"offline {url}")

        loaded = v31.load_v31_sources(fetcher=blocked, week=17)
        self.assertFalse(loaded["fallback"])
        self.assertEqual(loaded["matchups"]["rows"], [])
        week16 = v31.lookup_matchup(
            v31._matchup_index(v31.parse_edgehalla_matchups(MATCHUPS)["rows"]),
            "CIN",
            "Ja'Marr Chase",
        )
        self.assertEqual(week16["opponent"], "IND")
        self.assertIsNone(v31.available_matchup(week16, "BAL", None))
        self.assertEqual(v31.available_matchup(week16, "IND", None)["likelyCornerName"], "Charvarius Ward")

    def test_week_17_file_does_not_show_week_16_corners(self):
        path = ROOT / "dashboard" / "src" / "data" / "prop-zones-wk17.json"
        if not path.exists():
            self.skipTest("prop-zones-wk17.json has not been generated")
        payload = json.loads(path.read_text())
        cin = payload["matchupLab"]["games"]["BAL-CIN"]["homeOffense"]["players"]
        self.assertIsNone(cin["wrDeep"].get("primaryCorner"))
        self.assertIsNone(cin["wrMid"].get("primaryCorner"))
        self.assertNotEqual((cin["wrDeep"].get("primaryCorner") or {}).get("name"), "Charvarius Ward")


if __name__ == "__main__":
    unittest.main()
