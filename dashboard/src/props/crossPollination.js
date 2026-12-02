// Gates shared by the Breakouts box, the five-prop longshot column, and the
// milestone leaderboards. Hit rate, raised lines, role weight, touchdown
// expectancy, and defense leaks come from the Flyers and Touchdowns helpers.
import { americanImplied } from '../matchupValue.js'
import { FLYER_MIN_HIT_RATE, hitRateMeetsFlyerFloor } from './flyersView.js'
import { roleDecision, teamKey } from './roleEligibility.js'
import { raisedBreakoutLine } from './scatterCheck.js'

export const MARKET_SHRINK = 0.65
export const UPSIDE_2PLUS_MIN = 0.12
export const TD_WEIGHT_CONFIRM = 1
export const THIN_TAIL_GAMES = 8
export { FLYER_MIN_HIT_RATE }

const CV_PRIOR = { recYds: 0.62, rushYds: 0.5, passYds: 0.27 }

export function playerHitRate(values, line) {
  const series = (values || []).filter(value => Number.isFinite(value))
  const window = series.length >= 6 ? series.slice(-6) : series
  const source = series.length >= 6 ? 'L6' : 'season'
  if (!window.length || !Number.isFinite(line)) return { hits: 0, n: 0, rate: null, source }
  const hits = window.filter(value => value >= line).length
  return { hits, n: window.length, rate: hits / window.length, source }
}

export function yardageHitGate({ values, line, projection }) {
  const atLine = playerHitRate(values, line)
  if (!hitRateMeetsFlyerFloor(atLine.rate)) {
    return { pass: false, atLine, raised: null, reason: 'Hit rate at the line is under 30%' }
  }
  if (Number.isFinite(projection) && projection > line) {
    const raised = raisedBreakoutLine(line, projection)
    if (raised.raised) {
      const atRaised = playerHitRate(values, raised.line)
      if (!hitRateMeetsFlyerFloor(atRaised.rate)) {
        return { pass: false, atLine, raised: { ...raised, ...atRaised }, reason: 'Hit rate at the raised line is under 30%' }
      }
      return { pass: true, atLine, raised: { ...raised, ...atRaised }, reason: null }
    }
  }
  return { pass: true, atLine, raised: null, reason: null }
}

export function breakoutRoleGate(player, options = {}) {
  const decision = roleDecision(player, options)
  if (!decision.sheet) return { pass: false, decision, reason: 'No role sheet this week' }
  if (!decision.eligible) return { pass: false, decision, reason: decision.reason || 'Role gate' }
  if (decision.note === 'No role data' || decision.note === 'No role') {
    return { pass: false, decision, reason: 'Missing role sheet' }
  }
  return { pass: true, decision, reason: null }
}

export function signalTag(signal) {
  if (!signal) return null
  const label = signal.label || ''
  if (signal.kind === 'limited' || label === 'LIMITED SAMPLE') return 'LIMITED SAMPLE'
  if (signal.kind === 'down' || label.includes('ROLE SHIFT ↓')) return 'ROLE SHIFT ↓'
  if (label.includes('TD EXPLOSION')) return 'TD EXPLOSION'
  if (signal.kind === 'up' || label.includes('ROLE SHIFT ↑')) return 'ROLE SHIFT ↑'
  if (label === 'REPEATABLE CEILING' || label === 'ELITE MULTI-TD CEILING') return 'REPEATABLE CEILING'
  if (signal.kind === 'elite' || label.includes('ELITE FLOOR')) return 'ELITE FLOOR'
  return null
}

export function signalFragile(signal) {
  const tag = signalTag(signal)
  return tag === 'LIMITED SAMPLE' || tag === 'ROLE SHIFT ↓'
}

export function bustSupport(signal) {
  return signalTag(signal) === 'ROLE SHIFT ↓'
}

export function tdExplosion(signal) {
  return signalTag(signal) === 'TD EXPLOSION'
}

export function yardageOverGate(signal) {
  const tag = signalTag(signal)
  if (tag === 'ROLE SHIFT ↓') {
    return { pass: false, hardExclude: true, tag, reason: 'ROLE SHIFT ↓ is excluded from overs' }
  }
  if (tag === 'ROLE SHIFT ↑' || tag === 'TD EXPLOSION' || tag === 'REPEATABLE CEILING' || tag === 'ELITE FLOOR') {
    return { pass: true, hardExclude: false, tag, reason: null }
  }
  return { pass: false, hardExclude: false, tag, reason: 'Needs ROLE SHIFT ↑, REPEATABLE CEILING, or ELITE FLOOR' }
}

export function lane2Confirms({ position, qualifies, weight }) {
  if (position !== 'RB' && position !== 'FB') {
    return { pass: false, reason: 'WR/TE/QB 2+ never qualifies' }
  }
  if (!qualifies) return { pass: false, reason: 'Touchdown expectancy does not qualify' }
  if (!Number.isFinite(weight) || weight < TD_WEIGHT_CONFIRM) {
    return { pass: false, reason: 'Goal-line weight does not confirm' }
  }
  return { pass: true, reason: null }
}

export function gateBreakout(candidate) {
  const role = candidate.role || breakoutRoleGate(candidate.player, candidate.roleOptions || {})
  if (!role.pass) return { pass: false, reason: role.reason, role, tag: signalTag(candidate.signal) }
  if (candidate.lane === 'td') {
    const lane = lane2Confirms({
      position: candidate.position,
      qualifies: candidate.qualifies,
      weight: candidate.weight,
    })
    if (!lane.pass) return { pass: false, reason: lane.reason, role, tag: signalTag(candidate.signal) }
    const tag = tdExplosion(candidate.signal) ? 'TD EXPLOSION' : signalTag(candidate.signal)
    return { pass: true, reason: null, role, tag, explosion: tag === 'TD EXPLOSION' }
  }
  const hit = candidate.hit || yardageHitGate(candidate)
  if (!hit.pass) return { pass: false, reason: hit.reason, role, hit, tag: signalTag(candidate.signal) }
  const signal = yardageOverGate(candidate.signal)
  if (!signal.pass) return { pass: false, reason: signal.reason, role, hit, signal, tag: signal.tag, hardExclude: signal.hardExclude }
  return { pass: true, reason: null, role, hit, signal, tag: signal.tag, hardExclude: false }
}

export function selectBreakouts(candidates, { cap = 5 } = {}) {
  const picks = []
  const dropped = []
  for (const candidate of candidates || []) {
    const gate = gateBreakout(candidate)
    const row = { ...candidate, ...gate }
    if (gate.pass) picks.push(row)
    else dropped.push(row)
  }
  return { picks: picks.slice(0, Math.max(0, cap)), dropped, padded: false }
}

export function thinMilestoneTail(hits, games) {
  return Number(games) >= THIN_TAIL_GAMES && Number(hits) <= 1
}

export function twoPlusFlavor(rawProb, min = UPSIDE_2PLUS_MIN) {
  if (!Number.isFinite(Number(rawProb))) return null
  return Number(rawProb) < min ? 'long_shot' : 'upside'
}

function roleShiftUp(signal) {
  const tag = signalTag(signal)
  return tag === 'ROLE SHIFT ↑' || tag === 'TD EXPLOSION'
}

export function longshotAdmitted(row, { minUpside = UPSIDE_2PLUS_MIN } = {}) {
  const isTd = row.lane === 'td' || row.metric === 'td'
  const ceiling = Number(row.gamesAtCeiling) >= 3
  const roleUp = roleShiftUp(row.signal)
  const thin = thinMilestoneTail(row.milestoneHits, row.games)
  if (isTd) {
    const lane = lane2Confirms({ position: row.position, qualifies: row.qualifies, weight: row.weight })
    if (!lane.pass) return { pass: false, flavor: null, reason: lane.reason }
  }
  if (thin && !(row.irCatalyst && row.signal?.usageUp)) {
    return { pass: false, flavor: null, reason: '1-of-10 tail without an IR catalyst and a last-3 usage jump' }
  }
  if (!ceiling && !roleUp) {
    return { pass: false, flavor: null, reason: 'Needs 3 games at the ceiling or ROLE SHIFT ↑' }
  }
  const flavor = isTd ? twoPlusFlavor(row.rawProb, minUpside) : null
  return { pass: true, flavor, reason: null }
}

function signalRank(signal) {
  const tag = signalTag(signal)
  if (tag === 'TD EXPLOSION' || tag === 'ROLE SHIFT ↑' || tag === 'REPEATABLE CEILING' || tag === 'ELITE FLOOR') return 2
  if (tag === 'ROLE SHIFT ↓' || tag === 'LIMITED SAMPLE') return 0
  return 1
}

export function rankLongshots(rows) {
  const tiers = ['+500', '+1000', '+1500']
  return tiers.flatMap(tier => (rows || []).filter(row => row.tier === tier).slice().sort((a, b) => {
    const rate = (b.hitRate ?? -1) - (a.hitRate ?? -1)
    if (Math.abs(rate) > 1e-9) return rate
    const signal = signalRank(b.signal) - signalRank(a.signal)
    if (signal) return signal
    return (b.modelPct ?? -1) - (a.modelPct ?? -1) || String(a.player).localeCompare(String(b.player))
  }))
}

function percentKey(value) {
  return Math.round(Number(value) * 10)
}

export function rankMilestones(rows, { kind = 'yards', cap = 5 } = {}) {
  const sorted = (rows || []).slice().sort((a, b) => {
    const probability = percentKey(b.modelPct) - percentKey(a.modelPct)
    if (probability) return probability
    if (Boolean(a.fragile) !== Boolean(b.fragile)) return a.fragile ? 1 : -1
    if (kind === 'td2') {
      const leak = Number(Boolean(b.leak)) - Number(Boolean(a.leak))
      if (leak) return leak
      const allowed = (Number(b.tdsAllowed) || 0) - (Number(a.tdsAllowed) || 0)
      if (allowed) return allowed
    }
    const coverage = (Number(b.coverageScore) || 0) - (Number(a.coverageScore) || 0)
    if (Math.abs(coverage) > 1e-9) return coverage
    return String(a.player).localeCompare(String(b.player))
  })
  const marked = markTieBreaks(sorted, kind)
  const leader = marked.findIndex(row => !row.fragile)
  if (leader < 0) {
    return { rows: marked.slice(0, Math.max(0, cap)).map(row => ({ ...row, slotBlocked: true })), rankStart: 2 }
  }
  if (leader > 0) {
    const next = marked.slice()
    const [promoted] = next.splice(leader, 1)
    next.unshift(promoted)
    return { rows: next.slice(0, Math.max(0, cap)), rankStart: 1 }
  }
  return { rows: marked.slice(0, Math.max(0, cap)), rankStart: 1 }
}

function markTieBreaks(rows, kind) {
  return rows.map((row, index) => {
    const peer = rows.find((other, otherIndex) => otherIndex !== index && percentKey(other.modelPct) === percentKey(row.modelPct))
    if (!peer) return row
    if (Boolean(peer.fragile) !== Boolean(row.fragile)) return { ...row, tieBreak: 'signal' }
    if (kind === 'td2' && (Boolean(peer.leak) !== Boolean(row.leak) || Number(peer.tdsAllowed) !== Number(row.tdsAllowed))) {
      return { ...row, tieBreak: 'defense' }
    }
    if (Math.abs((Number(peer.coverageScore) || 0) - (Number(row.coverageScore) || 0)) > 1e-9 && row.coverageSentence) {
      return { ...row, tieBreak: 'coverage', coverageNote: row.coverageSentence }
    }
    return row
  })
}

export function honestOdds({ posted = false, price = '', book = '', fair = '' } = {}) {
  const cleanPrice = String(price || '').trim()
  const cleanBook = String(book || '').trim()
  const cleanFair = String(fair || '').replace(/\*/g, '').trim()
  if (posted && cleanPrice) return cleanBook ? `${cleanPrice} ${cleanBook}` : cleanPrice
  if (cleanFair) return `Unposted (model-only fair ${cleanFair})`
  return 'Unposted (model-only fair)'
}

export function postedMainLine(flags) {
  const match = /getoddy snapshot line is (\d+(?:\.\d+)?)/i.exec(String(flags || ''))
  return match ? Number(match[1]) : null
}

export function shrinkProbToMarket(model, american) {
  const price = typeof american === 'number' ? american : Number(String(american || '').replace(/^\+/, ''))
  const implied = americanImplied(price)
  if (implied == null || !Number.isFinite(Number(model))) return { probability: Number(model), shrunk: false, implied: null }
  return {
    probability: (1 - MARKET_SHRINK) * Number(model) + MARKET_SHRINK * implied,
    shrunk: true,
    implied,
  }
}

export function shrinkMeanToLine(mean, line) {
  if (!Number.isFinite(mean) || !Number.isFinite(line)) return { mean, shrunk: false }
  return { mean: (1 - MARKET_SHRINK) * mean + MARKET_SHRINK * line, shrunk: true }
}

function logGamma(z) {
  const coefficients = [
    676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012,
    9.9843695780195716e-6, 1.5056327351493116e-7,
  ]
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z)
  let x = 0.99999999999980993
  let shifted = z - 1
  for (let i = 0; i < coefficients.length; i++) x += coefficients[i] / (shifted + i + 1)
  const t = shifted + coefficients.length - 0.5
  return 0.5 * Math.log(2 * Math.PI) + (shifted + 0.5) * Math.log(t) - t + Math.log(x)
}

function regularizedGammaP(shape, x) {
  if (!(shape > 0) || !(x >= 0)) return null
  if (x === 0) return 0
  const logScale = -x + shape * Math.log(x) - logGamma(shape)
  if (x < shape + 1) {
    let term = 1 / shape
    let sum = term
    for (let n = 1; n < 200; n++) {
      term *= x / (shape + n)
      sum += term
      if (Math.abs(term) < Math.abs(sum) * 1e-14) break
    }
    return Math.exp(logScale) * sum
  }
  let b = x + 1 - shape
  let c = 1 / 1e-30
  let d = 1 / b
  let h = d
  for (let n = 1; n <= 200; n++) {
    const an = -n * (n - shape)
    b += 2
    d = an * d + b
    if (Math.abs(d) < 1e-30) d = 1e-30
    c = b + an / c
    if (Math.abs(c) < 1e-30) c = 1e-30
    d = 1 / d
    const delta = d * c
    h *= delta
    if (Math.abs(delta - 1) < 1e-12) break
  }
  return 1 - Math.exp(logScale) * h
}

export function gammaAtLeast(mean, cv, threshold) {
  if (!Number.isFinite(mean) || mean <= 0 || !Number.isFinite(threshold)) return null
  const clipped = Math.min(1.2, Math.max(0.2, Number(cv) || 0.5))
  const shape = 1 / (clipped * clipped)
  const scale = mean / shape
  const cdf = regularizedGammaP(shape, threshold / scale)
  if (!Number.isFinite(cdf)) return null
  return Math.min(1, Math.max(0, 1 - cdf))
}

export function blendedCv(values, metric) {
  const series = (values || []).filter(value => Number.isFinite(value))
  const prior = CV_PRIOR[metric] ?? 0.5
  if (series.length < 2) return prior
  const mean = series.reduce((sum, value) => sum + value, 0) / series.length
  if (mean <= 0) return prior
  const variance = series.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (series.length - 1)
  const own = Math.min(1.2, Math.max(0.2, Math.sqrt(variance) / mean))
  return 0.5 * prior + 0.5 * own
}

export function sameRoom(rowTeam, abbr, teamName) {
  const raw = teamKey(rowTeam)
  if (!raw) return false
  return [teamKey(abbr), teamKey(teamName)].filter(Boolean).some(key => key === raw || raw.includes(key) || key.includes(raw))
}
