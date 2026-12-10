// Gated same-game parlays. Safe keeps the current overlap screen plus the
// team win. Balanced and Upside quote the Flyers Safe or Breakout line and
// keep a leg only when the projection, that line, and the last-10 hit rate
// all pass. Upside also needs a breakout index of 70 or more. The moneyline
// uses the board pWin, never a second probability stored on the parlay file.

import { breakoutRating } from './breakout.js'
import { valid } from './model.js'
import { THRESHOLDS } from './thresholds.js'

export const HIT_RATE_MIN = 0.6
export const RECENT_GAME_CAP = 10
export const BREAKOUT_INDEX_MIN = 70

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

export function hitGate(logs, key, line) {
  const values = lastRecorded(logs, key)
  const hits = values.filter(value => value >= line).length
  const n = values.length
  const rate = n ? hits / n : null
  return {
    pass: rate != null && rate + 1e-9 >= HIT_RATE_MIN,
    hits,
    n,
    rate,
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
  const line = tier === 'upside' ? spec.breakout : spec.safe
  const index = breakoutIndex === undefined ? breakoutRating(player) : breakoutIndex
  const gates = {
    projection: projectionGate(projectionValue(player, spec.key), line),
    defense: defenseGate(line, line, allowed),
    hitRate: hitGate(player?.logs, spec.key, line),
    breakout: indexGate(index, tier === 'upside'),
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
  if (!gates.hitRate.pass) reasons.push(`hit rate ${gates.hitRate.text} is under 60% of the last ${RECENT_GAME_CAP} recorded games`)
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
    tier: 'safe',
    tiers: ['safe'],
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
  }
}

export function shapeSafeLeg(leg) {
  const name = typeof leg?.player === 'string' ? leg.player : leg?.player?.name
  const stat = leg?.theme?.spec?.title || leg?.market || ''
  const chance = Number.isFinite(Number(leg?.playerRate)) ? Number(leg.playerRate) : Number.isFinite(Number(leg?.p)) ? Number(leg.p) : null
  return {
    id: leg?.id || `${name}:${stat}`,
    kind: 'prop',
    player: name || '',
    playerId: String(leg?.player?.id || name || ''),
    team: leg?.theme?.offense?.abbr || leg?.team || '',
    position: leg?.player?.position || leg?.pos || '',
    stat,
    statKey: leg?.theme?.spec?.key || '',
    line: leg?.line,
    label: `${name || 'Player'} ${formatLine(leg?.line)}+ ${String(stat).toLowerCase()}`.trim(),
    tier: 'safe',
    source: 'safe',
    side: leg?.side || 'over',
    chance,
    pass: chance != null,
    price: leg?.price ?? null,
    gates: null,
    breakoutIndex: Number.isFinite(Number(leg?.betsIndex)) ? Number(leg.betsIndex) : null,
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

export function buildGatedParlays({ players, allowanceFor, safeLegs, moneyline }) {
  const balanced = []
  const upside = []
  for (const player of players || []) {
    const position = player?.position === 'FB' ? 'RB' : player?.position
    const specs = THRESHOLDS[position] || []
    const index = breakoutIndexFor(player)
    for (const spec of specs) {
      for (const tier of ['balanced', 'upside']) {
        const allowed = typeof allowanceFor === 'function' ? allowanceFor(player, position, spec, tier) : null
        const leg = evaluatePropLeg({ player, position, spec, tier, allowed, breakoutIndex: index })
        if (tier === 'balanced') balanced.push(leg)
        else upside.push(leg)
      }
    }
  }
  const safe = (safeLegs || []).map(shapeSafeLeg).filter(leg => leg.player)
  if (moneyline) safe.unshift(moneyline)
  return {
    safe: assemble('safe', safe),
    balanced: assemble('balanced', balanced),
    upside: assemble('upside', upside),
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

export function moneylinePriceLine(boardRow, parlayGame) {
  const posted = boardRow?.odds?.moneyline
  const book = boardRow?.odds?.book || 'DraftKings'
  if (posted && (posted.away != null || posted.home != null)) {
    const away = posted.away == null ? '—' : formatAmerican(posted.away)
    const home = posted.home == null ? '—' : formatAmerican(posted.home)
    return `${book} ML ${boardRow.away} ${away} / ${boardRow.home} ${home}`
  }
  const legs = (parlayGame?.legs || []).filter(leg => (leg.kind === 'ml' || leg.market === 'ML') && leg.price != null)
  if (!legs.length) return null
  return legs.map(leg => `${leg.team} ${formatAmerican(leg.price)} ${leg.book || book}`).join(' / ')
}
