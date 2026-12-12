import assert from 'node:assert/strict'
import test from 'node:test'
import { BET_VIEWS, findMatchup, formatMatchupHash, gameSlug, isSharedMatchupHash, parseMatchupHash, sundayMatchups } from '../src/props/matchupTabs.js'

const none = { game: null }

test('the dialog opens on Bets, and Stats opens on Scatter Plot', () => {
  assert.deepEqual(BET_VIEWS, ['parlays', 'projections', 'touchdowns', 'flyers'])
  assert.deepEqual(parseMatchupHash(''), { tab: 'bets', view: 'parlays', ...none })
  assert.deepEqual(parseMatchupHash('#stats'), { tab: 'stats', view: 'scatter', ...none })
})

test('old tab names land on the Stats sub tabs', () => {
  assert.deepEqual(parseMatchupHash('#scatter'), { tab: 'stats', view: 'scatter', ...none })
  assert.deepEqual(parseMatchupHash('#history'), { tab: 'stats', view: 'history', ...none })
  assert.deepEqual(parseMatchupHash('#recent-opponents'), { tab: 'stats', view: 'history', ...none })
  assert.deepEqual(parseMatchupHash('#stocks'), { tab: 'stats', view: 'stocks', ...none })
  assert.deepEqual(parseMatchupHash('#stat-metrics'), { tab: 'stats', view: 'stocks', ...none })
  assert.deepEqual(parseMatchupHash('#coverage'), { tab: 'stats', view: 'coverage', ...none })
  assert.deepEqual(parseMatchupHash('#stats/coverage'), { tab: 'stats', view: 'coverage', ...none })
  assert.equal(formatMatchupHash('stats', 'history'), '#stats/history')
  assert.equal(formatMatchupHash('stats', 'coverage'), '#stats/coverage')
})

test('bet views stay under Bets', () => {
  assert.deepEqual(parseMatchupHash('#bets/flyers'), { tab: 'bets', view: 'flyers', ...none })
  assert.notDeepEqual(parseMatchupHash('#flyers'), { tab: 'bets', view: 'flyers', ...none })
  assert.deepEqual(parseMatchupHash('#flyers-weekly'), { tab: 'bets', view: 'flyers', ...none })
  assert.deepEqual(parseMatchupHash('#bets/generator'), { tab: 'bets', view: 'parlays', ...none })
  assert.deepEqual(parseMatchupHash('#generator'), { tab: 'bets', view: 'parlays', ...none })
  assert.deepEqual(parseMatchupHash('#bets'), { tab: 'bets', view: 'parlays', ...none })
  assert.deepEqual(parseMatchupHash('#bets/script'), { tab: 'bets', view: 'parlays', ...none })
  assert.deepEqual(parseMatchupHash('#game-script'), { tab: 'bets', view: 'parlays', ...none })
  assert.deepEqual(parseMatchupHash('#script'), { tab: 'bets', view: 'parlays', ...none })
  assert.deepEqual(parseMatchupHash('#touchdowns'), { tab: 'bets', view: 'touchdowns', ...none })
  assert.deepEqual(parseMatchupHash('#breakout'), { tab: 'bets', view: 'parlays', ...none })
  assert.deepEqual(parseMatchupHash('#bets/breakout'), { tab: 'bets', view: 'parlays', ...none })
})

test('a shared parlay link keeps the game and the tab', () => {
  assert.deepEqual(parseMatchupHash('#bets/parlays?game=ten-det'), { tab: 'bets', view: 'parlays', game: 'TEN-DET' })
  assert.deepEqual(parseMatchupHash('#bets/touchdowns?game=WAS@DET'), { tab: 'bets', view: 'touchdowns', game: 'WSH-DET' })
  assert.deepEqual(parseMatchupHash('#matchup/TEN-DET/parlays'), { tab: 'bets', view: 'parlays', game: 'TEN-DET' })
  assert.deepEqual(parseMatchupHash('#matchup/TEN-DET/scatter'), { tab: 'stats', view: 'scatter', game: 'TEN-DET' })
  assert.equal(formatMatchupHash('bets', 'parlays', 'TEN-DET'), '#bets/parlays?game=TEN-DET')
  assert.equal(formatMatchupHash('bets', 'parlays'), '#bets/parlays')
  assert.equal(isSharedMatchupHash('#bets/parlays'), true)
  assert.equal(isSharedMatchupHash('#flyers'), false)
  assert.equal(isSharedMatchupHash(''), false)
  const games = [
    { id: 'sun', away: { abbr: 'TEN' }, home: { abbr: 'DET' }, date: '2026-12-13T18:00:00Z' },
    { id: 'thu', away: { abbr: 'WAS' }, home: { abbr: 'DET' }, date: '2026-12-11T01:15:00Z' },
  ]
  assert.equal(gameSlug('WAS', 'DET'), 'WSH-DET')
  assert.equal(findMatchup(games, 'TEN-DET').id, 'sun')
  assert.deepEqual(sundayMatchups(games).map(game => game.id), ['sun'])
})
