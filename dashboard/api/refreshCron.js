import { timingSafeEqual } from 'node:crypto'

export const DISPATCH_EVENT = 'gameday-refresh'
export const RECENT_RUN_MS = 20 * 60 * 1000
// Vercel Hobby allows 100 deployments per rolling 24 hours for the whole
// account, and every push to main is one. Game-day refreshes stop
// dispatching once main has DEPLOY_BUDGET commits in the last 24 hours, which
// leaves room for merges and previews. The weekly rebuild may use up to
// WEEKLY_DEPLOY_CAP. Both can be lowered with env vars.
export const DEPLOY_BUDGET = 60
export const WEEKLY_DEPLOY_CAP = 85
const DAY_MS = 24 * 60 * 60 * 1000

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }

// Same UTC hours as the weekly GitHub crons. Those instants are morning
// in both Eastern Standard Time and Eastern Daylight Time.
const WEEKLY_UTC = [
  { day: 0, hour: 11 },
  { day: 2, hour: 11 },
  { day: 4, hour: 11 },
  { day: 5, hour: 15 },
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
  if (WEEKLY_UTC.some(slot => slot.day === utcDay && slot.hour === utcHour)) return plan('weekly')

  const et = easternParts(date)
  const minute = et.hour * 60 + et.minute
  // Sunday 9:00 AM–11:59 PM Eastern, so Sunday Night Football gets refreshed.
  // The last tick is 11:53 PM.
  if (et.day === 0 && minute >= 9 * 60) return plan('gameday')
  // Monday and Thursday 6:00–11:30 PM Eastern. Through 11:59 PM covers jitter.
  if ((et.day === 1 || et.day === 4) && minute >= 18 * 60) return plan('gameday')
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

// Commits on main in the last 24 hours, or null when GitHub did not answer.
// One page of 100 is enough: every budget is below 100.
export async function mainCommitsLastDay(fetchImpl, owner, repo, token, now) {
  const since = new Date(now.getTime() - DAY_MS).toISOString()
  try {
    const response = await fetchImpl(
      `https://api.github.com/repos/${owner}/${repo}/commits?sha=main&since=${encodeURIComponent(since)}&per_page=100`,
      { headers: githubHeaders(token) },
    )
    if (!response?.ok) return null
    const payload = await response.json()
    return Array.isArray(payload) ? payload.length : null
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
  // An unknown count still dispatches. A refresh with no data change makes no
  // commit, so it costs nothing.
  if (used != null && used >= budget) {
    return {
      status: 200,
      body: {
        ok: true,
        dispatched: false,
        mode: next.mode,
        slot: payload.slot,
        reason: `Deploy budget reached: ${used} commits on main in 24 hours (limit ${budget}).`,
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
