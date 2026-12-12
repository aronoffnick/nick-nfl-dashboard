import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { availabilityBook } from '../src/availability.js'
import { parseMatchupHash } from '../src/props/matchupTabs.js'
import {
  aggregateWeekTouchdowns,
  dedupeTouchdowns,
  filterWeekTouchdowns,
  isWeekTouchdownsHash,
  picksFromTouchdownGame,
  sortTouchdowns,
} from '../src/props/weekTouchdowns.js'

function board() {
  return {
    games: [{
      key: 'SF@NYG',
      sides: [
        {
          offense: 'SF',
          defense: 'NYG',
          rows: [{
            position: 'WR',
            confident: { player: 'Ace', team: 'SF', position: 'WR', role: 'WR1', prop: 'Anytime TD', modelProb: 0.42, price: '+150', book: 'DraftKings', reason: 'Usage' },
            relativelySafe: { player: 'Bea', team: 'SF', position: 'WR', role: 'WR2', prop: 'Anytime TD', modelProb: 0.28, status: 'Out' },
            upside: [
              { player: 'Ace', team: 'SF', position: 'WR', role: 'WR1', prop: '2+ TDs', modelProb: 0.16, price: '+600', book: 'FanDuel' },
              { player: 'Cee', team: 'SF', position: 'QB', role: 'QB2', prop: 'Anytime TD', modelProb: 0.61 },
              { player: 'Ira', team: 'SF', position: 'WR', role: 'WR3', prop: 'Anytime TD', modelProb: 0.4, status: 'Inactive' },
              { player: 'Deb', team: 'SF', position: 'WR', role: 'WR3', prop: 'Anytime TD', modelProb: 0.4, status: 'Doubtful' },
              { player: 'Ivy', team: 'SF', position: 'TE', role: 'TE2', prop: 'Anytime TD', modelProb: 0.4, status: 'IR' },
            ],
          }, {
            position: 'RB',
            confident: { player: 'Dee', team: 'SF', position: 'RB', role: 'RB1', prop: 'Anytime TD', modelProb: 0.55, price: '-110', book: 'BetMGM' },
            relativelySafe: null,
            upside: [],
          }],
        },
        {
          offense: 'NYG',
          defense: 'SF',
          rows: [{
            position: 'TE',
            confident: { player: 'Eve', team: 'NYG', position: 'TE', role: 'TE1', prop: 'Anytime TD', modelProb: 0.31, status: 'Questionable' },
            relativelySafe: { player: 'Dee', team: 'NYG', position: 'RB', role: 'RB1', prop: 'Anytime TD', modelProb: 0.2 },
            upside: [],
          }],
        },
      ],
    }],
  }
}

const matchup = {
  id: '401',
  date: '2026-12-06T18:00:00Z',
  away: { abbr: 'SF' },
  home: { abbr: 'NYG' },
}

test('week touchdowns rank by probability, one row per player, outs and backup QBs off', () => {
  const book = availabilityBook({ status: { teams: { SF: { out: [{ name: 'Fay', team: 'SF' }] } } } })
  const file = board()
  file.games[0].sides[0].rows[0].upside.push({
    player: 'Fay', team: 'SF', position: 'WR', role: 'WR3', prop: 'Anytime TD', modelProb: 0.7, status: null,
  })
  const rows = aggregateWeekTouchdowns({ file, matchups: [matchup], book })
  assert.deepEqual(rows.map(row => [row.player, row.team, row.prop, row.modelProb]), [
    ['Dee', 'SF', 'Anytime TD', 0.55],
    ['Ace', 'SF', 'Anytime TD', 0.42],
    ['Eve', 'NYG', 'Anytime TD', 0.31],
    ['Dee', 'NYG', 'Anytime TD', 0.2],
  ])
  assert.equal(rows.some(row => ['Bea', 'Cee', 'Fay', 'Ira', 'Deb', 'Ivy'].includes(row.player)), false)
  assert.equal(rows[0].gameId, '401')
  assert.equal(rows[0].away, 'SF')
  assert.equal(rows[0].kickoff, matchup.date)
  assert.equal(rows.find(row => row.player === 'Eve').status, 'Questionable')
  const niners = filterWeekTouchdowns(rows, { team: 'SF' })
  assert.deepEqual(niners.map(row => row.player), ['Dee', 'Ace'])
})

test('dedupe keeps the higher probability when the same player has two props', () => {
  const rows = sortTouchdowns(dedupeTouchdowns(picksFromTouchdownGame({
    sides: [{
      offense: 'KC',
      defense: 'LAR',
      rows: [{
        position: 'RB',
        confident: { player: 'Walker', team: 'KC', position: 'RB', prop: 'Anytime TD', modelProb: 0.64, price: '-120', book: 'theScore Bet' },
        upside: [{ player: 'Walker', team: 'KC', position: 'RB', prop: '2+ TDs', modelProb: 0.31 }],
      }],
    }],
  })))
  assert.equal(rows.length, 1)
  assert.equal(rows[0].prop, 'Anytime TD')
  assert.equal(rows[0].modelProb, 0.64)
  assert.equal(rows[0].slot, 'Confident')
})

test('the week touchdowns hash is not the in-game touchdowns hash', () => {
  assert.equal(isWeekTouchdownsHash('#week-touchdowns'), true)
  assert.equal(isWeekTouchdownsHash('#touchdowns'), false)
  assert.equal(isWeekTouchdownsHash('#bets/touchdowns'), false)
  assert.deepEqual(parseMatchupHash('#touchdowns'), { tab: 'bets', view: 'touchdowns', game: null })
  assert.deepEqual(parseMatchupHash('#bets/touchdowns'), { tab: 'bets', view: 'touchdowns', game: null })
  const source = readFileSync(new URL('../src/props/WeeklyTouchdowns.jsx', import.meta.url), 'utf8')
  const logic = readFileSync(new URL('../src/props/weekTouchdowns.js', import.meta.url), 'utf8')
  assert.match(source, /aria-label="Week Touchdowns"/)
  assert.match(source, /aggregateWeekTouchdowns/)
  assert.match(logic, /stripTouchdownGame/)
  assert.match(logic, /applyCoverage/)
  assert.equal(/private-picks|breakouts-board|breakoutsBoard|shrink_prob_to_market/.test(source + logic), false)
})
