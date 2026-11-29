import {
  CACHE_CONTROL,
  ERROR_CACHE_CONTROL,
  assembleStatus,
  emptyStatus,
  eventsForInactives,
  failSoft,
} from './statusCore.js'

const API = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl'
const INJURIES = `${API}/injuries`
const SCOREBOARD = `${API}/scoreboard?limit=100`

let lastGood = null

async function getJson(url, deadline) {
  if (Date.now() > deadline) throw new Error('deadline')
  const response = await fetch(url, {
    signal: AbortSignal.timeout(7000),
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

export async function loadEspn(now = new Date()) {
  // ESPN posts injuries and inactives on its own delay. A cold start after an
  // error has no memory of the last good payload; a warm instance and the CDN
  // cache cover the usual case.
  const deadline = Date.now() + 8000
  const [injuries, scoreboard] = await Promise.all([
    getJson(INJURIES, deadline).catch(() => null),
    getJson(SCOREBOARD, deadline).catch(() => null),
  ])
  if (!injuries && !scoreboard) throw new Error('espn')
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
  const depthCharts = []
  const rosters = []
  await mapPool(ids, 8, async id => {
    const [depth, roster] = await Promise.all([
      getJson(`${API}/teams/${id}/depthcharts`, deadline).catch(() => null),
      getJson(`${API}/teams/${id}/roster`, deadline).catch(() => null),
    ])
    if (depth) depthCharts.push(depth)
    if (roster) rosters.push(roster)
  })
  const summaries = []
  await mapPool(eventsForInactives(scoreboard, now), 6, async event => {
    const summary = await getJson(`${API}/summary?event=${event.id}`, deadline).catch(() => null)
    if (summary) summaries.push(summary)
  })
  return assembleStatus({
    injuries,
    scoreboard,
    depthCharts,
    rosters,
    summaries,
    fetchedAt: new Date().toISOString(),
  })
}

export function createHandler({ load = loadEspn, store = { current: lastGood } } = {}) {
  return async function handler(req, res) {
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
        res.setHeader('Cache-Control', body.stale ? CACHE_CONTROL : ERROR_CACHE_CONTROL)
        res.status(200).json(body)
        return
      }
      store.current = payload
      lastGood = payload
      res.setHeader('Cache-Control', CACHE_CONTROL)
      res.status(200).json(payload)
    } catch (error) {
      const body = failSoft(error, store.current || lastGood)
      res.setHeader('Cache-Control', body.stale ? CACHE_CONTROL : ERROR_CACHE_CONTROL)
      res.status(200).json(body)
    }
  }
}

const handler = createHandler()
export default handler
