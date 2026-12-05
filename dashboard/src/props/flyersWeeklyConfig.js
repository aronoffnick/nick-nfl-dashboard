// Weekly Flyers v1 constants. Ladder rungs come from thresholds.js.
// Do not copy those numbers into this file.
import { THRESHOLDS } from './thresholds.js'

export const CONFIG_VERSION = 'fly-1'

export const DISCLAIMER = 'Model estimates for research and entertainment, not advice. Prices are static snapshots from regulated US sportsbooks, not live quotes. Nothing here places a bet.'

/** One-sided hold until the feed supplies a calibrated holdByMarket. */
export const HOLD = 0.12

export const MODEL_BLEND = 0.35
export const MARKET_BLEND = 0.65

export const WEIGHTS = Object.freeze({ P: 0.30, M: 0.20, V: 0.20, S: 0.15, T: 0.15 })

export const MIN_ODDS = Object.freeze({
  atd: 250,
  td2: 500,
  rushYds: 250,
  recYds: 250,
  rec: 250,
  passYds: 250,
})

export const MAX_ODDS = 4000
export const LOTTERY_ODDS = 2500
export const LOTTERY_FACTOR = 0.90

export const FAIR_MIN = 0.03
export const FAIR_MAX = 0.35

export const STALE_HOURS = 12
export const STALE_FLAG_HOURS = 6
export const FREEZE_LEAD_MIN = 35

export const TIER_A = 65
export const TIER_B = 50
export const TIER_C = 35
export const EV_CHIP = 4

export const MIN_GAMES = 4
export const SMALL_SAMPLE_GAMES = 2

/**
 * Regulated US books. Anything else is ignored, including exchanges,
 * prediction markets, offshore books, and sweepstakes.
 */
export const REGULATED_BOOKS = Object.freeze({
  draftkings: 'DraftKings',
  fanduel: 'FanDuel',
  betmgm: 'BetMGM',
  caesars: 'Caesars',
  espnbet: 'theScore Bet',
  fanatics: 'Fanatics',
  betrivers: 'BetRivers',
  hardrockbet: 'Hard Rock',
})

const BOOK_ALIASES = Object.freeze({
  draftkings: 'draftkings',
  draftkingsportsbook: 'draftkings',
  fanduel: 'fanduel',
  fanduelsportsbook: 'fanduel',
  betmgm: 'betmgm',
  mgm: 'betmgm',
  caesars: 'caesars',
  caesarsportsbook: 'caesars',
  williamhill: 'caesars',
  espnbet: 'espnbet',
  thescorebet: 'espnbet',
  thescore: 'espnbet',
  fanatics: 'fanatics',
  betrivers: 'betrivers',
  hardrock: 'hardrockbet',
  hardrockbet: 'hardrockbet',
})

export const MARKETS = Object.freeze([
  { id: 'atd', label: 'Anytime TD', positions: ['RB', 'WR', 'TE', 'QB'] },
  { id: 'td2', label: '2+ TDs', positions: ['RB', 'WR', 'TE', 'QB'] },
  { id: 'rushYds', label: 'Rush yds', positions: ['RB', 'QB'], stat: 'rushYds' },
  { id: 'recYds', label: 'Rec yds', positions: ['WR', 'TE', 'RB'], stat: 'recYds' },
  { id: 'rec', label: 'Receptions', positions: ['WR', 'TE', 'RB'], stat: 'rec' },
  { id: 'passYds', label: 'Pass yds', positions: ['QB'], stat: 'passYds' },
])

export function marketMeta(id) {
  return MARKETS.find(market => market.id === id) || null
}

/** Minimum alt rung for a position and market. TD markets have none. */
export function breakoutRung(pos, market) {
  const meta = marketMeta(market)
  if (!meta?.stat) return null
  const row = (THRESHOLDS[pos] || []).find(item => item.key === meta.stat)
  return row ? row.breakout : null
}

export function marketLabel(market, threshold) {
  const meta = marketMeta(market)
  if (!meta) return market
  if (threshold == null) return meta.label
  const noun = meta.id === 'rec' ? 'Receptions' : meta.label
  return `${noun} ${threshold}+`
}

/** Null when the book is not on the regulated-US allowlist. */
export function bookKey(value) {
  const text = String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '')
  if (!text) return null
  const key = BOOK_ALIASES[text] || null
  return key && REGULATED_BOOKS[key] ? key : null
}

export function bookLabel(key, fallback) {
  return REGULATED_BOOKS[key] || fallback || key || ''
}

export const CONFIG = Object.freeze({
  version: CONFIG_VERSION,
  hold: HOLD,
  modelBlend: MODEL_BLEND,
  marketBlend: MARKET_BLEND,
  weights: WEIGHTS,
  minOdds: MIN_ODDS,
  maxOdds: MAX_ODDS,
  lotteryOdds: LOTTERY_ODDS,
  lotteryFactor: LOTTERY_FACTOR,
  fairMin: FAIR_MIN,
  fairMax: FAIR_MAX,
  staleHours: STALE_HOURS,
  tierA: TIER_A,
  tierB: TIER_B,
  tierC: TIER_C,
  evChip: EV_CHIP,
  books: Object.keys(REGULATED_BOOKS),
})
