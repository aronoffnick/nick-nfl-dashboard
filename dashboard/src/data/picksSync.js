const STAT_FROM_LABEL = {
  'Rush yards': 'rushYds',
  'Receiving yards': 'recYds',
  'Receptions': 'rec',
  'Pass yards': 'passYds',
  'TD scored': 'td',
  'Anytime TD': 'td',
}

function storageEntries(value) {
  if (Array.isArray(value)) return value.map((item, index) => [String(item?.id ?? index), item])
  return Object.entries(value || {})
}

function scorePair(game) {
  if (!game?.final) return null
  const away = Number(game.final.away?.points)
  const home = Number(game.final.home?.points)
  if (!Number.isFinite(away) || !Number.isFinite(home)) return null
  return [away, home]
}

function gradeBoardFromScore(pick, game) {
  const scores = scorePair(game)
  if (!scores) return pick?.result || game?.result || null
  const [awayPoints, homePoints] = scores
  if (pick?.tie || pick?.pickType === 'no-pick' || (!pick?.winnerAbbr && Number(pick?.margin) < 0.5)) return pick?.result || 'no-pick'
  if (awayPoints === homePoints) return '–'
  const winner = awayPoints > homePoints ? (game.away?.abbr || game.away) : (game.home?.abbr || game.home)
  const picked = pick?.winnerAbbr
  if (!picked || !winner) return pick?.result || game?.result || null
  const canon = value => {
    const key = String(value || '').toUpperCase()
    if (key === 'WAS' || key === 'WSH') return 'WSH'
    if (key === 'LA' || key === 'LAR') return 'LAR'
    return key
  }
  return canon(picked) === canon(winner) ? 'W' : 'L'
}

function canonAbbr(value) {
  const key = String(value || '').toUpperCase()
  if (key === 'WAS' || key === 'WSH') return 'WSH'
  if (key === 'LA' || key === 'LAR') return 'LAR'
  return key
}

function gradePropFromHistory(item, game) {
  if (!game || !scorePair(game) || game.history !== true) return item?.result || 'Pending'
  const team = canonAbbr(item.team)
  const name = String(item.player || '').trim().toLowerCase()
  let player = null
  for (const side of [game.away, game.home]) {
    if (canonAbbr(side?.abbr) !== team) continue
    player = (side.playerBox?.players || []).find(row => String(row.name || '').trim().toLowerCase() === name)
    if (player) break
  }
  if (!player) return item?.result || 'Pending'
  const stat = item.stat || STAT_FROM_LABEL[item.metric]
  const actual = stat === 'td' ? Number(player.rushTD || 0) + Number(player.recTD || 0) : Number(player[stat])
  const line = Number(item.line)
  const side = String(item.side || item.pick || '').toLowerCase()
  if (!Number.isFinite(actual) || !Number.isFinite(line) || (side !== 'over' && side !== 'under')) return item?.result || 'Pending'
  if (actual === line) return 'Push'
  if (side === 'over') return actual > line ? 'Win' : 'Loss'
  return actual < line ? 'Win' : 'Loss'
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
  const historyGames = new Map((context.historyGames || []).map(game => [String(game.id), game]))
  const board = []
  for (const [id, pick] of storageEntries(storage.board)) {
    if (!pick || typeof pick !== 'object') continue
    const game = games.get(String(id))
    const graded = gradeBoardFromScore(pick, game)
    board.push({
      id: String(id),
      season: pick.season || context.season || null,
      week: weekNumber(pick.week || (game ? context.week : null)),
      away: pick.away || game?.away?.abbr || (typeof game?.away === 'string' ? game.away : null),
      home: pick.home || game?.home?.abbr || (typeof game?.home === 'string' ? game.home : null),
      winnerAbbr: pick.winnerAbbr || null,
      winnerId: pick.winnerId ?? null,
      margin: pick.margin ?? null,
      tie: Boolean(pick.tie),
      result: graded || pick.result || game?.result || null,
      savedAt: pick.savedAt || null,
      kickoff: pick.kickoff || pick.date || game?.date || null,
    })
  }
  const props = []
  for (const [id, item] of storageEntries(storage.props)) {
    if (!item || typeof item !== 'object') continue
    const game = historyGames.get(String(item.gameId || String(id).split(':')[0]))
    const pending = !item.result || item.result === 'Pending'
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
      result: pending ? gradePropFromHistory(item, game) : item.result,
      savedAt: item.savedAt || item.updatedAt || null,
      kickoff: item.kickoff || item.date || game?.date || null,
    })
  }
  const moneylines = []
  for (const [id, item] of storageEntries(storage.moneylines)) {
    if (!item || typeof item !== 'object') continue
    const parts = String(item.matchup || '').split('@')
    const game = games.get(String(id))
    let result = item.result || null
    const scores = scorePair(game)
    if (scores && (!result || result === 'Pending')) {
      const [awayPoints, homePoints] = scores
      if (awayPoints === homePoints) result = 'Push'
      else {
        const winner = awayPoints > homePoints ? (game.away?.abbr || game.away) : (game.home?.abbr || game.home)
        result = canonAbbr(item.team) === canonAbbr(winner) ? 'Win' : 'Loss'
      }
    }
    moneylines.push({
      id: String(id),
      season: item.season || seasonNumber(item.week) || context.season || null,
      week: weekNumber(item.week),
      away: item.away || parts[0]?.trim() || game?.away?.abbr || (typeof game?.away === 'string' ? game.away : null),
      home: item.home || parts[1]?.trim() || game?.home?.abbr || (typeof game?.home === 'string' ? game.home : null),
      team: item.team,
      margin: item.margin ?? null,
      result,
      matchup: item.matchup || null,
      savedAt: item.savedAt || item.updatedAt || null,
      kickoff: item.kickoff || item.date || game?.date || null,
    })
  }
  return { season: context.season || seasonNumber(board[0]?.season) || 2026, props, board, moneylines }
}

// Every tab and window on this browser shares these two keys, so only one of
// them posts a given set of picks, and none posts more than once per
// MIN_SYNC_MS. The status poll re-renders every couple of minutes on game
// day; without this each render posted, and two browsers that disagreed
// committed the file back and forth.
export const MIN_SYNC_MS = 10 * 60 * 1000
const SENT_KEY = 'nfl-picks-sync-sent-v1'
const DEBOUNCE_MS = 1500

let timer = null
let context = null

export function syncFingerprint(body) {
  const sort = list => [...(list || [])].sort((left, right) => String(left.id).localeCompare(String(right.id)))
  return JSON.stringify({
    season: body?.season || null,
    props: sort(body?.props),
    board: sort(body?.board),
    moneylines: sort(body?.moneylines),
  })
}

// When to post: 'skip' when this exact set already went out, 'now' when the
// last post is older than MIN_SYNC_MS, or the wait in ms before posting.
export function syncDecision(fingerprint, sent, now = Date.now(), minMs = MIN_SYNC_MS) {
  if (sent && sent.fingerprint === fingerprint) return 'skip'
  const last = Number(sent?.at) || 0
  const wait = last + minMs - now
  return wait > 0 ? wait : 'now'
}

function readSent() {
  try { return JSON.parse(localStorage.getItem(SENT_KEY) || 'null') }
  catch { return null }
}

function writeSent(fingerprint, at) {
  try { localStorage.setItem(SENT_KEY, JSON.stringify({ fingerprint, at })) }
  catch { /* storage full or blocked */ }
}

function currentBody() {
  return normalizePicks({
    board: readKey(BOARD_KEY),
    moneylines: readKey(MONEYLINE_KEY),
    props: readKey(PROPS_KEY),
  }, context || {})
}

function attempt() {
  timer = null
  const body = currentBody()
  const fingerprint = syncFingerprint(body)
  const decision = syncDecision(fingerprint, readSent())
  if (decision === 'skip') return
  if (decision !== 'now') {
    timer = setTimeout(attempt, decision)
    if (typeof timer.unref === 'function') timer.unref()
    return
  }
  // Claim the slot before the request so another tab does not post too.
  writeSent(fingerprint, Date.now())
  fetch('/api/picks', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).then(response => (response.ok ? response.json() : null)).then(result => {
    // Not saved: keep the time so the next try waits, but drop the
    // fingerprint so the same picks are offered again then.
    if (!result?.ok) writeSent('', Date.now())
  }).catch(() => writeSent('', Date.now()))
}

export function schedulePicksSync(next) {
  if (next) context = next
  if (typeof localStorage === 'undefined') return
  clearTimeout(timer)
  timer = setTimeout(attempt, DEBOUNCE_MS)
  if (typeof timer.unref === 'function') timer.unref()
}
