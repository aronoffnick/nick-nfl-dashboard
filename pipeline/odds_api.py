#!/usr/bin/env python3
"""Fill blank prop prices from The Odds API when a key is configured.

This is a fallback snapshot, run after getoddy (and the nearest-line pass
in prices.py). The dashboard never calls it. With no ODDS_API_KEY the
command returns without printing and without writing. A leg priced only
by nearest-line stays eligible: an exact Odds API line replaces it, and
a miss leaves the nearest-line price in place. Those requests use the
same caps as a blank leg. When the cap is short, soonest-kickoff games
with a fully blank leg are requested before nearest-line upgrades.

Credit math, one region (us). An event-odds request costs
markets × regions, so each market on a game costs 1 credit. The events
list costs 0. The five core markets are anytime touchdown, receiving
yards, receptions, rushing yards, and passing yards. A game that still
needs all five costs 5. A 14-game Sunday where every game needs all five
costs 70 on the first look. Alternate markets are a second request, only
for a game whose featured line missed, and only while the caps have room.

The game-day job runs every 30 minutes, so a blank slate is not requested
again for 3 hours. Each game and market may be requested once more inside
90 minutes of kickoff. A day is also capped at 120 credits Eastern, so
that Sunday stops at 120 instead of repeating the 70-credit look until
the month is gone. The other caps are 450 credits a UTC month (under the
free tier's 500) and 80 a run. ODDS_API_MONTHLY_CAP, ODDS_API_DAILY_CAP,
and ODDS_API_RUN_CAP override them. Usage comes from the
x-requests-used, x-requests-remaining, and x-requests-last headers and
is stored in pipeline/state/odds_api_usage.json. A spent cap, HTTP 401,
HTTP 429, or any other error is logged and the remaining prices stay
blank. Nothing is invented. An exact saved price is left alone.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "pipeline"))

from line_match import NEAREST_FLAG, is_nearest_line  # noqa: E402
from nflboard.correlation import rescore_parlay  # noqa: E402
from nflboard.distribution import restore_model_probability  # noqa: E402
from nflboard.logic import TEAM_NAMES, name_key, recompute_gaps  # noqa: E402
from nflboard.store import data_dir, read_json, write_json  # noqa: E402

ET = ZoneInfo("America/New_York")
API = "https://api.the-odds-api.com/v4"
SPORT = "americanfootball_nfl"
REGION = "us"
SOURCE = "odds-api"
DEFAULT_MONTHLY_CAP = 450
DEFAULT_DAILY_CAP = 120
DEFAULT_RUN_CAP = 80
COOLDOWN = timedelta(hours=3)
FINAL_WINDOW = timedelta(minutes=90)
CORE_MARKETS = (
    "player_anytime_td",
    "player_reception_yds",
    "player_receptions",
    "player_rush_yds",
    "player_pass_yds",
)
ALTERNATES = {
    "player_reception_yds": "player_reception_yds_alternate",
    "player_receptions": "player_receptions_alternate",
    "player_rush_yds": "player_rush_yds_alternate",
    "player_pass_yds": "player_pass_yds_alternate",
}
PARLAY_MARKETS = {
    "Pass yds": "player_pass_yds",
    "Rush yds": "player_rush_yds",
    "Rec yds": "player_reception_yds",
    "Receptions": "player_receptions",
}
CORE_SET = set(CORE_MARKETS)
LINE_TOLERANCE = 0.01


def usage_path(root: Path) -> Path:
    return root / "pipeline" / "state" / "odds_api_usage.json"


def redact(text: str) -> str:
    return re.sub(r"([?&]apiKey=)[^&\s]*", r"\1***", str(text))


def american_text(value) -> str:
    number = int(round(float(value)))
    return f"+{number}" if number > 0 else str(number)


def format_as_of(stamp: datetime) -> str:
    parsed = stamp.astimezone(ET)
    clock = parsed.strftime("%I:%M %p").lstrip("0")
    return f"{parsed.strftime('%b')} {parsed.day}, {clock} ET"


def parse_stamp(value) -> datetime | None:
    if not value:
        return None
    try:
        stamp = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=timezone.utc)
    return stamp.astimezone(timezone.utc)


def blank(value) -> bool:
    return value in (None, "")


def header_int(headers, name: str) -> int | None:
    if not headers:
        return None
    value = None
    for key, item in headers.items():
        if str(key).lower() == name:
            value = item
            break
    if value is None or value == "":
        return None
    try:
        return int(str(value).strip())
    except ValueError:
        return None


def env_cap(name: str, default: int, warn: bool) -> int:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError:
        if warn:
            print(f"odds-api: {name} is not an integer. Using {default}.")
        return default
    if value < 0:
        if warn:
            print(f"odds-api: {name} is negative. Using {default}.")
        return default
    return value


def config_from_env() -> dict:
    key = os.environ.get("ODDS_API_KEY", "").strip()
    present = bool(key)
    return {
        "key": key or None,
        "monthly_cap": env_cap("ODDS_API_MONTHLY_CAP", DEFAULT_MONTHLY_CAP, present),
        "daily_cap": env_cap("ODDS_API_DAILY_CAP", DEFAULT_DAILY_CAP, present),
        "run_cap": env_cap("ODDS_API_RUN_CAP", DEFAULT_RUN_CAP, present),
    }


def default_fetch(url: str):
    request = urllib.request.Request(url, headers={"User-Agent": "nick-nfl-dashboard-snapshot"})
    try:
        with urllib.request.urlopen(request, timeout=40) as response:
            headers = {key.lower(): value for key, value in response.headers.items()}
            return response.status, headers, response.read()
    except urllib.error.HTTPError as exc:
        headers = {key.lower(): value for key, value in exc.headers.items()} if exc.headers else {}
        try:
            body = exc.read()
        except Exception:  # noqa: BLE001
            body = b""
        return exc.code, headers, body


def decode(body):
    if isinstance(body, (dict, list)):
        return body
    if body is None:
        return None
    text = body.decode("utf-8", errors="replace") if isinstance(body, bytes) else str(body)
    text = text.strip()
    if not text:
        return None
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return None


def events_url(key: str) -> str:
    query = urllib.parse.urlencode({"apiKey": key, "dateFormat": "iso"})
    return f"{API}/sports/{SPORT}/events?{query}"


def odds_url(key: str, event_id: str, markets: list[str]) -> str:
    query = urllib.parse.urlencode({
        "apiKey": key,
        "regions": REGION,
        "markets": ",".join(markets),
        "oddsFormat": "american",
        "dateFormat": "iso",
    })
    return f"{API}/sports/{SPORT}/events/{urllib.parse.quote(str(event_id), safe='')}/odds?{query}"


class Budget:
    def __init__(self, monthly_cap: int, daily_cap: int, run_cap: int, spent_month: int, spent_day: int, api_used, api_remaining):
        self.monthly_cap = monthly_cap
        self.daily_cap = daily_cap
        self.run_cap = run_cap
        self.spent_month = spent_month
        self.spent_day = spent_day
        self.spent_run = 0
        self.api_used = api_used
        self.api_remaining = api_remaining
        self.halted = False

    def room(self) -> int:
        limits = [
            self.monthly_cap - self.spent_month,
            self.daily_cap - self.spent_day,
            self.run_cap - self.spent_run,
        ]
        if self.api_used is not None:
            limits.append(self.monthly_cap - self.api_used)
        if self.api_remaining is not None:
            limits.append(self.api_remaining)
        return max(0, min(limits))

    def allow(self, cost: int) -> bool:
        return not self.halted and cost >= 1 and self.room() >= cost

    def note(self, headers, predicted: int, status: int) -> None:
        last = header_int(headers, "x-requests-last")
        used = header_int(headers, "x-requests-used")
        remaining = header_int(headers, "x-requests-remaining")
        if last is not None:
            self.spent_month += last
            self.spent_day += last
            self.spent_run += last
        elif status == 200:
            self.spent_month += predicted
            self.spent_day += predicted
            self.spent_run += predicted
        if used is not None:
            self.api_used = used
        if remaining is not None:
            self.api_remaining = remaining


def load_ledger(path: Path):
    if not path.exists():
        return {"months": {}}
    try:
        data = json.loads(path.read_text())
    except Exception as exc:  # noqa: BLE001
        print(f"odds-api: usage ledger could not be read ({exc}). Skipping.")
        return None
    if not isinstance(data, dict) or not isinstance(data.get("months"), dict):
        print("odds-api: usage ledger was not a month map. Skipping.")
        return None
    if "days" in data and not isinstance(data["days"], dict):
        print("odds-api: usage ledger days were not a map. Skipping.")
        return None
    if "requests" in data and not isinstance(data["requests"], dict):
        print("odds-api: usage ledger requests were not a map. Skipping.")
        return None
    data.setdefault("days", {})
    data.setdefault("requests", {})
    return data


def day_spent(ledger: dict, day_key: str):
    row = (ledger.get("days") or {}).get(day_key)
    if row is None:
        return 0
    spent = row.get("spent", 0) if isinstance(row, dict) else row
    if isinstance(spent, bool) or not isinstance(spent, int) or spent < 0:
        print("odds-api: usage ledger day spent was not a count. Skipping.")
        return None
    return spent


def last_request(ledger: dict, game_key: str, market: str):
    game = (ledger.get("requests") or {}).get(game_key)
    if not isinstance(game, dict):
        return None
    return parse_stamp(game.get(market))


def market_is_due(last_at: datetime | None, kickoff: datetime, now: datetime) -> bool:
    """A game and market waits 3 hours. Inside 90 minutes of kickoff it may go once more."""
    if kickoff <= now:
        return False
    if last_at is None:
        return True
    if kickoff - now <= FINAL_WINDOW:
        return last_at < kickoff - FINAL_WINDOW
    return now - last_at >= COOLDOWN


def remember_request(ledger: dict, game_key: str, markets: list[str], when: datetime) -> None:
    requests = ledger.setdefault("requests", {})
    if not isinstance(requests, dict):
        requests = {}
        ledger["requests"] = requests
    game = requests.get(game_key)
    if not isinstance(game, dict):
        game = {}
        requests[game_key] = game
    stamp = when.isoformat()
    for market in markets:
        game[market] = stamp


def due_markets(ledger: dict, game_key: str, markets: list[str], kickoff: datetime, now: datetime) -> list[str]:
    return [market for market in markets if market_is_due(last_request(ledger, game_key, market), kickoff, now)]


def month_state(ledger: dict, month: str):
    row = ledger["months"].get(month)
    if row is None:
        return {"spent": 0, "requestsUsed": None, "requestsRemaining": None, "events": {}}
    if not isinstance(row, dict):
        print("odds-api: usage ledger month was not an object. Skipping.")
        return None
    spent = row.get("spent", 0)
    if isinstance(spent, bool) or not isinstance(spent, int) or spent < 0:
        print("odds-api: usage ledger spent was not a count. Skipping.")
        return None
    return {
        "spent": spent,
        "requestsUsed": header_int({"requestsUsed": row.get("requestsUsed")}, "requestsUsed") if row.get("requestsUsed") is not None else None,
        "requestsRemaining": header_int({"requestsRemaining": row.get("requestsRemaining")}, "requestsRemaining") if row.get("requestsRemaining") is not None else None,
        "events": row.get("events") if isinstance(row.get("events"), dict) else {},
    }


def store_ledger(path: Path, ledger: dict, month: str, budget: Budget, events: dict, updated_at: str, day_key: str) -> None:
    row = ledger["months"].get(month)
    if not isinstance(row, dict):
        row = {}
    kept = row.get("events") if isinstance(row.get("events"), dict) else {}
    kept.update(events)
    row.update({
        "spent": budget.spent_month,
        "cap": budget.monthly_cap,
        "runCap": budget.run_cap,
        "dailyCap": budget.daily_cap,
        "requestsUsed": budget.api_used,
        "requestsRemaining": budget.api_remaining,
        "updatedAt": updated_at,
        "events": kept,
    })
    ledger["months"][month] = row
    days = ledger.get("days") if isinstance(ledger.get("days"), dict) else {}
    days[day_key] = {"spent": budget.spent_day, "cap": budget.daily_cap}
    today = datetime.fromisoformat(day_key).date()
    ledger["days"] = {
        key: value for key, value in days.items()
        if _day_age(key, today) is not None and _day_age(key, today) <= 45
    }
    write_json(path, ledger)


def _day_age(key: str, today) -> int | None:
    try:
        return (today - datetime.fromisoformat(key).date()).days
    except ValueError:
        return None


def td_picks(game: dict):
    for side in game.get("sides") or []:
        for row in side.get("rows") or []:
            for slot in ("confident", "relativelySafe"):
                pick = row.get(slot)
                if isinstance(pick, dict):
                    yield pick
            for pick in row.get("upside") or []:
                if isinstance(pick, dict):
                    yield pick


def targets_for(td_game, parlay_game) -> list[dict]:
    found = []
    if isinstance(td_game, dict):
        for pick in td_picks(td_game):
            if not blank(pick.get("price")) or pick.get("prop") != "Anytime TD" or not pick.get("player"):
                continue
            found.append({
                "market": "player_anytime_td",
                "player": pick["player"],
                "side": "yes",
                "line": None,
                "holder": pick,
                "kind": "td",
            })
    if isinstance(parlay_game, dict):
        for leg in parlay_game.get("legs") or []:
            if not isinstance(leg, dict) or not _open_for_odds(leg):
                continue
            market = PARLAY_MARKETS.get(leg.get("market"))
            side = str(leg.get("side") or "").lower()
            if not market or leg.get("line") is None or not leg.get("player") or side not in {"over", "under"}:
                continue
            found.append({
                "market": market,
                "player": leg["player"],
                "side": side,
                "line": leg.get("line"),
                "holder": leg,
                "kind": "parlay",
                "upgrade": is_nearest_line(leg),
            })
    return found


def _open_for_odds(leg: dict) -> bool:
    """A blank leg, or one whose only price is a nearest-line quote."""
    if blank(leg.get("price")):
        return True
    return is_nearest_line(leg)


def _upgrade_only(targets: list[dict], market: str) -> bool:
    rows = [item for item in targets if item["market"] == market]
    return bool(rows) and all(item.get("upgrade") for item in rows)


def ordered_markets(targets: list[dict]) -> list[str]:
    """Blank markets first, then nearest-line upgrades, each in core order."""
    needed = {item["market"] for item in targets}
    markets = [market for market in CORE_MARKETS if market in needed]
    blanks = [market for market in markets if not _upgrade_only(targets, market)]
    upgrades = [market for market in markets if _upgrade_only(targets, market)]
    return blanks + upgrades


def take_markets(markets: list[str], room: int) -> list[str]:
    if room < 1:
        return []
    return list(markets[:room])


def quotes_from(payload: dict, allowed: set[str], fallback: str) -> list[dict]:
    quotes = []
    for book in payload.get("bookmakers") or []:
        if not isinstance(book, dict):
            continue
        title = book.get("title") or book.get("key")
        if not title:
            continue
        for market in book.get("markets") or []:
            if not isinstance(market, dict):
                continue
            key = str(market.get("key") or "")
            base = key[: -len("_alternate")] if key.endswith("_alternate") else key
            if base not in allowed or base not in CORE_SET:
                continue
            stamp = parse_stamp(market.get("last_update") or book.get("last_update"))
            when = format_as_of(stamp) if stamp else fallback
            for outcome in market.get("outcomes") or []:
                if not isinstance(outcome, dict):
                    continue
                description = outcome.get("description")
                side = str(outcome.get("name") or "").strip().lower()
                if not description or side not in {"over", "under", "yes", "no"}:
                    continue
                try:
                    price = int(round(float(outcome.get("price"))))
                except (TypeError, ValueError):
                    continue
                if price == 0:
                    continue
                point = None
                if side in {"over", "under"}:
                    try:
                        point = float(outcome.get("point"))
                    except (TypeError, ValueError):
                        continue
                quotes.append({
                    "market": base,
                    "player": name_key(description),
                    "side": side,
                    "point": point,
                    "price": price,
                    "book": str(title),
                    "asOf": when,
                })
    return quotes


def best_quote(quotes: list[dict], target: dict):
    player = name_key(target["player"])
    found = None
    line = target.get("line")
    for quote in quotes:
        if quote["market"] != target["market"] or quote["player"] != player or quote["side"] != target["side"]:
            continue
        if target["side"] != "yes":
            if quote["point"] is None or line is None:
                continue
            try:
                wanted = float(line)
            except (TypeError, ValueError):
                continue
            if abs(quote["point"] - wanted) > LINE_TOLERANCE:
                continue
        if found is None or _better(quote, found):
            found = quote
    return found


def save_anytime_quotes(root: Path, week: int, quotes: list[dict], unavailable=None) -> None:
    """Keep every allowlisted anytime-TD quote the request already paid for."""
    from flyers_books import book_key

    kept = []
    for quote in quotes or []:
        if quote.get("market") != "player_anytime_td" or quote.get("side") not in {"yes", "over"}:
            continue
        key = book_key(quote.get("book"))
        if not key or quote.get("price") is None:
            continue
        kept.append({
            "player": quote.get("player"),
            "market": "atd",
            "threshold": None,
            "lineType": "plus",
            "side": "over",
            "price": quote.get("price"),
            "book": quote.get("book"),
            "bookKey": key,
            "asOf": quote.get("asOf"),
            "source": "odds-api",
        })
    if not kept:
        return
    path = data_dir(root) / f"anytime-td-wk{week}.json"
    existing = read_json(path) or {"schemaVersion": 1, "week": week, "quotes": []}
    merged = {(row.get("player"), row.get("bookKey")): row for row in existing.get("quotes") or []}
    for row in kept:
        merged[(row["player"], row["bookKey"])] = row
    existing["quotes"] = list(merged.values())
    existing["asOf"] = kept[0].get("asOf")
    if unavailable is not None:
        from nflboard.out_filter import filter_anytime

        existing, _changed = filter_anytime(existing, unavailable)
    write_json(path, existing)


def _better(quote: dict, found: dict) -> bool:
    """Higher American price is the better number. An equal price keeps the earlier book title."""
    if quote["price"] != found["price"]:
        return quote["price"] > found["price"]
    return quote["book"] < found["book"]


def _drop_nearest_mark(holder: dict) -> None:
    holder.pop("bookLine", None)
    holder.pop("lineDiff", None)
    if holder.get("source") == "nearest-line":
        holder.pop("source", None)
    flags = holder.get("flags")
    if not isinstance(flags, str) or NEAREST_FLAG not in flags:
        return
    kept = [part.strip() for part in flags.split("·") if part.strip() and part.strip() != NEAREST_FLAG]
    if kept:
        holder["flags"] = " · ".join(kept)
    else:
        holder.pop("flags", None)


def apply_quote(target: dict, quote: dict) -> bool:
    holder = target["holder"]
    upgrading = is_nearest_line(holder)
    if not blank(holder.get("price")) and not upgrading:
        return False
    if target["kind"] == "td":
        holder["price"] = american_text(quote["price"])
        holder["book"] = quote["book"]
        holder["priceSource"] = SOURCE
        holder["asOf"] = quote["asOf"]
        return True
    holder["price"] = int(quote["price"])
    holder["book"] = quote["book"]
    holder["price_str"] = f"{american_text(quote['price'])} {quote['book']}"
    holder["priced"] = True
    holder["asof"] = quote["asOf"]
    holder["asOf"] = quote["asOf"]
    holder["priceSource"] = SOURCE
    holder["source"] = SOURCE
    _drop_nearest_mark(holder)
    restore_model_probability(holder)
    return True


def count_td_prices(game: dict) -> int:
    return sum(1 for pick in td_picks(game) if not blank(pick.get("price")))


def note_td_snapshot(game: dict, when: str, filled: int) -> None:
    if not filled:
        return
    snap = game.get("priceSnapshot")
    if not isinstance(snap, dict):
        snap = {}
        game["priceSnapshot"] = snap
    snap["playersPriced"] = count_td_prices(game)
    if not snap.get("asOf"):
        snap["source"] = "The Odds API us books (fallback snapshot)"
        snap["url"] = "https://the-odds-api.com"
        snap["asOf"] = when
        snap["note"] = "Saved when the game-day job ran. Not a live price."


def note_parlay_snapshot(game: dict, when: str, filled: int) -> None:
    if not filled:
        return
    snap = game.get("snapshot")
    if not isinstance(snap, dict):
        snap = {}
        game["snapshot"] = snap
    if not snap.get("props_asof"):
        snap["props_asof"] = when
        if not snap.get("fetched_at"):
            snap["fetched_at"] = when
        extra = "Blank props filled from a saved Odds API snapshot."
        note = snap.get("note") or ""
        if extra not in note:
            snap["note"] = f"{note} {extra}".strip()
    recompute_gaps(game)


def discover_weeks(root: Path) -> list[int]:
    weeks = []
    for path in data_dir(root).glob("td-riskscale-wk*.json"):
        digits = "".join(ch for ch in path.stem if ch.isdigit())
        if digits:
            weeks.append(int(digits))
    return sorted(set(weeks))


def _team_pair(away: str, home: str):
    names = {str(TEAM_NAMES.get(away) or "").casefold(), str(TEAM_NAMES.get(home) or "").casefold()}
    if "" in names:
        return None
    return names


def match_event(events: list, away: str, home: str, kickoff: datetime, now: datetime):
    wanted = _team_pair(away, home)
    if wanted is None:
        return None, "unmatched"
    future = []
    seen = False
    for event in events:
        if not isinstance(event, dict):
            continue
        names = {str(event.get("away_team") or "").casefold(), str(event.get("home_team") or "").casefold()}
        if names != wanted:
            continue
        seen = True
        commence = parse_stamp(event.get("commence_time"))
        if commence is None or commence <= now or not event.get("id"):
            continue
        future.append((abs((commence - kickoff).total_seconds()), event))
    if future:
        future.sort(key=lambda item: item[0])
        return future[0][1], None
    if seen:
        return None, "started"
    return None, "missing"


def _plans(root: Path, weeks: list[int], only_date, now: datetime):
    plans = []
    loaded = {}
    for week in weeks:
        folder = data_dir(root)
        td_path = folder / f"td-riskscale-wk{week}.json"
        parlay_path = folder / f"parlays-wk{week}.json"
        td = read_json(td_path)
        parlays = read_json(parlay_path)
        if not isinstance(td, dict) or not isinstance(parlays, dict):
            print(f"odds-api: week {week} files are missing. Nothing was priced.")
            continue
        loaded[week] = {"td": td, "parlays": parlays, "td_path": td_path, "parlay_path": parlay_path}
        for game in td.get("games") or []:
            if not isinstance(game, dict) or "@" not in str(game.get("key") or ""):
                continue
            kickoff = parse_stamp(game.get("kickoffUtc"))
            if kickoff is None or kickoff <= now:
                continue
            if only_date is not None and kickoff.astimezone(ET).date() != only_date:
                continue
            away, home = str(game["key"]).split("@", 1)
            parlay_game = (parlays.get("games") or {}).get(f"{away}-{home}") if isinstance(parlays.get("games"), dict) else None
            targets = targets_for(game, parlay_game)
            if not targets:
                continue
            plans.append({
                "week": week,
                "key": game["key"],
                "away": away,
                "home": home,
                "kickoff": kickoff,
                "td": game,
                "parlay": parlay_game if isinstance(parlay_game, dict) else None,
                "targets": targets,
                "event_id": None,
                "quotes": [],
                "requested": [],
            })
    plans.sort(key=lambda plan: (plan["kickoff"], plan["key"]))
    return plans, loaded


def fill_odds(root: Path, *, weeks: list[int], config: dict, only_date=None, now=None, fetch=None, unavailable=None) -> int:
    """Price blank legs, and replace a nearest-line price when an exact line comes back."""
    key = (config or {}).get("key")
    if not key:
        return 0
    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    now = now.astimezone(timezone.utc)
    fetch = fetch or default_fetch
    monthly_cap = int(config.get("monthly_cap", DEFAULT_MONTHLY_CAP))
    daily_cap = int(config.get("daily_cap", DEFAULT_DAILY_CAP))
    run_cap = int(config.get("run_cap", DEFAULT_RUN_CAP))
    path = usage_path(root)
    ledger = load_ledger(path)
    if ledger is None:
        return 0
    month = now.strftime("%Y-%m")
    day_key = now.astimezone(ET).date().isoformat()
    state = month_state(ledger, month)
    if state is None:
        return 0
    spent_day = day_spent(ledger, day_key)
    if spent_day is None:
        return 0
    budget = Budget(
        monthly_cap, daily_cap, run_cap, state["spent"], spent_day,
        state["requestsUsed"], state["requestsRemaining"],
    )
    events_log = {}
    updated_at = now.isoformat()
    saved = {"done": False}
    sent = {"ok": False}

    def persist():
        store_ledger(path, ledger, month, budget, events_log, updated_at, day_key)
        saved["done"] = True

    if budget.room() < 1:
        print(
            f"odds-api: credit cap reached ({budget.spent_day} of {budget.daily_cap} today, "
            f"{budget.spent_month} of {budget.monthly_cap} this month, "
            f"{budget.spent_run} this run). Skipping."
        )
        return 0
    plans, loaded = _plans(root, weeks, only_date, now)
    if not plans:
        print("odds-api: no unpriced upcoming games.")
        return 0

    def call(url: str, cost: int):
        if budget.halted:
            return None
        if cost and not budget.allow(cost):
            return None
        try:
            status, headers, body = fetch(url)
        except Exception as exc:  # noqa: BLE001
            budget.halted = True
            print(f"odds-api: request failed ({redact(exc)}). Stopping.")
            return None
        sent["ok"] = True
        try:
            status = int(status or 0)
        except (TypeError, ValueError):
            status = 0
        headers = {str(name).lower(): value for name, value in dict(headers or {}).items()}
        budget.note(headers, cost, status)
        persist()
        if status in {401, 429} or status >= 400 or status == 0:
            budget.halted = True
            print(f"odds-api: HTTP {status}. Stopping.")
            return None
        payload = decode(body)
        if payload is None:
            budget.halted = True
            print("odds-api: response was not JSON. Stopping.")
            return None
        return payload

    for plan in plans:
        plan["due"] = due_markets(ledger, plan["key"], ordered_markets(plan["targets"]), plan["kickoff"], now)
    waiting = [plan for plan in plans if not plan["due"]]
    plans = [plan for plan in plans if plan["due"]]
    for plan in waiting:
        print(f"odds-api: {plan['key']} was requested in the last 3 hours. Skipping.")
    if not plans:
        print("odds-api: recent requests cover the unpriced games.")
        return 0

    listing = call(events_url(key), 0)
    if listing is None or budget.halted:
        return 0
    if not isinstance(listing, list):
        print("odds-api: event list was not a list. Stopping.")
        return 0
    ready = []
    for plan in plans:
        event, reason = match_event(listing, plan["away"], plan["home"], plan["kickoff"], now)
        if reason == "started":
            print(f"odds-api: {plan['key']} has kicked off. Prices left blank.")
            continue
        if event is None:
            print(f"odds-api: {plan['key']} is not on the Odds API slate. Prices left blank.")
            continue
        plan["event_id"] = event["id"]
        ready.append(plan)

    fallback = format_as_of(now)

    def fetch_markets(plan, markets: list[str], label: str):
        if not markets or budget.halted:
            return False
        if not budget.allow(len(markets)):
            return False
        credit = "credit" if len(markets) == 1 else "credits"
        print(f"odds-api: {plan['key']} {label} {','.join(markets)} ({len(markets)} {credit}).")
        before = budget.spent_run
        sent["ok"] = False
        payload = call(odds_url(key, plan["event_id"], markets), len(markets))
        if sent["ok"]:
            remember_request(ledger, plan["key"], markets, now)
        record = events_log.get(plan["key"]) or {"at": updated_at, "cost": 0, "markets": [], "filled": 0}
        record["markets"] = list(dict.fromkeys([*record["markets"], *markets]))
        record["cost"] = record["cost"] + (budget.spent_run - before)
        record["requestedAt"] = dict((ledger.get("requests") or {}).get(plan["key"]) or {})
        events_log[plan["key"]] = record
        persist()
        if not isinstance(payload, dict):
            if payload is not None:
                budget.halted = True
                print("odds-api: odds response was not an object. Stopping.")
            return False
        allowed = {market[: -len("_alternate")] if market.endswith("_alternate") else market for market in markets}
        plan["quotes"].extend(quotes_from(payload, allowed, fallback))
        plan["requested"].extend(markets)
        return True

    def due_for(plan, upgrade_only: bool) -> list[str]:
        due = list(plan.get("due") or [])
        return [market for market in due if _upgrade_only(plan["targets"], market) == upgrade_only]

    def request_core(upgrade_only: bool) -> None:
        label = "nearest-line" if upgrade_only else "blank"
        for plan in ready:
            if budget.halted:
                break
            needed = due_for(plan, upgrade_only)
            if not needed:
                continue
            chosen = take_markets(needed, budget.room())
            if not chosen:
                print(f"odds-api: credit cap reached. Later {label} markets were not requested.")
                break
            if len(chosen) < len(needed):
                left = budget.room()
                unit = "credit" if left == 1 else "credits"
                print(f"odds-api: {plan['key']} deferred {len(needed) - len(chosen)} {label} markets. The cap has {left} {unit} left.")
            if not fetch_markets(plan, chosen, "core"):
                break

    request_core(False)
    if not budget.halted:
        request_core(True)

    if not budget.halted:
        for plan in ready:
            if budget.halted:
                break
            missed = []
            requested_bases = {
                market[: -len("_alternate")] if market.endswith("_alternate") else market
                for market in plan["requested"]
            }
            for market in ordered_markets(plan["targets"]):
                alternate = ALTERNATES.get(market)
                if not alternate or market not in requested_bases:
                    continue
                if not market_is_due(last_request(ledger, plan["key"], alternate), plan["kickoff"], now):
                    print(f"odds-api: {plan['key']} alternate {alternate} was requested in the last 3 hours. Skipping.")
                    continue
                if any(item["market"] == market and best_quote(plan["quotes"], item) is None for item in plan["targets"]):
                    missed.append(alternate)
            chosen = take_markets(missed, budget.room())
            if not chosen:
                if missed:
                    left = budget.room()
                    unit = "credit" if left == 1 else "credits"
                    print(f"odds-api: {plan['key']} alternate markets skipped. The cap has {left} {unit} left.")
                continue
            if not fetch_markets(plan, chosen, "alternate"):
                break

    filled = 0
    touched = {}
    for plan in ready:
        td_filled = 0
        parlay_filled = 0
        for target in plan["targets"]:
            quote = best_quote(plan["quotes"], target)
            if quote is None or not apply_quote(target, quote):
                continue
            filled += 1
            if target["kind"] == "td":
                td_filled += 1
            else:
                parlay_filled += 1
        if td_filled:
            note_td_snapshot(plan["td"], fallback, td_filled)
            touched.setdefault(plan["week"], set()).add("td")
        if parlay_filled and plan["parlay"] is not None:
            rescore_parlay(plan["parlay"])
            note_parlay_snapshot(plan["parlay"], fallback, parlay_filled)
            touched.setdefault(plan["week"], set()).add("parlay")
        record = events_log.get(plan["key"])
        if record is not None and (td_filled or parlay_filled):
            record["filled"] = td_filled + parlay_filled
        save_anytime_quotes(root, plan["week"], plan.get("quotes") or [], unavailable)
    for week, kinds in touched.items():
        bundle = loaded[week]
        if "td" in kinds:
            write_json(bundle["td_path"], bundle["td"])
        if "parlay" in kinds:
            write_json(bundle["parlay_path"], bundle["parlays"])
    if events_log:
        persist()
    if saved["done"] or filled:
        print(
            f"odds-api: filled {filled} prices. Exact saved prices were kept. "
            f"spent {budget.spent_run} this run, {budget.spent_day} today, {budget.spent_month} this month "
            f"(daily cap {budget.daily_cap}, cap {budget.monthly_cap}, run cap {budget.run_cap})."
        )
    return filled


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Fill blank prop prices from The Odds API when ODDS_API_KEY is set")
    parser.add_argument("--season", type=int, default=2026)
    parser.add_argument("--week", type=int)
    parser.add_argument("--game-day", action="store_true", help="Upcoming games kicking off today, Eastern time")
    parser.add_argument("--root", type=Path, default=ROOT)
    args = parser.parse_args(argv)
    config = config_from_env()
    if not config["key"]:
        return 0
    root = args.root.resolve()
    now = datetime.now(timezone.utc)
    try:
        from nflboard.availability import fetch_availability
        from nflboard.logic import ET

        unavailable = fetch_availability(now.astimezone(ET).date())
    except (Exception, SystemExit) as exc:  # noqa: BLE001 — pricing still runs; quotes are not filtered
        print(f"ESPN availability could not be fetched ({exc}). Anytime-TD quotes were not filtered.")
        unavailable = None
    if args.game_day:
        today = now.astimezone(ET).date()
        weeks = [args.week] if args.week else discover_weeks(root)
        print(f"odds-api: game-day {today.isoformat()} season {args.season}")
        fill_odds(root, weeks=weeks, config=config, only_date=today, now=now, unavailable=unavailable)
        return 0
    if not args.week:
        print("odds-api: pass --game-day or --week. Nothing was priced.")
        return 0
    print(f"odds-api: week {args.week} season {args.season}")
    fill_odds(root, weeks=[args.week], config=config, only_date=None, now=now, unavailable=unavailable)
    return 0


if __name__ == "__main__":
    sys.exit(main())
