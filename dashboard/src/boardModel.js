import { kickedOff } from '../api/picksCore.js'
import { teamFeed } from './props/availability.js'
import { applyTeamStarter } from './props/qbStarter.js'
import { HFA, marketHomeMargin, marketImpliedPoints, pointDiffs, predictMargin, qb1Situation } from './props/gamePredict.js'
import { scatterGameKey } from './props/scatterCheck.js'

const metrics = [
  ['passO', 'Pass offense', false],
  ['rushO', 'Rush offense', false],
  ['passD', 'Pass defense', true],
  ['rushD', 'Rush defense', true],
]

export function compute(data, halfLife, advantage, mode, liveStatus = null, marketOdds = null) {
  if (!data) return null
  const all = Object.values(data.teams).map(team => {
    const history = data.games.filter(g => g.away.id === team.id || g.home.id === team.id)
      .sort((a, b) => new Date(a.date) - new Date(b.date))
    const rows = history.map((g, i) => {
      const atHome = g.home.id === team.id
      const self = atHome ? g.home : g.away
      const opponent = atHome ? g.away : g.home
      const venue = g.neutral ? 0 : (atHome ? advantage / 2 : -advantage / 2)
      return {
        weight: 2 ** (-(history.length - 1 - i) / halfLife),
        passO: self.pass, rushO: self.rush, passD: opponent.pass, rushD: opponent.rush,
        pf: self.points - venue, pa: opponent.points + venue,
        rawPF: self.points, rawPA: opponent.points,
      }
    })
    const average = (key, weighted) => rows.reduce((s, r) => s + r[key] * (weighted ? r.weight : 1), 0) /
      rows.reduce((s, r) => s + (weighted ? r.weight : 1), 0)
    const season = Object.fromEntries(metrics.map(([k]) => [k, average(k, false)]))
    const recent = Object.fromEntries(metrics.map(([k]) => [k, average(k, true)]))
    return {
      ...team, season, recent, display: mode === 'recent' ? recent : season,
      pf: average('pf', true), pa: average('pa', true),
      ppg: average('rawPF', false), papg: average('rawPA', false), n: rows.length,
      wins: rows.filter(r => r.rawPF > r.rawPA).length,
      losses: rows.filter(r => r.rawPF < r.rawPA).length,
      ties: rows.filter(r => r.rawPF === r.rawPA).length, ranks: {},
    }
  })
  for (const [key, , lower] of metrics) {
    for (const t of all) {
      t.ranks[key] = 1 + all.filter(o => lower ? o.display[key] < t.display[key] : o.display[key] > t.display[key]).length
    }
  }
  const teams = Object.fromEntries(all.map(t => [t.id, t]))
  const pointMean = all.reduce((s, t) => s + t.pf, 0) / all.length
  const yardMean = all.reduce((s, t) => s + t.recent.passO + t.recent.rushO, 0) / all.length
  function expected(offense, defense) {
    const scoring = (offense.pf + defense.pa) / 2
    const yards = (offense.recent.passO + defense.recent.passD +
      offense.recent.rushO + defense.recent.rushD) / 2
    return .8 * scoring + .2 * (pointMean + .06 * (yards - yardMean))
  }
  const matchups = data.matchups.map(g => {
    const away = teams[g.away], home = teams[g.home]
    const awayScored = applyTeamStarter(away, data.week, teamFeed(liveStatus, away?.abbr), undefined, data.games)
    const homeScored = applyTeamStarter(home, data.week, teamFeed(liveStatus, home?.abbr), undefined, data.games)
    const hfa = g.neutral ? 0 : advantage
    const halfPoint = value => Math.round(value * 2) / 2
    const line = postedHomeLine(marketOdds, away?.abbr, home?.abbr)
    const implied = marketImpliedPoints(line?.total, line?.homeLine)
    const round2 = value => Math.round(value * 100) / 100
    const awayPoints = implied ? round2(implied.away) : halfPoint(Math.max(0, expected(awayScored, home) - hfa / 2))
    const homePoints = implied ? round2(implied.home) : halfPoint(Math.max(0, expected(homeScored, away) + hfa / 2))
    const signedMargin = homePoints - awayPoints
    const awayQb = qb1Situation(away?.abbr, data.week, data.games, teamFeed(liveStatus, away?.abbr))
    const homeQb = qb1Situation(home?.abbr, data.week, data.games, teamFeed(liveStatus, home?.abbr))
    const predicted = predictMargin({
      awayDiffs: pointDiffs(data.games, away?.id),
      homeDiffs: pointDiffs(data.games, home?.id),
      neutral: g.neutral,
      awayQbOut: awayQb.downgrade,
      homeQbOut: homeQb.downgrade,
      marketHomeMargin: marketHomeMargin(line?.homeLine),
      homeLine: line?.homeLine,
      homeAbbr: home?.abbr,
      awayAbbr: away?.abbr,
      homeId: home?.id,
      awayId: away?.id,
    })
    // The pick team and the margin have to name the same side. blendedMargin is
    // home-positive, and it equals the model margin when no spread is posted.
    // winnerId is left empty on that model-only margin, so a yardage-score
    // fallback can label the other team while the number stays the v3 margin.
    // Projected points stay on awayPoints and homePoints either way.
    const signedPick = predicted && Number.isFinite(predicted.blendedMargin) ? predicted.blendedMargin : signedMargin
    const margin = predicted ? predicted.margin : halfPoint(Math.abs(signedMargin))
    const winner = signedPick >= 0 ? home : away
    return {
      ...g, away, home, awayPoints, homePoints,
      margin,
      scoreMargin: halfPoint(Math.abs(signedMargin)),
      winner: predicted?.pickType === 'no-pick' && !predicted.modelOnly ? null : winner,
      pickType: predicted?.pickType || (margin < 0.5 ? 'no-pick' : 'pick'),
      modelOnly: predicted?.modelOnly ?? true,
      modelMargin: predicted?.modelMargin ?? null,
      blendedMargin: predicted?.blendedMargin ?? null,
      pWin: predicted?.pWin ?? null,
      rulesVersion: predicted?.rulesVersion || null,
      spreadAtPick: predicted?.spreadAtPick || null,
      spreadSource: predicted?.spreadSource || null,
      qb1Out: { away: awayQb.downgrade, home: homeQb.downgrade },
      qbUncertain: awayQb.uncertain || homeQb.uncertain,
      qbOverride: awayScored.qbOverride || homeScored.qbOverride || null,
      hfa: g.neutral ? 0 : HFA,
    }
  })
  return { teams: all, matchups }
}

function postedHomeLine(marketOdds, awayAbbr, homeAbbr) {
  const games = marketOdds?.games || {}
  const row = games[scatterGameKey(awayAbbr, homeAbbr)]
  if (!row?.spread || row.spread.homeLine == null) return null
  const total = row.total?.line
  return {
    homeLine: row.spread.homeLine,
    total: total == null || total === '' ? null : Number(total),
    asOf: row.asOf || marketOdds.asOf || null,
  }
}

/**
 * Official pre-kickoff pick. Projected points stay on the yardage model.
 * The pick margin is Game Predictor v3 (point differential, HFA 1.0, Phi / 12.5).
 * The winner is the side of that signed margin, including a model-only margin.
 * Quarterback downgrade and the DraftKings blend are applied when week and odds are present.
 * Python applies those again for the frozen file, using modelMargin, when this call has no odds.
 */
export function preKickoffBoard(data, matchup, marketOdds = null) {
  const kick = Date.parse(matchup.date)
  const games = (data.games || []).filter(game => Date.parse(game.date) < kick)
  const away = matchup.away?.id || matchup.away
  const home = matchup.home?.id || matchup.home
  const result = compute({
    ...data,
    games,
    week: data.week,
    matchups: [{ id: matchup.id, date: matchup.date, away, home, neutral: matchup.neutral }],
  }, 3, 2, 'recent', null, marketOdds)
  const game = result?.matchups?.[0]
  if (!game) return null
  const tossup = game.pickType === 'no-pick' && !game.modelOnly
  return {
    winnerId: tossup ? null : game.winner?.id ?? null,
    winnerAbbr: tossup ? null : game.winner?.abbr ?? null,
    margin: game.margin,
    tie: false,
    pickType: game.pickType,
    modelOnly: game.modelOnly,
    modelMargin: game.modelMargin,
    blendedMargin: game.blendedMargin,
    awayPoints: game.awayPoints,
    homePoints: game.homePoints,
    pWin: game.pWin,
    rulesVersion: game.rulesVersion,
    spreadAtPick: game.spreadAtPick,
    spreadSource: game.spreadSource,
    qb1Out: game.qb1Out,
    source: 'pre-kickoff',
  }
}

/** The pick using only games already played before this kickoff. Defaults match the board. */
export function preKickoffPick(data, matchup) {
  const board = preKickoffBoard(data, matchup)
  if (!board) return null
  return {
    winnerId: board.winnerId,
    winnerAbbr: board.winnerAbbr,
    margin: board.margin,
    tie: board.tie,
    source: board.source,
  }
}

export function boardSnapshot(game) {
  const noPick = game.pickType === 'no-pick' || game.modelOnly || !(Number(game.margin) >= 0.5)
  return {
    winnerId: noPick ? null : game.winner?.id,
    winnerAbbr: noPick ? null : game.winner?.abbr,
    margin: game.margin,
    tie: false,
    pickType: game.modelOnly || game.pickType === 'no-pick' ? 'no-pick' : 'pick',
    modelOnly: Boolean(game.modelOnly),
    spreadAtPick: game.spreadAtPick || null,
    rulesVersion: game.rulesVersion || null,
    source: 'board',
    savedAt: new Date().toISOString(),
  }
}

export function gradePick(pick, final) {
  if (!final) return null
  if (pick?.pickType === 'no-pick' || pick?.modelOnly) return 'no-pick'
  if (!pick || pick.tie || pick.winnerId == null) return '–'
  const awayPoints = final.away.points
  const homePoints = final.home.points
  if (awayPoints === homePoints) return '–'
  const winnerId = awayPoints > homePoints ? final.away.id : final.home.id
  return String(winnerId) === String(pick.winnerId) ? 'W' : 'L'
}

export function usableSnapshot(saved, game) {
  if (!saved) return null
  if (saved.source === 'board' && Date.parse(saved.savedAt) >= Date.parse(game.date)) return null
  return saved
}

/**
 * The snapshot to store for this game. Once kickoff has passed, the saved
 * pick stays as it was. A missing pick is not invented after kickoff.
 * Before kickoff, the snapshot updates only when the pick itself changes.
 */
export function nextSavedSnapshot(prior, game, stamp = {}, now = Date.now()) {
  if (!game) return prior || null
  if (kickedOff(game.date, now) || game.started || game.final) return prior || null
  const next = { ...boardSnapshot(game), ...stamp, kickoff: game.date }
  if (!prior || prior.winnerId !== next.winnerId || prior.margin !== next.margin || prior.tie !== next.tie) return next
  if (prior.week !== stamp.week || prior.season !== stamp.season || prior.away !== stamp.away || prior.home !== stamp.home || !prior.kickoff) {
    return { ...prior, ...stamp, kickoff: prior.kickoff || game.date }
  }
  return prior
}
