import test from 'node:test'
import assert from 'node:assert/strict'
import {
  BREAKOUT_INDEX_MIN,
  buildGatedParlays,
  defenseGate,
  evaluatePropLeg,
  failReason,
  fairAmerican,
  hitGate,
  lastRecorded,
  moneylineLeg,
  onePlayer,
  percentText,
} from '../src/props/gatedParlay.js'

function logs(values, key) {
  return values.map(value => ({ [key]: value, rushTD: 0, recTD: 0 }))
}

function player(name, key, recent, projection, indexLogs) {
  const history = indexLogs || recent
  return {
    id: name,
    name,
    position: 'WR',
    team: { abbr: 'BUF' },
    opponent: { abbr: 'GB' },
    logs: logs(history, key),
    stats: { [key]: { projection, defense: { factor: 1.1 }, sample: history.length } },
  }
}

test('the hit rate uses the last 10 recorded games and 60 percent', () => {
  const older = [0, 0, 0, 0, 0]
  const recent = [9, 9, 9, 9, 9, 9, 1, 1, 1, 1]
  const series = logs([...older, ...recent], 'rec')
  assert.deepEqual(lastRecorded(series, 'rec'), recent)
  assert.equal(hitGate(series, 'rec', 6).text, '6/10')
  assert.equal(hitGate(series, 'rec', 6).pass, true)
  assert.equal(hitGate(logs([9, 9, 9, 9, 9, 1, 1, 1, 1, 1], 'rec'), 'rec', 8).pass, false)
})

test('gate 2 is the Flyers line and the defense rate is context', () => {
  const allowed = { defense: 'GB', hits: 5, n: 12 }
  const pass = defenseGate(6, 6, allowed)
  assert.equal(pass.pass, true)
  assert.equal(pass.text, 'GB allowed 5/12')
  const miss = defenseGate(5.5, 6, allowed)
  assert.equal(miss.pass, false)
  assert.equal(miss.text, 'GB allowed 5/12')
})

test('one player keeps the higher chance and the other leg is an alternate', () => {
  const { kept, alternates } = onePlayer([
    { id: 'rec', player: 'Matthew Golden', chance: 0.6, statKey: 'rec' },
    { id: 'yds', player: 'Matthew Golden', chance: 0.7, statKey: 'recYds' },
    { id: 'cook', player: 'James Cook', chance: 0.65, statKey: 'totalTD' },
  ])
  assert.deepEqual(kept.map(leg => leg.id), ['yds', 'cook'])
  assert.equal(alternates[0].id, 'rec')
  assert.equal(alternates[0].alternateOf, 'yds')
})

test('upside needs a breakout index of 70 and balanced does not', () => {
  const spec = { key: 'rec', title: 'Receptions', safe: 6, breakout: 8 }
  const body = player('Khalil Shakir', 'rec', [8, 8, 8, 8, 8, 8, 8, 8, 8, 8], 9)
  const allowed = { defense: 'GB', hits: 5, n: 12 }
  const balanced = evaluatePropLeg({ player: body, position: 'WR', spec, tier: 'balanced', allowed, breakoutIndex: 40 })
  const upside = evaluatePropLeg({ player: body, position: 'WR', spec, tier: 'upside', allowed, breakoutIndex: 40 })
  const hot = evaluatePropLeg({ player: body, position: 'WR', spec, tier: 'upside', allowed, breakoutIndex: 74 })
  assert.equal(balanced.pass, true)
  assert.equal(balanced.breakoutIndex, 40)
  assert.equal(upside.pass, false)
  assert.match(failReason(upside), /breakout index 40 is under 70/)
  assert.equal(hot.pass, true)
  assert.equal(BREAKOUT_INDEX_MIN, 70)
})

test('the moneyline stays on Safe and an empty tier is not padded', () => {
  const board = {
    away: 'BUF', home: 'GB',
    odds: { book: 'DraftKings', moneyline: { away: -148, home: 125 } },
    pick: { winnerAbbr: 'BUF', pWin: 0.6213, pickType: 'pick', margin: 3.9 },
  }
  const file = { legs: [{ id: 'ml:BUF', kind: 'ml', team: 'BUF', player: 'Bills moneyline', price: -148, oppositePrice: 125, book: 'DraftKings', p: 0.819 }] }
  const ml = moneylineLeg(board, file)
  assert.equal(ml.chance, 0.6213)
  assert.equal(ml.priceText, '-148 DraftKings')
  assert.equal(percentText(ml.noVig), '57.3%')
  const cards = buildGatedParlays({
    players: [],
    safeLegs: [],
    moneyline: ml,
  })
  assert.equal(cards.safe.legs[0].id, 'ml:BUF')
  assert.equal(cards.safe.oddsLabel, 'sportsbook')
  assert.equal(cards.safe.odds, -148)
  assert.equal(cards.balanced.empty, true)
  assert.equal(cards.balanced.legs.length, 0)
  assert.equal(cards.upside.empty, true)
  assert.equal(cards.balanced.failed.length, 0)
})

test('combined odds are model fair when a passing leg has no sportsbook price', () => {
  const body = player('Matthew Golden', 'rec', [8, 8, 8, 8, 8, 8, 1, 1, 1, 1], 7)
  const cards = buildGatedParlays({
    players: [body],
    allowanceFor: () => ({ defense: 'GB', hits: 5, n: 12 }),
    safeLegs: [],
    moneyline: null,
  })
  assert.equal(cards.balanced.empty, false)
  assert.equal(cards.balanced.oddsLabel, 'model fair odds')
  assert.equal(cards.balanced.chance, 0.6)
  assert.equal(cards.balanced.odds, fairAmerican(0.6))
  assert.equal(cards.balanced.odds, -150)
})
