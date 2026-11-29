import { timingSafeEqual } from 'node:crypto'

export const DISPATCH_EVENT = 'gameday-refresh'
export const RECENT_RUN_MS = 20 * 60 * 1000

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
  // Sunday 9:00 AM–8:30 PM Eastern. 9:15 PM leaves room for a 15-minute
  // Hobby schedule jitter after the 8:53 PM tick.
  if (et.day === 0 && minute >= 9 * 60 && minute <= 21 * 60 + 15) return plan('gameday')
  // Monday and Thursday 6:00–11:30 PM Eastern. Through 11:59 PM covers jitter.
  if ((et.day === 1 || et.day === 4) && minute >= 18 * 60) return plan('gameday')
  return null
}

export function authorizeCron(authorization, secret) {
  if (!secret || typeof authorization !== 'string' || !authorization) return false
  const expected = Buffer.from(`Bearer ${secret}`)
  const actual = Buffer.from(authorization)
  if (expected.length !== actual.length) return false
  return timingSafeEqual(expected, actual)
}

async function recentRun(fetchImpl, owner, repo, token, now) {
  try {
    const response = await fetchImpl(
      `https://api.github.com/repos/${owner}/${repo}/actions/workflows/gameday-refresh.yml/runs?per_page=5`,
      {
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'User-Agent': 'nick-nfl-dashboard',
          'X-GitHub-Api-Version': '2022-11-28',
        },
      },
    )
    if (!response.ok) return false
    const payload = await response.json()
    const cutoff = now.getTime() - RECENT_RUN_MS
    return (payload.workflow_runs || []).some(run => Date.parse(run.created_at) >= cutoff)
  } catch {
    return false
  }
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
  if (await recentRun(fetchImpl, owner, repo, token, date)) {
    return { status: 200, body: { ok: true, dispatched: false, mode: next.mode, reason: 'A refresh already started.' } }
  }
  const response = await fetchImpl(`https://api.github.com/repos/${owner}/${repo}/dispatches`, {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'nick-nfl-dashboard',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: JSON.stringify({ event_type: DISPATCH_EVENT, client_payload: next }),
  })
  if (response.status !== 204) {
    return {
      status: 502,
      body: { ok: false, dispatched: false, mode: next.mode, reason: `GitHub dispatch responded ${response.status}.` },
    }
  }
  return { status: 200, body: { ok: true, dispatched: true, mode: next.mode } }
}
