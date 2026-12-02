// Boost and trend ranking. The numbers match pipeline/nflboard/features.py:
// each multiplier is 1 + weight * score, clamped to ±5%, and the product is
// clamped to [0.90, 1.10]. A disabled file, or a file whose weights are all 0,
// leaves the rank on the hit probability.
import shippedWeights from '../../../pipeline/feature-weights.json' with { type: 'json' }

export const FEATURE_LO = 0.95
export const FEATURE_HI = 1.05
export const BOOST_LO = 0.9
export const BOOST_HI = 1.1

export function shippedFeatureWeights() {
  return shippedWeights
}

export function resolveWeights(doc) {
  return doc || shippedWeights
}

export function weightsActive(doc) {
  const weights = resolveWeights(doc)
  if (weights?.enabled !== true) return false
  return Object.values(weights.weights || {}).some(value => {
    const number = Number(value)
    return Number.isFinite(number) && number !== 0
  })
}

function featureMultiplier(weight, score) {
  const w = Number(weight)
  const s = Number(score)
  if (!Number.isFinite(w) || w === 0 || !Number.isFinite(s)) return 1
  return Math.min(FEATURE_HI, Math.max(FEATURE_LO, 1 + w * s))
}

/** Product of the live weights. Disabled or all-zero weights return exactly 1. */
export function combineBoost(scores, doc) {
  const weights = resolveWeights(doc)
  if (!weightsActive(weights)) return 1
  let product = 1
  for (const [key, weight] of Object.entries(weights.weights || {})) {
    if (!Number(weight)) continue
    if (!scores || !Object.prototype.hasOwnProperty.call(scores, key)) continue
    product *= featureMultiplier(weight, scores[key])
  }
  if (!Number.isFinite(product)) return 1
  return Math.min(BOOST_HI, Math.max(BOOST_LO, product))
}

export function legBoost(leg, doc) {
  const weights = resolveWeights(doc)
  if (!weightsActive(weights)) return 1
  const scores = leg?.features?.scores
  if (scores && typeof scores === 'object') return combineBoost(scores, weights)
  const stored = Number(leg?.boost)
  if (Number.isFinite(stored) && stored > 0) return Math.min(BOOST_HI, Math.max(BOOST_LO, stored))
  return 1
}

/** Combined boost for a slip, still inside the pipeline's [0.90, 1.10] cap. */
export function parlayBoost(legs, doc) {
  const weights = resolveWeights(doc)
  if (!weightsActive(weights)) return 1
  let product = 1
  for (const leg of legs || []) product *= legBoost(leg, weights)
  if (!Number.isFinite(product)) return 1
  return Math.min(BOOST_HI, Math.max(BOOST_LO, product))
}

/**
 * Which trend arrows a selected rule is allowed to require.
 * A zero trend weight, or a disabled file, returns null so the rule is a no-op.
 */
export function trendRequirement(trend, doc) {
  if (!trend || trend === 'any') return null
  const weights = resolveWeights(doc)
  if (!weightsActive(weights)) return null
  const table = weights.weights || {}
  const usage = Number(table.trendUsage) || 0
  const output = Number(table.trendOutput) || 0
  const needUsage = (trend === 'usage' || trend === 'both') && usage !== 0
  const needOutput = (trend === 'output' || trend === 'both') && output !== 0
  if (!needUsage && !needOutput) return null
  return { usage: needUsage, output: needOutput }
}

export function trendAllows(leg, requirement) {
  if (!requirement) return true
  if (isTeamLeg(leg)) return true
  const trend = leg?.features?.trend
  if (!trend) return false
  if (requirement.usage && trend.usage !== 'up') return false
  if (requirement.output && trend.output !== 'up') return false
  return true
}

export function isTeamLeg(leg) {
  return leg?.type === 'outcome' || leg?.kind === 'ml' || leg?.kind === 'team' || leg?.pos === 'TEAM' || leg?.market === 'ML'
}
