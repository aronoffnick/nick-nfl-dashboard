# Matchup Lab v3 / v3.1 pipeline

This guide covers the free public sources that feed Matchup Lab, how Week 16
`prop-zones-wk16.json` is enriched, and how to add another `$0` feed later
without breaking the UI schema.

Matchup Lab lives at **Explore → Stats → Matchup Lab**. The generator is
`pipeline/prop_zones.py`. v3 coverage/route enrichments live in
`pipeline/prop_zones_v3.py`. v3.1 WR/CB enrichments live in
`pipeline/prop_zones_v31.py`.

## `$0` sources

Only free public pages are used. No API keys, no paid charting, no paywall
bypasses.

| Layer | Source | URL | Freshness stamp | Fields used |
| --- | --- | --- | --- | --- |
| Coverage scheme | Sharp Football Analysis | https://www.sharpfootballanalysis.com/stats-nfl/nfl-coverage-schemes/ | Page `Updated:` date, e.g. `Dec 15` | Man %, Zone %, 1-high / middle-closed %, 2-high / middle-open %, ranks |
| Positional YPT | Sharp Football Analysis | https://www.sharpfootballanalysis.com/stats-nfl/nfl-coverage-stats-by-position/ | Page `Updated:` date | WR / TE / RB / Outside / Slot YPT allowed and ranks |
| WR/TE route efficiency | SumerSports | https://sumersports.com/players/wide-receiver/ and https://sumersports.com/players/tight-end/ | `2026 Season` | Routes, YPRR, TPRR, target share, aDOT, YAC, catch %, EPA |
| Likely WR/CB | Edgehalla | https://www.edgehalla.com/nfl/cornerbacks/matchups | `Week 16 2026` | Receiver, game, alignment, likely corner, opp pts/tgt, Favorable/Neutral/Tough |
| Individual CB coverage | Edgehalla | https://www.edgehalla.com/nfl/cornerbacks | `2026 season · through week 15` | Team, spot, targets, cmp %, YPT, passer rating, aDOT, TD, INT |

nflverse files still supply the rest of Matchup Lab (PBP, snaps, FTN, PFR,
NGS, roster, status). Those are also free public downloads.

### Why other sources are excluded

- **StatRankings, Raiders Rundown, RotoBaller** — paid, login-walled, or
  article/prose pages. They are not plain SSR tables we can parse at `$0`.
- **Pro Football Reference HTML** — rate-limited / blocked for automated
  fetches. Coverage-allowed defender stats already arrive through Edgehalla,
  which republishes nflverse/PFR weekly rows.
- **Paid shadow-charting products** — per-play WR/CB assignments are not in
  the free feeds. Edgehalla itself says its table is a likely alignment
  matchup, not shadow coverage.

If a source is unreachable, the generator logs a warning and writes `null`
fields. It never invents a corner, YPT, or rating.

## Ingestion order

1. Build the base Week 16 prop-zone payload from nflverse weeks 1–15.
2. Attach Matchup Lab v2 (roles, blitz/box, RZ, NGS, backups).
3. Fetch and parse Sharp schemes, Sharp positional YPT, and SumerSports
   WR/TE pages (`load_v3_sources` / `attach_v3`).
4. Fetch and parse the two Edgehalla pages (`load_v31_sources` /
   `attach_v31`).
5. Write `dashboard/src/data/prop-zones-wk16.json`.

CI never hits the live network for these parsers. Unit tests read static
HTML fixtures:

- `pipeline/tests/fixtures/sharp-coverage-schemes.html`
- `pipeline/tests/fixtures/sharp-coverage-position.html`
- `pipeline/tests/fixtures/sumer-wide-receiver.html`
- `pipeline/tests/fixtures/sumer-tight-end.html`
- `pipeline/tests/fixtures/edgehalla-wr-cb-matchups.html`
- `pipeline/tests/fixtures/edgehalla-cornerbacks.html`

## Team and player normalization

Team codes collapse to the dashboard set (`WAS`/`WSH` → `WSH`, `LA`/`LAR` →
`LAR`, `JAC` → `JAX`). Edgehalla matchup rows use `WAS`; the CB table and
the dashboard use `WSH`.

Player keys use `name_key()`:

- lowercase
- strip punctuation, periods, and apostrophes (`Ja'Marr` → `jamarr`)
- drop suffixes `jr`, `sr`, `ii`, `iii`, `iv`, `v`

That is why the matchups page `Byron Murphy Jr.` / `DJ Turner II` joins the
CB table `Byron Murphy` / `DJ Turner`.

A small CB nickname map covers remaining public-page aliases:

- `Dax Hill` → `Daxton Hill`
- `Dru Phillips` → `Andru Phillips`
- `Pat Surtain II` → `Patrick Surtain II`
- `JuJu Brents` → `Julius Brents`
- first-name aliases already used elsewhere (`Mike`/`Michael`)

Joins always require **name + team**. A last-name fallback is used only
when exactly one CB on that team shares the last name.

## Join order

1. Parse 161 Edgehalla WR rows: receiver, team, opponent, alignment
   (`Left outside` / `Right outside` / `Slot` / `Outside`), alignment basis
   (`depth chart` / `target-area proxy` / `assumed`), likely corner name and
   spot, quality rank (`#12/176`), opp pts/tgt, matchup tier.
2. Parse the 2026 Edgehalla CB table only (176 corners, 10+ targets). Ignore
   the 2025 table on the same page.
3. For each Matchup Lab WR starter and backup, look up the Edgehalla
   matchup by offense team + receiver name.
4. Join `likelyCornerName` + opponent defense onto the CB table.
5. Drop any CB the live `/api/status` injury map lists as Out, IR,
   Doubtful, or Inactive — the same map used to filter offensive players.
6. If the first listed CB is unavailable, use the next listed active CB
   for that alignment when Edgehalla provides one. Otherwise store
   `primaryCorner: null`.
7. Write `primaryCorner` with matchup identity/rank plus CB-table stats
   (`cmpPct`, `yptAllowed`, `passerRatingAllowed`, `adotAllowed`,
   `tdAllowed`, `intCount`, `targets`).

If a WR has no Edgehalla row, or every listed CB is unavailable,
`primaryCorner` is `null`. The UI then shows the defense's Sharp Football
Outside or Slot YPT Allowed (`Team Outside/Slot YPT fallback`). No blank
card and no fabricated CB line.

When a matchup cell lists two outside corners (`Outside (target-area
proxy)`), the first **available** listed corner is stored as the likely
primary CB. Both parsed corners remain available to the quality-rank map
used by the shadow proxy, after the same injury filter.

## Likely Shadow Risk (Proxy)

This flag is a deterministic heuristic. It is **not** per-play shadow
charting. Edgehalla and nflverse free data do not publish who covered whom
on each snap. The UI label is always `Likely Shadow Risk (Proxy)` and the
reason text says `Man % + elite CB proxy — not per-play shadow charting`.

A defense is flagged when **both** are true:

1. Sharp Football man-heavy scheme: `manRatePct >= 28.0` **or**
   `manRank <= 10` (rank 1 = highest man rate).
2. Edgehalla has an active elite **outside** CB on that defense
   (`Left corner` or `Right corner`) who is not Out / IR / Doubtful /
   Inactive on the live injury map:
   - quality rank `<= 25` of 176, **or**
   - `yptAllowed <= 6.8` **and** `passerRatingAllowed <= 82.0` **and**
     `targets >= 30`.

Quality rank comes from the `#N/176` figure on the Edgehalla matchups page,
not from the CB table's target-volume `#` column.

The generator stores:

- `tacticalOverlay.shadowRiskProxy`
- `tacticalOverlay.shadowRiskReason`  
  example: `Man-heavy defense (22.7% Man, #10) + elite outside CB (Charvarius Ward, 7.3 YPT, 79.7 rtg)`
- `tacticalOverlay.isProxy: true`

The same proxy is surfaced on WR1 cards and on primary outside WR
matchups against that defense.

## Graceful fallback

- Network error, HTTP 429 checkpoint, or empty parse → live
  `externalSources.edgehalla.ok = false`.
- If the repo Week 16 Edgehalla fixtures parse, the generator uses those
  rows and records `fallback: true` plus `fallbackSource`. That stamp is
  not a fresh successful live fetch.
- Fixture `fetchedAt` is the original live-fetch time only when
  `pipeline/tests/fixtures/edgehalla-source.json` records one. If that
  time is unknown, `fetchedAt` stays JSON `null` and
  `fetchedAtUnknown` is `true`. The current run time is not invented as
  the fixture fetch time.
- A successful live fetch still records `ok: true`, `fallback: false`,
  and the real fetch time.
- If fixtures are missing or empty, WR cards keep `primaryCorner: null`.
- Shadow fields stay false/`null` when Edgehalla rows are unavailable.
- The rest of Matchup Lab (Sharp, SumerSports, zones, backups) still
  renders.
- Empty strings are never written; missing numbers stay JSON `null`.

## How to run locally and in CI

```bash
pip install -r pipeline/requirements.txt
python3 -m pytest pipeline/tests -q

# Full Week 16 rebuild (needs nflverse cache + live $0 pages):
python3 pipeline/prop_zones.py --week 16 --season 2026

cd dashboard
npm ci
npm test
npm run lint
npm run build
npm run dev
```

GitHub Actions (`.github/workflows/ci.yml`) runs `CI / pipeline`
(`pytest`) and `CI / dashboard` (`npm test`, lint, build). Parser tests use
fixtures only.

Provenance in the Matchup Lab footer is read from
`prop-zones-wk16.json` → `externalSources`:

`Coverage & Positional YPT: Sharp Football (Updated Dec 15) · WR/TE Route Efficiency: SumerSports (2026) · Likely WR/CB: Edgehalla (Week 16 2026)`

## Adding or swapping a `$0` feed

Keep the UI contract stable:

- WR cards may gain optional objects; they must tolerate `null`.
- Do not rename `primaryCorner`, `routeEfficiency`, `coverageScheme`, or
  `positionalYpt`.
- New sources belong in `externalSources` with `url`, `updatedLabel`,
  `fetchedAt`, and `ok`. Edgehalla fixture fallbacks also record
  `fallback`, `fetchedAtUnknown`, and `fallbackSource`.
- Put fetch/parse in a new `pipeline/prop_zones_v3x.py` module and call it
  after `attach_v31`. Do not rewrite pick, parlay, or predictor files.

Safe expansions:

- **Future weeks** — point the Edgehalla matchups URL at the new week,
  refresh fixtures, regenerate `prop-zones-wkN.json`. The week label is
  parsed from the page title.
- **TE/RB coverage** — add a parser that writes a separate optional object
  (`primarySlot` / `boxMatchup`) and leave unmatched players `null`.
- **Upgraded alignment** — if a free depth-chart or snap-alignment table
  appears, fill `alignment` / `alignmentBasis` only when the source is
  explicit. Never infer per-play shadow assignments.

Out of scope for this pipeline: paid APIs, PFR HTML scrapes, and any
betting-model change.
