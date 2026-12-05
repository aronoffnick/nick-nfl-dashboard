import assert from 'node:assert/strict'
import test from 'node:test'
import { normalCdf, predictMargin, qb1Situation } from '../src/props/gamePredict.js'

function game(abbr, passer, attempts, pointsFor, pointsAgainst) {
  return {
    date: '2026-11-01T18:00:00Z',
    away: { id: 'x', abbr: 'OTHER', points: pointsAgainst, playerBox: { players: [] } },
    home: { id: abbr, abbr, points: pointsFor, playerBox: { players: [{ name: passer, passAtt: attempts }] } },
  }
}

test('phi of zero is one half and the blend follows v3', () => {
  assert.ok(Math.abs(normalCdf(0) - 0.5) < 1e-3)
  const blended = predictMargin({
    awayDiffs: [0],
    homeDiffs: [0],
    marketHomeMargin: 2,
    homeLine: -2,
    homeAbbr: 'HOME',
    awayAbbr: 'AWAY',
    homeId: 'h',
    awayId: 'a',
  })
  assert.equal(blended.pickType, 'pick')
  assert.equal(blended.spreadAtPick, 'HOME -2')
  assert.ok(blended.pWin > 0.5)
  const toss = predictMargin({ awayDiffs: [0], homeDiffs: [0], marketHomeMargin: 0.1, homeLine: -0.1, homeAbbr: 'H', awayAbbr: 'A' })
  assert.equal(toss.pickType, 'no-pick')
  assert.equal(toss.tie, false)
  assert.equal(toss.winnerId, null)
  const bare = predictMargin({ awayDiffs: [-2], homeDiffs: [6], homeAbbr: 'H', awayAbbr: 'A', homeId: 'h', awayId: 'a' })
  assert.equal(bare.modelOnly, true)
  assert.equal(bare.pickType, 'no-pick')
})

test('LAC week 12 downgrades Herbert and week 13 does not', () => {
  const games = [game('LAC', 'Justin Herbert', 274, 24, 17), game('LAC', 'DJ Uiagalelei', 7, 10, 20)]
  const week12 = qb1Situation('LAC', 12, games)
  const week13 = qb1Situation('LAC', 13, games)
  assert.equal(week12.downgrade, 3)
  assert.equal(week12.qb1, 'Justin Herbert')
  assert.equal(week12.starter, 'DJ Uiagalelei')
  assert.equal(week13.downgrade, 0)
  const cousins = [game('MIN', 'Kirk Cousins', 384, 20, 17)]
  assert.equal(qb1Situation('MIN', 12, cousins).downgrade, 0)
})
