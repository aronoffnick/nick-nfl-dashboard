import { canonTeam } from '../src/pickConsistency.js'

const POSITIONS = new Set(['QB', 'RB', 'FB', 'WR', 'TE'])
const STATS = new Set(['passYds', 'rushYds', 'recYds', 'rec', 'td'])
const RESULTS = new Set(['Pending', 'Win', 'Loss', 'Push', 'W', 'L'])
const TIERS = new Set(['confident', 'relativelySafe', 'upside'])
const STAT_FROM_LABEL = {
  'rush yards': 'rushYds',
  'receiving yards': 'recYds',
  'receptions': 'rec',
  'pass yards': 'passYds',
  'td scored': 'td',
  'anytime td': 'td',
}

export function persistenceMode(env = {}) {
  if (env.PICKS_GITHUB_TOKEN || env.GITHUB_TOKEN) return 'github'
  return 'browser-only'
}

export function weekOf(value) {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 30) return value
  const match = String(value ?? '').match(/week\s+(\d{1,2})/i)
  if (!match) return null
  const week = Number(match[1])
  return week >= 1 && week <= 30 ? week : null
}

export function seasonOf(value) {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 2020 && value <= 2100) return value
  const match = String(value ?? '').match(/\b(20\d{2})\b/)
  if (!match) return null
  const season = Number(match[1])
  return season >= 2020 && season <= 2100 ? season : null
}

function clip(value, max) {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const trimmed = String(value).trim()
  if (!trimmed || trimmed.length > max) return null
  return trimmed
}

function teamOf(value) {
  const text = clip(value, 3)
  if (!text || !/^[A-Za-z]{2,3}$/.test(text)) return null
  const abbr = text.toUpperCase()
  if (abbr === 'WSH') return 'WAS'
  if (abbr === 'JAC') return 'JAX'
  if (abbr === 'LA') return 'LAR'
  return abbr
}

function sideOf(value) {
  const text = clip(value, 8)
  if (!text) return null
  if (/^over$/i.test(text)) return 'Over'
  if (/^under$/i.test(text)) return 'Under'
  return null
}

function finite(value, lo, hi) {
  const number = Number(value)
  if (!Number.isFinite(number) || number < lo || number > hi) return null
  return number
}

// An ISO time a browser stamped on a pick when it last changed it, or null.
function stampOf(value) {
  if (typeof value !== 'string' || value.length > 40) return null
  const time = Date.parse(value)
  if (!Number.isFinite(time)) return null
  return new Date(time).toISOString()
}

function asList(value) {
  if (Array.isArray(value)) return value
  if (value && typeof value === 'object') {
    return Object.entries(value).map(([id, item]) => (
      item && typeof item === 'object' ? { id: item.id || id, ...item } : null
    )).filter(Boolean)
  }
  return []
}

function sanitizeProp(item, season) {
  if (!item || typeof item !== 'object') return null
  const id = clip(item.id, 120)
  const player = clip(item.player || item.name, 80)
  const team = teamOf(item.team)
  const position = clip(item.position || item.pos, 3)?.toUpperCase()
  const stat = STATS.has(item.stat) ? item.stat : STAT_FROM_LABEL[String(item.metric || '').trim().toLowerCase()]
  const side = sideOf(item.side || item.pick)
  const line = finite(item.line, 0, 1000)
  const week = weekOf(item.weekNumber ?? item.week)
  if (!id || !player || !team || !POSITIONS.has(position) || !stat || !side || line == null || !week) return null
  const result = RESULTS.has(item.result) ? item.result : 'Pending'
  const row = {
    id,
    season: seasonOf(item.season) || seasonOf(item.week) || season,
    week,
    player,
    team,
    position,
    stat,
    line,
    side,
    result,
  }
  const metric = clip(item.metric, 40)
  if (metric) row.metric = metric
  if (TIERS.has(item.tier)) row.tier = item.tier
  const prob = finite(item.modelProb, 0, 1)
  if (prob != null) row.modelProb = prob
  const savedAt = stampOf(item.savedAt)
  if (savedAt) row.savedAt = savedAt
  return row
}

function sanitizeBoard(item, season) {
  if (!item || typeof item !== 'object') return null
  const id = clip(item.id, 80)
  const week = weekOf(item.week)
  if (!id || !week) return null
  const row = {
    id,
    season: seasonOf(item.season) || season,
    week,
    tie: Boolean(item.tie),
  }
  const away = teamOf(item.away)
  const home = teamOf(item.home)
  const winnerAbbr = teamOf(item.winnerAbbr)
  const winnerId = clip(item.winnerId, 40)
  const result = clip(item.result, 8)
  const margin = finite(item.margin, 0, 100)
  if (away) row.away = away
  if (home) row.home = home
  if (winnerAbbr) row.winnerAbbr = winnerAbbr
  if (winnerId) row.winnerId = winnerId
  if (result) row.result = result
  if (margin != null) row.margin = margin
  const savedAt = stampOf(item.savedAt)
  if (savedAt) row.savedAt = savedAt
  const kickoff = stampOf(item.kickoff || item.date)
  if (kickoff) row.kickoff = kickoff
  return row
}

function sanitizeMoneyline(item, season) {
  if (!item || typeof item !== 'object') return null
  const id = clip(item.id, 80)
  const week = weekOf(item.week)
  const team = teamOf(item.team)
  if (!id || !week || !team) return null
  const parts = String(item.matchup || '').split('@')
  const row = {
    id,
    season: seasonOf(item.season) || seasonOf(item.week) || season,
    week,
    team,
  }
  const away = teamOf(item.away) || teamOf(parts[0])
  const home = teamOf(item.home) || teamOf(parts[1])
  const result = clip(item.result, 12)
  const margin = finite(item.margin, 0, 100)
  const matchup = clip(item.matchup, 40)
  if (away) row.away = away
  if (home) row.home = home
  if (result) row.result = result
  if (margin != null) row.margin = margin
  if (matchup) row.matchup = matchup
  const savedAt = stampOf(item.savedAt)
  if (savedAt) row.savedAt = savedAt
  const kickoff = stampOf(item.kickoff || item.date)
  if (kickoff) row.kickoff = kickoff
  return row
}

export function sanitizePicks(body) {
  const season = seasonOf(body?.season) || 2026
  return {
    season,
    props: asList(body?.props).slice(0, 500).map(item => sanitizeProp(item, season)).filter(Boolean),
    board: asList(body?.board).slice(0, 500).map(item => sanitizeBoard(item, season)).filter(Boolean),
    moneylines: asList(body?.moneylines).slice(0, 500).map(item => sanitizeMoneyline(item, season)).filter(Boolean),
  }
}

function settled(item) {
  const result = item?.result
  return result != null && result !== '' && result !== 'Pending'
}

// Decide whether an incoming copy of a pick replaces the stored one.
// Two browsers with different board settings used to overwrite each other on
// every status poll, which committed the file every couple of minutes. Now the
// stored copy stays unless the incoming copy was changed later (savedAt), or
// it settles a pick the stored copy still has open. A copy with no savedAt
// never replaces a stored copy that has the same id.
// This comparison applies only before kickoff. choosePick holds the team and
// a settled result once the game has kicked off.
export function incomingWins(stored, incoming) {
  if (!stored) return true
  const before = Date.parse(stored.savedAt || '')
  const after = Date.parse(incoming.savedAt || '')
  if (Number.isFinite(after) && (!Number.isFinite(before) || after > before)) return true
  if (!settled(stored) && settled(incoming)) return true
  return false
}

export function kickedOff(kickoff, now = Date.now()) {
  const time = Date.parse(kickoff || '')
  return Number.isFinite(time) && now >= time
}

function rowTeam(item) {
  return canonTeam(item?.winnerAbbr || item?.team || '')
}

// An incoming row that names no team is not changing the pick.
function samePickTeam(stored, incoming) {
  const incomingTeam = rowTeam(incoming)
  if (!incomingTeam) return true
  return rowTeam(stored) === incomingTeam
}

/**
 * The row to keep. Before kickoff, a later savedAt or a first settlement wins.
 * After kickoff, the stored team and a settled result stay, even when the
 * incoming savedAt is later or was backdated to just before kickoff.
 * A stored pick that is still open can take a result once, and only when the
 * incoming row names the same team. A new row posted after kickoff is kept
 * only when its savedAt is strictly before kickoff.
 * Returns null when a post-kickoff create is dropped.
 */
export function choosePick(stored, incoming, kickoff, now = Date.now()) {
  if (!incoming) return stored || null
  if (!kickedOff(kickoff, now)) {
    if (!stored) return incoming
    return incomingWins(stored, incoming) ? incoming : stored
  }
  if (!stored) {
    const saved = Date.parse(incoming.savedAt || '')
    const kick = Date.parse(kickoff)
    if (Number.isFinite(saved) && saved < kick) return incoming
    return null
  }
  if (!settled(stored) && !rowTeam(stored) && rowTeam(incoming)) {
    const next = { ...stored }
    if (incoming.winnerAbbr) next.winnerAbbr = incoming.winnerAbbr
    if (incoming.winnerId != null && incoming.winnerId !== '') next.winnerId = incoming.winnerId
    if (incoming.team) next.team = incoming.team
    if (settled(incoming)) next.result = incoming.result
    return next
  }
  if (!settled(stored) && settled(incoming) && samePickTeam(stored, incoming)) {
    return { ...stored, result: incoming.result }
  }
  return stored
}

function mergeList(current, incoming, kickoffOf, now) {
  const map = new Map()
  for (const item of current || []) {
    if (item?.id) map.set(String(item.id), item)
  }
  for (const item of incoming || []) {
    if (!item?.id) continue
    const id = String(item.id)
    const stored = map.get(id)
    const kick = stored?.kickoff || item.kickoff || kickoffOf?.(id) || null
    const chosen = choosePick(stored, item, kick, now)
    if (chosen) map.set(id, chosen)
  }
  return [...map.values()]
}

export function mergePicks(current, incoming, options = {}) {
  const base = current && typeof current === 'object' ? current : {}
  const next = incoming && typeof incoming === 'object' ? incoming : {}
  const kickoffOf = options.kickoffOf
  const now = options.now
  return {
    season: next.season || base.season || 2026,
    updatedAt: options.updatedAt || new Date().toISOString(),
    note: 'Pick tracker sync. The weekly pipeline reads this file. The browser keeps its own copy.',
    props: mergeList(base.props, next.props, null, now),
    board: mergeList(base.board, next.board, kickoffOf, now),
    moneylines: mergeList(base.moneylines, next.moneylines, kickoffOf, now),
  }
}

function canonical(value) {
  if (Array.isArray(value)) {
    const items = value.map(canonical)
    if (items.every(item => item && typeof item === 'object' && typeof item.id === 'string')) {
      items.sort((left, right) => left.id.localeCompare(right.id))
    }
    return items
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .filter(key => key !== 'updatedAt' && key !== 'note')
        .sort()
        .map(key => [key, canonical(value[key])]),
    )
  }
  return value
}

export function samePicks(left, right) {
  return JSON.stringify(canonical(left || {})) === JSON.stringify(canonical(right || {}))
}

export function stablePicks(payload) {
  const sort = list => [...(list || [])].sort((left, right) => String(left.id).localeCompare(String(right.id)))
  return {
    season: payload.season || 2026,
    updatedAt: payload.updatedAt || null,
    note: payload.note,
    props: sort(payload.props),
    board: sort(payload.board),
    moneylines: sort(payload.moneylines),
  }
}
