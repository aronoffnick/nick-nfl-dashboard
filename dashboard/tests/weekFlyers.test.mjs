import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { FLYER_MIN_HIT_RATE, MIN_SIMILARITY } from '../src/props/flyersView.js'
import { DISCLAIMER } from '../src/props/flyersWeeklyConfig.js'
import { availabilityBook } from '../src/availability.js'
import { rankRows } from '../src/props/flyersWeekly.js'
import {
  aggregateWeekFlyers,
  attachFlyerPrices,
  dedupeFlyerRows,
  filterWeekFlyers,
  flyerPriceText,
  keepFlyerRow,
  marketForFlyer,
  presentFlyerRow,
  sortFlyerRows,
} from '../src/props/weekFlyers.js'

const item = (name, statKey, title, rate, hits, line, similarity = 0.8) => ({
  theme: {
    position: 'WR',
    tier: 'Breakout',
    week: 13,
    offense: { id: 'off', abbr: 'NYG', name: 'New York Giants' },
    defense: { id: 'def', abbr: 'SF', name: 'San Francisco 49ers' },
    spec: { key: statKey, title },
  },
  view: {
    closest: name ? { name, similarity, team: { abbr: 'NYG' } } : null,
    line,
    rate,
    hits,
    n: 11,
    note: '',
    decision: null,
  },
  evidence: name ? 'WR1' : '',
})

const matchup = { id: 'g1', date: '2026-12-06T18:00:00Z', away: { abbr: 'SF' }, home: { abbr: 'NYG' } }

test('week flyers dedupe one row per player and stat and sort by hit rate', () => {
  const rows = [
    presentFlyerRow(item('Isaiah Likely', 'rec', 'Receptions', 0.36, 4, 6, 0.76), matchup),
    presentFlyerRow(item('Isaiah Likely', 'rec', 'Receptions', 0.22, 2, 6, 0.9), { ...matchup, id: 'g2' }),
    presentFlyerRow(item('Isaiah Likely', 'recYds', 'Receiving yards', 0.41, 5, 60), matchup),
    presentFlyerRow(item('Other', 'rec', 'Receptions', 0.5, 6, 8, 0.6), matchup),
  ]
  const deduped = sortFlyerRows(dedupeFlyerRows(rows))
  assert.deepEqual(deduped.map(row => [row.player, row.statKey, row.rate]), [
    ['Other', 'rec', 0.5],
    ['Isaiah Likely', 'recYds', 0.41],
    ['Isaiah Likely', 'rec', 0.36],
  ])
  const filtered = filterWeekFlyers(deduped, { position: 'WR', team: 'NYG' })
  assert.equal(filtered.length, 3)
  assert.equal(filterWeekFlyers(deduped, { team: 'SF' }).length, 0)
})

test('a priced prop attaches when the player and stat match, and a far line does not', () => {
  const row = presentFlyerRow(item('Mike Evans', 'recYds', 'Receiving yards', 0.33, 3, 100), matchup)
  const priced = attachFlyerPrices([row], [
    { name: 'Mike Evans', team: 'NYG', market: 'recYds', threshold: 100, price: 450, book: 'Fanatics' },
    { name: 'Mike Evans', team: 'NYG', market: 'atd', threshold: null, price: 250, book: 'DraftKings' },
  ])
  assert.equal(priced[0].price, 450)
  assert.equal(priced[0].book, 'Fanatics')
  assert.equal(flyerPriceText(priced[0]), '+450 Fanatics')
  const far = attachFlyerPrices([row], [
    { name: 'Mike Evans', team: 'NYG', market: 'recYds', threshold: 40, price: 120, book: 'FanDuel' },
  ])
  assert.equal(far[0].price, null)
  assert.equal(marketForFlyer('totalTD', 2), 'td2')
  assert.equal(marketForFlyer('rushTD', 1), 'atd')
  const td = presentFlyerRow(item('Mike Evans', 'totalTD', 'TDs (rush + receiving)', 0.4, 4, 2), matchup)
  const tagged = attachFlyerPrices([td], [
    { name: 'Mike Evans', team: 'NYG', market: 'td2', threshold: null, price: 1050, book: 'Fanatics' },
  ])
  assert.equal(flyerPriceText(tagged[0]), '+1050 Fanatics')
})

test('week flyers drop Out, Doubtful, Inactive, and IR the same way the game board does', () => {
  const base = presentFlyerRow(item('Ace Player', 'rec', 'Receptions', 0.4, 4, 8), matchup)
  for (const status of ['Out', 'Doubtful', 'Inactive', 'IR', 'Injured Reserve']) {
    assert.equal(keepFlyerRow({ ...base, status }, null), false, status)
  }
  assert.equal(keepFlyerRow({ ...base, status: 'Questionable' }, null), true)
  const book = availabilityBook({ status: { teams: { NYG: { out: [{ name: 'Ace Player', team: 'NYG', status: 'Out' }] } } } })
  assert.equal(keepFlyerRow({ ...base, status: 'Active' }, book), false)
  assert.equal(keepFlyerRow({ ...base, player: '' }, book), true)
  assert.equal(keepFlyerRow({ name: 'Ace Player', espnId: '1', team: 'NYG', status: 'Questionable' }, book), false)
  assert.equal(keepFlyerRow({ name: 'Ace Player', espnId: '1', team: 'NYG', status: 'Questionable' }, null), true)
  assert.equal(keepFlyerRow({ name: 'Ace Player', espnId: '1', team: 'NYG', status: 'Out' }, null), false)
})

test('one bad game does not drop the rest of the week', () => {
  const rows = aggregateWeekFlyers({
    matchups: [matchup, { id: 'g2', date: '2026-12-07T18:00:00Z', away: { abbr: 'A' }, home: { abbr: 'B' } }],
    pricedRows: [],
    rowsForMatchup: game => {
      if (game.id === 'g2') throw new Error('boom')
      return [item('Ace', 'rec', 'Receptions', 0.55, 6, 8)]
    },
  })
  assert.equal(rows.length, 1)
  assert.equal(rows[0].player, 'Ace')
  assert.equal(rows[0].away, 'SF')
  assert.equal(rows[0].home, 'NYG')
})

test('the displayed model ladder sorts started and upcoming rows by saved score before the first 40', () => {
  const started = Array.from({ length: 40 }, (_, index) => ({
    id: `started-${index}`,
    name: `Started ${index}`,
    score: 10 + index / 10,
    evPct: 0,
    kickoffUtc: '2026-12-26T21:30:00Z',
  }))
  const upcoming = [
    { id: 'sun-high', name: 'Sunday High', score: 41.2, evPct: 1, kickoffUtc: '2026-12-27T18:00:00Z' },
    { id: 'mon-high', name: 'Monday High', score: 39.5, evPct: 1, kickoffUtc: '2026-12-29T01:15:00Z' },
  ]
  const saved = [...started, ...upcoming]
  const displayed = rankRows(saved).slice(0, 40)
  assert.equal(saved[0].id, 'started-0')
  assert.equal(displayed.some(row => row.id === 'sun-high'), true)
  assert.equal(displayed.some(row => row.id === 'mon-high'), true)
  assert.equal(displayed[0].id, 'sun-high')
  assert.deepEqual(displayed.map(row => row.rank), displayed.map((_, index) => index + 1))
  assert.equal(new Set(displayed.map(row => row.rank)).size, displayed.length)
})

test('the week board reuses the in-game filter and does not copy threshold numbers', () => {
  const source = readFileSync(new URL('../src/props/weekFlyers.js', import.meta.url), 'utf8')
  const view = readFileSync(new URL('../src/props/WeeklyFlyers.jsx', import.meta.url), 'utf8')
  const game = readFileSync(new URL('../src/props/GameFlyers.jsx', import.meta.url), 'utf8')
  const flyers = readFileSync(new URL('../src/props/Flyers.jsx', import.meta.url), 'utf8')
  assert.equal(source.includes('0.3') || source.includes('0.51'), false)
  assert.match(view, /breakoutFlyerRows/)
  assert.match(view, /bindHistoryPlayers/)
  assert.match(view, /SEASON_WINDOW/)
  assert.match(view, /DISCLAIMER/)
  assert.match(view, /aria-label="Week Flyers"/)
  assert.match(view, /Hit rate/)
  assert.match(flyers, /export function breakoutFlyerRows/)
  assert.match(flyers, /selectFlyerRows/)
  assert.match(view, /keepFlyerRow\(row, book\)/)
  assert.match(view, /modelOnlyVisible/)
  assert.match(view, /rankRows\(\(board\?\.modelOnly \|\| \[\]\)\.filter\(row => keepFlyerRow\(row, book\)\)\)/)
  assert.match(view, /modelOnlyVisible\.slice\(0, 40\)/)
  assert.match(game, /keepFlyerRow\(row, book\)/)
  assert.match(game, /useAvailability/)
  assert.equal(/score\s*>=\s*35|minScore|TIER_C/.test(game), false)
  assert.equal(FLYER_MIN_HIT_RATE, 0.3)
  assert.equal(MIN_SIMILARITY, 0.51)
  assert.match(DISCLAIMER, /not advice/)
  assert.equal(/private-picks|breakouts-board|breakoutsBoard|shrink_prob_to_market/.test(view + source), false)
})
