import test from 'node:test'
import assert from 'node:assert/strict'
import {
  BREAKOUT_INDEX_MIN,
  UPSIDE_HIT_RATE_MIN,
  buildGatedParlays,
  correlatedStackOptions,
  defenseGate,
  evaluatePropLeg,
  failReason,
  fairAmerican,
  hitGate,
  ladderRows,
  lastRecorded,
  moneylineLeg,
  onePlayer,
  percentText,
  summarizeSelection,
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

test('safe uses the 60 percent Flyers line and does not need a breakout index', () => {
  const spec = { key: 'rec', title: 'Receptions', safe: 6, breakout: 8 }
  const body = player('Khalil Shakir', 'rec', [8, 8, 8, 8, 8, 8, 8, 8, 8, 8], 9)
  const allowed = { defense: 'GB', hits: 5, n: 12 }
  const safe = evaluatePropLeg({ player: body, position: 'WR', spec, tier: 'safe', allowed, breakoutIndex: 40 })
  const upside = evaluatePropLeg({ player: body, position: 'WR', spec, tier: 'upside', allowed, breakoutIndex: 40 })
  const hot = evaluatePropLeg({ player: body, position: 'WR', spec, tier: 'upside', allowed, breakoutIndex: 74 })
  assert.equal(safe.pass, true)
  assert.equal(safe.line, 6)
  assert.equal(safe.breakoutIndex, 40)
  assert.equal(upside.pass, false)
  assert.match(failReason(upside), /breakout index 40 is under 70/)
  assert.equal(hot.pass, true)
  assert.equal(hot.line, 8)
  assert.equal(BREAKOUT_INDEX_MIN, 70)
})

test('upside passes a 40 percent breakout hit rate when the projection clears the Safe line', () => {
  const spec = { key: 'rec', title: 'Receptions', safe: 6, breakout: 8 }
  const allowed = { defense: 'GB', hits: 4, n: 12 }
  const ceiling = player('Chris Olave', 'rec', [9, 9, 9, 9, 1, 1, 1, 1, 1, 1], 7)
  const upside = evaluatePropLeg({ player: ceiling, position: 'WR', spec, tier: 'upside', allowed, breakoutIndex: 80 })
  assert.equal(UPSIDE_HIT_RATE_MIN, 0.4)
  assert.equal(upside.line, 8)
  assert.equal(upside.gates.projection.line, 6)
  assert.equal(upside.gates.hitRate.rate, 0.4)
  assert.equal(upside.pass, true)
  const cold = evaluatePropLeg({
    player: player('Cold', 'rec', [9, 9, 9, 1, 1, 1, 1, 1, 1, 1], 7),
    position: 'WR', spec, tier: 'upside', allowed, breakoutIndex: 80,
  })
  assert.equal(cold.pass, false)
  assert.match(failReason(cold), /under 40%/)
  const short = evaluatePropLeg({
    player: player('Short', 'rec', [9, 9, 9, 9, 1, 1, 1, 1, 1, 1], 5),
    position: 'WR', spec, tier: 'upside', allowed, breakoutIndex: 90,
  })
  assert.equal(short.pass, false)
  assert.match(failReason(short), /under 6/)
  const safe = evaluatePropLeg({ player: ceiling, position: 'WR', spec, tier: 'safe', allowed, breakoutIndex: 80 })
  assert.equal(safe.pass, false)
  assert.match(failReason(safe), /under 60%/)
})

test('the moneyline stays on Balanced and an empty tier is not padded', () => {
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
  assert.equal(cards.balanced.legs[0].id, 'ml:BUF')
  assert.equal(cards.balanced.oddsLabel, 'sportsbook')
  assert.equal(cards.balanced.odds, -148)
  assert.equal(cards.safe.empty, true)
  assert.equal(cards.safe.legs.length, 0)
  assert.equal(cards.upside.empty, true)
  assert.equal(cards.safe.failed.length, 0)
})

test('combined odds are model fair when a passing Safe leg has no sportsbook price', () => {
  const body = player('Matthew Golden', 'rec', [8, 8, 8, 8, 8, 8, 1, 1, 1, 1], 7)
  const cards = buildGatedParlays({
    players: [body],
    allowanceFor: () => ({ defense: 'GB', hits: 5, n: 12 }),
    safeLegs: [],
    moneyline: null,
  })
  assert.equal(cards.safe.empty, false)
  assert.equal(cards.safe.oddsLabel, 'model fair odds')
  assert.equal(cards.safe.chance, 0.6)
  assert.equal(cards.safe.odds, fairAmerican(0.6))
  assert.equal(cards.safe.odds, -150)
  assert.equal(cards.balanced.empty, true)
})

test('safe hit probability stays at least balanced whenever both tiers have legs', () => {
  const easy = {
    id: 'overlap:easy',
    player: 'Easy Back',
    team: 'CAR',
    position: 'RB',
    stat: 'Rush yards',
    statKey: 'rushYds',
    line: 40,
    playerRate: 0.9,
  }
  const strict = player('Strict Receiver', 'rec', [8, 8, 8, 8, 8, 8, 1, 1, 1, 1], 7)
  const inverted = buildGatedParlays({
    players: [strict],
    allowanceFor: () => ({ defense: 'GB', hits: 5, n: 12 }),
    safeLegs: [easy],
    moneyline: null,
  })
  assert.equal(inverted.safe.empty, false)
  assert.equal(inverted.balanced.empty, false)
  assert.equal(inverted.safe.legs.some(leg => leg.player === 'Strict Receiver'), true)
  assert.equal(inverted.balanced.legs.some(leg => leg.player === 'Easy Back'), true)
  assert.ok(inverted.safe.chance + 1e-9 >= inverted.balanced.chance)
  assert.equal(inverted.balanced.guard, 'broadened')
  const rows = ladderRows(inverted)
  const balancedRow = rows.find(row => row.tier === 'balanced')
  assert.ok(balancedRow.delta <= 0)

  const ordered = buildGatedParlays({
    players: [strict],
    allowanceFor: () => ({ defense: 'GB', hits: 5, n: 12 }),
    safeLegs: [{ ...easy, id: 'overlap:hard', player: 'Hard Back', playerRate: 0.4 }],
    moneyline: null,
  })
  assert.equal(ordered.balanced.legs.length, 1)
  assert.equal(ordered.balanced.legs[0].player, 'Hard Back')
  assert.equal(ordered.balanced.guard, undefined)
  assert.ok(ordered.safe.chance + 1e-9 >= ordered.balanced.chance)
})

test('upside keeps a breakout leg that clears 40 percent and the Safe projection', () => {
  const body = player('Ceiling', 'rec', [9, 9, 9, 9, 1, 1, 1, 1, 1, 1], 7)
  body.breakoutScore = 80
  const cards = buildGatedParlays({
    players: [body],
    allowanceFor: () => ({ defense: 'GB', hits: 4, n: 12 }),
    safeLegs: [],
    moneyline: null,
  })
  assert.equal(cards.safe.empty, true)
  assert.equal(cards.upside.empty, false)
  assert.equal(cards.upside.legs[0].line, 8)
  assert.ok(cards.upside.chance + 1e-9 >= 0.4)
})

test('checked alternate and correlated legs reprice the parlay from the live product', () => {
  const base = { id: 'base', chance: 0.5, label: 'Base', odds: fairAmerican(0.5), oddsLabel: 'model fair odds', legs: [{ id: 'base', chance: 0.5, label: 'Base' }], empty: false }
  const summary = summarizeSelection(base, [{ id: 'alt', chance: 0.4, label: 'Alternate' }])
  assert.equal(summary.correlated, true)
  assert.equal(summary.chance, 0.2)
  assert.equal(summary.odds, fairAmerican(0.2))
  assert.equal(summary.oddsLabel, 'model fair odds')
  assert.equal(summary.legs.length, 2)
  const quiet = summarizeSelection(base, [])
  assert.equal(quiet.correlated, false)
  assert.equal(quiet.chance, 0.5)
})

test('correlated stacks pair a quarterback with a receiver and a moneyline with a back', () => {
  const qb = { id: 'qb', player: 'Bryce Young', team: 'CAR', position: 'QB', statKey: 'passYds', chance: 0.55, label: 'Bryce Young 260+ pass yards' }
  const wr = { id: 'wr', player: 'Tetairoa McMillan', team: 'CAR', position: 'WR', statKey: 'rec', chance: 0.48, label: 'Tetairoa McMillan 6+ receptions' }
  const other = { id: 'other', player: 'Chris Olave', team: 'NO', position: 'WR', statKey: 'recYds', chance: 0.62, label: 'Chris Olave 80+ receiving yards' }
  const self = { id: 'self', player: 'Bryce Young', team: 'CAR', position: 'QB', statKey: 'passTD', chance: 0.7, label: 'Bryce Young 2+ pass TDs' }
  const rb = { id: 'rb', player: 'Chuba Hubbard', team: 'CAR', position: 'RB', statKey: 'rushYds', chance: 0.58, label: 'Chuba Hubbard 80+ rush yards' }
  const ml = { id: 'ml:CAR', kind: 'ml', player: 'Panthers', team: 'CAR', label: 'Panthers win', chance: 0.61 }
  const fromPass = correlatedStackOptions([qb], [wr, other, self, rb])
  assert.deepEqual(fromPass.map(leg => leg.id), ['wr'])
  assert.equal(fromPass[0].stackKind, 'pass-catch')
  const fromMl = correlatedStackOptions([ml], [wr, rb])
  assert.deepEqual(fromMl.map(leg => leg.id), ['rb'])
  assert.equal(fromMl[0].stackNote, 'Win + RB volume')
})
