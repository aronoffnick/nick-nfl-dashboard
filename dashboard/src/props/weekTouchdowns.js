// Week-wide Touchdowns list. Each game is prepared the same way as the in-game
// Touchdowns tab: strip ruled-out players, tag questionable, then coverage-adjust.
import { classifyStatus, normName, stripTouchdownGame, tagTouchdownGame } from '../availability.js'
import { applyCoverage } from './tdCoverage.js'
import { findTdGame, picksOf } from './tdRiskBoard.js'

const SLOTS = [
  ['confident', 'Confident'],
  ['relativelySafe', 'Relatively safe'],
  ['upside', 'Upside'],
]

export function isWeekTouchdownsHash(hash) {
  const path = String(hash || '').replace(/^#/, '').split('?')[0].trim().toLowerCase()
  return path === 'week-touchdowns'
}

export function prepareTouchdownGame(game, book, coverage, tdCoverage, rules, options) {
  const stripped = stripTouchdownGame(game, book)
  const tagged = tagTouchdownGame(stripped.game, book)
  return {
    game: applyCoverage(tagged, coverage, tdCoverage, rules, options),
    removed: stripped.removed || [],
  }
}

function ruledOut(pick) {
  return classifyStatus(pick?.status) === 'out'
}

export function picksFromTouchdownGame(game) {
  const rows = []
  for (const side of game?.sides || []) {
    for (const row of side.rows || []) {
      for (const [slot, label] of SLOTS) {
        for (const pick of picksOf(row[slot])) {
          if (!pick?.player || ruledOut(pick)) continue
          const modelProb = Number(pick.modelProb)
          if (!Number.isFinite(modelProb)) continue
          rows.push({
            player: pick.player,
            team: pick.team || side.offense || '',
            position: pick.position || row.position || '',
            role: pick.role || '',
            prop: pick.prop || '',
            modelProb,
            price: pick.price || '',
            book: pick.book || '',
            estimate: !!pick.estimate,
            status: pick.status || '',
            reason: pick.reason || '',
            espnId: pick.espnId || pick.id || '',
            flavor: pick.flavor || pick.kind || '',
            slot: label,
            offense: side.offense || '',
            defense: side.defense || '',
          })
        }
      }
    }
  }
  return rows
}

export function touchdownRowKey(row) {
  return `${normName(row?.player)}|${String(row?.team || '').trim().toUpperCase()}`
}

function betterTouchdown(candidate, current) {
  if (candidate.modelProb !== current.modelProb) return candidate.modelProb > current.modelProb
  const candidatePrice = candidate.price ? 1 : 0
  const currentPrice = current.price ? 1 : 0
  if (candidatePrice !== currentPrice) return candidatePrice > currentPrice
  return String(candidate.prop || '').localeCompare(String(current.prop || '')) < 0
}

export function dedupeTouchdowns(rows) {
  const best = new Map()
  for (const row of rows || []) {
    if (!row?.player || !Number.isFinite(row.modelProb)) continue
    const key = touchdownRowKey(row)
    const prev = best.get(key)
    if (!prev || betterTouchdown(row, prev)) best.set(key, row)
  }
  return [...best.values()]
}

export function sortTouchdowns(rows) {
  return [...(rows || [])].sort((a, b) =>
    (b.modelProb ?? -1) - (a.modelProb ?? -1) ||
    String(a.player || '').localeCompare(String(b.player || '')) ||
    String(a.prop || '').localeCompare(String(b.prop || '')))
}

export function filterWeekTouchdowns(rows, { team = 'all', position = 'all' } = {}) {
  return (rows || []).filter(row => {
    if (team !== 'all' && row.team !== team) return false
    if (position !== 'all' && row.position !== position) return false
    return true
  })
}

export function aggregateWeekTouchdowns({ file, matchups, book, coverage, tdCoverage, rules, coverageDamp }) {
  const rows = []
  const options = { coverageDamp: coverageDamp ?? 1 }
  for (const matchup of matchups || []) {
    const found = findTdGame(file, matchup?.away?.abbr, matchup?.home?.abbr)
    if (!found) continue
    let prepared
    try {
      prepared = prepareTouchdownGame(found, book, coverage, tdCoverage, rules, options)
    } catch {
      continue
    }
    for (const pick of picksFromTouchdownGame(prepared.game)) {
      rows.push({
        ...pick,
        gameId: matchup.id,
        away: matchup.away?.abbr || '',
        home: matchup.home?.abbr || '',
        kickoff: matchup.date || '',
      })
    }
  }
  return sortTouchdowns(dedupeTouchdowns(rows)).map((row, index) => ({
    ...row,
    id: `${row.gameId}:${touchdownRowKey(row)}`,
    rank: index + 1,
  }))
}
