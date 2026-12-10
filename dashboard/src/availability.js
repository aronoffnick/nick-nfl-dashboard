// One availability check for every surface.
// Merges the live /api/status out list, ESPN roster status and injury text,
// and the week's saved RB sheets (`out` and injury on rb-starters and rb-usage).
// Out, inactive, IR, and ruled-out doubtful win over questionable. Questionable stays.
// Player projections are independent rates. They are not shares of a team total,
// so an out player's volume is not reassigned here.

import { aliasNames } from './nameAliases.js'
import { rankingProbability } from './props/parlayHit.js'

const ALIAS = { WSH: 'WAS', WAS: 'WSH', LA: 'LAR', LAR: 'LA', JAC: 'JAX', JAX: 'JAC' }

export const REMOVED_WORDING = 'removed: player out'

export function abbrKeys(abbr) {
  const key = String(abbr || '').trim().toUpperCase()
  if (!key) return []
  const alt = ALIAS[key]
  return alt ? [key, alt] : [key]
}

export function normName(value) {
  return String(value || '').toLowerCase().replace(/[.'’]/g, '').replace(/\b(jr|sr|ii|iii|iv|v)\b/g, '').replace(/\s+/g, ' ').trim()
}

export function teamFeed(status, abbr) {
  const teams = status?.teams || {}
  for (const key of abbrKeys(abbr)) if (teams[key]) return teams[key]
  return null
}

function espnId(value) {
  return /^\d+$/.test(String(value || '')) ? String(value) : ''
}

export function classifyStatus(text) {
  const lower = String(text || '').trim().toLowerCase()
  if (!lower || lower === 'active' || lower === 'probable' || lower === 'none listed' || lower === 'healthy' || lower === 'unknown') return null
  if (isRuledOutText(lower)) return 'out'
  if (/\bquestionable\b/.test(lower)) return 'questionable'
  return null
}

function isRuledOutText(lower) {
  if (lower === 'active' || lower === 'questionable' || lower === 'probable') return false
  if (/^(out|doubtful|inactive|ir)\b/.test(lower)) return true
  if (/\b(out|doubtful|inactive)\b/.test(lower) || /\bir\b/.test(lower)) return true
  if (lower.includes('injured reserve') || lower.includes('reserve/injured') || lower.includes('pup') || lower.includes('physically unable')) return true
  if (/\bsuspended\b/.test(lower) || /\bretired\b/.test(lower)) return true
  return false
}

export function classifyPlayerFields(status, injury, outFlag = false) {
  if (outFlag === true) return 'out'
  const left = classifyStatus(status)
  const right = classifyStatus(injury)
  if (left === 'out' || right === 'out') return 'out'
  if (left === 'questionable' || right === 'questionable') return 'questionable'
  return null
}

function shortAbbr(value) {
  const raw = String(value || '').trim()
  return /^[A-Za-z]{2,3}$/.test(raw) ? raw.toUpperCase() : ''
}

function sheetLists(sheets) {
  if (!sheets) return { rb: [], usage: [] }
  if (Array.isArray(sheets)) return { rb: sheets, usage: [] }
  return { rb: sheets.rb || [], usage: sheets.usage || [] }
}

function learnNames(sheets, teams) {
  const map = new Map()
  for (const team of Object.values(teams || {})) {
    if (team?.abbr && team?.name) map.set(normName(team.name), String(team.abbr).toUpperCase())
  }
  const abbrByPlayer = new Map()
  for (const row of sheets.rb) {
    const abbr = shortAbbr(row?.team)
    if (abbr && row?.name) abbrByPlayer.set(normName(row.name), abbr)
  }
  for (const row of sheets.usage) {
    const abbr = abbrByPlayer.get(normName(row?.name))
    const full = normName(row?.team)
    if (abbr && full && full.length > 3) map.set(full, abbr)
  }
  return map
}

function teamOf(value, names) {
  return shortAbbr(value) || names.get(normName(value)) || ''
}

function blankIndex() {
  return { byId: new Map(), byKey: new Map() }
}

function remember(index, row) {
  const name = normName(row?.name)
  if (!name || (row.state !== 'out' && row.state !== 'questionable')) return
  const id = espnId(row.id)
  const teams = abbrKeys(row.team)
  const keys = teams.length ? teams.map(team => `${team}|${name}`) : [`|${name}`]
  const prior = (id && index.byId.get(id)) || index.byKey.get(keys[0]) || null
  const state = prior?.state === 'out' || row.state === 'out' ? 'out' : 'questionable'
  const entry = {
    name: row.name,
    team: row.team || prior?.team || '',
    id: id || prior?.id || '',
    state,
    status: state === 'out' ? (row.state === 'out' ? row.status || prior?.status || 'Out' : prior?.status || 'Out') : (row.status || prior?.status || 'Questionable'),
  }
  if (entry.id) index.byId.set(entry.id, entry)
  for (const key of keys) index.byKey.set(key, entry)
  if (prior?.id && prior.id !== entry.id) index.byId.set(prior.id, entry)
}

function liveRows(status) {
  const rows = []
  for (const [abbr, team] of Object.entries(status?.teams || {})) {
    for (const player of team?.out || []) {
      rows.push({
        name: player?.name,
        team: player?.team || team?.abbr || abbr,
        id: player?.id,
        state: 'out',
        status: player?.status || 'Out',
      })
    }
  }
  return rows
}

function activeRows(status) {
  const rows = []
  for (const [abbr, team] of Object.entries(status?.teams || {})) {
    for (const player of team?.active || []) {
      rows.push({
        name: player?.name,
        team: player?.team || team?.abbr || abbr,
        id: player?.id,
        state: 'active',
        status: 'Active',
      })
    }
  }
  return rows
}

function forget(index, row) {
  const name = normName(row?.name)
  if (!name) return
  const id = espnId(row.id)
  if (id && index.byId.get(id) && normName(index.byId.get(id).name) === name) index.byId.delete(id)
  for (const team of abbrKeys(row.team).length ? abbrKeys(row.team) : ['']) {
    const key = `${team}|${name}`
    const prior = index.byKey.get(key)
    if (prior && normName(prior.name) === name) index.byKey.delete(key)
  }
}

function rosterRows(roster, teams) {
  const abbrById = new Map()
  for (const team of Object.values(teams || {})) {
    if (team?.id != null && team?.abbr) abbrById.set(String(team.id), String(team.abbr).toUpperCase())
  }
  const rows = []
  for (const player of Object.values(roster || {})) {
    const state = classifyPlayerFields(player?.status, player?.injury)
    if (!state) continue
    rows.push({
      name: player.name,
      team: abbrById.get(String(player.teamId)) || shortAbbr(player.team?.abbr || player.team) || '',
      id: player.id,
      state,
      status: state === 'out' ? (player.status || player.injury || 'Out') : 'Questionable',
    })
  }
  return rows
}

function savedRows(sheets, names) {
  const rows = []
  for (const row of [...sheets.rb, ...sheets.usage]) {
    const state = classifyPlayerFields(row?.injury, '', row?.out === true)
    if (!state || !row?.name) continue
    rows.push({
      name: row.name,
      team: teamOf(row.team, names),
      id: row.id || row.espnId || '',
      state,
      status: state === 'out' ? (row.injury || 'Out') : (row.injury || 'Questionable'),
    })
  }
  return rows
}

export function availabilityBook({ status = null, roster = null, teams = null, sheets = null } = {}) {
  const lists = sheetLists(sheets)
  const names = learnNames(lists, teams)
  const index = blankIndex()
  for (const row of [...liveRows(status), ...rosterRows(roster, teams), ...savedRows(lists, names)]) remember(index, row)
  // The injury report's Active line wins over a stale Questionable or Out tag.
  for (const row of activeRows(status)) forget(index, row)
  return { kind: 'availability', byId: index.byId, byKey: index.byKey }
}

function personTeam(person) {
  if (!person || typeof person === 'string') return ''
  if (typeof person.team === 'string') return person.team
  return person.team?.abbr || person.t || person.offense?.abbr || ''
}

function personName(person) {
  if (!person) return ''
  if (typeof person === 'string') return person
  if (typeof person.player === 'string') return person.player
  return person.name || person.n || person.playerName || person.player?.name || ''
}

export function resolveAvailability(person, sources) {
  if (!person || !sources) return null
  const index = sources.kind === 'availability' ? sources : sources.teams ? availabilityBook({ status: sources }) : null
  if (!index) return null
  const id = espnId(person.id || person.espnId)
  if (id && index.byId.has(id)) return index.byId.get(id)
  const name = normName(personName(person))
  if (!name) return null
  const teams = abbrKeys(personTeam(person))
  if (teams.length) {
    for (const team of teams) {
      const hit = index.byKey.get(`${team}|${name}`)
      if (hit) return hit
    }
    const aliasHits = []
    for (const team of teams) {
      for (const alt of aliasNames(name)) {
        const hit = index.byKey.get(`${team}|${alt}`)
        if (hit) aliasHits.push(hit)
      }
    }
    const unique = []
    for (const hit of aliasHits) {
      const same = unique.some(item => item === hit || (item.id && item.id === hit.id) || normName(item.name) === normName(hit.name))
      if (!same) unique.push(hit)
    }
    return unique.length === 1 ? unique[0] : null
  }
  return null
}

export function isOutPlayer(person, sources) {
  return resolveAvailability(person, sources)?.state === 'out'
}

export function availabilityTag(person, sources) {
  const state = resolveAvailability(person, sources)?.state
  if (state === 'out') return 'OUT'
  if (state === 'questionable') return 'Q'
  return ''
}

function playerPerson(player) {
  return {
    name: personName(player),
    team: personTeam(player),
    id: player?.id || player?.espnId || '',
  }
}

export function playerIsOut(player, sources) {
  if (!player) return false
  if (isOutPlayer(playerPerson(player), sources)) return true
  return classifyPlayerFields(player.status, player.injury, player.out === true) === 'out'
}

export function decorateProjection(player, sources) {
  if (!player || typeof player !== 'object') return player
  const fromBook = resolveAvailability(playerPerson(player), sources)?.state || null
  const fromSelf = classifyPlayerFields(player.status, player.injury, player.out === true)
  const state = fromBook === 'out' || fromSelf === 'out' ? 'out' : fromBook === 'questionable' || fromSelf === 'questionable' ? 'questionable' : null
  if (state === 'questionable') return { ...player, availabilityState: 'questionable', availabilityTag: 'Q' }
  if (state !== 'out') return player
  const stats = {}
  for (const [key, stat] of Object.entries(player.stats || {})) {
    stats[key] = stat && typeof stat === 'object' ? { ...stat, projection: 0 } : stat
  }
  return { ...player, stats, unavailable: true, availabilityState: 'out', availabilityTag: 'OUT' }
}

function isTeamLeg(entry) {
  return entry?.kind === 'ml' || entry?.kind === 'team' || entry?.pos === 'TEAM' || entry?.type === 'outcome' || entry?.market === 'ML'
}

export function personFrom(entry) {
  if (!entry || typeof entry === 'string') return { name: entry || '', team: '', id: '' }
  const player = entry.player
  const name = typeof player === 'string'
    ? player
    : player?.name || entry.playerName || entry.name || entry.n || ''
  const team = (typeof entry.team === 'string' ? entry.team : entry.team?.abbr)
    || entry.t
    || player?.team?.abbr
    || entry.offense?.abbr
    || ''
  const id = entry.espnId || entry.e || (player && typeof player === 'object' ? player.espnId || player.id : '') || ''
  return { name, team, id }
}

export function dropOutLegs(legs, sources) {
  const kept = []
  const removed = []
  for (const leg of legs || []) {
    if (!leg || isTeamLeg(leg)) {
      if (leg) kept.push(leg)
      continue
    }
    const person = personFrom(leg)
    if (isOutPlayer(person, sources)) removed.push({ name: person.name, team: person.team })
    else kept.push(leg)
  }
  return { legs: kept, removed }
}

export function dropOutPlayers(players, sources, fields = {}) {
  const nameKey = fields.name || 'name'
  const teamKey = fields.team || 'team'
  const removed = []
  const kept = []
  for (const player of players || []) {
    const name = player?.[nameKey]
    const team = player?.[teamKey]
    const id = fields.id ? player?.[fields.id] : (player?.id || player?.espnId || player?.e || '')
    if (isOutPlayer({ name, team, id }, sources)) removed.push({ name, team })
    else kept.push(player)
  }
  return { players: kept, removed }
}

export function removedLabel(removed) {
  if (!removed?.length) return ''
  const names = [...new Set(removed.map(row => row?.name).filter(Boolean))]
  return names.length ? `${REMOVED_WORDING} · ${names.join(', ')}` : REMOVED_WORDING
}

function americanToDecimal(american) {
  const price = Number(american)
  return price > 0 ? 1 + price / 100 : 1 + 100 / -price
}

function decimalToAmerican(decimal) {
  return decimal >= 2 ? `+${Math.round((decimal - 1) * 100)}` : `-${Math.round(100 / (decimal - 1))}`
}

function round4(value) {
  return Math.round(value * 10000) / 10000
}

export function repriceCard(card, legsById, sources, corr = null) {
  const resolved = (card?.legs || []).map(leg => (typeof leg === 'string' ? legsById?.get?.(leg) : leg)).filter(Boolean)
  const { legs, removed } = dropOutLegs(resolved, sources)
  if (!removed.length) return { card, removed, hidden: false }
  if (legs.length < 2) return { card: null, removed, hidden: true }
  const probs = legs.map(leg => Number(leg.p ?? leg.hit ?? leg.confidence))
  const independent = probs.every(Number.isFinite) ? round4(probs.reduce((product, prob) => product * prob, 1)) : card.independent ?? card.combined
  const table = corr && typeof corr === 'object' ? corr : {}
  const games = new Set(legs.map(leg => leg?.gameId).filter(id => id != null && id !== ''))
  let combined = independent
  if (games.size <= 1 && Object.keys(table).length && probs.every(Number.isFinite)) {
    const adjusted = rankingProbability(legs.map(leg => ({
      id: leg.id,
      p: Number(leg.p ?? leg.hit ?? leg.confidence),
      gameId: leg.gameId,
    })), table)
    if (Number.isFinite(adjusted)) combined = round4(adjusted)
  }
  const prices = legs.map(leg => Number(leg.price))
  const priced = prices.length > 0 && prices.every(price => Number.isFinite(price) && price !== 0)
  const payout = priced ? decimalToAmerican(prices.reduce((decimal, price) => decimal * americanToDecimal(price), 1)) : null
  const ids = (card.legs || []).every(leg => typeof leg === 'string')
  return {
    card: {
      ...card,
      legs: ids ? legs.map(leg => leg.id) : legs,
      combined,
      independent,
      all_priced: priced,
      payout,
      removedOut: removed,
    },
    removed,
    hidden: false,
  }
}

export function applyOutToGame(game, sources) {
  if (!game) return { game, removed: [] }
  const { legs, removed } = dropOutLegs(game.legs || [], sources)
  const byId = new Map((game.legs || []).filter(leg => leg?.id).map(leg => [leg.id, leg]))
  const corr = game.corr && typeof game.corr === 'object' ? game.corr : {}
  const cards = []
  for (const card of game.safe_overlap_cards || []) {
    const result = repriceCard(card, byId, sources, corr)
    if (!result.hidden && result.card) cards.push(result.card)
  }
  let parlays = game.parlays
  if (parlays && typeof parlays === 'object') {
    parlays = Object.fromEntries(Object.entries(parlays).map(([key, parlay]) => {
      if (!parlay || typeof parlay !== 'object' || !Array.isArray(parlay.legs)) return [key, parlay]
      const result = repriceCard(parlay, byId, sources, corr)
      if (result.hidden) return [key, { ...parlay, legs: [], hidden: true, removedOut: result.removed }]
      return [key, result.card]
    }))
  }
  return {
    game: { ...game, legs, safe_overlap_cards: cards, parlays },
    removed,
  }
}

/** Starters-only: QB2/QB3 and any quarterback who is not QB1 stay off Touchdowns. */
export function isBackupQuarterback(pick) {
  if (!pick || typeof pick !== 'object') return false
  const role = String(pick.role || '').trim()
  const position = String(pick.position || '').trim().toUpperCase()
  if (/^QB1$/i.test(role)) return false
  if (/^QB[2-9]/i.test(role)) return true
  return position === 'QB'
}

export function stripTouchdownGame(game, sources) {
  if (!game) return { game, removed: [] }
  const removed = []
  const keep = value => {
    const list = Array.isArray(value) ? value : value ? [value] : []
    const kept = []
    for (const pick of list) {
      if (!pick) continue
      if (isBackupQuarterback(pick)) continue
      if (isOutPlayer({ name: pick.player, team: pick.team, id: pick.espnId || pick.e || pick.id }, sources)) removed.push({ name: pick.player, team: pick.team })
      else kept.push(pick)
    }
    if (Array.isArray(value)) return kept
    return kept[0] || null
  }
  return {
    game: {
      ...game,
      sides: (game.sides || []).map(side => ({
        ...side,
        rows: (side.rows || []).map(row => ({
          ...row,
          confident: keep(row.confident),
          relativelySafe: keep(row.relativelySafe),
          upside: keep(row.upside),
        })),
      })),
    },
    removed,
  }
}

export function tagTouchdownGame(game, sources) {
  if (!game) return game
  const mark = pick => {
    if (!pick) return pick
    const tag = availabilityTag({ name: pick.player, team: pick.team, id: pick.espnId || pick.e || pick.id }, sources)
    const self = classifyStatus(pick.status)
    if (tag !== 'Q' && self !== 'questionable') return pick
    if (/questionable/i.test(pick.status || '')) return pick
    return { ...pick, status: 'Questionable' }
  }
  const mapList = value => (Array.isArray(value) ? value.map(mark) : mark(value))
  return {
    ...game,
    sides: (game.sides || []).map(side => ({
      ...side,
      rows: (side.rows || []).map(row => ({
        ...row,
        confident: mapList(row.confident),
        relativelySafe: mapList(row.relativelySafe),
        upside: mapList(row.upside),
      })),
    })),
  }
}
