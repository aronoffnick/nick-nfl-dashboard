// Custom parlay builder. Legs come from the model's existing signals:
// one ML-or-spread pick per game (Kelly / edge), a season-weighted anytime TD rate,
// and the deduped prop list's hit chance `p`. Nothing here invents a price.
import { americanImplied, valueParlayLegs } from '../matchupValue.js'
import { coverProb } from '../teamParlayPick.js'
import { annotateValue } from './annotateValue.js'
import { americanToDecimal, correlatedHit, decimalToAmerican } from './betGenerator.js'
import { legBoost, parlayBoost, resolveWeights } from './featureRank.js'
import { filterGeneratorPools } from './generatorFilters.js'
import { favoriteWinEstimate } from './diversifiedParlays.js'
import { valid, weightedShare } from './model.js'
import { boardGame, filePropCandidates, legHit, normName } from './parlayBoard.js'
import { scatterAbbrev, scatterGameKey } from './scatterCheck.js'
import { nearestLineNote } from './lineLabel.js'
import { mismatchRank } from './tdScorers.js'

const TYPE_ORDER = { outcome: 0, td: 1, prop: 2 }
export function formatChance(value) {
  if (!Number.isFinite(value)) return '—'
  const pct = Math.round(value * 1000) / 10
  return `${Number.isInteger(pct) ? pct.toFixed(0) : pct.toFixed(1)}%`
}

export function formatSignedChance(value) {
  if (!Number.isFinite(value)) return '—'
  const pct = Math.round(value * 1000) / 10
  const text = Number.isInteger(pct) ? pct.toFixed(0) : pct.toFixed(1)
  return `${pct > 0 ? '+' : ''}${text}%`
}

function wholeNumber(value) {
  const text = String(value ?? '').trim()
  if (!/^\d+$/.test(text)) return null
  const number = Number(text)
  return number >= 1 ? number : null
}

export function checkedTypes(types) {
  return ['outcome', 'td', 'prop'].filter(type => types?.[type])
}

export function validateCustomParlay({ legs, games, legsPerGame, types } = {}) {
  const legCount = wholeNumber(legs)
  const gameCount = wholeNumber(games)
  if (legCount == null) return { ok: false, message: 'Enter the number of legs as a whole number, 1 or more.' }
  if (gameCount == null) return { ok: false, message: 'Enter the number of games as a whole number, 1 or more.' }
  if (legCount > 12) return { ok: false, message: 'Use 12 legs or fewer.' }
  if (gameCount > 14) return { ok: false, message: 'Use 14 games or fewer.' }
  const perText = legsPerGame == null ? '' : String(legsPerGame).trim()
  let perGame = null
  if (perText !== '') {
    perGame = wholeNumber(perText)
    if (perGame == null) return { ok: false, message: 'Legs per game has to be a whole number, or left blank.' }
    const room = gameCount * perGame
    if (room < legCount) {
      return {
        ok: false,
        message: `${gameCount} ${gameCount === 1 ? 'game' : 'games'} × ${perGame} ${perGame === 1 ? 'leg' : 'legs'} per game is ${room}, which is fewer than ${legCount} legs. Check more matchups, raise legs per game, or lower the leg count.`,
      }
    }
  } else if (legCount < gameCount) {
    return { ok: false, message: `${legCount} ${legCount === 1 ? 'leg' : 'legs'} cannot cover ${gameCount} games. Add legs or use fewer games.` }
  }
  const selected = checkedTypes(types)
  if (!selected.length) return { ok: false, message: 'Select at least one of game outcomes, touchdown scorers, or props.' }
  if (selected.length === 1 && selected[0] === 'outcome' && legCount > gameCount) {
    return { ok: false, message: 'Each game has one outcome pick. Add games, reduce legs, or include touchdowns or props.' }
  }
  const note = selected.length > legCount
    ? `${legCount} ${legCount === 1 ? 'leg' : 'legs'} cannot include all ${selected.length} types, so the highest-ranked legs are used.`
    : null
  return {
    ok: true,
    note,
    input: {
      legs: legCount,
      games: gameCount,
      legsPerGame: perGame,
      types: { outcome: selected.includes('outcome'), td: selected.includes('td'), prop: selected.includes('prop') },
    },
  }
}

/** Live generator fields. A separate team menu, script control, and game-count box are not part of this form. */
export const MATCHUP_LABEL = 'Matchup'
export const GENERATOR_FIELDS = Object.freeze([
  { id: 'matchups', label: MATCHUP_LABEL },
  { id: 'legs', label: 'Number of legs' },
  { id: 'legsPerGame', label: 'Legs per game' },
])

export function listOpenMatchups(matchups) {
  return (matchups || []).filter(game => (
    game && !game.started && !game.final && game.away?.abbr && game.home?.abbr && game.id != null
  ))
}

export function matchupLabel(game) {
  return `${game.away?.abbr || ''} at ${game.home?.abbr || ''}`.trim()
}

export function selectAllMatchupIds(matchups) {
  return listOpenMatchups(matchups).map(game => String(game.id))
}

export function toggleMatchupId(selected, id) {
  const key = String(id)
  const current = (selected || []).map(item => String(item))
  return current.includes(key) ? current.filter(item => item !== key) : [...current, key]
}

export function allMatchupsSelected(matchups, selected) {
  const ids = selectAllMatchupIds(matchups)
  if (!ids.length) return false
  const chosen = new Set((selected || []).map(item => String(item)))
  return ids.every(id => chosen.has(id))
}

// Sunday slate windows, read in America/New_York.
// 1 PM: Sunday before 4:00 PM, including earlier Sunday morning / international kickoffs.
// 4 PM: Sunday from 4:00 PM through 5:59 PM (the 4:05 and 4:25 windows).
// Prime Time: Sunday 6:00 PM or later, plus every other day — Thursday night,
// Monday night, Saturday, and standalone holiday windows. A daytime game that is
// not on the Sunday slate stays in Prime Time. A missing kickoff does too, so the
// game remains selectable.
export const KICKOFF_WINDOWS = Object.freeze([
  Object.freeze({ id: 'early', label: '1 PM' }),
  Object.freeze({ id: 'late', label: '4 PM' }),
  Object.freeze({ id: 'prime', label: 'Prime Time' }),
])

const KICKOFF_EDGE_NOTES = {
  'sunday-morning': 'Earlier Sunday kickoffs, including morning international games, stay in 1 PM.',
  'standalone-daytime': 'Daytime games outside the Sunday slate stay in Prime Time.',
  missing: 'A game with no kickoff time is listed under Prime Time.',
}

function kickoffMs(game) {
  for (const raw of [game?.date, game?.kickoff]) {
    if (raw == null || String(raw).trim() === '') continue
    const ms = Date.parse(raw)
    if (Number.isFinite(ms)) return ms
  }
  return null
}

function easternKickoff(game) {
  const ms = kickoffMs(game)
  if (ms == null) return null
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms))
  const read = type => parts.find(part => part.type === type)?.value
  let hour = Number(read('hour'))
  if (hour === 24) hour = 0
  const minute = Number(read('minute'))
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null
  return { weekday: read('weekday'), minutes: hour * 60 + minute }
}

export function classifyKickoff(game) {
  const when = easternKickoff(game)
  if (!when) return { id: 'prime', edge: 'missing' }
  if (when.weekday !== 'Sun') {
    return { id: 'prime', edge: when.minutes < 18 * 60 ? 'standalone-daytime' : null }
  }
  if (when.minutes < 12 * 60) return { id: 'early', edge: 'sunday-morning' }
  if (when.minutes < 16 * 60) return { id: 'early', edge: null }
  if (when.minutes < 18 * 60) return { id: 'late', edge: null }
  return { id: 'prime', edge: null }
}

export function groupMatchupsByKickoff(matchups) {
  const buckets = new Map(KICKOFF_WINDOWS.map(window => [window.id, []]))
  for (const game of matchups || []) {
    const id = classifyKickoff(game).id
    buckets.get(id).push(game)
  }
  for (const games of buckets.values()) {
    games.sort((a, b) => (kickoffMs(a) ?? Number.POSITIVE_INFINITY) - (kickoffMs(b) ?? Number.POSITIVE_INFINITY))
  }
  return KICKOFF_WINDOWS
    .map(window => ({ id: window.id, label: window.label, games: buckets.get(window.id) }))
    .filter(window => window.games.length)
}

export function kickoffWindowNotes(matchups) {
  const notes = []
  const seen = new Set()
  for (const game of matchups || []) {
    const edge = classifyKickoff(game).edge
    if (!edge || seen.has(edge)) continue
    seen.add(edge)
    const note = KICKOFF_EDGE_NOTES[edge]
    if (note) notes.push(note)
  }
  return notes
}

export function selectionState(ids, selected) {
  const list = (ids || []).map(id => String(id))
  if (!list.length) return 'unchecked'
  const chosen = new Set((selected || []).map(id => String(id)))
  const count = list.filter(id => chosen.has(id)).length
  if (count === 0) return 'unchecked'
  if (count === list.length) return 'checked'
  return 'indeterminate'
}

export function matchupSelectionState(matchups, selected) {
  return selectionState(selectAllMatchupIds(matchups), selected)
}

export function windowSelectionState(games, selected) {
  return selectionState((games || []).map(game => game?.id), selected)
}

export function setWindowMatchups(selected, games, on) {
  const windowIds = (games || []).map(game => String(game.id))
  const drop = new Set(windowIds)
  const rest = []
  const seen = new Set()
  for (const id of (selected || []).map(item => String(item))) {
    if (drop.has(id) || seen.has(id)) continue
    seen.add(id)
    rest.push(id)
  }
  if (!on) return rest
  for (const id of windowIds) {
    if (seen.has(id)) continue
    seen.add(id)
    rest.push(id)
  }
  return rest
}

export function shortTeamName(team) {
  const named = team?.shortName || team?.nickname
  if (named) return String(named)
  const parts = String(team?.name || '').trim().split(/\s+/).filter(Boolean)
  return parts.at(-1) || team?.abbr || 'Team'
}

export function formatSpreadLine(value) {
  if (value == null || value === '') return null
  const n = Number(value)
  if (!Number.isFinite(n)) return null
  const rounded = Math.round(n * 10) / 10
  if (rounded === 0) return 'PK'
  const body = Number.isInteger(rounded) ? String(Math.abs(rounded)) : Math.abs(rounded).toFixed(1)
  return rounded > 0 ? `+${body}` : `-${body}`
}

function isSpreadLine(value) {
  if (value == null || value === '') return false
  return Number.isFinite(Number(value))
}

function spreadRecord(game, oddsFile) {
  const games = oddsFile?.games
  if (games && game?.away?.abbr && game?.home?.abbr) {
    const row = games[scatterGameKey(game.away.abbr, game.home.abbr)]
    if (row?.spread) return row.spread
  }
  if (game?.spread && (isSpreadLine(game.spread.homeLine) || isSpreadLine(game.spread.awayLine))) return game.spread
  if (game?.odds?.spread) return game.odds.spread
  return null
}

function lineForSide(spread, game, side) {
  if (!spread) return null
  const direct = side === 'home' ? spread.homeLine : side === 'away' ? spread.awayLine : null
  if (isSpreadLine(direct)) return Number(direct)
  const abbr = game?.[side]?.abbr
  for (const key of [abbr, scatterAbbrev(abbr)]) {
    if (!key || spread[key] == null) continue
    const quote = spread[key]
    const line = quote && typeof quote === 'object' ? quote.line : quote
    if (isSpreadLine(line)) return Number(line)
  }
  return null
}

export function teamSpreadLabel(game, oddsFile, side) {
  const line = lineForSide(spreadRecord(game, oddsFile), game, side)
  if (line == null) return '—'
  return formatSpreadLine(line)
}

export function filterByMatchups(pools, ids) {
  const allow = new Set((ids || []).map(id => String(id)))
  const keep = leg => allow.has(String(leg?.gameId))
  return {
    outcome: (pools?.outcome || []).filter(keep),
    td: (pools?.td || []).filter(keep),
    prop: (pools?.prop || []).filter(keep),
  }
}

/**
 * Checked matchups are the only games a slip may use.
 * The slip spans every checked game when the leg count can cover them,
 * and otherwise the best subset of that size. Legs per game is a maximum.
 * A blank cap means no per-game limit. `games` on the input is derived here,
 * not taken from a separate control.
 */
export function planMatchupSlip({ legs, legsPerGame, checkedIds, matchups, types } = {}) {
  const open = listOpenMatchups(matchups)
  const allow = new Set((checkedIds || []).map(id => String(id)))
  const checked = open.filter(game => allow.has(String(game.id)))
  if (!checked.length) return { ok: false, message: 'Select at least one matchup.' }
  const capText = legsPerGame == null ? '' : String(legsPerGame).trim()
  const legCount = wholeNumber(legs)
  if (capText !== '') {
    const cap = wholeNumber(capText)
    if (cap == null) return { ok: false, message: 'Legs per game has to be a whole number, or left blank.' }
    if (legCount != null && checked.length * cap < legCount) {
      const room = checked.length * cap
      return {
        ok: false,
        message: `${checked.length} checked ${checked.length === 1 ? 'game' : 'games'} × ${cap} ${cap === 1 ? 'leg' : 'legs'} per game is ${room}, which is fewer than ${legCount} legs. Check more matchups, raise legs per game, or lower the leg count.`,
      }
    }
  }
  const games = legCount == null ? checked.length : Math.min(checked.length, legCount)
  const validation = validateCustomParlay({ legs, games: String(games), legsPerGame, types })
  if (!validation.ok) return validation
  return { ...validation, checkedIds: checked.map(game => String(game.id)), matchupCount: checked.length }
}

function signedSpread(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return ''
  const rounded = Math.round(n * 10) / 10
  const body = Number.isInteger(rounded) ? String(Math.abs(rounded)) : Math.abs(rounded).toFixed(1)
  if (rounded > 0) return `+${body}`
  if (rounded < 0) return `-${body}`
  return 'PK'
}

function formatAmerican(price) {
  const n = Number(price)
  if (!Number.isFinite(n)) return ''
  return n > 0 ? `+${n}` : String(n)
}

function priceEdge(probability, price) {
  const implied = americanImplied(price)
  if (implied == null || !Number.isFinite(probability)) return null
  return probability - implied
}

export function seasonTdShare(logs, halfLife) {
  return weightedShare(logs || [], halfLife, log => {
    if (!valid(log?.rushTD) || !valid(log?.recTD)) return null
    return log.rushTD + log.recTD >= 1
  })
}

function outcomeLeg(game, team, pick) {
  const spread = pick.bet === 'Spread' ? signedSpread(pick.line) : ''
  return {
    id: `outcome:${game.id}:${scatterAbbrev(team.abbr)}`,
    type: 'outcome',
    gameId: game.id,
    gameLabel: `${game.away.abbr} at ${game.home.abbr}`,
    kickoff: game.date || '',
    playerId: null,
    team: team.abbr,
    teamName: team.name,
    logo: team.logo || null,
    title: spread ? `${team.name} ${spread}` : `${team.name} moneyline`,
    subtitle: pick.bet === 'Spread' ? 'Spread' : 'Moneyline',
    detail: [formatAmerican(pick.price), pick.book].filter(Boolean).join(' '),
    confidence: pick.prob,
    corrId: `ml:${scatterAbbrev(team.abbr)}`,
    valueScore: Number(pick.kelly) || 0,
    priced: true,
    price: pick.price,
    book: pick.book || '',
    oppositePrice: pick.oppositePrice ?? null,
    kelly: pick.kelly,
    edge: pick.edge,
  }
}

function modelOutcomes(matchups, oddsFile) {
  const byId = new Map((matchups || []).map(game => [game.id, game]))
  return valueParlayLegs(matchups, oddsFile).map(leg => {
    const game = byId.get(leg.gameId)
    return outcomeLeg(game || { id: leg.gameId, away: { abbr: leg.team }, home: { abbr: '' }, date: '' }, {
      abbr: leg.team, name: leg.teamName, logo: leg.logo,
    }, { ...leg, prob: leg.prob, line: leg.line ?? leg.spreadLine })
  })
}

function winProbs(game) {
  if (!(game.margin >= 0.05) || !game.winner) return { away: 0.5, home: 0.5 }
  const favorite = favoriteWinEstimate(game.margin)
  return game.winner.id === game.away.id
    ? { away: favorite, home: 1 - favorite }
    : { away: 1 - favorite, home: favorite }
}

function coverPair(game, spread) {
  const homeLine = Number(spread?.homeLine)
  if (!Number.isFinite(homeLine) || !Number.isFinite(game.homePoints) || !Number.isFinite(game.awayPoints)) return null
  const home = coverProb(game.homePoints - game.awayPoints, homeLine)
  if (!Number.isFinite(home)) return null
  return { home, away: 1 - home }
}

function quoteFor(market, abbr) {
  if (!market || !abbr) return null
  for (const key of [abbr, scatterAbbrev(abbr)]) {
    const quote = market[key]
    const price = Number(quote?.price)
    if (!Number.isFinite(price) || price === 0) continue
    const line = Number(quote?.line)
    return { price, line: Number.isFinite(line) ? line : null, book: quote.book || '' }
  }
  return null
}

function kellyFraction(prob, american) {
  const decimal = americanToDecimal(american)
  if (!Number.isFinite(decimal) || decimal <= 1 || !Number.isFinite(prob)) return null
  return (prob * decimal - 1) / (decimal - 1)
}

function teamOutcomes(matchups, oddsFile, teamAbbr) {
  const want = scatterAbbrev(teamAbbr)
  const games = oddsFile?.games || {}
  const out = []
  for (const game of matchups || []) {
    if (game?.started || game?.final || !game?.away?.abbr || !game?.home?.abbr) continue
    const sideName = scatterAbbrev(game.away.abbr) === want ? 'away' : scatterAbbrev(game.home.abbr) === want ? 'home' : null
    if (!sideName) continue
    const odds = games[scatterGameKey(game.away.abbr, game.home.abbr)]
    if (!odds) continue
    const team = game[sideName]
    const probs = winProbs(game)
    const covers = coverPair(game, odds.spread)
    const choices = []
    const other = sideName === 'away' ? game.home : game.away
    const ml = quoteFor(odds.moneyline, team.abbr)
    if (ml) {
      const kelly = kellyFraction(probs[sideName], ml.price)
      const implied = americanImplied(ml.price)
      const opposite = quoteFor(odds.moneyline, other.abbr)
      if (kelly != null) choices.push({ bet: 'ML', prob: probs[sideName], kelly, edge: implied == null ? 0 : probs[sideName] - implied, price: ml.price, line: null, book: ml.book, oppositePrice: opposite?.price ?? null })
    }
    const spread = quoteFor(odds.spread, team.abbr)
    if (spread && covers) {
      const kelly = kellyFraction(covers[sideName], spread.price)
      const implied = americanImplied(spread.price)
      const opposite = quoteFor(odds.spread, other.abbr)
      if (kelly != null) choices.push({ bet: 'Spread', prob: covers[sideName], kelly, edge: implied == null ? 0 : covers[sideName] - implied, price: spread.price, line: spread.line, book: spread.book, oppositePrice: opposite?.price ?? null })
    }
    if (!choices.length) continue
    choices.sort((a, b) => b.kelly - a.kelly || b.edge - a.edge)
    out.push(outcomeLeg(game, team, choices[0]))
  }
  return out
}

export function outcomeCandidates(matchups, oddsFile, teamAbbr = null) {
  return teamAbbr ? teamOutcomes(matchups, oddsFile, teamAbbr) : modelOutcomes(matchups, oddsFile)
}

export function filterPools(pools, teamAbbr) {
  if (!teamAbbr) return { outcome: pools?.outcome || [], td: pools?.td || [], prop: pools?.prop || [] }
  const want = scatterAbbrev(teamAbbr)
  const keep = leg => scatterAbbrev(leg?.team) === want
  return {
    outcome: (pools?.outcome || []).filter(keep),
    td: (pools?.td || []).filter(keep),
    prop: (pools?.prop || []).filter(keep),
  }
}

const SCRIPT_MARKET = {
  'pass yds': 'passYds', 'pass yards': 'passYds', 'passing yards': 'passYds',
  'rush yds': 'rushYds', 'rush yards': 'rushYds', 'rushing yards': 'rushYds',
  'rec yds': 'recYds', 'receiving yards': 'recYds',
  receptions: 'rec',
}

export function applyGameScript(pools, { props = [], selection, matchup } = {}) {
  const gameId = matchup?.id
  const winner = selection?.win == null ? null : [matchup?.away, matchup?.home].find(team => String(team?.id) === String(selection.win))
  const byKey = new Map(props.map(prop => [`${normName(prop.name)}|${prop.key}`, prop]))
  const mapLeg = leg => {
    if (!gameId || leg.gameId !== gameId) return { ...leg, scriptNudge: 0 }
    if (leg.type === 'prop') {
      const key = SCRIPT_MARKET[String(leg.market || '').toLowerCase()]
      const script = key && byKey.get(`${leg.playerId}|${key}`)
      if (!script) return { ...leg, scriptNudge: 0 }
      const side = String(leg.side || '').toLowerCase()
      const agrees = !side || side === script.direction
      return {
        ...leg,
        scriptNudge: (agrees ? 1 : -1) * Math.abs(Number(script.pct) || 0),
        arrow: script.arrow,
        scriptNote: script.why,
      }
    }
    if (leg.type === 'td') {
      const moves = ['rushTD', 'recTD'].map(key => byKey.get(`${leg.playerId}|${key}`)).filter(Boolean)
      if (!moves.length) return { ...leg, scriptNudge: 0 }
      const best = [...moves].sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct))[0]
      return { ...leg, scriptNudge: best.pct, arrow: best.arrow, scriptNote: best.why }
    }
    if (leg.type === 'outcome' && winner) {
      const same = scatterAbbrev(leg.team) === scatterAbbrev(winner.abbr)
      const mag = selection.margin === 'big' ? 0.12 : selection.margin === 'close' ? 0.04 : 0.08
      return {
        ...leg,
        scriptNudge: same ? mag : -mag,
        arrow: same ? 'up' : 'down',
        scriptNote: same ? `${winner.abbr} is the script side` : `Script favors ${winner.abbr}`,
      }
    }
    return { ...leg, scriptNudge: 0 }
  }
  return {
    outcome: (pools?.outcome || []).map(mapLeg),
    td: (pools?.td || []).map(mapLeg),
    prop: (pools?.prop || []).map(mapLeg),
  }
}

function sideTeam(game, abbr) {
  const key = scatterAbbrev(abbr)
  if (scatterAbbrev(game.away?.abbr) === key) return game.away
  if (scatterAbbrev(game.home?.abbr) === key) return game.home
  return null
}

export function propCandidates(parlayData, matchups) {
  if (!parlayData || Number(parlayData.version) < 2) return []
  const wrapped = { matched: true, data: parlayData }
  const out = []
  for (const game of matchups || []) {
    if (game?.started || game?.final) continue
    const board = boardGame(wrapped, game.away?.abbr, game.home?.abbr)
    if (!board) continue
    for (const leg of filePropCandidates(board)) {
      const hit = legHit(leg)
      if (hit == null) continue
      const team = sideTeam(game, leg.team)
      const edge = leg.priced ? priceEdge(hit, leg.price) : null
      out.push({
        id: `prop:${leg.id}`,
        type: 'prop',
        gameId: game.id,
        gameLabel: `${game.away.abbr} at ${game.home.abbr}`,
        kickoff: game.date || '',
        playerId: normName(leg.player),
        playerName: leg.player,
        team: leg.team,
        teamName: team?.name || leg.team,
        logo: team?.logo || null,
        title: leg.card_label || leg.label || leg.player,
        subtitle: [leg.pos, leg.market].filter(Boolean).join(' · '),
        detail: leg.season || '',
        market: leg.market,
        side: leg.side,
        confidence: hit,
        corrId: leg.id,
        pos: leg.pos,
        position: leg.pos,
        line: leg.line,
        kind: leg.kind || 'prop',
        features: leg.features || null,
        boost: Number.isFinite(Number(leg.boost)) ? Number(leg.boost) : 1,
        valueScore: edge == null ? 0 : edge,
        priced: edge != null,
        price: edge == null ? null : leg.price,
        book: leg.book || '',
        oppositePrice: leg.oppositePrice ?? null,
        kelly: null,
        edge,
        lineNote: nearestLineNote(leg),
      })
    }
  }
  return out
}

export function touchdownPrices(tdData) {
  const map = new Map()
  for (const game of tdData?.games || []) {
    for (const side of game.sides || []) {
      for (const row of side.rows || []) {
        for (const slot of ['confident', 'relativelySafe', 'upside']) {
          const value = row?.[slot]
          const picks = Array.isArray(value) ? value : value ? [value] : []
          for (const pick of picks) {
            if (pick?.prop !== 'Anytime TD') continue
            const price = Number(pick.price)
            if (!Number.isFinite(price) || price === 0) continue
            const key = normName(pick.player)
            if (key && !map.has(key)) map.set(key, price)
          }
        }
      }
    }
  }
  return map
}

export function touchdownCandidate({ game, player, share, team, price = null }) {
  const edge = price == null ? null : priceEdge(share.rate, price)
  return {
    id: `td:${player.id}`,
    type: 'td',
    gameId: game.id,
    gameLabel: `${game.away.abbr} at ${game.home.abbr}`,
    kickoff: game.date || '',
    playerId: normName(player.name),
    playerName: player.name,
    team: team?.abbr || '',
    teamName: team?.name || team?.abbr || '',
    logo: team?.logo || null,
    title: `${player.name} anytime TD`,
    subtitle: `${player.position || 'Player'} · season-weighted`,
    detail: share.n ? `${share.hits} of ${share.n} games` : '',
    confidence: share.rate,
    corrId: `td:${normName(player.name)}:TD:Yes:0.5`,
    pos: player.position,
    position: player.position,
    line: 0.5,
    kind: 'td',
    market: 'TD',
    side: 'Over',
    valueScore: edge == null ? 0 : edge,
    priced: edge != null,
    price: edge == null ? null : price,
    kelly: null,
    edge,
  }
}

export function combinedAmerican(legs) {
  let decimal = 1
  for (const leg of legs || []) {
    const price = Number(leg?.price)
    if (!Number.isFinite(price) || price === 0) return null
    const quote = americanToDecimal(price)
    if (!Number.isFinite(quote) || quote <= 1) return null
    decimal *= quote
  }
  const text = decimalToAmerican(decimal)
  const number = Number(String(text).replace(/^\+/, ''))
  return Number.isFinite(number) ? { text, number } : null
}

/** Fair American price for a model probability. 68.75% is −220. About 47.6% is +110. */
export function fairAmerican(probability) {
  const p = Number(probability)
  if (!Number.isFinite(p) || p <= 0 || p >= 1) return null
  if (p >= 0.5) return -Math.round((p / (1 - p)) * 100)
  return Math.round(((1 - p) / p) * 100)
}

/**
 * Book line versus the model's fair line.
 * A −500 price the model makes −220 is overvalued. A +150 the model makes +110 is undervalued.
 * ev is expected profit per 1 unit staked (probability edge times the decimal price).
 */
export function legValue(probability, price) {
  const book = Number(price)
  const fair = fairAmerican(probability)
  const implied = americanImplied(book)
  if (fair == null || implied == null) return { hasLine: false, fair: fair ?? null, book: null, edge: null, ev: null, tag: 'no-line' }
  const decimal = americanToDecimal(book)
  if (!Number.isFinite(decimal) || decimal <= 1) return { hasLine: false, fair, book: null, edge: null, ev: null, tag: 'no-line' }
  const edge = Number(probability) - implied
  const ev = Number(probability) * decimal - 1
  const tag = edge > 1e-4 ? 'undervalued' : edge < -1e-4 ? 'overvalued' : 'fair'
  return { hasLine: true, fair, book, edge, ev, tag }
}

function decorateLeg(leg) {
  const value = legValue(leg?.confidence, leg?.price)
  const annotated = annotateValue(leg, leg?.confidence)
  return {
    ...leg,
    hasLine: value.hasLine,
    bookLine: value.book,
    fairLine: value.fair,
    edge: value.hasLine ? value.edge : null,
    ev: value.ev,
    valueTag: value.tag,
    valueScore: value.hasLine ? value.ev : null,
    valueAnnotation: annotated,
    mismatch: annotated?.mismatch ? annotated.gap : null,
  }
}

const LEG_TYPES = ['outcome', 'td', 'prop']

function decoratedLegs(pools) {
  return LEG_TYPES.flatMap(type => (pools?.[type] || []).map(decorateLeg))
}

/** A leg the model prices above the book by the active mismatch edge and ratio. */
export function isPricedMismatch(leg) {
  return annotateValue(leg, leg?.confidence ?? leg?.p)?.mismatch === true
}

/**
 * Mismatches only applies to every leg type. Week files often have a price on
 * the moneyline or spread and none on unstarted props or touchdowns, so
 * filtering touchdowns alone leaves the view unchanged.
 */
export function filterMismatchPools(pools) {
  return {
    outcome: (pools?.outcome || []).filter(isPricedMismatch),
    td: (pools?.td || []).filter(isPricedMismatch),
    prop: (pools?.prop || []).filter(isPricedMismatch),
  }
}

export function presentLegs(pools) {
  return decoratedLegs(pools)
}

export function slateMismatchSummary(pools) {
  const legs = decoratedLegs(pools)
  const flagged = legs.filter(leg => leg.mismatch)
  const near = legs
    .filter(leg => !leg.mismatch && Number.isFinite(leg.edge) && leg.edge > 0)
    .sort((a, b) => b.edge - a.edge || String(a.id).localeCompare(String(b.id)))
    .slice(0, 3)
  return { count: flagged.length, near }
}

/** Checked means every leg is visible. Otherwise the card reveals `shown` legs. */
export function revealedLegs(legs, shown, expandAll) {
  const list = legs || []
  if (expandAll) return list.slice()
  const count = Math.max(0, Math.min(list.length, Number(shown) || 0))
  return list.slice(0, count)
}

function withPrice(parlay) {
  if (!parlay) return null
  const quote = bookQuote(parlay.legs, 'price')
  const complete = quote.kind === 'complete'
  return {
    ...parlay,
    priceText: complete ? quote.text : null,
    priceNumber: complete ? quote.number : null,
    bookLabel: quote.label,
    bookKind: quote.kind,
  }
}

function legScore(leg, mode, weights = null) {
  const nudge = Number(leg.scriptNudge) || 0
  const boost = legBoost(leg, weights)
  if (mode === 'value') {
    if (!leg.hasLine) return -2 + nudge * 0.01
    return (Number(leg.ev) || 0) + nudge * 0.05
  }
  return (Number(leg.confidence) || 0) * boost + nudge
}

function compareLegs(mode, prioritizeMismatch = false, weights = null) {
  return (a, b) => {
    if (prioritizeMismatch) {
      const tier = mismatchRank(b) - mismatchRank(a)
      if (tier) return tier
      if (mismatchRank(a)) {
        const edge = (b.mismatch?.edge || 0) - (a.mismatch?.edge || 0)
        if (Math.abs(edge) > 1e-12) return edge
      }
    }
    const diff = legScore(b, mode, weights) - legScore(a, mode, weights)
    if (diff) return diff
    const confidence = (b.confidence || 0) - (a.confidence || 0)
    if (confidence) return confidence
    return String(a.id).localeCompare(String(b.id))
  }
}

function finiteQuote(value) {
  const number = Number(value)
  return Number.isFinite(number) && number !== 0
}

/**
 * Book product for the legs currently in view.
 * A missing price is not dropped: the quote is complete only when every leg
 * has a finite price. Anything less is "Partial: N of M priced" or "No line",
 * and neither is used as the slip's book price.
 */
export function bookQuote(legs, field = 'price') {
  const list = legs || []
  const total = list.length
  const priced = list.filter(leg => finiteQuote(leg?.[field])).length
  if (!total || priced === 0) {
    return { kind: 'none', label: 'No line', text: null, number: null, priced: 0, total, partial: false }
  }
  if (priced < total) {
    return {
      kind: 'partial',
      label: `Partial: ${priced} of ${total} priced`,
      text: null,
      number: null,
      priced,
      total,
      partial: true,
    }
  }
  const combined = combinedAmerican(list.map(leg => ({ price: leg[field] })))
  if (!combined) return { kind: 'none', label: 'No line', text: null, number: null, priced, total, partial: false }
  return { kind: 'complete', label: 'Book odds', text: combined.text, number: combined.number, priced, total, partial: false }
}

export function runningAmerican(legs, field = 'price') {
  const quote = bookQuote(legs, field)
  if (quote.kind !== 'complete') return null
  return { text: quote.text, number: quote.number }
}

/** Pairwise same-game correlation from parlays-wkN.json, keyed by dashboard game id. */
export function gameCorrelations(parlayData, matchups) {
  if (!parlayData || Number(parlayData.version) < 2) return {}
  const wrapped = { matched: true, data: parlayData }
  const out = {}
  for (const game of matchups || []) {
    const board = boardGame(wrapped, game.away?.abbr, game.home?.abbr)
    const corr = board?.corr
    if (corr && typeof corr === 'object' && Object.keys(corr).length) out[game.id] = corr
  }
  return out
}

/**
 * Same-game legs use the pipeline correlation table through `correlatedHit`.
 * Legs from different games stay independent: their group probabilities multiply.
 * An empty table returns the plain product, so cross-game slips do not move.
 */
export function combineLegs(legs, correlations = null) {
  const ordered = legs || []
  const independent = ordered.reduce((product, leg) => product * (Number(leg.confidence) || 0), 1)
  const groups = new Map()
  for (const leg of ordered) {
    const key = String(leg?.gameId ?? '')
    const list = groups.get(key) || []
    list.push(leg)
    groups.set(key, list)
  }
  let combined = ordered.length ? 1 : 0
  let correlated = false
  for (const [gameId, group] of groups) {
    const plain = group.reduce((product, leg) => product * (Number(leg.confidence) || 0), 1)
    if (group.length < 2) {
      combined *= plain
      continue
    }
    const corr = group.find(leg => leg.gameCorr && Object.keys(leg.gameCorr).length)?.gameCorr
      || correlations?.[gameId]
      || {}
    const model = group.map(leg => ({
      id: leg.corrId || leg.id,
      p: Number(leg.confidence) || 0,
    }))
    const hit = correlatedHit(model, corr)
    const used = Number.isFinite(hit) ? hit : plain
    if (Number.isFinite(hit) && Math.abs(hit - plain) > 1e-6) correlated = true
    combined *= used
  }
  return {
    combined,
    independent,
    correlated,
    fair: fairAmerican(combined),
    independentFair: fairAmerican(independent),
  }
}

export function oddsDirection(previous, next) {
  if (!Number.isFinite(previous) || !Number.isFinite(next)) return null
  if (next > previous + 0.5) return 'up'
  if (next < previous - 0.5) return 'down'
  return 'flat'
}

function combinations(items, size) {
  const out = []
  const picked = []
  const walk = start => {
    if (picked.length === size) {
      out.push(picked.slice())
      return
    }
    for (let i = start; i <= items.length - (size - picked.length); i++) {
      picked.push(items[i])
      walk(i + 1)
      picked.pop()
    }
  }
  if (size >= 1 && size <= items.length) walk(0)
  return out
}

function combinationCount(n, k) {
  if (k < 0 || k > n) return 0
  let value = 1
  for (let i = 0; i < k; i++) value = value * (n - i) / (i + 1)
  return value
}

function supplyCount(legs) {
  let outcome = false
  const players = new Set()
  let loose = 0
  for (const leg of legs) {
    if (leg.type === 'outcome') outcome = true
    else if (leg.playerId) players.add(leg.playerId)
    else loose += 1
  }
  return (outcome ? 1 : 0) + players.size + loose
}

/**
 * Slip EV is the combined hit chance times the combined decimal price, minus 1.
 * A partial slip (any leg without a price) has no slip EV. Per-leg EVs are not added.
 */
function slipExpectedValue(ordered, joint) {
  if (!ordered.length || ordered.some(leg => !leg.hasLine)) return null
  let decimal = 1
  for (const leg of ordered) {
    const price = Number(leg.price)
    if (!Number.isFinite(price) || price === 0) return null
    const quote = americanToDecimal(price)
    if (!Number.isFinite(quote) || quote <= 1) return null
    decimal *= quote
  }
  const probability = Number(joint?.combined)
  if (!Number.isFinite(probability) || probability < 0) return null
  return probability * decimal - 1
}

function summarize(legs, mode, correlations, weights = null) {
  const ordered = [...legs].sort((a, b) => (
    String(a.kickoff).localeCompare(String(b.kickoff))
    || String(a.gameId).localeCompare(String(b.gameId))
    || (TYPE_ORDER[a.type] ?? 9) - (TYPE_ORDER[b.type] ?? 9)
    || (b.confidence || 0) - (a.confidence || 0)
  )).map(leg => {
    const table = leg.gameCorr || correlations?.[leg.gameId] || null
    return table && Object.keys(table).length ? { ...leg, gameCorr: table } : leg
  })
  const joint = combineLegs(ordered)
  const value = slipExpectedValue(ordered, joint)
  const nudge = ordered.reduce((sum, leg) => sum + (Number(leg.scriptNudge) || 0), 0)
  const boost = parlayBoost(ordered, weights)
  return {
    id: ordered.map(leg => leg.id).sort().join('|'),
    legs: ordered,
    combined: joint.combined,
    independent: joint.independent,
    correlated: joint.correlated,
    fairNumber: joint.correlated ? joint.fair : null,
    value,
    boost,
    missingLine: ordered.some(leg => !leg.hasLine),
    rank: mode === 'value' ? ordered.reduce((sum, leg) => sum + legScore(leg, 'value', weights), 0) : joint.combined * boost + nudge,
    games: new Set(ordered.map(leg => leg.gameId)).size,
    mode,
  }
}

function compareParlays() {
  return (a, b) => {
    const diff = (b.rank || 0) - (a.rank || 0)
    if (Math.abs(diff) > 1e-12) return diff
    const hit = b.combined - a.combined
    if (Math.abs(hit) > 1e-12) return hit
    return a.id.localeCompare(b.id)
  }
}

function bestFill(gameList, pools, input, mode, banned, prioritizeMismatch = false, correlations = null, weights = null) {
  const types = checkedTypes(input.types)
  const ids = new Set(gameList.map(game => game.id))
  const limited = input.legsPerGame != null
  const cap = new Map(gameList.map(game => [game.id, input.legsPerGame ?? Infinity]))
  const usedIds = new Set()
  const usedPlayers = new Set()
  const usedOutcomes = new Set()
  const chosen = []
  const required = types.length <= input.legs
  const order = compareLegs(mode, prioritizeMismatch, weights)

  const available = type => (pools[type] || []).filter(leg => ids.has(leg.gameId) && !banned.has(leg.id))
  const poolLegs = () => types.flatMap(type => pools[type] || []).filter(leg => ids.has(leg.gameId) && !banned.has(leg.id))
  function canTake(leg, ignore) {
    if (!leg || banned.has(leg.id) || usedIds.has(leg.id)) return false
    if (leg.playerId && usedPlayers.has(leg.playerId) && leg.playerId !== ignore?.playerId) return false
    if (leg.type === 'outcome' && usedOutcomes.has(leg.gameId) && ignore?.gameId !== leg.gameId) return false
    if (limited && (cap.get(leg.gameId) ?? 0) < 1) return false
    return ids.has(leg.gameId)
  }
  function take(leg) {
    chosen.push(leg)
    usedIds.add(leg.id)
    if (leg.playerId) usedPlayers.add(leg.playerId)
    if (leg.type === 'outcome') usedOutcomes.add(leg.gameId)
    if (limited) cap.set(leg.gameId, cap.get(leg.gameId) - 1)
  }
  function release(leg) {
    const index = chosen.indexOf(leg)
    if (index >= 0) chosen.splice(index, 1)
    usedIds.delete(leg.id)
    if (leg.playerId) usedPlayers.delete(leg.playerId)
    if (leg.type === 'outcome') usedOutcomes.delete(leg.gameId)
    if (limited) cap.set(leg.gameId, cap.get(leg.gameId) + 1)
  }

  const placeOrder = [...types].sort((a, b) => {
    const gamesOf = type => new Set(available(type).map(leg => leg.gameId)).size
    return gamesOf(a) - gamesOf(b) || TYPE_ORDER[a] - TYPE_ORDER[b]
  })
  if (required) {
    for (const type of placeOrder) {
      if (chosen.some(leg => leg.type === type)) continue
      const pick = available(type).sort(order).find(leg => canTake(leg))
      if (pick && chosen.length < input.legs) {
        take(pick)
        continue
      }
      const donor = [...chosen].sort(order).reverse().find(leg => (
        !(types.includes(leg.type) && chosen.filter(item => item.type === leg.type).length <= 1)
      ))
      const replacement = donor && available(type).sort(order).find(leg => canTake(leg, donor))
      if (!donor || !replacement) return null
      release(donor)
      take(replacement)
    }
  }

  const rest = poolLegs().sort(order)
  for (const leg of rest) {
    if (chosen.length >= input.legs) break
    if (canTake(leg)) take(leg)
  }
  if (chosen.length !== input.legs) return null

  if (!coverEveryGame(chosen, gameList, pools, types, mode, required, canTake, release, take, prioritizeMismatch, weights)) return null
  if (limited) {
    for (const game of gameList) {
      if (chosen.filter(leg => leg.gameId === game.id).length > input.legsPerGame) return null
    }
  }
  if (new Set(chosen.map(leg => leg.gameId)).size !== gameList.length) return null
  return summarize(chosen, mode, correlations, weights)
}

function coverEveryGame(chosen, gameList, pools, types, mode, required, canTake, release, take, prioritizeMismatch = false, weights = null) {
  const requiredTypes = required ? types : []
  const order = compareLegs(mode, prioritizeMismatch, weights)
  let guard = 0
  while (guard++ < 24) {
    const counts = new Map(gameList.map(game => [game.id, 0]))
    for (const leg of chosen) counts.set(leg.gameId, counts.get(leg.gameId) + 1)
    const empty = gameList.find(game => counts.get(game.id) === 0)
    if (!empty) return true
    const donors = [...counts.entries()].filter(([, count]) => count >= 2).map(([id]) => id)
    let swapped = false
    for (const donorId of donors) {
      const donorLegs = chosen.filter(leg => leg.gameId === donorId).sort(order)
      for (let i = donorLegs.length - 1; i >= 0 && !swapped; i--) {
        const removed = donorLegs[i]
        const alone = requiredTypes.includes(removed.type) && chosen.filter(leg => leg.type === removed.type).length <= 1
        const replacement = types.flatMap(type => pools[type] || [])
          .filter(leg => leg.gameId === empty.id)
          .sort(order)
          .find(leg => (!alone || leg.type === removed.type) && canTake(leg, removed))
        if (!replacement) continue
        release(removed)
        take(replacement)
        swapped = true
      }
      if (swapped) break
    }
    if (!swapped) return false
  }
  return false
}

const TYPE_LABEL = { outcome: 'Game outcomes', td: 'Touchdown scorers', prop: 'Props' }

export function skipNote(type) {
  if (type === 'outcome') return 'Game outcomes are checked, but no unstarted game has a moneyline or spread the model likes. Uncheck Game outcomes. This parlay uses the other selected types.'
  if (type === 'td') return 'Touchdown scorers are checked, but none fit this TD mode. Uncheck Touchdown scorers, or switch TD mode to Mix. This parlay uses the other selected types.'
  return 'Props are checked, but this week’s file has none for the unstarted games. Uncheck Props. This parlay uses the other selected types.'
}

function emptyReason(types) {
  const names = types.map(type => TYPE_LABEL[type] || type).join(', ')
  return `None of the selected types have a leg on an unstarted game (${names}). Uncheck an empty type, or check a matchup that has not kicked off. The generator only uses games that have not kicked off.`
}

export function buildCustomParlays(pools = {}, input, { mode = 'confidence', limit = 8, prioritizeMismatch = false, correlations = null, role = 'all', flyerTheme = 'all', flyerTier = 'any', trend = 'any', includeBackups = false, book = null, unavailable = null, teammates = null, weights = null } = {}) {
  const resolvedWeights = resolveWeights(weights)
  const filtered = filterGeneratorPools(pools, { role, flyerTheme, flyerTier, trend, includeBackups, book, unavailable, teammates, weights: resolvedWeights })
  const requested = checkedTypes(input?.types)
  const byType = {
    outcome: (filtered.outcome || []).map(decorateLeg),
    td: (filtered.td || []).map(decorateLeg),
    prop: (filtered.prop || []).map(decorateLeg),
  }
  const skipped = requested.filter(type => !byType[type].length)
  const types = requested.filter(type => byType[type].length)
  const note = [skipped.map(skipNote).join(' '), filtered.note].filter(Boolean).join(' ')
  const weightsDoc = resolvedWeights
  if (!types.length) return { parlays: [], reason: emptyReason(requested), skipped, note, excluded: filtered.excluded, trendIgnored: filtered.trendIgnored }
  const working = {
    ...input,
    types: { outcome: types.includes('outcome'), td: types.includes('td'), prop: types.includes('prop') },
  }
  const games = new Map()
  for (const type of types) {
    for (const leg of byType[type]) {
      if (!games.has(leg.gameId)) games.set(leg.gameId, { id: leg.gameId, kickoff: leg.kickoff || '', legs: [] })
      games.get(leg.gameId).legs.push(leg)
    }
  }
  let catalog = [...games.values()]
  if (working.legsPerGame != null) catalog = catalog.filter(game => supplyCount(game.legs) >= 1)
  if (catalog.length < working.games) {
    const count = catalog.length
    return { parlays: [], reason: `Only ${count} checked ${count === 1 ? 'matchup has' : 'matchups have'} these legs, and this slip needs ${working.games}. Check more matchups${working.legsPerGame != null ? ', or raise Legs per game' : ''}.`, skipped, note }
  }
  const order = compareLegs(mode, prioritizeMismatch, weightsDoc)
  const ranked = [...catalog].sort((a, b) => {
    const score = game => [...game.legs].sort(order).slice(0, working.legsPerGame || 3).reduce((sum, leg) => sum + legScore(leg, mode, weightsDoc) + (prioritizeMismatch ? mismatchRank(leg) * 5 : 0), 0)
    return score(b) - score(a) || String(a.kickoff).localeCompare(String(b.kickoff)) || String(a.id).localeCompare(String(b.id))
  })
  let pool = ranked
  if (combinationCount(pool.length, working.games) > 5000) pool = ranked.slice(0, Math.min(ranked.length, working.games + 6))
  const seen = new Set()
  const found = []
  const keep = parlay => {
    if (!parlay || seen.has(parlay.id)) return
    const priced = withPrice(parlay)
    if (!priced) return
    seen.add(priced.id)
    found.push(priced)
  }
  for (const combo of combinations(pool, working.games)) keep(bestFill(combo, byType, working, mode, new Set(), prioritizeMismatch, correlations, weightsDoc))
  found.sort(compareParlays(mode))
  if (found.length < 2 && found[0]) {
    const ids = new Set(found[0].legs.map(leg => leg.gameId))
    const combo = pool.filter(game => ids.has(game.id))
    const banned = new Set()
    for (let step = 0; found.length < limit && step < limit * 3; step++) {
      const worst = [...found[found.length - 1].legs].sort(order).at(-1)
      if (!worst) break
      banned.add(worst.id)
      keep(bestFill(combo.length ? combo : pool.filter(game => ids.has(game.id)), byType, working, mode, banned, prioritizeMismatch, correlations, weightsDoc))
    }
    found.sort(compareParlays(mode))
  }
  if (!found.length) {
    const reason = `No mix of ${working.games} ${working.games === 1 ? 'game' : 'games'} can fill ${working.legs} legs without repeating a leg. Lower Number of legs, check more matchups, or clear Legs per game.`
    return { parlays: [], reason, skipped, note, excluded: filtered.excluded, trendIgnored: filtered.trendIgnored }
  }
  return { parlays: found.slice(0, limit), reason: null, skipped, note, excluded: filtered.excluded, trendIgnored: filtered.trendIgnored }
}
