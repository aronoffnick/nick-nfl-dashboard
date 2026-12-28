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

test('vercel keeps once-a-day crons, including the one before Sunday 1 AM eastern', () => {
  const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'))
  const schedules = Object.values(config.schedules)
  assert.equal(schedules.length, 8)
  for (const job of schedules) {
    assert.equal(job.path, '/api/cron/refresh')
    assert.equal((job.schedule.match(/\d/g) || []).length > 0, true)
    assert.equal(job.schedule.includes(','), false)
    assert.equal(job.schedule.includes('-'), false)
    assert.equal(job.timezone, undefined)
  }
  assert.equal(config.schedules['refresh-before-sunday'].schedule, '23 4 * * 0')
  assert.equal(config.schedules['refresh-weekly-fri'].schedule, '23 15 * * 5')
  assert.equal(config.schedules['refresh-sunday-morning'].schedule, '30 14 * * 0')
})

test('weekly hours stay on the utc morning slots in both seasons', () => {
  assert.equal(refreshPlan(new Date('2026-11-29T11:23:00Z')).mode, 'weekly')
  assert.equal(refreshPlan(new Date('2026-12-01T11:38:00Z')).mode, 'weekly')
  assert.equal(refreshPlan(new Date('2026-12-03T11:23:00Z')).mode, 'weekly')
  assert.equal(refreshPlan(new Date('2026-12-04T15:23:00Z')).mode, 'weekly')
  assert.equal(refreshPlan(new Date('2026-07-05T13:00:00Z')).mode, 'gameday')
  // Saturday 11:23 PM EST and Sunday 12:23 AM EDT are both before Sunday 1:00 AM.
  assert.equal(refreshPlan(new Date('2026-12-06T04:23:00Z')).mode, 'weekly')
  assert.equal(refreshPlan(new Date('2026-09-06T04:23:00Z')).mode, 'weekly')
  assert.equal(refreshPlan(new Date('2026-09-06T03:23:00Z')).mode, 'weekly')
})

test('monday and thursday night stay on eastern time', () => {
  assert.equal(refreshPlan(new Date('2026-12-01T04:00:00Z')).mode, 'gameday')
  assert.equal(refreshPlan(new Date('2026-11-27T04:00:00Z')).mode, 'gameday')
  assert.equal(refreshPlan(new Date('2026-12-01T16:00:00Z')), null)
  // Saturday Nov 28 1:00 PM EST is a weekend game-day tick. 10:00 AM EST is not.
  assert.equal(refreshPlan(new Date('2026-11-28T18:00:00Z')).mode, 'gameday')
  assert.equal(refreshPlan(new Date('2026-11-28T15:00:00Z')), null)
})

test('monday and thursday afternoon each have two eastern ticks', () => {
  // Mon Nov 30 2026 1:23 PM EST and 4:23 PM EST.
  assert.equal(refreshPlan(new Date('2026-11-30T18:23:00Z')).mode, 'gameday')
  assert.equal(refreshPlan(new Date('2026-11-30T21:23:00Z')).mode, 'gameday')
  assert.equal(refreshPlan(new Date('2026-11-30T18:53:00Z')).mode, 'gameday')
  assert.equal(refreshPlan(new Date('2026-11-30T21:53:00Z')).mode, 'gameday')
  // Thu Dec 3 1:23 PM EST and 4:23 PM EST. Monday 11:00 AM EST stays outside.
  assert.equal(refreshPlan(new Date('2026-12-03T18:23:00Z')).mode, 'gameday')
  assert.equal(refreshPlan(new Date('2026-12-03T21:23:00Z')).mode, 'gameday')
  assert.equal(refreshPlan(new Date('2026-12-03T18:53:00Z')).mode, 'gameday')
  // Thu Dec 10 12:23 PM EST is the standard-time copy of the 1:23 PM tick.
  assert.equal(refreshPlan(new Date('2026-12-10T17:23:00Z')).mode, 'gameday')
  // A Thursday 11:08 UTC weekly cron that arrives an hour late is still a rebuild.
  assert.equal(refreshPlan(new Date('2026-12-10T12:13:00Z')).mode, 'weekly')
  assert.equal(refreshPlan(new Date('2026-11-30T16:00:00Z')), null)
  // Mon Sep 14 2026 1:23 PM EDT and Thu Sep 17 2026 1:23 PM EDT.
  assert.equal(refreshPlan(new Date('2026-09-14T17:23:00Z')).mode, 'gameday')
  assert.equal(refreshPlan(new Date('2026-09-17T17:23:00Z')).mode, 'gameday')
  // Saturday Dec 5 1:23 PM EST and 4:23 PM EST are weekend game-day ticks.
  assert.equal(refreshPlan(new Date('2026-12-05T18:23:00Z')).mode, 'gameday')
  assert.equal(refreshPlan(new Date('2026-12-05T21:23:00Z')).mode, 'gameday')
  assert.equal(refreshPlan(new Date('2026-12-05T15:00:00Z')), null)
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
    now: new Date('2026-11-29T06:00:00Z'),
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

test('github workflow schedules the refresh and keeps both dispatch triggers', () => {
  const yml = readFileSync(new URL('../../.github/workflows/gameday-refresh.yml', import.meta.url), 'utf8')
  assert.match(yml, /^  schedule:/m)
  assert.match(yml, /cron: '23 3,4 \* \* 0'/)
  assert.match(yml, /cron: '23 17,18 \* \* 4'/)
  assert.match(yml, /cron: '23 16,21 \* \* 6'/)
  assert.match(yml, /refreshPlan/)
  assert.match(yml, /^  workflow_dispatch:/m)
  assert.match(yml, /^  repository_dispatch:/m)
  assert.match(yml, /types: \[gameday-refresh\]/)
  assert.equal(yml.includes('default: ""'), false)
  assert.match(yml, /default: "auto"/)
  assert.match(yml, /python pipeline\/refresh_slot\.py/)
  assert.match(yml, /node dashboard\/scripts\/merge-data-sync-picks\.mjs/)
  assert.equal(yml.includes('pipeline/state/odds_api_usage.json dashboard/src/data/picks-2026.json; do\n              if [ -f "$path" ]; then cp "$path" "$RUNNER_TEMP/sync/$path"; fi'), false)
  assert.match(yml, /pipeline\/state\/last_refresh_slot\.json/)
  assert.match(yml, /github\.event\.client_payload\.slot/)
  assert.match(yml, /steps\.slot\.outputs\.skip != 'true'/)
  assert.match(yml, /steps\.mode\.outputs\.skip != 'true'/)
  assert.match(yml, /cancel-in-progress: false/)
  const flyersStep = yml.split('- name: Build weekly Flyers')[1] || ''
  assert.match(yml, /python pipeline\/flyers_inputs\.py --season "\$SEASON" --week "\$WEEK"/)
  assert.match(yml, /node dashboard\/scripts\/build-flyers\.mjs --season "\$SEASON" --week "\$WEEK"/)
  assert.match(flyersStep, /python pipeline\/flyers_inputs\.py --season "\$SEASON" --auto/)
  assert.match(flyersStep, /node dashboard\/scripts\/build-flyers\.mjs --season "\$SEASON" --auto/)
  assert.equal(/mode == 'weekly'/.test(flyersStep.split('- name:')[0]), false)
  const archive = readFileSync(new URL('../../.github/workflows/bets-archive.yml', import.meta.url), 'utf8')
  assert.match(archive, /cron: '37 4 \* \* 0'/)
  assert.equal(archive.includes('7,22,37,52 0-5,12-23'), false)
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
  assert.match(full.body.reason, /Deploy budget reached: 60 deploying commits/)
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

function listedCommit(message, files) {
  const commit = { sha: message, commit: { message } }
  if (files) commit.files = files.map(filename => ({ filename }))
  return commit
}

function repeat(count, build) {
  return Array.from({ length: count }, (_, index) => build(index))
}

// commitsFor(url) returns { body, next }. next is a Link rel="next" URL.
async function budgetDispatch(commitsFor) {
  let dispatched = 0
  const fetchImpl = async (url, options) => {
    if (String(url).includes('/commits?')) {
      const { body, next } = commitsFor(String(url))
      return {
        ok: true,
        status: 200,
        json: async () => body,
        headers: {
          get: name => (String(name).toLowerCase() === 'link' && next ? `<${next}>; rel="next"` : null),
        },
      }
    }
    if (String(url).includes('/actions/workflows/')) return { ok: true, json: async () => ({ workflow_runs: [] }) }
    if (String(url).endsWith('/dispatches') && options?.method === 'POST') {
      dispatched += 1
      return { status: 204 }
    }
    throw new Error(`unexpected ${url}`)
  }
  const now = new Date('2026-11-29T23:53:00Z')
  const result = await runRefresh({
    now,
    env: { CRON_SECRET: SECRET, GAMEDAY_DISPATCH_TOKEN: TOKEN },
    fetch: fetchImpl,
    authorization: `Bearer ${SECRET}`,
  })
  return { result, dispatched }
}

test('pick-tracker syncs do not spend the deploy budget', async () => {
  const refresh = () => listedCommit("Refresh today's NFL games")
  const sync = index => listedCommit(index % 2
    ? 'Sync pick tracker results'
    : 'Sync pick tracker results\n\nGraded the Sunday props.')
  const allowed = await budgetDispatch(() => ({
    body: [...repeat(130, sync), ...repeat(5, refresh)],
  }))
  assert.equal(allowed.result.body.dispatched, true)
  assert.equal(allowed.dispatched, 1)

  const blocked = await budgetDispatch(() => ({
    body: repeat(61, refresh),
  }))
  assert.equal(blocked.result.body.dispatched, false)
  assert.match(blocked.result.body.reason, /Deploy budget reached: 61 deploying commits/)
  assert.equal(blocked.dispatched, 0)

  // 59 real deploys stay under the cap. Counting any of these would cross 60.
  const ignored = await budgetDispatch(() => ({
    body: [
      ...repeat(59, refresh),
      ...repeat(130, sync),
      ...repeat(10, index => listedCommit(index % 2 ? 'Save refresh state [skip ci]' : 'Notes [Skip CI]')),
      ...repeat(10, index => listedCommit('Write the pick tracker', [
        `dashboard/src/data/picks-${index % 2 ? 2025 : 2026}.json`,
      ])),
    ],
  }))
  assert.equal(ignored.result.body.dispatched, true)

  // A picks file plus board data still deploys, so the 60th one blocks.
  const mixed = await budgetDispatch(() => ({
    body: [
      ...repeat(59, refresh),
      listedCommit("Refresh today's NFL games", [
        'dashboard/src/data/picks-2026.json',
        'dashboard/src/data/parlays-wk12.json',
      ]),
    ],
  }))
  assert.equal(mixed.result.body.dispatched, false)
  assert.match(mixed.result.body.reason, /Deploy budget reached: 60 deploying commits/)

  const pageTwo = 'https://api.github.com/repos/aronoffnick/nick-nfl-dashboard/commits?sha=main&page=2'
  const pagedBlock = await budgetDispatch(url => (
    url.includes('page=2')
      ? { body: repeat(61, refresh) }
      : { body: repeat(100, sync), next: pageTwo }
  ))
  assert.equal(pagedBlock.result.body.dispatched, false)
  assert.match(pagedBlock.result.body.reason, /Deploy budget reached: 61 deploying commits/)

  const pagedAllow = await budgetDispatch(url => (
    url.includes('page=2')
      ? { body: [...repeat(30, sync), ...repeat(5, refresh)] }
      : { body: repeat(100, sync), next: pageTwo }
  ))
  assert.equal(pagedAllow.result.body.dispatched, true)
})

test('a commits API error still dispatches', async () => {
  const now = new Date('2026-11-29T23:53:00Z')
  const env = { CRON_SECRET: SECRET, GAMEDAY_DISPATCH_TOKEN: TOKEN }
  const fetchStatus = async (url, options) => {
    if (String(url).includes('/commits?')) return { ok: false, status: 502, json: async () => ({ message: 'unavailable' }) }
    if (String(url).includes('/actions/workflows/')) return { ok: true, json: async () => ({ workflow_runs: [] }) }
    if (String(url).endsWith('/dispatches') && options?.method === 'POST') return { status: 204 }
    throw new Error(`unexpected ${url}`)
  }
  const status = await runRefresh({ now, env, fetch: fetchStatus, authorization: `Bearer ${SECRET}` })
  assert.equal(status.body.dispatched, true)

  const fetchThrow = async (url, options) => {
    if (String(url).includes('/commits?')) throw new Error('github down')
    if (String(url).includes('/actions/workflows/')) return { ok: true, json: async () => ({ workflow_runs: [] }) }
    if (String(url).endsWith('/dispatches') && options?.method === 'POST') return { status: 204 }
    throw new Error(`unexpected ${url}`)
  }
  const thrown = await runRefresh({ now, env, fetch: fetchThrow, authorization: `Bearer ${SECRET}` })
  assert.equal(thrown.body.dispatched, true)
})
