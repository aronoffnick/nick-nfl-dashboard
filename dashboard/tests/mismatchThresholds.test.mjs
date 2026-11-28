import assert from 'node:assert/strict'
import test from 'node:test'
import {
  FALLBACK_BIG_EDGE,
  FALLBACK_MIN_EDGE,
  FALLBACK_MIN_RATIO,
  mismatchRuleText,
  mismatchTuningNote,
  resolveThresholds,
} from '../src/props/mismatchThresholds.js'
import { MISMATCH_BIG_EDGE, MISMATCH_MIN_EDGE, MISMATCH_MIN_RATIO, classifyMismatch } from '../src/props/tdScorers.js'

test('missing thresholds fall back to 5 points, 1.25×, and 10 points', () => {
  assert.equal(FALLBACK_MIN_EDGE, 0.05)
  assert.equal(FALLBACK_MIN_RATIO, 1.25)
  assert.equal(FALLBACK_BIG_EDGE, 0.1)
  assert.equal(MISMATCH_MIN_EDGE, 0.05)
  assert.equal(MISMATCH_MIN_RATIO, 1.25)
  assert.equal(MISMATCH_BIG_EDGE, 0.1)
  for (const source of [null, {}, { minEdge: null, minRatio: 'no', bigEdge: 0 }]) {
    const resolved = resolveThresholds(source)
    assert.equal(resolved.minEdge, 0.05)
    assert.equal(resolved.minRatio, 1.25)
    assert.equal(resolved.bigEdge, 0.1)
    assert.equal(resolved.tunedWeek, null)
  }
  assert.equal(mismatchRuleText(resolveThresholds(null)), '+5 pts and 1.25×')
  assert.match(mismatchTuningNote(resolveThresholds(null)), /Not tuned yet/)
})

test('the saved file keeps today\'s cutoffs, so classification is unchanged', () => {
  const saved = resolveThresholds()
  assert.equal(saved.minEdge, 0.05)
  assert.equal(saved.minRatio, 1.25)
  assert.equal(saved.bigEdge, 0.1)
  assert.equal(classifyMismatch(0.55, -110, -110), null)
  const big = classifyMismatch(0.3, 400)
  assert.equal(big.big, true)
  assert.equal(big.likely, false)
  const both = classifyMismatch(0.7, 150)
  assert.equal(both.likely, true)
  assert.ok(both.edge >= 0.05)
  assert.ok(both.ratio >= 1.25)
  assert.equal(classifyMismatch(0.25, 350), null)
})

test('an explicit override is what the classifier uses', () => {
  const loose = classifyMismatch(0.5, 200, null, { minEdge: 0.05, minRatio: 1.25, bigEdge: 0.5 })
  assert.equal(loose.big, false)
  assert.equal(classifyMismatch(0.5, 200).big, true)
  const raised = classifyMismatch(0.57, -110, -110, { minEdge: 0.2, minRatio: 1.25, bigEdge: 0.3 })
  assert.equal(raised, null)
})
