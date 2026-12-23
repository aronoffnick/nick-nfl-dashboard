// Pure ESPN injury / inactive / depth-chart parsing. The route in status.js fetches.
// Questionable is not ruled out. Out, inactive, doubtful, and IR are.

const ALIAS = { WSH: 'WAS', WAS: 'WSH', LA: 'LAR', LAR: 'LA', JAC: 'JAX', JAX: 'JAC' }

export const CACHE_CONTROL = 'public, max-age=60, s-maxage=300, stale-while-revalidate=600'
export const GAME_DAY_CACHE_CONTROL = 'public, max-age=30, s-maxage=60, stale-while-revalidate=60'
export const ERROR_CACHE_CONTROL = 'public, max-age=0, s-maxage=30, stale-while-revalidate=60'

const GAME_DAY_WEEKDAYS = new Set(['Thu', 'Sun', 'Mon'])

export function abbrKeys(abbr) {
  const key = String(abbr || '').trim().toUpperCase()
  if (!key) return []
  const alt = ALIAS[key]
  return alt ? [key, alt] : [key]
}

export function ruledOut(status) {
  const text = String(status || '').trim().toLowerCase()
  if (!text || text === 'active' || text === 'questionable' || text === 'probable') return false
  if (text === 'out' || text === 'doubtful' || text === 'inactive' || text === 'ir') return true
  if (text.includes('injured reserve') || text.includes('pup') || text.includes('suspended')) return true
  if (text.includes('inactive')) return true
  if (text.includes('exempt') || text.includes('commissioner') || text.includes('reserve-cel') || text === 'cel' || text === 'susp') return true
  return false
}

export function emptyStatus(reason = 'ESPN injury feed is unavailable.') {
  return {
    ok: false,
    empty: true,
    stale: false,
    reason,
    updatedAt: null,
    season: null,
    week: null,
    teams: {},
  }
}

export function failSoft(_error, lastGood) {
  if (lastGood && lastGood.ok && !lastGood.empty && lastGood.teams && Object.keys(lastGood.teams).length) {
    return {
      ...lastGood,
      ok: true,
      empty: false,
      stale: true,
      reason: 'ESPN error; showing the last good injury feed.',
    }
  }
  return emptyStatus('ESPN injury feed is unavailable.')
}

function norm(value) {
  return String(value || '').toLowerCase().replace(/[.'’]/g, '').replace(/\b(jr|sr|ii|iii|iv|v)\b/g, '').replace(/\s+/g, ' ').trim()
}

function athleteId(athlete) {
  if (athlete?.id != null && /^\d+$/.test(String(athlete.id))) return String(athlete.id)
  for (const link of athlete?.links || []) {
    const match = String(link?.href || '').match(/\/id\/(\d+)/)
    if (match) return match[1]
  }
  return ''
}

function playerRow(athlete, team, status, asOf) {
  const name = athlete?.displayName || athlete?.fullName || ''
  const abbr = athlete?.team?.abbreviation || team || ''
  if (!name || !abbr || !status) return null
  return {
    team: String(abbr).toUpperCase(),
    name,
    id: athleteId(athlete),
    position: athlete?.position?.abbreviation || '',
    status,
    asOf: asOf || null,
  }
}

export function parseInjuryReport(payload) {
  const rows = []
  for (const team of payload?.injuries || []) {
    for (const injury of team?.injuries || []) {
      if (!ruledOut(injury?.status)) continue
      const row = playerRow(injury.athlete, null, injury.status, injury.date)
      if (row) rows.push(row)
    }
  }
  return rows
}

export function parseInjuryActive(payload) {
  const rows = []
  for (const team of payload?.injuries || []) {
    for (const injury of team?.injuries || []) {
      const status = String(injury?.status || '').trim().toLowerCase()
      if (status !== 'active' && status !== 'probable') continue
      const row = playerRow(injury.athlete, null, 'Active', injury.date)
      if (row) rows.push(row)
    }
  }
  return rows
}

function summaryStatus(injury) {
  const fantasy = injury?.details?.fantasyStatus?.description || injury?.details?.fantasyStatus?.abbreviation || ''
  if (/inactive/i.test(String(fantasy))) return 'Inactive'
  if (ruledOut(injury?.status)) return injury.status
  return ''
}

export function parseSummaryOut(payload) {
  const rows = []
  for (const group of payload?.injuries || []) {
    const fallback = group?.team?.abbreviation || ''
    for (const injury of group?.injuries || []) {
      const status = summaryStatus(injury)
      const row = playerRow(injury?.athlete, fallback, status, injury?.date)
      if (row) rows.push(row)
    }
  }
  return rows
}

// A dated injury older than this is a leftover designation. ESPN keeps it on
// the roster after the player is Active, Day-To-Day, or on the practice squad.
// Undated injuries still count. A designation from the last 10 days counts.
export const INJURY_FRESH_MS = 10 * 24 * 60 * 60 * 1000

function longTermDesignation(injury) {
  const text = `${injury?.status || ''} ${injury?.type?.description || ''} ${injury?.type?.abbreviation || ''}`.toLowerCase()
  return text.includes('injured reserve') || text.includes('pup') || text.includes('nfi') || text.includes('physically unable') || /\bir\b/.test(text)
}

export function injuryIsCurrent(injury, now = Date.now()) {
  // IR, PUP, and NFI stay until ESPN clears them. A December 2 IR date is
  // still Injured Reserve on December 20, unlike a leftover weekly Out.
  if (longTermDesignation(injury)) return true
  const stamp = Date.parse(injury?.date || '')
  if (!Number.isFinite(stamp)) return true
  return now - stamp <= INJURY_FRESH_MS
}

export function freshInjuries(injuries, now = Date.now()) {
  return (injuries || []).filter(injury => injuryIsCurrent(injury, now))
}

function injuryText(item, now = Date.now()) {
  return freshInjuries(item?.injuries, now)
    .map(injury => injury?.status || injury?.type?.description || injury?.type?.abbreviation || '')
    .filter(Boolean)
    .join(' ')
}

// ESPN files Day-To-Day and Questionable players in injuredReserveOrOut with
// that status name. The group is not itself an Out designation.
function softRosterStatus(named) {
  const text = String(named || '').trim().toLowerCase()
  return text === 'day-to-day' || text === 'day to day' || text === 'questionable' || text === 'probable'
}

function injuryDesignation(text) {
  const lower = String(text || '').trim().toLowerCase()
  if (!lower || !ruledOut(lower)) return ''
  if (lower.includes('injured reserve') || lower.includes('pup') || lower.includes('nfi') || lower.includes('physically unable')) return 'Injured Reserve'
  if (lower.includes('doubtful')) return 'Doubtful'
  if (lower.includes('suspended') || lower === 'susp') return 'Suspended'
  if (lower.includes('inactive')) return 'Inactive'
  return 'Out'
}

export function parseRosterOut(payload, now = Date.now()) {
  const abbr = payload?.team?.abbreviation || ''
  if (!abbr) return []
  const rows = []
  for (const group of payload.athletes || []) {
    const groupName = typeof group?.position === 'string' ? group.position : group?.position?.abbreviation || ''
    const forced = groupName === 'injuredReserveOrOut' || groupName === 'suspended'
    for (const item of group?.items || []) {
      const named = item?.status?.name || ''
      const injuries = injuryText(item, now)
      let status = injuryDesignation(injuries)
      if (!status && ruledOut(named)) status = named
      else if (!status && (softRosterStatus(named) || /questionable/i.test(injuries))) status = ''
      else if (!status && forced) status = groupName === 'suspended' ? 'Suspended' : 'Out'
      if (!status || !item?.displayName) continue
      rows.push({
        team: String(abbr).toUpperCase(),
        name: item.displayName,
        id: item.id != null ? String(item.id) : '',
        position: item.position?.abbreviation || '',
        status,
        // The group has no injury date. A fetch timestamp would look newer than
        // the dated injury report and replace "Injured Reserve" with "Out".
        asOf: forced ? null : (payload.timestamp || null),
      })
    }
  }
  return rows
}

export function completedSlate(scoreboard) {
  const events = scoreboard?.events
  if (!Array.isArray(events) || !events.length) return false
  return events.every(event => {
    const type = event?.competitions?.[0]?.status?.type || event?.status?.type || {}
    return Boolean(type.completed)
  })
}

// The default scoreboard stays on a finished week until the next slate kicks.
// The app already advances; the status route uses the same rule.
export function nextSlateWeek(scoreboard) {
  const week = Number(scoreboard?.week?.number)
  if (!Number.isInteger(week) || week < 1 || week >= 18) return null
  if (!completedSlate(scoreboard)) return null
  return week + 1
}

export function parseRosterQbs(payload) {
  const abbr = payload?.team?.abbreviation || ''
  const qbs = []
  for (const group of payload?.athletes || []) {
    const groupName = typeof group?.position === 'string' ? group.position : ''
    if (groupName === 'practiceSquad' || groupName === 'injuredReserveOrOut') continue
    for (const item of group?.items || []) {
      if (item?.position?.abbreviation !== 'QB' || !item.displayName) continue
      qbs.push({ name: item.displayName, id: item.id != null ? String(item.id) : '' })
    }
  }
  return { abbr: String(abbr).toUpperCase(), qbs }
}

export function parseDepthQbs(payload) {
  const abbr = String(payload?.team?.abbreviation || '').toUpperCase()
  let qbs = []
  for (const chart of payload?.depthchart || []) {
    const pos = chart?.positions?.qb || chart?.positions?.QB
    const athletes = pos?.athletes || []
    if (!athletes.length) continue
    qbs = athletes.map(athlete => ({
      name: athlete.displayName || '',
      id: athleteId(athlete),
    })).filter(qb => qb.name)
    if (qbs.length) break
  }
  return { abbr, qbs }
}

export function parseDepthOut(payload) {
  const abbr = payload?.team?.abbreviation || ''
  const rows = []
  for (const chart of payload?.depthchart || []) {
    for (const pos of Object.values(chart?.positions || {})) {
      for (const athlete of pos?.athletes || []) {
        for (const injury of freshInjuries(athlete?.injuries)) {
          const status = injury?.status || injury?.type?.description || ''
          if (!ruledOut(status)) continue
          const row = playerRow(athlete, abbr, status, injury.date || payload.timestamp)
          if (row) rows.push(row)
        }
      }
    }
  }
  return rows
}

export function easternDay(value) {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const get = type => parts.find(part => part.type === type)?.value || ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

export function easternWeekday(value) {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
  }).formatToParts(date)
  return parts.find(part => part.type === 'weekday')?.value || ''
}

// A scoreboard with an events array is the authority: any kickoff dated today
// in Eastern time is a game day. Thu/Sun/Mon is only the fallback when that
// scoreboard is missing, so an off-week Sunday does not shorten the cache.
export function isScoreboardGameDay(scoreboard, now = new Date()) {
  if (scoreboard && Array.isArray(scoreboard.events)) {
    const today = easternDay(now)
    return Boolean(today) && scoreboard.events.some(event => easternDay(event?.date) === today)
  }
  return GAME_DAY_WEEKDAYS.has(easternWeekday(now))
}

export function cacheControlFor(scoreboard, now = new Date()) {
  return isScoreboardGameDay(scoreboard, now) ? GAME_DAY_CACHE_CONTROL : CACHE_CONTROL
}

export function cacheHeaderFor(payload, now = new Date()) {
  if (payload && typeof payload.gameDay === 'boolean') {
    return payload.gameDay ? GAME_DAY_CACHE_CONTROL : CACHE_CONTROL
  }
  return cacheControlFor(null, now)
}

export function eventsForInactives(scoreboard, now = new Date()) {
  const today = easternDay(now)
  return (scoreboard?.events || []).flatMap(event => {
    const state = event?.competitions?.[0]?.status?.type?.state || event?.status?.type?.state || ''
    if (state !== 'in' && easternDay(event?.date) !== today) return []
    if (!event?.id) return []
    return [{ id: String(event.id), date: event.date || '', state }]
  })
}

function kickoffTime(event) {
  const kick = Date.parse(event?.date || '')
  return Number.isFinite(kick) ? kick : Number.POSITIVE_INFINITY
}

function hasKickedOff(event, nowMs) {
  if (event?.state === 'pre') return false
  if (event?.state === 'in' || event?.state === 'post') return true
  return kickoffTime(event) <= nowMs
}

// Inactives are posted before kickoff. Fetch those summaries first, earliest
// kickoff first, then games that have already started.
export function orderSummaryEvents(events, now = new Date()) {
  const parsed = now instanceof Date ? now.getTime() : Date.parse(now)
  const nowMs = Number.isFinite(parsed) ? parsed : Date.now()
  const waiting = []
  const kicked = []
  for (const event of events || []) {
    if (hasKickedOff(event, nowMs)) kicked.push(event)
    else waiting.push(event)
  }
  const byKick = (a, b) => kickoffTime(a) - kickoffTime(b) || String(a?.id || '').localeCompare(String(b?.id || ''))
  waiting.sort(byKick)
  kicked.sort(byKick)
  return [...waiting, ...kicked]
}

function listedOut(qb, players) {
  const name = norm(qb?.name)
  const id = qb?.id ? String(qb.id) : ''
  return (players || []).some(player => (id && player.id && String(player.id) === id) || (name && norm(player.name) === name))
}

export function chooseStarter(qbs, outPlayers) {
  const list = Array.isArray(qbs) ? qbs : []
  const expected = list[0] || null
  const starter = list.find(qb => !listedOut(qb, outPlayers)) || null
  const pack = qb => (qb?.name ? { name: qb.name, id: qb.id ? String(qb.id) : '' } : null)
  return { expected: pack(expected), starter: pack(starter) }
}

function prefer(next, prev) {
  if (!prev) return next
  const left = Date.parse(next?.asOf || '')
  const right = Date.parse(prev?.asOf || '')
  if (Number.isFinite(left) && Number.isFinite(right)) return left >= right ? next : prev
  if (Number.isFinite(left)) return next
  if (Number.isFinite(right)) return prev
  return next
}

function dedupe(players) {
  const byName = new Map()
  for (const player of players) {
    const key = norm(player.name)
    if (!key) continue
    byName.set(key, prefer(player, byName.get(key)))
  }
  return [...byName.values()]
    .map(({ name, id, position, status, asOf }) => ({ name, id: id || '', position: position || '', status, asOf: asOf || null }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

function remember(map, abbr, qbs) {
  if (!abbr || !qbs?.length) return
  for (const key of abbrKeys(abbr)) {
    if (!map.has(key) || !map.get(key).length) map.set(key, qbs)
  }
}

export function assembleStatus(sources = {}) {
  const input = sources || {}
  const injuries = input.injuries || null
  const scoreboard = input.scoreboard || null
  const depthCharts = input.depthCharts || []
  const rosters = input.rosters || []
  const summaries = input.summaries || []
  const gotSource = Boolean(injuries || scoreboard || depthCharts.length || rosters.length || summaries.length)
  if (!gotSource) return emptyStatus('ESPN injury feed is unavailable.')

  const buckets = new Map()
  const actives = new Map()
  const add = row => {
    if (!row?.team || !row.name) return
    for (const key of abbrKeys(row.team)) {
      const list = buckets.get(key) || []
      list.push(row)
      buckets.set(key, list)
    }
  }
  for (const row of parseInjuryReport(injuries)) add(row)
  for (const row of parseInjuryActive(injuries)) {
    for (const key of abbrKeys(row.team)) {
      const list = actives.get(key) || []
      list.push(row)
      actives.set(key, list)
    }
  }
  for (const roster of rosters) for (const row of parseRosterOut(roster)) add(row)
  for (const chart of depthCharts) for (const row of parseDepthOut(chart)) add(row)
  for (const summary of summaries) for (const row of parseSummaryOut(summary)) add(row)

  const qbs = new Map()
  for (const chart of depthCharts) {
    const parsed = parseDepthQbs(chart)
    remember(qbs, parsed.abbr, parsed.qbs)
  }
  for (const roster of rosters) {
    const parsed = parseRosterQbs(roster)
    remember(qbs, parsed.abbr, parsed.qbs)
  }

  const teams = {}
  for (const abbr of new Set([...buckets.keys(), ...qbs.keys(), ...actives.keys()])) {
    const out = dedupe(buckets.get(abbr) || [])
    const choice = chooseStarter(qbs.get(abbr) || [], out)
    teams[abbr] = { abbr, starter: choice.starter, expected: choice.expected, out, active: dedupe(actives.get(abbr) || []) }
  }
  if (!Object.keys(teams).length) {
    return { ...emptyStatus('ESPN returned no injury data.'), updatedAt: null }
  }
  return {
    ok: true,
    empty: false,
    stale: false,
    reason: '',
    updatedAt: input.fetchedAt || null,
    season: scoreboard?.season?.year ?? injuries?.season?.year ?? null,
    week: scoreboard?.week?.number ?? null,
    teams,
  }
}
