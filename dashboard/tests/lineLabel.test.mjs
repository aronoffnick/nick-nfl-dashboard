import assert from 'node:assert/strict'
import test from 'node:test'
import { exactSnapshotPrice, isNearestLine, labeledPrice, nearestLineNote } from '../src/props/lineLabel.js'
import { propCandidates } from '../src/props/customParlay.js'

test('an exact price has no nearest-line label', () => {
  const leg = { price: -110, book: 'FanDuel', price_str: '-110 FanDuel', priced: true, line: 45.5 }
  assert.equal(isNearestLine(leg), false)
  assert.equal(nearestLineNote(leg), '')
  assert.equal(labeledPrice(leg), '-110 FanDuel')
  assert.equal(exactSnapshotPrice(leg), true)
})

test('a nearest line is labeled with the book line and the gap', () => {
  const leg = {
    price: -110,
    book: 'FanDuel',
    price_str: '-110 FanDuel',
    priced: true,
    line: 45.5,
    bookLine: 56.5,
    lineDiff: 11,
    priceSource: 'nearest-line',
  }
  assert.equal(nearestLineNote(leg), 'Nearest line 56.5 (model 45.5, +11)')
  assert.equal(labeledPrice(leg), '-110 FanDuel · Nearest line 56.5 (model 45.5, +11)')
  assert.equal(exactSnapshotPrice(leg), false)
  const already = { ...leg, price_str: '-110 FanDuel · nearest line 56.5 (model 45.5, +11)' }
  assert.equal(labeledPrice(already), already.price_str)
})

test('a carried source still counts as nearest when the book line was not copied', () => {
  const leg = { price: -110, book: 'FanDuel', price_str: '-110 FanDuel', priced: true, source: 'nearest-line', line: 45.5 }
  assert.equal(nearestLineNote(leg), 'Nearest line, not the model line')
  assert.equal(exactSnapshotPrice({ priced: true, line: 90.5 }), true)
  assert.equal(exactSnapshotPrice({ price: null, priced: false }), false)
})

test('prop candidates keep the nearest-line note beside the price', () => {
  const data = {
    version: 2,
    games: {
      'SF-LAR': {
        legs: [{
          id: 'mccaffrey',
          kind: 'prop',
          player: 'Christian McCaffrey',
          team: 'SF',
          pos: 'RB',
          market: 'Rush yds',
          side: 'Over',
          line: 45.5,
          p: 0.62,
          priced: true,
          price: -110,
          book: 'FanDuel',
          priceSource: 'nearest-line',
          bookLine: 56.5,
          lineDiff: 11,
        }],
      },
    },
  }
  const matchups = [{
    id: 'sf-lar',
    started: false,
    final: false,
    away: { abbr: 'SF', name: 'San Francisco' },
    home: { abbr: 'LAR', name: 'Los Angeles' },
  }]
  const [leg] = propCandidates(data, matchups)
  assert.equal(leg.price, -110)
  assert.equal(leg.lineNote, 'Nearest line 56.5 (model 45.5, +11)')
  assert.equal(leg.priced, true)
})
