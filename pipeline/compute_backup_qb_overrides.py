#!/usr/bin/env python3
"""Compute the MIA (McCord), NE (DeVito) and LAC (Uiagalelei) QB overrides with the same method as apply_qb_override.py
(career + 2026 rates shrunk toward the 2026 non-starter pool with a 200-attempt prior;
efficiency = points-per-attempt ratio vs. the injured starter) and merge it into qb-starters.json.
Defense factors are the MIA QB pass-yards factors already on scatter-wk12/13.json."""
from __future__ import annotations
import json
from pathlib import Path
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
PRIOR = 200.0
OVERRIDES = [
    # team, qb, out, note, {week: (scatter game, scatter QB row to read the pass-defense factor from)}
    ("MIA", "Kyle McCord", "Malik Willis", "QB override: McCord starting (Willis on IR)",
     {"12": ("NYJ-MIA", "Kyle McCord"), "13": ("MIA-DEN", "Kyle McCord")}, ""),
    ("NE", "Tommy DeVito", "Drake Maye", "QB override: DeVito starting (Maye out, fractured fibula)",
     {"12": ("NE-LAC", "Tommy DeVito"), "13": ("BUF-NE", "Tommy DeVito")},
     " Maye (fractured fibula, ESPN/patriots.com Nov 27) is not expected back before Dec 27."),
    ("LAC", "DJ Uiagalelei", "Justin Herbert", "QB override: Uiagalelei starting (Herbert out, concussion)",
     {"12": ("NE-LAC", "Justin Herbert")},
     " Herbert (concussion, ESPN Nov 27) out; Trey Lance on IR. With only a handful of career NFL attempts, the 200-attempt prior dominates, so this is essentially the 2026 backup-pool rate. Week 13 (TB, Dec 6) is cleared because Herbert's estimated return is Dec 6."),
]


def rates(a, y, t, i):
    a = float(a)
    return y / a, t / a, i / a


def shrink(c, b, a):
    w = a / (a + PRIOR)
    return w * c + (1 - w) * b


def ppa(ypa, td, it):
    return 0.04 * ypa + 4 * td - 2 * it


def nflverse_file(name: str) -> Path:
    candidates = [Path("/tmp/nflverse") / name, ROOT / "pipeline" / ".cache" / name]
    for path in candidates:
        if path.exists() and path.stat().st_size > 1000:
            return path
    raise SystemExit(f"Missing {name}. Looked in /tmp/nflverse and pipeline/.cache.")


def override_paths(root: Path) -> tuple[Path, Path]:
    return (
        root / "dashboard" / "src" / "data" / "qb-starters.json",
        root / "pipeline" / "overrides" / "qb_starters.json",
    )


def merge_override_docs(base: dict, overlay: dict) -> dict:
    """Overlay week/team entries onto base. An explicit null is kept."""
    merged = json.loads(json.dumps(base or {"weeks": {}}))
    if overlay.get("source"):
        merged["source"] = overlay["source"]
    weeks = merged.setdefault("weeks", {})
    for week, teams in (overlay.get("weeks") or {}).items():
        dest = weeks.setdefault(str(week), {})
        if not isinstance(teams, dict):
            continue
        for team, spec in teams.items():
            dest[team] = spec
    return merged


def save_override_docs(root: Path, doc: dict) -> list[str]:
    """Write the same merged overrides to the dashboard file and the pipeline copy."""
    dashboard, pipeline = override_paths(root)
    pipeline_doc = json.loads(pipeline.read_text()) if pipeline.exists() else {"weeks": {}}
    merged = merge_override_docs(pipeline_doc, doc)
    text = json.dumps(merged, indent=2) + "\n"
    written = []
    for path in (dashboard, pipeline):
        path.parent.mkdir(parents=True, exist_ok=True)
        if path.exists() and path.read_text() == text:
            continue
        path.write_text(text)
        written.append(str(path.relative_to(root)))
    return written


def compute(TEAM, QB, OUT, NOTE, weeks, extra, doc):
    season = pd.read_parquet(nflverse_file("player_stats_season.parquet"),
        columns=["player_display_name", "season", "season_type", "attempts", "passing_yards", "passing_tds", "interceptions"])
    week = pd.read_csv(nflverse_file("stats_player_week_2026.csv"),
        usecols=["player_display_name", "position", "team", "week", "season_type", "attempts", "passing_yards", "passing_tds", "passing_interceptions"])
    car = season[(season.player_display_name == QB) & (season.season_type == "REG") & (season.attempts.fillna(0) > 0) & (season.season < 2026)]
    q26 = week[(week.player_display_name == QB) & (week.season_type == "REG")]
    att = float(car.attempts.sum() + q26.attempts.sum())
    yds = float(car.passing_yards.sum() + q26.passing_yards.sum())
    tds = float(car.passing_tds.sum() + q26.passing_tds.sum())
    ints = float(car.interceptions.sum() + q26.passing_interceptions.sum())
    career = rates(att, yds, tds, ints)
    qbs = week[(week.position == "QB") & (week.season_type == "REG") & (week.attempts.fillna(0) > 0)]
    leaders = qbs.groupby(["team", "player_display_name"]).attempts.sum().reset_index()
    idx = leaders.groupby("team").attempts.idxmax()
    top = set(zip(leaders.loc[idx].team, leaders.loc[idx].player_display_name))
    backup = qbs[~qbs.apply(lambda r: (r.team, r.player_display_name) in top, axis=1)]
    batt = float(backup.attempts.sum())
    base = rates(batt, backup.passing_yards.sum(), backup.passing_tds.sum(), backup.passing_interceptions.sum())
    ypa, tdr, intr = (shrink(c, b, att) for c, b in zip(career, base))
    out = qbs[qbs.player_display_name == OUT]
    out_rates = rates(out.attempts.sum(), out.passing_yards.sum(), out.passing_tds.sum(), out.passing_interceptions.sum())
    raw_eff = ppa(ypa, tdr, intr) / ppa(*out_rates)
    # A backup projected mostly from the regression prior is never modeled as an upgrade on the starter.
    eff = min(raw_eff, 1.0)
    apg = float(qbs[qbs.team == TEAM].groupby("week").attempts.sum().mean())
    before = apg * ypa
    data = ROOT / "dashboard" / "src" / "data"
    factors = {}
    for wk, (game, rowname) in weeks.items():
        g = json.loads((data / f"scatter-wk{wk}.json").read_text())["games"][game]
        row = next(p for p in g["players"] if p["t"] == TEAM and p["n"] == rowname)
        factors[wk] = (row["s"]["passYds"][2], row["o"], rowname)
    print("career rows:", car[["season", "attempts", "passing_yards", "passing_tds", "interceptions"]].to_dict("records"))
    print("2026:", q26.attempts.sum(), q26.passing_yards.sum(), "willis att", out.attempts.sum(), "rates", out_rates, "pool", batt, base)
    for wk, (factor, opp, rowname) in factors.items():
        spec = {
            "season": 2026, "team": TEAM, "qb": QB, "out": OUT, "note": NOTE,
            "careerAttempts": int(att),
            "attemptsPerGame": round(apg, 2),
            "yardsPerAttempt": round(ypa, 3),
            "defenseFactor": factor,
            "passYdsBeforeDefense": round(before, 1),
            "passYds": round(before * factor, 1),
            "efficiency": round(eff, 4),
            "outYardsPerAttempt": round(out_rates[0], 3),
            "backupYardsPerAttempt": round(base[0], 3),
            "sample2026Attempts": int(q26.attempts.sum()),
            "detail": (
                f"Career {int(att)} attempts, {yds:.0f} yards, {int(tds)} TD, {int(ints)} INT (nflverse player_stats_season plus stats_player_week_2026), "
                f"regressed toward the 2026 non-starter pool ({int(batt)} attempts) with a {int(PRIOR)}-attempt prior. "
                f"2026 alone is {int(q26.attempts.sum())} attempts and {q26.passing_yards.sum():.0f} yards. "
                f"Efficiency is points per attempt versus {OUT}'s 2026 ({int(out.attempts.sum())} attempts, {out_rates[0]:.2f} yards per attempt). "
                f"Week {wk} pass yards use the {opp} pass-defense factor already on the {rowname} scatter projection ({factor})."
                f"{extra}"
            ),
        }
        if raw_eff > 1.0:
            spec["uncappedEfficiency"] = round(raw_eff, 4)
            spec["detail"] += (f" The formula gives {raw_eff:.4f} because the starter's 2026 points per attempt is low; "
                               "efficiency is capped at 1.0 so the backup is not treated as an upgrade (no team-score boost).")
        if TEAM == "MIA":
            spec["willisYardsPerAttempt"] = spec["outYardsPerAttempt"]
        doc["weeks"].setdefault(wk, {})[TEAM] = spec
        print(json.dumps(spec, indent=2))


def main():
    dashboard, _pipeline = override_paths(ROOT)
    doc = json.loads(dashboard.read_text())
    for item in OVERRIDES:
        compute(*item, doc)
    # LAC: Herbert expected back for week 13, so clear the carry-over explicitly.
    doc["weeks"].setdefault("13", {})["LAC"] = None
    written = save_override_docs(ROOT, doc)
    print("wrote " + (", ".join(written) if written else "nothing; both override files already matched"))


if __name__ == "__main__":
    main()
