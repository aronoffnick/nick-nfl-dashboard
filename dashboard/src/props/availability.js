// Render-time filter for the injury feed. Questionable players stay. Anyone the
// feed lists as out, inactive, doubtful, or IR is dropped. A saved parlay is
// repriced from the legs that remain, or hidden when it is no longer a parlay.
import { normName } from './parlayBoard.js'

const ALIAS = { WSH: 'WAS', WAS: 'WSH', LA: 'LAR', LAR: 'LA', JAC: 'JAX', JAX: 'JAC' }

export function abbrKeys(abbr) {
  const key = String(abbr || '').trim().toUpperCase()
  if (!key) return []
  const alt = ALIAS[key]
  return alt ? [key, alt] : [key]
}

export function teamFeed(status, abbr) {
  const teams = status?.teams || {}
  for (const key of abbrKeys(abbr)) if (teams[key]) return teams[key]
  return null
}

function espnId(value) {
  return /^\d+$/.test(String(value || '')) ? String(value) : ''
}

export function isOutPlayer(person, status) {
  if (!person || !status?.teams) return false
  const id = espnId(person.id)
  const name = normName(person.name || '')
  if (!id && !name) return false
  const keys = abbrKeys(person.team)
  const buckets = keys.length
    ? keys.map(key => status.teams[key]).filter(Boolean)
    : Object.values(status.teams)
  for (const team of buckets) {
    for (const player of team?.out || []) {
      if (id && espnId(player.id) === id) return true
      if (name && normName(player.name) === name) return true
    }
  }
  return false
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
  const id = entry.espnId || (player && typeof player === 'object' ? player.id : '') || ''
  return { name, team, id }
}

export function dropOutLegs(legs, status) {
  const kept = []
  const removed = []
  for (const leg of legs || []) {
    if (!leg || isTeamLeg(leg)) {
      if (leg) kept.push(leg)
      continue
    }
    const person = personFrom(leg)
    if (isOutPlayer(person, status)) removed.push({ name: person.name, team: person.team })
    else kept.push(leg)
  }
  return { legs: kept, removed }
}

export function dropOutPlayers(players, status, fields = {}) {
  const nameKey = fields.name || 'name'
  const teamKey = fields.team || 'team'
  const removed = []
  const kept = []
  for (const player of players || []) {
    const name = player?.[nameKey]
    const team = player?.[teamKey]
    if (isOutPlayer({ name, team, id: player?.id }, status)) removed.push({ name, team })
    else kept.push(player)
  }
  return { players: kept, removed }
}

export function removedLabel(removed) {
  if (!removed?.length) return ''
  const names = [...new Set(removed.map(row => row?.name).filter(Boolean))]
  return names.length ? `removed: player out · ${names.join(', ')}` : 'removed: player out'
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

export function repriceCard(card, legsById, status) {
  const resolved = (card?.legs || []).map(leg => (typeof leg === 'string' ? legsById?.get?.(leg) : leg)).filter(Boolean)
  const { legs, removed } = dropOutLegs(resolved, status)
  if (!removed.length) return { card, removed, hidden: false }
  if (legs.length < 2) return { card: null, removed, hidden: true }
  const probs = legs.map(leg => Number(leg.p ?? leg.hit ?? leg.confidence))
  const combined = probs.every(Number.isFinite) ? round4(probs.reduce((product, prob) => product * prob, 1)) : card.combined
  const prices = legs.map(leg => Number(leg.price))
  const priced = prices.length > 0 && prices.every(price => Number.isFinite(price) && price !== 0)
  const payout = priced ? decimalToAmerican(prices.reduce((decimal, price) => decimal * americanToDecimal(price), 1)) : null
  const ids = (card.legs || []).every(leg => typeof leg === 'string')
  return {
    card: {
      ...card,
      legs: ids ? legs.map(leg => leg.id) : legs,
      combined,
      independent: combined,
      all_priced: priced,
      payout,
      removedOut: removed,
    },
    removed,
    hidden: false,
  }
}

export function applyOutToGame(game, status) {
  if (!game) return { game, removed: [] }
  const { legs, removed } = dropOutLegs(game.legs || [], status)
  const byId = new Map((game.legs || []).filter(leg => leg?.id).map(leg => [leg.id, leg]))
  const cards = []
  for (const card of game.safe_overlap_cards || []) {
    const result = repriceCard(card, byId, status)
    if (!result.hidden && result.card) cards.push(result.card)
  }
  let parlays = game.parlays
  if (parlays && typeof parlays === 'object') {
    parlays = Object.fromEntries(Object.entries(parlays).map(([key, parlay]) => {
      if (!parlay || typeof parlay !== 'object' || !Array.isArray(parlay.legs)) return [key, parlay]
      const result = repriceCard(parlay, byId, status)
      if (result.hidden) return [key, { ...parlay, legs: [], hidden: true, removedOut: result.removed }]
      return [key, result.card]
    }))
  }
  return {
    game: { ...game, legs, safe_overlap_cards: cards, parlays },
    removed,
  }
}

export function stripTouchdownGame(game, status) {
  if (!game) return { game, removed: [] }
  const removed = []
  const keep = value => {
    const list = Array.isArray(value) ? value : value ? [value] : []
    const kept = []
    for (const pick of list) {
      if (pick && isOutPlayer({ name: pick.player, team: pick.team, id: pick.id }, status)) removed.push({ name: pick.player, team: pick.team })
      else if (pick) kept.push(pick)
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
