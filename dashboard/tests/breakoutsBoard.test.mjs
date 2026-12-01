import assert from 'node:assert/strict'
import test from 'node:test'
import { breakoutsBoard, breakoutsCanExpand, visibleBreakouts } from '../src/data/breakoutsBoard.js'

const TOP5 = [
  ['John Metchie III', 'CAR', 'Rec yds o8.5', '-110', '2026-11-30-02'],
  ['Mitchell Evans', 'CAR', 'Rec yds o10.5', '-106', '2026-11-30-03'],
  ['Cade Otton', 'TB', 'Rec yds u25.5', '-113', '2026-11-30-06'],
  ['Kenny Gainwell', 'TB', 'Rush yds o21.5', '-110', '2026-11-30-05'],
  ['Darren Waller', 'CAR', 'Rec yds o26.5', '-117', '2026-11-30-04'],
]

test('latest board stores the Top 5 plus the highest-edge call outside that list', () => {
  assert.equal(breakoutsBoard.schemaVersion, 1)
  assert.equal(breakoutsBoard.slate.date, '2026-11-30')
  assert.equal(breakoutsBoard.slate.game, 'CAR @ TB')
  assert.equal(breakoutsBoard.snapshot.oddsSnapshotEt, '2026-11-30 18:01')
  assert.match(breakoutsBoard.meta, /Nov 30, 2026/)
  assert.match(breakoutsBoard.meta, /6:01 PM ET/)
  assert.equal(breakoutsBoard.picks.length, 6)
  TOP5.forEach(([player, team, prop, bookOdds, callId], index) => {
    const pick = breakoutsBoard.picks[index]
    assert.equal(pick.rank, index + 1)
    assert.equal(pick.player, player)
    assert.equal(pick.team, team)
    assert.equal(pick.prop, prop)
    assert.equal(pick.bookOdds, bookOdds)
    assert.equal(pick.callId, callId)
    assert.equal(pick.top5, true)
  })
  const sixth = breakoutsBoard.picks[5]
  assert.equal(sixth.player, 'Bucky Irving')
  assert.equal(sixth.team, 'TB')
  assert.equal(sixth.prop, '2+ TDs')
  assert.equal(sixth.bookOdds, '+420')
  assert.equal(sixth.callId, '2026-11-30-09')
  assert.equal(sixth.book, 'FanDuel')
  assert.equal(sixth.edgePct, 26)
  assert.equal(sixth.top5, false)
})

test('the strip shows three breakouts until it is expanded to six', () => {
  assert.equal(breakoutsCanExpand(breakoutsBoard), true)
  const collapsed = visibleBreakouts(breakoutsBoard, false)
  const expanded = visibleBreakouts(breakoutsBoard, true)
  assert.deepEqual(collapsed.map(pick => pick.player), ['John Metchie III', 'Mitchell Evans', 'Cade Otton'])
  assert.equal(expanded.length, 6)
  assert.equal(expanded[5].bookOdds, '+420')
  assert.equal(visibleBreakouts({ picks: [] }, true).length, 0)
  assert.equal(breakoutsCanExpand({ picks: [{ player: 'A', team: 'TB', prop: '2+ TDs', bookOdds: '+420' }] }), false)
})
