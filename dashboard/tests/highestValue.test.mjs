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

test('favorite ML lean is highest value when the spread is steep', () => {
  const game = { ...sea, margin: 3.1, pWin: 0.62, awayPoints: 21, homePoints: 24.1 }
  const best = highestValue(game, null, -6.5, {
    games: { 'LAR-SEA': { spread: { homeLine: -6.5 }, moneyline: { SEA: { price: -280 }, LAR: { price: 230 } }, total: { line: 45.5 } } },
  }, null)
  assert.equal(best.kind, 'ml')
  assert.equal(best.label, 'SEA ML')
  assert.match(best.title, /ML lean: projects win by 3.1 vs -6.5 spread/)
})

test('underdog ML value is selected when win prob beats implied odds', () => {
  const game = {
    id: '2',
    away: { abbr: 'NYJ' },
    home: { abbr: 'BUF' },
    winner: { abbr: 'NYJ' },
    margin: 0.5,
    pWin: 0.48,
    awayPoints: 22.4,
    homePoints: 21.9,
    pickType: 'pick',
  }
  const best = highestValue(game, null, -1, {
    games: { 'NYJ-BUF': { spread: { homeLine: -1 }, moneyline: { NYJ: { price: 150 }, BUF: { price: -170 } }, total: { line: 44.5 } } },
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
  assert.equal(highestValueTier(1.5), 'neutral')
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
