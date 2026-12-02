// Role and Flyer-theme gates for the bet generator.
// Role uses the same roleDecision as Flyers, Player Projections, and Parlays.
// Include backups off keeps starters and a shared-role backup. Out, Doubtful,
// unavailable, and stale players stay out either way.
import { isOutPlayer } from './availability.js'
import { isTeamLeg, parlayBoost, resolveWeights, trendAllows, trendRequirement } from './featureRank.js'
import { independentProduct, rankingProbability } from './parlayHit.js'
import { nameKey, roleBook, roleDecision, teamKey } from './roleEligibility.js'
import { THRESHOLDS } from './thresholds.js'

export const ROLE_FILTERS = Object.freeze([
  Object.freeze({ id: 'all', label: 'All eligible roles' }),
  Object.freeze({ id: 'starters', label: 'Starters' }),
  Object.freeze({ id: 'shared', label: 'Shared role' }),
  Object.freeze({ id: 'backups', label: 'Backups' }),
])

export const FLYER_TIERS = Object.freeze([
  Object.freeze({ id: 'any', label: 'Safe or Breakout' }),
  Object.freeze({ id: 'Safe', label: 'Safe' }),
  Object.freeze({ id: 'Breakout', label: 'Breakout' }),
])

export const TREND_FILTERS = Object.freeze([
  Object.freeze({ id: 'any', label: 'Any trend' }),
  Object.freeze({ id: 'usage', label: 'Usage up' }),
  Object.freeze({ id: 'output', label: 'Output up' }),
  Object.freeze({ id: 'both', label: 'Usage and output up' }),
])

export function flyerThemeOptions() {
  const options = [{ id: 'all', label: 'All themes', position: null, key: null, safe: null, breakout: null }]
  for (const [position, specs] of Object.entries(THRESHOLDS)) {
    for (const spec of specs) {
      options.push({
        id: `${position}:${spec.key}`,
        label: `${position} · ${spec.title}`,
        position,
        key: spec.key,
        title: spec.title,
        safe: spec.safe,
        breakout: spec.breakout,
      })
    }
  }
  return options
}

const MARKET_KEYS = [
  [/pass(?:ing)?\s*(?:yards|yds)/i, 'passYds'],
  [/rush(?:ing)?\s*(?:yards|yds)/i, 'rushYds'],
  [/rec(?:eiving)?\s*(?:yards|yds)/i, 'recYds'],
  [/receptions/i, 'rec'],
  [/pass(?:ing)?\s*tds?/i, 'passTD'],
]

export function legPosition(leg) {
  const pos = leg?.pos || leg?.position || (typeof leg?.player === 'object' ? leg.player?.position : '') || ''
  return pos === 'FB' ? 'RB' : pos
}

export function statKeyForLeg(leg) {
  if (leg?.statKey && THRESHOLDS[legPosition(leg)]?.some(spec => spec.key === leg.statKey)) return leg.statKey
  const anytime = leg?.kind === 'td' || leg?.type === 'td' || String(leg?.market || '').toUpperCase() === 'TD'
  if (anytime) return legPosition(leg) === 'QB' ? 'rushTD' : 'totalTD'
  const market = String(leg?.market || leg?.theme?.spec?.key || '')
  if (THRESHOLDS[legPosition(leg)]?.some(spec => spec.key === market)) return market
  for (const [pattern, key] of MARKET_KEYS) if (pattern.test(market)) return key
  return null
}

function withSheetTeam(player, book) {
  const rows = roleBook(book)
  if (!rows?.matched || player.position !== 'WR') return player
  const list = rows.wrByName?.get?.(nameKey(player.name)) || []
  const named = typeof player.team === 'object' ? player.team.name || '' : ''
  if (named && list.some(row => teamKey(row.team) === teamKey(named))) return player
  if (list.length !== 1) return player
  const abbr = typeof player.team === 'string' ? player.team : player.team?.abbr || ''
  return { ...player, team: { name: list[0].team, abbr } }
}

function playerFromLeg(leg) {
  const name = typeof leg?.player === 'string' ? leg.player : (leg?.playerName || leg?.player?.name || '')
  const teamName = leg?.teamName || (leg?.team && typeof leg.team === 'object' ? leg.team.name : '') || leg?.player?.team?.name || ''
  const abbr = typeof leg?.team === 'string' ? leg.team : (leg?.team?.abbr || leg?.player?.team?.abbr || '')
  return {
    name,
    position: legPosition(leg),
    team: teamName ? { name: teamName, abbr } : abbr,
    unavailable: !!(leg?.unavailable || leg?.player?.unavailable),
    stale: !!(leg?.stale || leg?.player?.stale),
    logs: leg?.logs || leg?.player?.logs,
    id: leg?.espnId || leg?.player?.id || '',
  }
}

function heldOut(decision) {
  return /out|doubtful|unavailable|stale/i.test(`${decision?.flag || ''} ${decision?.reason || ''} ${decision?.note || ''}`)
}

export function roleForLeg(leg, { book = null, includeBackups = false, teammates = null } = {}) {
  const player = playerFromLeg(leg)
  if (player.unavailable) return { eligible: false, note: null, reason: 'Unavailable', flag: null, sharedRole: false, backup: false }
  if (player.stale) return { eligible: false, note: null, reason: 'Stale', flag: null, sharedRole: false, backup: false }
  return roleDecision(withSheetTeam(player, book), { statKey: statKeyForLeg(leg), book, includeBackups, teammates })
}

function roleAllows(decision, role) {
  if (!decision?.eligible) return false
  if (!role || role === 'all') return true
  const shared = decision.sharedRole || decision.note === 'Shared role'
  const backup = decision.backup || decision.note === 'Backup'
  if (role === 'starters') return !shared && !backup
  if (role === 'shared') return shared
  if (role === 'backups') return backup
  return true
}

export function matchesFlyerTheme(leg, themeId = 'all', tier = 'any') {
  if (!themeId || themeId === 'all') return true
  const theme = flyerThemeOptions().find(item => item.id === themeId)
  if (!theme?.key) return true
  if (isTeamLeg(leg)) return false
  if (legPosition(leg) !== theme.position) return false
  if (statKeyForLeg(leg) !== theme.key) return false
  const side = String(leg?.side || '').toLowerCase()
  if (side === 'under') return false
  const anytime = leg?.kind === 'td' || leg?.type === 'td' || String(leg?.market || '').toUpperCase() === 'TD'
  const line = Number(leg?.line)
  if (anytime) {
    if (tier === 'Breakout') return Number.isFinite(line) && line >= theme.breakout
    return true
  }
  if (!Number.isFinite(line)) return false
  if (tier === 'Breakout') return line >= theme.breakout
  return line >= theme.safe
}

/**
 * Why a leg is left out, or null when it stays.
 * Trend rules are ignored while their weights are 0 or the file is disabled.
 */
export function rejectionReason(leg, options = {}) {
  if (!leg) return 'role'
  const weights = resolveWeights(options.weights)
  if (!isTeamLeg(leg)) {
    const person = playerFromLeg(leg)
    if (isOutPlayer({ name: person.name, team: typeof leg.team === 'string' ? leg.team : person.team?.abbr, id: person.id }, options.unavailable)) return 'out'
    const decision = roleForLeg(leg, options)
    if (!decision.eligible) return heldOut(decision) ? 'out' : 'role'
    if (!roleAllows(decision, options.role)) return 'role'
    leg.roleNote = decision.note || null
    leg.roleFlag = decision.flag || null
  } else if (options.role === 'shared' || options.role === 'backups') {
    return 'role'
  }
  if (!matchesFlyerTheme(leg, options.flyerTheme, options.flyerTier)) return 'flyer'
  const requirement = trendRequirement(options.trend, weights)
  if (!trendAllows(leg, requirement)) return 'trend'
  return null
}

export function trendRuleIgnored(trend, doc) {
  if (!trend || trend === 'any') return false
  return trendRequirement(trend, doc) == null
}

export function filterGeneratorLegs(legs, options = {}) {
  const excluded = { out: 0, unavailable: 0, role: 0, flyer: 0, trend: 0 }
  const kept = []
  for (const leg of legs || []) {
    const reason = rejectionReason(leg, options)
    if (reason) {
      if (reason === 'out' && /unavailable|stale/i.test(`${leg?.unavailable ? 'unavailable' : ''} ${leg?.stale ? 'stale' : ''}`)) excluded.unavailable += 1
      else excluded[reason] = (excluded[reason] || 0) + 1
    } else kept.push(leg)
  }
  return { legs: kept, excluded }
}

export function filterGeneratorPools(pools = {}, options = {}) {
  const excluded = { out: 0, unavailable: 0, role: 0, flyer: 0, trend: 0 }
  const next = {}
  for (const type of ['outcome', 'td', 'prop']) {
    const result = filterGeneratorLegs(pools[type], options)
    next[type] = result.legs
    for (const key of Object.keys(excluded)) excluded[key] += result.excluded[key] || 0
  }
  return {
    ...next,
    excluded,
    trendIgnored: trendRuleIgnored(options.trend, options.weights),
    note: filterNote(excluded),
  }
}

export function filterNote(excluded) {
  if (!excluded) return ''
  const parts = []
  if (excluded.out) parts.push(`${excluded.out} out or doubtful`)
  if (excluded.unavailable) parts.push(`${excluded.unavailable} unavailable or stale`)
  if (excluded.role) parts.push(`${excluded.role} outside the role filter`)
  if (excluded.flyer) parts.push(`${excluded.flyer} outside the flyer theme`)
  if (excluded.trend) parts.push(`${excluded.trend} outside the trend rule`)
  return parts.length ? `Left out by the generator filters: ${parts.join(', ')}.` : ''
}

/** Independent product, correlation-adjusted hit chance, and the capped boost. */
export function scoreParlay(legs, corr, doc) {
  const hit = independentProduct(legs)
  const adjusted = rankingProbability(legs, corr)
  const boost = parlayBoost(legs, doc)
  return { hit, adjusted, boost, rank: adjusted * boost }
}
