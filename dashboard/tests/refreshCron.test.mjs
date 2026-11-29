import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { authorizeCron, refreshPlan, runRefresh } from '../api/refreshCron.js'

const SECRET = 'test-cron-secret'
const TOKEN = 'test-dispatch-token'

test('sunday afternoon eastern is a game-day refresh', () => {
  assert.deepEqual(refreshPlan(new Date('2026-11-29T18:00:00Z')), { mode: 'gameday', season: '2026', week: '' })
  assert.deepEqual(refreshPlan(new Date('2026-11-29T18:30:00Z')), { mode: 'gameday', season: '2026', week: '' })
  assert.deepEqual(refreshPlan(new Date('2026-11-29T19:00:00Z')), { mode: 'gameday', season: '2026', week: '' })
  assert.equal(refreshPlan(new Date('2026-11-29T13:59:00Z')), null)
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

test('the route dispatches only inside the window and skips a run that already started', async () => {
  const calls = []
  const fetchImpl = async (url, options) => {
    calls.push({ url, options })
    if (String(url).includes('/runs')) {
      return { ok: true, status: 200, json: async () => ({ workflow_runs: [] }) }
    }
    return { ok: true, status: 204, json: async () => ({}) }
  }
  const env = { CRON_SECRET: SECRET, PICKS_GITHUB_TOKEN: TOKEN }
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
  const dispatch = calls.find(call => String(call.url).endsWith('/dispatches'))
  assert.equal(JSON.parse(dispatch.options.body).event_type, 'gameday-refresh')
  assert.equal(dispatch.options.headers.Authorization, `Bearer ${TOKEN}`)

  calls.length = 0
  const fetchRecent = async (url) => {
    if (String(url).includes('/runs')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ workflow_runs: [{ created_at: '2026-11-29T18:10:00Z' }] }),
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

test('github crons stay off the top and bottom of the hour and the ui default is not empty', () => {
  const yml = readFileSync(new URL('../../.github/workflows/gameday-refresh.yml', import.meta.url), 'utf8')
  const crons = [...yml.matchAll(/cron: "([^"]+)"/g)].map(match => match[1])
  assert.deepEqual(crons.map(cron => cron.split(' ')[0]), [
    '8', '8', '8', '8', '8,38', '8,38', '8,38', '8,38',
  ])
  assert.match(yml, /"8 11 \* \* 2"\|"8 11 \* \* 4"\|"8 15 \* \* 5"\|"8 11 \* \* 0"/)
  assert.match(yml, /types: \[gameday-refresh\]/)
  assert.equal(yml.includes('default: ""'), false)
  assert.match(yml, /default: "auto"/)
})
