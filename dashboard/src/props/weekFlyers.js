// Week-wide Flyers list. Rows come from breakoutFlyerRows (the in-game board).
// This file only flattens, prices, dedupes, and sorts. It does not own thresholds.
import { normName, playerIsOut } from '../availability.js'
import { scatterAbbrev } from './scatterCheck.js'

const YARD_MARKETS = new Set(['passYds', 'rushYds', 'recYds', 'rec'])

export function marketForFlyer(statKey, line) {
  if (YARD_MARKETS.has(statKey)) return statKey
  if (statKey === 'totalTD' || statKey === 'rushTD' || statKey === 'passTD') {
    return Number(line) >= 2 ? 'td2' : 'atd'
  }
  return null
}

function teamKey(abbr) {
  return scatterAbbrev(String(abbr || '').trim().toUpperCase())
}

function priceGapOk(threshold, line) {
  const rung = Number(threshold)
  const shown = Number(line)
  if (!Number.isFinite(rung) || !Number.isFinite(shown)) return false
  const gap = Math.abs(rung - shown)
  if (gap <= 0.5) return true
  return gap <= 10 || gap / Math.max(Math.abs(shown), 1) <= 0.15
}

function closerPrice(current, candidate, line) {
  const currentGap = Math.abs(Number(current.threshold) - Number(line))
  const nextGap = Math.abs(Number(candidate.threshold) - Number(line))
  if (Number.isFinite(nextGap) && (!Number.isFinite(currentGap) || nextGap < currentGap)) return candidate
  return current
}

export function pricedFlyerFor(row, pricedRows) {
  const market = marketForFlyer(row.statKey, row.line)
  if (!market || !row.player) return null
  const name = normName(row.player)
  const team = teamKey(row.team)
  const matches = (pricedRows || []).filter(priced =>
    normName(priced.name) === name &&
    teamKey(priced.team) === team &&
    priced.market === market &&
    priced.price != null &&
    priced.price !== '')
  if (!matches.length) return null
  if (market === 'atd' || market === 'td2') return matches[0]
  const close = matches.filter(priced => priceGapOk(priced.threshold, row.line))
  if (!close.length) return null
  return close.reduce((best, priced) => closerPrice(best, priced, row.line))
}

export function attachFlyerPrices(rows, pricedRows) {
  return (rows || []).map(row => {
    const priced = pricedFlyerFor(row, pricedRows)
    if (!priced) return { ...row, price: null, book: null, pricedThreshold: null, pricedMarket: null }
    return {
      ...row,
      price: priced.price,
      book: priced.book || '',
      pricedThreshold: priced.threshold ?? null,
      pricedMarket: priced.market,
    }
  })
}

export function flyerRowKey(row) {
  if (row?.player) return `${normName(row.player)}|${row.statKey}`
  return `theme|${row?.gameId || ''}|${row?.teamId || ''}|${row?.position || ''}|${row?.statKey || ''}`
}

function betterFlyer(candidate, current) {
  const rate = (candidate.rate ?? -1) - (current.rate ?? -1)
  if (rate) return rate > 0
  const hits = (candidate.hits ?? 0) - (current.hits ?? 0)
  if (hits) return hits > 0
  return String(candidate.player || '').localeCompare(String(current.player || '')) < 0
}

export function dedupeFlyerRows(rows) {
  const best = new Map()
  for (const row of rows || []) {
    const key = flyerRowKey(row)
    const prev = best.get(key)
    if (!prev || betterFlyer(row, prev)) best.set(key, row)
  }
  return [...best.values()]
}

export function sortFlyerRows(rows) {
  return [...(rows || [])].sort((a, b) =>
    (b.rate ?? -1) - (a.rate ?? -1) ||
    (b.hits ?? 0) - (a.hits ?? 0) ||
    (b.similarity ?? -1) - (a.similarity ?? -1) ||
    String(a.player || '').localeCompare(String(b.player || '')) ||
    String(a.statTitle || '').localeCompare(String(b.statTitle || '')))
}

export function filterWeekFlyers(rows, { team = 'all', position = 'all' } = {}) {
  return (rows || []).filter(row => {
    if (team !== 'all' && row.team !== team && row.teamId !== team) return false
    if (position !== 'all' && row.position !== position) return false
    return true
  })
}

export function presentFlyerRow(item, matchup) {
  const theme = item?.theme || {}
  const view = item?.view || {}
  const closest = view.closest || null
  const spec = theme.spec || {}
  return {
    player: closest?.name || '',
    playerId: closest?.id || '',
    team: closest?.team?.abbr || theme.offense?.abbr || '',
    teamId: theme.offense?.id || '',
    teamName: theme.offense?.name || '',
    position: theme.position || '',
    opponent: theme.defense?.abbr || '',
    opponentName: theme.defense?.name || '',
    gameId: matchup?.id || '',
    away: matchup?.away?.abbr || '',
    home: matchup?.home?.abbr || '',
    kickoff: matchup?.date || '',
    statKey: spec.key || '',
    statTitle: spec.title || '',
    line: view.line,
    rate: view.rate,
    hits: view.hits,
    n: view.n,
    similarity: closest?.similarity ?? null,
    status: closest?.status || '',
    injury: closest?.injury || '',
    out: closest?.out === true,
    evidence: closest ? (item.evidence || '') : '',
    note: view.note || '',
    availabilityTag: closest?.availabilityTag || '',
    flag: view.decision?.flag || '',
    roleNote: view.decision?.note || '',
    tier: theme.tier || '',
    week: theme.week,
    price: null,
    book: null,
    pricedThreshold: null,
    pricedMarket: null,
  }
}

/** Same Out / Doubtful / Inactive / IR rule as the in-game board. Questionable stays. */
export function keepFlyerRow(row, book) {
  if (!row?.player && !row?.name) return true
  return !playerIsOut({
    name: row.player || row.name,
    id: row.playerId || row.espnId,
    team: row.team,
    status: row.status,
    injury: row.injury,
    out: row.out,
  }, book)
}

export function aggregateWeekFlyers({ matchups, rowsForMatchup, pricedRows }) {
  const presented = []
  for (const matchup of matchups || []) {
    if (!matchup?.away || !matchup?.home) continue
    let shown = []
    try {
      shown = rowsForMatchup(matchup) || []
    } catch {
      shown = []
    }
    for (const item of shown) presented.push(presentFlyerRow(item, matchup))
  }
  return sortFlyerRows(dedupeFlyerRows(attachFlyerPrices(presented, pricedRows)))
}

export function formatAmerican(price) {
  if (price == null || price === '') return ''
  const text = String(price).trim()
  if (/^[+-]\d/.test(text)) return text
  const n = Number(text)
  if (!Number.isFinite(n) || n === 0) return ''
  return n > 0 ? `+${n}` : String(n)
}

export function flyerPriceText(row) {
  const odds = formatAmerican(row?.price)
  if (!odds) return ''
  const book = row.book && row.book !== 'Model' ? ` ${row.book}` : ''
  const pricedLine = row.pricedThreshold
  const showLine = pricedLine != null && Number(pricedLine) !== Number(row.line) && YARD_MARKETS.has(row.pricedMarket)
  return `${odds}${book}${showLine ? ` · ${pricedLine}+` : ''}`
}

export function kickoffEt(iso) {
  const when = new Date(iso || '')
  if (!Number.isFinite(when.getTime())) return ''
  const text = when.toLocaleString('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
  return `${text} ET`
}
