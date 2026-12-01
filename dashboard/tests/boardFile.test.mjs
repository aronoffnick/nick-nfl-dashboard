import assert from 'node:assert/strict'
import test from 'node:test'
import { canonAbbr, frozenPick, gradeOfficialPick, lookupBoardGame, officialPickText } from '../src/boardFile.js'
import { preKickoffBoard, preKickoffPick } from '../src/boardModel.js'

const file = {
  matched: true,
  data: {
    schemaVersion: 1,
    generatedAt: '2026-12-01T19:40:00Z',
    games: [
      {
        id: '401873096',
        away: 'KC',
        home: 'LAR',
        kickoff: '2026-12-04T01:15:00Z',
        locked: false,
        pick: { winnerId: '12', winnerAbbr: 'KC', margin: 2.5, tie: false, awayPoints: 24, homePoints: 21.5, pWin: 0.59, source: 'pre-kickoff' },
      },
    ],
  },
}

test('a missing board falls back and a present row is the official pick', () => {
  const game = { id: '401873096', away: { abbr: 'KC' }, home: { abbr: 'LAR' }, margin: 9, winner: { abbr: 'LAR' } }
  assert.equal(frozenPick({ matched: false }, game), null)
  assert.equal(officialPickText(game, null, n => n.toFixed(1)), 'LAR by 9.0')
  const row = lookupBoardGame(file, { id: 'other', away: { abbr: 'WSH' }, home: { abbr: 'LAR' } })
  assert.equal(row, null)
  assert.equal(canonAbbr('WAS'), 'WSH')
  const found = frozenPick(file, { id: 'nope', away: { abbr: 'KC' }, home: { abbr: 'LA' } })
  assert.equal(found.pick.winnerAbbr, 'KC')
  assert.equal(officialPickText(game, found, n => Number(n).toFixed(1)), 'KC by 2.5')
  assert.equal(gradeOfficialPick({ final: { away: { id: '12', points: 27 }, home: { id: '14', points: 20 } } }, found), 'win')
  assert.equal(gradeOfficialPick({ margin: 1, winner: { id: '14' }, final: null }, null), null)
})

test('the pre-kickoff board includes margin, points, and win probability', () => {
  const team = (id, abbr) => ({ id, abbr, name: abbr, pass: 200, rush: 100, points: 20 })
  const early = { id: '1', date: '2026-09-01T17:00:00Z', neutral: false, away: { id: 'a', abbr: 'AAA', points: 10, pass: 100, rush: 80 }, home: { id: 'h', abbr: 'HHH', points: 30, pass: 300, rush: 120 } }
  const data = { week: 13, teams: { a: team('a', 'AAA'), h: team('h', 'HHH') }, games: [early] }
  const board = preKickoffBoard(data, { id: 'm', date: '2026-11-01T17:00:00Z', away: 'a', home: 'h', neutral: false })
  const pick = preKickoffPick(data, { id: 'm', date: '2026-11-01T17:00:00Z', away: 'a', home: 'h', neutral: false })
  assert.equal(board.winnerAbbr, pick.winnerAbbr)
  assert.equal(board.margin, pick.margin)
  assert.equal(board.source, 'pre-kickoff')
  assert.ok(Number.isFinite(board.awayPoints))
  assert.ok(Number.isFinite(board.homePoints))
  assert.ok(board.pWin > 0.5 && board.pWin < 1)
})
