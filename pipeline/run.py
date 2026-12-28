#!/usr/bin/env python3
"""Build one NFL week's dashboard files from public nflverse data.

Examples:
  python pipeline/run.py --season 2026 --week 12
  python pipeline/run.py --season 2026 --week 13
  python pipeline/run.py --auto

A week that already has saved prices keeps those games. Other prices stay blank.
`--auto` also re-scores the week that just finished, before it builds the open week.
A weekly build drops players ESPN lists as Out, Inactive, Doubtful, or roster IR/PUP/NFI, and quarterbacks who are not the starter. That same list is applied again to every pick file before it is written, including a priced game the merge would have kept. A failed availability fetch leaves that week's players in place.
`--mode game-day` rebuilds only today's games, drops players ESPN lists as Out, Inactive, Doubtful, or roster IR/PUP/NFI, and drops quarterbacks who are not the starter in qb-starters.json. It also strips those players from the week's other pick files. `--dry-run` prints that drop and does not write.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "pipeline"))

from nflboard.fetch import load_espn_ids, paths_for  # noqa: E402
from nflboard.grade_picks import grade_picks  # noqa: E402
from nflboard.history import write_history  # noqa: E402
from nflboard.logic import build_week, score_week, select_weeks  # noqa: E402
from nflboard.store import (  # noqa: E402
    data_dir,
    load_adjustments,
    load_picks,
    read_json,
    week_has_priced_board,
    write_bundle,
    write_calibration,
)

STAT_COLUMNS = [
    "player_id", "player_display_name", "position", "season", "week", "season_type",
    "game_id", "team", "opponent_team", "attempts", "passing_yards", "passing_tds",
    "carries", "rushing_yards", "rushing_tds", "receptions", "targets", "receiving_yards", "receiving_tds",
    "sack_yards_lost",
]
PBP_COLUMNS = ["season", "season_type", "week", "posteam", "yardline_100", "rush_attempt", "rusher_player_id"]


def load_frames(season: int, root: Path, cache: Path | None, names: tuple[str, ...] | None = None):
    wanted = tuple(names) if names else None
    if wanted is not None and "players" not in wanted:
        wanted = wanted + ("players",)
    files = paths_for(season, root, cache, names=wanted)
    schedule = pd.read_csv(files["games"])
    stats = pd.read_csv(files["stats"], usecols=lambda name: name in STAT_COLUMNS)
    pbp = None
    if files.get("pbp"):
        try:
            pbp = pd.read_parquet(files["pbp"], columns=PBP_COLUMNS)
        except Exception as exc:  # noqa: BLE001 — inside-5 is optional
            print(f"play-by-play could not be read ({exc}). Inside-5 shares left blank.")
    return stats, schedule, pbp, load_espn_ids(files.get("players"))


def score_existing(root: Path, stats, schedule, season: int, week: int):
    folder = data_dir(root)
    scatter = read_json(folder / f"scatter-wk{week}.json")
    if not scatter:
        print(f"no scatter-wk{week}.json, so week {week} was not scored")
        return None
    prior_rollup = None
    prior_pick_rollup = None
    for path in sorted(folder.glob("calibration-wk*.json")):
        digits = "".join(ch for ch in path.stem if ch.isdigit())
        if digits and int(digits) < week:
            earlier = read_json(path) or {}
            prior_rollup = earlier.get("rollup")
            prior_pick_rollup = earlier.get("pickRollup")
    from nflboard.feature_grade import features_for_week

    payload = score_week(
        scatter,
        read_json(folder / f"td-riskscale-wk{week}.json") or {},
        read_json(folder / f"coverage-wk{week}.json") or {},
        read_json(folder / f"td-coverage-wk{week}.json") or {},
        read_json(root / "dashboard" / "src" / "props" / f"wr-starters-week{week}.json") or [],
        stats,
        schedule,
        season,
        week,
        prior_rollup=prior_rollup,
        picks=load_picks(root, season),
        prior_pick_rollup=prior_pick_rollup,
        features=features_for_week(root, week),
    )
    if not payload["gamesScored"]:
        print(f"week {week} has no final games to score")
        return None
    path = write_calibration(root, payload)
    print(f"wrote {path.relative_to(root)} ({payload['gamesScored']} final games)")
    return payload


_FETCH = object()


def _load_snaps(root: Path, season: int):
    """Snap counts for the breakout share. A missing file leaves that signal blank."""
    import socket

    from nflboard.fetch import paths_for

    previous = socket.getdefaulttimeout()
    socket.setdefaulttimeout(8)
    try:
        files = paths_for(season, root, names=("snaps",))
    except (Exception, SystemExit) as exc:  # noqa: BLE001 — snaps are optional
        print(f"snap counts unavailable ({exc}). Breakout snap share left blank.")
        return None
    finally:
        socket.setdefaulttimeout(previous)
    path = (files or {}).get("snaps")
    if not path:
        return None
    try:
        return pd.read_csv(path)
    except Exception as exc:  # noqa: BLE001 — a bad download should not stop the week
        print(f"snap counts could not be read ({exc}). Breakout snap share left blank.")
        return None


def build_one(root: Path, stats, schedule, pbp, season: int, week: int, mode: str | None = None, availability=_FETCH, espn_ids=None):
    mode = mode or ("fill" if week_has_priced_board(root, week) else "full")
    adjustments = {} if mode == "fill" else load_adjustments(root, week)
    drop_backup_qbs = True
    if availability is _FETCH:
        from datetime import datetime

        from nflboard.availability import fetch_availability
        from nflboard.logic import ET
        try:
            availability = fetch_availability(datetime.now(ET).date())
        except (Exception, SystemExit) as exc:  # noqa: BLE001 — keep today's board when ESPN is down
            print(f"ESPN availability could not be fetched ({exc}). Weekly build will not drop injured players. Backup quarterbacks still come off the board.")
            availability = None
            drop_backup_qbs = True
    from nflboard.features import build_features, write_features
    from nflboard.qb_starters import DASHBOARD_FILE

    from nflboard.value import load_board_margins

    features = build_features(stats, schedule, pbp, _load_snaps(root, season), season, week)
    from nflboard.logic import market_points_from_odds
    from nflboard.store import data_dir, read_json

    market_points = market_points_from_odds(read_json(data_dir(root) / f"team-odds-wk{week}.json") or {})
    bundle = build_week(
        stats, schedule, pbp, season, week, adjustments,
        unavailable=availability,
        drop_backup_qbs=drop_backup_qbs,
        starters_path=DASHBOARD_FILE if drop_backup_qbs else None,
        espn_ids=espn_ids,
        features=features,
        board_margins=load_board_margins(root, week),
        market_points=market_points,
    )
    if not bundle["slate"]:
        raise SystemExit(f"No {season} week {week} games in the nflverse schedule. Nothing was written.")
    written = write_bundle(root, season, week, bundle, mode)
    if availability is not None:
        from nflboard.out_filter import filter_saved_week

        written.extend(filter_saved_week(root, week, availability))
    feature_file = write_features(root, features)
    written.append(str(feature_file.relative_to(root)))
    print(f"week {week} {mode}: {len(bundle['slate'])} games → {', '.join(written)}")
    return {"week": week, "mode": mode, "games": bundle["slate"], "files": written}


def close_completed(root: Path, stats, schedule, season: int):
    """Write history, grade stored picks, and rescore finished games. Does not rebuild boards."""
    write_history(root, stats, schedule, season)
    graded = grade_picks(root, season)
    print(f"graded picks: {graded['graded']}")
    scored = []
    folder = data_dir(root)
    history_games = (read_json(folder / f"history-{season}.json") or {}).get("games") or []
    finals_by_week = {}
    for game in history_games:
        if game.get("week") is None:
            continue
        week = int(game["week"])
        finals_by_week[week] = finals_by_week.get(week, 0) + 1
    for week, finals in sorted(finals_by_week.items()):
        if not (folder / f"scatter-wk{week}.json").exists():
            continue
        existing = read_json(folder / f"calibration-wk{week}.json") or {}
        already = (
            existing.get("gamesScored") == finals
            and existing.get("partial") is False
            and week not in {14, 15}
        )
        if already:
            continue
        payload = score_existing(root, stats, schedule, season, week)
        if payload:
            scored.append(week)
    return {"graded": graded, "rescored": scored}


def main():
    parser = argparse.ArgumentParser(description="Build dashboard files for an NFL week")
    parser.add_argument("--season", type=int, default=2026)
    parser.add_argument("--week", type=int, help="Week to build. Omit with --auto.")
    parser.add_argument("--auto", action="store_true", help="Pick the week from the schedule and the weekday")
    parser.add_argument("--mode", choices=["fill", "full", "game-day", "close"], help="fill keeps priced games; full rewrites the week; game-day rebuilds today's games, drops Out, Inactive, Doubtful, and roster IR/PUP/NFI, and drops quarterbacks who are not starting; close writes history and grades finished games")
    parser.add_argument("--dry-run", action="store_true", help="With --mode game-day, report players who would be removed and write nothing")
    parser.add_argument("--cache", type=Path, help="Directory for downloaded nflverse files")
    parser.add_argument("--root", type=Path, default=ROOT)
    args = parser.parse_args()
    if args.mode not in {"game-day", "close"} and not args.week and not args.auto:
        parser.error("pass --week or --auto")
    root = args.root.resolve()
    names = ("games", "stats") if args.mode in {"game-day", "close"} else None
    stats, schedule, pbp, espn_ids = load_frames(args.season, root, args.cache, names=names)
    if args.mode == "game-day":
        from nflboard.gameday import refresh_today
        refresh_today(root, stats, schedule, pbp, args.season, args.week, dry_run=args.dry_run, espn_ids=espn_ids)
        if not args.dry_run:
            close_completed(root, stats, schedule, args.season)
        return
    if args.mode == "close":
        close_completed(root, stats, schedule, args.season)
        return
    rescored = []
    write_history(root, stats, schedule, args.season)
    grade_picks(root, args.season)
    if args.auto:
        plan = select_weeks(schedule, args.season)
        weeks = plan["targets"]
        print(f"auto {plan['weekday']}: weeks {weeks}; rescore {plan.get('rescore') or []}")
        for week in plan.get("rescore") or []:
            if week in weeks:
                continue
            scored = score_existing(root, stats, schedule, args.season, week)
            if scored:
                rescored.append(week)
    else:
        weeks = [args.week]
    reports = []
    for week in weeks:
        report = build_one(root, stats, schedule, pbp, args.season, week, args.mode, espn_ids=espn_ids)
        scored = score_existing(root, stats, schedule, args.season, week)
        report["scoredGames"] = None if scored is None else scored["gamesScored"]
        reports.append(report)
    print(json.dumps({"season": args.season, "weeks": reports, "rescored": rescored}))


if __name__ == "__main__":
    main()
