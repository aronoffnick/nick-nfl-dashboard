import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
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
  const fromHistory = normalizePicks({
    board: { mnf: { week: 15, away: 'NE', home: 'KC', winnerAbbr: 'KC', margin: 9.7 } },
    props: { '401873139:2:rushYds': { weekNumber: 15, player: 'Test Back', team: 'KC', position: 'RB', stat: 'rushYds', line: 50.5, pick: 'Over', result: 'Pending' } },
    moneylines: {},
  }, {
    season: 2026,
    week: 16,
    games: [{
      id: 'mnf',
      week: 15,
      history: true,
      away: { abbr: 'NE', points: 23 },
      home: { abbr: 'KC', points: 20, playerBox: { players: [{ name: 'Test Back', rushYds: 61 }] } },
      final: { away: { points: 23 }, home: { points: 20 } },
    }, {
      id: '401873139',
      history: true,
      away: { abbr: 'NE', points: 23 },
      home: { abbr: 'KC', points: 20, playerBox: { players: [{ name: 'Test Back', rushYds: 61 }] } },
      final: { away: { points: 23 }, home: { points: 20 } },
    }],
    historyGames: [{
      id: '401873139',
      history: true,
      away: { abbr: 'NE', points: 23 },
      home: { abbr: 'KC', points: 20, playerBox: { players: [{ name: 'Test Back', rushYds: 61 }] } },
      final: { away: { points: 23 }, home: { points: 20 } },
    }],
  })
  assert.equal(fromHistory.board[0].result, 'L')
  assert.equal(fromHistory.props[0].result, 'Win')
  const objectProps = sanitizePicks({ props: { p1: { id: 'p1', week: 12, player: 'Alpha Back', team: 'BUF', position: 'RB', stat: 'rushYds', side: 'Over', line: 10 } } })
  assert.equal(objectProps.props.length, 1)
  assert.equal(clean.moneylines[0].team, 'MIA')
  assert.equal(clean.moneylines[0].home, 'BUF')
  assert.equal(sanitizePicks({ props: [{ id: 'x', player: 'A', team: 'NOPE', position: 'RB', stat: 'rushYds', side: 'Over', line: 1, week: 12 }] }).props.length, 0)
})

test('an unfinished game with prior-game points stays ungraded', () => {
  const pending = normalizePicks({
    board: { '401873155': { week: 16, away: 'NYG', home: 'DET', winnerAbbr: 'DET', margin: 6.8 } },
    props: {},
    moneylines: { '401873155': { week: 16, team: 'DET', away: 'NYG', home: 'DET', matchup: 'NYG @ DET', result: 'Pending' } },
  }, {
    season: 2026,
    week: 16,
    games: [{
      id: '401873155',
      started: false,
      status: 'Scheduled',
      away: { abbr: 'NYG', points: 21 },
      home: { abbr: 'DET', points: 27 },
    }],
  })
  assert.equal(pending.board[0].result, null)
  assert.equal(pending.moneylines[0].result, 'Pending')
  const live = normalizePicks({
    board: { '401873155': { week: 16, away: 'NYG', home: 'DET', winnerAbbr: 'DET', margin: 6.8 } },
    props: {},
    moneylines: { '401873155': { week: 16, team: 'DET', result: 'Pending' } },
  }, {
    season: 2026,
    week: 16,
    games: [{
      id: '401873155',
      started: true,
      status: 'In Progress',
      away: { abbr: 'NYG', points: 21 },
      home: { abbr: 'DET', points: 27 },
    }],
  })
  assert.equal(live.board[0].result, null)
  assert.equal(live.moneylines[0].result, 'Pending')
})

test('a blank stored board row adopts the incoming winner and result after kickoff', () => {
  const stored = {
    season: 2026,
    props: [],
    board: [{
      id: '401873123', season: 2026, week: 14, away: 'PIT', home: 'JAX',
      margin: 8.95, savedAt: '2026-12-15T00:09:46.260Z', kickoff: '2026-12-15T01:15:00.000Z',
    }],
    moneylines: [],
  }
  const incoming = {
    season: 2026,
    props: [],
    board: [{
      id: '401873123', season: 2026, week: 14, away: 'PIT', home: 'JAX',
      winnerAbbr: 'JAX', winnerId: '30', margin: 8.95, result: 'W',
      savedAt: '2026-12-15T00:09:46.260Z', kickoff: '2026-12-15T01:15:00.000Z',
    }],
    moneylines: [],
  }
  const merged = mergePicks(stored, incoming, { now: Date.parse('2026-12-16T00:00:00Z') })
  assert.equal(merged.board[0].winnerAbbr, 'JAX')
  assert.equal(merged.board[0].result, 'W')
})

test('a stored board row that already names a team is not overridden', () => {
  const stored = {
    season: 2026,
    props: [],
    board: [{
      id: '401873123', season: 2026, week: 14, away: 'PIT', home: 'JAX',
      winnerAbbr: 'PIT', winnerId: '23', margin: 8.95, kickoff: '2026-12-15T01:15:00.000Z',
    }],
    moneylines: [],
  }
  const incoming = {
    season: 2026,
    props: [],
    board: [{
      id: '401873123', season: 2026, week: 14, away: 'PIT', home: 'JAX',
      winnerAbbr: 'JAX', winnerId: '30', result: 'W', kickoff: '2026-12-15T01:15:00.000Z',
    }],
    moneylines: [],
  }
  const merged = mergePicks(stored, incoming, { now: Date.parse('2026-12-16T00:00:00Z') })
  assert.equal(merged.board[0].winnerAbbr, 'PIT')
  assert.equal(merged.board[0].result ?? null, null)
})

test('live-final props stay pending unless the history game id matches', () => {
  const storage = {
    board: {},
    props: { '401873139:2:rushYds': { weekNumber: 15, player: 'Test Back', team: 'KC', position: 'RB', stat: 'rushYds', line: 50.5, pick: 'Over', result: 'Pending' } },
    moneylines: {},
  }
  const liveFinal = {
    id: '401873139',
    final: { away: { points: 23 }, home: { points: 20 } },
    away: { abbr: 'NE', points: 17, playerBox: { players: [{ name: 'Test Back', rushYds: 12 }] } },
    home: { abbr: 'KC', points: 10, playerBox: { players: [{ name: 'Test Back', rushYds: 12 }] } },
  }
  const liveOnly = normalizePicks(storage, { season: 2026, week: 16, games: [liveFinal], historyGames: [] })
  assert.equal(liveOnly.props[0].result, 'Pending')
  const withHistory = normalizePicks(storage, {
    season: 2026,
    week: 16,
    games: [liveFinal],
    historyGames: [{
      id: '401873139',
      history: true,
      final: { away: { points: 23 }, home: { points: 20 } },
      away: { abbr: 'NE', points: 23 },
      home: { abbr: 'KC', points: 20, playerBox: { players: [{ name: 'Test Back', rushYds: 61 }] } },
    }],
  })
  assert.equal(withHistory.props[0].result, 'Win')
})

test('moneyline grading treats WAS and WSH as the same team', () => {
  const graded = normalizePicks({
    board: {},
    props: {},
    moneylines: { was: { week: 16, team: 'WAS', away: 'WSH', home: 'MIN', result: 'Pending' } },
  }, {
    season: 2026,
    week: 16,
    games: [{
      id: 'was',
      final: { away: { points: 17 }, home: { points: 10 } },
      away: { abbr: 'WSH' },
      home: { abbr: 'MIN' },
    }],
  })
  assert.equal(graded.moneylines[0].result, 'Win')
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

test('two browsers that disagree stop overwriting each other', async () => {
  const { incomingWins } = await import('../api/picksCore.js')
  const stored = { id: 'g1', winnerAbbr: 'SF', margin: 5, tie: false, savedAt: '2026-11-29T17:00:00.000Z' }
  const older = { id: 'g1', tie: true, margin: 0, savedAt: '2026-11-29T16:00:00.000Z' }
  const newer = { id: 'g1', tie: true, margin: 0, savedAt: '2026-11-29T18:00:00.000Z' }
  assert.equal(incomingWins(stored, older), false)
  assert.equal(incomingWins(stored, newer), true)
  assert.equal(incomingWins(stored, { id: 'g1', tie: true }), false)
  assert.equal(incomingWins(undefined, { id: 'g1' }), true)
  assert.equal(incomingWins({ id: 'p', result: 'Pending' }, { id: 'p', result: 'Win' }), true)
  assert.equal(incomingWins({ id: 'p', result: 'Win' }, { id: 'p', result: 'Pending' }), false)

  const current = { season: 2026, props: [], moneylines: [], board: [{ ...stored, season: 2026, week: 12 }] }
  const fromOther = sanitizePicks({ season: 2026, board: [{ ...older, week: 12 }] })
  assert.equal(samePicks(current, mergePicks(current, fromOther)), true)
  const later = sanitizePicks({ season: 2026, board: [{ ...newer, week: 12 }] })
  assert.equal(mergePicks(current, later).board[0].tie, true)
})

test('data-sync merge keeps a concurrent pick and applies the run grade', () => {
  const dataSync = {
    season: 2026,
    props: [],
    board: [
      { id: '401873155', season: 2026, week: 16, away: 'NYG', home: 'DET', winnerAbbr: 'DET', margin: 6.8, savedAt: '2026-12-28T14:27:58.824Z', kickoff: '2026-12-29T01:15:00.000Z' },
      { id: 'concurrent', season: 2026, week: 16, away: 'NYG', home: 'DET', winnerAbbr: 'NYG', margin: 3, savedAt: '2026-12-28T21:50:00.000Z', kickoff: '2026-12-29T01:15:00.000Z' },
    ],
    moneylines: [
      { id: '401873144', season: 2026, week: 16, away: 'CAR', home: 'PIT', team: 'PIT', result: 'Pending', kickoff: '2026-12-27T18:00:00.000Z' },
    ],
  }
  const run = {
    season: 2026,
    props: [],
    board: [
      { id: '401873155', season: 2026, week: 16, away: 'NYG', home: 'DET', winnerAbbr: 'DET', margin: 6.8, savedAt: '2026-12-28T14:27:58.824Z', kickoff: '2026-12-29T01:15:00.000Z' },
    ],
    moneylines: [
      { id: '401873144', season: 2026, week: 16, away: 'CAR', home: 'PIT', team: 'PIT', result: 'Loss', kickoff: '2026-12-27T18:00:00.000Z' },
    ],
  }
  const merged = mergePicks(dataSync, run, { now: Date.parse('2026-12-28T22:00:00Z') })
  assert.equal(merged.board.some(row => row.id === 'concurrent' && row.winnerAbbr === 'NYG'), true)
  assert.equal(merged.board.find(row => row.id === '401873155')?.result ?? null, null)
  assert.equal(merged.moneylines.find(row => row.id === '401873144')?.result, 'Loss')
})

test('a malformed data-sync picks file fails the merge instead of becoming empty', () => {
  const dir = mkdtempSync(join(tmpdir(), 'picks-merge-'))
  const current = join(dir, 'current.json')
  const incoming = join(dir, 'run.json')
  const out = join(dir, 'out.json')
  writeFileSync(current, '{not json')
  writeFileSync(incoming, JSON.stringify({ season: 2026, props: [], board: [], moneylines: [] }))
  const script = join(dirname(fileURLToPath(import.meta.url)), '../scripts/merge-data-sync-picks.mjs')
  const failed = spawnSync(process.execPath, [script, current, incoming, out], { encoding: 'utf8' })
  assert.notEqual(failed.status, 0)
  assert.match(failed.stderr, /could not be parsed/)
  assert.equal(readFileSync(current, 'utf8'), '{not json')
})

test('a browser posts each set of picks once, at most every ten minutes', async () => {
  const { syncDecision, syncFingerprint, MIN_SYNC_MS } = await import('../src/data/picksSync.js')
  const a = syncFingerprint({ season: 2026, board: [{ id: 'b' }, { id: 'a' }] })
  const same = syncFingerprint({ season: 2026, board: [{ id: 'a' }, { id: 'b' }] })
  const b = syncFingerprint({ season: 2026, board: [{ id: 'a', margin: 1 }] })
  assert.equal(a, same)
  const now = Date.parse('2026-11-29T20:00:00Z')
  assert.equal(syncDecision(a, null, now), 'now')
  assert.equal(syncDecision(a, { fingerprint: a, at: now - 1000 }, now), 'skip')
  assert.equal(syncDecision(b, { fingerprint: a, at: now - 60_000 }, now), MIN_SYNC_MS - 60_000)
  assert.equal(syncDecision(b, { fingerprint: a, at: now - MIN_SYNC_MS - 1 }, now), 'now')
})
