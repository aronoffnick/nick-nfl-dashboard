import starters from '../data/qb-starters.json' with { type: 'json' }
import { normName } from './parlayBoard.js'
import { valid } from './model.js'

/**
 * Flat backup rate used when the injury feed's starter is not the depth-chart
 * starter and qb-starters.json has no efficiency for that quarterback.
 * 0.90 scales team passing yards, and the pass share of scoring, by 10 percent.
 * It is not a measured yards-per-attempt rate. A file entry such as Mason Rudolph
 * (0.9305) is used instead when that entry names the quarterback who is starting.
 * An entry that names a starter for this exact week wins over the live feed.
 */
export const DEFAULT_BACKUP_EFFICIENCY = 0.9

export function starterFor(abbr, week, table = starters) {
  const target = Number(week)
  if (!Number.isFinite(target)) return null
  let chosen = null
  let chosenWeek = -1
  for (const [key, teams] of Object.entries(table?.weeks || {})) {
    const number = Number(key)
    if (!Number.isFinite(number) || number > target || number < chosenWeek) continue
    if (!teams || !(abbr in teams)) continue
    // An explicit null in a later week clears an earlier override (starter back).
    const spec = teams[abbr]
    chosen = spec
    chosenWeek = number
  }
  return chosen
}

function weekEntry(abbr, week, table) {
  const bucket = table?.weeks?.[String(week)]
  if (!bucket || !(abbr in bucket)) return undefined
  return bucket[abbr]
}

function sameQb(left, right) {
  return normName(left) !== '' && normName(left) === normName(right)
}

function readLive(liveTeam) {
  const starter = liveTeam?.starter?.name
  const expected = liveTeam?.expected?.name
  if (!starter || !expected) return null
  return {
    starter,
    expected,
    starterId: liveTeam.starter.id || null,
    same: sameQb(starter, expected),
  }
}

function defaultBackup(live) {
  return {
    qb: live.starter,
    id: live.starterId || null,
    out: live.expected,
    efficiency: DEFAULT_BACKUP_EFFICIENCY,
    note: `QB override: ${live.starter} starting (${live.expected} out). Default backup efficiency ${DEFAULT_BACKUP_EFFICIENCY}; qb-starters.json has no rate for this quarterback.`,
    source: 'live-default',
  }
}

export function resolveStarter(abbr, week, liveTeam, table = starters) {
  const exact = weekEntry(abbr, week, table)
  if (exact && exact.qb) return { ...exact, source: 'manual' }
  const cleared = exact === null || (exact != null && !exact.qb)
  const live = readLive(liveTeam)
  if (live && !live.same) {
    if (!cleared) {
      const named = starterFor(abbr, week, table)
      if (named?.qb && sameQb(named.qb, live.starter)) return { ...named, source: 'file' }
    }
    return defaultBackup(live)
  }
  if (live?.same) return null
  if (cleared) return null
  return starterFor(abbr, week, table)
}

export function applyTeamStarter(team, week, liveTeam, table = starters) {
  const spec = resolveStarter(team?.abbr, week, liveTeam, table)
  if (!spec || !Number.isFinite(Number(spec.efficiency))) return team
  const total = (team.recent?.passO || 0) + (team.recent?.rushO || 0)
  const passShare = total > 0 ? team.recent.passO / total : 0
  const scoringFactor = 1 - passShare * (1 - spec.efficiency)
  return {
    ...team,
    pf: team.pf * scoringFactor,
    recent: { ...team.recent, passO: team.recent.passO * spec.efficiency },
    qbOverride: spec,
  }
}

function scaled(value, ratio, places) {
  if (!valid(value)) return value
  const factor = 10 ** places
  return Math.round(value * ratio * factor) / factor
}

export function applyQbStarter(players, week) {
  const list = players.map(player => ({ ...player, stats: { ...player.stats } }))
  const specs = new Map()
  for (const player of list) {
    const spec = starterFor(player.team?.abbr || player.offense?.abbr, week)
    if (spec) specs.set(player.team?.abbr || player.offense?.abbr, { spec, sample: player })
  }
  for (const player of list) {
    const abbr = player.team?.abbr || player.offense?.abbr
    const spec = starterFor(abbr, week)
    if (!spec) continue
    if (player.position === 'QB' && player.name !== spec.qb) {
      player.unavailable = true
      if (player.stats.passYds) player.stats.passYds = { ...player.stats.passYds, projection: null }
      if (player.stats.passTD) player.stats.passTD = { ...player.stats.passTD, projection: null }
      continue
    }
    if (player.position === 'QB' && player.name === spec.qb) {
      player.stats.passYds = { ...(player.stats.passYds || {}), projection: spec.passYds, baseline: spec.passYdsBeforeDefense, sample: spec.careerAttempts }
      continue
    }
    if (['WR', 'TE', 'RB'].includes(player.position) && !player.stats.recYds?.pipeline && player.stats.recYds) {
      player.stats.recYds = { ...player.stats.recYds, projection: scaled(player.stats.recYds.projection, spec.efficiency, 1) }
    }
    if (['WR', 'TE', 'RB'].includes(player.position) && player.stats.totalTD && !player.stats.totalTD.pipeline) {
      player.stats.totalTD = { ...player.stats.totalTD, projection: scaled(player.stats.totalTD.projection, spec.efficiency, 2) }
    }
  }
  for (const [abbr, { spec, sample }] of specs) {
    if (list.some(player => (player.team?.abbr || player.offense?.abbr) === abbr && player.name === spec.qb)) continue
    const team = sample.team || sample.offense
    list.push({
      id: `qb-override-${abbr}`,
      name: spec.qb,
      position: 'QB',
      team, offense: team, opponent: sample.opponent,
      teamId: team.id,
      status: 'Active',
      injury: '',
      logs: [],
      lastFour: [],
      recentGames: [],
      limited: true,
      stale: false,
      unavailable: false,
      stats: {
        passYds: { baseline: spec.passYdsBeforeDefense, projection: spec.passYds, sample: spec.careerAttempts, defense: { factor: spec.defenseFactor, adjusted: true }, min: null, max: null },
        passTD: { baseline: null, projection: null, sample: 0, defense: null, min: null, max: null },
        rushYds: { baseline: null, projection: null, sample: 0, defense: null, min: null, max: null },
      },
    })
  }
  return list
}
