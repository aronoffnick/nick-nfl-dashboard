import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { authorizeCron, refreshPlan, refreshSlot, runRefresh } from '../api/refreshCron.js'

const SECRET = 'test-cron-secret'
const TOKEN = 'test-dispatch-token'

test('sunday afternoon eastern is a game-day refresh', () => {
  assert.deepEqual(refreshPlan(new Date('2026-11-29T18:00:00Z')), { mode: 'gameday', season: '2026', week: '' })
  assert.deepEqual(refreshPlan(new Date('2026-11-29T18:30:00Z')), { mode: 'gameday', season: '2026', week: '' })
  assert.deepEqual(refreshPlan(new Date('2026-11-29T19:00:00Z')), { mode: 'gameday', season: '2026', week: '' })
  assert.equal(refreshPlan(new Date('2026-11-29T13:59:00Z')), null)
})

test('sunday night eastern stays a game-day refresh through 11:59 PM', () => {
  // 9:15 PM, 10:23 PM, 11:53 PM, and 11:59 PM EST on Sunday Nov 29.
  assert.equal(refreshPlan(new Date('2026-11-30T02:15:00Z')).mode, 'gameday')
  assert.equal(refreshPlan(new Date('2026-11-30T03:23:00Z')).mode, 'gameday')
  assert.equal(refreshPlan(new Date('2026-11-30T04:53:00Z')).mode, 'gameday')
  assert.equal(refreshPlan(new Date('2026-11-30T04:59:00Z')).mode, 'gameday')
  // EDT season: 11:53 PM Sunday is 03:53 UTC Monday.
  assert.equal(refreshPlan(new Date('2026-09-14T03:53:00Z')).mode, 'gameday')
  // Monday 12:30 AM EST is outside every window.
  assert.equal(refreshPlan(new Date('2026-11-30T05:30:00Z')), null)
})

test('vercel sunday schedule runs every half hour from 9 AM through 11 PM eastern', () => {
  const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'))
  const sunday = config.schedules['refresh-sunday']
  assert.equal(sunday.schedule, '23,53 9-23 * * 0')
  assert.equal(sunday.timezone, 'America/New_York')
  assert.equal(config.schedules['refresh-primetime'].schedule, '23,53 18-23 * * 1,4')
})

test('weekly hours stay on the utc morning slots in both seasons', () => {
  assert.equal(refreshPlan(new Date('2026-11-29T11:23:00Z')).mode, 'weekly')
  assert.equal(refreshPlan(new Date('2026-12-01T11:38:00Z')).mode, 'weekly')
  assert.equal(refreshPlan(new Date('2026-12-03T11:23:00Z')).mode, 'weekly')
  assert.equal(refreshPlan(new Date('2026-12-04T15:23:00Z')).mode, 'weekly')
  assert.equal(refreshPlan(new Date('2026-07-05T13:00:00Z')).mode, 'gameday')
})

test('monday and thursday night stay on eastern time', () => {
  assert.equal(refreshPlan(new Date('2026-12-01T04:00:00Z')).mode, 'gameday')
  assert.equal(refreshPlan(new Date('2026-11-27T04:00:00Z')).mode, 'gameday')
  assert.equal(refreshPlan(new Date('2026-12-01T16:00:00Z')), null)
  assert.equal(refreshPlan(new Date('2026-11-28T18:00:00Z')), null)
})

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

function githubFetch({ queued = [], running = [], recent = [], dispatchStatus = 204, recentStatus = 200 } = {}) {
  const calls = []
  const fetchImpl = async (url, options) => {
    const href = String(url)
    calls.push({ url: href, options })
    if (href.includes('status=queued')) return jsonResponse(200, { workflow_runs: queued })
    if (href.includes('status=in_progress')) return jsonResponse(200, { workflow_runs: running })
    if (href.includes('/runs')) {
      if (recentStatus !== 200) return jsonResponse(recentStatus, {})
      return jsonResponse(200, { workflow_runs: recent })
    }
    if (dispatchStatus !== 204) return jsonResponse(dispatchStatus, {})
    return { ok: true, status: 204, json: async () => ({}) }
  }
  return { calls, fetchImpl }
}

const env = { CRON_SECRET: SECRET, PICKS_GITHUB_TOKEN: TOKEN }
const INSIDE = new Date('2026-11-29T18:23:00Z')

test('a vercel tick rounds to one utc half-hour slot', () => {
  assert.equal(refreshSlot(new Date('2026-11-29T18:23:00.000Z')), '2026-11-29T18:30:00.000Z')
  assert.equal(refreshSlot(new Date('2026-11-29T18:23:01.000Z')), '2026-11-29T18:30:00.000Z')
  assert.equal(refreshSlot(new Date('2026-11-29T18:23:03.000Z')), '2026-11-29T18:30:00.000Z')
  assert.equal(refreshSlot(new Date('2026-11-29T18:38:00.000Z')), '2026-11-29T18:30:00.000Z')
  assert.equal(refreshSlot(new Date('2026-11-29T18:53:00.000Z')), '2026-11-29T19:00:00.000Z')
  assert.equal(refreshSlot(new Date('2026-11-29T19:08:00.000Z')), '2026-11-29T19:00:00.000Z')
  assert.equal(refreshSlot(new Date('2026-11-29T18:14:59.999Z')), '2026-11-29T18:00:00.000Z')
  assert.equal(refreshSlot(new Date('2026-11-29T18:15:00.000Z')), '2026-11-29T18:30:00.000Z')
  assert.equal(refreshSlot(new Date('2026-11-29T18:45:00.000Z')), '2026-11-29T19:00:00.000Z')
  assert.equal(refreshSlot(new Date('2026-11-29T23:53:00.000Z')), '2026-11-30T00:00:00.000Z')
  assert.equal(refreshSlot(new Date('invalid')), '')
})

test('the route dispatches only inside the window and skips a run that already started', async () => {
  const calls = []
  const fetchImpl = async (url, options) => {
    calls.push({ url, options })
    if (String(url).includes('/runs')) {
      return { ok: true, status: 200, json: async () => ({ workflow_runs: [] }) }
    }
    return { ok: true, status: 204, json: async () => ({}) }
  }
  const skipped = await runRefresh({
    now: new Date('2026-11-29T12:00:00Z'),
    env,
    fetch: fetchImpl,
    authorization: `Bearer ${SECRET}`,
  })
  assert.equal(skipped.body.dispatched, false)
  assert.equal(calls.length, 0)

  const sent = await runRefresh({
    now: new Date('2026-11-29T18:23:00Z'),
    env,
    fetch: fetchImpl,
    authorization: `Bearer ${SECRET}`,
  })
  assert.equal(sent.status, 200)
  assert.equal(sent.body.dispatched, true)
  assert.equal(sent.body.mode, 'gameday')
  assert.equal(sent.body.slot, '2026-11-29T18:30:00.000Z')
  const dispatch = calls.find(call => String(call.url).endsWith('/dispatches'))
  const dispatched = JSON.parse(dispatch.options.body)
  assert.equal(dispatched.event_type, 'gameday-refresh')
  assert.equal(dispatched.client_payload.slot, '2026-11-29T18:30:00.000Z')
  assert.equal(dispatched.client_payload.mode, 'gameday')
  assert.equal(dispatch.options.headers.Authorization, `Bearer ${TOKEN}`)
  assert.ok(calls.some(call => call.url.includes('status=queued')))
  assert.ok(calls.some(call => call.url.includes('status=in_progress')))

  calls.length = 0
  const fetchRecent = async (url) => {
    const href = String(url)
    if (href.includes('status=queued') || href.includes('status=in_progress')) {
      return { ok: true, status: 200, json: async () => ({ workflow_runs: [] }) }
    }
    if (href.includes('/runs')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ workflow_runs: [{ status: 'completed', created_at: '2026-11-29T18:10:00Z' }] }),
      }
    }
    throw new Error('should not dispatch')
  }
  const recent = await runRefresh({
    now: new Date('2026-11-29T18:23:00Z'),
    env,
    fetch: fetchRecent,
    authorization: `Bearer ${SECRET}`,
  })
  assert.equal(recent.body.reason, 'A refresh already started.')
  assert.equal(recent.body.dispatched, false)
})

test('a queued or in-progress run skips before the twenty-minute rule', async () => {
  const queued = githubFetch({
    queued: [{ status: 'queued', created_at: '2026-11-29T17:40:00Z' }],
  })
  const waiting = await runRefresh({ now: INSIDE, env, fetch: queued.fetchImpl, authorization: `Bearer ${SECRET}` })
  assert.equal(waiting.status, 200)
  assert.equal(waiting.body.dispatched, false)
  assert.equal(waiting.body.reason, 'A refresh is queued or in progress.')
  assert.equal(waiting.body.slot, '2026-11-29T18:30:00.000Z')
  assert.equal(queued.calls.some(call => call.url.endsWith('/dispatches')), false)

  const running = githubFetch({
    running: [{ status: 'in_progress', created_at: '2026-11-29T17:40:00Z' }],
  })
  const active = await runRefresh({ now: INSIDE, env, fetch: running.fetchImpl, authorization: `Bearer ${SECRET}` })
  assert.equal(active.body.reason, 'A refresh is queued or in progress.')
  assert.equal(running.calls.some(call => call.url.endsWith('/dispatches')), false)

  const listed = githubFetch({
    recent: [{ status: 'in_progress', created_at: '2026-11-29T17:40:00Z' }],
    recentStatus: 200,
  })
  const listedFetch = async (url, options) => {
    const href = String(url)
    if (href.includes('status=queued') || href.includes('status=in_progress')) {
      return jsonResponse(500, {})
    }
    return listed.fetchImpl(url, options)
  }
  const fromList = await runRefresh({ now: INSIDE, env, fetch: listedFetch, authorization: `Bearer ${SECRET}` })
  assert.equal(fromList.body.reason, 'A refresh is queued or in progress.')
  assert.equal(fromList.body.dispatched, false)

  const idle = githubFetch({
    recent: [{ status: 'completed', created_at: '2026-11-29T17:40:00Z' }],
  })
  const sent = await runRefresh({ now: INSIDE, env, fetch: idle.fetchImpl, authorization: `Bearer ${SECRET}` })
  assert.equal(sent.body.dispatched, true)
  assert.equal(JSON.parse(idle.calls.find(call => call.url.endsWith('/dispatches')).options.body).client_payload.slot, '2026-11-29T18:30:00.000Z')

  const later = githubFetch()
  const second = await runRefresh({
    now: new Date('2026-11-29T18:23:02Z'),
    env,
    fetch: later.fetchImpl,
    authorization: `Bearer ${SECRET}`,
  })
  assert.equal(second.body.slot, sent.body.slot)
})

test('a github lookup error still dispatches', async () => {
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(String(url))
    if (String(url).includes('/runs')) throw new Error('network down')
    return { ok: true, status: 204, json: async () => ({}) }
  }
  const sent = await runRefresh({ now: INSIDE, env, fetch: fetchImpl, authorization: `Bearer ${SECRET}` })
  assert.equal(sent.body.dispatched, true)
  assert.equal(sent.body.slot, '2026-11-29T18:30:00.000Z')
  assert.ok(calls.some(url => url.endsWith('/dispatches')))
})

test('a missing or wrong cron secret never calls github', async () => {
  let called = false
  const fetchImpl = async () => {
    called = true
    return { ok: true, status: 204, json: async () => ({}) }
  }
  const denied = await runRefresh({
    now: new Date('2026-11-29T18:23:00Z'),
    env: { CRON_SECRET: SECRET, PICKS_GITHUB_TOKEN: TOKEN },
    fetch: fetchImpl,
    authorization: 'Bearer wrong',
  })
  assert.equal(denied.status, 401)
  assert.equal(authorizeCron('', SECRET), false)
  assert.equal(called, false)
})

test('github workflow has no schedule and keeps both dispatch triggers', () => {
  const yml = readFileSync(new URL('../../.github/workflows/gameday-refresh.yml', import.meta.url), 'utf8')
  assert.equal(/^\s*schedule:/m.test(yml), false)
  assert.equal(/cron: "/.test(yml), false)
  assert.match(yml, /^  workflow_dispatch:/m)
  assert.match(yml, /^  repository_dispatch:/m)
  assert.match(yml, /types: \[gameday-refresh\]/)
  assert.equal(yml.includes('default: ""'), false)
  assert.match(yml, /default: "auto"/)
  assert.match(yml, /python pipeline\/refresh_slot\.py/)
  assert.match(yml, /pipeline\/state\/last_refresh_slot\.json/)
  assert.match(yml, /github\.event\.client_payload\.slot/)
  assert.match(yml, /steps\.slot\.outputs\.skip != 'true'/)
  assert.match(yml, /cancel-in-progress: false/)
})

test('game-day refreshes stop once main has used the deploy budget', async () => {
  const { deployBudget, DEPLOY_BUDGET, WEEKLY_DEPLOY_CAP } = await import('../api/refreshCron.js')
  const now = new Date('2026-11-29T23:53:00Z')
  let commitsUrl = ''
  let dispatched = 0
  const fetchWith = count => async (url, options) => {
    if (url.includes('/commits?')) {
      commitsUrl = url
      return { ok: true, json: async () => Array.from({ length: count }, (_, i) => ({ sha: String(i) })) }
    }
    if (url.includes('/actions/workflows/')) return { ok: true, json: async () => ({ workflow_runs: [] }) }
    if (url.endsWith('/dispatches') && options?.method === 'POST') { dispatched += 1; return { status: 204 } }
    throw new Error(`unexpected ${url}`)
  }
  const env = { CRON_SECRET: SECRET, GAMEDAY_DISPATCH_TOKEN: TOKEN }
  const full = await runRefresh({ now, env, fetch: fetchWith(DEPLOY_BUDGET), authorization: `Bearer ${SECRET}` })
  assert.equal(full.body.dispatched, false)
  assert.match(full.body.reason, /Deploy budget reached: 60 commits/)
  assert.match(commitsUrl, /sha=main&since=2026-11-28T23%3A53%3A00.000Z/)
  assert.equal(dispatched, 0)
  const room = await runRefresh({ now, env, fetch: fetchWith(DEPLOY_BUDGET - 1), authorization: `Bearer ${SECRET}` })
  assert.equal(room.body.dispatched, true)
  assert.equal(dispatched, 1)
  const lower = await runRefresh({ now, env: { ...env, DEPLOY_BUDGET: '40' }, fetch: fetchWith(45), authorization: `Bearer ${SECRET}` })
  assert.equal(lower.body.dispatched, false)
  assert.equal(deployBudget('weekly', {}), WEEKLY_DEPLOY_CAP)
  assert.equal(deployBudget('gameday', { DEPLOY_BUDGET: '500' }), DEPLOY_BUDGET)
})
