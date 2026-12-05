import assert from 'node:assert/strict'
import test from 'node:test'
import { gradeRow, resultLabel, summarize, wilson90 } from '../src/props/flyersGrade.js'

const row = (market, extra = {}) => ({
  id: 'r',
  market,
  threshold: extra.threshold ?? 100,
  lineType: extra.lineType || 'plus',
  pushAt: extra.pushAt ?? null,
  price: extra.price ?? 450,
  priced: extra.priced !== false,
  kickoffUtc: '2026-12-11T01:15:00Z',
  priceAsOf: extra.priceAsOf || '2026-12-10T18:00:00Z',
  score: extra.score ?? 55,
  inTop10AtFreeze: extra.inTop10AtFreeze ?? false,
  tierGrade: extra.tierGrade || 'B',
  impBook: 0.18,
  fairP: 0.2,
})

test('hits, misses, voids, pushes, and passing touchdowns', () => {
  const played = { final: true, played: true, snaps: 40, rushTD: 1, recTD: 0, passTD: 2, rushYds: 100, recYds: 112, rec: 8, passYds: 300 }
  assert.equal(gradeRow(row('atd'), played).result, 'hit')
  assert.equal(gradeRow(row('atd'), { ...played, rushTD: 0, recTD: 0, passTD: 3 }).result, 'miss')
  assert.equal(gradeRow(row('td2'), { ...played, rushTD: 1, recTD: 1 }).result, 'hit')
  assert.equal(gradeRow(row('recYds', { threshold: 100 }), played).result, 'hit')
  assert.equal(gradeRow(row('recYds', { threshold: 100 }), { ...played, recYds: 100 }).result, 'hit')
  assert.equal(gradeRow(row('rushYds', { threshold: 100, lineType: 'over', pushAt: 100 }), { ...played, rushYds: 100 }).result, 'void')
  assert.equal(gradeRow(row('rushYds', { threshold: 100, lineType: 'over', pushAt: 100 }), { ...played, rushYds: 100 }).voidReason, 'push')
  assert.equal(gradeRow(row('atd'), { final: true, played: false, snaps: 0, rushTD: 0, recTD: 0 }).voidReason, 'did not play')
  assert.equal(gradeRow(row('atd'), { final: true, inactive: true, played: false }).voidReason, 'inactive')
  assert.equal(gradeRow(row('atd'), { final: true, postponed: true }).voidReason, 'postponed')
  assert.equal(gradeRow(row('atd'), { final: false, played: true }).result, 'pending')
  const hurt = gradeRow(row('recYds', { threshold: 100 }), { final: true, played: true, snaps: 1, recYds: 4 })
  assert.equal(hurt.result, 'miss')
  const late = gradeRow(row('atd', { priceAsOf: '2026-12-11T02:00:00Z' }), played)
  assert.equal(late.graded, false)
  assert.equal(gradeRow(row('atd', { priced: false }), played).graded, false)
})

test('units, ROI, Wilson, and the small-sample display rules', () => {
  const hit = { result: 'hit', units: 4.5, price: 450, impBook: 0.2, fairP: 0.22 }
  assert.equal(gradeRow(row('atd', { price: 450 }), { final: true, played: true, snaps: 10, rushTD: 1, recTD: 0 }).units, 4.5)
  assert.equal(gradeRow(row('atd'), { final: true, played: true, snaps: 10, rushTD: 0, recTD: 0 }).units, -1)
  const few = summarize([hit, { result: 'miss', units: -1, impBook: 0.2, fairP: 0.22 }])
  assert.equal(few.countsOnly, true)
  assert.equal(few.hitRate, null)
  assert.equal(few.settled, 2)
  const band = wilson90(15, 30)
  assert.ok(band[0] < 0.5 && band[1] > 0.5)
  const rows = Array.from({ length: 12 }, (_, index) => ({ result: index < 6 ? 'hit' : 'miss', units: index < 6 ? 2 : -1, impBook: 0.25, fairP: 0.3 }))
  const summary = summarize(rows)
  assert.equal(summary.smallSample, true)
  assert.equal(summary.hitRate, 0.5)
  assert.equal(summary.units, 6)
  assert.ok(Math.abs(summary.roi - 0.5) < 0.001)
  assert.equal(resultLabel({ result: 'void', voidReason: 'did not play' }), 'Void: did not play')
  assert.equal(resultLabel({ result: 'hit', actual: { recYds: 112 } }), 'Hit: recYds 112')
  assert.equal(summarize([]).hitRate, null)
})
