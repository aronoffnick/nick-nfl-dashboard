import assert from 'node:assert/strict'
import test from 'node:test'
import rbRows from '../src/props/rb-starters-week12.json' with { type: 'json' }
import usageRows from '../src/props/rb-usage-week12.json' with { type: 'json' }
import wrRows from '../src/props/wr-starters-week12.json' with { type: 'json' }
import { bookFrom, findRb, findWr, injuryInfo, roleBook, roleDecision, rushWeight, sharedRbSignals, sharedWrSignals, tdWeight } from '../src/props/roleEligibility.js'

const week12 = bookFrom(rbRows, usageRows, wrRows, { matched: true, week: 12 })
const decide = (player, options = {}) => roleDecision(player, { ...options, book: options.book ?? week12 })
const rb = (name, book = week12) => findRb(name, book)
const wr = (name, team, book = week12) => findWr(name, team, book)

const gb = name => ({ name, position: 'RB', team: { name: 'Green Bay Packers' } })

test('Kaleb Johnson is out of RB receiving themes', () => {
  const decision = decide(gb('Kaleb Johnson'), { statKey: 'recYds' })
  assert.equal(decision.eligible, false)
  assert.match(decision.reason, /25%/)
  assert.equal(decide(gb('Kaleb Johnson'), { statKey: 'rec' }).eligible, false)
  assert.equal(decide(gb('Kaleb Johnson')).eligible, true)
})

test('MarShawn Lloyd is the eligible GB receiving back', () => {
  assert.equal(decide(gb('MarShawn Lloyd'), { statKey: 'recYds' }).eligible, true)
  assert.equal(decide(gb('Kaleb Johnson'), { statKey: 'recYds' }).eligible, false)
  assert.equal(rb('MarShawn Lloyd').targetShare, 0.37)
})

test('Josh Jacobs stays in and is flagged Questionable (Finger)', () => {
  const decision = decide(gb('Josh Jacobs'), { statKey: 'rushYds' })
  assert.equal(decision.eligible, true)
  assert.equal(decision.flag, 'Questionable (Finger)')
  assert.equal(decide(gb('Josh Jacobs'), { statKey: 'recYds' }).eligible, false)
})

test('Out and depth backs are excluded; Doubtful counts as out', () => {
  assert.equal(injuryInfo('Doubtful (Knee)').state, 'out')
  assert.equal(injuryInfo('Inactive').state, 'out')
  assert.equal(injuryInfo('Injured Reserve').state, 'out')
  const out = rbRows.find(row => /^Out\b/i.test(row.injury || ''))
  const depth = rbRows.find(row => /depth|minimal/i.test(row.primary || ''))
  assert.equal(decide({ name: out.name, position: 'RB' }).eligible, false)
  assert.equal(decide({ name: depth.name, position: 'RB' }).eligible, false)
  assert.match(decide({ name: depth.name, position: 'RB' }).reason, /minimal/i)
  assert.equal(decide({ name: 'Evan Hull', position: 'RB' }).eligible, false)
  assert.match(decide({ name: 'Evan Hull', position: 'RB' }).reason, /minimal/i)
  assert.equal(decide({ name: out.name, position: 'RB' }, { includeBackups: true }).eligible, false)
  const backup = decide({ name: 'Evan Hull', position: 'RB' }, { includeBackups: true })
  assert.equal(backup.eligible, true)
  assert.equal(backup.note, 'Backup')
})
test('a third-string or minimal back with a real shared role stays in', () => {
  const tucker = decide({ name: 'Sean Tucker', position: 'RB' }, { statKey: 'rushYds' })
  assert.equal(tucker.eligible, true)
  assert.equal(tucker.note, 'Shared role')
  assert.match(tucker.reason, /inside-5/)
  const allen = decide({ name: 'LeQuint Allen Jr.', position: 'RB' }, { statKey: 'recYds' })
  assert.equal(allen.eligible, true)
  assert.equal(allen.note, 'Shared role')
  assert.match(allen.reason, /target/)
  assert.equal(decide({ name: 'Evan Hull', position: 'RB' }, { statKey: 'rushYds' }).eligible, false)
  assert.equal(sharedRbSignals(rb('Evan Hull')).length, 0)
})
test('a receiver outside the top three can share a target role from his own logs', () => {
  const games = [1, 2, 3, 4].map(gameId => ({ gameId, targets: 4 }))
  const starter = { id: 's', name: 'Matthew Golden', position: 'WR', team: { name: 'Green Bay Packers' }, logs: games.map(game => ({ ...game, targets: 8 })) }
  const backup = { id: 'b', name: 'Not On Sheet', position: 'WR', team: { name: 'Green Bay Packers' }, logs: games }
  const teammates = [starter, backup]
  const shared = decide(backup, { teammates })
  assert.equal(shared.eligible, true)
  assert.equal(shared.note, 'Shared role')
  assert.match(shared.reason, /WR targets/)
  const quiet = { ...backup, logs: games.map(game => ({ ...game, targets: 1 })) }
  assert.equal(decide(quiet, { teammates: [starter, quiet] }).eligible, false)
  assert.equal(sharedWrSignals(backup, []).length, 0)
  const injured = { ...backup, unavailable: true }
  assert.equal(decide(injured, { teammates: [starter, injured] }).eligible, false)
  const stale = { ...backup, unavailable: false, stale: true }
  assert.equal(decide(stale, { teammates: [starter, stale] }).eligible, false)
})
test('carry share reads the season field and falls back to the recent field', () => {
  const season = decide({ name: 'Sean Tucker', position: 'RB' }, { statKey: 'rushYds' })
  assert.equal(season.carryShare, rb('Sean Tucker').seasonCarryShare)
  const recentOnly = {
    matched: true,
    week: 12,
    rbByName: new Map([['recent only', { name: 'Recent Only', team: 'GB', depth: 'RB1', primary: 'Workhorse', secondary: [], injury: '', recentCarryShare: 0.42, targetShare: 0.3, inside5Share: 0.1 }]]),
    wrByName: new Map(),
  }
  const decision = decide({ name: 'Recent Only', position: 'RB' }, { book: recentOnly })
  assert.equal(decision.eligible, true)
  assert.equal(decision.carryShare, 0.42)
})

test('rush and touchdown weights follow the documented clamps', () => {
  const jacobs = rb('Josh Jacobs')
  const kyren = rb('Kyren Williams')
  assert.equal(rushWeight(jacobs), 0.5)
  assert.equal(rushWeight(rb('MarShawn Lloyd')), 0.46)
  assert.ok(tdWeight(kyren) > tdWeight(jacobs))
  assert.equal(Number(tdWeight(kyren).toFixed(4)), 1.5625)
})

test('a WR must be WR1, WR2, or WR3 on his current team', () => {
  assert.equal(wr('Christian Watson', 'Green Bay Packers').rank, 'WR2')
  assert.equal(decide({ name: 'Matthew Golden', position: 'WR', team: { name: 'Green Bay Packers' } }).eligible, true)
  const missing = decide({ name: 'Puka Nacua', position: 'WR', team: { name: 'Los Angeles Rams' } })
  assert.equal(missing.eligible, false)
  assert.equal(missing.note, 'No role')
  assert.equal(decide({ name: 'Christian Watson', position: 'WR', team: { name: 'Los Angeles Rams' } }).eligible, false)
})

test('a week with no role file does not reuse another week or hide every receiver', () => {
  const decision = decide({ name: 'Puka Nacua', position: 'WR', team: { name: 'Los Angeles Rams' } }, { book: { matched: false, week: 13 } })
  assert.equal(decision.eligible, true)
  assert.equal(decision.note, 'No role sheet this week')
})

test('the default role book is the latest week on disk', () => {
  assert.equal(roleBook().week, 13)
  assert.equal(findRb('MarShawn Lloyd').targetShare, 0.34)
  assert.notEqual(findRb('MarShawn Lloyd').targetShare, rb('MarShawn Lloyd').targetShare)
})

test('suffixes do not block a sheet match, and quarterbacks are unchanged', () => {
  const suffixed = wrRows.find(row => /\b(jr|sr|ii|iii|iv)\b/i.test(row.name))
  const stripped = suffixed.name.replace(/\s+(Jr|Sr|II|III|IV)\.?$/i, '')
  assert.equal(decide({ name: stripped, position: 'WR', team: { name: suffixed.team } }).eligible, true)
  assert.equal(decide({ name: 'Jordan Love', position: 'QB', team: { name: 'Green Bay Packers' } }).eligible, true)
})
