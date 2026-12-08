// A saved pick's team and its margin have to name the same side.
// Signed margins are home-positive: positive is the home team, negative the away team.

const SOURCE_RANK = { blended: 0, model: 1, score: 2 }
export const MARGIN_MATCH_TOLERANCE = 0.051

export function canonTeam(abbr) {
  const key = String(abbr || '').toUpperCase()
  if (!key) return ''
  if (key === 'WAS' || key === 'WSH') return 'WSH'
  if (key === 'LA' || key === 'LAR') return 'LAR'
  if (key === 'JAC') return 'JAX'
  return key
}

function finite(value) {
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

/**
 * The team a stored margin belongs to, or null when no signed source is close.
 * `blendedMargin` and `modelMargin` are home-positive. `homePoints - awayPoints`
 * is the yardage score from the home side. The closest source wins.
 */
export function marginOwner(row) {
  const away = canonTeam(row?.away)
  const home = canonTeam(row?.home)
  const margin = finite(row?.margin)
  if (!away || !home || margin == null) return null
  const candidates = []
  const add = (signed, source) => {
    if (signed == null) return
    candidates.push({
      team: signed >= 0 ? home : away,
      source,
      diff: Math.abs(Math.abs(signed) - margin),
    })
  }
  add(finite(row.blendedMargin), 'blended')
  add(finite(row.modelMargin), 'model')
  const awayPoints = finite(row.awayPoints)
  const homePoints = finite(row.homePoints)
  if (awayPoints != null && homePoints != null) add(homePoints - awayPoints, 'score')
  if (!candidates.length) return null
  candidates.sort((left, right) => left.diff - right.diff || SOURCE_RANK[left.source] - SOURCE_RANK[right.source])
  const best = candidates[0]
  if (best.diff > MARGIN_MATCH_TOLERANCE) return null
  return best
}

function resultInStyle(previous, won) {
  const text = String(previous ?? '')
  if (!text || /^pending$/i.test(text)) return previous ?? null
  if (won) return text.length === 1 ? 'W' : 'Win'
  return text.length === 1 ? 'L' : 'Loss'
}

/**
 * The stored team follows the signed margin. The margin number stays.
 * A final score regrades the result when the team changes.
 * `signed` carries modelMargin, blendedMargin, the yardage points, team ids, and the final score.
 */
export function alignStoredPick(row, signed = {}) {
  if (!row || typeof row !== 'object') return row
  const view = {
    away: row.away ?? signed.away,
    home: row.home ?? signed.home,
    margin: row.margin,
    blendedMargin: signed.blendedMargin ?? row.blendedMargin,
    modelMargin: signed.modelMargin ?? row.modelMargin,
    awayPoints: signed.awayPoints ?? row.awayPoints,
    homePoints: signed.homePoints ?? row.homePoints,
  }
  const owner = marginOwner(view)
  if (!owner) return row
  const storedTeam = canonTeam(row.winnerAbbr || row.team || row.favorite)
  if (!storedTeam || storedTeam === owner.team) return row
  const next = { ...row }
  if (row.winnerAbbr) next.winnerAbbr = owner.team
  else if (row.team) next.team = owner.team
  else next.favorite = owner.team
  const away = canonTeam(view.away)
  const home = canonTeam(view.home)
  if (row.winnerAbbr) {
    if (owner.team === home && (signed.homeId != null || row.homeId != null)) next.winnerId = signed.homeId ?? row.homeId
    else if (owner.team === away && (signed.awayId != null || row.awayId != null)) next.winnerId = signed.awayId ?? row.awayId
  }
  const awayScore = finite(signed.awayScore)
  const homeScore = finite(signed.homeScore)
  if (awayScore != null && homeScore != null && awayScore !== homeScore && next.result && !/^pending$/i.test(String(next.result))) {
    const winner = awayScore > homeScore ? away : home
    next.result = resultInStyle(row.result, owner.team === winner)
  }
  return next
}

/** Null when the stored team matches the margin's team, or the margin names nobody. */
export function pickTeamMismatch(row) {
  const owner = marginOwner(row)
  if (!owner) return null
  const storedTeam = canonTeam(row?.winnerAbbr || row?.team || row?.favorite)
  if (!storedTeam || storedTeam === owner.team) return null
  return {
    storedTeam,
    marginTeam: owner.team,
    source: owner.source,
    margin: finite(row.margin),
  }
}
