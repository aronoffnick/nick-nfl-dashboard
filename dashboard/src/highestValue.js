// Highest Value picks one angle per game: spread, moneyline, or total.
// Spread and total edges are points. Moneyline edge is win-prob minus implied,
// scaled onto the same 12.5-point winner-margin curve so the three can be ranked.
import { americanImplied } from './matchupValue.js'
import { moneylineEv, moneylinePrice } from './mlLean.js'
import { scatterGameKey } from './props/scatterCheck.js'
import { displayedPickSide, pickedTeamSpread, spreadEdge } from './spreadValue.js'

export const VALUE_THRESHOLD = 1.5
export const VALUE_SOLID = 3.5
export const VALUE_STRONG = 5.5
const MARGIN_SCALE = 12.5

export function highestValueTier(edge) {
  const value = finite(edge)
  if (value == null || value < VALUE_THRESHOLD) return 'neutral'
  if (value >= VALUE_STRONG) return 'strong'
  if (value >= VALUE_SOLID) return 'solid'
  return 'moderate'
}

export function highestValueClass(edge) {
  const tier = highestValueTier(edge)
  if (tier === 'strong') return 'value-strong'
  if (tier === 'solid') return 'value-solid'
  if (tier === 'moderate') return 'value-moderate'
  return ''
}

function finite(value) {
  if (value == null || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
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

export function closingTotal(game, oddsFile, boardFile) {
  const started = Boolean(game?.started || game?.final)
  const row = oddsRow(oddsFile, game)
  if (started) {
    const locked = finite(row?.closingTotal?.line ?? row?.closingTotal)
    if (locked != null) return locked
  }
  const saved = finite(row?.total?.line ?? row?.total)
  if (saved != null) return saved
  return finite(boardGame(boardFile, game)?.odds?.total)
}

function projectedTotal(game, frozen) {
  const away = finite(frozen?.pick?.awayPoints ?? game?.awayPoints)
  const home = finite(frozen?.pick?.homePoints ?? game?.homePoints)
  if (away == null || home == null) return null
  return Math.round((away + home) * 10) / 10
}

function winProb(game, frozen) {
  const raw = frozen?.pick?.pWin ?? game?.pWin
  const value = finite(raw)
  if (value == null) return null
  return value > 1 ? value / 100 : value
}

function signed(line) {
  const value = finite(line)
  if (value == null) return ''
  const shown = Number.isInteger(value) ? String(value) : String(value)
  return value > 0 ? `+${shown}` : shown
}

function spreadLabel(abbr, line) {
  return `${abbr} ${signed(line)}`
}

function mlScore(prob, implied) {
  if (prob == null || implied == null) return null
  return Math.round(((prob - implied) * MARGIN_SCALE) * 10) / 10
}

/**
 * Single best value angle. Returns { label, title, kind, edge } or a dash.
 */
export function highestValue(game, frozen, homeLine, oddsFile, boardFile) {
  const none = { label: '—', title: 'No angle clears the value threshold', kind: null, edge: null }
  const pick = displayedPickSide(game, frozen)
  const candidates = []

  if (pick && homeLine != null) {
    const edge = spreadEdge(game, frozen, homeLine)
    const side = pickedTeamSpread(game, homeLine, pick.abbr)
    if (edge != null && Math.abs(edge) >= VALUE_THRESHOLD && side != null) {
      const home = String(game.home?.abbr || '')
      const away = String(game.away?.abbr || '')
      const valueSide = edge >= VALUE_THRESHOLD ? pick.abbr : (String(pick.abbr).toUpperCase() === home.toUpperCase() ? away : home)
      const valueLine = edge >= VALUE_THRESHOLD ? side : -side
      const rankEdge = Math.abs(edge)
      candidates.push({
        kind: 'spread',
        edge: rankEdge,
        label: spreadLabel(valueSide, valueLine),
        title: `Spread edge ${edge > 0 ? '+' : ''}${edge.toFixed(1)} pts (proj ${pick.abbr} ${signed(-pick.margin)} vs ${signed(side)})`,
      })
    }
  }

  if (pick) {
    const price = moneylinePrice(game, pick.abbr, oddsFile, boardFile)
    const implied = americanImplied(price)
    const prob = winProb(game, frozen)
    const ev = moneylineEv(prob, price)
    const scored = mlScore(prob, implied)
    if (ev != null && ev > 0 && scored != null && scored >= VALUE_THRESHOLD) {
      candidates.push({
        kind: 'ml',
        edge: scored,
        label: `${pick.abbr} ML`,
        title: `ML lean: EV ${(ev * 100).toFixed(1)}% vs implied odds`,
      })
    }
  }

  const marketTotal = closingTotal(game, oddsFile, boardFile)
  const modelTotal = projectedTotal(game, frozen)
  if (marketTotal != null && modelTotal != null) {
    const delta = Math.round((modelTotal - marketTotal) * 10) / 10
    if (Math.abs(delta) > VALUE_THRESHOLD) {
      const over = delta > 0
      candidates.push({
        kind: 'total',
        edge: Math.abs(delta),
        label: `${over ? 'Over' : 'Under'} ${marketTotal}`,
        title: `${over ? 'Over' : 'Under'} edge ${over ? '+' : '-'}${Math.abs(delta).toFixed(1)} pts vs ${marketTotal}`,
      })
    }
  }

  if (!candidates.length) return none
  candidates.sort((a, b) => b.edge - a.edge || a.kind.localeCompare(b.kind))
  return candidates[0]
}
