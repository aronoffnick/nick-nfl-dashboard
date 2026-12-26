import assert from 'node:assert/strict'
import test from 'node:test'
import { highestValue, highestValueClass, highestValueTier } from '../src/highestValue.js'

const sea = {
  id: '1',
  away: { abbr: 'LAR' },
  home: { abbr: 'SEA' },
  winner: { abbr: 'SEA' },
  margin: 6.5,
  pWin: 0.70,
  awayPoints: 20,
  homePoints: 26.5,
  pickType: 'pick',
}

test('spread value wins when the projection beats the market spread', () => {
  const best = highestValue(sea, null, -3.5, {
    games: { 'LAR-SEA': { spread: { homeLine: -3.5 }, moneyline: { SEA: { price: -180 }, LAR: { price: 155 } }, total: { line: 46.5 } } },
  }, null)
  assert.equal(best.kind, 'spread')
  assert.equal(best.label, 'SEA -3.5')
  assert.match(best.title, /Spread edge \+3\.0 pts/)
})

test('negative-EV favorite ML is never a Highest Value pill', () => {
  const game = {
    id: 'bal',
    away: { abbr: 'CLE' },
    home: { abbr: 'BAL' },
    winner: { abbr: 'BAL' },
    margin: 1.4,
    pWin: 0.544,
    awayPoints: 22.2,
    homePoints: 22.3,
    pickType: 'pick',
  }
  const best = highestValue(game, null, -3, {
    games: { 'CLE-BAL': { spread: { homeLine: -3 }, moneyline: { BAL: { price: -160 }, CLE: { price: 140 } }, total: { line: 44.5 } } },
  }, null)
  assert.notEqual(best.label, 'BAL ML')
  assert.equal(best.kind, 'spread')
  assert.equal(best.label, 'CLE +3')
  assert.equal(highestValueClass(best.edge), 'value-moderate')
})

test('positive-EV favorite ML can still be highest value when the spread is steep', () => {
  const game = { ...sea, margin: 5.2, pWin: 0.86, awayPoints: 21, homePoints: 24.1 }
  const best = highestValue(game, null, -6.5, {
    games: { 'LAR-SEA': { spread: { homeLine: -6.5 }, moneyline: { SEA: { price: -150 }, LAR: { price: 130 } }, total: { line: 45.2 } } },
  }, null)
  assert.equal(best.kind, 'ml')
  assert.equal(best.label, 'SEA ML')
  assert.match(best.title, /ML lean: EV/)
})

test('underdog ML value is selected when win prob beats implied odds', () => {
  const game = {
    id: '2',
    away: { abbr: 'NYJ' },
    home: { abbr: 'BUF' },
    winner: { abbr: 'NYJ' },
    margin: 0.5,
    pWin: 0.54,
    awayPoints: 22.2,
    homePoints: 22.3,
    pickType: 'pick',
  }
  const best = highestValue(game, null, -0.5, {
    games: { 'NYJ-BUF': { spread: { homeLine: -0.5 }, moneyline: { NYJ: { price: 150 }, BUF: { price: -170 } }, total: { line: 44.5 } } },
  }, null)
  assert.equal(best.kind, 'ml')
  assert.equal(best.label, 'NYJ ML')
})

test('over/under value is selected from projected total vs market', () => {
  const game = { ...sea, margin: 3.6, awayPoints: 24, homePoints: 27.6 }
  const best = highestValue(game, null, -3.5, {
    games: { 'LAR-SEA': { spread: { homeLine: -3.5 }, moneyline: { SEA: { price: -180 }, LAR: { price: 155 } }, total: { line: 43.5 } } },
  }, null)
  assert.equal(best.kind, 'total')
  assert.equal(best.label, 'Over 43.5')
  assert.match(best.title, /Over edge \+8\.1 pts vs 43.5/)
})

test('Highest Value shading tiers follow edge strength', () => {
  assert.equal(highestValueTier(1.4), 'neutral')
  assert.equal(highestValueTier(1.5), 'moderate')
  assert.equal(highestValueTier(2.0), 'moderate')
  assert.equal(highestValueClass(2.0), 'value-moderate')
  assert.equal(highestValueTier(3.5), 'solid')
  assert.equal(highestValueClass(4.0), 'value-solid')
  assert.equal(highestValueTier(5.5), 'strong')
  assert.equal(highestValueClass(8.1), 'value-strong')
  assert.equal(highestValueClass(null), '')
})

test('no-edge games show a dash', () => {
  const game = { ...sea, margin: 3.6, pWin: 0.61, awayPoints: 22, homePoints: 25.6 }
  const best = highestValue(game, null, -3.5, {
    games: { 'LAR-SEA': { spread: { homeLine: -3.5 }, moneyline: { SEA: { price: -180 }, LAR: { price: 155 } }, total: { line: 47.5 } } },
  }, null)
  assert.equal(best.label, '—')
  assert.equal(best.kind, null)
})
