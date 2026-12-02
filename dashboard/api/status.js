import {
  ERROR_CACHE_CONTROL,
  assembleStatus,
  cacheHeaderFor,
  emptyStatus,
  eventsForInactives,
  failSoft,
  isScoreboardGameDay,
  nextSlateWeek,
  orderSummaryEvents,
} from './statusCore.js'

const API = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl'
const INJURIES = `${API}/injuries`
const SCOREBOARD = `${API}/scoreboard?limit=100`
const TOTAL_BUDGET_MS = 8000
const SUMMARY_BUDGET_MS = 4500
const FETCH_TIMEOUT_MS = 7000

let lastGood = null

function requestSignal(deadline, timeoutMs) {
  const remaining = deadline - Date.now()
  if (remaining <= 0) return AbortSignal.abort()
  return AbortSignal.timeout(Math.min(timeoutMs, remaining))
}

async function getJson(url, deadline, timeoutMs) {
  if (Date.now() > deadline) throw new Error('deadline')
  const response = await fetch(url, {
    signal: requestSignal(deadline, timeoutMs),
    headers: { 'User-Agent': 'nick-nfl-dashboard', Accept: 'application/json' },
  })
  if (!response.ok) throw new Error(`ESPN ${response.status}`)
  return response.json()
}

async function mapPool(items, limit, fn) {
  const queue = [...items]
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift())
  })
  await Promise.all(workers)
}

export async function loadEspn(now = new Date(), options = {}) {
  // ESPN posts injuries and inactives on its own delay. A cold start after an
  // error has no memory of the last good payload; a warm instance and the CDN
  // cache cover the usual case. Summaries get their own slice of the same
  // 8 second budget and run with the roster calls, so a slow depth chart
  // cannot use up the time before inactives are read.
  const totalBudgetMs = options.totalBudgetMs ?? TOTAL_BUDGET_MS
  const summaryBudgetMs = options.summaryBudgetMs ?? SUMMARY_BUDGET_MS
  const fetchTimeoutMs = options.fetchTimeoutMs ?? FETCH_TIMEOUT_MS
  const totalDeadline = Date.now() + totalBudgetMs
  let [injuries, scoreboard] = await Promise.all([
    getJson(INJURIES, totalDeadline, fetchTimeoutMs).catch(() => null),
    getJson(SCOREBOARD, totalDeadline, fetchTimeoutMs).catch(() => null),
  ])
  if (!injuries && !scoreboard) throw new Error('espn')
  const upcoming = nextSlateWeek(scoreboard)
  if (upcoming && scoreboard?.season?.year) {
    const next = await getJson(
      `${API}/scoreboard?dates=${scoreboard.season.year}&seasontype=2&week=${upcoming}&limit=100`,
      totalDeadline,
      fetchTimeoutMs,
    ).catch(() => null)
    if (Number(next?.week?.number) === upcoming && next?.events?.length) scoreboard = next
  }
  const ids = []
  const seen = new Set()
  for (const team of injuries?.injuries || []) {
    if (team?.id && !seen.has(String(team.id))) {
      seen.add(String(team.id))
      ids.push(String(team.id))
    }
  }
  for (const event of scoreboard?.events || []) {
    for (const side of event?.competitions?.[0]?.competitors || []) {
      const id = side?.team?.id
      if (id && !seen.has(String(id))) {
        seen.add(String(id))
        ids.push(String(id))
      }
    }
  }
  const summaryDeadline = Math.min(totalDeadline, Date.now() + summaryBudgetMs)
  const depthCharts = []
  const rosters = []
  const summaries = []
  const events = orderSummaryEvents(eventsForInactives(scoreboard, now), now)
  await Promise.all([
    mapPool(events, 6, async event => {
      const summary = await getJson(`${API}/summary?event=${event.id}`, summaryDeadline, fetchTimeoutMs).catch(() => null)
      if (summary) summaries.push(summary)
    }),
    mapPool(ids, 8, async id => {
      const [depth, roster] = await Promise.all([
        getJson(`${API}/teams/${id}/depthcharts`, totalDeadline, fetchTimeoutMs).catch(() => null),
        getJson(`${API}/teams/${id}/roster`, totalDeadline, fetchTimeoutMs).catch(() => null),
      ])
      if (depth) depthCharts.push(depth)
      if (roster) rosters.push(roster)
    }),
  ])
  return {
    ...assembleStatus({
      injuries,
      scoreboard,
      depthCharts,
      rosters,
      summaries,
      fetchedAt: new Date().toISOString(),
    }),
    gameDay: isScoreboardGameDay(scoreboard, now),
  }
}

export function createHandler({ load = loadEspn, store = { current: lastGood }, now = () => new Date() } = {}) {
  return async function handler(req, res) {
    const clock = () => {
      const value = now()
      return value instanceof Date ? value : new Date(value)
    }
    try {
      if (req.method !== 'GET') {
        res.setHeader('Cache-Control', ERROR_CACHE_CONTROL)
        res.status(405).json({ ...emptyStatus('Use GET.'), reason: 'Use GET.' })
        return
      }
      const payload = await load()
      if (!payload || payload.empty || payload.ok === false) {
        const body = failSoft(new Error(payload?.reason || 'empty'), store.current)
        if (!body.empty) store.current = body
        res.setHeader('Cache-Control', body.stale ? cacheHeaderFor(body, clock()) : ERROR_CACHE_CONTROL)
        res.status(200).json(body)
        return
      }
      store.current = payload
      lastGood = payload
      res.setHeader('Cache-Control', cacheHeaderFor(payload, clock()))
      res.status(200).json(payload)
    } catch (error) {
      const body = failSoft(error, store.current || lastGood)
      res.setHeader('Cache-Control', body.stale ? cacheHeaderFor(body, clock()) : ERROR_CACHE_CONTROL)
      res.status(200).json(body)
    }
  }
}

const handler = createHandler()
export default handler
