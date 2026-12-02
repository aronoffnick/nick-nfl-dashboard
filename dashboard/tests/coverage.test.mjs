import assert from 'node:assert/strict'
import test from 'node:test'
import coverage from '../src/data/coverage-wk12.json' with { type: 'json' }
import coverage13 from '../src/data/coverage-wk13.json' with { type: 'json' }

test('Packers coverage mix recovered from the Week 12 projections matches the chart', () => {
  const mix = coverage.games['GB-LAR'].offenses.LAR.mix
  const pct = key => Math.round(mix[key] * 100)
  assert.deepEqual(coverage.coverages.map(row => pct(row.key)), [5, 10, 1, 22, 25, 27, 10])
  const stafford = coverage.games['GB-LAR'].offenses.LAR.players.find(player => player.name === 'Matthew Stafford')
  assert.equal(stafford.proj, 15.01)
  assert.equal(stafford.pos, 'QB')
  const skill = coverage.games['GB-LAR'].offenses.LAR.players.filter(player => player.pos !== 'QB').reduce((sum, player) => sum + player.proj, 0)
  assert.ok(Math.abs(skill - 80.1) < 0.15)
})

test('week 13 coverage is marked stale and keeps the mix without player dots', () => {
  assert.equal(coverage13.stale, true)
  assert.match(coverage13.staleNote, /stale/)
  assert.match(coverage13.staleNote, /week 12/)
  const side = coverage13.games['KC-LAR'].offenses.KC
  assert.equal(side.mixNote, 'stale')
  assert.equal(side.players, undefined)
  assert.ok(side.mix.COVER_3 > 0)
})
