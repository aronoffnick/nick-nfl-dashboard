import { timingSafeEqual } from 'node:crypto'

export const DISPATCH_EVENT = 'gameday-refresh'
export const RECENT_RUN_MS = 20 * 60 * 1000
// Vercel Hobby allows 100 deployments per rolling 24 hours for the whole
// account. A push to main counts only when it deploys. Game-day refreshes
// stop dispatching once DEPLOY_BUDGET deploying commits landed in the last
// 24 hours, which leaves room for merges and previews. The weekly rebuild
// may use up to WEEKLY_DEPLOY_CAP. Both can be lowered with env vars.
export const DEPLOY_BUDGET = 60
export const WEEKLY_DEPLOY_CAP = 85
const DAY_MS = 24 * 60 * 60 * 1000
const COMMITS_MAX_PAGES = 10
const PICKS_DATA_FILE = /^dashboard\/src\/data\/picks-[^/]+\.json$/

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }

// Same UTC hours as the weekly GitHub crons. Those instants are morning
// in both Eastern Standard Time and Eastern Daylight Time.
// A GitHub cron often arrives one or more hours after its minute. `grace` is
// how many extra UTC hours after the scheduled hour still count as that
// rebuild. Sunday's hour-11 grace stops before 13:00 UTC, which is 9:00 AM
// Eastern in the summer and has to stay a game-day tick.
const WEEKLY_UTC = [
  // Sunday 04:00 UTC is 11:00 PM Saturday EST and 12:00 AM Sunday EDT.
  // Both are before Sunday 1:00 AM Eastern.
  { day: 0, hour: 4, grace: 1 },
  { day: 0, hour: 11, grace: 1 },
  { day: 2, hour: 11, grace: 4 },
  { day: 4, hour: 11, grace: 5 },
  { day: 5, hour: 15, grace: 3 },
]

export function easternParts(date) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
  const parts = {}
  for (const part of fmt.formatToParts(date)) parts[part.type] = part.value
  let hour = Number(parts.hour)
  if (hour === 24) hour = 0
  return { day: WEEKDAYS[parts.weekday], hour, minute: Number(parts.minute) }
}

function plan(mode) {
  return { mode, season: '2026', week: '' }
}

export function refreshPlan(now) {
  const date = now instanceof Date ? now : new Date(now)
  if (Number.isNaN(date.getTime())) return null
  const utcDay = date.getUTCDay()
  const utcHour = date.getUTCHours()
  if (WEEKLY_UTC.some(slot => slot.day === utcDay && utcHour >= slot.hour && utcHour <= slot.hour + (slot.grace || 0))) return plan('weekly')

  const et = easternParts(date)
  const minute = et.hour * 60 + et.minute
  // Saturday 11:15 PM–11:59 PM Eastern rebuilds the week before Sunday 1:00 AM.
  // In summer that instant is Sunday 03:00 UTC, which is not the 04:00 UTC slot.
  if (et.day === 6 && minute >= 23 * 60 + 15) return plan('weekly')
  // Sunday 9:00 AM–11:59 PM Eastern, so Sunday Night Football gets refreshed.
  // The last tick is 11:53 PM.
  if (et.day === 0 && minute >= 9 * 60) return plan('gameday')
  // Saturday 11:00 AM–11:14 PM Eastern. Week 13 and later have Saturday games.
  if (et.day === 6 && minute >= 11 * 60) return plan('gameday')
  // Monday and Thursday from 12:15 PM Eastern through midnight. The old
  // windows were 1:15–1:45 and 4:15–4:45, then 6:00 PM. A cron scheduled for
  // 1:23 or 4:23 that GitHub delivered an hour late, and the 12:23 PM Eastern
  // standard-time copy of the 1:23 PM daylight tick, returned null and the
  // job exited before it wrote anything.
  if ((et.day === 1 || et.day === 4) && minute >= 12 * 60 + 15) return plan('gameday')
  return null
}

// Vercel fires at :23 and :53. Round to the nearest UTC half hour so two ticks
// a couple of seconds apart, and a late tick inside the 15-minute schedule
// jitter, share one slot. :23 lands on :30 and :53 lands on the next :00.
// An exact 15-minute mark rounds up.
export function refreshSlot(now) {
  const date = now instanceof Date ? now : new Date(now)
  const time = date.getTime()
  if (Number.isNaN(time)) return ''
  const rounded = new Date(time)
  const intoHour = rounded.getUTCMinutes() * 60 * 1000
    + rounded.getUTCSeconds() * 1000
    + rounded.getUTCMilliseconds()
  const half = 30 * 60 * 1000
  const halfIndex = intoHour < half ? 0 : 1
  const intoHalf = intoHour - halfIndex * half
  const slotMinute = (halfIndex + (intoHalf >= 15 * 60 * 1000 ? 1 : 0)) * 30
  rounded.setUTCMinutes(slotMinute, 0, 0)
  return rounded.toISOString()
}

export function authorizeCron(authorization, secret) {
  if (!secret || typeof authorization !== 'string' || !authorization) return false
  const expected = Buffer.from(`Bearer ${secret}`)
  const actual = Buffer.from(authorization)
  if (expected.length !== actual.length) return false
  return timingSafeEqual(expected, actual)
}

const ACTIVE_RUN_REASON = 'A refresh is queued or in progress.'
const RECENT_RUN_REASON = 'A refresh already started.'

function githubHeaders(token, { json = false } = {}) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'User-Agent': 'nick-nfl-dashboard',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(json ? { 'Content-Type': 'application/json' } : {}),
  }
}

function runsUrl(owner, repo, query) {
  return `https://api.github.com/repos/${owner}/${repo}/actions/workflows/gameday-refresh.yml/runs?${query}`
}

async function workflowRuns(fetchImpl, owner, repo, token, query) {
  try {
    const response = await fetchImpl(runsUrl(owner, repo, query), { headers: githubHeaders(token) })
    if (!response?.ok) return []
    const payload = await response.json()
    return Array.isArray(payload?.workflow_runs) ? payload.workflow_runs : []
  } catch {
    return []
  }
}

function isActive(run) {
  return run?.status === 'queued' || run?.status === 'in_progress'
}

// Ask GitHub for queued and in-progress runs, and also scan the recent list.
// Either one is enough to skip. A run that started in the last 20 minutes
// still skips after that, including when it has already finished.
export async function refreshSkipReason(fetchImpl, owner, repo, token, now) {
  const [queued, running, recent] = await Promise.all([
    workflowRuns(fetchImpl, owner, repo, token, 'status=queued&per_page=1'),
    workflowRuns(fetchImpl, owner, repo, token, 'status=in_progress&per_page=1'),
    workflowRuns(fetchImpl, owner, repo, token, 'per_page=5'),
  ])
  if (queued.length > 0 || running.length > 0 || recent.some(isActive)) return ACTIVE_RUN_REASON
  const cutoff = now.getTime() - RECENT_RUN_MS
  const started = recent.some(run => {
    const created = Date.parse(run?.created_at)
    return Number.isFinite(created) && created >= cutoff
  })
  return started ? RECENT_RUN_REASON : ''
}

function commitMessage(commit) {
  if (typeof commit?.commit?.message === 'string') return commit.commit.message
  if (typeof commit?.message === 'string') return commit.message
  return ''
}

function picksDataFile(file) {
  const path = typeof file === 'string' ? file : file?.filename
  return PICKS_DATA_FILE.test(String(path || ''))
}

// A main commit deploys unless Vercel will skip it. Pick-tracker syncs and
// any message containing [skip ci] do not deploy. Neither does a commit that
// only touches the picks JSON files. The commits list includes messages and
// not files, so the message rules are the cheap check. The file rule runs
// when the payload already has a files array.
export function commitDeploys(commit) {
  const message = commitMessage(commit)
  if (message.startsWith('Sync pick tracker results')) return false
  if (message.toLowerCase().includes('[skip ci]')) return false
  const files = commit?.files
  if (Array.isArray(files) && files.length > 0 && files.every(picksDataFile)) return false
  return true
}

function nextCommitsPage(response) {
  const link = response?.headers?.get?.('link') || ''
  const match = /<([^>]+)>;\s*rel="next"/.exec(String(link))
  return match ? match[1] : ''
}

// Deploying commits on main in the last 24 hours, or null when the commits
// API did not answer. Null fails open: runRefresh still dispatches, because
// a refresh that changes nothing makes no commit and a GitHub blip should
// not cancel the window. One list call returns 100 commits. A full page of
// pick-tracker syncs would hide older deploys, so a Link rel="next" is
// followed, up to COMMITS_MAX_PAGES. An error on any page, including a
// later one, returns null rather than a partial count.
export async function mainCommitsLastDay(fetchImpl, owner, repo, token, now) {
  const since = new Date(now.getTime() - DAY_MS).toISOString()
  let url = `https://api.github.com/repos/${owner}/${repo}/commits?sha=main&since=${encodeURIComponent(since)}&per_page=100`
  const seen = new Set()
  let deploying = 0
  try {
    while (url && !seen.has(url) && seen.size < COMMITS_MAX_PAGES) {
      seen.add(url)
      const response = await fetchImpl(url, { headers: githubHeaders(token) })
      if (!response?.ok) return null
      const payload = await response.json()
      if (!Array.isArray(payload)) return null
      for (const commit of payload) {
        if (commitDeploys(commit)) deploying += 1
      }
      url = nextCommitsPage(response)
    }
    return deploying
  } catch {
    return null
  }
}

export function deployBudget(mode, env = {}) {
  const read = (value, fallback) => {
    const number = Number(value)
    return Number.isInteger(number) && number > 0 && number < 100 ? number : fallback
  }
  return mode === 'weekly'
    ? read(env.WEEKLY_DEPLOY_CAP, WEEKLY_DEPLOY_CAP)
    : read(env.DEPLOY_BUDGET, DEPLOY_BUDGET)
}

export async function runRefresh({
  now = new Date(),
  env = process.env,
  fetch: fetchImpl = globalThis.fetch,
  authorization = '',
} = {}) {
  if (!authorizeCron(authorization, env.CRON_SECRET || '')) {
    return { status: 401, body: { ok: false, dispatched: false, reason: 'CRON_SECRET does not match.' } }
  }
  const date = now instanceof Date ? now : new Date(now)
  const next = refreshPlan(date)
  if (!next) {
    return { status: 200, body: { ok: true, dispatched: false, reason: 'Outside the refresh window.' } }
  }
  const token = env.GAMEDAY_DISPATCH_TOKEN || env.PICKS_GITHUB_TOKEN || ''
  if (!token) {
    return {
      status: 200,
      body: {
        ok: false,
        dispatched: false,
        mode: next.mode,
        reason: 'Set GAMEDAY_DISPATCH_TOKEN or PICKS_GITHUB_TOKEN. Repository dispatch needs Contents read and write on this repo.',
      },
    }
  }
  const owner = env.PICKS_GITHUB_OWNER || 'aronoffnick'
  const repo = env.PICKS_GITHUB_REPO || 'nick-nfl-dashboard'
  const payload = { ...next, slot: refreshSlot(date) }
  const reason = await refreshSkipReason(fetchImpl, owner, repo, token, date)
  if (reason) {
    return { status: 200, body: { ok: true, dispatched: false, mode: next.mode, slot: payload.slot, reason } }
  }
  const budget = deployBudget(next.mode, env)
  const used = await mainCommitsLastDay(fetchImpl, owner, repo, token, date)
  // Fail open. mainCommitsLastDay returns null when the commits API errors
  // (non-OK status, a body that is not a list, or a thrown request), and a
  // null count still dispatches.
  if (used != null && used >= budget) {
    return {
      status: 200,
      body: {
        ok: true,
        dispatched: false,
        mode: next.mode,
        slot: payload.slot,
        reason: `Deploy budget reached: ${used} deploying commits on main in 24 hours (limit ${budget}).`,
      },
    }
  }
  const response = await fetchImpl(`https://api.github.com/repos/${owner}/${repo}/dispatches`, {
    method: 'POST',
    headers: githubHeaders(token, { json: true }),
    body: JSON.stringify({ event_type: DISPATCH_EVENT, client_payload: payload }),
  })
  if (response.status !== 204) {
    return {
      status: 502,
      body: { ok: false, dispatched: false, mode: next.mode, slot: payload.slot, reason: `GitHub dispatch responded ${response.status}.` },
    }
  }
  return { status: 200, body: { ok: true, dispatched: true, mode: next.mode, slot: payload.slot } }
}
