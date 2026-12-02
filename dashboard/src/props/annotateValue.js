// De-vigged book probability, model edge, EV, and the mismatch flag.
// A missing price stays blank. One posted side is used as-is and does not
// invent the other side. Two posted sides remove the vig.
import { resolveThresholds } from './mismatchThresholds.js'

const HIGH_CONFIDENCE_MIN = 0.4

function americanNumber(value) {
  if (value == null || value === '') return null
  const text = String(value).trim().replace(/^\+/, '')
  if (!text) return null
  const number = Number(text)
  if (!Number.isFinite(number) || number === 0) return null
  return number
}

export function americanImplied(price) {
  const number = americanNumber(price)
  if (number == null) return null
  return number < 0 ? (-number) / (-number + 100) : 100 / (number + 100)
}

function decimalOdds(price) {
  const number = americanNumber(price)
  if (number == null) return null
  return number > 0 ? 1 + number / 100 : 1 + 100 / -number
}

function round4(value) {
  if (value == null || !Number.isFinite(value)) return null
  return Math.round(value * 10000) / 10000
}

function modelProbability(leg, probability) {
  const chosen = probability != null ? probability : (leg?.p ?? leg?.confidence)
  const number = Number(chosen)
  return Number.isFinite(number) && number > 0 && number < 1 ? number : null
}

/**
 * Attach value fields on a leg. Does not write price or oppositePrice.
 * `probability` overrides leg.p / leg.confidence when the caller already chose one.
 */
export function annotateValue(leg, probability, thresholds) {
  if (!leg || typeof leg !== 'object') return null
  const limits = resolveThresholds(thresholds)
  const price = americanNumber(leg.price)
  const opposite = americanNumber(leg.oppositePrice)
  const model = modelProbability(leg, probability)
  const implied = price == null ? null : americanImplied(price)
  const other = opposite == null ? null : americanImplied(opposite)
  let devig = null
  let vigRemoved = false
  if (implied != null && implied > 0 && other != null && other > 0) {
    devig = implied / (implied + other)
    vigRemoved = true
  }
  const book = devig != null ? devig : (implied != null && implied > 0 ? implied : null)
  const edge = model == null || book == null ? null : model - book
  const decimal = decimalOdds(price)
  const ev = model != null && decimal != null && decimal > 1 ? model * decimal - 1 : null
  let gap = null
  let mismatch = null
  let tag = null
  if (price != null && model != null && book != null && book > 0) {
    gap = {
      edge,
      ratio: model / book,
      bookProb: book,
      vigRemoved,
      likely: model + 1e-9 >= HIGH_CONFIDENCE_MIN,
      big: edge + 1e-9 >= limits.bigEdge,
    }
    mismatch = gap.edge + 1e-9 >= limits.minEdge && gap.ratio + 1e-9 >= limits.minRatio
    if (!mismatch) gap = null
    else if (leg.kind === 'td' && model + 1e-9 >= HIGH_CONFIDENCE_MIN) tag = 'high_confidence'
    else if (gap.big) tag = 'big'
    else tag = 'mismatch'
  }
  const value = {
    implied: round4(implied),
    devig: round4(devig),
    edge: round4(edge),
    ev: round4(ev),
    vigRemoved,
    value: edge == null ? null : edge > 1e-4,
    mismatch,
    tag,
    gap,
  }
  leg.value = value
  if (devig != null) leg.market_p = round4(devig)
  else if (implied != null && leg.market_p == null) leg.market_p = round4(implied)
  return value
}

/** True when the model clears the mismatch edge and ratio. */
export function isMismatchLeg(leg) {
  return annotateValue(leg).mismatch === true
}

/**
 * Copy the other moneyline already saved on this game. Does not invent a number,
 * and does not change a leg that already has oppositePrice.
 */
export function attachSiblingOpposite(legs) {
  const list = Array.isArray(legs) ? legs : []
  const moneylines = list.filter(leg => leg && (leg.kind === 'ml' || leg.market === 'ML') && americanNumber(leg.price) != null)
  return list.map(leg => {
    if (!leg) return leg
    if (americanNumber(leg.oppositePrice) != null) return leg
    if (leg.kind !== 'ml' && leg.market !== 'ML') return leg
    const other = moneylines.find(item => item !== leg && item.team !== leg.team)
    if (!other) return leg
    return { ...leg, oppositePrice: other.price }
  })
}
