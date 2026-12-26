// Value edge of the displayed Winner / Margin pick versus the market spread.
// Sign convention: edge = projected win margin + the picked team's spread.
// Favorite SEA -3.5 and a 6.5-point SEA pick is +3.0. Underdog +3.5 and a
// 2.0-point underdog pick is +5.5. Missing spread or no pick stays neutral.

export const EDGE_NEUTRAL = 1.5
export const EDGE_STRONG = 3.5

function finite(value) {
  if (value == null || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

export function displayedPickSide(game, frozen) {
  const pick = frozen?.pick
  if (pick) {
    if (pick.modelOnly || pick.pickType === 'no-pick' || pick.tie || !(Number(pick.margin) >= 0.5) || !pick.winnerAbbr) {
      return null
    }
    return { abbr: pick.winnerAbbr, margin: Number(pick.margin) }
  }
  if (!game || game.modelOnly || game.pickType === 'no-pick' || !game.winner?.abbr || !(Number(game.margin) >= 0.5)) {
    return null
  }
  return { abbr: game.winner.abbr, margin: Number(game.margin) }
}

/** Picked team's spread: negative when that team is favored. */
export function pickedTeamSpread(game, homeLine, winnerAbbr) {
  const line = finite(homeLine)
  if (line == null || !game || !winnerAbbr) return null
  const home = String(game.home?.abbr || '').toUpperCase()
  const away = String(game.away?.abbr || '').toUpperCase()
  const pick = String(winnerAbbr).toUpperCase()
  if (pick === home) return line
  if (pick === away) return -line
  return null
}

/**
 * Model value edge in points for the picked team.
 * Positive means the projection beats the spread; negative means the line is steep.
 */
export function spreadEdge(game, frozen, homeLine) {
  const pick = displayedPickSide(game, frozen)
  if (!pick) return null
  const spread = pickedTeamSpread(game, homeLine, pick.abbr)
  if (spread == null) return null
  return Math.round((pick.margin + spread) * 10) / 10
}

export function spreadEdgeTier(edge) {
  const value = finite(edge)
  if (value == null) return 'neutral'
  if (value >= EDGE_STRONG) return 'strong'
  if (value > EDGE_NEUTRAL) return 'moderate'
  if (value < -EDGE_NEUTRAL) return 'steep'
  return 'neutral'
}

export function spreadEdgeClass(edge) {
  const tier = spreadEdgeTier(edge)
  if (tier === 'strong') return 'edge-strong'
  if (tier === 'moderate') return 'edge-value'
  return ''
}

export function spreadEdgeTitle(edge) {
  const value = finite(edge)
  if (value == null) return ''
  const shown = `${value > 0 ? '+' : ''}${value.toFixed(1)}`
  return `Proj vs Spread: ${shown} pts`
}
