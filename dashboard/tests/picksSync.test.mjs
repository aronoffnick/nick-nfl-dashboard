import assert from 'node:assert/strict'
import test from 'node:test'
import { mergePicks, persistenceMode, samePicks, sanitizePicks } from '../api/picksCore.js'
import { pickFeedbackLine } from '../src/data/accuracyLines.js'
import { normalizePicks } from '../src/data/picksSync.js'

test('stored tracker rows become the file the pipeline reads', () => {
  const normalized = normalizePicks({
    board: {
      g1: { winnerAbbr: 'BUF', winnerId: '2', margin: 3, tie: false, source: 'board' },
    },
    props: {
      'g1:p1:rushYds': {
        week: '2026 Week 12', player: 'Alpha Back', position: 'RB', team: 'BUF',
        metric: 'Rush yards', line: 64.5, pick: 'Over', result: 'Pending',
      },
    },
    moneylines: {
      g2: { week: '2026 Week 12', team: 'MIA', matchup: 'MIA @ BUF', result: 'Loss', margin: 2.5 },
    },
  }, {
    season: 2026,
    week: 12,
    games: [{ id: 'g1', away: 'MIA', home: 'BUF', result: 'W' }],
  })
  const clean = sanitizePicks(normalized)
  assert.equal(clean.props[0].stat, 'rushYds')
  assert.equal(clean.props[0].side, 'Over')
  assert.equal(clean.props[0].week, 12)
  assert.equal(clean.board[0].away, 'MIA')
  assert.equal(clean.board[0].result, 'W')
  assert.equal(clean.moneylines[0].team, 'MIA')
  assert.equal(clean.moneylines[0].home, 'BUF')
  assert.equal(sanitizePicks({ props: [{ id: 'x', player: 'A', team: 'NOPE', position: 'RB', stat: 'rushYds', side: 'Over', line: 1, week: 12 }] }).props.length, 0)
})

test('a later sync keeps picks from the other browser and skips an unchanged file', () => {
  const current = { season: 2026, props: [{ id: 'a', week: 12, player: 'Alpha Back', team: 'BUF', position: 'RB', stat: 'rushYds', line: 10, side: 'Over', result: 'Win' }], board: [], moneylines: [] }
  const incoming = sanitizePicks({ season: 2026, props: [{ id: 'b', week: 12, player: 'Beta Wide', team: 'MIA', position: 'WR', stat: 'recYds', metric: 'Receiving yards', line: 40, pick: 'Under', result: 'Loss' }] })
  const merged = mergePicks(current, incoming)
  assert.deepEqual(merged.props.map(item => item.id).sort(), ['a', 'b'])
  assert.equal(samePicks(merged, { ...merged, updatedAt: '2099-01-01T00:00:00Z' }), true)
  assert.equal(samePicks(current, merged), false)
  assert.equal(persistenceMode({}), 'browser-only')
  assert.equal(persistenceMode({ PICKS_GITHUB_TOKEN: 'present' }), 'github')
})

test('the accuracy note reads the one pick line and ignores a blank report', () => {
  assert.equal(pickFeedbackLine(null), '')
  assert.equal(pickFeedbackLine({ picks: { line: '  ' } }), '')
  assert.equal(pickFeedbackLine({ picks: { line: 'Pick feedback: 3 of 4 graded props hit (75%).' } }), 'Pick feedback: 3 of 4 graded props hit (75%).')
})
