# Flyers thresholds map

The dashboard owns these numbers. They live in one object, `THRESHOLDS`, in `dashboard/src/props/thresholds.js`. The Python pipeline does not read them, and no generated JSON file stores them. Changing the object changes every screen on the next page load. Nothing in the pipeline had to be regenerated.

`dashboard/src/props/gameBoard.js` line 9 re-exports `THRESHOLDS`. Callers import it from there or from `thresholds.js` directly.

Safe is the first number. Breakout is the second. The eight values Nick confirmed are applied. Every other line is unchanged.

## Values

| Position | Stat | Key | Safe before | Safe now | Breakout before | Breakout now | Defined |
| --- | --- | --- | --- | --- | --- | --- | --- |
| QB | Pass yards | passYds | 260 | 260 | 300 | 300 | thresholds.js:5 |
| QB | Pass TDs | passTD | 2 | 2 | 3 | 3 | thresholds.js:6 |
| QB | Rush yards | rushYds | 20 | 20 | 35 | 35 | thresholds.js:7 |
| QB | TDs (rushing) | rushTD | 1 | 1 | 2 | 2 | thresholds.js:8 |
| RB | Rush yards | rushYds | 90 | **80** | 110 | **100** | thresholds.js:11 |
| RB | Receptions | rec | 4 | 4 | 6 | 6 | thresholds.js:12 |
| RB | Receiving yards | recYds | 15 | **20** | 25 | **40** | thresholds.js:13 |
| RB | TDs (rush + receiving) | totalTD | 1 | 1 | 2 | 2 | thresholds.js:14 |
| WR | Receptions | rec | 6 | 6 | 8 | 8 | thresholds.js:17 |
| WR | Receiving yards | recYds | 90 | **80** | 110 | **100** | thresholds.js:18 |
| WR | TDs (rush + receiving) | totalTD | 1 | 1 | 2 | 2 | thresholds.js:19 |
| TE | Receptions | rec | 5 | **4** | 7 | **6** | thresholds.js:22 |
| TE | Receiving yards | recYds | 40 | 40 | 60 | 60 | thresholds.js:23 |
| TE | TDs (rush + receiving) | totalTD | 1 | 1 | 2 | 2 | thresholds.js:24 |

QB rushing TDs are the QB "TDs" line. Other positions combine rushing and receiving touchdowns.

## Where each value goes

`buildFlyerThemes` in `dashboard/src/props/Flyers.jsx` (line 151) is the splitter:

```text
threshold = tier === 'Safe' ? spec.safe : spec.breakout
```

It walks every position, every stat, and both tiers. For each one it calls `rateForTheme`, which counts how often that position crossed the line against the selected defense. The theme object carries `threshold`, `tier`, `spec`, the hit rate, and the closest-role candidates.

### Flyers tab

`Flyers` (same file) keeps only `tier === 'Breakout'` and passes those rows through `breakoutView`, then `selectFlyerRows` in `dashboard/src/props/flyersView.js`. The visible Flyers board is Breakout lines only, and only when the hit rate is at least 30% and the closest role match is at least 51%.

`breakoutView` (Flyers.jsx line 104) can raise an RB or WR Breakout line to `max(sheet breakout, that player's scatter projection rounded to the nearest 0.5)`. The sheet number is the floor. Safe lines are not raised.

The method note in Flyers.jsx line 193 repeats the same pairs in prose. That sentence was the only hardcoded copy. It now matches the object: RB rush 80/100, RB receiving yards 20/40, WR receiving yards 80/100, TE receptions 4/6.

### Safe lines outside the Flyers tab

Safe lines are not Flyers-only.

1. **Parlays tab, live Safe-overlap list.** `dashboard/src/props/Parlays.jsx` lines 110–112 keep themes where `tier === 'Safe'`. `safeOverlapLeg` (line 45) sets `safeLine = theme.threshold`, which is `spec.safe`. A player is a candidate only when his projection and at least one logged game clear that Safe line. This list is what the Parlays tab shows when the week file has no saved prop pool. When a week file exists, the file's props are shown instead, and the Safe themes stay in memory for the overlap calculation.

2. **Bet generator theme filter.** `dashboard/src/props/generatorFilters.js` `flyerThemeOptions` (line 31) copies `spec.safe` and `spec.breakout` onto each theme. `matchesFlyerTheme` (line 120) keeps an Over whose line is at least `theme.safe`, or at least `theme.breakout` when the tier is Breakout. The generator component is not mounted on the matchups page. The filter still reads the same object, so a later remount uses the new lines.

`flyersView.js` does not contain its own numbers. It only filters rows the Flyers tab already built.

## What does not use these numbers

- The Python pipeline, including `pipeline/nflboard/breakout.py` and `safe_overlap_cards` on the parlay files. Those cards are correlated prop combinations from the projection model. They are not the Flyers Safe yard lines.
- Player Projections, Touchdowns, Stocks, the matchup table, and the frozen board pick.
- Saved week JSON. A Flyers line is computed in the browser from `THRESHOLDS` and the box scores already on the page.

## Ownership

| Value | Owner | Copies |
| --- | --- | --- |
| All 14 Safe/Breakout pairs | Dashboard JS, `THRESHOLDS` | Re-exported by `gameBoard.js`. Prose copy in Flyers.jsx line 193, updated with this change. |
| Pipeline | Does not own these lines | No Python constant, no generated file. |
