import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  allMatchupsSelected,
  applyGameScript,
  bookQuote,
  buildCustomParlays,
  classifyKickoff,
  combineLegs,
  combinedAmerican,
  fairAmerican,
  filterByMatchups,
  filterMismatchPools,
  filterPools,
  formatSpreadLine,
  GENERATOR_FIELDS,
  groupMatchupsByKickoff,
  kickoffWindowNotes,
  legValue,
  MATCHUP_LABEL,
  matchupLabel,
  matchupSelectionState,
  oddsDirection,
  outcomeCandidates,
  planMatchupSlip,
  presentLegs,
  propCandidates,
  revealedLegs,
  runningAmerican,
  seasonTdShare,
  selectAllMatchupIds,
  setWindowMatchups,
  shortTeamName,
  teamSpreadLabel,
  toggleMatchupId,
  validateCustomParlay,
  windowSelectionState,
} from '../src/props/customParlay.js'
import { americanToDecimal } from '../src/props/betGenerator.js'
import { mismatchRank } from '../src/props/tdScorers.js'
import { selectionFromChoices, scriptSummary } from '../src/props/gameScript.js'

const types = (outcome, td, prop) => ({ outcome, td, prop })

function leg(partial) {
  return {
    type: 'prop',
    confidence: 0.5,
    valueScore: 0,
    priced: false,
    kickoff: '2026-11-30T18:00:00Z',
    gameLabel: partial.gameId,
    title: partial.id,
    playerId: partial.playerId === undefined ? partial.id : partial.playerId,
    ...partial,
  }
}

test('blank legs per game is not a constraint', () => {
  const result = validateCustomParlay({ legs: '4', games: '2', legsPerGame: '   ', types: types(true, true, true) })
  assert.equal(result.ok, true)
  assert.equal(result.input.legsPerGame, null)
  assert.equal(result.note, null)
})

test('legs per game is a cap and a short slate is rejected', () => {
  const tight = validateCustomParlay({ legs: '4', games: '2', legsPerGame: '1', types: types(true, false, false) })
  assert.equal(tight.ok, false)
  assert.match(tight.message, /2 games × 1 leg per game is 2, which is fewer than 4 legs/)
  const room = validateCustomParlay({ legs: '4', games: '2', legsPerGame: '3', types: types(false, false, true) })
  assert.equal(room.ok, true)
  assert.equal(room.input.legsPerGame, 3)
})

test('fewer legs than games cannot cover every game', () => {
  const result = validateCustomParlay({ legs: '2', games: '3', legsPerGame: '', types: types(true, true, false) })
  assert.equal(result.ok, false)
  assert.match(result.message, /2 legs cannot cover 3 games/)
})

test('a parlay needs at least one selected type', () => {
  const result = validateCustomParlay({ legs: '3', games: '2', legsPerGame: '', types: types(false, false, false) })
  assert.equal(result.ok, false)
  assert.match(result.message, /at least one/)
})

test('outcome-only parlays cannot put two outcomes on one game', () => {
  const result = validateCustomParlay({ legs: '3', games: '2', legsPerGame: '', types: types(true, false, false) })
  assert.equal(result.ok, false)
  assert.match(result.message, /one outcome pick/)
})

test('too few legs for every type is allowed and explained', () => {
  const result = validateCustomParlay({ legs: '2', games: '1', legsPerGame: '', types: types(true, true, true) })
  assert.equal(result.ok, true)
  assert.match(result.note, /cannot include all 3 types/)
})

test('season touchdown weight favors a more recent score', () => {
  const recent = seasonTdShare([{ rushTD: 0, recTD: 0 }, { rushTD: 0, recTD: 0 }, { rushTD: 0, recTD: 0 }, { rushTD: 1, recTD: 0 }], 1)
  const older = seasonTdShare([{ rushTD: 1, recTD: 0 }, { rushTD: 0, recTD: 0 }, { rushTD: 0, recTD: 0 }, { rushTD: 0, recTD: 0 }], 1)
  assert.ok(recent.rate > older.rate)
  assert.equal(recent.hits, 1)
  assert.equal(recent.n, 4)
})

test('props keep the higher hit chance and skip started games', () => {
  const file = {
    version: 2,
    games: {
      'BUF-KC': {
        legs: [
          { id: 'a:over', kind: 'prop', player: 'Player A', team: 'BUF', pos: 'WR', market: 'Receptions', side: 'Over', line: 4.5, p: 0.6, priced: false, card_label: 'Player A over' },
          { id: 'a:under', kind: 'prop', player: 'Player A', team: 'BUF', pos: 'WR', market: 'Receptions', side: 'Under', line: 4.5, p: 0.7, priced: true, price: 120, card_label: 'Player A under' },
          { id: 'b', kind: 'prop', player: 'Player B', team: 'KC', pos: 'WR', market: 'Receptions', side: 'Over', line: 5.5, p: 0.55, priced: false },
        ],
      },
    },
  }
  const matchups = [
    { id: 'g1', date: '2026-11-30T18:00:00Z', started: false, final: null, away: { abbr: 'BUF', name: 'Bills' }, home: { abbr: 'KC', name: 'Chiefs' } },
    { id: 'g2', date: '2026-11-27T01:00:00Z', started: true, final: null, away: { abbr: 'DAL' }, home: { abbr: 'PHI' } },
  ]
  const props = propCandidates(file, matchups)
  assert.deepEqual(props.map(item => item.id), ['prop:a:under', 'prop:b'])
  assert.ok(props[0].valueScore > 0.2)
  assert.equal(props[1].valueScore, 0)
})

test('a −500 price the model makes −220 is overvalued, and a +150 the model makes +110 is undervalued', () => {
  assert.equal(fairAmerican(0.6875), -220)
  assert.equal(fairAmerican(100 / 210), 110)
  const favorite = legValue(0.6875, -500)
  assert.equal(favorite.tag, 'overvalued')
  assert.equal(favorite.fair, -220)
  assert.equal(favorite.book, -500)
  assert.ok(favorite.ev < 0)
  const dog = legValue(100 / 210, 150)
  assert.equal(dog.tag, 'undervalued')
  assert.equal(dog.fair, 110)
  assert.equal(dog.book, 150)
  assert.ok(dog.ev > favorite.ev)
  assert.equal(legValue(0.6, null).tag, 'no-line')
  assert.equal(legValue(0.6, null).fair, -150)
})

test('confidence mode picks the higher hit chance and value mode ranks profit per dollar', () => {
  const pools = {
    prop: [
      leg({ id: 'a', gameId: 'A', confidence: 0.9, price: -500, priced: true }),
      leg({ id: 'b', gameId: 'B', confidence: 0.55, price: 200, priced: true }),
      leg({ id: 'c', gameId: 'C', confidence: 0.85, price: -150, priced: true }),
      leg({ id: 'blank', gameId: 'D', confidence: 0.99 }),
    ],
  }
  const input = validateCustomParlay({ legs: '2', games: '2', legsPerGame: '', types: types(false, false, true) }).input
  const byConfidence = buildCustomParlays(pools, input, { mode: 'confidence' }).parlays[0]
  const byValue = buildCustomParlays(pools, input, { mode: 'value' }).parlays[0]
  assert.deepEqual(byConfidence.legs.map(item => item.id).sort(), ['a', 'blank'])
  assert.deepEqual(byValue.legs.map(item => item.id).sort(), ['b', 'c'])
  assert.equal(byValue.legs.every(item => item.hasLine), true)
})

test('each checked type is included when the leg count allows', () => {
  const pools = {
    outcome: [leg({ id: 'o', type: 'outcome', gameId: 'A', playerId: null, confidence: 0.8 })],
    td: [leg({ id: 't', type: 'td', gameId: 'B', playerId: 'scorer', confidence: 0.4 })],
    prop: [
      leg({ id: 'p1', gameId: 'A', playerId: 'alpha', confidence: 0.95 }),
      leg({ id: 'p2', gameId: 'B', playerId: 'beta', confidence: 0.3 }),
    ],
  }
  const input = validateCustomParlay({ legs: '3', games: '2', legsPerGame: '', types: types(true, true, true) }).input
  const parlay = buildCustomParlays(pools, input).parlays[0]
  assert.deepEqual(parlay.legs.map(item => item.type).sort(), ['outcome', 'prop', 'td'])
  assert.equal(parlay.games, 2)
})

test('the same player is not used twice', () => {
  const pools = {
    td: [leg({ id: 'td', type: 'td', gameId: 'A', playerId: 'sam', confidence: 0.5 })],
    prop: [
      leg({ id: 'same', gameId: 'A', playerId: 'sam', confidence: 0.9 }),
      leg({ id: 'other', gameId: 'B', playerId: 'other', confidence: 0.4 }),
    ],
  }
  const input = validateCustomParlay({ legs: '2', games: '2', legsPerGame: '', types: types(false, true, true) }).input
  const parlay = buildCustomParlays(pools, input).parlays[0]
  assert.deepEqual(parlay.legs.map(item => item.id).sort(), ['other', 'td'])
})

test('a set legs-per-game count fills every game to that count', () => {
  const pools = {
    outcome: [
      leg({ id: 'oa', type: 'outcome', gameId: 'A', playerId: null, confidence: 0.7 }),
      leg({ id: 'ob', type: 'outcome', gameId: 'B', playerId: null, confidence: 0.66 }),
    ],
    td: [
      leg({ id: 'ta', type: 'td', gameId: 'A', playerId: 'a', confidence: 0.6 }),
      leg({ id: 'tb', type: 'td', gameId: 'B', playerId: 'b', confidence: 0.55 }),
    ],
    prop: [],
  }
  const input = validateCustomParlay({ legs: '4', games: '2', legsPerGame: '2', types: types(true, true, false) }).input
  const parlay = buildCustomParlays(pools, input).parlays[0]
  assert.equal(parlay.legs.length, 4)
  for (const gameId of ['A', 'B']) assert.equal(parlay.legs.filter(item => item.gameId === gameId).length, 2)
})

test('without legs per game, legs can split unevenly and still use every game', () => {
  const pools = {
    prop: [
      leg({ id: 'a1', gameId: 'A', playerId: 'a1', confidence: 0.9 }),
      leg({ id: 'a2', gameId: 'A', playerId: 'a2', confidence: 0.8 }),
      leg({ id: 'a3', gameId: 'A', playerId: 'a3', confidence: 0.7 }),
      leg({ id: 'b1', gameId: 'B', playerId: 'b1', confidence: 0.2 }),
    ],
  }
  const input = validateCustomParlay({ legs: '3', games: '2', legsPerGame: '', types: types(false, false, true) }).input
  const parlay = buildCustomParlays(pools, input).parlays[0]
  assert.deepEqual(parlay.legs.map(item => item.id).sort(), ['a1', 'a2', 'b1'])
  assert.equal(parlay.games, 2)
})

test('required types move onto an empty game instead of stacking', () => {
  const pools = {
    outcome: [
      leg({ id: 'oa', type: 'outcome', gameId: 'A', playerId: null, confidence: 0.8 }),
      leg({ id: 'ob', type: 'outcome', gameId: 'B', playerId: null, confidence: 0.55 }),
    ],
    td: [
      leg({ id: 'ta', type: 'td', gameId: 'A', playerId: 'a', confidence: 0.7 }),
      leg({ id: 'tb', type: 'td', gameId: 'B', playerId: 'b', confidence: 0.45 }),
    ],
  }
  const input = validateCustomParlay({ legs: '2', games: '2', legsPerGame: '', types: types(true, true, false) }).input
  const parlay = buildCustomParlays(pools, input).parlays[0]
  assert.equal(new Set(parlay.legs.map(item => item.gameId)).size, 2)
  assert.deepEqual(parlay.legs.map(item => item.type).sort(), ['outcome', 'td'])
})

test('next best is a different mix', () => {
  const pools = {
    prop: [
      leg({ id: 'a', gameId: 'A', confidence: 0.9 }),
      leg({ id: 'b', gameId: 'B', confidence: 0.8 }),
      leg({ id: 'c', gameId: 'C', confidence: 0.7 }),
    ],
  }
  const input = validateCustomParlay({ legs: '2', games: '2', legsPerGame: '', types: types(false, false, true) }).input
  const { parlays } = buildCustomParlays(pools, input)
  assert.ok(parlays.length >= 2)
  assert.notEqual(parlays[0].id, parlays[1].id)
  assert.ok(parlays[0].combined >= parlays[1].combined)
})

test('one team keeps only that side, including an outcome the model does not prefer', () => {
  const pools = {
    outcome: [
      leg({ id: 'home', type: 'outcome', gameId: 'g', team: 'KC', playerId: null, confidence: 0.7 }),
      leg({ id: 'away', type: 'outcome', gameId: 'g2', team: 'BUF', playerId: null, confidence: 0.4 }),
    ],
    td: [leg({ id: 'td', type: 'td', gameId: 'g', team: 'KC', playerId: 'chief', confidence: 0.3 })],
    prop: [leg({ id: 'prop', gameId: 'g', team: 'BUF', playerId: 'bill', confidence: 0.8 })],
  }
  const filtered = filterPools(pools, 'KC')
  assert.deepEqual(filtered.outcome.map(item => item.id), ['home'])
  assert.deepEqual(filtered.td.map(item => item.id), ['td'])
  assert.equal(filtered.prop.length, 0)
})

test('predicted outcome and flow write one game script', () => {
  const selection = selectionFromChoices('big:home', 'rush:away', { awayId: 'a', homeId: 'h' })
  assert.equal(selection.win, 'h')
  assert.equal(selection.margin, 'big')
  assert.equal(selection.rush, 'a')
  assert.equal(scriptSummary(selection, {
    away: { id: 'a', abbr: 'BUF' },
    home: { id: 'h', abbr: 'KC' },
  }), 'KC wins big · BUF rushing success')
})

test('a script arrow outranks a slightly higher raw prop when the side agrees', () => {
  const pools = applyGameScript({
    prop: [
      leg({ id: 'plain', gameId: 'g', playerId: 'other', confidence: 0.62, market: 'Rush yds', side: 'Over' }),
      leg({ id: 'scripted', gameId: 'g', playerId: 'lead back', confidence: 0.55, market: 'Rush yds', side: 'Over' }),
    ],
  }, {
    matchup: { id: 'g', away: { id: 'a', abbr: 'BUF' }, home: { id: 'h', abbr: 'KC' } },
    selection: { win: 'h', margin: 'big' },
    props: [{ name: 'Lead Back', key: 'rushYds', pct: 0.16, direction: 'over', arrow: 'up', why: 'Lead raises the rush.' }],
  })
  const input = validateCustomParlay({ legs: '1', games: '1', legsPerGame: '', types: types(false, false, true) }).input
  const parlay = buildCustomParlays(pools, input).parlays[0]
  assert.equal(parlay.legs[0].id, 'scripted')
  assert.equal(parlay.legs[0].arrow, 'up')
})

test('the default home settings still build a parlay when touchdowns are not ready', () => {
  const input = validateCustomParlay({
    legs: '4', games: '2', legsPerGame: '',
    types: { outcome: true, td: true, prop: true },
  }).input
  const pools = {
    outcome: [
      leg({ id: 'o1', type: 'outcome', gameId: 'A', playerId: null, confidence: 0.62, price: -110, priced: true }),
      leg({ id: 'o2', type: 'outcome', gameId: 'B', playerId: null, confidence: 0.58, price: -120, priced: true }),
    ],
    td: [],
    prop: [
      leg({ id: 'p1', gameId: 'A', playerId: 'a', confidence: 0.7 }),
      leg({ id: 'p2', gameId: 'B', playerId: 'b', confidence: 0.66 }),
      leg({ id: 'p3', gameId: 'A', playerId: 'c', confidence: 0.6 }),
      leg({ id: 'p4', gameId: 'B', playerId: 'd', confidence: 0.55 }),
    ],
  }
  const result = buildCustomParlays(pools, input)
  assert.ok(result.parlays.length >= 1)
  assert.equal(result.parlays[0].legs.length, 4)
  assert.equal(result.parlays[0].games, 2)
  assert.ok(result.skipped.includes('td'))
  assert.match(result.note, /Uncheck Touchdown scorers/)
})

test('a one-leg slip ranks by confidence and still prices a longshot mix', () => {
  const pools = {
    prop: [
      leg({ id: 'short', gameId: 'A', playerId: 'a', confidence: 0.9, price: -110, priced: true }),
      leg({ id: 'long', gameId: 'B', playerId: 'b', confidence: 0.4, price: 250, priced: true }),
      leg({ id: 'open', gameId: 'C', playerId: 'c', confidence: 0.95 }),
    ],
  }
  const input = validateCustomParlay({ legs: '1', games: '1', legsPerGame: '', types: types(false, false, true) }).input
  const open = buildCustomParlays(pools, input)
  assert.equal(open.parlays[0].id, 'open')
  const long = open.parlays.find(item => item.id === 'long')
  assert.ok(long)
  assert.equal(combinedAmerican(long.legs).text, '+250')
  assert.equal(long.priceText, '+250')
  assert.equal(long.bookKind, 'complete')
})

test('outcome candidates use the model pick and skip games that already started', () => {
  const matchups = [
    {
      id: 'live',
      date: '2026-11-30T18:00:00Z',
      started: false,
      final: null,
      margin: 3,
      winner: { id: 'h' },
      awayPoints: 20,
      homePoints: 23,
      away: { id: 'a', abbr: 'BUF', name: 'Bills', logo: 'buf.png' },
      home: { id: 'h', abbr: 'KC', name: 'Chiefs', logo: 'kc.png' },
    },
    {
      id: 'done',
      date: '2026-11-27T01:00:00Z',
      started: true,
      final: null,
      margin: 7,
      winner: { id: 'h2' },
      awayPoints: 17,
      homePoints: 24,
      away: { id: 'a2', abbr: 'DAL', name: 'Cowboys' },
      home: { id: 'h2', abbr: 'PHI', name: 'Eagles' },
    },
  ]
  const odds = {
    games: {
      'BUF-KC': {
        moneyline: { BUF: { price: -160, book: 'DraftKings' }, KC: { price: 140, book: 'DraftKings' } },
        source: 'test',
      },
      'DAL-PHI': {
        moneyline: { DAL: { price: 200, book: 'DraftKings' }, PHI: { price: 130, book: 'DraftKings' } },
        source: 'test',
      },
    },
  }
  const outcomes = outcomeCandidates(matchups, odds)
  assert.equal(outcomes.length, 1)
  assert.equal(outcomes[0].gameId, 'live')
  assert.equal(outcomes[0].type, 'outcome')
  assert.ok(outcomes[0].confidence > 0.5)
  assert.ok(outcomes[0].valueScore > 0)
})

test('optimize for value still includes a touchdown leg that has no book line', () => {
  const pools = {
    outcome: [
      leg({ id: 'o1', type: 'outcome', gameId: 'A', playerId: null, confidence: 0.62, price: -110, priced: true }),
      leg({ id: 'o2', type: 'outcome', gameId: 'B', playerId: null, confidence: 0.58, price: -120, priced: true }),
    ],
    td: [
      leg({ id: 'td-a', type: 'td', gameId: 'A', playerId: 'scorer-a', confidence: 0.48 }),
      leg({ id: 'td-b', type: 'td', gameId: 'B', playerId: 'scorer-b', confidence: 0.41 }),
    ],
    prop: [
      leg({ id: 'p1', gameId: 'A', playerId: 'a', confidence: 0.7, price: 150, priced: true }),
      leg({ id: 'p2', gameId: 'B', playerId: 'b', confidence: 0.66, price: 180, priced: true }),
      leg({ id: 'p3', gameId: 'A', playerId: 'c', confidence: 0.6, price: -110, priced: true }),
      leg({ id: 'p4', gameId: 'B', playerId: 'd', confidence: 0.55, price: -130, priced: true }),
    ],
  }
  const input = validateCustomParlay({ legs: '4', games: '2', legsPerGame: '', types: types(true, true, true) }).input
  const parlay = buildCustomParlays(pools, input, { mode: 'value', prioritizeMismatch: true }).parlays[0]
  assert.equal(parlay.legs.some(item => item.type === 'td'), true)
})

test('a likely touchdown mismatch ranks ahead of a longer-shot mismatch', () => {
  const likely = leg({ id: 'likely', type: 'td', gameId: 'A', playerId: 'star', confidence: 0.52, price: 180, priced: true })
  const long = leg({ id: 'long', type: 'td', gameId: 'A', playerId: 'sleeper', confidence: 0.22, price: 500, priced: true })
  const prop = leg({ id: 'prop', type: 'prop', gameId: 'B', playerId: 'other', confidence: 0.45, price: -110, priced: true })
  const input = validateCustomParlay({ legs: '2', games: '2', legsPerGame: '', types: types(false, true, true) }).input
  const parlay = buildCustomParlays({ td: [likely, long], prop: [prop] }, input, { mode: 'value', prioritizeMismatch: true }).parlays[0]
  assert.equal(parlay.legs[0].id === 'likely' || parlay.legs.some(item => item.id === 'likely'), true)
  assert.ok(mismatchRank(parlay.legs.find(item => item.id === 'likely')) > mismatchRank(parlay.legs.find(item => item.id === 'long') || { mismatch: null }))
  assert.equal(parlay.legs.find(item => item.id === 'likely').mismatch.likely, true)
  assert.equal(parlay.legs.map(item => item.id).includes('long'), false)
})

test('legs rank by the model and do not carry a per-leg target price', () => {
  const pools = {
    prop: [
      leg({ id: 'short', gameId: 'A', playerId: 'a', confidence: 0.8, price: -110, priced: true }),
      leg({ id: 'near', gameId: 'B', playerId: 'b', confidence: 0.42, price: 180, priced: true }),
      leg({ id: 'far', gameId: 'B', playerId: 'c', confidence: 0.7, price: 400, priced: true }),
    ],
  }
  const input = validateCustomParlay({ legs: '2', games: '2', legsPerGame: '', types: types(false, false, true) }).input
  const parlay = buildCustomParlays(pools, input).parlays[0]
  assert.deepEqual(parlay.legs.map(item => item.id).sort(), ['far', 'short'])
  assert.equal(parlay.legs.some(item => item.targetOdds != null || item.targetMet || item.targetFallback), false)
  const book = runningAmerican(parlay.legs, 'price')
  const fair = runningAmerican(parlay.legs, 'fairLine')
  assert.ok(book?.text)
  assert.ok(fair?.text)
  assert.equal(oddsDirection(150, 420), 'up')
  assert.equal(oddsDirection(420, 150), 'down')
})

test('mismatches only keeps priced mismatches from outcomes, touchdowns, and props', () => {
  const pools = {
    outcome: [
      leg({ id: 'mia', type: 'outcome', gameId: 'A', playerId: null, confidence: 0.73, price: -113, priced: true, title: 'Miami Dolphins +5.5' }),
      leg({ id: 'fair', type: 'outcome', gameId: 'B', playerId: null, confidence: 0.52, price: -110, priced: true }),
    ],
    td: [
      leg({ id: 'judkins', type: 'td', gameId: 'C', playerId: 'judkins', confidence: 0.8 }),
    ],
    prop: [
      leg({ id: 'jeanty', type: 'prop', gameId: 'C', playerId: 'jeanty', confidence: 0.73 }),
      leg({ id: 'plus', type: 'prop', gameId: 'D', playerId: 'plus', confidence: 0.45, price: 250, priced: true }),
    ],
  }
  const filtered = filterMismatchPools(pools)
  assert.deepEqual(filtered.outcome.map(item => item.id), ['mia'])
  assert.deepEqual(filtered.td.map(item => item.id), [])
  assert.deepEqual(filtered.prop.map(item => item.id), ['plus'])
  const input = validateCustomParlay({ legs: '2', games: '2', legsPerGame: '', types: types(true, true, true) }).input
  const parlay = buildCustomParlays(filtered, input, { prioritizeMismatch: true }).parlays[0]
  assert.ok(parlay)
  assert.ok(parlay.legs.every(item => item.mismatch))
  assert.equal(parlay.legs.some(item => item.id === 'jeanty' || item.id === 'judkins' || item.id === 'fair'), false)
})

test('an unpriced week still surfaces the one priced outcome mismatch', () => {
  const pools = filterMismatchPools({
    outcome: [
      leg({ id: 'mia', type: 'outcome', gameId: 'NYJ-MIA', playerId: null, confidence: 0.73, price: -113, priced: true, title: 'Miami Dolphins +5.5' }),
    ],
    td: [
      leg({ id: 'judkins', type: 'td', gameId: 'LV-CLE', playerId: 'judkins', confidence: 0.8 }),
    ],
    prop: [
      leg({ id: 'jeanty', type: 'prop', gameId: 'LV-CLE', playerId: 'jeanty', confidence: 0.73 }),
    ],
  })
  const input = validateCustomParlay({ legs: '4', games: '2', legsPerGame: '', types: types(true, true, true) }).input
  const built = buildCustomParlays(pools, input)
  assert.equal(built.parlays.length, 0)
  const rows = presentLegs(pools).filter(item => item.mismatch)
  assert.deepEqual(rows.map(item => item.id), ['mia'])
  assert.equal(rows[0].title, 'Miami Dolphins +5.5')
})

test('expand all parlay legs shows every leg immediately', () => {
  const legs = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }]
  assert.deepEqual(revealedLegs(legs, 1, true).map(item => item.id), ['a', 'b', 'c', 'd'])
  assert.deepEqual(revealedLegs(legs, 4, false).map(item => item.id), ['a', 'b', 'c', 'd'])
  assert.deepEqual(revealedLegs(legs, 1, false).map(item => item.id), ['a'])
  assert.deepEqual(revealedLegs(legs, 2, false).map(item => item.id), ['a', 'b'])
})

test('slip EV uses combined odds and stays blank until every leg is priced', () => {
  const partialInput = validateCustomParlay({ legs: '4', games: '2', legsPerGame: '2', types: types(false, false, true) }).input
  const partial = buildCustomParlays({
    prop: [
      leg({ id: 'a1', gameId: 'A', playerId: 'a1', confidence: 0.6, price: -110, priced: true }),
      leg({ id: 'a2', gameId: 'A', playerId: 'a2', confidence: 0.55, price: 120, priced: true }),
      leg({ id: 'b1', gameId: 'B', playerId: 'b1', confidence: 0.5, price: 150, priced: true }),
      leg({ id: 'b2', gameId: 'B', playerId: 'b2', confidence: 0.45 }),
    ],
  }, partialInput, { mode: 'value' }).parlays[0]
  assert.equal(partial.legs.length, 4)
  assert.equal(partial.legs.filter(item => item.hasLine).length, 3)
  assert.equal(partial.value, null)

  const fullInput = validateCustomParlay({ legs: '2', games: '2', legsPerGame: '', types: types(false, false, true) }).input
  const full = buildCustomParlays({
    prop: [
      leg({ id: 'a', gameId: 'A', playerId: 'a', confidence: 0.55, price: -110, priced: true }),
      leg({ id: 'b', gameId: 'B', playerId: 'b', confidence: 0.45, price: 150, priced: true }),
    ],
  }, fullInput, { mode: 'value' }).parlays[0]
  const decimal = americanToDecimal(-110) * americanToDecimal(150)
  assert.ok(Math.abs(full.value - (full.combined * decimal - 1)) < 1e-9)
  const summed = full.legs.reduce((sum, item) => sum + item.ev, 0)
  assert.ok(Math.abs(full.value - summed) > 1e-4)
})

test('book odds stay unlabeled unless every leg is priced', () => {
  const all = bookQuote([
    { price: -110 },
    { price: 150 },
  ])
  assert.equal(all.kind, 'complete')
  assert.equal(all.label, 'Book odds')
  assert.equal(all.text, runningAmerican([{ price: -110 }, { price: 150 }])?.text)

  const partial = bookQuote([
    { price: -106 },
    { price: null },
  ])
  assert.equal(partial.kind, 'partial')
  assert.equal(partial.label, 'Partial: 1 of 2 priced')
  assert.equal(partial.text, null)
  assert.equal(runningAmerican([{ price: -106 }, { price: null }]), null)
  assert.notEqual(partial.label, 'Book odds')

  const none = bookQuote([{ price: null }, { price: 0 }, {}])
  assert.equal(none.kind, 'none')
  assert.equal(none.label, 'No line')
  assert.equal(none.text, null)
  assert.equal(runningAmerican([{ price: null }, {}], 'price'), null)

  const mixed = buildCustomParlays({
    prop: [
      leg({ id: 'priced', gameId: 'A', playerId: 'a', confidence: 0.4, price: -106, priced: true }),
      leg({ id: 'open', gameId: 'B', playerId: 'b', confidence: 0.9 }),
    ],
  }, validateCustomParlay({ legs: '2', games: '2', legsPerGame: '', types: types(false, false, true) }).input).parlays[0]
  assert.equal(mixed.priceText, null)
  assert.equal(mixed.bookKind, 'partial')
  assert.equal(mixed.bookLabel, 'Partial: 1 of 2 priced')

  const blank = buildCustomParlays({
    prop: [
      leg({ id: 'a', gameId: 'A', playerId: 'a', confidence: 0.8 }),
      leg({ id: 'b', gameId: 'B', playerId: 'b', confidence: 0.7 }),
    ],
  }, validateCustomParlay({ legs: '2', games: '2', legsPerGame: '', types: types(false, false, true) }).input).parlays[0]
  assert.equal(blank.priceText, null)
  assert.equal(blank.bookKind, 'none')
  assert.equal(blank.bookLabel, 'No line')

  const priced = buildCustomParlays({
    prop: [
      leg({ id: 'a', gameId: 'A', playerId: 'a', confidence: 0.55, price: -110, priced: true }),
      leg({ id: 'b', gameId: 'B', playerId: 'b', confidence: 0.45, price: 150, priced: true }),
    ],
  }, validateCustomParlay({ legs: '2', games: '2', legsPerGame: '', types: types(false, false, true) }).input).parlays[0]
  assert.equal(priced.bookKind, 'complete')
  assert.equal(priced.bookLabel, 'Book odds')
  assert.ok(priced.priceText)
})

test('same-game correlation moves the joint probability and fair price', () => {
  const same = [
    leg({ id: 'qb', corrId: 'prop:qb', gameId: 'G', playerId: 'qb', confidence: 0.5 }),
    leg({ id: 'wr', corrId: 'prop:wr', gameId: 'G', playerId: 'wr', confidence: 0.5 }),
  ]
  const corr = { G: { 'prop:qb|prop:wr': 0.9 } }
  const input = validateCustomParlay({ legs: '2', games: '1', legsPerGame: '', types: types(false, false, true) }).input
  const stacked = buildCustomParlays({ prop: same }, input, { correlations: corr }).parlays[0]
  assert.equal(stacked.correlated, true)
  assert.ok(stacked.combined > stacked.independent + 0.05)
  assert.equal(stacked.independent, 0.25)
  assert.ok(stacked.fairNumber < fairAmerican(stacked.independent))
  const quiet = combineLegs(same, { G: {} })
  assert.equal(quiet.correlated, false)
  assert.equal(quiet.combined, quiet.independent)

  const split = [
    leg({ id: 'qb', corrId: 'prop:qb', gameId: 'A', playerId: 'qb', confidence: 0.5 }),
    leg({ id: 'wr', corrId: 'prop:wr', gameId: 'B', playerId: 'wr', confidence: 0.4 }),
  ]
  const apart = buildCustomParlays({ prop: split }, validateCustomParlay({
    legs: '2', games: '2', legsPerGame: '', types: types(false, false, true),
  }).input, {
    correlations: {
      A: { 'prop:qb|prop:wr': 0.9 },
      B: { 'prop:qb|prop:wr': 0.9 },
    },
  }).parlays[0]
  assert.equal(apart.correlated, false)
  assert.equal(apart.combined, apart.independent)
  assert.equal(apart.fairNumber, null)
  assert.equal(apart.combined, 0.2)
})

function openGame(id, away, home) {
  return { id, away: { abbr: away }, home: { abbr: home }, started: false, final: null }
}

test('checked matchups select the slip, including select all and a leg cap', () => {
  const games = [openGame('a', 'KC', 'LAR'), openGame('b', 'BUF', 'NE'), openGame('c', 'DET', 'ATL')]
  assert.equal(MATCHUP_LABEL, 'Matchup')
  assert.deepEqual(GENERATOR_FIELDS.map(field => field.id), ['matchups', 'legs', 'legsPerGame'])
  assert.equal(GENERATOR_FIELDS.some(field => /script|number of games|team/i.test(`${field.id} ${field.label}`)), false)
  assert.deepEqual(selectAllMatchupIds(games), ['a', 'b', 'c'])
  assert.equal(allMatchupsSelected(games, selectAllMatchupIds(games)), true)
  const dropped = toggleMatchupId(selectAllMatchupIds(games), 'b')
  assert.deepEqual(dropped, ['a', 'c'])
  assert.equal(allMatchupsSelected(games, dropped), false)
  assert.equal(allMatchupsSelected(games, []), false)
  assert.equal(allMatchupsSelected(games, toggleMatchupId(toggleMatchupId(selectAllMatchupIds(games), 'a'), 'a')), true)

  const pools = {
    prop: [
      leg({ id: 'a1', gameId: 'a', playerId: 'a1', confidence: 0.9 }),
      leg({ id: 'a2', gameId: 'a', playerId: 'a2', confidence: 0.2 }),
      leg({ id: 'b1', gameId: 'b', playerId: 'b1', confidence: 0.8 }),
      leg({ id: 'b2', gameId: 'b', playerId: 'b2', confidence: 0.7 }),
      leg({ id: 'c1', gameId: 'c', playerId: 'c1', confidence: 0.6 }),
    ],
  }
  assert.deepEqual(filterByMatchups(pools, ['a', 'c']).prop.map(item => item.id), ['a1', 'a2', 'c1'])
  assert.deepEqual(filterByMatchups(pools, ['b']).prop.map(item => item.id), ['b1', 'b2'])

  const multi = planMatchupSlip({
    legs: '2', legsPerGame: '', checkedIds: ['a', 'c'], matchups: games, types: types(false, false, true),
  })
  assert.equal(multi.ok, true)
  assert.equal(multi.input.games, 2)
  assert.deepEqual(multi.checkedIds, ['a', 'c'])
  const multiSlip = buildCustomParlays(filterByMatchups(pools, multi.checkedIds), multi.input).parlays[0]
  assert.ok(multiSlip.legs.every(item => item.gameId === 'a' || item.gameId === 'c'))
  assert.equal(multiSlip.legs.some(item => item.gameId === 'b'), false)

  const single = planMatchupSlip({
    legs: '2', legsPerGame: '', checkedIds: ['b'], matchups: games, types: types(false, false, true), gamesCount: '9',
  })
  assert.equal(single.ok, true)
  assert.equal(single.input.games, 1)
  const singleSlip = buildCustomParlays(filterByMatchups(pools, single.checkedIds), single.input).parlays[0]
  assert.deepEqual(singleSlip.legs.map(item => item.gameId), ['b', 'b'])

  const cleared = planMatchupSlip({
    legs: '2', legsPerGame: '', checkedIds: [], matchups: games, types: types(false, false, true),
  })
  assert.equal(cleared.ok, false)
  assert.match(cleared.message, /at least one matchup/)

  const short = planMatchupSlip({
    legs: '4', legsPerGame: '1', checkedIds: ['a', 'b'], matchups: games, types: types(false, false, true),
  })
  assert.equal(short.ok, false)
  assert.match(short.message, /2 checked games × 1 leg per game is 2, which is fewer than 4 legs/)

  const capped = planMatchupSlip({
    legs: '3', legsPerGame: '2', checkedIds: ['a', 'b'], matchups: games, types: types(false, false, true),
  })
  assert.equal(capped.ok, true)
  assert.equal(capped.input.legsPerGame, 2)
  const cappedSlip = buildCustomParlays(filterByMatchups(pools, capped.checkedIds), capped.input).parlays[0]
  assert.equal(cappedSlip.legs.length, 3)
  for (const gameId of ['a', 'b']) assert.ok(cappedSlip.legs.filter(item => item.gameId === gameId).length <= 2)
  assert.equal(new Set(cappedSlip.legs.map(item => item.gameId)).size, 2)
})

function timedGame(id, iso, away = 'A', home = 'B') {
  return {
    id,
    date: iso,
    started: false,
    final: null,
    away: { abbr: away, name: away },
    home: { abbr: home, name: home },
  }
}

test('kickoff windows bucket the Sunday slate and standalone nights', () => {
  const morning = timedGame('morning', '2026-12-06T14:30:00Z')
  const early = timedGame('early', '2026-12-06T18:00:00Z')
  const beforeFour = timedGame('before-four', '2026-12-06T20:59:00Z')
  const four = timedGame('four', '2026-12-06T21:00:00Z')
  const fourOhFive = timedGame('405', '2026-12-06T21:05:00Z')
  const fourTwentyFive = timedGame('425', '2026-12-06T21:25:00Z')
  const beforeSix = timedGame('before-six', '2026-12-06T22:59:00Z')
  const six = timedGame('six', '2026-12-06T23:00:00Z')
  const sundayNight = timedGame('snf', '2026-12-07T01:20:00Z')
  const thursdayNight = timedGame('tnf', '2026-12-04T01:15:00Z')
  const mondayNight = timedGame('mnf', '2026-12-08T01:15:00Z')
  const thanksgiving = timedGame('thanks', '2026-11-26T17:30:00Z')
  const saturday = timedGame('saturday', '2026-12-19T21:30:00Z')
  const missing = timedGame('missing', '')
  const invalid = timedGame('invalid', 'not-a-date')

  assert.equal(classifyKickoff(morning).id, 'early')
  assert.equal(classifyKickoff(morning).edge, 'sunday-morning')
  assert.equal(classifyKickoff(early).id, 'early')
  assert.equal(classifyKickoff(early).edge, null)
  assert.equal(classifyKickoff(beforeFour).id, 'early')
  assert.equal(classifyKickoff(four).id, 'late')
  assert.equal(classifyKickoff(fourOhFive).id, 'late')
  assert.equal(classifyKickoff(fourTwentyFive).id, 'late')
  assert.equal(classifyKickoff(beforeSix).id, 'late')
  assert.equal(classifyKickoff(six).id, 'prime')
  assert.equal(classifyKickoff(sundayNight).id, 'prime')
  assert.equal(classifyKickoff(thursdayNight).id, 'prime')
  assert.equal(classifyKickoff(thursdayNight).edge, null)
  assert.equal(classifyKickoff(mondayNight).id, 'prime')
  assert.equal(classifyKickoff(thanksgiving).id, 'prime')
  assert.equal(classifyKickoff(thanksgiving).edge, 'standalone-daytime')
  assert.equal(classifyKickoff(saturday).id, 'prime')
  assert.equal(classifyKickoff(saturday).edge, 'standalone-daytime')
  assert.equal(classifyKickoff(missing).edge, 'missing')
  assert.equal(classifyKickoff(invalid).id, 'prime')
  assert.deepEqual(classifyKickoff({ id: 'kick', kickoff: '2026-12-06T18:00:00Z' }).id, 'early')

  const grouped = groupMatchupsByKickoff([
    sundayNight, early, missing, thanksgiving, morning, fourOhFive,
  ])
  assert.deepEqual(grouped.map(window => window.label), ['1 PM', '4 PM', 'Prime Time'])
  assert.deepEqual(grouped[0].games.map(game => game.id), ['morning', 'early'])
  assert.deepEqual(grouped[1].games.map(game => game.id), ['405'])
  assert.deepEqual(grouped[2].games.map(game => game.id), ['thanks', 'snf', 'missing'])
  assert.deepEqual(groupMatchupsByKickoff([thursdayNight, mondayNight]).map(window => window.id), ['prime'])
  assert.deepEqual(kickoffWindowNotes([morning, thanksgiving, missing]), [
    'Earlier Sunday kickoffs, including morning international games, stay in 1 PM.',
    'Daytime games outside the Sunday slate stay in Prime Time.',
    'A game with no kickoff time is listed under Prime Time.',
  ])
  assert.deepEqual(kickoffWindowNotes([early, fourOhFive, sundayNight]), [])
})

test('window checkboxes and select all share checked, indeterminate, and unchecked', () => {
  const games = [
    timedGame('e1', '2026-12-06T18:00:00Z', 'CIN', 'CLE'),
    timedGame('e2', '2026-12-06T18:00:00Z', 'GB', 'NO'),
    timedGame('l1', '2026-12-06T21:05:00Z', 'MIA', 'DEN'),
    timedGame('p1', '2026-12-07T01:20:00Z', 'HOU', 'PIT'),
  ]
  const grouped = groupMatchupsByKickoff(games)
  const early = grouped.find(window => window.id === 'early').games
  const late = grouped.find(window => window.id === 'late').games
  const prime = grouped.find(window => window.id === 'prime').games
  let selected = selectAllMatchupIds(games)
  assert.equal(matchupSelectionState(games, selected), 'checked')
  assert.equal(allMatchupsSelected(games, selected), true)
  assert.equal(windowSelectionState(early, selected), 'checked')
  assert.equal(windowSelectionState(late, selected), 'checked')

  selected = setWindowMatchups(selected, early, false)
  assert.deepEqual(selected, ['l1', 'p1'])
  assert.equal(windowSelectionState(early, selected), 'unchecked')
  assert.equal(windowSelectionState(late, selected), 'checked')
  assert.equal(windowSelectionState(prime, selected), 'checked')
  assert.equal(matchupSelectionState(games, selected), 'indeterminate')
  assert.equal(allMatchupsSelected(games, selected), false)

  selected = toggleMatchupId(selected, 'e1')
  assert.equal(windowSelectionState(early, selected), 'indeterminate')
  assert.equal(windowSelectionState(late, selected), 'checked')
  assert.equal(matchupSelectionState(games, selected), 'indeterminate')

  selected = setWindowMatchups(selected, early, true)
  assert.equal(windowSelectionState(early, selected), 'checked')
  assert.equal(matchupSelectionState(games, selected), 'checked')
  assert.equal(allMatchupsSelected(games, selected), true)

  selected = []
  assert.equal(matchupSelectionState(games, selected), 'unchecked')
  assert.equal(windowSelectionState(early, selected), 'unchecked')
  selected = setWindowMatchups(selected, late, true)
  assert.deepEqual(selected, ['l1'])
  assert.equal(windowSelectionState(late, selected), 'checked')
  assert.equal(matchupSelectionState(games, selected), 'indeterminate')
})

test('week 13 kickoffs and spreads fill 1 PM, 4 PM, and Prime Time', () => {
  const board = JSON.parse(readFileSync(new URL('../src/data/board-wk13.json', import.meta.url)))
  const odds = JSON.parse(readFileSync(new URL('../src/data/team-odds-wk13.json', import.meta.url)))
  const games = board.games.map(row => ({
    id: row.id,
    date: row.kickoff,
    started: false,
    final: null,
    away: { abbr: row.away, name: row.away },
    home: { abbr: row.home, name: row.home },
  }))
  const labels = Object.fromEntries(groupMatchupsByKickoff(games).map(window => [
    window.label,
    window.games.map(matchupLabel),
  ]))
  assert.deepEqual(labels['1 PM'], [
    'CIN at CLE', 'DET at ATL', 'GB at NO', 'JAX at CHI', 'LAC at TB', 'SF at NYG', 'WSH at TEN',
  ])
  assert.deepEqual(labels['4 PM'], ['MIA at DEN', 'PHI at ARI', 'BUF at NE', 'CAR at MIN'])
  assert.deepEqual(labels['Prime Time'], ['KC at LAR', 'HOU at PIT', 'DAL at SEA'])
  assert.deepEqual(kickoffWindowNotes(games), [])

  const bengals = games.find(game => game.away.abbr === 'CIN')
  const washington = {
    away: { abbr: 'WSH', name: 'Washington Commanders' },
    home: { abbr: 'TEN', name: 'Tennessee Titans' },
  }
  for (const game of [bengals, washington]) {
    const away = teamSpreadLabel(game, odds, 'away')
    const home = teamSpreadLabel(game, odds, 'home')
    assert.match(away, /^[+-]\d+(?:\.\d+)?$/)
    assert.match(home, /^[+-]\d+(?:\.\d+)?$/)
    assert.equal(Number(away), -Number(home))
    assert.notEqual(Number(away), 0)
  }
  assert.equal(shortTeamName(washington.away), 'Commanders')
  assert.equal(shortTeamName({ name: 'Kansas City Chiefs', abbr: 'KC' }), 'Chiefs')
  assert.equal(shortTeamName({ name: 'Los Angeles Rams', abbr: 'LAR' }), 'Rams')
  assert.equal(shortTeamName({ name: 'Buffalo Bills', abbr: 'BUF' }), 'Bills')
  assert.equal(shortTeamName({ name: 'New England Patriots', abbr: 'NE' }), 'Patriots')
  assert.equal(formatSpreadLine(-3.5), '-3.5')
  assert.equal(formatSpreadLine(3.5), '+3.5')
  assert.equal(formatSpreadLine(7), '+7')
  assert.equal(formatSpreadLine(0), 'PK')
  assert.equal(formatSpreadLine(null), null)
  assert.equal(teamSpreadLabel({ away: { abbr: 'A' }, home: { abbr: 'B' }, spread: { awayLine: 0, homeLine: 0 } }, null, 'away'), 'PK')
  assert.equal(teamSpreadLabel({ away: { abbr: 'A' }, home: { abbr: 'B' } }, null, 'home'), '—')
})
