// Pure grading for weekly Flyers. The grader never edits flyers-wkN.json.

const Z90 = 1.6448536269514722

export function unitsFor(result, price) {
  if (result === 'void' || result === 'pending') return 0
  const n = Number(price)
  if (result === 'miss') return -1
  if (result !== 'hit' || !Number.isFinite(n) || n === 0) return 0
  const profit = n > 0 ? n / 100 : 100 / Math.abs(n)
  return Math.round(profit * 100) / 100
}

function statValue(actual, market) {
  if (!actual) return null
  if (market === 'atd' || market === 'td2') {
    const rush = Number(actual.rushTD)
    const rec = Number(actual.recTD)
    if (!Number.isFinite(rush) || !Number.isFinite(rec)) return null
    return rush + rec
  }
  const value = Number(actual[market])
  return Number.isFinite(value) ? value : null
}

/**
 * Grade one frozen row against a box score.
 * Passing TDs do not count. A ladder rung is a hit at exactly the rung.
 * A whole-number over line pushes at exactly L.
 */
export function gradeRow(row, box) {
  if (!row?.priced) {
    return { id: row?.id, result: 'pending', actual: null, price: row?.price ?? null, units: 0, voidReason: 'unpriced', graded: false }
  }
  if (row?.priceAsOf && row?.kickoffUtc && Date.parse(row.priceAsOf) > Date.parse(row.kickoffUtc)) {
    return { id: row.id, result: 'pending', actual: null, price: row.price, units: 0, voidReason: 'price after kickoff', graded: false }
  }
  if (!box || box.final !== true) {
    return { id: row.id, result: 'pending', actual: null, price: row.price ?? null, units: 0, voidReason: null, graded: false }
  }
  if (box.postponed || box.cancelled) {
    return done(row, 'void', null, 'postponed')
  }
  const played = box.played === true || (Number(box.snaps) > 0) || hasBoxLine(box)
  if (box.inactive || played === false || (box.played === false && !(Number(box.snaps) > 0))) {
    const reason = box.inactive ? 'inactive' : 'did not play'
    return done(row, 'void', null, reason)
  }
  const actualStat = statValue(box, row.market)
  if (actualStat == null) return { id: row.id, result: 'pending', actual: null, price: row.price, units: 0, voidReason: null, graded: false }
  const actual = actualPayload(row.market, box, actualStat)
  if (row.lineType === 'over' && row.pushAt != null && actualStat === Number(row.pushAt)) {
    return done(row, 'void', actual, 'push')
  }
  const need = row.market === 'atd' ? 1 : row.market === 'td2' ? 2 : Number(row.threshold)
  const hit = actualStat >= need
  return done(row, hit ? 'hit' : 'miss', actual, null)
}

function hasBoxLine(box) {
  return ['rushYds', 'recYds', 'rec', 'passYds', 'rushTD', 'recTD'].some(key => Number(box[key]) > 0)
}

function actualPayload(market, box, value) {
  if (market === 'atd' || market === 'td2') return { rushTD: Number(box.rushTD) || 0, recTD: Number(box.recTD) || 0, td: value }
  return { [market]: value }
}

function done(row, result, actual, voidReason) {
  return {
    id: row.id,
    result,
    actual,
    price: row.price,
    units: unitsFor(result, row.price),
    voidReason,
    graded: true,
  }
}

export function wilson90(hits, settled) {
  const n = Number(settled)
  const k = Number(hits)
  if (!Number.isFinite(n) || n <= 0 || !Number.isFinite(k)) return null
  const p = k / n
  const z2 = Z90 * Z90
  const denom = 1 + z2 / n
  const center = (p + z2 / (2 * n)) / denom
  const margin = (Z90 * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom
  const lo = Math.max(0, center - margin)
  const hi = Math.min(1, center + margin)
  return [round4(lo), round4(hi)]
}

function round4(value) {
  return Math.round(value * 10000) / 10000
}

function round2(value) {
  return Math.round(value * 100) / 100
}

export function summarize(rows) {
  const list = rows || []
  const hits = list.filter(row => row.result === 'hit').length
  const misses = list.filter(row => row.result === 'miss').length
  const voids = list.filter(row => row.result === 'void').length
  const pending = list.filter(row => row.result === 'pending' || !row.result).length
  const settled = hits + misses
  const units = round2(list.reduce((sum, row) => sum + (Number(row.units) || 0), 0))
  const implied = mean(list.filter(row => row.result === 'hit' || row.result === 'miss').map(row => row.impBook))
  const fair = mean(list.filter(row => row.result === 'hit' || row.result === 'miss').map(row => row.fairP))
  const showRate = settled >= 10
  return {
    n: list.length,
    settled,
    hits,
    misses,
    voids,
    pending,
    hitRate: showRate ? round4(hits / settled) : null,
    wilson90: showRate ? wilson90(hits, settled) : null,
    units,
    roi: settled ? round4(units / settled) : null,
    avgImpliedPct: implied == null ? null : round4(implied),
    avgFairPct: fair == null ? null : round4(fair),
    smallSample: settled > 0 && settled < 30,
    countsOnly: settled > 0 && settled < 10,
  }
}

function mean(values) {
  const nums = values.filter(value => Number.isFinite(Number(value))).map(Number)
  if (!nums.length) return null
  return nums.reduce((sum, value) => sum + value, 0) / nums.length
}

export function bucketRows(graded) {
  const all = graded.filter(row => row.score == null || row.score >= 35)
  return {
    all: summarize(all),
    top10: summarize(all.filter(row => row.inTop10AtFreeze)),
    tierA: summarize(all.filter(row => row.tierGrade === 'A')),
    byMarket: group(all, row => row.market),
    byPos: group(all, row => row.pos),
  }
}

function group(rows, keyFn) {
  const out = {}
  for (const row of rows) {
    const key = keyFn(row) || 'unknown'
    if (!out[key]) out[key] = []
    out[key].push(row)
  }
  return Object.fromEntries(Object.entries(out).map(([key, list]) => [key, summarize(list)]))
}

export function resultLabel(row) {
  if (!row || row.result === 'pending' || !row.result) return 'Pending'
  if (row.result === 'void') {
    if (row.voidReason === 'did not play') return 'Void: did not play'
    if (row.voidReason === 'inactive') return 'Void: inactive'
    if (row.voidReason === 'push') return 'Void: push'
    if (row.voidReason === 'postponed') return 'Void: postponed'
    return 'Void'
  }
  const actual = row.actual || {}
  if (row.result === 'hit' || row.result === 'miss') {
    const word = row.result === 'hit' ? 'Hit' : 'Miss'
    if (actual.td != null) return `${word}: ${actual.td} TD`
    const key = Object.keys(actual)[0]
    if (key) return `${word}: ${key} ${actual[key]}`
    return word
  }
  return 'Pending'
}

export function emptyGrades(season = 2026) {
  return {
    schemaVersion: 1,
    season,
    updatedAt: null,
    weeks: {},
    seasonToDate: { all: summarize([]), top10: summarize([]), tierA: summarize([]) },
  }
}
