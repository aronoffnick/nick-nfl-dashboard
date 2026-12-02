// Bet generator: builds the top parlays for a chosen leg count, team(s), position and odds range
// from the game-day leg pool in parlays-wkN.json. Only legs with a saved getoddy snapshot price are used.
// Same-game parlays rank by the correlation-adjusted hit chance. Feature weights scale that
// rank only while pipeline/feature-weights.json is enabled and a weight is non-zero.
import { annotateValue, attachSiblingOpposite, isMismatchLeg } from './annotateValue.js'
import { isOutPlayer } from './availability.js'
import { resolveWeights, weightsActive } from './featureRank.js'
import { rejectionReason, scoreParlay } from './generatorFilters.js'
import { correlatedHit, rankingProbability } from './parlayHit.js'

export { correlatedHit, rankingProbability }
export const POSITIONS = ['All positions', 'QB', 'RB', 'WR', 'TE']

export function americanToDecimal(american) {
  const a = Number(american)
  return a > 0 ? 1 + a / 100 : 1 + 100 / -a
}
export function decimalToAmerican(decimal) {
  return decimal >= 2 ? `+${Math.round((decimal - 1) * 100)}` : `-${Math.round(100 / (decimal - 1))}`
}
function parseOdds(value) {
  if (value == null || String(value).trim() === '') return null
  const n = Number(String(value).trim().replace(/^\+/, ''))
  return Number.isFinite(n) && Math.abs(n) >= 100 ? n : NaN
}

// Pool filtering. Returns { legs, excluded } where excluded counts why legs were left out.
export function generatorPool(game, { teams, position = 'All positions', includeTD = false, unavailable = null, role = 'all', flyerTheme = 'all', flyerTier = 'any', trend = 'any', includeBackups = false, book = null, teammates = null, weights = null, mismatchesOnly = false } = {}) {
  const excluded = { unpriced: 0, td: 0, team: 0, position: 0, out: 0, unavailable: 0, role: 0, flyer: 0, trend: 0, mismatch: 0 }
  const gate = { role, flyerTheme, flyerTier, trend, includeBackups, book, teammates, unavailable, weights: resolveWeights(weights) }
  const legs = []
  for (const source of attachSiblingOpposite(game?.legs)) {
    const leg = { ...source }
    if (leg.kind !== 'ml' && isOutPlayer({ name: leg.player, team: leg.team, id: leg.espnId }, unavailable)) { excluded.out++; continue }
    if (teams?.length && !teams.includes(leg.team)) { excluded.team++; continue }
    if (leg.kind === 'td' && !includeTD) { excluded.td++; continue }
    if (leg.kind === 'ml' ? position !== 'All positions' : position !== 'All positions' && leg.pos !== position) { excluded.position++; continue }
    if (!leg.priced || leg.price == null) { excluded.unpriced++; continue }
    const reason = rejectionReason(leg, gate)
    if (reason === 'out' && (leg.unavailable || leg.stale)) { excluded.unavailable++; continue }
    if (reason) { excluded[reason] = (excluded[reason] || 0) + 1; continue }
    annotateValue(leg)
    if (mismatchesOnly && !isMismatchLeg(leg)) { excluded.mismatch++; continue }
    legs.push(leg)
  }
  return { legs: legs.sort((a, b) => b.p - a.p), excluded }
}

function playerKey(leg) {
  return leg.kind === 'ml' ? 'moneyline' : leg.player
}

// Top combinations: one leg per player, at most one moneyline.
// Rank is the correlation-adjusted hit chance times the capped feature boost.
export function generateBets(game, { legs: size = 2, teams, position, includeTD, minOdds, maxOdds, top = 3, poolLimit = 30, unavailable = null, role = 'all', flyerTheme = 'all', flyerTier = 'any', trend = 'any', includeBackups = false, book = null, teammates = null, weights = null, mismatchesOnly = false } = {}) {
  const resolvedWeights = resolveWeights(weights)
  const { legs: pool, excluded } = generatorPool(game, { teams, position, includeTD, unavailable, role, flyerTheme, flyerTier, trend, includeBackups, book, teammates, weights: resolvedWeights, mismatchesOnly })
  const lo = parseOdds(minOdds), hi = parseOdds(maxOdds)
  if (Number.isNaN(lo) || Number.isNaN(hi)) return { results: [], excluded, pool: pool.length, error: 'Odds must be American odds like +300 or -150.' }
  const loD = lo == null ? null : americanToDecimal(lo), hiD = hi == null ? null : americanToDecimal(hi)
  const k = Math.max(1, Math.min(6, Number(size) || 1))
  const legsUsed = pool.slice(0, poolLimit)
  const best = []
  const pick = [], players = new Set()
  const corr = game?.corr || {}
  const boostCap = weightsActive(resolvedWeights) ? 1.1 : 1
  function consider() {
    const decimal = pick.reduce((product, leg) => product * americanToDecimal(leg.price), 1)
    if (loD != null && decimal < loD) return
    if (hiD != null && decimal > hiD) return
    const ceiling = Math.min(...pick.map(leg => Number(leg.p) || 0)) * boostCap
    if (best.length === top && ceiling <= best[best.length - 1].rank) return
    const scored = scoreParlay(pick, corr, resolvedWeights)
    if (best.length === top && scored.rank <= best[best.length - 1].rank) return
    best.push({ legs: [...pick], ...scored, decimal, payout: decimalToAmerican(decimal), implied: 1 / decimal })
    best.sort((a, b) => b.rank - a.rank || b.hit - a.hit)
    if (best.length > top) best.pop()
  }
  function walk(start) {
    if (pick.length === k) { consider(); return }
    for (let i = start; i <= legsUsed.length - (k - pick.length); i++) {
      const leg = legsUsed[i], key = playerKey(leg)
      if (players.has(key)) continue
      players.add(key); pick.push(leg)
      walk(i + 1)
      pick.pop(); players.delete(key)
    }
  }
  walk(0)
  return { results: best, excluded, pool: pool.length, error: null }
}
