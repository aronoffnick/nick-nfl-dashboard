import assert from 'node:assert/strict'
import test from 'node:test'
import { annotateValue, isMismatchLeg } from '../src/props/annotateValue.js'
import { generateBets, generatorPool } from '../src/props/betGenerator.js'
import { isPricedMismatch } from '../src/props/customParlay.js'

const openBook = { matched: false }

function prop(partial) {
  return {
    id: partial.id,
    kind: 'prop',
    player: partial.player,
    team: 'GB',
    teamName: 'Green Bay Packers',
    pos: partial.pos || 'QB',
    market: partial.market || 'Pass yds',
    side: 'Over',
    line: partial.line ?? 240.5,
    p: partial.p,
    priced: true,
    price: partial.price,
    oppositePrice: partial.oppositePrice,
  }
}

test('two-sided odds are de-vigged and a one-sided or missing price is not invented', () => {
  const both = { kind: 'ml', p: 0.62, price: 150, oppositePrice: -170 }
  const two = annotateValue(both)
  const raw = 100 / 250
  const other = 170 / 270
  const devig = raw / (raw + other)
  assert.equal(two.devig, Math.round(devig * 10000) / 10000)
  assert.equal(two.edge, Math.round((0.62 - devig) * 10000) / 10000)
  assert.equal(two.ev, Math.round((0.62 * 2.5 - 1) * 10000) / 10000)
  assert.equal(two.vigRemoved, true)
  assert.equal(two.mismatch, true)
  assert.equal(two.tag, 'big')
  assert.equal(two.value, true)
  assert.equal(both.price, 150)
  assert.equal(both.oppositePrice, -170)
  assert.ok(two.gap.edge > 0.05 && two.gap.ratio > 1.25)

  const one = { kind: 'prop', p: 0.62, price: '+150' }
  const single = annotateValue(one)
  assert.equal(single.devig, null)
  assert.equal(single.vigRemoved, false)
  assert.equal(single.implied, Math.round((100 / 250) * 10000) / 10000)
  assert.equal(single.mismatch, true)
  assert.equal(one.oppositePrice, undefined)
  assert.equal(one.price, '+150')

  const blank = { kind: 'prop', p: 0.62 }
  const missing = annotateValue(blank)
  assert.equal(missing.implied, null)
  assert.equal(missing.devig, null)
  assert.equal(missing.edge, null)
  assert.equal(missing.ev, null)
  assert.equal(missing.mismatch, null)
  assert.equal(missing.value, null)
  assert.equal(blank.price, undefined)
  assert.equal(blank.oppositePrice, undefined)
  assert.equal(blank.market_p, undefined)

  const junk = { kind: 'ml', p: 0.62, price: -110, oppositePrice: 'n/a' }
  const noisy = annotateValue(junk)
  assert.equal(noisy.devig, null)
  assert.equal(junk.oppositePrice, 'n/a')
  assert.equal(junk.price, -110)
  assert.equal(isMismatchLeg({ confidence: 0.52, price: -110, oppositePrice: -110 }), false)
  assert.equal(isPricedMismatch({ confidence: 0.45, price: 250, priced: true }), true)
  assert.equal(isPricedMismatch({ confidence: 0.8 }), false)
})

test('the mismatch toggle keeps value legs and still ranks by the correlation-adjusted chance', () => {
  const game = {
    corr: { 'a|b': 0.55 },
    legs: [
      prop({ id: 'a', player: 'Alpha Passer', p: 0.62, price: 150, oppositePrice: -170 }),
      prop({ id: 'b', player: 'Beta Passer', pos: 'QB', p: 0.58, price: 140, oppositePrice: -160 }),
      prop({ id: 'c', player: 'Chalk Passer', p: 0.8, price: -400, oppositePrice: 320 }),
    ],
  }
  const off = generateBets(game, { legs: 1, teams: ['GB'], book: openBook })
  assert.equal(off.results[0].legs[0].id, 'c')
  assert.equal(off.excluded.mismatch, 0)
  assert.equal(off.results[0].legs[0].value.mismatch, false)

  const on = generateBets(game, { legs: 1, teams: ['GB'], book: openBook, mismatchesOnly: true })
  assert.ok(on.results.length > 0)
  assert.ok(on.results.every(result => result.legs.every(leg => leg.value.mismatch === true)))
  assert.equal(on.results.some(result => result.legs.some(leg => leg.id === 'c')), false)
  assert.ok(on.excluded.mismatch >= 1)
  assert.equal(on.results[0].legs[0].value.devig != null, true)
  for (let i = 1; i < on.results.length; i++) assert.ok(on.results[i - 1].rank >= on.results[i].rank)

  const paired = generateBets(game, { legs: 2, teams: ['GB'], book: openBook, mismatchesOnly: true })
  assert.equal(paired.results.length, 1)
  assert.deepEqual(paired.results[0].legs.map(leg => leg.id).sort(), ['a', 'b'])
  assert.ok(paired.results[0].adjusted > paired.results[0].hit)
  assert.equal(game.legs[0].oppositePrice, -170)
  assert.equal(game.legs[0].value, undefined)
})

test('a saved sibling moneyline is the other side, and the role filter still applies', () => {
  const game = {
    corr: {},
    legs: [
      { id: 'ml:KC', kind: 'ml', team: 'KC', pos: 'TEAM', player: 'Chiefs moneyline', p: 0.62, priced: true, price: 150 },
      { id: 'ml:LAR', kind: 'ml', team: 'LAR', pos: 'TEAM', player: 'Rams moneyline', p: 0.38, priced: true, price: -170 },
    ],
  }
  const { legs } = generatorPool(game, { book: openBook })
  const chiefs = legs.find(leg => leg.team === 'KC')
  assert.equal(chiefs.oppositePrice, -170)
  assert.equal(chiefs.value.devig != null, true)
  assert.equal(game.legs[0].oppositePrice, undefined)

  const book = {
    matched: true,
    week: 12,
    rbByName: new Map([
      ['starter back', { name: 'Starter Back', team: 'GB', depth: 'RB1', primary: 'Workhorse', secondary: [], injury: '', targetShare: 0.2, seasonCarryShare: 0.7, inside5Share: 0.4 }],
      ['depth back', { name: 'Depth Back', team: 'GB', depth: 'RB3', primary: 'Depth / minimal use', secondary: [], injury: '', targetShare: 0.02, seasonCarryShare: 0.04, inside5Share: 0.01, glRole: 'none' }],
    ]),
    wrByName: new Map(),
  }
  const slate = {
    corr: {},
    legs: [
      prop({ id: 'starter', player: 'Starter Back', pos: 'RB', market: 'Rush yds', line: 80.5, p: 0.66, price: 160, oppositePrice: -180 }),
      prop({ id: 'depth', player: 'Depth Back', pos: 'RB', market: 'Rush yds', line: 20.5, p: 0.7, price: 180, oppositePrice: -200 }),
    ],
  }
  const filtered = generateBets(slate, { legs: 1, teams: ['GB'], book, mismatchesOnly: true, role: 'starters' })
  assert.deepEqual(filtered.results.map(result => result.legs[0].id), ['starter'])
  assert.equal(filtered.excluded.role >= 1, true)
})
