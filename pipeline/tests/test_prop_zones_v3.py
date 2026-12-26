import unittest
from pathlib import Path

import prop_zones_v3 as v3

FIXTURES = Path(__file__).resolve().parent / "fixtures"
SCHEMES = (FIXTURES / "sharp-coverage-schemes.html").read_text()
POSITION = (FIXTURES / "sharp-coverage-position.html").read_text()
SUMER_WR = (FIXTURES / "sumer-wide-receiver.html").read_text()
SUMER_TE = (FIXTURES / "sumer-tight-end.html").read_text()


class ParserTests(unittest.TestCase):
    def test_team_aliases_cover_sharp_and_sumer_codes(self):
        self.assertEqual(v3.canon_team("Washington Commanders"), "WSH")
        self.assertEqual(v3.canon_team("Los Angeles Rams"), "LAR")
        self.assertEqual(v3.canon_team("WAS"), "WSH")
        self.assertEqual(v3.canon_team("LA"), "LAR")
        self.assertEqual(v3.canon_team("ARZ"), "ARI")
        self.assertEqual(v3.canon_team("BLT"), "BAL")
        self.assertEqual(v3.canon_team("CLV"), "CLE")
        self.assertEqual(v3.canon_team("HST"), "HOU")
        self.assertEqual(v3.canon_team("LV"), "LV")
        self.assertEqual(v3.canon_team("JAX"), "JAX")

    def test_sharp_coverage_schemes_parse_all_32_teams(self):
        parsed = v3.parse_sharp_coverage_schemes(SCHEMES)
        self.assertEqual(parsed["teamCount"], 32)
        self.assertEqual(set(parsed["teams"]), set(v3.NFL_TEAMS))
        self.assertEqual(parsed["updatedLabel"], "Dec 15")
        minnesota = parsed["teams"]["MIN"]
        self.assertEqual(minnesota["manRatePct"], 7.5)
        self.assertEqual(minnesota["zoneRatePct"], 84.6)
        self.assertEqual(minnesota["singleHighRatePct"], 31.0)
        self.assertEqual(minnesota["twoHighRatePct"], 63.6)
        indy = parsed["teams"]["IND"]
        self.assertEqual(indy["manRatePct"], 22.7)
        self.assertEqual(indy["zoneRatePct"], 70.3)
        self.assertEqual(indy["singleHighRatePct"], 47.8)
        self.assertEqual(indy["twoHighRatePct"], 46.7)
        self.assertEqual(parsed["teams"]["WSH"]["manRatePct"], 13.7)
        self.assertEqual(parsed["teams"]["LAR"]["zoneRatePct"], 69.2)
        ranks = [row["manRank"] for row in parsed["teams"].values()]
        self.assertEqual(sorted(ranks), list(range(1, 33)))
        self.assertEqual(parsed["teams"]["CLE"]["manRank"], 1)
        self.assertEqual(parsed["teams"]["MIN"]["zoneRank"], 2)
        self.assertEqual(minnesota["rankConvention"], "1 = highest rate")

    def test_sharp_positional_ypt_parse_all_32_teams(self):
        parsed = v3.parse_sharp_positional_ypt(POSITION)
        self.assertEqual(parsed["teamCount"], 32)
        self.assertEqual(set(parsed["teams"]), set(v3.NFL_TEAMS))
        self.assertEqual(parsed["updatedLabel"], "Dec 15")
        minnesota = parsed["teams"]["MIN"]
        self.assertEqual(minnesota["wr"]["yptAllowed"], 7.7)
        self.assertEqual(minnesota["te"]["yptAllowed"], 6.7)
        self.assertEqual(minnesota["rb"]["yptAllowed"], 4.9)
        self.assertEqual(minnesota["outside"]["yptAllowed"], 8.2)
        self.assertEqual(minnesota["slot"]["yptAllowed"], 7.9)
        self.assertEqual(parsed["teams"]["LV"]["wr"]["yptAllowed"], 9.7)
        self.assertEqual(parsed["teams"]["LV"]["wr"]["rank"], 1)
        self.assertEqual(parsed["teams"]["KC"]["wr"]["rank"], 32)
        for key in ("wr", "te", "rb", "outside", "slot"):
            ranks = [row[key]["rank"] for row in parsed["teams"].values()]
            self.assertEqual(sorted(ranks), list(range(1, 33)), key)
        self.assertIn("highest YPT allowed", parsed["rankConvention"])

    def test_sumer_wr_te_parse_live_columns(self):
        wr = v3.parse_sumer_receiving(SUMER_WR, "WR")
        te = v3.parse_sumer_receiving(SUMER_TE, "TE")
        self.assertEqual(wr["playerCount"], 211)
        self.assertEqual(te["playerCount"], 140)
        self.assertEqual(wr["updatedLabel"], "2026 Season")
        chase = next(row for row in wr["players"] if row["name"] == "Ja'Marr Chase")
        self.assertEqual(chase["team"], "CIN")
        self.assertEqual(chase["routesRun"], 503)
        self.assertEqual(chase["yprr"], 2.58)
        self.assertEqual(chase["tprr"], 0.29)
        self.assertEqual(chase["targetSharePct"], 29.48)
        self.assertEqual(chase["adot"], 10.78)
        self.assertEqual(chase["yac"], 486)
        self.assertEqual(chase["catchPct"], 66.22)
        self.assertEqual(chase["totalEpa"], 107.76)
        diggs = next(row for row in wr["players"] if row["name"] == "Stefon Diggs")
        self.assertEqual(diggs["team"], "WSH")
        nacua = next(row for row in wr["players"] if row["name"] == "Puka Nacua")
        self.assertEqual(nacua["team"], "LAR")
        mcbride = next(row for row in te["players"] if row["name"] == "Trey McBride")
        self.assertEqual(mcbride["team"], "ARI")
        self.assertGreater(mcbride["routesRun"], 0)

    def test_name_matching_strips_suffixes_and_punctuation(self):
        index = v3._route_index([
            {"name": "Ja'Marr Chase", "team": "CIN", "routesRun": 10, "yprr": 2.5, "tprr": 0.2,
             "targetSharePct": 20, "adot": 11, "yac": 40, "catchPct": 70, "totalEpa": 12},
            {"name": "Michael Pittman Jr.", "team": "IND", "routesRun": 8, "yprr": 1.4, "tprr": 0.18,
             "targetSharePct": 15, "adot": 9, "yac": 20, "catchPct": 60, "totalEpa": 3},
        ])
        chase = v3.lookup_route_efficiency(index, "CIN", "JaMarr Chase")
        self.assertEqual(chase["yprr"], 2.5)
        pittman = v3.lookup_route_efficiency(index, "IND", "Michael Pittman")
        self.assertEqual(pittman["routesRun"], 8)
        missing = v3.lookup_route_efficiency(index, "CIN", "Nobody Here")
        self.assertIsNone(missing["yprr"])
        self.assertIsNone(missing["routesRun"])
        nick = v3._route_index([
            {"name": "Chigoziem Okonkwo", "team": "WSH", "routesRun": 333, "yprr": 1.17, "tprr": 0.2,
             "targetSharePct": 18.73, "adot": 6.8, "yac": 191, "catchPct": 63.08, "totalEpa": 11.86},
            {"name": "Mitch Tinsley", "team": "CIN", "routesRun": 40, "yprr": 1.09, "tprr": 0.1,
             "targetSharePct": 3, "adot": 8, "yac": 20, "catchPct": 60, "totalEpa": 2},
        ])
        self.assertEqual(v3.lookup_route_efficiency(nick, "WSH", "Chig Okonkwo")["routesRun"], 333)
        self.assertEqual(v3.lookup_route_efficiency(nick, "CIN", "Mitchell Tinsley")["yprr"], 1.09)

    def test_fetch_failure_returns_null_fields_without_crashing(self):
        def boom(url):
            raise TimeoutError(f"offline {url}")

        loaded = v3.load_v3_sources(fetcher=boom)
        self.assertEqual(loaded["schemes"]["teams"], {})
        self.assertFalse(loaded["externalSources"]["sharpCoverageSchemes"]["ok"])
        payload = {
            "meta": {"methodology": "base", "sources": {}},
            "matchupLab": {
                "schemaVersion": 2,
                "heldForV3": ["Slot vs outside and X vs Z alignment"],
                "games": {
                    "CIN-IND": {
                        "awayOffense": {
                            "offense": "CIN",
                            "defense": "IND",
                            "tacticalOverlay": {"blitzRatePct": 21.1},
                            "players": {
                                "wrDeep": {"name": "Ja'Marr Chase", "position": "WR"},
                                "qb": {"name": "Joe Burrow", "position": "QB"},
                            },
                            "backups": {"deep": [{"name": "Andrei Iosivas", "position": "WR"}]},
                        },
                        "homeOffense": {
                            "offense": "IND",
                            "defense": "CIN",
                            "tacticalOverlay": {"blitzRatePct": 25.0},
                            "players": {
                                "wrDeep": {"name": "Quez Watkins", "position": "WR"},
                            },
                            "backups": {"deep": []},
                        },
                    }
                },
            },
        }
        out = v3.attach_v3(payload, loaded)
        overlay = out["matchupLab"]["games"]["CIN-IND"]["awayOffense"]["tacticalOverlay"]
        self.assertIsNone(overlay["coverageScheme"]["manRatePct"])
        self.assertIsNone(overlay["positionalYpt"]["wr"]["yptAllowed"])
        chase = out["matchupLab"]["games"]["CIN-IND"]["awayOffense"]["players"]["wrDeep"]
        self.assertIsNone(chase["routeEfficiency"]["yprr"])
        self.assertNotIn("routeEfficiency", out["matchupLab"]["games"]["CIN-IND"]["awayOffense"]["players"]["qb"])
        self.assertEqual(out["matchupLab"]["schemaVersion"], 3)
        self.assertTrue(out["externalSources"]["sharpCoverageSchemes"]["fetchedAt"])

    def test_attach_v3_wires_fixture_sources_onto_lab(self):
        def fetcher(url):
            return {
                v3.SHARP_SCHEMES_URL: SCHEMES,
                v3.SHARP_POSITION_URL: POSITION,
                v3.SUMER_WR_URL: SUMER_WR,
                v3.SUMER_TE_URL: SUMER_TE,
            }[url]

        loaded = v3.load_v3_sources(fetcher=fetcher)
        payload = {
            "meta": {"methodology": "base", "sources": {}},
            "matchupLab": {
                "games": {
                    "WSH-MIN": {
                        "awayOffense": {
                            "offense": "WSH",
                            "defense": "MIN",
                            "tacticalOverlay": {},
                            "players": {
                                "wrMid": {"name": "Stefon Diggs", "position": "WR"},
                                "teShort": {"name": "Chig Okonkwo", "position": "TE"},
                            },
                            "backups": {"short": [{"name": "Ben Sinnott", "position": "TE"}]},
                        },
                        "homeOffense": {
                            "offense": "MIN",
                            "defense": "WSH",
                            "tacticalOverlay": {},
                            "players": {
                                "wrDeep": {"name": "Justin Jefferson", "position": "WR"},
                            },
                            "backups": {"deep": []},
                        },
                    }
                }
            },
        }
        out = v3.attach_v3(payload, loaded)
        overlay = out["matchupLab"]["games"]["WSH-MIN"]["awayOffense"]["tacticalOverlay"]
        self.assertEqual(overlay["coverageScheme"]["zoneRatePct"], 84.6)
        self.assertEqual(overlay["coverageScheme"]["twoHighRatePct"], 63.6)
        self.assertEqual(overlay["positionalYpt"]["wr"]["yptAllowed"], 7.7)
        diggs = out["matchupLab"]["games"]["WSH-MIN"]["awayOffense"]["players"]["wrMid"]["routeEfficiency"]
        self.assertEqual(diggs["yprr"], 1.79)
        okonkwo = out["matchupLab"]["games"]["WSH-MIN"]["awayOffense"]["players"]["teShort"]["routeEfficiency"]
        self.assertEqual(okonkwo["routesRun"], 333)
        self.assertEqual(okonkwo["yprr"], 1.17)
        self.assertEqual(out["externalSources"]["sharpCoverageSchemes"]["updatedLabel"], "Dec 15")
        self.assertEqual(out["externalSources"]["sumerSports"]["updatedLabel"], "2026 Season")
        self.assertEqual(out["meta"]["schemaVersion"], 3)


if __name__ == "__main__":
    unittest.main()
