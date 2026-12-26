// Compact pre-game spread for the matchups table. Started and finished games
// keep the locked closing line; a later refresh must not blank that cell.
import { scatterGameKey } from './props/scatterCheck.js'

function finiteLine(value) {
  if (value == null || value === '') return null
  const line = Number(value)
  return Number.isFinite(line) ? line : null
}

function homeLineFromSpread(spread) {
  if (spread == null) return null
  if (typeof spread === 'number' || typeof spread === 'string') return finiteLine(spread)
  if (typeof spread !== 'object') return null
  const home = finiteLine(spread.homeLine)
  if (home != null) return home
  const away = finiteLine(spread.awayLine)
  return away == null ? null : -away
}

function parseSpreadAtPick(text, awayAbbr, homeAbbr) {
  const match = String(text || '').trim().match(/^([A-Z]{2,3})\s*([+-]?\d+(?:\.\d+)?)$/i)
  if (!match) return null
  const abbr = match[1].toUpperCase()
  const line = finiteLine(match[2])
  if (line == null) return null
  if (abbr === String(homeAbbr || '').toUpperCase()) return line
  if (abbr === String(awayAbbr || '').toUpperCase()) return -line
  return null
}

function oddsRow(oddsFile, game) {
  const games = oddsFile?.games
  if (!games || !game) return null
  const key = scatterGameKey(game.away?.abbr, game.home?.abbr)
  return games[key] || games[`${game.away?.abbr}-${game.home?.abbr}`] || null
}

function boardRow(boardFile, game) {
  const games = Array.isArray(boardFile?.games) ? boardFile.games : Array.isArray(boardFile?.data?.games) ? boardFile.data.games : []
  if (!game || !games.length) return null
  const byId = games.find(item => item?.id != null && String(item.id) === String(game.id))
  if (byId) return byId
  const away = String(game.away?.abbr || '').toUpperCase()
  const home = String(game.home?.abbr || '').toUpperCase()
  return games.find(item => String(item.away || '').toUpperCase() === away && String(item.home || '').toUpperCase() === home) || null
}

/** Home-perspective closing or pre-game spread. Negative means the home team is favored. */
export function closingHomeLine(game, oddsFile, boardFile) {
  const started = Boolean(game?.started || game?.final)
  const row = oddsRow(oddsFile, game)
  if (started) {
    const locked = homeLineFromSpread(row?.closingSpread)
    if (locked != null) return locked
  }
  const saved = homeLineFromSpread(row?.spread)
  if (saved != null) return saved
  const closing = homeLineFromSpread(row?.closingSpread)
  if (closing != null) return closing
  const board = boardRow(boardFile, game)
  const boardLine = homeLineFromSpread(board?.odds?.spread)
  if (boardLine != null) return boardLine
  return parseSpreadAtPick(board?.pick?.spreadAtPick, game?.away?.abbr, game?.home?.abbr)
}

function formatNumber(line) {
  const abs = Math.abs(line)
  return Number.isInteger(abs) ? String(abs) : String(abs)
}

/** Favorite and number, pick'em, or an em dash when no spread was saved. */
export function formatSpread(game, homeLine) {
  const line = finiteLine(homeLine)
  if (line == null) return '—'
  if (line === 0) return 'PK'
  const favorite = line < 0 ? game?.home?.abbr : game?.away?.abbr
  if (!favorite) return '—'
  return `${favorite} -${formatNumber(line)}`
}

export function spreadText(game, oddsFile, boardFile) {
  return formatSpread(game, closingHomeLine(game, oddsFile, boardFile))
}
