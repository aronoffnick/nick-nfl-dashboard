import assert from 'node:assert/strict'
import test from 'node:test'
import { bookFrom } from '../src/props/roleEligibility.js'
import { buildPilotProfile } from '../src/props/ramsChiefsPilot.js'
import {
  blendedCv,
  breakoutRoleGate,
  bustSupport,
  gammaAtLeast,
  honestOdds,
  lane2Confirms,
  longshotAdmitted,
  postedMainLine,
  rankLongshots,
  rankMilestones,
  selectBreakouts,
  shrinkMeanToLine,
  shrinkProbToMarket,
  signalTag,
  tdExplosion,
  twoPlusFlavor,
  yardageHitGate,
  yardageOverGate,
} from '../src/props/crossPollination.js'
import { projectCrossPollination } from '../src/props/projectCrossPollination.js'

test('hit rate at the line and at a raised scatter line both have to clear 30%', () => {
  const values = [10, 12, 40, 11, 9, 13]
  const under = yardageHitGate({ values, line: 30, projection: 20 })
  assert.equal(under.pass, false)
  assert.equal(under.atLine.hits, 1)
  assert.equal(under.atLine.n, 6)
  const cleared = yardageHitGate({ values: [40, 10, 50, 60, 20, 45], line: 30, projection: 28 })
  assert.equal(cleared.pass, true)
  assert.equal(cleared.raised, null)
  const raised = yardageHitGate({ values: [40, 10, 50, 60, 20, 45], line: 30, projection: 55 })
  assert.equal(raised.pass, false)
  assert.equal(raised.raised.line, 55)
  assert.match(raised.reason, /raised line/)
})

test('role gate keeps WR1–3, drops depth backs, and blocks a missing sheet from the top 5', () => {
  const book = bookFrom(
    [
      { name: 'Lead Back', depth: 'RB1', primary: 'Workhorse', secondary: [], glRole: 'primary', injury: '', seasonCarryShare: 0.8, inside5Share: 0.7, targetShare: 0.4 },
      { name: 'Deep Back', depth: 'RB3', primary: 'Depth / minimal-use', secondary: [], glRole: 'none', injury: '' },
    ],
    [
      { name: 'Lead Back', targetShare: 0.4, seasonCarryShare: 0.8, inside5Share: 0.7 },
      { name: 'Deep Back', targetShare: 0.02, seasonCarryShare: 0.04, inside5Share: 0 },
    ],
    [
      { name: 'Starter', team: 'Dallas Cowboys', rank: 'WR1' },
      { name: 'Fourth', team: 'Dallas Cowboys', rank: 'WR4' },
    ],
    { matched: true, week: 13 },
  )
  const lead = breakoutRoleGate({ name: 'Lead Back', position: 'RB', team: { name: 'Dallas Cowboys' } }, { statKey: 'rushYds', book })
  const depth = breakoutRoleGate({ name: 'Deep Back', position: 'RB', team: { name: 'Dallas Cowboys' } }, { statKey: 'rushYds', book })
  const missing = breakoutRoleGate({ name: 'No Sheet', position: 'RB', team: { name: 'Dallas Cowboys' } }, { statKey: 'rushYds', book })
  const wr = breakoutRoleGate({ name: 'Starter', position: 'WR', team: { name: 'Dallas Cowboys' } }, { statKey: 'recYds', book })
  const wr4 = breakoutRoleGate({ name: 'Fourth', position: 'WR', team: { name: 'Dallas Cowboys' } }, { statKey: 'recYds', book })
  assert.equal(lead.pass, true)
  assert.equal(depth.pass, false)
  assert.match(depth.reason, /Depth/)
  assert.equal(missing.pass, false)
  assert.equal(missing.reason, 'Missing role sheet')
  assert.equal(wr.pass, true)
  assert.equal(wr4.pass, false)
})

test('yardage overs need a ceiling or an up shift, and a down shift is a hard exclude', () => {
  assert.equal(yardageOverGate({ kind: 'up', label: 'ROLE SHIFT ↑ LEAD BACK' }).pass, true)
  assert.equal(yardageOverGate({ kind: 'repeatable', label: 'REPEATABLE CEILING' }).pass, true)
  assert.equal(yardageOverGate({ kind: 'elite', label: 'ELITE FLOOR & CEILING' }).tag, 'ELITE FLOOR')
  const down = yardageOverGate({ kind: 'down', label: 'ROLE SHIFT ↓ CEDING SHARE' })
  assert.equal(down.pass, false)
  assert.equal(down.hardExclude, true)
  assert.equal(bustSupport({ kind: 'down', label: 'TD DIP · LAST 3' }), true)
  assert.equal(yardageOverGate({ kind: 'steady', label: 'STEADY ROLE' }).pass, false)
  const kept = selectBreakouts([
    { player: 'A', lane: 'yards', signal: { kind: 'up', label: 'ROLE SHIFT ↑' }, values: [40, 50, 60, 70, 80, 90], line: 30, projection: 20, role: { pass: true } },
    { player: 'B', lane: 'yards', signal: { kind: 'down', label: 'ROLE SHIFT ↓' }, values: [40, 50, 60, 70, 80, 90], line: 30, projection: 20, role: { pass: true } },
    { player: 'C', lane: 'yards', signal: { kind: 'steady', label: 'STEADY ROLE' }, values: [40, 50, 60, 70, 80, 90], line: 30, projection: 20, role: { pass: true } },
  ])
  assert.deepEqual(kept.picks.map(pick => pick.player), ['A'])
  assert.equal(kept.padded, false)
  assert.equal(kept.dropped.length, 2)
})

test('lane 2 confirms only an RB with expectancy and goal-line weight, and TD EXPLOSION needs the 1.8 floor', () => {
  assert.equal(lane2Confirms({ position: 'WR', qualifies: true, weight: 1.2 }).pass, false)
  assert.equal(lane2Confirms({ position: 'RB', qualifies: false, weight: 1.2 }).pass, false)
  assert.equal(lane2Confirms({ position: 'RB', qualifies: true, weight: 0.55 }).pass, false)
  assert.equal(lane2Confirms({ position: 'RB', qualifies: true, weight: 1.25 }).pass, true)
  const games = [1, 2, 3, 4, 5, 6, 7].map(week => ({
    id: `g${week}`,
    week,
    away: { id: 't', abbr: 'TB' },
    home: { id: 'o', abbr: 'CAR' },
  }))
  const logs = (tds, carries = 18) => tds.map((td, index) => ({
    gameId: `g${index + 1}`,
    rushTD: td,
    recTD: 0,
    passTD: 0,
    carries,
    rushYds: 80,
  }))
  const surge = buildPilotProfile({
    id: 'rb',
    name: 'Surge Back',
    position: 'RB',
    team: { id: 't', abbr: 'TB' },
    logs: logs([1, 1, 1, 1, 1.4, 1.4, 1.4]),
    stats: { rushTD: { projection: 0.4 }, recTD: { projection: 0 } },
  }, games)
  const explosion = buildPilotProfile({
    id: 'rb',
    name: 'Surge Back',
    position: 'RB',
    team: { id: 't', abbr: 'TB' },
    logs: logs([0.4, 0.4, 0.4, 0.4, 1, 1, 1]),
    stats: { rushTD: { projection: 0.4 }, recTD: { projection: 0 } },
  }, games)
  assert.equal(tdExplosion(surge.tds.signal), false)
  assert.equal(signalTag(surge.tds.signal), 'ROLE SHIFT ↑')
  assert.equal(tdExplosion(explosion.tds.signal), true)
  const board = selectBreakouts([
    { player: 'Back', lane: 'td', position: 'RB', qualifies: true, weight: 1.2, signal: explosion.tds.signal, role: { pass: true } },
    { player: 'Wide', lane: 'td', position: 'WR', qualifies: true, weight: 1, signal: { kind: 'up', label: 'ROLE SHIFT ↑ TD EXPLOSION' }, role: { pass: true } },
    { player: 'Only', lane: 'td', position: 'RB', qualifies: true, weight: 1.1, signal: surge.tds.signal, role: { pass: true } },
  ], { cap: 5 })
  assert.deepEqual(board.picks.map(pick => pick.player), ['Back', 'Only'])
  assert.equal(board.picks[0].tag, 'TD EXPLOSION')
  assert.equal(board.picks[1].tag, 'ROLE SHIFT ↑')
  assert.equal(board.picks.length, 2)
})

test('longshots drop a 1-of-10 tail unless both catalysts clear, and a sub-12% 2+ is a long shot', () => {
  const thin = longshotAdmitted({
    lane: 'yards',
    metric: 'recYds',
    position: 'WR',
    gamesAtCeiling: 3,
    games: 10,
    milestoneHits: 1,
    signal: { kind: 'up', label: 'ROLE SHIFT ↑ TARGET SURGE', usageUp: true },
    irCatalyst: false,
  })
  assert.equal(thin.pass, false)
  const rescued = longshotAdmitted({
    lane: 'yards',
    metric: 'rushYds',
    position: 'RB',
    gamesAtCeiling: 1,
    games: 10,
    milestoneHits: 1,
    signal: { kind: 'up', label: 'ROLE SHIFT ↑ LEAD BACK', usageUp: true },
    irCatalyst: true,
  })
  assert.equal(rescued.pass, true)
  const ceiling = longshotAdmitted({
    lane: 'yards',
    position: 'RB',
    gamesAtCeiling: 3,
    games: 11,
    milestoneHits: 3,
    signal: { kind: 'repeatable', label: 'REPEATABLE CEILING', usageUp: false },
    irCatalyst: false,
  })
  assert.equal(ceiling.pass, true)
  const receiver = longshotAdmitted({
    lane: 'td',
    position: 'WR',
    qualifies: true,
    weight: 1,
    gamesAtCeiling: 4,
    games: 10,
    milestoneHits: 4,
    signal: { kind: 'up', label: 'ROLE SHIFT ↑ TD EXPLOSION', usageUp: true },
  })
  assert.equal(receiver.pass, false)
  assert.equal(twoPlusFlavor(0.119), 'long_shot')
  assert.equal(twoPlusFlavor(0.12), 'upside')
  const ranked = rankLongshots([
    { tier: '+500', player: 'Low rate', hitRate: 0.2, signal: { kind: 'up', label: 'ROLE SHIFT ↑' }, modelPct: 30 },
    { tier: '+500', player: 'High rate', hitRate: 0.5, signal: { kind: 'steady', label: 'STEADY ROLE' }, modelPct: 10 },
    { tier: '+1500', player: 'Tail', hitRate: 0.1, signal: { kind: 'repeatable', label: 'REPEATABLE CEILING' }, modelPct: 5 },
    { tier: '+1000', player: 'Middle', hitRate: 0.4, signal: { kind: 'elite', label: 'ELITE FLOOR & CEILING' }, modelPct: 8 },
  ])
  assert.deepEqual(ranked.map(row => row.player), ['High rate', 'Low rate', 'Middle', 'Tail'])
})

test('prices stay real or say model-only fair, and a posted price shrinks 65% toward the market', () => {
  assert.equal(honestOdds({ posted: true, price: '+550', book: 'FanDuel' }), '+550 FanDuel')
  assert.equal(honestOdds({ posted: true, price: '+550', book: '' }), '+550')
  assert.equal(honestOdds({ posted: false, price: '+515', book: 'FanDuel', fair: '+515' }), 'Unposted (model-only fair +515)')
  assert.equal(honestOdds({ posted: false }), 'Unposted (model-only fair)')
  assert.equal(postedMainLine('getoddy snapshot line is 66.5'), 66.5)
  assert.equal(postedMainLine('nearest line, not the model line'), null)
  const shrunk = shrinkProbToMarket(0.312, '+550')
  assert.equal(shrunk.shrunk, true)
  assert.ok(Math.abs(shrunk.probability - 0.20923) < 0.001)
  const mean = shrinkMeanToLine(90.2, 66.5)
  assert.ok(Math.abs(mean.mean - 74.795) < 0.001)
  const tail = gammaAtLeast(mean.mean, blendedCv([173, 117, 70, 177, 128, 36, 69, 102], 'rushYds'), 99.5)
  assert.ok(tail < 0.34)
  assert.ok(Math.abs(gammaAtLeast(10, 1, 10) - Math.exp(-1)) < 0.01)
})

test('milestone ties punish a thin or down signal, and that signal cannot hold slot 1', () => {
  const tied = rankMilestones([
    { player: 'Fragile', modelPct: 40, fragile: true, signal: { kind: 'limited', label: 'LIMITED SAMPLE' } },
    { player: 'Solid', modelPct: 40, fragile: false, signal: { kind: 'repeatable', label: 'REPEATABLE CEILING' } },
  ], { cap: 5 })
  assert.deepEqual(tied.rows.map(row => row.player), ['Solid', 'Fragile'])
  assert.equal(tied.rows[0].tieBreak, 'signal')
  const leader = rankMilestones([
    { player: 'Down', modelPct: 50, fragile: true },
    { player: 'Next', modelPct: 30, fragile: false },
  ])
  assert.deepEqual(leader.rows.map(row => row.player), ['Next', 'Down'])
  assert.equal(leader.rankStart, 1)
  const none = rankMilestones([
    { player: 'Only', modelPct: 20, fragile: true },
  ])
  assert.equal(none.rankStart, 2)
  assert.equal(none.rows[0].slotBlocked, true)
  const defense = rankMilestones([
    { player: 'Quiet', modelPct: 22, fragile: false, leak: false, tdsAllowed: 2, coverageScore: 0.2 },
    { player: 'Leak', modelPct: 22, fragile: false, leak: true, tdsAllowed: 7, coverageScore: 0 },
  ], { kind: 'td2' })
  assert.deepEqual(defense.rows.map(row => row.player), ['Leak', 'Quiet'])
  assert.equal(defense.rows[0].tieBreak, 'defense')
  const coverage = rankMilestones([
    { player: 'Flat', modelPct: 18, fragile: false, coverageScore: 0, coverageSentence: 'Stale week 12 mix. Coverage flat.' },
    { player: 'Man', modelPct: 18, fragile: false, coverageScore: 0.08, coverageSentence: 'Stale week 12 mix. Coverage capped.' },
  ])
  assert.deepEqual(coverage.rows.map(row => row.player), ['Man', 'Flat'])
  assert.equal(coverage.rows[0].tieBreak, 'coverage')
  assert.match(coverage.rows[0].coverageNote, /Stale/)
})

test('Week 13 boards keep real prices, drop thin tails, and leave Walker off 100+ rush', async () => {
  const [history, scatter, board, tdRisk, coverage, tdCoverage, parlays, rb12, usage12, wr12, rb13, usage13, wr13] = await Promise.all([
    import('../src/data/history-2026.json', { with: { type: 'json' } }),
    import('../src/data/scatter-wk13.json', { with: { type: 'json' } }),
    import('../src/data/breakouts-board.json', { with: { type: 'json' } }),
    import('../src/data/td-riskscale-wk13.json', { with: { type: 'json' } }),
    import('../src/data/coverage-wk13.json', { with: { type: 'json' } }),
    import('../src/data/td-coverage-wk13.json', { with: { type: 'json' } }),
    import('../src/data/parlays-wk13.json', { with: { type: 'json' } }),
    import('../src/props/rb-starters-week12.json', { with: { type: 'json' } }),
    import('../src/props/rb-usage-week12.json', { with: { type: 'json' } }),
    import('../src/props/wr-starters-week12.json', { with: { type: 'json' } }),
    import('../src/props/rb-starters-week13.json', { with: { type: 'json' } }),
    import('../src/props/rb-usage-week13.json', { with: { type: 'json' } }),
    import('../src/props/wr-starters-week13.json', { with: { type: 'json' } }),
  ]).then(modules => modules.map(mod => mod.default))
  const result = projectCrossPollination(board, {
    history,
    scatter,
    tdRisk,
    coverage,
    tdCoverage,
    parlays,
    breakoutBook: bookFrom(rb12, usage12, wr12, { matched: true, week: 12 }),
    week13Book: bookFrom(rb13, usage13, wr13, { matched: true, week: 13 }),
    rbRows: rb13,
    wrRows: wr13,
  })
  assert.deepEqual(result.picks.map(pick => [pick.player, pick.prop, pick.tag]), [
    ['Bucky Irving', '2+ TDs', 'TD EXPLOSION'],
    ['Chuba Hubbard', '2+ TDs', 'ROLE SHIFT ↑'],
    ['Bucky Irving', 'Rush yds o82.5', 'ROLE SHIFT ↑'],
  ])
  assert.equal(result.picks.length, 3)
  assert.equal(result.droppedBreakouts.length, 0)
  assert.deepEqual(result.longshots.props.map(prop => [prop.tier, prop.player, prop.prop]), [
    ['+500', 'Kenneth Walker III', '2+ TDs'],
    ['+500', 'Tony Pollard', '100+ Rush Yds'],
    ['+1000', 'Jonah Coleman', '100+ Rush Yds'],
  ])
  assert.equal(result.longshots.props[0].modelPct, 20.9)
  assert.equal(result.longshots.props[0].oddsLabel, '+550 FanDuel')
  assert.match(result.longshots.props[0].note, /20\.9% model · 5\/8/)
  assert.equal(result.longshots.props[0].flavor, 'upside')
  assert.match(result.longshots.props[1].oddsLabel, /^Unposted \(model-only fair/)
  assert.equal(result.longshots.props[1].posted, false)
  assert.deepEqual(result.droppedLongshots.map(prop => prop.player), ['Harold Fannin Jr.', 'KC Concepcion'])
  const rush = result.milestones.boards.find(item => item.id === 'rush100')
  assert.deepEqual(rush.rows.map(row => row.player), ['Jahmyr Gibbs', 'James Cook', 'Bucky Irving', 'Chuba Hubbard', 'Bijan Robinson'])
  const walker = result.lineShrinks.find(row => row.player === 'Kenneth Walker III' && row.metric === 'rushYds')
  assert.equal(walker.postedLine, 66.5)
  assert.equal(walker.admitted, false)
  assert.ok(walker.modelPct < rush.rows.at(-1).modelPct)
  const touchdowns = result.milestones.boards.find(item => item.id === 'td2')
  assert.equal(touchdowns.rows[3].player, 'Kenneth Walker III')
  assert.equal(touchdowns.rows[3].odds, '+550 FanDuel')
  assert.equal(touchdowns.rows[3].posted, true)
  assert.equal(touchdowns.rows[0].odds.startsWith('Unposted (model-only fair'), true)
  assert.match(result.milestones.footnote, /stale week-12/)
  assert.equal(result.milestones.boards.every(item => item.rows.length <= 5), true)
})
