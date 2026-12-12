// Frozen, out-of-sample grades already stored in the repo.
// Winner probabilities on the board file are compared with the market-alone
// curve of the same frozen DraftKings spread. Nothing here invents a result.

import flyersGrades from './flyers-grades-2026.json' with { type: 'json' }
import mismatchThresholds from './mismatch-thresholds.json' with { type: 'json' }
import { WIN_SIGMA, normalCdf } from '../props/gamePredict.js'

export function indexFinals(games) {
  const map = new Map()
  for (const game of games || []) {
    const away = Number(game?.away?.points ?? game?.final?.away?.points)
    const home = Number(game?.home?.points ?? game?.final?.home?.points)
    if (!Number.isFinite(away) || !Number.isFinite(home)) continue
    map.set(String(game.id), { away, home })
  }
  return map
}

function brier(pairs) {
  if (!pairs.length) return null
  const mean = pairs.reduce((sum, [probability, outcome]) => sum + (probability - outcome) ** 2, 0) / pairs.length
  return Math.round(mean * 10000) / 10000
}

function homeWinProbFromSpread(homeLine) {
  const line = Number(homeLine)
  if (!Number.isFinite(line)) return null
  return normalCdf((-line) / WIN_SIGMA)
}

function blendedHomeProb(game) {
  const probability = Number(game?.pick?.pWin)
  const winner = game?.pick?.winnerAbbr
  if (!(probability > 0 && probability < 1) || !winner) return null
  if (winner === game.home) return probability
  if (winner === game.away) return 1 - probability
  return null
}

/**
 * Grade one frozen board week. Returns null unless every game on that file
 * has a final score, so an open week is not published as a partial record.
 */
export function gradeBoardAgainstFinals(board, finalsById) {
  const games = Array.isArray(board?.games) ? board.games : []
  if (!games.length || !finalsById) return null
  const resolved = games.map(game => ({ game, score: finalsById.get(String(game.id)) || null }))
  if (resolved.some(row => !row.score)) return null
  let blendWins = 0
  let blendLosses = 0
  let blendPushes = 0
  let marketWins = 0
  let marketLosses = 0
  let marketPushes = 0
  const blendPairs = []
  const marketPairs = []
  for (const { game, score } of resolved) {
    const tie = score.away === score.home
    const homeWon = score.home > score.away
    const pick = game.pick
    if (pick?.winnerAbbr && !pick.modelOnly && pick.pickType !== 'no-pick') {
      if (tie) blendPushes += 1
      else if ((homeWon && pick.winnerAbbr === game.home) || (!homeWon && pick.winnerAbbr === game.away)) blendWins += 1
      else blendLosses += 1
    }
    const blendHome = blendedHomeProb(game)
    const marketHome = homeWinProbFromSpread(game?.odds?.spread?.homeLine)
    if (!tie && blendHome != null) blendPairs.push([blendHome, homeWon ? 1 : 0])
    if (!tie && marketHome != null) {
      marketPairs.push([marketHome, homeWon ? 1 : 0])
      if (marketHome === 0.5) marketPushes += 1
      else if ((marketHome > 0.5 && homeWon) || (marketHome < 0.5 && !homeWon)) marketWins += 1
      else marketLosses += 1
    }
  }
  return {
    week: board.week,
    season: board.season,
    generatedAt: board.generatedAt || null,
    n: games.length,
    blend: { wins: blendWins, losses: blendLosses, pushes: blendPushes, n: blendWins + blendLosses + blendPushes },
    market: { wins: marketWins, losses: marketLosses, pushes: marketPushes, n: marketWins + marketLosses + marketPushes },
    brierBlend: brier(blendPairs),
    brierMarket: brier(marketPairs),
  }
}

export function calibrationSlices(reports) {
  const winners = []
  const touchdowns = []
  let propN = 0
  for (const report of reports || []) {
    if (!report || report.partial === true) continue
    const block = report.picks?.winners
    if (block && Number(block.n) > 0) {
      winners.push({
        week: report.week,
        n: Number(block.n) || 0,
        wins: Number(block.wins) || 0,
        losses: Number(block.losses) || 0,
        pushes: Number(block.pushes) || 0,
      })
    }
    propN += Number(report.picks?.n) || 0
    const anytime = report.touchdowns?.anytime
    if (anytime && Number(anytime.n) > 0) {
      touchdowns.push({
        week: report.week,
        n: anytime.n,
        predictedRate: anytime.predictedRate,
        actualRate: anytime.actualRate,
        brier: anytime.brier,
      })
    }
  }
  return { winners, touchdowns, propN }
}

export function flyerSamples(file = flyersGrades) {
  return Object.entries(file?.weeks || {}).map(([week, block]) => {
    const rows = Array.isArray(block?.rows) ? block.rows : []
    const hits = rows.filter(row => row.result === 'hit').length
    const misses = rows.filter(row => row.result === 'miss').length
    const pending = rows.filter(row => row.result === 'pending' || row.result == null).length
    return { week: Number(week), final: block?.final === true, hits, misses, pending, n: hits + misses }
  }).sort((a, b) => a.week - b.week)
}

export function rateText(wins, losses) {
  const decided = Number(wins) + Number(losses)
  if (!decided) return '—'
  const pct = Math.round((1000 * wins) / decided) / 10
  return Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(1)}%`
}

export function shareText(rate) {
  const value = Number(rate)
  if (!Number.isFinite(value)) return '—'
  const pct = Math.round(value * 1000) / 10
  return Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(1)}%`
}

export function buildAccuracyReport({ calibrations, boards, finals }) {
  const slices = calibrationSlices(calibrations)
  const finalsById = finals instanceof Map ? finals : indexFinals(finals)
  const boardGrades = (boards || [])
    .map(board => gradeBoardAgainstFinals(board, finalsById))
    .filter(Boolean)
  const winnerDecided = slices.winners.reduce((sum, row) => sum + row.wins + row.losses, 0)
  const winnerN = slices.winners.reduce((sum, row) => sum + row.n, 0)
  return {
    winners: slices.winners,
    winnerN,
    winnerDecided,
    touchdowns: slices.touchdowns,
    propN: slices.propN,
    boardGrades,
    flyers: flyerSamples(),
    mismatchNote: typeof mismatchThresholds?.note === 'string' ? mismatchThresholds.note : '',
    parlayCardsGraded: 0,
  }
}
