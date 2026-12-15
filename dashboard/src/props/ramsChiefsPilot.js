// Pilot metrics for every matchup on the slate.
// Reads player.logs and the week list already on dashboard games.
// Does not call or modify breakoutRating, boardFor, roleDecision, or other shared boards.
// Depth labels come from the Week 13 role sheet so a backup is not called the lead back.
// History files, role sheets, and boards do not share one abbreviation for every club.
// LA/LAR, WAS/WSH, and JAC/JAX collapse to one key before logs, sheets, and signals are joined.
import rbSheet from './rb-starters-week13.json' with { type: 'json' }

export const RECENT_WEEK_COUNT = 6
export const NOTABLE_CAP = 3
const MIN_BAND_GAMES = 4

const YARD_FLOOR = { passYds: 12, rushYds: 12, recYds: 12, rec: 1.5, td: 0.35 }
const USAGE_FLOOR = { passAtt: 3, carries: 2, targets: 1.5 }
const STARTER_MEDIAN = { passYds: 180, rushYds: 40, recYds: 40, rec: 4, td: 0.45 }

// Canonical abbreviations for all 32 clubs. Aliases that show up in history or week files
// point at the same key the game logs use (LAR, WSH, JAX).
export const NFL_TEAMS = Object.freeze([
  'ARI', 'ATL', 'BAL', 'BUF', 'CAR', 'CHI', 'CIN', 'CLE',
  'DAL', 'DEN', 'DET', 'GB', 'HOU', 'IND', 'JAX', 'KC',
  'LV', 'LAC', 'LAR', 'MIA', 'MIN', 'NE', 'NO', 'NYG',
  'NYJ', 'PHI', 'PIT', 'SEA', 'SF', 'TB', 'TEN', 'WSH',
])

const TEAM_ALIAS = {
  LA: 'LAR',
  LAR: 'LAR',
  WAS: 'WSH',
  WSH: 'WSH',
  JAC: 'JAX',
  JAX: 'JAX',
}

export function canonTeam(abbr) {
  const key = String(abbr || '').trim().toUpperCase()
  return TEAM_ALIAS[key] || key
}

function matchupTeams(away, home) {
  const teams = new Set()
  for (const abbr of [away, home]) {
    const key = canonTeam(abbr)
    if (key) teams.add(key)
  }
  return teams
}

export function playerTeam(player) {
  if (!player) return ''
  if (typeof player.team === 'string') return player.team
  return player.team?.abbr || player.offense?.abbr || ''
}

export function listedPosition(player) {
  const position = player?.position || player?.pos || ''
  return position === 'FB' ? 'RB' : position
}

export function nameKey(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[.'’]/g, '')
    .replace(/\b(jr|sr|ii|iii|iv|v)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function isNum(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

export function formatStat(value, metric, digits) {
  if (!isNum(value)) return '—'
  const places = digits ?? (metric === 'td' ? 1 : 1)
  const factor = 10 ** places
  const rounded = Math.round(value * factor) / factor
  if (Number.isInteger(rounded)) return String(rounded)
  return rounded.toFixed(places)
}

export function quantile(values, p) {
  const sorted = values.filter(isNum).slice().sort((a, b) => a - b)
  if (!sorted.length) return null
  if (sorted.length === 1) return sorted[0]
  const pos = (p / 100) * (sorted.length - 1)
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  if (lo === hi) return sorted[lo]
  return sorted[lo] * (hi - pos) + sorted[hi] * (pos - lo)
}

function mean(values) {
  const ok = values.filter(isNum)
  if (!ok.length) return null
  return ok.reduce((sum, value) => sum + value, 0) / ok.length
}

export function yardKey(position) {
  if (position === 'QB') return 'passYds'
  if (position === 'RB') return 'rushYds'
  return 'recYds'
}

function usageKey(position, metric) {
  if (metric === 'passYds' || (metric === 'td' && position === 'QB')) return 'passAtt'
  if (metric === 'rushYds' || (metric === 'td' && position === 'RB')) return 'carries'
  return 'targets'
}

export function tdTotal(log, position) {
  if (!log) return null
  const keys = position === 'QB' ? ['passTD', 'rushTD'] : ['rushTD', 'recTD']
  if (!keys.every(key => isNum(log[key]))) return null
  return keys.reduce((sum, key) => sum + log[key], 0)
}

function metricValue(log, position, metric) {
  if (metric === 'td') return tdTotal(log, position)
  return isNum(log?.[metric]) ? log[metric] : null
}

export function withWeeks(logs, games) {
  const byId = new Map()
  for (const game of games || []) {
    if (game?.id != null) byId.set(String(game.id), game)
  }
  return (logs || []).map(log => {
    const game = byId.get(String(log.gameId))
    return { ...log, week: game?.week ?? log.week ?? null }
  })
}

function gamesByWeek(games, teamId) {
  const map = new Map()
  for (const game of games || []) {
    if (game?.week == null || teamId == null) continue
    const away = String(game.away?.id)
    const home = String(game.home?.id)
    const id = String(teamId)
    if (away !== id && home !== id) continue
    const opponent = away === id ? game.home?.abbr : game.away?.abbr
    map.set(Number(game.week), { game, opponent: opponent || '' })
  }
  return map
}

function rbShare(game, teamId, playerId) {
  if (!game || teamId == null) return null
  const side = String(game.away?.id) === String(teamId) ? game.away : String(game.home?.id) === String(teamId) ? game.home : null
  const players = side?.playerBox?.players || []
  const backs = players.filter(player => player.position === 'RB' || player.position === 'FB')
  const total = backs.reduce((sum, player) => sum + (isNum(player.carries) ? player.carries : 0), 0)
  if (total <= 0) return null
  const me = backs.find(player => String(player.id) === String(playerId))
  if (!me || !isNum(me.carries)) return null
  return me.carries / total
}

function scaleFor(metric, position, maxValue) {
  const base = metric === 'td' ? (position === 'QB' ? 5.5 : 3.5) : metric === 'passYds' ? 400 : metric === 'recYds' ? 220 : 200
  if (!isNum(maxValue) || maxValue <= base) return base
  const step = metric === 'td' ? 0.5 : 20
  return Math.ceil(maxValue / step) * step
}

function bandFrom(pairs, metric, position) {
  const values = pairs.map(pair => pair.value).filter(isNum)
  if (values.length < MIN_BAND_GAMES) return null
  const sorted = values.slice().sort((a, b) => a - b)
  const count = Math.max(1, Math.round(sorted.length * 0.25))
  const top = sorted.slice(sorted.length - count)
  const breakoutAvg = top.reduce((sum, value) => sum + value, 0) / top.length
  let max = pairs[0]
  for (const pair of pairs) {
    if (!max || pair.value > max.value || (pair.value === max.value && (pair.week ?? 0) >= (max.week ?? 0))) max = pair
  }
  const hits = values.filter(value => value >= 1).length
  const twoPlus = values.filter(value => value >= 2).length
  return {
    p26: quantile(sorted, 26),
    median: quantile(sorted, 50),
    p75: quantile(sorted, 75),
    breakoutAvg,
    topCount: count,
    topMin: top[0],
    max: max?.value ?? null,
    maxWeek: max?.week ?? null,
    scale: scaleFor(metric, position, Math.max(breakoutAvg, max?.value ?? 0)),
    n: values.length,
    onePlus: metric === 'td' ? { hits, n: values.length, pct: Math.round((hits / values.length) * 100) } : null,
    twoPlus: metric === 'td' ? twoPlus : null,
  }
}

function ratio(recent, prior) {
  if (!isNum(recent) || !isNum(prior) || prior <= 0) return null
  return recent / prior
}

function weekLabel(rows) {
  const labels = rows.map(row => (row.week ? `W${row.week}` : 'a game'))
  if (labels.length <= 1) return labels[0] || 'recent games'
  if (labels.length === 2) return `${labels[0]} and ${labels[1]}`
  return `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`
}

function unitWord(metric) {
  if (metric === 'td') return 'TD'
  if (metric === 'rec') return 'rec'
  return 'yd'
}

function usageNoun(key) {
  if (key === 'passAtt') return 'att'
  if (key === 'carries') return 'car'
  return 'tgt'
}

function depthRank(name, position) {
  if (position !== 'RB') return ''
  const key = nameKey(name)
  const row = rbSheet.find(item => nameKey(item.name) === key || nameKey(item.sheetName) === key)
  return /^RB\d/.test(row?.depth || '') ? row.depth : ''
}

function classify({ pairs, position, metric, teamId, playerId, playerName }) {
  const band = bandFrom(pairs, metric, position)
  const finite = pairs.filter(pair => isNum(pair.value))
  if (finite.length < MIN_BAND_GAMES || !band) {
    return {
      kind: 'limited',
      tone: 'steady',
      label: 'LIMITED SAMPLE',
      detail: `${finite.length} game${finite.length === 1 ? '' : 's'} on file`,
      note: 'Fewer than four games with this stat, so the percentile band stays hidden.',
      breakout: false,
      band,
      usageUp: false,
      outputUp: false,
      outRatio: null,
    }
  }
  const recent = finite.slice(-3)
  const prior = finite.slice(0, -3)
  const recentOut = mean(recent.map(row => row.value))
  const priorOut = mean(prior.map(row => row.value))
  const recentUse = mean(recent.map(row => row.usage))
  const priorUse = mean(prior.map(row => row.usage))
  const outRatio = ratio(recentOut, priorOut)
  const useRatio = ratio(recentUse, priorUse)
  const floor = YARD_FLOOR[metric] ?? 12
  const useKey = usageKey(position, metric)
  const useFloor = USAGE_FLOOR[useKey] ?? 2
  const outDrop = isNum(recentOut) && isNum(priorOut) ? priorOut - recentOut : 0
  const outGain = isNum(recentOut) && isNum(priorOut) ? recentOut - priorOut : 0
  const useDrop = isNum(recentUse) && isNum(priorUse) ? priorUse - recentUse : 0
  const useGain = isNum(recentUse) && isNum(priorUse) ? recentUse - priorUse : 0
  const outputDown = outRatio != null && outRatio <= 0.8 && outDrop >= floor
  const outputUp = outRatio != null && outRatio >= 1.2 && outGain >= floor
  const usageDown = useRatio != null && useRatio <= 0.8 && useDrop >= useFloor
  const usageUp = useRatio != null && useRatio >= 1.25 && useGain >= useFloor
  let direction = 'flat'
  if (prior.length >= 2 && (outputDown || (usageDown && outRatio != null && outRatio <= 0.9))) direction = 'down'
  else if (prior.length >= 2 && (outputUp || (usageUp && outRatio != null && outRatio >= 1.05))) direction = 'up'

  const recentShares = []
  const priorShares = []
  if ((position === 'RB') && (metric === 'rushYds' || metric === 'td')) {
    for (const row of recent) {
      const share = rbShare(row.game, teamId, playerId)
      if (isNum(share)) recentShares.push(share)
    }
    for (const row of prior) {
      const share = rbShare(row.game, teamId, playerId)
      if (isNum(share)) priorShares.push(share)
    }
  }
  const recentShare = mean(recentShares)
  const priorShare = mean(priorShares)
  const shareText = isNum(recentShare)
    ? `${Math.round(recentShare * 100)}% RB share${isNum(priorShare) ? ` vs prior ${Math.round(priorShare * 100)}%` : ''}`
    : ''
  const unit = unitWord(metric)
  const noun = usageNoun(useKey)
  const compare = `Last 3 (${weekLabel(recent)}): ${formatStat(recentOut, metric)} ${unit} / ${formatStat(recentUse, metric)} ${noun} vs prior ${formatStat(priorOut, metric)} / ${formatStat(priorUse, metric)}`
  const note = `Last 3 played games (${weekLabel(recent)}) averaged ${formatStat(recentOut, metric)} ${unit} on ${formatStat(recentUse, metric)} ${noun}, versus ${formatStat(priorOut, metric)} ${unit} on ${formatStat(priorUse, metric)} ${noun} before that.${shareText ? ` Recent ${shareText}.` : ''}`
  const shift = { usageUp: Boolean(usageUp), outputUp: Boolean(outputUp), outRatio }
  const pack = row => ({ ...row, ...shift })

  if (direction === 'down') {
    const drought = metric === 'td' && isNum(recentOut) && recentOut < 0.34 && isNum(priorOut) && priorOut >= 0.5
    const label = metric === 'td'
      ? (drought ? 'TD DROUGHT' : 'TD DIP · LAST 3')
      : position === 'RB'
        ? 'ROLE SHIFT ↓ CEDING SHARE'
        : position === 'QB'
          ? 'ROLE SHIFT ↓ VOLUME FADE'
          : 'ROLE SHIFT ↓ TARGET FADE'
    return pack({ kind: 'down', tone: 'down', label, detail: compare, note, breakout: false, band })
  }
  if (direction === 'up') {
    let label = 'ROLE SHIFT ↑'
    const depth = position === 'RB' ? depthRank(playerName, 'RB') : ''
    if (metric === 'td') label = outRatio != null && outRatio >= 1.8 ? 'ROLE SHIFT ↑ TD EXPLOSION' : 'ROLE SHIFT ↑ GOAL-LINE SURGE'
    else if (position === 'RB') label = depth && depth !== 'RB1' ? `ROLE SHIFT ↑ ${depth}` : 'ROLE SHIFT ↑ LEAD BACK'
    else if (position === 'QB') label = 'ROLE SHIFT ↑ VOLUME SURGE'
    else label = 'ROLE SHIFT ↑ TARGET SURGE'
    const shownShare = depth && depth !== 'RB1' && shareText ? shareText.replace('RB share', `carry share, depth ${depth}`) : shareText
    const detail = shownShare ? `${compare} · ${shownShare}` : compare
    return pack({ kind: 'up', tone: 'up', label, detail, note, breakout: true, band })
  }

  const ceilingGap = isNum(band.breakoutAvg) && isNum(band.median) && band.median > 0 ? band.breakoutAvg / band.median : 1
  const gamesAtCeiling = finite.filter(row => row.value >= (band.topMin ?? band.p75)).length
  const starter = (band.median ?? 0) >= (STARTER_MEDIAN[metric] ?? 0)
  const tight = isNum(band.p26) && isNum(band.p75) && isNum(band.median) && band.median > 0 && (band.p75 - band.p26) / band.median <= 0.9
  if (gamesAtCeiling >= 3 && ceilingGap >= 1.3) {
    const mark = metric === 'td' ? `${formatStat(band.topMin, 'td')}+` : `${Math.round(band.topMin)}+`
    return pack({
      kind: 'repeatable',
      tone: 'green',
      label: metric === 'td' && (band.twoPlus ?? 0) >= 2 ? 'ELITE MULTI-TD CEILING' : 'REPEATABLE CEILING',
      detail: `${gamesAtCeiling}× ${mark} · no role shift`,
      note: `${gamesAtCeiling} games reached ${mark} ${unit}. The last three stayed in line with the earlier games, so the ceiling reads as repeatable.`,
      breakout: true,
      band,
    })
  }
  if (starter && tight) {
    return pack({
      kind: 'elite',
      tone: 'green',
      label: metric === 'td' ? 'ELITE TD FLOOR' : 'ELITE FLOOR & CEILING',
      detail: `Median ${formatStat(band.median, metric)} ${unit} · last 3 ${formatStat(recentUse, metric)} ${noun}`,
      note: `The weekly band is tight (P26 ${formatStat(band.p26, metric)} to P75 ${formatStat(band.p75, metric)}) and recent usage is ${formatStat(recentUse, metric)} ${noun}.`,
      breakout: true,
      band,
    })
  }
  return pack({
    kind: 'steady',
    tone: 'steady',
    label: 'STEADY ROLE',
    detail: `Median ${formatStat(band.median, metric)} ${unit} · no role shift`,
    note: `No recent role shift against the earlier games. Median is ${formatStat(band.median, metric)} ${unit}.`,
    breakout: false,
    band,
  })
}

function pairsFor(logs, position, metric, games, teamId) {
  const weekMap = gamesByWeek(games, teamId)
  return (logs || []).map(log => {
    const played = log.week != null ? weekMap.get(Number(log.week)) : null
    return {
      value: metricValue(log, position, metric),
      usage: isNum(log[usageKey(position, metric)]) ? log[usageKey(position, metric)] : null,
      week: log.week ?? null,
      game: played?.game || null,
      opponent: log.opponent || played?.opponent || '',
    }
  }).filter(row => isNum(row.value))
}

function tdProjection(player, position) {
  const keys = position === 'QB' ? ['passTD', 'rushTD'] : ['rushTD', 'recTD']
  const parts = keys.map(key => player?.stats?.[key]?.projection)
  if (!parts.every(isNum)) return null
  return parts.reduce((sum, value) => sum + value, 0)
}

export function tdExpectancyQualifies(player, position, logs) {
  const projection = tdProjection(player, position)
  const values = (logs || []).map(log => tdTotal(log, position)).filter(isNum)
  const hits = values.filter(value => value >= 1).length
  const rate = values.length ? hits / values.length : null
  return (isNum(projection) && projection >= 0.3) || (rate != null && rate >= 0.25 && hits >= 2)
}

function evaluate(player, logs, position, metric, games) {
  const teamId = player?.team?.id || player?.teamId || player?.offense?.id
  const pairs = pairsFor(logs, position, metric, games, teamId)
  const signal = classify({ pairs, position, metric, teamId, playerId: player?.id, playerName: player?.name || '' })
  const projection = metric === 'td' ? tdProjection(player, position) : player?.stats?.[metric]?.projection
  const seasonAvg = mean(pairs.map(row => row.value))
  return {
    metric,
    signal,
    band: signal.band,
    projection: isNum(projection) ? projection : null,
    seasonAvg,
    qualifies: metric === 'td' ? tdExpectancyQualifies(player, position, logs) : true,
    gamesAtCeiling: signal.band
      ? pairs.filter(row => isNum(row.value) && row.value >= (signal.band.topMin ?? signal.band.p75)).length
      : 0,
  }
}

export function buildPilotProfile(player, games) {
  const position = listedPosition(player)
  const logs = withWeeks(player?.logs, games)
  const metric = yardKey(position)
  return {
    id: player?.id,
    name: player?.name || '',
    team: playerTeam(player),
    position,
    logs,
    availabilityState: player?.availabilityState || null,
    availabilityTag: player?.availabilityTag || '',
    teamId: player?.team?.id || player?.teamId || player?.offense?.id || null,
    gamesPlayed: (player?.logs || []).length,
    yards: evaluate(player, logs, position, metric, games),
    receptions: position === 'QB' ? null : evaluate(player, logs, position, 'rec', games),
    tds: evaluate(player, logs, position, 'td', games),
  }
}

export function statMatches(position, stat) {
  if (!stat || stat === 'all' || stat === 'td') return true
  if (stat === 'passYds') return position === 'QB'
  if (stat === 'rushYds') return position === 'RB'
  if (stat === 'recYds') return position === 'WR' || position === 'TE'
  return false
}

export function selectView(profile, { mode = 'yards', stat = 'all', status = 'all' } = {}) {
  if (!profile) return { visible: false }
  if (!statMatches(profile.position, stat)) return { visible: false }
  const view = mode === 'td' || stat === 'td' ? profile.tds : profile.yards
  if (stat === 'td' && !profile.tds.qualifies) return { visible: false }
  const breakout = Boolean(view?.signal?.breakout)
  if (status === 'breakout' && !breakout) return { visible: false }
  if (status === 'non' && breakout) return { visible: false }
  return { visible: true, view, breakout, metric: view.metric }
}

export function latestCompletedWeek(games) {
  let max = 0
  for (const game of games || []) {
    const week = Number(game?.week)
    if (Number.isInteger(week) && week > max) max = week
  }
  return max || null
}

/** Six completed weeks ending at `throughWeek`, for example 8–13 when the archive ends at 13. */
export function pilotWeeks(throughWeek) {
  const end = Number(throughWeek)
  if (!Number.isInteger(end) || end < 1) return []
  const start = Math.max(1, end - (RECENT_WEEK_COUNT - 1))
  const weeks = []
  for (let week = start; week <= end; week += 1) weeks.push(week)
  return weeks
}

export function recentWeekSpan(games, throughWeek) {
  const explicit = Number(throughWeek)
  const end = Number.isInteger(explicit) && explicit >= 1 ? explicit : latestCompletedWeek(games)
  return pilotWeeks(end)
}

export function recentWeeksTitle(weeks) {
  if (!weeks?.length) return 'Recent weeks'
  if (weeks.length === 1) return `Recent week ${weeks[0]}`
  return `Recent weeks ${weeks[0]}\u2013${weeks[weeks.length - 1]}`
}

export function projectionCaption({ metric, projection, band, week } = {}) {
  if (metric === 'td') {
    if (band?.onePlus) return `1+ TD: ${band.onePlus.hits}/${band.onePlus.n} (${band.onePlus.pct}%)`
    return 'Touchdown projection'
  }
  if (projection == null) return 'Season avg · no adjusted projection'
  const number = Number(week)
  if (Number.isInteger(number) && number >= 1) return `Week ${number} projection`
  return 'Week projection'
}

export function recentWeekRows(profile, games, throughWeek) {
  const teamGames = new Map()
  const playerTeamId = profile?.teamId
  const wanted = playerTeamId != null ? String(playerTeamId) : null
  for (const game of games || []) {
    if (game?.week == null) continue
    const away = String(game.away?.id)
    const home = String(game.home?.id)
    let opponent = ''
    if (wanted) {
      if (away !== wanted && home !== wanted) continue
      opponent = away === wanted ? game.home?.abbr : game.away?.abbr
    } else {
      const awayAbbr = canonTeam(game.away?.abbr)
      const homeAbbr = canonTeam(game.home?.abbr)
      const team = canonTeam(profile?.team)
      if (awayAbbr !== team && homeAbbr !== team) continue
      opponent = awayAbbr === team ? game.home?.abbr : game.away?.abbr
    }
    teamGames.set(Number(game.week), opponent || '')
  }
  const byWeek = new Map()
  for (const log of profile?.logs || []) {
    if (log.week != null) byWeek.set(Number(log.week), log)
  }
  const weeks = recentWeekSpan(games, throughWeek ?? profile?.throughWeek)
  return weeks.map(week => {
    const log = byWeek.get(week) || null
    if (log) {
      return { week, missing: false, label: null, log, opponent: log.opponent || teamGames.get(week) || '' }
    }
    const teamPlayed = teamGames.has(week)
    return {
      week,
      missing: true,
      label: teamPlayed ? 'DNP' : 'BYE',
      log: null,
      opponent: teamGames.get(week) || '',
    }
  })
}

export function weekCell(log, position, metric) {
  if (!log) return null
  if (metric === 'rec') {
    return {
      primary: `${formatStat(log.rec, 'rec', 0)} rec`,
      workload: `${formatStat(log.targets, 'rec', 0)} tgt`,
    }
  }
  if (metric === 'td') {
    const total = tdTotal(log, position)
    if (position === 'QB') {
      return {
        primary: `${formatStat(total, 'td', 0)} TD`,
        workload: `${formatStat(log.passTD, 'td', 0)} pass / ${formatStat(log.rushTD, 'td', 0)} rush`,
      }
    }
    if (position === 'RB') {
      return {
        primary: `${formatStat(total, 'td', 0)} TD`,
        workload: `${formatStat(log.carries, 'rushYds', 0)} car · ${formatStat(log.rushYds, 'rushYds', 0)} yd`,
      }
    }
    return {
      primary: `${formatStat(total, 'td', 0)} TD`,
      workload: `${formatStat(log.rec, 'recYds', 0)} rec / ${formatStat(log.targets, 'recYds', 0)} tgt`,
    }
  }
  if (position === 'QB') {
    return {
      primary: `${formatStat(log.passYds, 'passYds', 0)} yd`,
      workload: `${formatStat(log.passAtt, 'passYds', 0)} att · ${formatStat(log.rushYds, 'rushYds', 0)} rush`,
    }
  }
  if (position === 'RB') {
    return {
      primary: `${formatStat(log.rushYds, 'rushYds', 0)} yd`,
      workload: `${formatStat(log.carries, 'rushYds', 0)} car`,
    }
  }
  return {
    primary: `${formatStat(log.recYds, 'recYds', 0)} yd`,
    workload: `${formatStat(log.rec, 'recYds', 0)} rec / ${formatStat(log.targets, 'recYds', 0)} tgt`,
  }
}

export function cellTone(value, band) {
  if (!isNum(value) || !band) return 'neutral'
  if (isNum(band.p75) && value >= band.p75) return 'high'
  if (isNum(band.p26) && value < band.p26) return 'low'
  return 'neutral'
}

function profileKey(team, name) {
  return `${canonTeam(team)}:${nameKey(name)}`
}

export function flyerEntries(shown) {
  const byKey = new Map()
  for (const row of shown || []) {
    const player = row.view?.closest
    if (!player?.name) continue
    const team = playerTeam(player) || row.theme?.offense?.abbr || ''
    const key = profileKey(team, player.name)
    const rate = isNum(row.view?.rate) ? row.view.rate : 0
    const prev = byKey.get(key)
    if (prev && prev.rate >= rate) continue
    byKey.set(key, {
      id: player.id || key,
      name: player.name,
      team,
      position: listedPosition(player) || row.theme?.position || '',
      rate,
      line: row.view?.line,
      title: row.theme?.spec?.title || '',
    })
  }
  return [...byKey.values()]
}

export function touchdownScorers(game) {
  const out = []
  const seen = new Set()
  const take = pick => {
    if (!pick?.player) return
    const team = pick.team || ''
    const key = profileKey(team, pick.player)
    if (seen.has(key)) return
    seen.add(key)
    out.push({ name: pick.player, team, position: pick.position || '' })
  }
  for (const side of game?.sides || []) {
    for (const row of side.rows || []) {
      for (const slot of ['confident', 'relativelySafe', 'upside']) {
        const value = row[slot]
        if (!value) continue
        if (Array.isArray(value)) value.forEach(take)
        else take(value)
      }
    }
  }
  return out
}

function featuredView(match) {
  if (match.tabs === 'Touchdowns') return match.profile?.tds || null
  return match.profile?.yards || match.profile?.tds || null
}

export function selectNotableFlyers({ flyers = [], profiles = [], scorers = [], limit = NOTABLE_CAP } = {}) {
  const profileBy = new Map(profiles.map(profile => [profileKey(profile.team, profile.name), profile]))
  const scorerKeys = new Set(scorers.map(scorer => profileKey(scorer.team, scorer.name)))
  const matches = []
  for (const flyer of flyers) {
    const key = profileKey(flyer.team, flyer.name)
    const profile = profileBy.get(key) || null
    if (profile?.availabilityState === 'out') continue
    const yardKind = profile?.yards?.signal?.kind
    const onProj = yardKind === 'repeatable' || yardKind === 'elite'
    const tdKind = profile?.tds?.signal?.kind
    const tdSignal = (tdKind === 'repeatable' || tdKind === 'elite' || tdKind === 'up') && profile?.tds?.qualifies
    const onTd = scorerKeys.has(key) || Boolean(tdSignal)
    if (!onProj && !onTd) continue
    const tabs = onProj && onTd ? 'Both' : onProj ? 'Projections' : 'Touchdowns'
    matches.push({ flyer, profile, tabs, onProj, onTd })
  }
  matches.sort((a, b) => {
    const av = featuredView(a)?.band?.breakoutAvg
    const bv = featuredView(b)?.band?.breakoutAvg
    return (bv ?? -1) - (av ?? -1) || b.flyer.rate - a.flyer.rate || a.flyer.name.localeCompare(b.flyer.name)
  })
  const cap = Math.max(0, limit)
  return { qualifying: matches.length, shown: matches.slice(0, cap) }
}

export function isRepeatableCeiling(signal) {
  return signal?.label === 'REPEATABLE CEILING'
}

export function selectNotableBreakouts(profiles = []) {
  const rows = []
  for (const profile of profiles) {
    if (!profile) continue
    if (profile.availabilityState === 'out') continue
    const onProj = isRepeatableCeiling(profile.yards?.signal)
    const onTd = isRepeatableCeiling(profile.tds?.signal)
    if (!onProj && !onTd) continue
    rows.push({
      profile,
      view: onProj ? profile.yards : profile.tds,
      tabs: onProj && onTd ? 'Both' : onProj ? 'Projections' : 'Touchdowns',
    })
  }
  return rows.sort((a, b) => (
    (b.view?.band?.breakoutAvg ?? -1) - (a.view?.band?.breakoutAvg ?? -1)
    || a.profile.name.localeCompare(b.profile.name)
  ))
}

export function legStatFamily(leg) {
  const market = String(typeof leg?.player === 'string' ? leg.market : leg?.theme?.spec?.title || leg?.market || '').toLowerCase()
  if (market.includes('td') || market.includes('touchdown')) return 'td'
  if (market.includes('pass') && (market.includes('yd') || market.includes('yard'))) return 'passYds'
  if (market.includes('rush')) return 'rushYds'
  if ((market.includes('rec') || market.includes('receiv')) && (market.includes('yd') || market.includes('yard'))) return 'recYds'
  if (market.includes('reception') || (market.includes('rec') && !market.includes('yd') && !market.includes('yard'))) return 'rec'
  return 'other'
}

export function legView(profile, leg) {
  if (!profile) return null
  const family = legStatFamily(leg)
  if (family === 'td') return profile.tds
  if (family === 'rec') return profile.receptions || null
  return profile.yards
}

/** Green supports the side as written, amber works against it, grey is neutral. */
export function supportTone(signal, side = 'over') {
  if (!signal?.label || signal.kind === 'limited' || signal.tone === 'limited') return null
  const under = /^under$/i.test(String(side || ''))
  const down = signal.tone === 'down' || signal.kind === 'down'
  const up = signal.tone === 'up' || signal.tone === 'green' || signal.kind === 'up' || signal.kind === 'repeatable' || signal.kind === 'elite'
  if (signal.tone === 'steady' || signal.kind === 'steady') return 'neutral'
  if (under) {
    if (down) return 'support'
    if (up) return 'against'
    return 'neutral'
  }
  if (up) return 'support'
  if (down) return 'against'
  return 'neutral'
}

export function supportFlagClass(signal, side = 'over') {
  const tone = supportTone(signal, side)
  if (!tone) return ''
  const paint = tone === 'support' ? 'green' : tone === 'against' ? 'amber' : 'neutral'
  return `pilot-flag pilot-flag-${paint}`
}

export function legMatchesPilotFilters(profile, leg, { status = 'all', stat = 'all' } = {}) {
  const family = legStatFamily(leg)
  if (stat !== 'all' && family !== stat) return false
  if (status === 'all') return true
  const view = legView(profile, leg)
  if (!view?.signal) return false
  return status === 'breakout' ? Boolean(view.signal.breakout) : !view.signal.breakout
}

export function profileForLeg(profiles, leg) {
  if (!leg) return null
  const file = typeof leg.player === 'string'
  const name = file ? leg.player : leg.player?.name
  const team = file ? leg.team : playerTeam(leg.player) || leg.theme?.offense?.abbr
  const key = profileKey(team, name)
  return (profiles || []).find(profile => profileKey(profile.team, profile.name) === key) || null
}

export function pilotProfiles(players, games) {
  return (players || [])
    .map(player => buildPilotProfile(player, games))
    .filter(profile => profile?.name)
}

export function indexTouchdownSignals(players, games) {
  const map = new Map()
  for (const profile of pilotProfiles(players, games)) {
    map.set(profileKey(profile.team, profile.name), profile.tds?.signal || null)
  }
  return map
}

function boxPlayer(player) {
  return {
    id: player?.id,
    name: player?.name,
    position: player?.position,
    passYds: player?.passYds,
    passTD: player?.passTD,
    passAtt: player?.passAtt,
    rushYds: player?.rushYds,
    rushTD: player?.rushTD,
    carries: player?.carries,
    rec: player?.rec,
    recYds: player?.recYds,
    recTD: player?.recTD,
    targets: player?.targets,
  }
}

export function touchdownSignalsFromGames(games, away, home) {
  const wanted = matchupTeams(away, home)
  if (!wanted.size) return new Map()
  const byKey = new Map()
  const ordered = [...(games || [])].sort((a, b) => (Number(a?.week) || 0) - (Number(b?.week) || 0) || String(a?.date || '').localeCompare(String(b?.date || '')))
  for (const game of ordered) {
    for (const side of [game?.away, game?.home]) {
      const team = canonTeam(side?.abbr)
      if (!team || !wanted.has(team)) continue
      for (const raw of side?.playerBox?.players || []) {
        const position = listedPosition(raw)
        if (!raw?.name || !['QB', 'RB', 'WR', 'TE'].includes(position)) continue
        const key = profileKey(team, raw.name)
        let entry = byKey.get(key)
        if (!entry) {
          entry = {
            id: raw.id,
            name: raw.name,
            position,
            team: { id: side.id, abbr: team },
            logs: [],
          }
          byKey.set(key, entry)
        }
        if (raw.id != null) entry.id = raw.id
        entry.position = position
        entry.logs.push({
          ...boxPlayer(raw),
          gameId: game.id,
          week: game.week ?? null,
          date: game.date,
          opponent: side === game.away ? game.home?.abbr : game.away?.abbr,
        })
      }
    }
  }
  return indexTouchdownSignals([...byKey.values()], ordered)
}

export function signalForTouchdownCard(index, pick) {
  if (!index || !pick?.player) return null
  const signal = index.get(profileKey(pick.team, pick.player)) || null
  if (!signal?.label || signal.kind === 'limited') return null
  return signal
}

export function touchdownFlagClass(signal, side = 'over') {
  return supportFlagClass(signal, side)
}

export function touchdownFlagDetail(signal) {
  if (!signal?.detail || signal.kind === 'steady' || signal.tone === 'steady' || signal.kind === 'limited') return ''
  return signal.detail
}

export function metricLabel(metric) {
  if (metric === 'passYds') return 'Pass yards'
  if (metric === 'rushYds') return 'Rush yards'
  if (metric === 'recYds') return 'Receiving yards'
  if (metric === 'rec') return 'Receptions'
  if (metric === 'td') return 'Touchdowns'
  return 'Stat'
}

/** Display line only. Does not choose who qualifies or which number the model stored. */
export function notablePropLabel(name, line, title) {
  const who = String(name || '').trim()
  const what = String(title || '').trim().toLowerCase()
  if (line == null || line === '') return ''
  const numeric = typeof line === 'number' ? line : Number(line)
  if (!who || !what || !Number.isFinite(numeric)) return ''
  const rounded = Math.round(numeric * 10) / 10
  const shown = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
  return `${who} ${shown}+ ${what}`
}

export function notableFlyerLabel(flyer) {
  if (flyer?.line == null) return ''
  return notablePropLabel(flyer.name, flyer.line, flyer.title)
}

export function notableBreakoutLabel(row) {
  const metric = row?.view?.metric
  const top = row?.view?.band?.topMin
  if (!isNum(top)) return ''
  const line = metric === 'td' ? Math.round(top * 10) / 10 : Math.round(top)
  return notablePropLabel(row?.profile?.name, line, metricLabel(metric))
}
