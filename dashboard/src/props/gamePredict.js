// Game Predictor v3 margin and win probability.
// The dashboard's yardage score projection stays separate. This module is the
// pick margin: point-differential rating, home-field, QB1-out, then the
// DraftKings blend. rules: uploads/gp-config-v3.json (v3-2026-12-04).
import starters from '../data/qb-starters.json' with { type: 'json' }
import { starterFor } from './qbStarter.js'
import { normName } from './parlayBoard.js'

export const GP_RULES_VERSION = 'v3-2026-12-04'
export const SEASON_WEIGHT = 0.6
export const LAST4_WEIGHT = 0.4
export const LAST_N = 4
export const HFA = 1.0
export const NEUTRAL_HFA = 0
export const RATING_DIFF_MULTIPLIER = 1.0
export const MODEL_WEIGHT = 0.25
export const MARKET_WEIGHT = 0.75
export const WIN_SIGMA = 12.5
export const TOSSUP_MARGIN = 0.5
export const QB1_OUT_PTS = 3.0

const OUT_WORD = /\b(out|injured reserve|suspension|suspended)\b/i
const WATCH_WORD = /\b(questionable|doubtful)\b/i

/** Standard normal CDF. Phi(0) is 0.5. */
export function normalCdf(x) {
  const z = Number(x)
  if (!Number.isFinite(z)) return null
  const t = 1 / (1 + 0.2316419 * Math.abs(z))
  const d = 0.3989422804014327 * Math.exp(-0.5 * z * z)
  const p = d * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))))
  const lower = z >= 0 ? 1 - p : p
  return Math.min(1, Math.max(0, lower))
}

export function mean(values) {
  if (!values?.length) return null
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

/** 0.6 season point differential + 0.4 last-4. Null when the team has no games. */
export function teamRating(diffs) {
  if (!diffs?.length) return null
  const season = mean(diffs)
  const last4 = mean(diffs.slice(-LAST_N))
  return SEASON_WEIGHT * season + LAST4_WEIGHT * last4
}

export function pointDiffs(games, teamId) {
  const rows = []
  for (const game of games || []) {
    const homeId = game.home?.id ?? game.home
    const awayId = game.away?.id ?? game.away
    const atHome = String(homeId) === String(teamId)
    const isAway = String(awayId) === String(teamId)
    if (!atHome && !isAway) continue
    const self = atHome ? game.home : game.away
    const opp = atHome ? game.away : game.home
    const scored = Number(self?.points)
    const allowed = Number(opp?.points)
    if (!Number.isFinite(scored) || !Number.isFinite(allowed)) continue
    rows.push({ diff: scored - allowed, date: game.date || '' })
  }
  rows.sort((a, b) => String(a.date).localeCompare(String(b.date)))
  return rows.map(row => row.diff)
}

function same(left, right) {
  return normName(left) !== '' && normName(left) === normName(right)
}

/** Season passing leader by attempts. The named week override still decides who is starting. */
export function seasonPassingLeader(games, abbr) {
  const totals = new Map()
  for (const game of games || []) {
    for (const side of [game.away, game.home]) {
      if (!side || side.abbr !== abbr) continue
      for (const player of side.playerBox?.players || []) {
        const attempts = Number(player.passAtt) || 0
        if (attempts <= 0 || !player.name) continue
        const key = normName(player.name)
        const prev = totals.get(key) || { name: player.name, attempts: 0 }
        prev.attempts += attempts
        totals.set(key, prev)
      }
    }
  }
  let best = null
  for (const row of totals.values()) {
    if (!best || row.attempts > best.attempts) best = row
  }
  return best
}

function liveStatus(liveTeam, name) {
  if (!name || !liveTeam) return null
  const rows = [...(liveTeam.out || []), liveTeam.starter, liveTeam.expected].filter(Boolean)
  for (const row of rows) {
    if (!same(row.name, name)) continue
    return String(row.status || row.label || '')
  }
  return null
}

function noteSaysOut(note) {
  const text = String(note || '')
  if (!OUT_WORD.test(text)) return false
  if (/\bactive\b/i.test(text) && !/\bout\b/i.test(text)) return false
  return true
}

/**
 * QB1 is the season passing leader. A named qb-starters override wins as the
 * starter (#108). When that leader is Out, IR, or Suspended, the side loses
 * 3.0 points of model margin. Questionable or Doubtful is a flag only.
 */
export function qb1Situation(abbr, week, games, liveTeam = null, table = starters) {
  const leader = seasonPassingLeader(games, abbr)
  const spec = starterFor(abbr, week, table)
  const starterName = spec?.qb || liveTeam?.starter?.name || leader?.name || null
  const qb1 = leader?.name || null
  const base = { downgrade: 0, uncertain: false, starter: starterName, qb1, spec: spec || null }
  if (!qb1) return base
  const status = liveStatus(liveTeam, qb1) || ''
  const leaderIsStarting = same(qb1, starterName)
  if (leaderIsStarting) {
    if (WATCH_WORD.test(status)) return { ...base, uncertain: true }
    return base
  }
  const hardOut = OUT_WORD.test(status) || (spec && same(spec.out, qb1) && noteSaysOut(spec.note))
  if (hardOut) return { ...base, downgrade: QB1_OUT_PTS }
  if (WATCH_WORD.test(status)) return { ...base, uncertain: true }
  return base
}

export function spreadLabel(abbr, line) {
  const n = Number(line)
  if (!abbr || !Number.isFinite(n)) return null
  const shown = Number.isInteger(n) ? String(n) : String(n)
  const sign = n > 0 ? '+' : ''
  return `${abbr} ${sign}${shown}`
}

/**
 * Home-perspective margin. No market line is model-only and not a pick.
 * |blended| under 0.5 is a no-pick, not a push.
 */
export function predictMargin({
  awayDiffs,
  homeDiffs,
  neutral = false,
  awayQbOut = 0,
  homeQbOut = 0,
  marketHomeMargin = null,
  homeLine = null,
  homeAbbr = null,
  awayAbbr = null,
  awayId = null,
  homeId = null,
} = {}) {
  const awayRating = teamRating(awayDiffs)
  const homeRating = teamRating(homeDiffs)
  if (awayRating == null || homeRating == null) return null
  const hfa = neutral ? NEUTRAL_HFA : HFA
  const market = marketHomeMargin == null || marketHomeMargin === '' ? NaN : Number(marketHomeMargin)
  const hasMarket = Number.isFinite(market)
  // A posted spread already prices the quarterback news. The 3-point
  // downgrade applies only when there is no market line to anchor to.
  const qbAdj = hasMarket ? 0 : (Number(awayQbOut) || 0) - (Number(homeQbOut) || 0)
  const modelMargin = (homeRating - awayRating) * RATING_DIFF_MULTIPLIER + hfa + qbAdj
  const blended = hasMarket ? MODEL_WEIGHT * modelMargin + MARKET_WEIGHT * market : modelMargin
  const modelOnly = !hasMarket
  const tossup = Math.abs(blended) < TOSSUP_MARGIN
  const pick = !modelOnly && !tossup
  const homeSide = blended >= 0
  const margin = Math.round(Math.abs(blended) * 1000) / 1000
  const pHome = normalCdf(blended / WIN_SIGMA)
  const pWin = pHome == null ? null : (homeSide ? pHome : 1 - pHome)
  return {
    rulesVersion: GP_RULES_VERSION,
    awayRating,
    homeRating,
    hfa,
    modelMargin: round3(modelMargin),
    blendedMargin: round3(blended),
    margin,
    marketHomeMargin: hasMarket ? market : null,
    modelOnly,
    pickType: pick ? 'pick' : 'no-pick',
    tie: false,
    winnerId: pick ? (homeSide ? homeId : awayId) : null,
    winnerAbbr: pick ? (homeSide ? homeAbbr : awayAbbr) : (modelOnly ? (homeSide ? homeAbbr : awayAbbr) : null),
    pWin,
    winProbPct: pWin == null ? null : Math.round(pWin * 1000) / 10,
    spreadAtPick: hasMarket ? spreadLabel(homeAbbr, homeLine) : null,
    spreadSource: hasMarket ? 'ESPN scoreboard API (DraftKings lines)' : null,
  }
}

function round3(value) {
  return Math.round(value * 1000) / 1000
}

/** Implied team points. Home spread is negative when the home team is favored. */
export function marketImpliedPoints(total, homeLine) {
  if (total == null || total === '' || homeLine == null || homeLine === '') return null
  const t = Number(total)
  const h = Number(homeLine)
  if (!Number.isFinite(t) || !Number.isFinite(h)) return null
  return { away: t / 2 + h / 2, home: t / 2 - h / 2 }
}

/** Market home margin is the opposite of the home spread. */
export function marketHomeMargin(homeLine) {
  const n = Number(homeLine)
  return Number.isFinite(n) ? -n : null
}
