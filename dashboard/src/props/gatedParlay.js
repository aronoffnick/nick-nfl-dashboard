// Gated same-game parlays.
// Safe quotes the Flyers Safe line and keeps a leg only when the projection
// clears that line and the last-10 hit rate is at least 60%.
// Balanced is the broader overlap screen plus the team moneyline. A guard
// keeps Safe's hit probability at or above Balanced whenever both have legs.
// Upside quotes the Flyers Breakout line, needs a breakout index of 70 or
// more and a 40% last-10 hit rate at that line, and only requires the
// projection to clear the Safe line.
// The moneyline uses the board pWin, never a second probability stored on the parlay file.

import { breakoutRating } from './breakout.js'
import { valid } from './model.js'
import { THRESHOLDS } from './thresholds.js'

import { completeSavedStamp } from './stamps.js'

export const HIT_RATE_MIN = 0.6
export const UPSIDE_HIT_RATE_MIN = 0.4
export const RECENT_GAME_CAP = 10
export const BREAKOUT_INDEX_MIN = 70
export const BEST_TIER = 'balanced'
export const BEST_CRITERION = 'Best means the Balanced card, and it is the default. Balanced is the overlap-screen legs plus the team moneyline. It is not the highest hit probability. Safe keeps a leg only when the projection clears the Flyers Safe line and the last 10 recorded games hit at least 60%. Upside keeps a Flyers Breakout line when the breakout index is at least 70, the last 10 games hit at least 40%, and the projection still clears the Safe line. When both Safe and Balanced have legs, a guard holds Safe’s combined probability at or above Balanced.'
export const INDEPENDENCE_NOTE = 'Combined chance and model fair odds are an independence estimate: the product of the individual leg probabilities. Same-game correlation is not jointly modeled, so this number does not price dependence between legs.'
export const CORRELATION_NOTE = INDEPENDENCE_NOTE
export const MISSING_PROP_PRICE = 'No sportsbook prop prices in the saved snapshot. The odds beside this card are model fair odds from the independence estimate, not a posted parlay price.'

const PASS_KEYS = new Set(['passYds', 'passTD'])
const CATCH_KEYS = new Set(['rec', 'recYds', 'totalTD'])
const RUSH_VOLUME_KEYS = new Set(['rushYds', 'rushTD', 'totalTD'])

export function statValue(log, key) {
  if (!log) return null
  if (key === 'totalTD') {
    if (!valid(log.rushTD) || !valid(log.recTD)) return null
    return log.rushTD + log.recTD
  }
  return valid(log[key]) ? log[key] : null
}

export function projectionValue(player, key) {
  if (key === 'totalTD') {
    const rush = player?.stats?.rushTD?.projection
    const rec = player?.stats?.recTD?.projection
    if (!valid(rush) || !valid(rec)) return null
    return rush + rec
  }
  const value = player?.stats?.[key]?.projection
  return valid(value) ? value : null
}

/** The last `cap` games that actually recorded this stat, newest last. */
export function lastRecorded(logs, key, cap = RECENT_GAME_CAP) {
  const values = []
  const list = logs || []
  for (let i = list.length - 1; i >= 0 && values.length < cap; i -= 1) {
    const value = statValue(list[i], key)
    if (value == null) continue
    values.push(value)
  }
  values.reverse()
  return values
}

export function formatLine(line) {
  const number = Number(line)
  if (!Number.isFinite(number)) return '—'
  return Number.isInteger(number) ? String(number) : String(number)
}

export function percentText(probability) {
  if (!(probability >= 0 && probability <= 1)) return '—'
  const rounded = Math.round(probability * 1000) / 10
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
  return `${text}%`
}

export function edgePoints(edge) {
  if (edge == null || !Number.isFinite(Number(edge))) return null
  const points = Math.round(Number(edge) * 1000) / 10
  const sign = points > 0 ? '+' : ''
  return `${sign}${points.toFixed(1)} pts`
}

export function americanImplied(price) {
  const number = Number(price)
  if (!Number.isFinite(number) || number === 0) return null
  if (number < 0) return (-number) / (-number + 100)
  return 100 / (number + 100)
}

export function devigPair(price, opposite) {
  const implied = americanImplied(price)
  const other = americanImplied(opposite)
  if (implied == null || other == null || implied <= 0 || other <= 0) return { implied, devig: null }
  return { implied, devig: implied / (implied + other) }
}

export function fairAmerican(probability) {
  if (!(probability > 0 && probability < 1)) return null
  const profit = (1 - probability) / probability
  if (profit >= 1) return Math.round(profit * 100)
  const juice = Math.round(-100 / profit)
  return juice === 0 ? -100 : juice
}

export function formatAmerican(price) {
  const number = Number(price)
  if (!Number.isFinite(number) || number === 0) return null
  const rounded = Math.round(number)
  return rounded > 0 ? `+${rounded}` : String(rounded)
}

export function projectionGate(projection, line) {
  return {
    pass: valid(projection) && projection + 1e-9 >= line,
    projection: valid(projection) ? projection : null,
    line,
  }
}

/** Gate 2 is "quoted at the Flyers line". The defense rate is context only. */
export function defenseGate(line, threshold, allowed) {
  const defense = allowed?.defense || 'Defense'
  const hits = allowed?.hits
  const n = allowed?.n
  const known = Number.isFinite(Number(hits)) && Number.isFinite(Number(n))
  return {
    pass: Number(line) === Number(threshold),
    line,
    threshold,
    hits: known ? Number(hits) : null,
    n: known ? Number(n) : null,
    text: known ? `${defense} allowed ${hits}/${n}` : `${defense} allowed —`,
  }
}

export function hitGate(logs, key, line, minimum = HIT_RATE_MIN) {
  const values = lastRecorded(logs, key)
  const hits = values.filter(value => value >= line).length
  const n = values.length
  const rate = n ? hits / n : null
  const floor = Number.isFinite(Number(minimum)) ? Number(minimum) : HIT_RATE_MIN
  return {
    pass: rate != null && rate + 1e-9 >= floor,
    hits,
    n,
    rate,
    minimum: floor,
    text: `${hits}/${n}`,
  }
}

export function indexGate(index, required) {
  const number = Number(index)
  const known = Number.isFinite(number)
  return {
    pass: !required || (known && number >= BREAKOUT_INDEX_MIN),
    index: known ? number : null,
    minimum: required ? BREAKOUT_INDEX_MIN : null,
  }
}

function gatesPass(gates) {
  return gates.projection.pass && gates.defense.pass && gates.hitRate.pass && gates.breakout.pass
}

function breakoutIndexFor(player) {
  if (Number.isFinite(Number(player?.breakoutScore))) return Number(player.breakoutScore)
  const position = player?.position === 'FB' ? 'RB' : player?.position
  const key = position === 'QB' ? 'passYds' : position === 'RB' ? 'rushYds' : 'recYds'
  if (!player?.stats?.[key]?.defense || (player.logs || []).length < 6) return null
  return breakoutRating(player)
}

export function evaluatePropLeg({ player, position, spec, tier, allowed, breakoutIndex }) {
  const upside = tier === 'upside'
  const line = upside ? spec.breakout : spec.safe
  const index = breakoutIndex === undefined ? breakoutRating(player) : breakoutIndex
  const gates = {
    projection: projectionGate(projectionValue(player, spec.key), spec.safe),
    defense: defenseGate(line, line, allowed),
    hitRate: hitGate(player?.logs, spec.key, line, upside ? UPSIDE_HIT_RATE_MIN : HIT_RATE_MIN),
    breakout: indexGate(index, upside),
  }
  const team = player?.team?.abbr || player?.offense?.abbr || ''
  return {
    id: `${player?.id || player?.name}:${spec.key}:${tier}`,
    playerId: String(player?.id || player?.name || ''),
    player: player?.name || '',
    team,
    position,
    statKey: spec.key,
    stat: spec.title,
    line,
    tier,
    kind: 'prop',
    side: 'over',
    chance: gates.hitRate.rate,
    breakoutIndex: gates.breakout.index,
    gates,
    pass: gatesPass(gates),
    price: null,
    sampleHits: gates.hitRate.hits,
    sampleN: gates.hitRate.n,
    estimateMethod: `Last ${RECENT_GAME_CAP} recorded games, unweighted hit rate at this line`,
    label: `${player?.name || 'Player'} ${formatLine(line)}+ ${spec.title.toLowerCase()}`,
  }
}

export function failReason(leg) {
  const gates = leg?.gates
  if (!gates) return 'Did not pass the current Safe screen.'
  const reasons = []
  if (!gates.projection.pass) {
    const shown = gates.projection.projection == null ? 'no projection' : `projection ${gates.projection.projection}`
    reasons.push(`${shown} is under ${formatLine(gates.projection.line)}`)
  }
  if (!gates.defense.pass) {
    const name = leg.tier === 'upside' ? 'Breakout' : 'Safe'
    reasons.push(`line ${formatLine(gates.defense.line)} is not the Flyers ${name} line ${formatLine(gates.defense.threshold)}`)
  }
  if (!gates.hitRate.pass) {
    const floor = Math.round((gates.hitRate.minimum ?? HIT_RATE_MIN) * 100)
    reasons.push(`hit rate ${gates.hitRate.text} is under ${floor}% of the last ${RECENT_GAME_CAP} recorded games`)
  }
  if (!gates.breakout.pass) reasons.push(`breakout index ${gates.breakout.index ?? '—'} is under ${BREAKOUT_INDEX_MIN}`)
  return reasons.join('; ')
}

export function onePlayer(legs) {
  const ranked = [...(legs || [])].sort((a, b) => (
    (b.chance ?? -1) - (a.chance ?? -1)
    || String(a.player).localeCompare(String(b.player))
    || String(a.statKey || '').localeCompare(String(b.statKey || ''))
  ))
  const kept = []
  const alternates = []
  const owner = new Map()
  for (const leg of ranked) {
    const key = String(leg.player || '').trim().toLowerCase()
    if (!key) continue
    if (owner.has(key)) {
      alternates.push({ ...leg, alternateOf: owner.get(key) })
      continue
    }
    owner.set(key, leg.id)
    kept.push(leg)
  }
  return { kept, alternates }
}

export function moneylineLeg(boardRow, parlayGame) {
  const pick = boardRow?.pick
  if (!pick?.winnerAbbr || pick.modelOnly || pick.pickType === 'no-pick' || pick.tie) return null
  const chance = Number(pick.pWin)
  if (!(chance > 0 && chance < 1)) return null
  const winner = pick.winnerAbbr
  const side = winner === boardRow.away ? 'away' : winner === boardRow.home ? 'home' : null
  const otherSide = side === 'away' ? 'home' : side === 'home' ? 'away' : null
  const posted = boardRow.odds?.moneyline || {}
  const legs = parlayGame?.legs || []
  const fileLeg = legs.find(leg => (leg.kind === 'ml' || leg.market === 'ML') && leg.team === winner)
  const otherLeg = legs.find(leg => (leg.kind === 'ml' || leg.market === 'ML') && leg.team && leg.team !== winner)
  const price = side && posted[side] != null ? posted[side] : fileLeg?.price ?? null
  const opposite = otherSide && posted[otherSide] != null ? posted[otherSide] : fileLeg?.oppositePrice ?? otherLeg?.price ?? null
  const book = boardRow.odds?.book || fileLeg?.book || (price != null ? 'DraftKings' : null)
  const { implied, devig } = devigPair(price, opposite)
  const name = String(fileLeg?.player || `${winner} moneyline`).replace(/ moneyline$/i, '')
  return {
    id: `ml:${winner}`,
    kind: 'ml',
    player: name,
    playerId: `ml:${winner}`,
    team: winner,
    label: `${name} win`,
    tier: 'balanced',
    tiers: ['balanced'],
    side: 'yes',
    pass: true,
    chance,
    price,
    oppositePrice: opposite,
    book,
    priceText: price == null ? null : `${formatAmerican(price)} ${book || ''}`.trim(),
    noVig: devig,
    implied,
    edge: devig == null ? null : chance - devig,
    breakoutIndex: null,
    gates: null,
    priceAsOf: boardRow?.odds?.asOf || fileLeg?.asof || parlayGame?.snapshot?.game_asof || null,
    priceSource: boardRow?.pick?.spreadSource || boardRow?.odds?.source || (price != null ? 'ESPN scoreboard' : null),
  }
}

export function shapeSafeLeg(leg, sampleLabel = 'Season') {
  const name = typeof leg?.player === 'string' ? leg.player : leg?.player?.name
  const stat = leg?.theme?.spec?.title || leg?.market || ''
  const chance = Number.isFinite(Number(leg?.playerRate)) ? Number(leg.playerRate) : Number.isFinite(Number(leg?.p)) ? Number(leg.p) : null
  const sampleHits = Number.isFinite(Number(leg?.playerHits)) ? Number(leg.playerHits) : null
  const sampleN = Number.isFinite(Number(leg?.playerN)) ? Number(leg.playerN) : null
  const windowName = sampleLabel || 'Season'
  return {
    id: leg?.id || `${name}:${stat}`,
    kind: 'prop',
    player: name || '',
    playerId: String(leg?.player?.id || name || ''),
    team: leg?.theme?.offense?.abbr || leg?.team || '',
    position: leg?.player?.position || leg?.pos || leg?.position || '',
    stat,
    statKey: leg?.theme?.spec?.key || leg?.statKey || '',
    line: leg?.line,
    label: `${name || 'Player'} ${formatLine(leg?.line)}+ ${String(stat).toLowerCase()}`.trim(),
    tier: 'balanced',
    source: 'overlap',
    side: leg?.side || 'over',
    chance,
    pass: chance != null,
    price: leg?.price ?? null,
    gates: null,
    breakoutIndex: Number.isFinite(Number(leg?.betsIndex)) ? Number(leg.betsIndex) : null,
    sampleHits,
    sampleN,
    estimateMethod: `${windowName} hit rate: half-life weighted share of games at or above this line. The ${sampleHits == null ? 'hit count was not stored' : `${sampleHits}/${sampleN} count is unweighted`}.`,
  }
}

function assemble(tier, legs) {
  const passing = (legs || []).filter(leg => leg.pass && leg.chance != null)
  const { kept, alternates } = onePlayer(passing)
  const chance = kept.length ? kept.reduce((product, leg) => product * leg.chance, 1) : null
  const everyPriced = kept.length > 0 && kept.every(leg => leg.price != null && leg.price !== '')
  const singleBook = everyPriced && kept.length === 1 ? Number(kept[0].price) : null
  return {
    tier,
    legs: kept,
    alternates,
    failed: (legs || []).filter(leg => !leg.pass),
    chance,
    odds: singleBook != null ? singleBook : fairAmerican(chance),
    oddsLabel: everyPriced ? 'sportsbook' : 'model fair odds',
    empty: kept.length === 0,
  }
}

function legIdentity(leg) {
  return `${String(leg?.player || '').trim().toLowerCase()}|${leg?.statKey || leg?.kind || ''}|${leg?.line ?? ''}`
}

function productOf(legs) {
  return (legs || []).reduce((product, leg) => product * Number(leg.chance), 1)
}

/**
 * Balanced is the broader book. When its hit probability would land above
 * Safe, cap any shared leg at Safe's chance and add the lowest Safe legs
 * until the product is back at or under Safe.
 */
export function guardRiskOrder(safeCard, balancedCard) {
  if (!safeCard?.legs?.length || !balancedCard?.legs?.length) return { safe: safeCard, balanced: balancedCard }
  if (safeCard.chance == null || balancedCard.chance == null) return { safe: safeCard, balanced: balancedCard }
  if (safeCard.chance + 1e-9 >= balancedCard.chance) return { safe: safeCard, balanced: balancedCard }

  const safeBy = new Map()
  for (const leg of safeCard.legs) {
    if (!(leg?.chance > 0 && leg.chance < 1)) continue
    safeBy.set(legIdentity(leg), leg)
  }
  const seen = new Set()
  const legs = []
  let changed = false
  for (const leg of balancedCard.legs) {
    if (!(leg?.chance > 0 && leg.chance < 1)) continue
    const id = legIdentity(leg)
    seen.add(id)
    const strict = safeBy.get(id)
    if (strict && strict.chance < leg.chance) {
      legs.push({ ...leg, chance: strict.chance, guarded: true })
      changed = true
    } else {
      legs.push(leg)
    }
  }
  const missing = [...safeBy.values()]
    .filter(leg => !seen.has(legIdentity(leg)))
    .sort((a, b) => a.chance - b.chance || String(a.player).localeCompare(String(b.player)) || String(a.statKey || '').localeCompare(String(b.statKey || '')))
  let chance = productOf(legs)
  for (const leg of missing) {
    if (chance + 1e-9 <= safeCard.chance) break
    legs.push({ ...leg, id: `${leg.id}:guard`, tier: 'balanced', source: 'risk-guard', guarded: true })
    chance *= leg.chance
    changed = true
  }
  if (!changed && chance + 1e-9 <= safeCard.chance) return { safe: safeCard, balanced: balancedCard }
  let guard = 'broadened'
  if (chance + 1e-9 > safeCard.chance) {
    chance = safeCard.chance
    guard = 'capped'
  }
  return {
    safe: safeCard,
    balanced: {
      ...balancedCard,
      legs,
      chance,
      odds: fairAmerican(chance),
      oddsLabel: 'model fair odds',
      empty: legs.length === 0,
      guard,
    },
  }
}

function stackPool(legs) {
  const seen = new Set()
  const pool = []
  for (const leg of legs || []) {
    if (!leg?.id || seen.has(leg.id)) continue
    if (!(leg.chance > 0 && leg.chance < 1)) continue
    if (leg.pass === false && leg.chance + 1e-9 < UPSIDE_HIT_RATE_MIN) continue
    seen.add(leg.id)
    pool.push(leg)
  }
  return pool
}

function sameTeam(a, b) {
  const left = String(a?.team || '').trim().toUpperCase()
  const right = String(b?.team || '').trim().toUpperCase()
  return Boolean(left) && left === right
}

function samePlayer(a, b) {
  const left = String(a?.player || '').trim().toLowerCase()
  const right = String(b?.player || '').trim().toLowerCase()
  return Boolean(left) && left === right
}

function role(position) {
  if (!position) return null
  return position === 'FB' ? 'RB' : position
}

export function stackPartner(anchor, candidate) {
  if (!anchor || !candidate || samePlayer(anchor, candidate) || !sameTeam(anchor, candidate)) return null
  const anchorRole = role(anchor.position)
  const candidateRole = role(candidate.position)
  const anchorPass = PASS_KEYS.has(anchor.statKey) && (anchorRole === 'QB' || anchorRole == null)
  const candidateCatch = CATCH_KEYS.has(candidate.statKey) && (candidateRole === 'WR' || candidateRole === 'TE')
  const candidatePass = PASS_KEYS.has(candidate.statKey) && (candidateRole === 'QB' || candidateRole == null)
  const anchorCatch = CATCH_KEYS.has(anchor.statKey) && (anchorRole === 'WR' || anchorRole === 'TE')
  if ((anchorPass && candidateCatch) || (candidatePass && anchorCatch)) return 'pass-catch'
  const anchorMl = anchor.kind === 'ml'
  const candidateRb = candidateRole === 'RB' && RUSH_VOLUME_KEYS.has(candidate.statKey)
  const candidateMl = candidate.kind === 'ml'
  const anchorRb = anchorRole === 'RB' && RUSH_VOLUME_KEYS.has(anchor.statKey)
  if ((anchorMl && candidateRb) || (candidateMl && anchorRb)) return 'win-rush'
  return null
}

export function correlatedStackOptions(anchors, pool, hiddenIds = []) {
  const hidden = new Set(hiddenIds || [])
  const seen = new Set()
  const options = []
  for (const anchor of anchors || []) {
    const partners = []
    for (const candidate of pool || []) {
      if (!candidate?.id || hidden.has(candidate.id) || seen.has(candidate.id)) continue
      if (!(candidate.chance > 0 && candidate.chance < 1)) continue
      const kind = stackPartner(anchor, candidate)
      if (!kind) continue
      partners.push({ candidate, kind })
    }
    partners.sort((a, b) => (
      (b.candidate.chance ?? 0) - (a.candidate.chance ?? 0)
      || String(a.candidate.label || '').localeCompare(String(b.candidate.label || ''))
    ))
    const taken = new Set()
    for (const row of partners) {
      const stat = row.candidate.statKey || row.candidate.stat || row.candidate.id
      if (taken.has(stat)) continue
      taken.add(stat)
      seen.add(row.candidate.id)
      options.push({
        ...row.candidate,
        stackKind: row.kind,
        stacksWith: anchor.id,
        stackNote: row.kind === 'win-rush' ? 'Win + RB volume' : 'QB + receiver',
      })
      if (taken.size >= 3) break
    }
  }
  return options
}

export function summarizeSelection(card, extraLegs = []) {
  const base = card?.legs || []
  const seen = new Set(base.map(leg => leg.id))
  const extras = []
  for (const leg of extraLegs || []) {
    if (!leg?.id || seen.has(leg.id) || !(leg.chance > 0 && leg.chance < 1)) continue
    seen.add(leg.id)
    extras.push(leg)
  }
  const legs = [...base, ...extras]
  if (!legs.length) {
    return {
      legs,
      extras,
      chance: null,
      odds: null,
      oddsLabel: card?.oddsLabel || 'model fair odds',
      empty: true,
      correlated: false,
    }
  }
  if (!extras.length) {
    return {
      legs,
      extras,
      chance: card?.chance ?? null,
      odds: card?.odds ?? null,
      oddsLabel: card?.oddsLabel || 'model fair odds',
      empty: Boolean(card?.empty),
      correlated: false,
    }
  }
  const chance = productOf(legs)
  return {
    legs,
    extras,
    chance,
    odds: fairAmerican(chance),
    oddsLabel: 'model fair odds',
    empty: false,
    correlated: true,
  }
}

export function slipKind(count) {
  return Number(count) === 1 ? 'single' : 'parlay'
}

export function legEstimate(leg) {
  const hits = Number.isFinite(Number(leg?.sampleHits))
    ? Number(leg.sampleHits)
    : (Number.isFinite(Number(leg?.gates?.hitRate?.hits)) ? Number(leg.gates.hitRate.hits) : null)
  const n = Number.isFinite(Number(leg?.sampleN))
    ? Number(leg.sampleN)
    : (Number.isFinite(Number(leg?.gates?.hitRate?.n)) ? Number(leg.gates.hitRate.n) : null)
  const method = leg?.estimateMethod
    || (leg?.gates
      ? `Last ${RECENT_GAME_CAP} recorded games, unweighted hit rate at this line`
      : 'Overlap screen. The hit count and sample size were not stored on this leg.')
  return { hits, n, method }
}

export function touchdownGapText(leg, board) {
  if (!board || !(Number(leg?.chance) >= 0)) return ''
  const card = percentText(leg.chance)
  const listed = percentText(board.prob)
  if (card === '—' || listed === '—' || card === listed) return ''
  const method = leg?.estimateMethod || 'a hit rate'
  const fileStatus = board.status
    ? ` The touchdown file status is ${board.status}.`
    : ' The touchdown file does not store an injury on this probability.'
  const reason = board.reason ? ` (${board.reason})` : ''
  return `Weekly Touchdowns lists ${listed} for ${board.prop}. That figure is the Poisson chance from expected touchdowns this week${reason}.${fileStatus} This card shows ${card} from a different estimate: ${method} A questionable tag does not change either percentage.`
}

export function propsUnpriced(legs) {
  return (legs || []).some(leg => leg?.kind !== 'ml' && (leg?.price == null || leg?.price === ''))
}

export function buildGatedParlays({ players, allowanceFor, safeLegs, moneyline, sampleLabel = 'Season' }) {
  const safeEval = []
  const upsideEval = []
  for (const player of players || []) {
    const position = player?.position === 'FB' ? 'RB' : player?.position
    const specs = THRESHOLDS[position] || []
    const index = breakoutIndexFor(player)
    for (const spec of specs) {
      for (const tier of ['safe', 'upside']) {
        const allowed = typeof allowanceFor === 'function' ? allowanceFor(player, position, spec, tier) : null
        const leg = evaluatePropLeg({ player, position, spec, tier, allowed, breakoutIndex: index })
        if (tier === 'safe') safeEval.push(leg)
        else upsideEval.push(leg)
      }
    }
  }
  const overlap = (safeLegs || []).map(leg => shapeSafeLeg(leg, sampleLabel)).filter(leg => leg.player)
  if (moneyline) overlap.unshift(moneyline)
  const ordered = guardRiskOrder(assemble('safe', safeEval), assemble('balanced', overlap))
  return {
    safe: { ...ordered.safe, pool: stackPool(safeEval) },
    balanced: { ...ordered.balanced, pool: stackPool([...safeEval, ...overlap]) },
    upside: { ...assemble('upside', upsideEval), pool: stackPool(upsideEval) },
  }
}

export function ladderRows(cards) {
  let previous = null
  return ['safe', 'balanced', 'upside'].map(tier => {
    const card = cards[tier]
    let delta = null
    if (!card.empty && previous && previous.chance != null && card.chance != null) {
      delta = Math.round((card.chance - previous.chance) * 1000) / 10
    }
    if (!card.empty) previous = card
    return { ...card, delta }
  })
}

export function moneylinePriceLine(boardRow, parlayGame, year) {
  const posted = boardRow?.odds?.moneyline
  const book = boardRow?.odds?.book || 'DraftKings'
  const asOf = completeSavedStamp(boardRow?.odds?.asOf || parlayGame?.snapshot?.game_asof, year)
  const source = boardRow?.pick?.spreadSource || boardRow?.odds?.source || 'ESPN scoreboard'
  const tail = [source, asOf].filter(Boolean).join(' · ')
  if (posted && (posted.away != null || posted.home != null)) {
    const away = posted.away == null ? '—' : formatAmerican(posted.away)
    const home = posted.home == null ? '—' : formatAmerican(posted.home)
    const body = `${book} ML ${boardRow.away} ${away} / ${boardRow.home} ${home}`
    return tail ? `${body} · ${tail}` : body
  }
  const legs = (parlayGame?.legs || []).filter(leg => (leg.kind === 'ml' || leg.market === 'ML') && leg.price != null)
  if (!legs.length) return null
  const body = legs.map(leg => `${leg.team} ${formatAmerican(leg.price)} ${leg.book || book}`).join(' / ')
  return tail ? `${body} · ${tail}` : body
}

export function priceStampLines({ year, boardRow, parlayGame, tdGame, throughWeek, historySource, historyAsOf }) {
  const ml = moneylinePriceLine(boardRow, parlayGame, year)
  const snap = tdGame?.priceSnapshot
  const propsAsOf = snap?.asOf || parlayGame?.snapshot?.props_asof || null
  const propsPriced = Number(snap?.playersPriced) > 0 || Boolean(propsAsOf)
  const propsSource = snap?.source || 'saved snapshot'
  const propsText = propsPriced && propsAsOf
    ? `Prop prices · ${propsSource} · ${completeSavedStamp(propsAsOf, year)}`
    : `Prop prices · ${snap?.note || parlayGame?.snapshot?.note || 'No sportsbook prop snapshot. Prices left blank.'}`
  const source = historySource || 'nflverse'
  let stats = 'Statistics · week coverage is not in the history file'
  if (throughWeek != null) stats = `Statistics · through Week ${throughWeek} · ${source}`
  else if (historyAsOf) stats = `Statistics · ${historyAsOf} · ${source}`
  return [
    { id: 'prices', text: ml ? `Sportsbook lines · ${ml}` : 'Sportsbook lines · no moneyline in the saved file' },
    { id: 'props', text: propsText },
    { id: 'stats', text: stats },
  ]
}
