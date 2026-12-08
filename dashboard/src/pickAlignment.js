// Rewrite a saved pick onto the team its signed margin already names.
// The gameday workflow loads picks-2026.json from data-sync, which can lag
// main. Applying this on that load, and again whenever the file is written,
// keeps a stale team from failing the pick check or landing again.

import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { alignStoredPick } from './pickConsistency.js'
import { preKickoffBoard } from './boardModel.js'

const dataDir = join(dirname(fileURLToPath(import.meta.url)), 'data')

function readJson(dir, name) {
  return JSON.parse(readFileSync(join(dir, name), 'utf8'))
}

export function loadPickContext(dir = dataDir) {
  const boards = new Map()
  for (const name of readdirSync(dir)) {
    if (!/^board-wk\d+\.json$/.test(name)) continue
    const document = readJson(dir, name)
    for (const game of document.games || []) boards.set(String(game.id), game)
  }
  const history = readJson(dir, 'history-2026.json')
  const teams = {}
  const byId = new Map()
  const kickoffs = new Map()
  for (const game of history.games || []) {
    byId.set(String(game.id), game)
    if (game?.id && game.date) kickoffs.set(String(game.id), game.date)
    for (const team of [game.away, game.home]) {
      if (team?.id) teams[team.id] = { id: team.id, abbr: team.abbr, name: team.name }
    }
  }
  for (const [id, game] of boards) {
    if (game?.kickoff) kickoffs.set(id, game.kickoff)
  }
  return { boards, teams, byId, games: [...byId.values()], kickoffs }
}

function signedFor(row, context) {
  const boardGame = context.boards.get(String(row?.id))
  const historyGame = context.byId.get(String(row?.id))
  let projection = null
  if (!boardGame && historyGame) {
    projection = preKickoffBoard(
      { year: 2026, week: historyGame.week, teams: context.teams, games: context.games },
      {
        id: historyGame.id,
        date: historyGame.date,
        away: historyGame.away.id,
        home: historyGame.home.id,
        neutral: historyGame.neutral,
      },
    )
  }
  const pick = boardGame?.pick || {}
  return {
    away: row?.away || boardGame?.away || historyGame?.away?.abbr,
    home: row?.home || boardGame?.home || historyGame?.home?.abbr,
    modelMargin: pick.modelMargin ?? projection?.modelMargin,
    blendedMargin: pick.blendedMargin ?? projection?.blendedMargin,
    awayPoints: pick.awayPoints ?? row?.awayPoints ?? projection?.awayPoints,
    homePoints: pick.homePoints ?? row?.homePoints ?? projection?.homePoints,
    awayId: boardGame?.awayId || historyGame?.away?.id || null,
    homeId: boardGame?.homeId || historyGame?.home?.id || null,
    awayScore: historyGame?.away?.points,
    homeScore: historyGame?.home?.points,
  }
}

export function alignPicks(picks, context) {
  if (!picks || typeof picks !== 'object') return { picks, changed: false }
  let changed = false
  const mapList = list => (list || []).map(row => {
    const next = alignStoredPick(row, signedFor(row, context))
    if (next !== row) changed = true
    return next
  })
  const board = mapList(picks.board)
  const moneylines = mapList(picks.moneylines)
  if (!changed) return { picks, changed: false }
  return { picks: { ...picks, board, moneylines }, changed: true }
}

export function alignPicksDocument(picks, dir = dataDir) {
  return alignPicks(picks, loadPickContext(dir))
}
