import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { bookKey } from '../src/props/flyersWeeklyConfig.js'
import {
  buildBoard,
  coverageScore,
  filterRows,
  flyerQuery,
  matchupFactorScore,
  parseFlyerQuery,
  priceScore,
  snapTrendScore,
  rowsForMatchup,
  sortRows,
  totalScore,
  validateBoard,
} from '../src/props/flyersWeekly.js'

const source = path => readFileSync(new URL(path, import.meta.url), 'utf8')

function player(overrides = {}) {
  return {
    espnId: '0000001',
    name: 'Example Receiver',
    team: 'ABC',
    opp: 'DEF',
    pos: 'WR',
    tier: 'WR3',
    gameId: '401873109',
    gamesPlayed: 11,
    starter: false,
    status: { state: 'active', label: 'Active' },
    snap: { last3: 62, season: 55 },
    usage: { last3: { targetsPg: 4.5, carriesPg: 0, rzPg: 0.4 }, season: { targetsPg: 4.5, carriesPg: 0, rzPg: 0.4 } },
    baseline: { recYds: { mu0: 52, sigma: 24 }, rec: { mu0: 3.8, sigma: 1.5 } },
    tdShare: 0.055,
    priorTdShare: 0.06,
    coverage: { idxMan: 1.1, idxZone: 1.25 },
    defense: { factors: { td: 1.2, recYds: 1.2, rec: 1.0, rushYds: 1.0 }, coverage: { man: 0.3, zone: 0.7, stale: false } },
    vacated: { deltaTargetsPg: 1.4, deltaCarriesPg: 0, deltaRzPg: 0.3, outPlayers: [{ name: 'OUT PLAYER', pos: 'WR', status: 'Out' }] },
    impliedPts: 25,
    impliedSource: 'market',
    kickoffUtc: '2026-12-11T01:15:00Z',
    kickoffEt: 'Thu Dec 10, 8:15 PM ET',
    ...overrides,
  }
}

function feed(players, quotes, extra = {}) {
  return {
    schemaVersion: 1,
    season: 2026,
    week: 14,
    holdByMarket: { atd: 0.12, td2: 0.15, rushYds: 0.12, recYds: 0.12, rec: 0.10, passYds: 0.10 },
    games: [{
      gameId: '401873109',
      kickoffUtc: '2026-12-11T01:15:00Z',
      kickoffEt: 'Thu Dec 10, 8:15 PM ET',
      teams: { ABC: { opp: 'DEF', impliedPts: 25, impliedSource: 'market' } },
      defense: { DEF: { factors: { td: 1.2, recYds: 1.2, rec: 1.0, rushYds: 1.0 }, coverage: { man: 0.3, zone: 0.7, stale: false } } },
    }],
    players,
    quotes,
    ...extra,
  }
}

const exampleQuotes = [
  { espnId: '0000001', market: 'atd', threshold: null, lineType: 'plus', side: 'over', price: 450, book: 'DraftKings', asOf: '2026-12-04T21:00:00Z' },
  { espnId: '0000001', market: 'atd', threshold: null, lineType: 'plus', side: 'over', price: 400, book: 'FanDuel', asOf: '2026-12-04T21:00:00Z' },
  { espnId: '0000001', market: 'atd', threshold: null, lineType: 'plus', side: 'over', price: 425, book: 'BetMGM', asOf: '2026-12-04T21:00:00Z' },
  { espnId: '0000001', market: 'atd', threshold: null, lineType: 'plus', side: 'over', price: 800, book: 'Pinnacle', asOf: '2026-12-04T21:00:00Z' },
  { espnId: '0000001', market: 'atd', threshold: null, lineType: 'plus', side: 'over', price: 900, book: 'Polymarket', asOf: '2026-12-04T21:00:00Z' },
  { espnId: '0000001', market: 'atd', threshold: null, lineType: 'plus', side: 'over', price: 850, book: 'Bovada', asOf: '2026-12-04T21:00:00Z' },
]

test('the worked example scores 55.5, tier B, from the published component arithmetic', () => {
  const board = buildBoard(feed([player({ status: { state: 'questionable', label: 'Questionable' } })], exampleQuotes), { now: '2026-12-04T23:00:00Z' })
  const row = board.rows.find(item => item.market === 'atd')
  assert.ok(row)
  assert.equal(row.components.M, 68)
  assert.equal(row.components.V, 77.8)
  assert.equal(row.components.S, 64.9)
  assert.equal(row.components.T, 57.1)
  assert.equal(row.components.P, 59.2)
  assert.equal(row.score, 55.5)
  assert.equal(row.tierGrade, 'B')
  assert.equal(row.book, 'DraftKings')
  assert.equal(row.price, 450)
  assert.ok(row.flags.includes('Q'))
  assert.equal(row.flags.includes('single-book'), false)
  assert.ok(Math.abs(row.evPct - 7.8) < 0.15)
  assert.equal(row.drivers.length >= 2 && row.drivers.length <= 3, true)
  assert.ok(row.drivers.every(line => line.length <= 70))
  assert.equal(validateBoard(board).length, 0)
})

test('component boundaries match the published anchors', () => {
  assert.equal(matchupFactorScore(0.8), 0)
  assert.equal(Math.round(matchupFactorScore(1.4)), 100)
  assert.equal(snapTrendScore(-5), 0)
  assert.equal(snapTrendScore(15), 100)
  assert.equal(totalScore(17), 0)
  assert.equal(totalScore(31), 100)
  assert.equal(priceScore(-10), 0)
  assert.equal(priceScore(20), 100)
  assert.equal(Math.round(coverageScore(0.7)), 0)
})

test('qualification gates keep +250 and drop the published misses', () => {
  const now = '2026-12-04T23:00:00Z'
  const at = price => buildBoard(feed([player()], [{ espnId: '0000001', market: 'atd', threshold: null, price, book: 'DraftKings', asOf: '2026-12-04T21:00:00Z' }]), { now }).rows
  assert.equal(at(240).length, 0)
  assert.equal(at(250).length, 1)
  assert.equal(at(4001).length, 0)
  const td2 = buildBoard(feed([player()], [{ espnId: '0000001', market: 'td2', threshold: null, price: 499, book: 'DraftKings', asOf: '2026-12-04T21:00:00Z' }]), { now })
  assert.equal(td2.rows.filter(row => row.market === 'td2').length, 0)
  const rush = buildBoard(feed([player({
    pos: 'RB', tier: 'RB1', espnId: '9',
    usage: { last3: { targetsPg: 2, carriesPg: 8, rzPg: 0.2 } },
    baseline: { rushYds: { mu0: 40, sigma: 20 } },
    tdShare: 0.04, priorTdShare: 0.04,
  })], [
    { espnId: '9', market: 'rushYds', threshold: 99, price: 300, book: 'FanDuel', asOf: '2026-12-04T21:00:00Z' },
    { espnId: '9', market: 'rushYds', threshold: 100, price: 300, book: 'FanDuel', asOf: '2026-12-04T21:00:00Z' },
  ]), { now })
  assert.equal(rush.rows.some(row => row.threshold === 99), false)
  assert.equal(rush.rows.some(row => row.threshold === 100), true)
  const short = buildBoard(feed([player({ gamesPlayed: 2, vacated: { deltaTargetsPg: 0, deltaCarriesPg: 0, deltaRzPg: 0 } })], exampleQuotes), { now })
  assert.equal(short.rows.length, 0)
  const kept = buildBoard(feed([player({ gamesPlayed: 2 })], exampleQuotes), { now })
  assert.ok(kept.rows.some(row => row.flags.includes('small-sample')))
})

test('offshore books never price a row, and a single allowlisted book is flagged', () => {
  assert.equal(bookKey('Pinnacle'), null)
  assert.equal(bookKey('Polymarket'), null)
  assert.equal(bookKey('Bovada'), null)
  assert.equal(bookKey('Fliff'), null)
  assert.equal(bookKey('Kalshi'), null)
  assert.equal(bookKey('Draft Kings'), 'draftkings')
  const onlyOffshore = buildBoard(feed([player()], [
    { espnId: '0000001', market: 'atd', threshold: null, price: 450, book: 'Pinnacle', asOf: '2026-12-04T21:00:00Z' },
  ]), { now: '2026-12-04T23:00:00Z' })
  assert.equal(onlyOffshore.rows.length, 0)
  assert.ok(onlyOffshore.modelOnly.length > 0)
  assert.ok(onlyOffshore.modelOnly.every(row => row.flags.includes('unpriced')))
  const one = buildBoard(feed([player()], [
    { espnId: '0000001', market: 'atd', threshold: null, price: 450, book: 'DraftKings', asOf: '2026-12-04T21:00:00Z' },
  ]), { now: '2026-12-04T23:00:00Z' })
  assert.equal(one.rows[0].flags.includes('single-book'), true)
  assert.ok(one.rows[0].roleCertainty <= 0.95)
})

test('out, doubtful, stale, and started rows stay out of the ranking', () => {
  const now = '2026-12-04T23:00:00Z'
  const quote = { espnId: '0000001', market: 'atd', threshold: null, price: 450, book: 'DraftKings', asOf: '2026-12-04T21:00:00Z' }
  for (const state of ['out', 'ir', 'doubtful', 'inactive']) {
    const board = buildBoard(feed([player({ status: { state, label: state } })], [quote]), { now })
    assert.equal(board.rows.length, 0, state)
  }
  const questionable = buildBoard(feed([player({ status: { state: 'questionable', label: 'Questionable' } })], [quote]), { now })
  assert.equal(questionable.rows.length, 1)
  assert.ok(questionable.rows[0].flags.includes('Q'))
  assert.ok(questionable.rows[0].roleCertainty <= 0.85)
  const stale = buildBoard(feed([player()], [{ ...quote, asOf: '2026-12-04T00:00:00Z' }]), { now: '2026-12-05T12:00:00Z' })
  assert.equal(stale.rows.length, 0)
  assert.equal(stale.state, 'stale')
  const started = buildBoard(feed([player({ kickoffUtc: '2026-12-05T01:00:00Z' })], [{ ...quote, asOf: '2026-12-05T10:00:00Z' }]), { now: '2026-12-05T12:00:00Z' })
  assert.equal(started.rows.length, 0)
})

test('a frozen game is unchanged on the next run, and a post-kickoff price is not frozen', () => {
  const quotes = exampleQuotes.map(quote => ({ ...quote, asOf: '2026-12-11T00:30:00Z' }))
  const early = buildBoard(feed([player()], quotes), { now: '2026-12-10T20:00:00Z' })
  assert.equal(early.rows[0].frozen, false)
  const frozen = buildBoard(feed([player()], quotes), { now: '2026-12-11T01:00:00Z', previous: early })
  assert.equal(frozen.rows[0].frozen, true)
  const moved = feed([player()], quotes.map(quote => ({ ...quote, price: quote.price + 50 })))
  const again = buildBoard(moved, { now: '2026-12-11T01:10:00Z', previous: frozen })
  assert.deepEqual(again.rows, frozen.rows)
  const latePrice = buildBoard(feed([player()], [{ espnId: '0000001', market: 'atd', threshold: null, price: 450, book: 'DraftKings', asOf: '2026-12-11T02:00:00Z' }]), { now: '2026-12-11T01:00:00Z' })
  assert.equal(latePrice.rows.filter(row => row.frozen).length, 0)
  const ruledOutAfterFreeze = buildBoard(feed([player({ status: { state: 'out', label: 'Out' } })], quotes), { now: '2026-12-11T01:20:00Z', previous: frozen })
  assert.deepEqual(ruledOutAfterFreeze.rows, frozen.rows)
  const ruledOutBeforeKick = buildBoard(feed([player({ status: { state: 'out', label: 'Out' } })], quotes), { now: '2026-12-10T20:00:00Z', previous: early })
  assert.equal(ruledOutBeforeKick.rows.length, 0)
  const startedUnfrozen = buildBoard(feed([player()], quotes), { now: '2026-12-11T01:20:00Z', previous: early })
  assert.equal(startedUnfrozen.rows.length, early.rows.length)
  assert.equal(startedUnfrozen.rows.every(row => row.frozen), true)
  assert.deepEqual(startedUnfrozen.rows.map(row => row.id), early.rows.map(row => row.id))
  const lostPrice = buildBoard(feed([player()], []), { now: '2026-12-10T20:00:00Z', previous: early })
  assert.equal(lostPrice.rows.some(row => row.id === early.rows[0].id), false)
  const lostOut = buildBoard(feed([player({ status: { state: 'out', label: 'Out' } })], []), { now: '2026-12-10T20:00:00Z', previous: early })
  assert.equal(lostOut.rows.length, 0)
  const startedModel = {
    id: 'started-model',
    gameId: '401873109',
    kickoffUtc: '2026-12-11T01:15:00Z',
    espnId: '0000001',
    name: 'Example Receiver',
    team: 'ABC',
    market: 'rec',
    score: 18.5,
    evPct: 0,
  }
  const laterModel = buildBoard(feed([player({ status: { state: 'out', label: 'Out' } })], quotes), {
    now: '2026-12-11T01:20:00Z',
    previous: { ...frozen, modelOnly: [startedModel] },
  })
  assert.equal(laterModel.modelOnly.some(row => row.id === 'started-model' && row.score === 18.5), true)
  assert.equal(laterModel.modelOnly.some(row => row.id !== 'started-model' && Date.parse(row.kickoffUtc) <= Date.parse('2026-12-11T01:20:00Z')), false)
})

test('default sort is score, then EV, then name, and filters rebuild rank', () => {
  const rows = [
    { id: 'a', name: 'Zoe', score: 40, evPct: 1, price: 300, pos: 'WR', market: 'atd', gameId: '1', team: 'A', flags: [], components: { M: 1, V: 1, S: 1, T: 1, P: 1 } },
    { id: 'b', name: 'Amy', score: 40, evPct: 5, price: 800, pos: 'RB', market: 'td2', gameId: '2', team: 'B', flags: ['Q'], components: { M: 2, V: 2, S: 2, T: 2, P: 2 } },
    { id: 'c', name: 'Moe', score: 70, evPct: 0, price: 250, pos: 'WR', market: 'atd', gameId: '1', team: 'A', flags: [], components: { M: 3, V: 3, S: 3, T: 3, P: 3 } },
  ]
  assert.deepEqual(sortRows(rows).map(row => row.id), ['c', 'b', 'a'])
  assert.deepEqual(sortRows(rows, 'name', 'asc').map(row => row.name), ['Amy', 'Moe', 'Zoe'])
  const filtered = filterRows(rows, { pos: 'WR', minOdds: 250, hideQuestionable: false })
  assert.deepEqual(filtered.map(row => row.id), ['a', 'c'])
  assert.deepEqual(filtered.map(row => row.rank), [1, 2])
  const hidden = filterRows(rows, { hideQuestionable: true })
  assert.equal(hidden.some(row => row.id === 'b'), false)
  const parsed = parseFlyerQuery('?pos=WR&type=atd&game=401873109&minOdds=400&minScore=50')
  assert.equal(parsed.pos, 'WR')
  assert.equal(parsed.minOdds, '400')
  assert.match(flyerQuery(parsed), /^#flyers\?/)
})

test('a game flyers list is the weekly ranking limited to those two teams', () => {
  const rows = [
    { id: 'kc', team: 'KC', name: 'Kelce' },
    { id: 'lar', team: 'LAR', name: 'Nacua' },
    { id: 'was', team: 'WAS', name: 'McLaurin' },
    { id: 'wsh', team: 'WSH', name: 'Dotson' },
    { id: 'det', team: 'DET', name: 'Gibbs' },
  ]
  assert.deepEqual(rowsForMatchup(rows, 'KC', 'LAR').map(row => row.id), ['kc', 'lar'])
  assert.deepEqual(rowsForMatchup(rows, 'WSH', 'DET').map(row => row.id), ['was', 'wsh', 'det'])
  assert.deepEqual(rowsForMatchup([], 'KC', 'LAR'), [])
  assert.deepEqual(rowsForMatchup(null, 'KC', 'LAR'), [])
})

test('flyers modules do not read private picks or the breakouts board', () => {
  const files = [
    '../src/props/flyersWeekly.js',
    '../src/props/flyersWeeklyConfig.js',
    '../src/props/flyersGrade.js',
    '../src/props/WeeklyFlyers.jsx',
    '../src/props/weekFlyers.js',
    '../src/props/weekTouchdowns.js',
    '../src/props/WeeklyTouchdowns.jsx',
  ]
  for (const file of files) {
    let text = ''
    try { text = source(file) } catch { continue }
    assert.equal(/private-picks|picks\.csv|structures\.csv|breakouts-board|breakoutsBoard|shrink_prob_to_market/.test(text), false, file)
  }
  assert.equal(source('../src/props/flyersWeekly.js').includes('carryForwardOpenRows'), false)
})
