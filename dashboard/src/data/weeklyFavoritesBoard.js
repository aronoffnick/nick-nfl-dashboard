import board from './weekly-favorites-board.json' with { type: 'json' }
import { chipText, selectWeeklyChips } from '../weeklyFavoriteModel.js'

function text(value) {
  return String(value ?? '').trim()
}

function normalizePick(pick) {
  if (!pick || typeof pick !== 'object') return null
  const team = text(pick.team)
  const abbr = text(pick.abbr || pick.team)
  const opponent = text(pick.opponent)
  const marginRaw = pick.margin ?? pick.projectedMargin
  const margin = typeof marginRaw === 'number' ? marginRaw : Number(marginRaw)
  const spread = text(pick.spread ?? pick.marketSpread)
  const gameId = text(pick.gameId)
  const rationale = text(pick.rationale)
  if (!team || !abbr || !opponent || !Number.isFinite(margin) || !spread || typeof pick.upset !== 'boolean' || !gameId || !rationale) return null
  const matchup = text(pick.matchup) || (pick.homeAway === 'home' ? `${opponent} @ ${abbr}` : `${abbr} @ ${opponent}`)
  return {
    team,
    abbr,
    opponent,
    margin,
    spread,
    upset: pick.upset,
    gameId,
    rationale,
    matchup,
    kickoffEt: text(pick.kickoffEt),
  }
}

export function shortKickoff(kickoffEt) {
  const match = text(kickoffEt).match(/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)\b.*?(\d{1,2}:\d{2})\s*([AP]M)\s*ET\b/i)
  if (!match) return ''
  return `${match[1]} ${match[2]} ${match[3].toUpperCase()} ET`
}

export function loadWeeklyFavorites(source = board) {
  const picks = Array.isArray(source?.picks) ? source.picks : null
  if (!picks?.length) return null
  const normalized = picks.map(normalizePick)
  if (normalized.some(pick => !pick)) return null
  const sourceName = text(source.source)
  const week = Number(source.week)
  const updatedEt = text(source.updatedEt || source.generatedAtEt || source.odds?.snapshotEt)
  if (!sourceName || !Number.isInteger(week) || !updatedEt) return null
  return {
    source: sourceName,
    week,
    updatedEt,
    snapshotEt: text(source.odds?.snapshotEt) || updatedEt,
    picks: normalized.slice(0, 5).map(pick => ({
      ...pick,
      label: `${pick.abbr} by ${pick.margin.toFixed(1)}`,
      kickoff: shortKickoff(pick.kickoffEt),
    })),
  }
}

function fallbackPills(matchups) {
  return selectWeeklyChips(matchups).map(({ game, upset }) => ({
    gameId: String(game.id),
    abbr: game.winner?.abbr || '',
    team: game.winner?.abbr || '',
    opponent: '',
    margin: game.margin,
    spread: '',
    upset,
    rationale: '',
    matchup: game.away?.abbr && game.home?.abbr ? `${game.away.abbr} @ ${game.home.abbr}` : '',
    kickoffEt: '',
    kickoff: '',
    label: chipText(game),
    logo: game.winner?.logo || '',
  }))
}

export function resolveWeeklyFavorites(matchups, source = board) {
  const loaded = loadWeeklyFavorites(source)
  if (!loaded) {
    return {
      fallback: true,
      sourceLabel: 'Source: dashboard model',
      week: null,
      updatedEt: '',
      snapshotEt: '',
      pills: fallbackPills(matchups),
    }
  }
  return {
    fallback: false,
    sourceLabel: `Source: ${loaded.source}`,
    week: loaded.week,
    updatedEt: loaded.updatedEt,
    snapshotEt: loaded.snapshotEt,
    pills: loaded.picks,
  }
}

export { board as weeklyFavoritesBoard }
