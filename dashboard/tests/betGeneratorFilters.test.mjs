import assert from 'node:assert/strict'
import test from 'node:test'
import { applyOutToGame, repriceCard } from '../src/availability.js'
import { generateBets, generatorPool } from '../src/props/betGenerator.js'
import { combineBoost, legBoost, shippedFeatureWeights, trendRequirement, weightsActive } from '../src/props/featureRank.js'
import { filterGeneratorPools, matchesFlyerTheme, roleForLeg } from '../src/props/generatorFilters.js'
import { rankingProbability } from '../src/props/parlayHit.js'

const status = {
  teams: {
    KC: { abbr: 'KC', out: [{ name: 'Dropped Back', status: 'Out' }] },
  },
}

const book = {
  matched: true,
  week: 12,
  rbByName: new Map([
    ['starter back', { name: 'Starter Back', team: 'GB', depth: 'RB1', primary: 'Workhorse', secondary: [], injury: 'Questionable (Finger)', targetShare: 0.2, seasonCarryShare: 0.7, inside5Share: 0.4 }],
    ['shared back', { name: 'Shared Back', team: 'GB', depth: 'RB3', primary: 'Depth / minimal use', secondary: [], injury: '', targetShare: 0.04, seasonCarryShare: 0.3, inside5Share: 0.04, glRole: 'none' }],
    ['depth back', { name: 'Depth Back', team: 'GB', depth: 'RB3', primary: 'Depth / minimal use', secondary: [], injury: '', targetShare: 0.02, seasonCarryShare: 0.04, inside5Share: 0.01, glRole: 'none' }],
    ['doubtful back', { name: 'Doubtful Back', team: 'GB', depth: 'RB1', primary: 'Workhorse', secondary: [], injury: 'Doubtful (Knee)', targetShare: 0.4, seasonCarryShare: 0.6, inside5Share: 0.3 }],
  ]),
  wrByName: new Map([
    ['wide out', [{ name: 'Wide Out', team: 'Green Bay Packers', rank: 'WR1' }]],
  ]),
}

function prop(partial) {
  return {
    id: partial.id,
    kind: 'prop',
    player: partial.player,
    team: partial.team || 'GB',
    teamName: partial.teamName || 'Green Bay Packers',
    pos: partial.pos || 'RB',
    market: partial.market || 'Rush yds',
    side: partial.side || 'Over',
    line: partial.line ?? 95,
    p: partial.p ?? 0.5,
    priced: true,
    price: partial.price ?? -110,
    features: partial.features,
    boost: partial.boost,
    unavailable: partial.unavailable,
    stale: partial.stale,
  }
}

test('shipped feature weights are disabled, so a stored boost does not rank', () => {
  const shipped = shippedFeatureWeights()
  assert.equal(weightsActive(shipped), false)
  assert.equal(legBoost({ boost: 1.08, features: { scores: { signal: 8, trendUsage: 1 } } }, shipped), 1)
  assert.equal(trendRequirement('both', shipped), null)
  assert.equal(combineBoost({ signal: 8 }, { enabled: true, weights: { signal: 0, trendUsage: 0 } }), 1)
})

test('role filter keeps starters and shared roles, and include backups does not bring back out players', () => {
  const legs = [
    prop({ id: 'starter', player: 'Starter Back' }),
    prop({ id: 'shared', player: 'Shared Back' }),
    prop({ id: 'depth', player: 'Depth Back' }),
    prop({ id: 'doubt', player: 'Doubtful Back' }),
    prop({ id: 'stale', player: 'Starter Back', stale: true }),
    prop({ id: 'gone', player: 'Starter Back', unavailable: true }),
    prop({ id: 'wr', player: 'Wide Out', pos: 'WR', market: 'Rec yds', line: 95 }),
    prop({ id: 'fringe', player: 'Fringe Out', pos: 'WR', market: 'Rec yds', line: 95 }),
  ]
  const gate = { book, flyerTheme: 'all' }
  const off = filterGeneratorPools({ prop: legs }, gate)
  assert.deepEqual(off.prop.map(leg => leg.id), ['starter', 'shared', 'wr'])
  assert.equal(roleForLeg(off.prop[1], gate).note, 'Shared role')
  assert.equal(off.prop[0].roleFlag, 'Questionable (Finger)')
  assert.ok(off.excluded.out >= 1)
  assert.equal(off.excluded.unavailable, 2)

  const starters = filterGeneratorPools({ prop: legs }, { ...gate, role: 'starters' })
  assert.deepEqual(starters.prop.map(leg => leg.id), ['starter', 'wr'])

  const shared = filterGeneratorPools({ prop: legs }, { ...gate, role: 'shared' })
  assert.deepEqual(shared.prop.map(leg => leg.id), ['shared'])

  const backups = filterGeneratorPools({ prop: legs }, { ...gate, role: 'backups', includeBackups: true })
  assert.deepEqual(backups.prop.map(leg => leg.id), ['depth', 'fringe'])
  assert.equal(backups.prop[0].roleNote, 'Backup')

  const stillOut = filterGeneratorPools({ prop: legs }, { ...gate, includeBackups: true })
  assert.ok(stillOut.prop.every(leg => !['doubt', 'stale', 'gone'].includes(leg.id)))
})

test('flyer theme filter uses the Safe and Breakout lines and skips unders', () => {
  const safe = prop({ id: 'safe', player: 'Wide Out', pos: 'WR', market: 'Rec yds', line: 95 })
  const breakout = prop({ id: 'break', player: 'Wide Out', pos: 'WR', market: 'Rec yds', line: 120 })
  const under = prop({ id: 'under', player: 'Wide Out', pos: 'WR', market: 'Rec yds', line: 120, side: 'Under' })
  const rush = prop({ id: 'rush', player: 'Starter Back', market: 'Rush yds', line: 120 })
  assert.equal(matchesFlyerTheme(safe, 'WR:recYds', 'Safe'), true)
  assert.equal(matchesFlyerTheme(safe, 'WR:recYds', 'Breakout'), false)
  assert.equal(matchesFlyerTheme(breakout, 'WR:recYds', 'Breakout'), true)
  assert.equal(matchesFlyerTheme(under, 'WR:recYds', 'any'), false)
  const filtered = filterGeneratorPools({ prop: [safe, breakout, under, rush] }, { book, flyerTheme: 'WR:recYds', flyerTier: 'Breakout' })
  assert.deepEqual(filtered.prop.map(leg => leg.id), ['break'])
  assert.equal(filtered.excluded.flyer, 3)
})

test('trend rules drop a down arrow only while that weight is on', () => {
  const up = prop({ id: 'up', player: 'Starter Back', features: { trend: { usage: 'up', output: 'down' }, scores: { trendUsage: 1, trendOutput: -1 } } })
  const down = prop({ id: 'down', player: 'Shared Back', features: { trend: { usage: 'down', output: 'up' }, scores: { trendUsage: -1, trendOutput: 1 } } })
  const enabled = { enabled: true, weights: { signal: 0, trendUsage: 0.04, trendOutput: 0, momentum: 0, breakout: 0, stocks: 0 } }
  const active = filterGeneratorPools({ prop: [up, down] }, { book, trend: 'usage', weights: enabled })
  assert.deepEqual(active.prop.map(leg => leg.id), ['up'])
  assert.equal(active.trendIgnored, false)
  const disabled = filterGeneratorPools({ prop: [up, down] }, { book, trend: 'usage', weights: shippedFeatureWeights() })
  assert.deepEqual(disabled.prop.map(leg => leg.id), ['up', 'down'])
  assert.equal(disabled.trendIgnored, true)
  const otherWeight = filterGeneratorPools({ prop: [up, down] }, {
    book,
    trend: 'usage',
    weights: { enabled: true, weights: { signal: 0.04, trendUsage: 0, trendOutput: 0 } },
  })
  assert.deepEqual(otherWeight.prop.map(leg => leg.id), ['up', 'down'])
  assert.equal(otherWeight.trendIgnored, true)
})

test('same-game ranking uses corr and falls back when the table is empty or the legs are from different games', () => {
  const pair = [
    { id: 'a', p: 0.55, gameId: 'G' },
    { id: 'b', p: 0.5, gameId: 'G' },
  ]
  const corr = { 'a|b': 0.75 }
  const adjusted = rankingProbability(pair, corr)
  const independent = rankingProbability(pair, {})
  assert.equal(independent, 0.275)
  assert.ok(adjusted > independent + 0.02)
  assert.equal(rankingProbability([
    { id: 'a', p: 0.55, gameId: 'A' },
    { id: 'b', p: 0.5, gameId: 'B' },
  ], corr), 0.275)
})

test('boost reorders parlays only while weights are enabled', () => {
  const scores = { signal: 5, trendUsage: 1, trendOutput: 1, momentum: 0.08, breakout: 5, stocks: 1 }
  const on = { enabled: true, weights: { signal: 1, trendUsage: 1, trendOutput: 1, momentum: 1, breakout: 1, stocks: 1 } }
  const game = {
    corr: {},
    legs: [
      prop({ id: 'a1', player: 'Alpha One', pos: 'QB', p: 0.5, features: null }),
      prop({ id: 'a2', player: 'Alpha Two', pos: 'QB', p: 0.5, features: null }),
      prop({ id: 'b1', player: 'Beta One', pos: 'QB', p: 0.48, features: { scores } }),
      prop({ id: 'b2', player: 'Beta Two', pos: 'QB', p: 0.48, features: { scores } }),
    ],
  }
  const open = { matched: false, week: 12, rbByName: new Map(), wrByName: new Map() }
  const quiet = generateBets(game, { legs: 2, book: open, weights: shippedFeatureWeights() })
  assert.deepEqual(quiet.results[0].legs.map(leg => leg.id), ['a1', 'a2'])
  assert.equal(quiet.results[0].boost, 1)
  const boosted = generateBets(game, { legs: 2, book: open, weights: on })
  assert.notDeepEqual(boosted.results[0].legs.map(leg => leg.id), ['a1', 'a2'])
  assert.ok(boosted.results[0].boost > 1)
  assert.ok(boosted.results[0].rank > boosted.results[0].hit)
  for (let i = 1; i < boosted.results.length; i++) assert.ok(boosted.results[i - 1].rank >= boosted.results[i].rank)
})

test('generator pool still ranks a same-game slip by the adjusted hit chance', () => {
  const game = {
    corr: { 'a|b': 0.75 },
    legs: [
      prop({ id: 'a', player: 'Alpha One', pos: 'QB', team: 'KC', p: 0.55 }),
      prop({ id: 'b', player: 'Alpha Two', pos: 'QB', team: 'KC', p: 0.5 }),
      prop({ id: 'c', player: 'Beta One', pos: 'QB', team: 'KC', p: 0.7 }),
      prop({ id: 'd', player: 'Beta Two', pos: 'QB', team: 'KC', p: 0.4 }),
    ],
  }
  const open = { matched: false, week: 12, rbByName: new Map(), wrByName: new Map() }
  const { results } = generateBets(game, { legs: 2, book: open, weights: shippedFeatureWeights() })
  assert.deepEqual(results[0].legs.map(leg => leg.id), ['a', 'b'])
  assert.ok(results[0].adjusted > results[0].hit)
  assert.ok(results[0].hit < results[1].hit)
  const priced = generatorPool(game, { book: open })
  assert.equal(priced.legs.length, 4)
})

test('an out-player redraw keeps or recomputes the correlation-adjusted combined', () => {
  const game = {
    corr: { 'b|c': 0.75 },
    legs: [
      { id: 'a', kind: 'prop', player: 'Dropped Back', team: 'KC', p: 0.4, price: -110, priced: true },
      { id: 'b', kind: 'prop', player: 'Stays One', team: 'KC', p: 0.6, price: -110, priced: true },
      { id: 'c', kind: 'prop', player: 'Stays Two', team: 'KC', p: 0.6, price: 120, priced: true },
    ],
    safe_overlap_cards: [
      { label: 'kept', legs: ['b', 'c'], combined: 0.5, independent: 0.36, payout: '+200' },
      { label: 'redraw', legs: ['a', 'b', 'c'], combined: 0.2, independent: 0.144, payout: '+600' },
    ],
  }
  const next = applyOutToGame(game, status)
  const kept = next.game.safe_overlap_cards.find(card => card.label === 'kept')
  const redrawn = next.game.safe_overlap_cards.find(card => card.label === 'redraw')
  assert.equal(kept.combined, 0.5)
  assert.equal(kept.independent, 0.36)
  assert.equal(redrawn.independent, 0.36)
  assert.ok(redrawn.combined > redrawn.independent + 0.02)
  assert.deepEqual(redrawn.legs, ['b', 'c'])

  const byId = new Map(game.legs.map(leg => [leg.id, leg]))
  const empty = repriceCard({ legs: ['a', 'b', 'c'], combined: 0.2 }, byId, status, {})
  assert.equal(empty.card.combined, empty.card.independent)

  const split = repriceCard({
    legs: [
      { id: 'b', player: 'Stays One', team: 'KC', p: 0.6, price: -110, gameId: 'A' },
      { id: 'c', player: 'Stays Two', team: 'BUF', p: 0.5, price: -110, gameId: 'B' },
      { id: 'a', player: 'Dropped Back', team: 'KC', p: 0.4, price: -110, gameId: 'A' },
    ],
  }, null, status, { 'b|c': 0.75 })
  assert.equal(split.card.combined, split.card.independent)
  assert.equal(split.card.independent, 0.3)
})
