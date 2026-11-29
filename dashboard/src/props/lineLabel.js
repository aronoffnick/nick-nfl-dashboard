/** A saved price that came from a different book line than the model line. */
export function isNearestLine(leg) {
  return leg?.priceSource === 'nearest-line' || leg?.source === 'nearest-line'
}

function lineNumber(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return ''
  const rounded = Math.round(number * 100) / 100
  return Number.isInteger(rounded) ? String(rounded) : String(rounded)
}

function signedDiff(value) {
  const text = lineNumber(value)
  if (!text) return ''
  return Number(text) > 0 ? `+${text}` : text
}

/** Empty unless this price is a nearest book line, not the model line. */
export function nearestLineNote(leg) {
  if (!isNearestLine(leg)) return ''
  const book = lineNumber(leg?.bookLine)
  const model = lineNumber(leg?.line)
  const diff = signedDiff(leg?.lineDiff)
  if (book && model && diff) return `Nearest line ${book} (model ${model}, ${diff})`
  if (book && model) return `Nearest line ${book} (model ${model})`
  if (book) return `Nearest line ${book}, not the model line`
  return 'Nearest line, not the model line'
}

/** Price text with the nearest-line note when the stored string does not already say so. */
export function labeledPrice(leg) {
  const note = nearestLineNote(leg)
  const base = leg?.price_str || [leg?.price, leg?.book].filter(value => value != null && value !== '').join(' ')
  if (!note || String(base).toLowerCase().includes('nearest line')) return base
  return [base, note].filter(Boolean).join(' · ')
}

/** True when the stored line is the book line. A nearest-line price keeps the model line. */
export function exactSnapshotPrice(leg) {
  return Boolean(leg?.priced) && !isNearestLine(leg)
}
