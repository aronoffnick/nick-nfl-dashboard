const STAT_FROM_LABEL = {
  'Rush yards': 'rushYds',
  'Receiving yards': 'recYds',
  'Receptions': 'rec',
  'Pass yards': 'passYds',
  'TD scored': 'td',
  'Anytime TD': 'td',
}

const BOARD_KEY = 'nick-nfl-board-picks-v1'
const MONEYLINE_KEY = 'nfl-moneyline-picks-v1'
const PROPS_KEY = 'nfl-tracked-props-v1'

export function weekNumber(value) {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 30) return value
  const match = String(value ?? '').match(/week\s+(\d{1,2})/i)
  if (!match) return null
  const week = Number(match[1])
  return week >= 1 && week <= 30 ? week : null
}

export function seasonNumber(value) {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 2020 && value <= 2100) return value
  const match = String(value ?? '').match(/\b(20\d{2})\b/)
  if (!match) return null
  return Number(match[1])
}

function readKey(key) {
  try { return JSON.parse(localStorage.getItem(key) || '{}') }
  catch { return {} }
}

export function normalizePicks(storage = {}, context = {}) {
  const games = new Map((context.games || []).map(game => [String(game.id), game]))
  const board = []
  for (const [id, pick] of Object.entries(storage.board || {})) {
    if (!pick || typeof pick !== 'object') continue
    const game = games.get(String(id))
    board.push({
      id: String(id),
      season: pick.season || context.season || null,
      week: weekNumber(pick.week || (game ? context.week : null)),
      away: pick.away || game?.away || null,
      home: pick.home || game?.home || null,
      winnerAbbr: pick.winnerAbbr || null,
      winnerId: pick.winnerId ?? null,
      margin: pick.margin ?? null,
      tie: Boolean(pick.tie),
      result: game?.result || pick.result || null,
    })
  }
  const props = []
  for (const [id, item] of Object.entries(storage.props || {})) {
    if (!item || typeof item !== 'object') continue
    props.push({
      id: String(id),
      season: item.season || seasonNumber(item.week) || context.season || null,
      week: weekNumber(item.weekNumber ?? item.week),
      player: item.player,
      team: item.team,
      position: item.position,
      stat: item.stat || STAT_FROM_LABEL[item.metric] || null,
      metric: item.metric,
      line: item.line,
      side: item.side || item.pick,
      result: item.result || 'Pending',
    })
  }
  const moneylines = []
  for (const [id, item] of Object.entries(storage.moneylines || {})) {
    if (!item || typeof item !== 'object') continue
    const parts = String(item.matchup || '').split('@')
    moneylines.push({
      id: String(id),
      season: item.season || seasonNumber(item.week) || context.season || null,
      week: weekNumber(item.week),
      away: item.away || parts[0]?.trim() || null,
      home: item.home || parts[1]?.trim() || null,
      team: item.team,
      margin: item.margin ?? null,
      result: item.result || null,
      matchup: item.matchup || null,
    })
  }
  return { season: context.season || seasonNumber(board[0]?.season) || 2026, props, board, moneylines }
}

let timer = null
let context = null

export function schedulePicksSync(next) {
  if (next) context = next
  if (typeof localStorage === 'undefined') return
  clearTimeout(timer)
  timer = setTimeout(() => {
    const body = normalizePicks({
      board: readKey(BOARD_KEY),
      moneylines: readKey(MONEYLINE_KEY),
      props: readKey(PROPS_KEY),
    }, context || {})
    fetch('/api/picks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => {})
  }, 1500)
}
