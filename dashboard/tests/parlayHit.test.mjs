import assert from 'node:assert/strict'
import test from 'node:test'
import { correlatedHit } from '../src/props/parlayHit.js'

test('a correlation matrix that is not positive definite still factors after shrinkage', () => {
  const legs = [
    { id: 'a', p: 0.55 },
    { id: 'b', p: 0.45 },
    { id: 'c', p: 0.35 },
  ]
  // The raw matrix is not positive definite. Off-diagonals shrink until it factors,
  // matching pipeline/correlation.py _factor.
  const corr = { 'a|b': 0.95, 'a|c': 0.95, 'b|c': -0.95 }
  const hit = correlatedHit(legs, corr, 4000)
  assert.equal(typeof hit, 'number')
  assert.ok(hit > 0 && hit < Math.min(...legs.map(leg => leg.p)))
})

test('an empty correlation table stays the product of the leg probabilities', () => {
  const legs = [{ id: 'a', p: 0.5 }, { id: 'b', p: 0.4 }]
  assert.equal(correlatedHit(legs, {}), 0.2)
})
