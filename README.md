# nick-nfl-dashboard

Matchup lab for the current NFL week. The app is in `dashboard/` and is deployed at https://nick-nfl-dashboard.vercel.app.

The page loads the current week from ESPN. Earlier weeks come from `dashboard/src/data/history-2026.json`, which the pipeline writes from nflverse. Charts, touchdown boards, parlays, and role sheets come from JSON files named by week (`dashboard/src/data/*-wk12.json`, `dashboard/src/props/*-week12.json`). A missing week stays blank. Older weeks stay in the repo. Player projections, Flyers, and the parlay table use that week's scatter file when it exists, and the in-browser model only when it does not.

## Weekly pipeline

`pipeline/run.py` builds those files from the public [nflverse](https://github.com/nflverse/nflverse-data) schedule, weekly player stats, and (when the file downloads) play-by-play. It does not invent stats. Sportsbook prices stay blank unless a game already has a saved snapshot; those priced games are left as they were.

```bash
pip install -r pipeline/requirements.txt
python pipeline/run.py --season 2026 --week 13
python pipeline/run.py --auto
```

`--week` builds that week. A week that already contains saved prices is filled in (missing games only, existing charts kept). A week without saved prices is rewritten from the stats through the previous week. `--auto` uses the schedule and the weekday in Eastern time: Tuesday builds the open week, and Thursday, Friday, and Sunday also refresh the following week when it is scheduled. Finished games are scored into `dashboard/src/data/calibration-wkN.json`. Each file keeps a rollup, so the next week adds to every earlier week. Projection, tier, and probability-band scales shrink toward 1.00 and stay inside 0.90–1.10.

Tracked picks stay in this browser and are copied to `dashboard/src/data/picks-2026.json`. The page posts them to `/api/picks`, which commits that file with the GitHub contents API when `PICKS_GITHUB_TOKEN` is set on the Vercel project. Use a fine-grained token whose only permission is Contents read and write on this repository. Without that token the post does nothing to the repo, local picks still save, and a week with no picks file (or an empty one) scores exactly as before. When the file has graded props for a finished game, the pipeline checks them against nflverse and pools that sample with the projection error. Saved winner cards are counted in the calibration file and do not move the scales.

Upside floors are in `TD_RULES` inside `pipeline/nflboard/logic.py`. Copy that object to `pipeline/td-rules.json` to override it. Relatively safe starts at 22%. A 2+ look is upside only at 12% or higher. From 4% up to that floor, the label is Long shot. The Week 12 check is three finished games, so the floors sit above that sample.

```bash
python pipeline/prices.py --season 2026 --week 12
```

That saves a getoddy snapshot into the touchdown and parlay files. A weekly run leaves a price already on disk alone. `--game-day` and `--refresh` overwrite saved prop prices from a new static snapshot and update `priceSnapshot.asOf` and `props_asof`. A parlay prop with no exact line is priced from the nearest quoted line when the gap is at most 15% of the model line or the market floor, whichever is larger: 7.5 for rush and receiving yards, 1.0 for receptions, and 15 for pass yards. That price is marked `nearest-line` with the book line and the gap. A wider gap stays blank. A nearest-line price is refreshed from the snapshot instead of being carried off the previous board. Touchdown prices still require the posted line. If getoddy does not answer, the price stays blank. The site never requests odds. Game day also reprices moneyline and spread legs from the saved team-odds file.

GitHub Actions (`.github/workflows/gameday-refresh.yml`) rebuilds on a schedule, and a Vercel schedule calls the same workflow when GitHub drops the cron. Tuesday, Thursday, Friday, and Sunday morning it runs the tests, rebuilds the open week, saves the price snapshot, team odds, stocks, breakout, and momentum, and commits to `main` when a file changed. Sunday about 9:00 AM–8:30 PM Eastern, and Monday and Thursday about 6:00–11:30 PM Eastern, it runs every 30 minutes. That pass saves the current week's team odds, rebuilds backup quarterback overrides into both override files, rebuilds only today's touchdown and parlay games, drops players ESPN lists as Out, Inactive, or Injured Reserve, reprices today's moneyline and spread legs from that team-odds file, and overwrites today's prop prices from a new static getoddy snapshot. The GitHub crons are UTC, fire at minute 8 and 38, and cover both Eastern Standard Time and Eastern Daylight Time, so in one of those seasons the window runs about an hour outside the local target. The Vercel backup is in `dashboard/vercel.json`. It runs about 15 minutes later and skips itself when a refresh already started. Set `CRON_SECRET` on the Vercel project before that route will run. It sends `repository_dispatch` with `PICKS_GITHUB_TOKEN` when that token has Contents read and write, or with `GAMEDAY_DISPATCH_TOKEN` when that is set instead. A commit to `main` is what deploys the site.

`python pipeline/stocks.py --week 13` writes half-PPR surplus, Sharpe, capture, beta, skew, tail rate, and quarterback correlation for quarterbacks, running backs, receivers, and tight ends. Each metric shrinks toward that position's mean. `python pipeline/breakout.py --week 13` scores the validated running-back rule only. Receiver and tight-end environment flags are stored as unvalidated and are not ranked. `python pipeline/momentum.py --week 13` writes the shared momentum multiple for quarterbacks, backs, and receivers. The net nudge stays inside 8%. The weeks 9–12 holdout is stored on that file.

The 2025 man/zone touchdown index is copied forward. There is no 2026 participation file, so a new week carries the latest real coverage mix and labels it stale. A defense with no earlier mix gets no coverage tweak.
