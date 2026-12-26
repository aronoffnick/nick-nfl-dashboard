import assert from 'node:assert/strict'
import test from 'node:test'
import { marginTooltip, moneylineLean } from '../src/mlLean.js'
import { spreadEdgeTitle } from '../src/spreadValue.js'

const favorite = {
  away: { abbr: 'LAR' },
  home: { abbr: 'SEA' },
  winner: { abbr: 'SEA' },
  margin: 3.1,
  pWin: 0.62,
  pickType: 'pick',
}

const dog = {
  away: { abbr: 'NYJ' },
  home: { abbr: 'BUF' },
  winner: { abbr: 'NYJ' },
  margin: 1.5,
  pWin: 0.48,
  pickType: 'pick',
}

test('favorite ML lean stays off when the moneyline EV is negative', () => {
  const lean = moneylineLean(favorite, null, -6.5, {
    games: { 'LAR-SEA': { moneyline: { SEA: { price: -280 } } } },
  }, null)
  assert.equal(lean.show, false)
})

test('favorite ML lean shows only with positive moneyline EV', () => {
  const game = { ...favorite, pWin: 0.78 }
  const lean = moneylineLean(game, null, -6.5, {
    games: { 'LAR-SEA': { moneyline: { SEA: { price: -280 } } } },
  }, null)
  assert.equal(lean.show, true)
  assert.match(lean.reason, /projects win by 3.1 vs -6.5 spread/)
})

test('underdog ML lean when model win prob beats implied odds', () => {
  const lean = moneylineLean(dog, null, -3.5, {
    games: { 'NYJ-BUF': { moneyline: { NYJ: { price: 150 } } } },
  }, null)
  assert.equal(lean.show, true)
  assert.equal(lean.reason, 'ML edge vs implied odds')
})

test('slight underdog without a moneyline does not flag ML', () => {
  const lean = moneylineLean(dog, null, -3.5, { games: {} }, null)
  assert.equal(lean.show, false)
})

test('ML badge stays off when the favorite covers the spread', () => {
  const game = { ...favorite, margin: 8.5, pWin: 0.74 }
  const lean = moneylineLean(game, null, -3.5, {
    games: { 'LAR-SEA': { moneyline: { SEA: { price: -180 } } } },
  }, null)
  assert.equal(lean.show, false)
})

test('ML badge stays off for a toss-up, missing spread, or underdog without ML edge', () => {
  assert.equal(moneylineLean({ ...favorite, pickType: 'no-pick', margin: 0.2 }, null, -6.5, null, null).show, false)
  assert.equal(moneylineLean(favorite, null, null, null, null).show, false)
  const chalkDog = { ...dog, pWin: 0.34 }
  const lean = moneylineLean(chalkDog, null, -3.5, {
    games: { 'NYJ-BUF': { moneyline: { NYJ: { price: 150 } } } },
  }, null)
  assert.equal(lean.show, false)
})
