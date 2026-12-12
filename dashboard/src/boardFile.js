import { gradePick } from './boardModel.js'
import { gradeDisplayedPick } from './matchupValue.js'

export const BOARD_SCHEMA_VERSION = 1

export function canonAbbr(abbr) {
  const key = String(abbr || '').toUpperCase()
  if (key === 'WAS' || key === 'WSH') return 'WSH'
  if (key === 'LA' || key === 'LAR') return 'LAR'
  return key
}

/** The frozen pre-kickoff row for this matchup, or null when the week file has none. */
export function lookupBoardGame(file, game) {
  if (!file?.matched || !file.data || !game) return null
  const games = Array.isArray(file.data.games) ? file.data.games : []
  const byId = games.find(item => item?.id != null && String(item.id) === String(game.id))
  if (byId) return byId
  const away = canonAbbr(game.away?.abbr || game.away)
  const home = canonAbbr(game.home?.abbr || game.home)
  if (!away || !home) return null
  return games.find(item => canonAbbr(item.away) === away && canonAbbr(item.home) === home) || null
}

export function frozenPick(file, game) {
  const row = lookupBoardGame(file, game)
  return row?.pick ? row : null
}

export function officialPickText(game, frozen, format = value => (Number.isFinite(Number(value)) ? Number(value).toFixed(1) : '—')) {
  const pick = frozen?.pick
  if (pick) {
    if (pick.modelOnly) return 'Model only'
    if (pick.pickType === 'no-pick' || pick.tie || !(Number(pick.margin) >= 0.5) || !pick.winnerAbbr) return 'Toss-up'
    return `${pick.winnerAbbr} by ${format(pick.margin)}`
  }
  if (game?.modelOnly) return 'Model only'
  if (game?.pickType === 'no-pick' || !game?.winner?.abbr || !(Number(game.margin) >= 0.5)) return game ? 'Toss-up' : '—'
  return `${game.winner.abbr} by ${format(game.margin)}`
}

export function scoreOutputLabel() {
  return 'Independent score · no sportsbook line'
}

export function winnerOutputLabel(frozen) {
  const pick = frozen?.pick
  if (pick?.modelOnly) return 'Model-only margin · no DraftKings spread was posted'
  if (pick?.pickType === 'no-pick' || pick?.tie) return 'No pick · blended margin inside half a point'
  if (pick?.winnerAbbr) return 'Market-blended margin · 75% DraftKings spread · 12.5-point scale'
  return 'Winner margin uses a 75% DraftKings spread when one is posted, on a 12.5-point scale'
}

export function winnerProbText(frozen) {
  const probability = Number(frozen?.pick?.pWin)
  if (!(probability > 0 && probability < 1)) return ''
  const pct = Math.round(probability * 1000) / 10
  const text = Number.isInteger(pct) ? String(pct) : pct.toFixed(1)
  return `${text}% win`
}

export function gradeOfficialPick(game, frozen) {
  if (frozen?.pick) {
    const mark = gradePick(frozen.pick, game?.final)
    if (mark === 'W') return 'win'
    if (mark === 'L') return 'loss'
    if (mark === 'no-pick') return null
    if (mark === '–') return 'push'
    return null
  }
  return gradeDisplayedPick(game)
}
