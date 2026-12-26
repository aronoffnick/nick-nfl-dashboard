import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { closingHomeLine, formatSpread, spreadText } from '../src/spreadDisplay.js'

const game = (overrides = {}) => ({
  id: '1',
  away: { abbr: 'SEA' },
  home: { abbr: 'BUF' },
  started: false,
  final: null,
  ...overrides,
})

test('compact spread labels favorite, pick and missing line', () => {
  const row = game()
  assert.equal(formatSpread(row, -3.5), 'BUF -3.5')
  assert.equal(formatSpread(row, 3), 'SEA -3')
  assert.equal(formatSpread(row, 0), 'PK')
  assert.equal(formatSpread(row, null), '—')
})

test('started games keep the locked closing spread', () => {
  const odds = {
    games: {
      'SEA-BUF': {
        spread: { homeLine: -7 },
        closingSpread: { homeLine: -3.5, awayLine: 3.5, locked: true },
      },
    },
  }
  assert.equal(closingHomeLine(game({ started: true }), odds, null), -3.5)
  assert.equal(spreadText(game({ started: true, final: { away: { points: 17 }, home: { points: 20 } } }), odds, null), 'BUF -3.5')
})

test('board odds fill a missing team-odds spread', () => {
  const board = { games: [{ id: '1', away: 'SEA', home: 'BUF', odds: { spread: { homeLine: 2.5 } } }] }
  assert.equal(spreadText(game(), { games: {} }, board), 'SEA -2.5')
})

test('completed weeks keep a locked closing spread on every game', () => {
  for (const week of [1, 12, 15]) {
    const file = JSON.parse(readFileSync(new URL(`../src/data/team-odds-wk${week}.json`, import.meta.url), 'utf8'))
    const games = Object.values(file.games || {})
    assert.ok(games.length > 0, `week ${week} has games`)
    for (const game of games) {
      assert.equal(game.spread?.homeLine != null, true)
      assert.equal(game.closingSpread?.locked, true)
      assert.equal(game.closingSpread.homeLine, game.spread.homeLine)
    }
  }
})

test('the matchups table places Spread, Winner / Margin, Highest Value, then Explore', () => {
  const app = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8')
  assert.match(app, /Home rush O[\s\S]*spread-cell[\s\S]*Winner \/ Margin[\s\S]*Highest Value[\s\S]*Explore/)
  assert.match(app, /spreadText\(row, oddsFile\.data, boardFile\.data\)/)
  assert.match(app, /spread-legend/)
  assert.match(app, /value-angle-cell \$\{valueClass\}/)
  assert.match(app, /margin-cell \$\{pickClass\}/)
  assert.doesNotMatch(app, /ml-pill/)
  assert.doesNotMatch(app, /margin-cell \$\{edgeClass\}/)
})
