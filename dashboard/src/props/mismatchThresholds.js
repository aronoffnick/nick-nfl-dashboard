// Current mismatch cutoffs. The weekly pipeline writes the JSON.
// A missing or unusable field falls back to the original constants.
import thresholdsFile from '../data/mismatch-thresholds.json' with { type: 'json' }

export const FALLBACK_MIN_EDGE = 0.05
export const FALLBACK_MIN_RATIO = 1.25
export const FALLBACK_BIG_EDGE = 0.10

function usable(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : fallback
}

export function resolveThresholds(source) {
  const raw = source === undefined ? thresholdsFile : source
  const body = raw && typeof raw === 'object' ? raw : {}
  return {
    minEdge: usable(body.minEdge, FALLBACK_MIN_EDGE),
    minRatio: usable(body.minRatio, FALLBACK_MIN_RATIO),
    bigEdge: usable(body.bigEdge, FALLBACK_BIG_EDGE),
    tunedWeek: Number.isInteger(body.tunedWeek) ? body.tunedWeek : null,
    note: typeof body.note === 'string' ? body.note : '',
  }
}

export function formatEdgePoints(edge) {
  const points = Math.round(Number(edge) * 1000) / 10
  if (!Number.isFinite(points)) return '5'
  return Number.isInteger(points) ? String(points) : points.toFixed(1)
}

export function formatRatio(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return '1.25'
  return number.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')
}

export function mismatchRuleText(thresholds = resolveThresholds()) {
  return `+${formatEdgePoints(thresholds.minEdge)} pts and ${formatRatio(thresholds.minRatio)}×`
}

export function mismatchPointsPhrase(thresholds = resolveThresholds()) {
  return `${formatEdgePoints(thresholds.minEdge)} points and ${formatRatio(thresholds.minRatio)}×`
}

export function mismatchTuningNote(thresholds = resolveThresholds()) {
  const tuned = thresholds.tunedWeek ? `Last tuned after week ${thresholds.tunedWeek}.` : 'Not tuned yet.'
  const why = thresholds.note ? ` ${thresholds.note}` : ''
  return `Mismatch cutoffs are ${mismatchRuleText(thresholds)}. A big mismatch is +${formatEdgePoints(thresholds.bigEdge)} pts. ${tuned}${why}`
}
