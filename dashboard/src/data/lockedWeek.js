// A finished week with a locked board file is graded from that file.
// The browser moneyline list is not the weekly record once every game is final.

import { canonAbbr } from '../boardFile.js'

function trackerTeam(abbr) {
  const key = canonAbbr(abbr)
  return key === 'WSH' ? 'WAS' : key
}

function lookupFinal(finals, id) {
  if (!finals) return null
  if (typeof finals.get === 'function') return finals.get(String(id)) || null
  return finals[id] || finals[String(id)] || null
}

function scorePair(final) {
  if (!final) return null
  const away = final.away?.points ?? final.final?.away?.points
  const home = final.home?.points ?? final.final?.home?.points
  const awayPoints = Number(away)
  const homePoints = Number(home)
  if (!Number.isFinite(awayPoints) || !Number.isFinite(homePoints)) return null
  return [awayPoints, homePoints]
}

export function gradeStraightUp(pickAbbr, awayAbbr, homeAbbr, awayPoints, homePoints) {
  if (!Number.isFinite(Number(awayPoints)) || !Number.isFinite(Number(homePoints))) return 'Pending'
  if (Number(awayPoints) === Number(homePoints)) return 'Push'
  const winner = Number(awayPoints) > Number(homePoints) ? awayAbbr : homeAbbr
  const pick = canonAbbr(pickAbbr)
  if (!pick) return 'Pending'
  return canonAbbr(winner) === pick ? 'Win' : 'Loss'
}

/**
 * Rows for a locked week, or [] when the board is missing or any game has no
 * final score. An open week stays on the browser moneyline list.
 */
export function lockedWeekRows(document, finals) {
  const games = Array.isArray(document?.games) ? document.games : []
  if (!games.length) return []
  const scored = games.map(game => ({ game, score: scorePair(lookupFinal(finals, game.id)) }))
  if (scored.some(row => !row.score)) return []
  const season = document.season || 2026
  const week = document.week
  const label = `${season} Week ${week}`
  const rows = []
  for (const { game, score } of scored) {
    const pick = game.pick
    if (!pick || pick.tie || pick.modelOnly || pick.pickType === 'no-pick' || !pick.winnerAbbr) continue
    const [awayPoints, homePoints] = score
    rows.push([String(game.id), {
      week: label,
      weekNumber: Number(week),
      date: game.kickoff || null,
      team: trackerTeam(pick.winnerAbbr),
      teamId: pick.winnerId ?? null,
      matchup: `${game.away} @ ${game.home}`,
      result: gradeStraightUp(pick.winnerAbbr, game.away, game.home, awayPoints, homePoints),
      margin: pick.margin,
      locked: true,
      source: 'locked-board',
    }])
  }
  return rows
}

/** Drop browser rows for a locked week and use the locked board rows instead. */
export function overlayLockedEntries(entries, lockedRows) {
  const locked = [...(lockedRows || [])]
  if (!locked.length) return [...(entries || [])]
  const ids = new Set(locked.map(([id]) => String(id)))
  const weeks = new Set(locked.map(([, row]) => row.week))
  const kept = (entries || []).filter(([id, item]) => !ids.has(String(id)) && !weeks.has(item?.week))
  return [...kept, ...locked]
}

export function countRecord(entries) {
  const tally = { Win: 0, Loss: 0, Push: 0, Pending: 0 }
  for (const [, item] of entries || []) {
    if (Object.prototype.hasOwnProperty.call(tally, item?.result)) tally[item.result] += 1
  }
  return { wins: tally.Win, losses: tally.Loss, pushes: tally.Push, pending: tally.Pending }
}
