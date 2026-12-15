import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { gradeBoardAgainstFinals, indexFinals, flyerSamples } from '../src/data/calibrationReport.js'
import { BEST_TIER, legEstimate, propsUnpriced, shapeSafeLeg, slipKind, touchdownGapText } from '../src/props/gatedParlay.js'
import { findPlayerTouchdown } from '../src/props/tdRiskBoard.js'
import { completeSavedStamp } from '../src/props/stamps.js'

test('saved price stamps keep the clock and gain the season year', () => {
  assert.equal(completeSavedStamp('Dec 10, 11:21 PM ET', 2026), 'Dec 10, 2026, 11:21 PM ET')
  assert.equal(completeSavedStamp('Dec 10, 2026, 11:21 PM ET', 2025), 'Dec 10, 2026, 11:21 PM ET')
  assert.equal(completeSavedStamp('Jan 4, 1:00 PM ET', 2026), 'Jan 4, 2027, 1:00 PM ET')
})

test('a one-leg option is a single and overlap legs keep their sample', () => {
  assert.equal(slipKind(1), 'single')
  assert.equal(slipKind(6), 'parlay')
  assert.equal(BEST_TIER, 'balanced')
  const leg = shapeSafeLeg({
    player: { name: 'Jahmyr Gibbs', id: '4429795', position: 'RB' },
    theme: { spec: { title: 'TDs (rush + receiving)', key: 'totalTD' }, offense: { abbr: 'DET' } },
    line: 1,
    playerRate: 0.945,
    playerHits: 11,
    playerN: 12,
  }, 'Season')
  const sample = legEstimate(leg)
  assert.equal(sample.hits, 11)
  assert.equal(sample.n, 12)
  assert.match(sample.method, /Season hit rate/)
  assert.match(sample.method, /11\/12/)
  assert.equal(propsUnpriced([leg, { kind: 'ml', price: -575 }]), true)
})

test('touchdown board probability stays a separate estimate from the parlay hit rate', () => {
  const game = {
    sides: [{ rows: [{ confident: { player: 'Jahmyr Gibbs', prop: 'Anytime TD', modelProb: 0.769, reason: '19 rushing plus receiving TDs in 12 games (1.92 expected this week).', status: null } }] }],
  }
  const board = findPlayerTouchdown(game, 'Jahmyr Gibbs', 'totalTD', 1)
  assert.equal(board.prob, 0.769)
  const text = touchdownGapText({ chance: 0.945, estimateMethod: 'Season hit rate.' }, board)
  assert.match(text, /76\.9%/)
  assert.match(text, /94\.5%/)
  assert.match(text, /does not store an injury/)
  assert.match(text, /does not change either percentage/)
})

test('week 13 frozen board is 8-6 blended and 9-5 market alone', () => {
  const board = JSON.parse(readFileSync(new URL('../src/data/board-wk13.json', import.meta.url)))
  const history = JSON.parse(readFileSync(new URL('../src/data/history-2026.json', import.meta.url)))
  const grade = gradeBoardAgainstFinals(board, indexFinals(history.games.filter(game => game.week === 13)))
  assert.equal(grade.n, 14)
  assert.deepEqual(grade.blend, { wins: 8, losses: 6, pushes: 0, n: 14 })
  assert.deepEqual(grade.market, { wins: 9, losses: 5, pushes: 0, n: 14 })
  assert.equal(grade.brierBlend, 0.252)
  assert.equal(grade.brierMarket, 0.2204)
  const open = gradeBoardAgainstFinals({ week: 14, games: [{ id: 'x', away: 'TEN', home: 'DET', pick: { winnerAbbr: 'DET', pWin: 0.8 }, odds: { spread: { homeLine: -3 } } }] }, new Map())
  assert.equal(open, null)
})

test('flyer grades stay at the stored sample and parlay cards are not invented', () => {
  const rows = flyerSamples()
  const week13 = rows.find(row => row.week === 13)
  assert.equal(week13.final, true)
  assert.equal(week13.n, 6)
  assert.equal(week13.hits, 1)
  assert.equal(week13.misses, 5)
  const week14 = rows.find(row => row.week === 14)
  assert.equal(week14.final, true)
  assert.equal(week14.n, 15)
  assert.equal(week14.hits, 1)
  assert.equal(week14.misses, 14)
  assert.equal(week14.pending, 0)
})
