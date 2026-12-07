import assert from 'node:assert/strict'
import test from 'node:test'
import { isOutPlayer } from '../src/availability.js'
import { hideUnavailable } from '../src/data/breakoutsBoard.js'

const status = {
  teams: {
    GB: { out: [{ name: 'MarShawn Lloyd', status: 'Out' }] },
    NYG: { out: [{ name: 'Theo Johnson', status: 'Inactive' }] },
    DAL: { out: [{ name: 'Jake Ferguson', status: 'Injured Reserve' }] },
    CLE: { out: [{ name: 'Mike Gesicki', status: 'Doubtful' }] },
  },
}

test('the homepage board uses the same out list as parlays, touchdowns, and scatter', () => {
  const board = {
    picks: [
      { player: 'MarShawn Lloyd', team: 'GB', prop: 'Rush yds' },
      { player: 'Josh Jacobs', team: 'GB', prop: 'Rush yds' },
    ],
    longshots: {
      props: [
        { player: 'Theo Johnson', team: 'NYG', prop: 'Rec yds' },
        { player: 'Josh Jacobs', team: 'GB', prop: 'Rec yds' },
      ],
    },
    milestones: {
      boards: [{
        title: 'Receiving',
        rows: [
          { player: 'Jake Ferguson', team: 'DAL' },
          { player: 'Mike Gesicki', team: 'CLE' },
          { player: 'Josh Jacobs', team: 'GB' },
        ],
      }],
    },
  }
  const next = hideUnavailable(board, person => isOutPlayer(person, status))
  assert.deepEqual(next.picks.map(row => row.player), ['Josh Jacobs'])
  assert.deepEqual(next.longshots.props.map(row => row.player), ['Josh Jacobs'])
  assert.deepEqual(next.milestones.boards[0].rows.map(row => row.player), ['Josh Jacobs'])
  assert.equal(isOutPlayer({ name: 'Josh Jacobs', team: 'GB' }, status), false)
  assert.equal(isOutPlayer({ name: 'Mike Gesicki', team: 'CLE' }, status), true)
})

test('an Out Cleveland linebacker does not hide the active Minnesota receiver', () => {
  const jefferson = {
    teams: {
      CLE: { out: [{ name: 'Justin Jefferson', id: '4362257', position: 'LB', status: 'Out' }] },
      MIN: { out: [] },
    },
  }
  assert.equal(isOutPlayer({ name: 'Justin Jefferson', team: 'CLE' }, jefferson), true)
  assert.equal(isOutPlayer({ name: 'Justin Jefferson', id: '4362257' }, jefferson), true)
  assert.equal(isOutPlayer({ name: 'Justin Jefferson', team: 'MIN', id: '4360352' }, jefferson), false)
  assert.equal(isOutPlayer({ name: 'Justin Jefferson' }, jefferson), false)
  assert.equal(isOutPlayer({ name: 'Jayden Daniels', team: 'WSH' }, {
    teams: { WAS: { out: [{ name: 'Jayden Daniels', status: 'Out' }] } },
  }), true)
})
