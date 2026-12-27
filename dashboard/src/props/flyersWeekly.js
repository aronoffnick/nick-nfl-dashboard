// Weekly Flyers scoring. Pure functions: no React, no I/O, no parlay or
// private-pick imports. The blend is 0.35 model / 0.65 no-vig market.
import {
  CONFIG,
  CONFIG_VERSION,
  DISCLAIMER,
  EV_CHIP,
  FAIR_MAX,
  FAIR_MIN,
  FREEZE_LEAD_MIN,
  HOLD,
  LOTTERY_FACTOR,
  LOTTERY_ODDS,
  MARKET_BLEND,
  MAX_ODDS,
  MIN_GAMES,
  MIN_ODDS,
  MODEL_BLEND,
  STALE_FLAG_HOURS,
  STALE_HOURS,
  TIER_A,
  TIER_B,
  TIER_C,
  WEIGHTS,
  bookKey,
  bookLabel,
  breakoutRung,
  marketMeta,
} from './flyersWeeklyConfig.js'
import { normalCdf } from './gamePredict.js'
import { scatterAbbrev } from './scatterCheck.js'

const C = value => Math.min(100, Math.max(0, Number.isFinite(value) ? value : 0))
const r1 = value => Math.round(value * 10) / 10
const r2 = value => Math.round(value * 100) / 100
const r4 = value => Math.round(value * 10000) / 10000

const OUT_STATES = new Set(['out', 'ir', 'pup', 'nfi', 'suspended', 'doubtful', 'inactive', 'injured reserve', 'suspension'])

export function americanImplied(price) {
  const n = Number(price)
  if (!Number.isFinite(n) || n === 0) return null
  if (n > 0) return 100 / (n + 100)
  return Math.abs(n) / (Math.abs(n) + 100)
}

export function americanDecimal(price) {
  const n = Number(price)
  if (!Number.isFinite(n) || n === 0) return null
  if (n > 0) return 1 + n / 100
  return 1 + 100 / Math.abs(n)
}

export function probabilityToAmerican(probability) {
  const p = Number(probability)
  if (!(p > 0 && p < 1)) return null
  if (p >= 0.5) return -Math.round((p / (1 - p)) * 100)
  return Math.round(((1 - p) / p) * 100)
}

export function noVigProbability(imp, hold = HOLD, oppositeImp = null) {
  if (!(imp > 0)) return null
  if (oppositeImp > 0) return imp / (imp + oppositeImp)
  const used = Number.isFinite(hold) ? hold : HOLD
  return imp / (1 + used)
}

export function median(values) {
  const xs = (values || []).filter(value => Number.isFinite(value)).sort((a, b) => a - b)
  if (!xs.length) return null
  const mid = Math.floor(xs.length / 2)
  return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2
}

export function matchupFactorScore(factor) {
  return C(((Number(factor) - 0.80) / 0.60) * 100)
}

export function coverageScore(cov) {
  return C(((Number(cov) - 0.70) / 0.70) * 100)
}

export function snapTrendScore(delta) {
  return C(((Number(delta) + 5) / 20) * 100)
}

export function snapLevelScore(last3) {
  return C(((Number(last3) - 25) / 50) * 100)
}

export function totalScore(implied) {
  return C(((Number(implied) - 17) / 14) * 100)
}

export function priceScore(evPct) {
  return C(((Number(evPct) / 100 + 0.10) / 0.30) * 100)
}

export function vacatedScore(dpct) {
  return C((Number(dpct) / 0.40) * 100)
}

export function poissonAtLeast(mu, rung) {
  const lambda = Number(mu)
  const k = Math.floor(Number(rung))
  if (!(lambda >= 0) || !Number.isFinite(k)) return null
  if (k <= 0) return 1
  let term = Math.exp(-lambda)
  let cdf = term
  for (let i = 1; i < k; i += 1) {
    term *= lambda / i
    cdf += term
  }
  return Math.min(1, Math.max(0, 1 - cdf))
}

function clampFactor(factor) {
  const n = Number(factor)
  if (!Number.isFinite(n)) return null
  return Math.min(1.25, Math.max(0.85, n))
}

export function tdProbability(market, lambda) {
  const l = Number(lambda)
  if (!(l >= 0)) return null
  if (market === 'td2') return 1 - Math.exp(-l) * (1 + l)
  return 1 - Math.exp(-l)
}

export function yardsProbability(mu, sigma, rung) {
  const center = Number(mu)
  const scale = Number(sigma)
  const line = Number(rung)
  if (!(scale > 0) || !Number.isFinite(center) || !Number.isFinite(line)) return null
  return 1 - normalCdf((line - 0.5 - center) / scale)
}

function statusState(player) {
  const raw = player?.status?.state || player?.status?.label || player?.status || ''
  return String(raw).trim().toLowerCase()
}

function isQuestionable(player) {
  return statusState(player) === 'questionable' || /\bquestionable\b/.test(statusState(player))
}

function unavailable(player) {
  const state = statusState(player)
  if (!state || state === 'active' || state === 'probable' || state === 'questionable') return null
  if (OUT_STATES.has(state)) return state
  if (state.includes('injured reserve') || state.includes('suspended') || state.includes('inactive') || state.includes('doubtful')) return state
  if (/\bout\b/.test(state)) return 'out'
  return null
}

function usageFloor(player, market) {
  const pos = player.pos
  const last3 = player.usage?.last3 || {}
  const season = player.usage?.season || {}
  const games = Number(player.gamesPlayed) || 0
  const source = games >= 3 && last3.targetsPg != null ? last3 : (season.targetsPg != null ? season : last3)
  const targets = Number(source.targetsPg)
  const carries = Number(source.carriesPg)
  const touches = (Number.isFinite(targets) ? targets : 0) + (Number.isFinite(carries) ? carries : 0)
  if (pos === 'RB') {
    if (market === 'rushYds') return (Number.isFinite(carries) && carries >= 6) || touches >= 6 || (Number.isFinite(targets) && targets >= 2)
    return touches >= 6 || (Number.isFinite(targets) && targets >= 2)
  }
  if (pos === 'WR') return Number.isFinite(targets) && targets >= 3
  if (pos === 'TE') return Number.isFinite(targets) && targets >= 2.5
  if (pos === 'QB' && (market === 'rushYds' || market === 'atd' || market === 'td2')) return Number.isFinite(carries) && carries >= 4
  if (pos === 'QB' && market === 'passYds') return player.starter === true
  return false
}

function snapFloor(player, market) {
  if (player.pos === 'QB') return true
  const snap = player.snap?.last3
  if (snap == null) return true
  if (player.pos === 'RB') return Number(snap) >= 25
  if ((player.pos === 'WR' || player.pos === 'TE') && market !== 'rushYds') return Number(snap) >= 40
  return true
}

function dpctFor(player, market) {
  const vacated = player.vacated || {}
  const usage = player.usage?.last3 || player.usage?.season || {}
  const targets = Number(usage.targetsPg) || 0
  const carries = Number(usage.carriesPg) || 0
  const rz = Number(usage.rzPg)
  const touches = targets + carries
  let delta = 0
  let base = 0
  if (market === 'rec' || market === 'recYds') {
    delta = Number(vacated.deltaTargetsPg) || 0
    base = targets
  } else if (market === 'rushYds') {
    delta = Number(vacated.deltaCarriesPg) || 0
    base = carries
  } else if (market === 'passYds') {
    return { dpct: 0, volBump: 0, delta: 0, unit: 'attempts' }
  } else {
    const rzBase = Number.isFinite(rz) && rz >= 0.5 ? rz : touches
    delta = Number(vacated.deltaRzPg)
    if (!Number.isFinite(rz) || rz < 0.5) delta = Number(vacated.deltaTouchesPg) || ((Number(vacated.deltaTargetsPg) || 0) + (Number(vacated.deltaCarriesPg) || 0))
    base = rzBase
  }
  const dpct = base > 0 ? Math.max(0, delta) / base : 0
  const volBump = Math.min(0.35, 0.6 * dpct)
  const unit = market === 'rushYds' ? 'carries' : (market === 'atd' || market === 'td2') && Number.isFinite(rz) && rz >= 0.5 ? 'red-zone touches' : market === 'atd' || market === 'td2' ? 'touches' : 'targets'
  return { dpct, volBump, delta: Math.max(0, delta || 0), unit }
}

function factorFor(player, market) {
  const factors = player.defense?.factors || {}
  if (market === 'atd' || market === 'td2') return factors.td
  return factors[market]
}

function coverageParts(player) {
  const coverage = player.defense?.coverage
  if (!coverage || coverage.stale || coverage.man == null || coverage.zone == null) return null
  if (player.coverage?.idxMan == null || player.coverage?.idxZone == null) return null
  const cov = Number(coverage.man) * Number(player.coverage.idxMan) + Number(coverage.zone) * Number(player.coverage.idxZone)
  return { cov, man: Number(coverage.man), zone: Number(coverage.zone) }
}

function playerReceives(pos) {
  return pos === 'WR' || pos === 'TE' || pos === 'RB'
}

export function modelProbability(player, market, rung) {
  const factor = clampFactor(factorFor(player, market))
  if (factor == null) return null
  const { volBump } = dpctFor(player, market)
  if (market === 'atd' || market === 'td2') {
    const implied = Number(player.impliedPts)
    const share = Number(player.tdShare)
    if (!(implied > 0) || !(share >= 0)) return null
    const lambda = (implied / 7) * share * factor * (1 + volBump)
    return tdProbability(market, lambda)
  }
  const base = player.baseline?.[market]
  const mu0 = Number(base?.mu0)
  if (!(mu0 >= 0)) return null
  const mu = mu0 * factor * (1 + volBump)
  if (market === 'rec') return poissonAtLeast(mu, rung)
  const sigma = Number(base?.sigma)
  return yardsProbability(mu, sigma, rung)
}

function quoteHold(feed, market) {
  const fromFeed = feed?.holdByMarket?.[market]
  return Number.isFinite(Number(fromFeed)) ? Number(fromFeed) : HOLD
}

function allowlistedQuotes(quotes, player, market, threshold) {
  return (quotes || []).filter(quote => {
    if (String(quote.espnId) !== String(player.espnId)) return false
    if (quote.market !== market) return false
    if (threshold == null) return quote.threshold == null || quote.threshold === ''
    return Number(quote.threshold) === Number(threshold)
  }).map(quote => {
    const key = bookKey(quote.bookKey || quote.book)
    if (!key) return null
    const price = Number(quote.price)
    if (!Number.isFinite(price)) return null
    return { ...quote, bookKey: key, book: bookLabel(key, quote.book), price }
  }).filter(Boolean)
}

function devigQuotes(quotes, hold) {
  const byBook = new Map()
  for (const quote of quotes) {
    const bucket = byBook.get(quote.bookKey) || []
    bucket.push(quote)
    byBook.set(quote.bookKey, bucket)
  }
  const probs = []
  for (const bucket of byBook.values()) {
    const over = bucket.find(quote => quote.side !== 'under') || bucket[0]
    const imp = americanImplied(over.price)
    const opposite = over.oppositePrice != null ? americanImplied(over.oppositePrice) : null
    const nv = noVigProbability(imp, hold, opposite)
    if (nv != null) probs.push(nv)
  }
  return probs
}

function tierMultiplier(player, dpct) {
  const tier = String(player.tier || '')
  if (/^(RB1|WR1|WR2|WR3|TE1)$/.test(tier) || tier === 'QB') return { factor: 1, excluded: false }
  if (/^(RB2|WR4|TE2)$/.test(tier)) return { factor: 0.85, excluded: false }
  if (/^(RB3|WR5|TE3)/.test(tier) || tier.endsWith('+')) {
    if (dpct >= 0.5 || vacatedScore(dpct) >= 50) return { factor: 0.70, excluded: false }
    return { factor: 0, excluded: true }
  }
  return { factor: 1, excluded: false }
}

function roleCertainty(player, flags, dpct) {
  const tier = tierMultiplier(player, dpct)
  if (tier.excluded) return { rc: 0, excluded: true }
  let rc = tier.factor
  if (flags.includes('Q')) rc *= 0.85
  if (flags.includes('inactives-pending')) rc *= 0.95
  if (flags.includes('small-sample')) rc *= 0.80
  if (player.qbNotPrimary && player.pos !== 'QB') rc *= 0.90
  if (flags.includes('single-book')) rc *= 0.95
  if (flags.includes('no-snaps')) rc *= 0.95
  if (flags.includes('est-total')) rc *= 0.95
  return { rc: Math.max(0.5, rc), excluded: false }
}

function componentsFor(player, market, evPct) {
  const factor = Number(factorFor(player, market))
  const mf = matchupFactorScore(factor)
  const parts = coverageParts(player)
  const useCoverage = parts && playerReceives(player.pos) && (market === 'rec' || market === 'recYds' || market === 'atd' || market === 'td2')
  const mc = useCoverage ? coverageScore(parts.cov) : null
  const M = mc == null ? mf : 0.75 * mf + 0.25 * mc
  const vacated = dpctFor(player, market)
  const V = player.vacated ? vacatedScore(vacated.dpct) : 0
  let S = 50
  let snapDelta = null
  let level = null
  if (player.snap?.last3 == null || player.snap?.season == null) {
    S = 50
  } else {
    snapDelta = Number(player.snap.last3) - Number(player.snap.season)
    level = snapLevelScore(player.snap.last3)
    S = 0.65 * snapTrendScore(snapDelta) + 0.35 * level
  }
  const T = totalScore(player.impliedPts)
  const P = priceScore(evPct)
  return {
    M: r1(M), V: r1(V), S: r1(S), T: r1(T), P: r1(P),
    raw: { M, V, S, T, P, mf, mc, factor, snapDelta, level, ...vacated, cov: parts },
  }
}

function weightedRaw(parts) {
  return WEIGHTS.P * parts.P + WEIGHTS.M * parts.M + WEIGHTS.V * parts.V + WEIGHTS.S * parts.S + WEIGHTS.T * parts.T
}

function tierGrade(score) {
  if (score >= TIER_A) return 'A'
  if (score >= TIER_B) return 'B'
  if (score >= TIER_C) return 'C'
  return null
}

function clip(text) {
  const value = String(text)
  return value.length <= 70 ? value : `${value.slice(0, 69)}…`
}

function pct(value) {
  return `${Math.round(value)}%`
}

function signedPct(factor) {
  const delta = Math.round((Number(factor) - 1) * 100)
  return `${delta >= 0 ? '+' : ''}${delta}%`
}

export function driversFor(row) {
  const parts = row._raw || {}
  const components = row.components || {}
  const ranked = ['P', 'M', 'V', 'S', 'T']
    .map(key => ({ key, w: WEIGHTS[key] * components[key] }))
    .sort((a, b) => b.w - a.w || a.key.localeCompare(b.key))
  const strong = ranked.filter(item => components[item.key] >= 50)
  const picked = (strong.length >= 2 ? strong : ranked).slice(0, strong.length >= 2 ? 3 : 2)
  const weak = strong.length < 2
  const texts = []
  for (const item of picked) {
    const line = driverLine(item.key, row, parts) || fallbackDriver(item.key, row)
    texts.push(clip(weak ? `Weak: ${line}` : line))
  }
  return texts.slice(0, 3)
}

function fallbackDriver(key, row) {
  const value = row.components?.[key]
  const name = { M: 'Matchup', V: 'Vacated', S: 'Snaps', T: 'Total', P: 'Price' }[key] || key
  return `${name} ${value}`
}

function driverLine(key, row, parts) {
  if (key === 'M') {
    const lines = []
    if (Number(parts.factor) >= 1.10) {
      const stat = row.market === 'atd' || row.market === 'td2' ? 'TDs' : row.market === 'rec' ? 'receptions' : row.market === 'recYds' ? 'rec yds' : row.market === 'rushYds' ? 'rush yds' : 'pass yds'
      lines.push(`${row.opp} give up ${signedPct(parts.factor)} ${stat} to ${row.pos}s vs avg`)
    }
    if (parts.mc >= 60 && parts.cov) {
      const zone = parts.cov.zone >= parts.cov.man
      const share = zone ? parts.cov.zone : parts.cov.man
      const label = zone ? 'zone' : 'man'
      lines.push(`${row.opp} play ${label} ${pct(share * 100)}: fits his ${label} profile`)
    }
    return lines[0] || null
  }
  if (key === 'V') {
    if (!(parts.dpct >= 0.10)) return null
    const outs = parts.outPlayers || row.outPlayers || []
    const names = outs.slice(0, 2).map(item => item.name).filter(Boolean).join(', ')
    const pos = outs[0]?.pos || row.pos
    const n = outs.length || 1
    return `${n} ${pos} out${names ? ` (${names})` : ''} frees ~${r1(parts.delta)} ${parts.unit}/g (+${pct(parts.dpct * 100)})`
  }
  if (key === 'S') {
    if (parts.snapDelta == null) return null
    if (parts.snapDelta >= 3) return `Snaps ${r1(row.snapLast3)}% last 3 vs ${r1(row.snapSeason)}% season (+${r1(parts.snapDelta)}pp)`
    if (parts.level >= 70) return `Plays ${r1(row.snapLast3)}% of snaps`
    return null
  }
  if (key === 'T') {
    if (!(Number(row.impliedPts) >= 24)) return null
    const tilde = row.flags?.includes('est-total') ? '~' : ''
    return `${row.team} implied ${r1(row.impliedPts)} pts${tilde}`
  }
  if (key === 'P') {
    const price = formatAmerican(row.price)
    const book = row.book || 'book'
    if (Number(row.evPct) >= EV_CHIP) {
      return `Model ${pct1(row.pModel)} vs market ${pct1(row.mktP)} at ${price} ${book} (+${r1(row.evPct)}% EV)`
    }
    return `Fair ${pct1(row.fairP)} vs ${pct1(row.impBook)} implied at ${price} ${book}`
  }
  return null
}

function pct1(value) {
  return `${r1(Number(value) * 100)}%`
}

function formatAmerican(price) {
  const n = Number(price)
  if (!Number.isFinite(n)) return 'n/a'
  return n > 0 ? `+${n}` : String(n)
}

function flagsFor(player, books, ageHours, modelOnly) {
  const flags = []
  if (isQuestionable(player)) flags.push('Q')
  if (books === 1 && !modelOnly) flags.push('single-book')
  if (player.impliedSource === 'season') flags.push('est-total')
  const games = Number(player.gamesPlayed) || 0
  if (games >= 2 && games < MIN_GAMES) flags.push('small-sample')
  if (player.defense?.coverage?.stale) flags.push('cov-stale')
  if (player.snap?.last3 == null) flags.push('no-snaps')
  if (ageHours != null && ageHours >= STALE_FLAG_HOURS && ageHours <= STALE_HOURS) flags.push('stale-odds')
  if (player.inactivesPending) flags.push('inactives-pending')
  if (player.qbUncertain && player.pos !== 'QB') flags.push('qb-uncertain')
  if (modelOnly) flags.push('unpriced', 'model-only')
  return flags
}

function requiredDrop(player, market) {
  if (!player.espnId) return 'missing espnId'
  if (!player.pos || !player.team || !player.opp) return 'missing team'
  if (!player.kickoffUtc) return 'missing kickoff'
  if (!player.status) return 'missing status'
  const factor = factorFor(player, market)
  if (factor == null || !Number.isFinite(Number(factor))) return 'missing defense factor'
  if (player.impliedPts == null || !Number.isFinite(Number(player.impliedPts))) return 'missing team total'
  if (market === 'atd' || market === 'td2') {
    if (player.tdShare == null || player.priorTdShare == null) return 'missing td share'
  } else {
    const base = player.baseline?.[market]
    if (base?.mu0 == null) return 'missing mu0'
    if (market !== 'rec' && base?.sigma == null) return 'missing sigma'
  }
  return null
}

function scoreOne(player, market, threshold, lineType, pricedQuotes, feed, now, modelOnly) {
  const drop = requiredDrop(player, market)
  if (drop) return { drop }
  const meta = marketMeta(market)
  if (!meta || !meta.positions.includes(player.pos)) return { drop: 'market' }
  const rung = breakoutRung(player.pos, market)
  if (rung != null && Number(threshold) < Number(rung)) return { drop: 'rung' }
  const games = Number(player.gamesPlayed) || 0
  if (games < 2) return { drop: 'games' }
  const vacated = dpctFor(player, market)
  if (games < MIN_GAMES && vacatedScore(vacated.dpct) < 50) return { drop: 'small-sample' }
  if (!usageFloor(player, market)) return { drop: 'usage' }
  if (!snapFloor(player, market)) return { drop: 'snaps' }
  const reason = unavailable(player)
  if (reason) return { drop: reason }
  if (player.inactive) return { drop: 'inactive' }

  const hold = quoteHold(feed, market)
  let price = null
  let book = null
  let key = null
  let priceAsOf = null
  let impBook = null
  let mktP = null
  let books = []
  if (!modelOnly) {
    if (!pricedQuotes.length) return { drop: 'no price' }
    const best = [...pricedQuotes].sort((a, b) => b.price - a.price || a.book.localeCompare(b.book))[0]
    price = best.price
    book = best.book
    key = best.bookKey
    priceAsOf = best.asOf || null
    const min = MIN_ODDS[market]
    if (!(price >= min) || price > MAX_ODDS) return { drop: 'odds' }
    impBook = americanImplied(price)
    mktP = median(devigQuotes(pricedQuotes, hold))
    books = pricedQuotes.map(quote => ({ book: quote.book, bookKey: quote.bookKey, price: quote.price, asOf: quote.asOf || null }))
  }

  const pModel = modelProbability(player, market, threshold)
  if (pModel == null) return { drop: 'model' }
  if (modelOnly) {
    price = probabilityToAmerican(pModel)
    if (price == null || price < MIN_ODDS[market] || price > MAX_ODDS) return { drop: 'odds' }
    book = 'Model'
    key = null
    impBook = pModel
    mktP = pModel
  }
  const fairP = modelOnly ? pModel : MODEL_BLEND * pModel + MARKET_BLEND * mktP
  if (fairP > FAIR_MAX || fairP < FAIR_MIN) return { drop: 'fair band' }
  const decimal = americanDecimal(price)
  const evPct = (fairP * decimal - 1) * 100
  const edgePp = (fairP - impBook) * 100
  const modelGapPp = (pModel - mktP) * 100
  const ageHours = priceAsOf && now ? (now - parseStamp(priceAsOf, feed.season)) / 36e5 : null
  if (!modelOnly && ageHours != null && ageHours > STALE_HOURS) return { drop: 'stale' }
  const flags = flagsFor(player, new Set(pricedQuotes.map(quote => quote.bookKey)).size, ageHours, modelOnly)
  const certainty = roleCertainty(player, flags, vacated.dpct)
  if (certainty.excluded) return { drop: 'tier' }
  const built = componentsFor(player, market, evPct)
  const raw = weightedRaw(built.raw)
  const lottery = price > LOTTERY_ODDS ? LOTTERY_FACTOR : 1
  const score = r1(raw * certainty.rc * lottery)
  const id = `wk${feed.week}:${player.gameId}:${player.espnId}:${market}:${threshold ?? 'null'}`
  const row = {
    id,
    gameId: String(player.gameId),
    kickoffUtc: player.kickoffUtc,
    kickoffEt: player.kickoffEt || null,
    espnId: String(player.espnId),
    name: player.name,
    team: player.team,
    opp: player.opp,
    pos: player.pos,
    tier: player.tier || null,
    market,
    threshold: threshold == null ? null : Number(threshold),
    lineType: lineType || 'plus',
    pushAt: lineType === 'over' ? Number(threshold) : null,
    price,
    book,
    bookKey: key,
    priceAsOf,
    priceAsOfEt: priceAsOf ? (/\d{4}-\d{2}/.test(priceAsOf) ? etStamp(priceAsOf) : String(priceAsOf)) : null,
    books,
    impBook: r4(impBook),
    mktP: r4(mktP),
    pModel: r4(pModel),
    fairP: r4(fairP),
    edgePp: r2(edgePp),
    evPct: r1(evPct),
    modelGapPp: r2(modelGapPp),
    components: { M: built.M, V: built.V, S: built.S, T: built.T, P: built.P },
    roleCertainty: r2(certainty.rc),
    score,
    tierGrade: tierGrade(score),
    flags,
    status: player.status?.label || player.status?.state || null,
    impliedPts: Number(player.impliedPts),
    impliedSource: player.impliedSource || null,
    priced: !modelOnly,
    configVersion: CONFIG_VERSION,
    frozen: false,
    snapLast3: player.snap?.last3 ?? null,
    snapSeason: player.snap?.season ?? null,
    outPlayers: player.vacated?.outPlayers || [],
    _raw: { ...built.raw, outPlayers: player.vacated?.outPlayers || [] },
  }
  row.drivers = driversFor(row)
  return { row }
}

function parseStamp(value, year) {
  if (!value) return NaN
  const direct = Date.parse(value)
  if (Number.isFinite(direct) && /\d{4}/.test(String(value))) return direct
  const text = String(value).replace(/\s+ET$/, '')
  const withYear = /\b(19|20)\d{2}\b/.test(text) ? text : `${text} ${year || new Date().getUTCFullYear()}`
  const parsed = Date.parse(`${withYear} GMT-0500`)
  return Number.isFinite(parsed) ? parsed : NaN
}

function etStamp(iso) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  return `${date.toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} ET`
}

function candidateRungs(player, market, quotes) {
  const floor = breakoutRung(player.pos, market)
  if (floor == null) return [null]
  const lines = new Set([floor])
  for (const quote of quotes) {
    if (Number(quote.threshold) >= floor) lines.add(Number(quote.threshold))
  }
  for (const extra of player.rungs?.[market] || []) {
    if (Number(extra) >= floor) lines.add(Number(extra))
  }
  return [...lines]
}

function attachPlayer(feed, player) {
  const game = (feed.games || []).find(item => String(item.gameId) === String(player.gameId))
  const team = game?.teams?.[player.team] || {}
  const defense = game?.defense?.[player.opp] || player.defense || {}
  return {
    ...player,
    opp: player.opp || team.opp,
    kickoffUtc: player.kickoffUtc || game?.kickoffUtc,
    kickoffEt: player.kickoffEt || game?.kickoffEt,
    impliedPts: player.impliedPts ?? team.impliedPts,
    impliedSource: player.impliedSource || team.impliedSource,
    defense: player.defense || defense,
    qbNotPrimary: player.qbNotPrimary === true,
    qbUncertain: player.qbUncertain === true,
  }
}

export function buildBoard(feed, options = {}) {
  const now = options.now ? Date.parse(options.now) : Date.now()
  const dropped = []
  const priced = []
  const modelOnly = []
  let droppedNoPrice = 0
  let droppedStale = 0
  let quoteMarkets = 0
  let staleMarkets = 0
  for (const raw of feed?.players || []) {
    const player = attachPlayer(feed, raw)
    const gone = unavailable(player)
    if (gone) {
      dropped.push({ name: player.name, team: player.team, reason: gone })
      continue
    }
    for (const meta of marketMetaList(player)) {
      const quotes = (feed.quotes || []).filter(quote => String(quote.espnId) === String(player.espnId) && quote.market === meta.id)
      const rungs = candidateRungs(player, meta.id, quotes)
      let best = null
      let bestModel = null
      let sawPrice = false
      let blocking = null
      for (const rung of rungs) {
        const allow = allowlistedQuotes(quotes, player, meta.id, rung)
        if (allow.length) sawPrice = true
        const scored = scoreOne(player, meta.id, rung, allow[0]?.lineType || 'plus', allow, feed, now, false)
        if (scored.row && (!best || scored.row.score > best.score)) best = scored.row
        else if (scored.drop) blocking = scored.drop
        if (!allow.length || scored.drop === 'odds') {
          const proxy = scoreOne(player, meta.id, rung, 'plus', [], feed, now, true)
          if (proxy.row && (!bestModel || proxy.row.score > bestModel.score)) bestModel = proxy.row
        }
      }
      if (sawPrice || blocking === 'stale') quoteMarkets += 1
      if (best) priced.push(strip(best))
      else if (bestModel && (blocking === 'odds' || (!sawPrice && (blocking === 'no price' || blocking === 'stale' || bestModel)))) {
        // A quote shorter than the flyer minimum is not a flyer price. Keep the
        // model row instead of hiding the player, and do not copy that quote.
        if (blocking === 'stale') {
          droppedStale += 1
          staleMarkets += 1
        } else droppedNoPrice += 1
        dropped.push({ name: player.name, team: player.team, reason: blocking === 'odds' ? 'odds' : (blocking === 'stale' ? 'stale' : 'no price'), market: meta.id })
        if (blocking !== 'stale') modelOnly.push(strip(bestModel))
      } else if (blocking) {
        if (blocking === 'stale') {
          droppedStale += 1
          staleMarkets += 1
        }
        dropped.push({ name: player.name, team: player.team, reason: blocking, market: meta.id })
      }
    }
  }
  const ranked = rankRows(priced)
  const frozen = applyFreeze(ranked, options.previous?.rows || [], now)
  const ranking = frozen.filter(row => row.priced !== false)
  const carried = carryForwardOpenRows(ranking, options.previous?.rows || [], feed, now)
  const state = carried.length ? 'ready' : (quoteMarkets > 0 && staleMarkets === quoteMarkets ? 'stale' : 'unpriced')
  return {
    schemaVersion: 1,
    season: feed?.season ?? null,
    week: feed?.week ?? null,
    generatedAt: options.generatedAt || new Date(now).toISOString(),
    disclaimer: DISCLAIMER,
    config: CONFIG,
    state: carried.length ? 'ready' : state,
    counts: {
      shown: carried.filter(row => row.score >= TIER_C).length,
      droppedNoPrice,
      droppedStale,
      modelOnly: modelOnly.length,
    },
    rows: carried,
    modelOnly: rankRows(modelOnly).map(row => ({ ...row, frozen: false, rankAtFreeze: null, inTop10AtFreeze: false })),
    dropped,
  }
}

function carryForwardOpenRows(rows, previous, feed, now) {
  const available = new Set((feed?.players || []).filter(player => !unavailable(player) && !player.inactive).map(player => String(player.espnId)))
  const seen = new Set((rows || []).map(row => row.id))
  const extra = []
  for (const row of previous || []) {
    if (seen.has(row.id) || row.frozen) continue
    if (!available.has(String(row.espnId))) continue
    const kick = Date.parse(row.kickoffUtc)
    if (Number.isFinite(kick) && kick <= now) continue
    extra.push({ ...row, frozen: false })
    seen.add(row.id)
  }
  if (!extra.length) return rows
  const frozen = (rows || []).filter(row => row.frozen)
  const open = rankRows([...(rows || []).filter(row => !row.frozen), ...extra])
  return [...frozen, ...open]
}

function marketMetaList(player) {
  return [
    { id: 'atd' }, { id: 'td2' }, { id: 'rushYds' }, { id: 'recYds' }, { id: 'rec' }, { id: 'passYds' },
  ].filter(meta => marketMeta(meta.id).positions.includes(player.pos))
}

function strip(row) {
  const copy = { ...row }
  delete copy._raw
  delete copy.snapLast3
  delete copy.snapSeason
  delete copy.outPlayers
  delete copy.impliedPts
  delete copy.impliedSource
  return copy
}

export function rankRows(rows) {
  const sorted = [...rows].sort((a, b) => b.score - a.score || b.evPct - a.evPct || String(a.name).localeCompare(String(b.name)) || String(a.id).localeCompare(String(b.id)))
  return sorted.map((row, index) => ({ ...row, rank: index + 1 }))
}

export function sortRows(rows, key = 'score', direction = 'desc') {
  const factor = direction === 'asc' ? 1 : -1
  const value = row => {
    if (key === 'M' || key === 'V' || key === 'S' || key === 'T' || key === 'P') return row.components?.[key]
    if (key === 'name') return row.name
    if (key === 'book') return row.book
    return row[key]
  }
  return [...rows].sort((a, b) => {
    const left = value(a)
    const right = value(b)
    if (typeof left === 'string' || typeof right === 'string') {
      const cmp = String(left ?? '').localeCompare(String(right ?? ''))
      if (cmp) return cmp * factor
    } else {
      const ln = Number(left)
      const rn = Number(right)
      if (ln !== rn) return ((ln || 0) - (rn || 0)) * factor
    }
    return b.score - a.score || b.evPct - a.evPct || String(a.name).localeCompare(String(b.name))
  })
}

function applyFreeze(rows, previous, now) {
  const lead = FREEZE_LEAD_MIN * 60 * 1000
  const started = row => {
    const kick = Date.parse(row.kickoffUtc)
    return Number.isFinite(kick) && kick <= now
  }
  // Keep every saved row for a game that has already started, including a
  // row the last build left unfrozen because Flyers missed the kickoff tick.
  const prevKept = (previous || []).filter(row => row.frozen || started(row))
  const frozenGames = new Set(prevKept.map(row => String(row.gameId)))
  const out = []
  const seen = new Set()
  for (const row of prevKept) {
    out.push(row.frozen ? { ...row } : {
      ...row,
      frozen: true,
      frozenAt: row.frozenAt || new Date(now).toISOString(),
      rankAtFreeze: row.rankAtFreeze ?? row.rank ?? null,
      inTop10AtFreeze: row.inTop10AtFreeze ?? ((row.rankAtFreeze ?? row.rank ?? 99) <= 10),
    })
    seen.add(row.id)
  }
  const fresh = []
  for (const row of rows) {
    if (frozenGames.has(String(row.gameId)) || seen.has(row.id)) continue
    const kick = Date.parse(row.kickoffUtc)
    if (Number.isFinite(kick) && kick <= now + lead) {
      if (row.flags?.includes('stale-odds')) continue
      if (row.priceAsOf && parseStamp(row.priceAsOf, new Date(kick).getUTCFullYear()) > kick) continue
      fresh.push(row)
    } else if (!Number.isFinite(kick) || kick > now) {
      fresh.push(row)
    }
  }
  const rankedFresh = rankRows(fresh)
  const freezing = rankedFresh.filter(row => {
    const kick = Date.parse(row.kickoffUtc)
    return Number.isFinite(kick) && kick <= now + lead
  })
  const freezeIds = new Set(freezing.map(row => row.id))
  for (const row of rankedFresh) {
    if (!freezeIds.has(row.id)) {
      out.push(row)
      continue
    }
    out.push({
      ...row,
      frozen: true,
      frozenAt: new Date(now).toISOString(),
      rankAtFreeze: row.rank,
      inTop10AtFreeze: row.rank <= 10,
    })
  }
  const kept = out.filter(row => {
    const kick = Date.parse(row.kickoffUtc)
    if (row.frozen) return true
    return !Number.isFinite(kick) || kick > now
  })
  const locked = kept.filter(row => row.frozen)
  const open = rankRows(kept.filter(row => !row.frozen))
  return [...locked, ...open]
}

export function rowsForMatchup(rows, away, home) {
  const teams = new Set([scatterAbbrev(away), scatterAbbrev(home)].filter(Boolean))
  return (rows || []).filter(row => teams.has(scatterAbbrev(row.team)))
}

export function filterRows(rows, filters = {}) {
  return (rows || []).filter(row => {
    if (!filters.showAll && row.score < TIER_C) return false
    if (filters.pos && row.pos !== filters.pos) return false
    if (filters.type && row.market !== filters.type) return false
    if (filters.game && String(row.gameId) !== String(filters.game)) return false
    if (filters.team && row.team !== filters.team) return false
    if (filters.minOdds && !(Number(row.price) >= Number(filters.minOdds))) return false
    if (filters.minScore && !(Number(row.score) >= Number(filters.minScore))) return false
    if (filters.hideQuestionable && row.flags?.includes('Q')) return false
    return true
  }).map((row, index) => ({ ...row, rank: index + 1 }))
}

export function parseFlyerQuery(search) {
  const params = new URLSearchParams(String(search || '').replace(/^\?/, ''))
  return {
    pos: params.get('pos') || '',
    type: params.get('type') || '',
    game: params.get('game') || '',
    team: params.get('team') || '',
    minOdds: params.get('minOdds') || '250',
    minScore: params.get('minScore') || '',
    hideQuestionable: params.get('hideQuestionable') === '1',
    showAll: params.get('showAll') === '1',
    sort: params.get('sort') || 'score',
    dir: params.get('dir') || 'desc',
  }
}

/** Top-level weekly ranking. The matchup sub-tab is #bets/flyers, not this. */
export function isWeeklyRankingHash(hash) {
  const path = String(hash || '').replace(/^#/, '').split('?')[0].trim().toLowerCase()
  return path === 'flyers'
}

export function flyerQuery(filters) {
  const params = new URLSearchParams()
  for (const key of ['pos', 'type', 'game', 'team', 'minOdds', 'minScore', 'sort', 'dir']) {
    if (filters[key]) params.set(key, filters[key])
  }
  if (filters.hideQuestionable) params.set('hideQuestionable', '1')
  if (filters.showAll) params.set('showAll', '1')
  const text = params.toString()
  return text ? `#flyers?${text}` : '#flyers'
}

export function validateBoard(board) {
  const errors = []
  if (board?.schemaVersion !== 1) errors.push('schemaVersion')
  if (!board?.disclaimer) errors.push('disclaimer')
  if (board?.config?.version !== CONFIG_VERSION) errors.push('config')
  for (const row of board?.rows || []) {
    for (const key of ['id', 'gameId', 'espnId', 'name', 'market', 'price', 'book', 'score', 'configVersion']) {
      if (row[key] == null || row[key] === '') errors.push(`${row.id || 'row'}:${key}`)
    }
    if (row.book !== 'Model' && !bookKey(row.bookKey || row.book)) errors.push(`${row.id}:book`)
    if (!Array.isArray(row.drivers) || row.drivers.length < 2 || row.drivers.length > 3) errors.push(`${row.id}:drivers`)
    if ((row.drivers || []).some(line => String(line).length > 70)) errors.push(`${row.id}:driver length`)
  }
  return errors
}

export { DISCLAIMER, CONFIG_VERSION }
