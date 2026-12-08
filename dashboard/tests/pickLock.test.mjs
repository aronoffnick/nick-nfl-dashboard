import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { choosePick, mergePicks, sanitizePicks } from '../api/picksCore.js'
import { nextSavedSnapshot } from '../src/boardModel.js'
import { countRecord, lockedWeekRows, overlayLockedEntries } from '../src/data/lockedWeek.js'
import { alignPicks, loadPickContext } from '../src/pickAlignment.js'

const read = name => JSON.parse(readFileSync(new URL(`../src/data/${name}`, import.meta.url)))
const KICK = '2026-12-06T18:00:00Z'
const AFTER = Date.parse('2026-12-06T23:15:00Z')
const BEFORE = Date.parse('2026-12-06T17:00:00Z')

test('a later savedAt still wins before kickoff, and a first settlement still lands', () => {
  const stored = { id: 'g1', winnerAbbr: 'SF', margin: 5, tie: false, result: 'Pending', savedAt: '2026-12-06T16:00:00.000Z' }
  const newer = { id: 'g1', winnerAbbr: 'NYG', margin: 1, tie: false, savedAt: '2026-12-06T17:00:00.000Z' }
  assert.equal(choosePick(stored, newer, KICK, BEFORE).winnerAbbr, 'NYG')
  const settled = choosePick(stored, { ...stored, result: 'W' }, KICK, BEFORE)
  assert.equal(settled.result, 'W')
  assert.equal(choosePick(undefined, { id: 'g1', winnerAbbr: 'SF' }, null, AFTER).winnerAbbr, 'SF')
})

test('after kickoff the stored team and a settled result stay', () => {
  const stored = {
    id: '401873100', winnerAbbr: 'CHI', winnerId: '3', margin: 1.073, tie: false,
    result: 'W', savedAt: '2026-12-06T17:59:59.000Z', kickoff: KICK,
  }
  const backdated = {
    ...stored, winnerAbbr: 'JAX', winnerId: '30', margin: 4.709, result: 'W',
    savedAt: '2026-12-06T17:59:59.000Z',
  }
  const later = { ...backdated, savedAt: '2026-12-06T23:15:56.000Z' }
  assert.equal(choosePick(stored, backdated, KICK, AFTER).winnerAbbr, 'CHI')
  assert.equal(choosePick(stored, later, KICK, AFTER).winnerAbbr, 'CHI')
  assert.equal(choosePick(stored, { ...stored, result: 'L', savedAt: later.savedAt }, KICK, AFTER).result, 'W')
  const open = { ...stored, result: null }
  assert.equal(choosePick(open, { ...stored, result: 'W' }, KICK, AFTER).result, 'W')
  assert.equal(choosePick(open, { ...open, winnerAbbr: 'JAX', result: 'L' }, KICK, AFTER).result, null)
  assert.equal(choosePick(open, { ...open, winnerAbbr: 'JAX', result: 'L' }, KICK, AFTER).winnerAbbr, 'CHI')
  assert.equal(choosePick(null, later, KICK, AFTER), null)
  const early = { ...stored, savedAt: '2026-12-06T17:00:00.000Z' }
  assert.equal(choosePick(null, early, KICK, AFTER).winnerAbbr, 'CHI')
})

test('the server merge uses the locked kickoff when the row does not carry one', () => {
  const context = loadPickContext()
  assert.equal(context.kickoffs.get('401873100'), '2026-12-06T18:00:00Z')
  const current = {
    season: 2026,
    props: [],
    moneylines: [],
    board: [{ id: '401873100', season: 2026, week: 13, tie: false, away: 'JAX', home: 'CHI', winnerAbbr: 'CHI', winnerId: '3', margin: 1.073, result: 'W', savedAt: '2026-12-06T17:59:59.000Z' }],
  }
  const incoming = sanitizePicks({
    season: 2026,
    board: [{ ...current.board[0], winnerAbbr: 'JAX', winnerId: '30', margin: 4.709, savedAt: '2026-12-08T14:44:00.000Z' }],
  })
  const merged = mergePicks(current, incoming, {
    kickoffOf: id => context.kickoffs.get(String(id)) || null,
    now: Date.parse('2026-12-08T15:00:00Z'),
    updatedAt: current.updatedAt,
  })
  assert.equal(merged.board[0].winnerAbbr, 'CHI')
  assert.equal(merged.board[0].margin, 1.073)
  const money = {
    season: 2026,
    props: [],
    board: [],
    moneylines: [{ id: '401873107', season: 2026, week: 13, team: 'HOU', away: 'HOU', home: 'PIT', result: 'Loss', margin: 3.068 }],
  }
  const flipped = sanitizePicks({
    season: 2026,
    moneylines: [{ ...money.moneylines[0], team: 'PIT', result: 'Win', margin: 1.5, savedAt: '2026-12-08T14:44:00.000Z' }],
  })
  const held = mergePicks(money, flipped, {
    kickoffOf: id => context.kickoffs.get(String(id)) || null,
    now: Date.parse('2026-12-08T15:00:00Z'),
  })
  assert.equal(held.moneylines[0].team, 'HOU')
  assert.equal(held.moneylines[0].result, 'Loss')
})

test('pick alignment still rewrites a kept row onto the team its margin names', () => {
  const stored = { id: '401873107', away: 'HOU', home: 'PIT', winnerAbbr: 'PIT', winnerId: '23', margin: 4.773, result: 'L', savedAt: '2026-12-07T01:19:59.000Z' }
  const incoming = { ...stored, winnerAbbr: 'HOU', winnerId: '34', savedAt: '2026-12-08T14:44:00.000Z' }
  const merged = mergePicks(
    { season: 2026, props: [], moneylines: [], board: [stored] },
    { season: 2026, props: [], moneylines: [], board: [incoming] },
    { kickoffOf: () => '2026-12-07T01:20:00Z', now: Date.parse('2026-12-08T15:00:00Z') },
  )
  assert.equal(merged.board[0].winnerAbbr, 'PIT')
  const context = {
    boards: new Map([['401873107', {
      away: 'HOU', home: 'PIT', awayId: '34', homeId: '23',
      pick: { modelMargin: -4.773, blendedMargin: -3.068, awayPoints: 21, homePoints: 22.5 },
    }]]),
    byId: new Map([['401873107', {
      away: { abbr: 'HOU', id: '34', points: 10 },
      home: { abbr: 'PIT', id: '23', points: 13 },
    }]]),
    teams: {},
    games: [],
  }
  const aligned = alignPicks(merged, context)
  assert.equal(aligned.changed, true)
  assert.equal(aligned.picks.board[0].winnerAbbr, 'HOU')
  assert.equal(aligned.picks.board[0].winnerId, '34')
  assert.equal(aligned.picks.board[0].margin, 4.773)
  assert.equal(aligned.picks.board[0].result, 'L')
})

test('the browser does not save a new or different pick after kickoff', () => {
  const game = { id: '401873100', date: KICK, started: false, final: null, winner: { id: '30', abbr: 'JAX' }, margin: 4.709, tie: false }
  const prior = { winnerId: '3', winnerAbbr: 'CHI', margin: 1.073, tie: false, savedAt: '2026-12-06T17:00:00.000Z' }
  assert.equal(nextSavedSnapshot(prior, game, { week: 13 }, AFTER), prior)
  assert.equal(nextSavedSnapshot(null, { ...game, final: { away: { points: 9 }, home: { points: 27 } } }, { week: 13 }, AFTER), null)
  assert.equal(nextSavedSnapshot(null, { ...game, started: true }, { week: 13 }, BEFORE), null)
  const open = { ...game, date: '2026-12-06T18:00:00Z' }
  const saved = nextSavedSnapshot(prior, open, { season: 2026, week: 13, away: 'JAX', home: 'CHI' }, BEFORE)
  assert.equal(saved.winnerAbbr, 'JAX')
  assert.equal(saved.kickoff, KICK)
  assert.equal(nextSavedSnapshot(saved, open, { season: 2026, week: 13, away: 'JAX', home: 'CHI' }, BEFORE), saved)
})

test('week 13 tracker lists and the calibration summary are the locked 8-6', () => {
  const picks = read('picks-2026.json')
  const board = read('board-wk13.json')
  const history = read('history-2026.json')
  const finals = new Map(history.games.filter(game => game.week === 13).map(game => [String(game.id), game]))
  const locked = new Map(board.games.map(game => [String(game.id), game]))
  function canon(abbr) {
    const key = String(abbr || '').toUpperCase()
    if (key === 'WAS' || key === 'WSH') return 'WSH'
    return key === 'JAC' ? 'JAX' : key
  }
  function tally(rows, teamOf, resultOf) {
    let wins = 0
    let losses = 0
    let other = 0
    for (const row of rows) {
      const game = locked.get(String(row.id))
      assert.equal(canon(teamOf(row)), canon(game.pick.winnerAbbr))
      const final = finals.get(String(row.id))
      const winner = final.away.points === final.home.points ? '' : final.away.points > final.home.points ? final.away.abbr : final.home.abbr
      const want = canon(game.pick.winnerAbbr) === canon(winner) ? 'W' : 'L'
      const got = resultOf(row)
      if (got === 'W' || got === 'Win') wins += 1
      else if (got === 'L' || got === 'Loss') losses += 1
      else other += 1
      assert.equal(got === 'Win' || got === 'W' ? 'W' : got === 'Loss' || got === 'L' ? 'L' : got, want)
    }
    return { wins, losses, other }
  }
  const boardRows = picks.board.filter(row => row.week === 13)
  const moneyRows = picks.moneylines.filter(row => row.week === 13)
  assert.deepEqual(tally(boardRows, row => row.winnerAbbr, row => row.result), { wins: 8, losses: 6, other: 0 })
  assert.deepEqual(tally(moneyRows, row => row.team, row => row.result), { wins: 8, losses: 6, other: 0 })
  const week12 = picks.board.find(row => row.id === '401873079')
  assert.equal(week12.winnerAbbr, 'LAR')
  assert.equal(week12.result, 'W')
  const calibration = read('calibration-wk13.json')
  assert.equal(calibration.picks.winners.wins, 8)
  assert.equal(calibration.picks.winners.losses, 6)
  assert.equal(calibration.picks.winners.hitRate, 0.571)
  assert.match(calibration.picks.line, /Saved winners went 8–6/)
  const raw = readFileSync(new URL('../src/data/calibration-wk13.json', import.meta.url), 'utf8')
  assert.equal(raw.includes('7–7'), false)
  assert.equal(raw.includes('"wins":7,"losses":7'), false)
})

test('a finished locked week replaces the browser record, including the season total', () => {
  const board = read('board-wk13.json')
  const history = read('history-2026.json')
  const finals = new Map(history.games.map(game => [String(game.id), game]))
  const locked = lockedWeekRows(board, finals)
  assert.deepEqual(countRecord(locked), { wins: 8, losses: 6, pushes: 0, pending: 0 })
  const stale = board.games.map((game, index) => [String(game.id), {
    week: '2026 Week 13',
    result: index < 6 ? 'Win' : 'Loss',
    team: 'OLD',
  }])
  const season = [
    ['week12-a', { week: '2026 Week 12', result: 'Win' }],
    ['week12-b', { week: '2026 Week 12', result: 'Loss' }],
    ...stale,
  ]
  assert.deepEqual(countRecord(season), { wins: 7, losses: 9, pushes: 0, pending: 0 })
  const corrected = overlayLockedEntries(season, locked)
  assert.deepEqual(countRecord(corrected), { wins: 9, losses: 7, pushes: 0, pending: 0 })
  assert.equal(corrected.some(([, row]) => row.team === 'OLD'), false)
  assert.equal(corrected.some(([id]) => id === 'week12-a'), true)
  const partial = new Map(finals)
  partial.delete(String(board.games.at(-1).id))
  const open = lockedWeekRows(board, partial)
  assert.deepEqual(open, [])
  assert.equal(overlayLockedEntries(season, open).length, season.length)
})
