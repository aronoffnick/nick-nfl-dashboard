// Moneyline lean is separate from spread-value shading. The ML pill marks a
// straight-up lean when laying the spread is the weaker play, or when an
// underdog moneyline beats the implied price.
import { americanImplied } from './matchupValue.js'
import { scatterGameKey } from './props/scatterCheck.js'
import { displayedPickSide, pickedTeamSpread, spreadEdge } from './spreadValue.js'

export const ML_EDGE = 0.03
export const SLIGHT_DOG = 3.5

function finite(value) {
  if (value == null || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function winProb(game, frozen) {
  const raw = frozen?.pick?.pWin ?? game?.pWin
  const value = finite(raw)
  if (value == null) return null
  return value > 1 ? value / 100 : value
}

function oddsRow(oddsFile, game) {
  const games = oddsFile?.games
  if (!games || !game) return null
  return games[scatterGameKey(game.away?.abbr, game.home?.abbr)] || null
}

function boardGame(boardFile, game) {
  const games = Array.isArray(boardFile?.games) ? boardFile.games : Array.isArray(boardFile?.data?.games) ? boardFile.data.games : []
  if (!game || !games.length) return null
  return games.find(item => item?.id != null && String(item.id) === String(game.id))
    || games.find(item => String(item.away || '').toUpperCase() === String(game.away?.abbr || '').toUpperCase()
      && String(item.home || '').toUpperCase() === String(game.home?.abbr || '').toUpperCase())
    || null
}

export function moneylinePrice(game, winnerAbbr, oddsFile, boardFile) {
  if (!winnerAbbr) return null
  const row = oddsRow(oddsFile, game)
  const quoted = row?.moneyline?.[winnerAbbr] ?? row?.moneyline?.[String(winnerAbbr).toUpperCase()]
  const fromOdds = finite(quoted?.price ?? quoted)
  if (fromOdds != null && fromOdds !== 0) return fromOdds
  const board = boardGame(boardFile, game)
  const ml = board?.odds?.moneyline
  if (!ml) return null
  const home = String(game?.home?.abbr || '').toUpperCase()
  const price = String(winnerAbbr).toUpperCase() === home ? ml.home : ml.away
  const value = finite(price)
  return value == null || value === 0 ? null : value
}

function signedSpread(line) {
  const value = finite(line)
  if (value == null) return ''
  return `${value > 0 ? '+' : ''}${Number.isInteger(value) ? value : value}`
}

/** Moneyline expected value: model win probability times decimal odds, minus 1. */
export function moneylineEv(prob, price) {
  const probability = finite(prob)
  const american = finite(price)
  if (probability == null || american == null || american === 0) return null
  const decimal = american < 0 ? 1 + 100 / Math.abs(american) : 1 + american / 100
  return probability * decimal - 1
}

/**
 * Deterministic ML lean.
 * Favorite: pick wins straight up, but spread edge < -1.5 so laying points is the weaker play.
 * Underdog: ML price exists and model win prob beats implied by 3+ points, or no ML
 * price and the model still picks a slight underdog (+3.5 or shorter) straight up.
 */
export function moneylineLean(game, frozen, homeLine, oddsFile, boardFile) {
  const pick = displayedPickSide(game, frozen)
  if (!pick) return { show: false, reason: '' }
  const spread = pickedTeamSpread(game, homeLine, pick.abbr)
  if (spread == null) return { show: false, reason: '' }
  const edge = spreadEdge(game, frozen, homeLine)
  const price = moneylinePrice(game, pick.abbr, oddsFile, boardFile)
  const implied = americanImplied(price)
  const prob = winProb(game, frozen)

  const ev = moneylineEv(prob, price)
  if (spread < 0 && edge != null && edge < -1.5 && pick.margin >= 0.5) {
    if (ev != null && ev > 0) {
      return {
        show: true,
        reason: `projects win by ${pick.margin.toFixed(1)} vs ${signedSpread(spread)} spread`,
      }
    }
    return { show: false, reason: '' }
  }

  if (spread > 0) {
    if (ev != null && ev > 0 && implied != null && prob != null && prob >= implied + ML_EDGE) {
      return { show: true, reason: 'ML edge vs implied odds' }
    }
  }

  return { show: false, reason: '' }
}

export function marginTooltip(edgeTitle, lean) {
  const bits = []
  if (edgeTitle) bits.push(edgeTitle)
  if (lean?.show && lean.reason) bits.push(`ML lean: ${lean.reason}`)
  return bits.join(' · ')
}
