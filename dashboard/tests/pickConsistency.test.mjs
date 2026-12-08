import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { alignPicks } from '../src/pickAlignment.js'
import { preKickoffBoard } from '../src/boardModel.js'
import { alignStoredPick, pickTeamMismatch } from '../src/pickConsistency.js'

const dataDir = join(dirname(fileURLToPath(import.meta.url)), '../src/data')

function readJson(name) {
  return JSON.parse(readFileSync(join(dataDir, name), 'utf8'))
}

function side(id, abbr, points, pass, rush) {
  return { id, abbr, name: abbr, points, pass, rush, playerBox: { players: [] } }
}

test('a model-only pick names the margin side when the yardage score names the other team', () => {
  const games = []
  for (let i = 0; i < 8; i++) {
    const date = `2026-09-${String(i + 1).padStart(2, '0')}T17:00:00Z`
    games.push({ id: `a${i}`, date, neutral: false, away: side('a', 'AAA', 20, 160, 70), home: side('x', 'XXX', 14, 220, 90) })
    games.push({ id: `h${i}`, date, neutral: false, away: side('y', 'YYY', 24, 200, 90), home: side('h', 'HHH', 28, 360, 160) })
  }
  const data = { week: 10, teams: { a: { id: 'a', abbr: 'AAA', name: 'AAA' }, h: { id: 'h', abbr: 'HHH', name: 'HHH' } }, games }
  const matchup = { id: 'm', date: '2026-11-01T17:00:00Z', away: 'a', home: 'h', neutral: false }
  const board = preKickoffBoard(data, matchup)
  assert.ok(board.homePoints > board.awayPoints)
  assert.ok(board.modelMargin < 0)
  assert.equal(board.winnerAbbr, 'AAA')
  assert.equal(board.winnerId, 'a')
  assert.equal(board.margin, Math.abs(board.modelMargin))
  const priced = preKickoffBoard(data, matchup, { games: { 'AAA-HHH': { spread: { homeLine: -10 } } } })
  assert.ok(priced.blendedMargin > 0)
  assert.equal(priced.winnerAbbr, 'HHH')
  assert.equal(priced.margin, Math.abs(priced.blendedMargin))
})

test('the Houston at Pittsburgh margin belongs to Houston, not the yardage favorite', () => {
  const stored = {
    away: 'HOU', home: 'PIT', winnerAbbr: 'PIT', margin: 4.773,
    modelMargin: -4.773, awayPoints: 21, homePoints: 22.5,
  }
  const mismatch = pickTeamMismatch(stored)
  assert.equal(mismatch.storedTeam, 'PIT')
  assert.equal(mismatch.marginTeam, 'HOU')
  assert.equal(mismatch.source, 'model')
  assert.equal(pickTeamMismatch({ ...stored, winnerAbbr: 'HOU' }), null)
})

test('a saved pick is rewritten onto the team its margin names', () => {
  const signed = {
    modelMargin: -4.773, blendedMargin: -3.068, awayPoints: 21, homePoints: 22.5,
    awayId: '34', homeId: '23', awayScore: 10, homeScore: 13,
  }
  const tracker = alignStoredPick({
    away: 'HOU', home: 'PIT', winnerAbbr: 'PIT', winnerId: '23', margin: 4.773, result: 'L',
  }, signed)
  assert.equal(tracker.winnerAbbr, 'HOU')
  assert.equal(tracker.winnerId, '34')
  assert.equal(tracker.margin, 4.773)
  assert.equal(tracker.result, 'L')
  const money = alignStoredPick({
    away: 'HOU', home: 'PIT', team: 'HOU', margin: 1.5, result: 'Loss',
  }, signed)
  assert.equal(money.team, 'PIT')
  assert.equal(money.margin, 1.5)
  assert.equal(money.result, 'Win')
  assert.equal(alignStoredPick(tracker, signed), tracker)

  const picks = {
    board: [{ id: '401873107', away: 'HOU', home: 'PIT', winnerAbbr: 'PIT', winnerId: '23', margin: 4.773, result: 'L' }],
    moneylines: [{ id: '401873107', away: 'HOU', home: 'PIT', team: 'HOU', margin: 1.5, result: 'Loss' }],
  }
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
  const aligned = alignPicks(picks, context)
  assert.equal(aligned.changed, true)
  assert.equal(aligned.picks.board[0].winnerAbbr, 'HOU')
  assert.equal(aligned.picks.moneylines[0].team, 'PIT')
  assert.equal(aligned.picks.moneylines[0].result, 'Win')
  assert.equal(alignPicks(aligned.picks, context).changed, false)
})

function boardGames() {
  const games = new Map()
  for (const name of readdirSync(dataDir)) {
    if (!/^board-wk\d+\.json$/.test(name)) continue
    const document = readJson(name)
    for (const game of document.games || []) games.set(String(game.id), game)
  }
  return games
}

function historyIndex() {
  const history = readJson('history-2026.json')
  const teams = {}
  const byId = new Map()
  for (const game of history.games || []) {
    byId.set(String(game.id), game)
    for (const team of [game.away, game.home]) {
      teams[team.id] = { id: team.id, abbr: team.abbr, name: team.name }
    }
  }
  return { teams, byId }
}

function signedFrom(game, boardGame, projection) {
  const pick = boardGame?.pick || {}
  const away = game.away || boardGame?.away || projection?.away
  const home = game.home || boardGame?.home || projection?.home
  return {
    away,
    home,
    margin: game.margin ?? game.dashboard?.margin,
    winnerAbbr: game.winnerAbbr,
    team: game.team || game.favorite || game.dashboard?.favorite,
    tie: game.tie,
    modelMargin: pick.modelMargin ?? projection?.modelMargin,
    blendedMargin: pick.blendedMargin ?? projection?.blendedMargin,
    awayPoints: pick.awayPoints ?? game.awayPoints ?? game.dashboard?.awayPoints ?? projection?.awayPoints,
    homePoints: pick.homePoints ?? game.homePoints ?? game.dashboard?.homePoints ?? projection?.homePoints,
  }
}

test('every saved pick team agrees with the margin it stores', () => {
  const picks = readJson('picks-2026.json')
  const boards = boardGames()
  const { teams, byId } = historyIndex()
  const projectionFor = game => {
    const historyGame = byId.get(String(game.id))
    if (!historyGame) return null
    return preKickoffBoard(
      { year: 2026, week: historyGame.week, teams, games: [...byId.values()] },
      { id: historyGame.id, date: historyGame.date, away: historyGame.away.id, home: historyGame.home.id, neutral: historyGame.neutral },
    )
  }
  const mismatches = []
  const check = (kind, week, matchup, row) => {
    const found = pickTeamMismatch(row)
    if (!found) return
    mismatches.push(`${kind} week ${week} ${matchup}: stored ${found.storedTeam} by ${found.margin}, margin belongs to ${found.marginTeam} (${found.source})`)
  }
  for (const game of boards.values()) {
    const pick = game.pick
    if (!pick) continue
    check('board', game.week || '', `${game.away} @ ${game.home}`, signedFrom({ ...pick, away: game.away, home: game.home }, game))
  }
  for (const game of [...(picks.board || []), ...(picks.moneylines || [])]) {
    const boardGame = boards.get(String(game.id))
    const projection = boardGame ? null : projectionFor(game)
    check(game.winnerAbbr ? 'tracker' : 'moneyline', game.week, game.matchup || `${game.away} @ ${game.home}`, signedFrom(game, boardGame, projection))
  }
  for (const name of readdirSync(dataDir)) {
    if (!/^parlays-wk\d+\.json$/.test(name)) continue
    const document = readJson(name)
    for (const game of Object.values(document.games || {})) {
      const dash = game.dashboard || {}
      check('parlay', document.week, `${game.away} @ ${game.home}`, {
        away: game.away,
        home: game.home,
        margin: dash.margin,
        team: dash.favorite,
        awayPoints: dash.awayPoints,
        homePoints: dash.homePoints,
      })
    }
  }
  assert.deepEqual(mismatches, [])
})
