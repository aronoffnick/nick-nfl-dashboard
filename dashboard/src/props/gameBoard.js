import { projectTeam } from './model.js'
import { betSignalScore } from './signals.js'
import { fileForWeek } from '../data/weekFiles.js'
import { scatterAbbrev } from './scatterCheck.js'
import { applyScatter } from './pipelineProjection.js'
import { applyQbStarter } from './qbStarter.js'

export { betSignalScore }
export { THRESHOLDS } from './thresholds.js'

const cache = new Map()

/** One projectTeam pass per game, then the week file's projections where they exist. */
export function boardFor(data, matchup, roster, halfLife, window) {
  const key = [data?.year, data?.week, matchup?.id, halfLife, window, roster ? Object.keys(roster).length : 0].join('|')
  const saved = cache.get(key)
  if (saved) return saved
  const players = [[matchup.away, matchup.home], [matchup.home, matchup.away]].flatMap(([offense, opponent]) =>
    projectTeam(data, offense, opponent, roster, halfLife, window).map(player => ({ ...player, offense, opponent, team: offense }))
  )
  const file = fileForWeek('scatter', data?.week)
  const gameKey = `${scatterAbbrev(matchup.away.abbr)}-${scatterAbbrev(matchup.home.abbr)}`
  const scatterPlayers = file.matched ? file.data?.games?.[gameKey]?.players : null
  const used = scatterPlayers ? applyScatter(players, scatterPlayers) : 0
  const adjusted = applyQbStarter(players, data?.week, data?.games)
  const result = { players: adjusted, source: used ? 'pipeline' : 'browser', asOf: file.data?.source || null }
  cache.set(key, result)
  return result
}
