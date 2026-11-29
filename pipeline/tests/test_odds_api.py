import io
import json
import os
import sys
import tempfile
import unittest
import urllib.error
import urllib.parse
from contextlib import redirect_stdout
from datetime import date, datetime, timedelta, timezone
from email.message import Message
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from nflboard.gameday import carry_parlay_prices, carry_touchdown_prices  # noqa: E402
from odds_api import (  # noqa: E402
    COOLDOWN,
    DEFAULT_DAILY_CAP,
    DEFAULT_MONTHLY_CAP,
    DEFAULT_RUN_CAP,
    FINAL_WINDOW,
    _better,
    config_from_env,
    default_fetch,
    fill_odds,
    main,
    market_is_due,
)

KEY = "secret-key-should-not-leak"
NOW = datetime(2026, 11, 29, 16, 0, tzinfo=timezone.utc)
KICK = "2026-11-29T18:00:00Z"
LATER = "2026-11-29T21:20:00Z"
STAMP = "2026-11-29T15:30:00Z"
AS_OF = "Nov 29, 10:30 AM ET"


def headers(last, used, remaining):
    return {
        "x-requests-last": str(last),
        "x-requests-used": str(used),
        "x-requests-remaining": str(remaining),
    }


def query(url):
    return urllib.parse.parse_qs(urllib.parse.urlparse(url).query)


def markets_of(url):
    return query(url)["markets"][0].split(",")


def config(**overrides):
    values = {"key": KEY, "monthly_cap": 450, "run_cap": 80}
    values.update(overrides)
    return values


def td_pick(player, prop, price=None, book=None):
    return {"player": player, "prop": prop, "price": price, "book": book}


def td_game(key="BUF@MIA", kickoff=KICK, picks=None, snapshot=None):
    picks = picks if picks is not None else [td_pick("James Cook", "Anytime TD")]
    game = {
        "key": key,
        "kickoffUtc": kickoff,
        "sides": [{"rows": [{
            "confident": picks[0] if picks else None,
            "relativelySafe": picks[1] if len(picks) > 1 else None,
            "upside": picks[2:],
        }]}],
    }
    if snapshot is not None:
        game["priceSnapshot"] = snapshot
    return game


def leg(player, market, side, line, price=None, book=None, kind="prop"):
    priced = price not in (None, "")
    return {
        "kind": kind,
        "player": player,
        "team": "BUF",
        "market": market,
        "side": side,
        "line": line,
        "price": price,
        "book": book,
        "price_str": None if not priced else f"{price} {book}",
        "asof": None,
        "priced": priced,
    }


def save_week(root, games, parlays, week=13):
    data = root / "dashboard" / "src" / "data"
    data.mkdir(parents=True)
    (data / f"td-riskscale-wk{week}.json").write_text(json.dumps({"season": 2026, "week": week, "games": games}, indent=2) + "\n")
    (data / f"parlays-wk{week}.json").write_text(json.dumps({"version": 2, "week": week, "games": parlays}, indent=2) + "\n")


def read_week(root, week=13):
    data = root / "dashboard" / "src" / "data"
    return (
        json.loads((data / f"td-riskscale-wk{week}.json").read_text()),
        json.loads((data / f"parlays-wk{week}.json").read_text()),
    )


def event(event_id, away, home, commence=KICK):
    return {"id": event_id, "away_team": away, "home_team": home, "commence_time": commence}


def book(title, rows):
    return {"key": title.lower().replace(" ", ""), "title": title, "markets": rows}


def market(key, outcomes, last=STAMP):
    return {"key": key, "last_update": last, "outcomes": outcomes}


def over(player, point, price):
    return {"name": "Over", "description": player, "price": price, "point": point}


def yes(player, price):
    return {"name": "Yes", "description": player, "price": price}


def no(player, price):
    return {"name": "No", "description": player, "price": price}


class Script:
    def __init__(self, handler):
        self.calls = []
        self.handler = handler

    def __call__(self, url):
        self.calls.append(url)
        return self.handler(url)


def odds_calls(script):
    return [url for url in script.calls if "/odds?" in url]


def run(root, script, weeks=None, now=None, **overrides):
    return fill_odds(
        root,
        weeks=weeks or [13],
        config=config(**overrides),
        only_date=date(2026, 11, 29),
        now=now or NOW,
        fetch=script,
    )


REPO_LEDGER = (Path(__file__).resolve().parents[1] / "state" / "odds_api_usage.json").resolve()


def isolated_usage_path(root: Path, sandbox: Path) -> Path:
    """Keep test ledgers off the committed file. A temp root stays inside that root."""
    path = Path(root) / "pipeline" / "state" / "odds_api_usage.json"
    if path.resolve() == REPO_LEDGER:
        return sandbox / "odds_api_usage.json"
    return path


class OddsApiTest(unittest.TestCase):
    def setUp(self):
        sandbox = tempfile.TemporaryDirectory()
        self.addCleanup(sandbox.cleanup)
        folder = Path(sandbox.name)
        patcher = patch("odds_api.usage_path", side_effect=lambda root: isolated_usage_path(root, folder))
        self.addCleanup(patcher.stop)
        patcher.start()

    def assert_no_key(self, root):
        for path in root.rglob("*.json"):
            self.assertNotIn(KEY, path.read_text())

    def test_missing_key_does_not_fetch_or_write(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            save_week(root, [td_game()], {"BUF-MIA": {"legs": [leg("James Cook", "Rush yds", "Over", 64.5)]}})

            def boom(url):
                raise AssertionError(url)

            self.assertEqual(run(root, boom, key=None), 0)
            self.assertEqual(run(root, boom, key=""), 0)
            td, parlays = read_week(root)
            self.assertIsNone(td["games"][0]["sides"][0]["rows"][0]["confident"]["price"])
            self.assertIsNone(parlays["games"]["BUF-MIA"]["legs"][0]["price"])
            self.assertFalse((root / "pipeline" / "state" / "odds_api_usage.json").exists())

    def test_main_without_a_key_is_silent(self):
        with tempfile.TemporaryDirectory() as folder:
            buf = io.StringIO()
            env = {name: value for name, value in os.environ.items() if name != "ODDS_API_KEY"}
            with patch.dict(os.environ, env, clear=True), redirect_stdout(buf):
                code = main(["--game-day", "--season", "2026", "--week", "13", "--root", folder])
            self.assertEqual(code, 0)
            self.assertEqual(buf.getvalue(), "")

    def test_exact_line_is_saved_and_a_near_line_is_not(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            save_week(root, [td_game(picks=[td_pick("James Cook", "2+ TDs")])], {"BUF-MIA": {"legs": [
                leg("James Cook", "Rush yds", "Over", 64.5),
                leg("James Cook", "Rush yds", "Over", 80.5),
                leg("Buffalo moneyline", "ML", "Yes", None, kind="ml"),
            ]}})

            def handler(url):
                if "/events?" in url and "/odds?" not in url:
                    return 200, headers(0, 4, 496), [event("buf-mia", "Buffalo Bills", "Miami Dolphins")]
                if markets_of(url) == ["player_rush_yds"]:
                    return 200, headers(1, 5, 495), {"bookmakers": [book("DraftKings", [market("player_rush_yds", [over("James Cook", 64.5, -115)])])]}
                if markets_of(url) == ["player_rush_yds_alternate"]:
                    return 200, headers(1, 6, 494), {"bookmakers": [book("FanDuel", [market("player_rush_yds_alternate", [over("James Cook", 70.5, -105)])])]}
                raise AssertionError(url)

            script = Script(handler)
            self.assertEqual(run(root, script), 1)
            td, parlays = read_week(root)
            self.assertIsNone(td["games"][0]["sides"][0]["rows"][0]["confident"]["price"])
            legs = parlays["games"]["BUF-MIA"]["legs"]
            self.assertEqual(legs[0]["price"], -115)
            self.assertEqual(legs[0]["book"], "DraftKings")
            self.assertEqual(legs[0]["priceSource"], "odds-api")
            self.assertEqual(legs[0]["asOf"], AS_OF)
            self.assertEqual(legs[0]["asof"], AS_OF)
            self.assertEqual(legs[0]["price_str"], "-115 DraftKings")
            self.assertTrue(legs[0]["priced"])
            self.assertIsNone(legs[1]["price"])
            self.assertFalse(legs[1]["priced"])
            self.assertIsNone(legs[2]["price"])
            self.assertEqual(query(odds_calls(script)[0])["regions"], ["us"])
            self.assert_no_key(root)

    def test_existing_prices_are_not_replaced(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            save_week(
                root,
                [td_game(picks=[
                    td_pick("James Cook", "Anytime TD", "-125", "Polymarket"),
                    td_pick("Ray Davis", "Anytime TD"),
                ], snapshot={"source": "getoddy.com best price across books", "asOf": "Nov 27, 11:00 AM ET", "playersPriced": 1})],
                {"BUF-MIA": {"snapshot": {"props_asof": "Nov 27, 11:00 AM ET"}, "legs": [
                    leg("James Cook", "Rush yds", "Over", 64.5, -110, "FanDuel"),
                    leg("Ray Davis", "Rush yds", "Over", 20.5),
                ]}},
            )

            def handler(url):
                if "/odds?" not in url:
                    return 200, headers(0, 1, 499), [event("buf-mia", "Buffalo Bills", "Miami Dolphins")]
                self.assertEqual(markets_of(url), ["player_anytime_td", "player_rush_yds"])
                return 200, headers(2, 3, 497), {"bookmakers": [book("DraftKings", [
                    market("player_anytime_td", [yes("James Cook", -140), yes("Ray Davis", 180), no("Ray Davis", -220)]),
                    market("player_rush_yds", [over("James Cook", 64.5, 150), over("Ray Davis", 20.5, -105)]),
                ])]}

            self.assertEqual(run(root, Script(handler)), 2)
            td, parlays = read_week(root)
            row = td["games"][0]["sides"][0]["rows"][0]
            self.assertEqual(row["confident"]["price"], "-125")
            self.assertEqual(row["confident"]["book"], "Polymarket")
            self.assertNotIn("priceSource", row["confident"])
            self.assertEqual(row["relativelySafe"]["price"], "+180")
            self.assertEqual(row["relativelySafe"]["book"], "DraftKings")
            self.assertEqual(row["relativelySafe"]["priceSource"], "odds-api")
            self.assertEqual(row["relativelySafe"]["asOf"], AS_OF)
            self.assertEqual(td["games"][0]["priceSnapshot"]["asOf"], "Nov 27, 11:00 AM ET")
            self.assertEqual(td["games"][0]["priceSnapshot"]["source"], "getoddy.com best price across books")
            self.assertEqual(td["games"][0]["priceSnapshot"]["playersPriced"], 2)
            legs = parlays["games"]["BUF-MIA"]["legs"]
            self.assertEqual(legs[0]["price"], -110)
            self.assertEqual(legs[0]["book"], "FanDuel")
            self.assertNotIn("priceSource", legs[0])
            self.assertEqual(legs[1]["price"], -105)
            self.assertEqual(legs[1]["priceSource"], "odds-api")
            self.assertEqual(parlays["games"]["BUF-MIA"]["snapshot"]["props_asof"], "Nov 27, 11:00 AM ET")

    def test_best_price_and_name_suffix(self):
        self.assertTrue(_better({"price": -105, "book": "FanDuel"}, {"price": -120, "book": "DraftKings"}))
        self.assertTrue(_better({"price": 150, "book": "BetMGM"}, {"price": -110, "book": "DraftKings"}))
        self.assertFalse(_better({"price": -110, "book": "FanDuel"}, {"price": -110, "book": "DraftKings"}))
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            save_week(root, [td_game(picks=[])], {"BUF-MIA": {"legs": [
                leg("Kenneth Walker III", "Rec yds", "Over", 27.5),
            ]}})

            def handler(url):
                if "/odds?" not in url:
                    return 200, headers(0, 0, 500), [event("buf-mia", "Buffalo Bills", "Miami Dolphins")]
                return 200, headers(1, 1, 499), {"bookmakers": [
                    book("DraftKings", [market("player_reception_yds", [over("Kenneth Walker", 27.5, -120)])]),
                    book("FanDuel", [market("player_reception_yds", [over("Kenneth Walker", 27.5, -105)])]),
                ]}

            script = Script(handler)
            self.assertEqual(run(root, script), 1)
            self.assertEqual(len(odds_calls(script)), 1)
            self.assertNotIn("alternate", odds_calls(script)[0])
            _, parlays = read_week(root)
            saved = parlays["games"]["BUF-MIA"]["legs"][0]
            self.assertEqual(saved["price"], -105)
            self.assertEqual(saved["book"], "FanDuel")
            self.assertEqual(saved["priceSource"], "odds-api")
            self.assertIn("Odds API", parlays["games"]["BUF-MIA"]["snapshot"]["note"])

    def test_alternate_is_used_only_when_credits_remain(self):
        def build(root):
            save_week(root, [td_game(picks=[])], {"BUF-MIA": {"legs": [leg("James Cook", "Rush yds", "Over", 80.5)]}})

        def handler(url):
            if "/odds?" not in url:
                return 200, headers(0, 0, 500), [event("buf-mia", "Buffalo Bills", "Miami Dolphins")]
            found = markets_of(url)
            if found == ["player_rush_yds"]:
                return 200, headers(1, 1, 499), {"bookmakers": [book("DraftKings", [market("player_rush_yds", [over("James Cook", 64.5, -115)])])]}
            if found == ["player_rush_yds_alternate"]:
                return 200, headers(1, 2, 498), {"bookmakers": [book("FanDuel", [market("player_rush_yds_alternate", [over("James Cook", 80.5, -105)])])]}
            raise AssertionError(url)

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            build(root)
            script = Script(handler)
            self.assertEqual(run(root, script), 1)
            self.assertEqual([markets_of(url) for url in odds_calls(script)], [["player_rush_yds"], ["player_rush_yds_alternate"]])
            _, parlays = read_week(root)
            self.assertEqual(parlays["games"]["BUF-MIA"]["legs"][0]["price"], -105)
            self.assertEqual(parlays["games"]["BUF-MIA"]["legs"][0]["book"], "FanDuel")

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            build(root)
            script = Script(handler)
            self.assertEqual(run(root, script, run_cap=1), 0)
            self.assertEqual([markets_of(url) for url in odds_calls(script)], [["player_rush_yds"]])
            _, parlays = read_week(root)
            self.assertIsNone(parlays["games"]["BUF-MIA"]["legs"][0]["price"])

    def test_a_started_game_and_another_day_are_not_requested(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            save_week(root, [
                td_game(kickoff="2026-11-29T15:00:00Z"),
                td_game(key="KC@LAR", kickoff="2026-12-01T01:15:00Z", picks=[td_pick("Kyren Williams", "Anytime TD")]),
            ], {
                "BUF-MIA": {"legs": [leg("James Cook", "Rush yds", "Over", 64.5)]},
                "KC-LAR": {"legs": [leg("Kyren Williams", "Rush yds", "Over", 70.5)]},
            })

            def boom(url):
                raise AssertionError(url)

            self.assertEqual(run(root, boom), 0)

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            save_week(root, [td_game()], {"BUF-MIA": {"legs": []}})

            def handler(url):
                if "/odds?" in url:
                    raise AssertionError(url)
                return 200, headers(0, 0, 500), [event("buf-mia", "Buffalo Bills", "Miami Dolphins", "2026-11-29T15:30:00Z")]

            self.assertEqual(run(root, Script(handler)), 0)
            td, _ = read_week(root)
            self.assertIsNone(td["games"][0]["sides"][0]["rows"][0]["confident"]["price"])

    def test_run_cap_and_monthly_ledger_stop_later_requests(self):
        games = [
            td_game(picks=[]),
            td_game(key="NYJ@NE", kickoff=LATER, picks=[]),
        ]
        parlays = {
            "BUF-MIA": {"legs": [leg("James Cook", "Rush yds", "Over", 64.5)]},
            "NYJ-NE": {"legs": [leg("Breece Hall", "Rush yds", "Over", 70.5)]},
        }

        def handler(url):
            if "/odds?" not in url:
                return 200, headers(0, 0, 500), [
                    event("buf-mia", "Buffalo Bills", "Miami Dolphins"),
                    event("nyj-ne", "New York Jets", "New England Patriots", LATER),
                ]
            found = markets_of(url)
            if "buf-mia" in url and found == ["player_rush_yds"]:
                return 200, headers(1, 1, 499), {"bookmakers": [book("DraftKings", [market("player_rush_yds", [over("James Cook", 64.5, -110)])])]}
            raise AssertionError(url)

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            save_week(root, games, parlays)
            script = Script(handler)
            self.assertEqual(run(root, script, run_cap=1), 1)
            self.assertEqual(len(odds_calls(script)), 1)
            _, parlays_out = read_week(root)
            self.assertEqual(parlays_out["games"]["BUF-MIA"]["legs"][0]["price"], -110)
            self.assertIsNone(parlays_out["games"]["NYJ-NE"]["legs"][0]["price"])
            stored = json.loads((root / "pipeline" / "state" / "odds_api_usage.json").read_text())
            month = stored["months"]["2026-11"]
            self.assertEqual(month["spent"], 1)
            self.assertEqual(month["cap"], 450)
            self.assertEqual(month["requestsUsed"], 1)
            self.assertEqual(month["requestsRemaining"], 499)
            self.assertEqual(month["events"]["BUF@MIA"]["cost"], 1)
            self.assertNotIn(KEY, json.dumps(stored))

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            save_week(root, games, parlays)
            state = root / "pipeline" / "state"
            state.mkdir(parents=True)
            (state / "odds_api_usage.json").write_text(json.dumps({
                "months": {"2026-11": {"spent": 450, "cap": 450, "requestsUsed": 450, "requestsRemaining": 50, "events": {}}}
            }))

            def boom(url):
                raise AssertionError(url)

            self.assertEqual(run(root, boom), 0)

    def test_errors_fail_soft_and_keep_earlier_prices(self):
        games = [
            td_game(picks=[]),
            td_game(key="NYJ@NE", kickoff=LATER, picks=[]),
        ]
        parlays = {
            "BUF-MIA": {"legs": [leg("James Cook", "Rush yds", "Over", 64.5)]},
            "NYJ-NE": {"legs": [leg("Breece Hall", "Rush yds", "Over", 70.5)]},
        }

        def slate(url):
            if "/odds?" not in url:
                return 200, headers(0, 5, 495), [
                    event("buf-mia", "Buffalo Bills", "Miami Dolphins"),
                    event("nyj-ne", "New York Jets", "New England Patriots", LATER),
                ]
            if "buf-mia" in url:
                return 200, headers(1, 6, 494), {"bookmakers": [book("DraftKings", [market("player_rush_yds", [over("James Cook", 64.5, -110)])])]}
            return 429, headers(0, 6, 494), b""

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            save_week(root, games, parlays)
            script = Script(slate)
            self.assertEqual(run(root, script), 1)
            _, parlays_out = read_week(root)
            self.assertEqual(parlays_out["games"]["BUF-MIA"]["legs"][0]["price"], -110)
            self.assertIsNone(parlays_out["games"]["NYJ-NE"]["legs"][0]["price"])
            self.assertEqual(len(odds_calls(script)), 2)

        for status in (401, 429, 500):
            with tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                save_week(root, [td_game()], {"BUF-MIA": {"legs": [leg("James Cook", "Rush yds", "Over", 64.5)]}})

                def handler(url, status=status):
                    if "/odds?" in url:
                        raise AssertionError(url)
                    return status, headers(0, 9, 491), b'{"message":"no"}'

                self.assertEqual(run(root, Script(handler)), 0)
                _, parlays_out = read_week(root)
                self.assertIsNone(parlays_out["games"]["BUF-MIA"]["legs"][0]["price"])

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            save_week(root, [td_game()], {"BUF-MIA": {"legs": [leg("James Cook", "Rush yds", "Over", 64.5)]}})

            def broken(url):
                raise OSError(f"timed out {url}")

            buf = io.StringIO()
            with redirect_stdout(buf):
                self.assertEqual(run(root, broken), 0)
            self.assertNotIn(KEY, buf.getvalue())
            self.assertIn("***", buf.getvalue())
            self.assertFalse((root / "pipeline" / "state" / "odds_api_usage.json").exists())

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            save_week(root, [td_game()], {"BUF-MIA": {"legs": []}})

            def bad_json(url):
                return 200, headers(0, 1, 499), b"not-json"

            self.assertEqual(run(root, Script(bad_json)), 0)

    def test_a_priced_slate_makes_no_request(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            save_week(
                root,
                [td_game(picks=[td_pick("James Cook", "Anytime TD", "-130", "DraftKings"), td_pick("James Cook", "2+ TDs")])],
                {"BUF-MIA": {"legs": [leg("James Cook", "Rush yds", "Over", 64.5, -110, "FanDuel")]}},
            )

            def boom(url):
                raise AssertionError(url)

            self.assertEqual(run(root, boom), 0)

    def test_carry_keeps_the_odds_api_label(self):
        old_td = td_game(picks=[td_pick("James Cook", "Anytime TD", "+180", "DraftKings")])
        old_td["sides"][0]["rows"][0]["confident"]["priceSource"] = "odds-api"
        old_td["sides"][0]["rows"][0]["confident"]["asOf"] = AS_OF
        rebuilt = td_game()
        carried = carry_touchdown_prices(old_td, rebuilt)
        pick = carried["sides"][0]["rows"][0]["confident"]
        self.assertEqual(pick["price"], "+180")
        self.assertEqual(pick["book"], "DraftKings")
        self.assertEqual(pick["priceSource"], "odds-api")
        self.assertEqual(pick["asOf"], AS_OF)

        old_leg = leg("James Cook", "Rush yds", "Over", 64.5, -105, "FanDuel")
        old_leg["priceSource"] = "odds-api"
        old_leg["asOf"] = AS_OF
        old_leg["asof"] = AS_OF
        fresh = leg("James Cook", "Rush yds", "Over", 64.5)
        merged = carry_parlay_prices({"legs": [old_leg]}, {"legs": [fresh]})
        self.assertEqual(merged["legs"][0]["price"], -105)
        self.assertEqual(merged["legs"][0]["priceSource"], "odds-api")
        self.assertEqual(merged["legs"][0]["asOf"], AS_OF)

    def test_cap_environment_and_workflow_secret(self):
        with patch.dict(os.environ, {"ODDS_API_KEY": "k", "ODDS_API_MONTHLY_CAP": "100", "ODDS_API_DAILY_CAP": "40", "ODDS_API_RUN_CAP": "7"}):
            loaded = config_from_env()
        self.assertEqual(loaded["monthly_cap"], 100)
        self.assertEqual(loaded["daily_cap"], 40)
        self.assertEqual(loaded["run_cap"], 7)
        with patch.dict(os.environ, {"ODDS_API_KEY": "k", "ODDS_API_MONTHLY_CAP": "nope", "ODDS_API_DAILY_CAP": "-3", "ODDS_API_RUN_CAP": "-1"}):
            loaded = config_from_env()
        self.assertEqual(loaded["monthly_cap"], 450)
        self.assertEqual(loaded["daily_cap"], 120)
        self.assertEqual(loaded["run_cap"], 80)

        workflow = Path(__file__).resolve().parents[2] / ".github" / "workflows" / "gameday-refresh.yml"
        text = workflow.read_text()
        step = text.split("Fill blank props from The Odds API", 1)[1].split("- name:", 1)[0]
        self.assertIn("ODDS_API_KEY: ${{ secrets.ODDS_API_KEY }}", step)
        self.assertIn("python pipeline/odds_api.py --game-day", step)
        weekly = text.split("Rebuild the week", 1)[1].split("Rebuild backup", 1)[0]
        self.assertNotIn("odds_api.py", weekly)
        self.assertLess(text.index("prices.py --game-day"), text.index("odds_api.py --game-day"))
        self.assertIn("pipeline/state/odds_api_usage.json", text)
        self.assertEqual(DEFAULT_MONTHLY_CAP, 450)
        self.assertEqual(DEFAULT_DAILY_CAP, 120)
        self.assertEqual(DEFAULT_RUN_CAP, 80)
        self.assertEqual(COOLDOWN, timedelta(hours=3))
        self.assertEqual(FINAL_WINDOW, timedelta(minutes=90))

    def test_an_exact_odds_api_line_replaces_nearest_line_and_a_miss_keeps_it(self):
        def nearest(player, line, book_line):
            saved = leg(player, "Rush yds", "Over", line, -110, "FanDuel")
            saved.update({
                "priceSource": "nearest-line",
                "source": "nearest-line",
                "bookLine": book_line,
                "lineDiff": book_line - line,
                "price_str": f"-110 FanDuel · nearest line {book_line}",
                "flags": "nearest line, not the model line",
                "asof": "Nov 27, 2:23 PM ET",
            })
            return saved

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            save_week(root, [td_game(picks=[])], {"BUF-MIA": {"legs": [nearest("James Cook", 64.5, 70.5)]}})

            def handler(url):
                if "/odds?" not in url:
                    return 200, headers(0, 0, 500), [event("buf-mia", "Buffalo Bills", "Miami Dolphins")]
                found = markets_of(url)
                if found == ["player_rush_yds"]:
                    return 200, headers(1, 1, 499), {"bookmakers": [book("DraftKings", [market("player_rush_yds", [over("James Cook", 64.5, -125)])])]}
                raise AssertionError(url)

            self.assertEqual(run(root, Script(handler)), 1)
            _, parlays = read_week(root)
            saved = parlays["games"]["BUF-MIA"]["legs"][0]
            self.assertEqual(saved["price"], -125)
            self.assertEqual(saved["book"], "DraftKings")
            self.assertEqual(saved["priceSource"], "odds-api")
            self.assertEqual(saved["source"], "odds-api")
            self.assertEqual(saved["price_str"], "-125 DraftKings")
            self.assertNotIn("bookLine", saved)
            self.assertNotIn("lineDiff", saved)
            self.assertNotIn("nearest", saved.get("flags") or "")
            stored = json.loads((root / "pipeline" / "state" / "odds_api_usage.json").read_text())
            self.assertEqual(stored["months"]["2026-11"]["spent"], 1)
            self.assertEqual(stored["months"]["2026-11"]["cap"], 450)
            self.assertEqual(stored["days"]["2026-11-29"]["spent"], 1)
            self.assertEqual(stored["days"]["2026-11-29"]["cap"], 120)

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            save_week(root, [td_game(picks=[])], {"BUF-MIA": {"legs": [nearest("James Cook", 64.5, 70.5)]}})

            def miss(url):
                if "/odds?" not in url:
                    return 200, headers(0, 0, 500), [event("buf-mia", "Buffalo Bills", "Miami Dolphins")]
                found = markets_of(url)
                if found == ["player_rush_yds"]:
                    return 200, headers(1, 1, 499), {"bookmakers": [book("DraftKings", [market("player_rush_yds", [over("James Cook", 70.5, -115)])])]}
                if found == ["player_rush_yds_alternate"]:
                    return 200, headers(1, 2, 498), {"bookmakers": [book("FanDuel", [market("player_rush_yds_alternate", [over("James Cook", 80.5, -105)])])]}
                raise AssertionError(url)

            self.assertEqual(run(root, Script(miss)), 0)
            _, parlays = read_week(root)
            saved = parlays["games"]["BUF-MIA"]["legs"][0]
            self.assertEqual(saved["price"], -110)
            self.assertEqual(saved["book"], "FanDuel")
            self.assertEqual(saved["priceSource"], "nearest-line")
            self.assertEqual(saved["bookLine"], 70.5)
            self.assertEqual(saved["price_str"], "-110 FanDuel · nearest line 70.5")
            stored = json.loads((root / "pipeline" / "state" / "odds_api_usage.json").read_text())
            self.assertEqual(stored["months"]["2026-11"]["spent"], 2)

    def test_short_room_prices_blank_legs_before_nearest_line_upgrades(self):
        def nearest(player):
            saved = leg(player, "Rush yds", "Over", 64.5, -110, "FanDuel")
            saved.update({"priceSource": "nearest-line", "source": "nearest-line", "bookLine": 70.5, "lineDiff": 6})
            return saved

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            save_week(root, [
                td_game(picks=[]),
                td_game(key="NYJ@NE", kickoff=LATER, picks=[]),
            ], {
                "BUF-MIA": {"legs": [nearest("James Cook")]},
                "NYJ-NE": {"legs": [leg("Breece Hall", "Rush yds", "Over", 70.5)]},
            })

            def handler(url):
                if "/odds?" not in url:
                    return 200, headers(0, 0, 500), [
                        event("buf-mia", "Buffalo Bills", "Miami Dolphins"),
                        event("nyj-ne", "New York Jets", "New England Patriots", LATER),
                    ]
                self.assertIn("nyj-ne", url)
                self.assertEqual(markets_of(url), ["player_rush_yds"])
                return 200, headers(1, 1, 499), {"bookmakers": [book("DraftKings", [market("player_rush_yds", [over("Breece Hall", 70.5, -105)])])]}

            script = Script(handler)
            self.assertEqual(run(root, script, run_cap=1), 1)
            _, parlays = read_week(root)
            self.assertEqual(parlays["games"]["NYJ-NE"]["legs"][0]["price"], -105)
            self.assertEqual(parlays["games"]["NYJ-NE"]["legs"][0]["priceSource"], "odds-api")
            self.assertEqual(parlays["games"]["BUF-MIA"]["legs"][0]["priceSource"], "nearest-line")
            self.assertEqual(parlays["games"]["BUF-MIA"]["legs"][0]["price"], -110)
            self.assertEqual(len(odds_calls(script)), 1)

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            rush = nearest("James Cook")
            save_week(root, [td_game(picks=[])], {"BUF-MIA": {"legs": [
                leg("Khalil Shakir", "Receptions", "Over", 4.5),
                rush,
            ]}})

            def handler(url):
                if "/odds?" not in url:
                    return 200, headers(0, 0, 500), [event("buf-mia", "Buffalo Bills", "Miami Dolphins")]
                self.assertEqual(markets_of(url), ["player_receptions"])
                return 200, headers(1, 1, 499), {"bookmakers": [book("DraftKings", [market("player_receptions", [over("Khalil Shakir", 4.5, -115)])])]}

            self.assertEqual(run(root, Script(handler), run_cap=1), 1)
            _, parlays = read_week(root)
            legs = parlays["games"]["BUF-MIA"]["legs"]
            self.assertEqual(legs[0]["price"], -115)
            self.assertEqual(legs[0]["priceSource"], "odds-api")
            self.assertEqual(legs[1]["price"], -110)
            self.assertEqual(legs[1]["priceSource"], "nearest-line")
            self.assertEqual(legs[1]["bookLine"], 70.5)

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            save_week(root, [
                td_game(picks=[]),
                td_game(key="NYJ@NE", kickoff=LATER, picks=[]),
            ], {
                "BUF-MIA": {"legs": [nearest("James Cook")]},
                "NYJ-NE": {"legs": [nearest("Breece Hall")]},
            })

            def handler(url):
                if "/odds?" not in url:
                    return 200, headers(0, 0, 500), [
                        event("buf-mia", "Buffalo Bills", "Miami Dolphins"),
                        event("nyj-ne", "New York Jets", "New England Patriots", LATER),
                    ]
                self.assertIn("buf-mia", url)
                return 200, headers(1, 1, 499), {"bookmakers": [book("DraftKings", [market("player_rush_yds", [over("James Cook", 64.5, -125)])])]}

            self.assertEqual(run(root, Script(handler), run_cap=1), 1)
            _, parlays = read_week(root)
            self.assertEqual(parlays["games"]["BUF-MIA"]["legs"][0]["priceSource"], "odds-api")
            self.assertEqual(parlays["games"]["NYJ-NE"]["legs"][0]["priceSource"], "nearest-line")

    def test_urlopen_http_error_is_a_status(self):
        message = Message()
        message["X-Requests-Used"] = "3"
        message["X-Requests-Remaining"] = "497"
        error = urllib.error.HTTPError("https://api.the-odds-api.com/v4/sports", 401, "Unauthorized", message, io.BytesIO(b"{}"))
        with patch("odds_api.urllib.request.urlopen", side_effect=error):
            status, got, body = default_fetch("https://api.the-odds-api.com/v4/sports")
        self.assertEqual(status, 401)
        self.assertEqual(got["x-requests-used"], "3")
        self.assertEqual(body, b"{}")

    def test_daily_cap_is_part_of_the_room(self):
        games = [
            td_game(picks=[]),
            td_game(key="NYJ@NE", kickoff=LATER, picks=[]),
        ]
        parlays = {
            "BUF-MIA": {"legs": [leg("James Cook", "Rush yds", "Over", 64.5)]},
            "NYJ-NE": {"legs": [leg("Breece Hall", "Rush yds", "Over", 70.5)]},
        }

        def handler(url):
            if "/odds?" not in url:
                return 200, headers(0, 10, 490), [
                    event("buf-mia", "Buffalo Bills", "Miami Dolphins"),
                    event("nyj-ne", "New York Jets", "New England Patriots", LATER),
                ]
            if "buf-mia" in url:
                return 200, headers(1, 11, 489), {"bookmakers": [book("DraftKings", [market("player_rush_yds", [over("James Cook", 64.5, -110)])])]}
            raise AssertionError(url)

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            save_week(root, games, parlays)
            state = root / "pipeline" / "state"
            state.mkdir(parents=True)
            (state / "odds_api_usage.json").write_text(json.dumps({
                "months": {"2026-11": {"spent": 10, "requestsUsed": 10, "requestsRemaining": 490, "events": {}}},
                "days": {"2026-11-29": {"spent": 120, "cap": 120}},
            }))

            def boom(url):
                raise AssertionError(url)

            self.assertEqual(run(root, boom), 0)

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            save_week(root, games, parlays)
            state = root / "pipeline" / "state"
            state.mkdir(parents=True)
            (state / "odds_api_usage.json").write_text(json.dumps({
                "months": {"2026-11": {"spent": 10, "requestsUsed": 10, "requestsRemaining": 490, "events": {}}},
                "days": {"2026-11-29": {"spent": 119, "cap": 120}},
            }))
            script = Script(handler)
            self.assertEqual(run(root, script), 1)
            self.assertEqual(len(odds_calls(script)), 1)
            stored = json.loads((root / "pipeline" / "state" / "odds_api_usage.json").read_text())
            self.assertEqual(stored["days"]["2026-11-29"]["spent"], 120)
            self.assertEqual(stored["requests"]["BUF@MIA"]["player_rush_yds"], NOW.isoformat())
            _, parlays_out = read_week(root)
            self.assertEqual(parlays_out["games"]["BUF-MIA"]["legs"][0]["price"], -110)
            self.assertIsNone(parlays_out["games"]["NYJ-NE"]["legs"][0]["price"])

    def test_a_market_waits_three_hours_then_one_more_near_kickoff(self):
        kick = datetime(2026, 11, 29, 23, 0, tzinfo=timezone.utc)
        first = datetime(2026, 11, 29, 16, 0, tzinfo=timezone.utc)
        self.assertFalse(market_is_due(first, kick, first + timedelta(hours=2, minutes=59)))
        self.assertTrue(market_is_due(first, kick, first + timedelta(hours=3)))
        early = datetime(2026, 11, 29, 18, 0, tzinfo=timezone.utc)
        window_start = early - timedelta(minutes=90)
        self.assertTrue(market_is_due(window_start - timedelta(minutes=1), early, window_start))
        self.assertFalse(market_is_due(window_start, early, window_start + timedelta(minutes=10)))
        self.assertTrue(market_is_due(None, kick, first))
        self.assertFalse(market_is_due(first, first, first))

        def miss(url):
            if "/odds?" not in url:
                return 200, headers(0, 0, 500), [event("buf-mia", "Buffalo Bills", "Miami Dolphins", "2026-11-29T23:00:00Z")]
            return 200, headers(1, 1, 499), {"bookmakers": [book("DraftKings", [market("player_rush_yds", [over("James Cook", 64.5, -115)])])]}

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            save_week(root, [td_game(picks=[], kickoff="2026-11-29T23:00:00Z")], {
                "BUF-MIA": {"legs": [leg("James Cook", "Rush yds", "Over", 80.5)]},
            })
            self.assertEqual(run(root, Script(miss), run_cap=1), 0)
            stored = json.loads((root / "pipeline" / "state" / "odds_api_usage.json").read_text())
            self.assertEqual(stored["requests"]["BUF@MIA"]["player_rush_yds"], NOW.isoformat())

            def boom(url):
                raise AssertionError(url)

            self.assertEqual(run(root, boom, now=NOW + timedelta(minutes=30), run_cap=1), 0)
            again = Script(miss)
            self.assertEqual(run(root, again, now=NOW + timedelta(hours=3), run_cap=1), 0)
            self.assertEqual(len(odds_calls(again)), 1)
            _, parlays = read_week(root)
            self.assertIsNone(parlays["games"]["BUF-MIA"]["legs"][0]["price"])

        def final_handler(url):
            if "/odds?" not in url:
                return 200, headers(0, 0, 500), [event("buf-mia", "Buffalo Bills", "Miami Dolphins")]
            return 200, headers(1, 1, 499), {"bookmakers": [book("DraftKings", [market("player_rush_yds", [over("James Cook", 64.5, -115)])])]}

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            save_week(root, [td_game(picks=[])], {"BUF-MIA": {"legs": [leg("James Cook", "Rush yds", "Over", 80.5)]}})
            self.assertEqual(run(root, Script(final_handler), run_cap=1), 0)
            near = NOW + timedelta(minutes=100)
            final = Script(final_handler)
            self.assertEqual(run(root, final, now=near, run_cap=1), 0)
            self.assertEqual(len(odds_calls(final)), 1)
            stored = json.loads((root / "pipeline" / "state" / "odds_api_usage.json").read_text())
            self.assertEqual(stored["requests"]["BUF@MIA"]["player_rush_yds"], near.isoformat())

            def boom(url):
                raise AssertionError(url)

            self.assertEqual(run(root, boom, now=near + timedelta(minutes=20), run_cap=1), 0)


if __name__ == "__main__":
    unittest.main()
