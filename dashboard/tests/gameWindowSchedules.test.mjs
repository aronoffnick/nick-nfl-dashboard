import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const GAME_WINDOWS = {
  'refresh-thu-tnf': '0 23 * * 4',
  'refresh-sun-early': '0 16 * * 0',
  'refresh-sun-late': '0 19 * * 0',
  'refresh-sun-snf': '0 23 * * 0',
  'refresh-mon-mnf': '0 23 * * 1',
}

// Hobby schedules may run at most once per day. A single integer minute and
// hour, with no '*', ',', '-', or '/', is one fire on each matching day.
function oncePerDay(schedule) {
  const fields = String(schedule).trim().split(/\s+/)
  assert.equal(fields.length, 5, schedule)
  const [minute, hour] = fields
  assert.match(minute, /^\d+$/, schedule)
  assert.match(hour, /^\d+$/, schedule)
  assert.equal(minute.includes('*') || minute.includes(',') || minute.includes('-') || minute.includes('/'), false)
  assert.equal(hour.includes('*') || hour.includes(',') || hour.includes('-') || hour.includes('/'), false)
  assert.equal(Number(minute) <= 59, true, schedule)
  assert.equal(Number(hour) <= 23, true, schedule)
}

test('each vercel schedule refreshes once per day, including the game windows', () => {
  const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'))
  const schedules = config.schedules
  assert.equal(Object.keys(schedules).length > 0, true)
  for (const [name, job] of Object.entries(schedules)) {
    assert.equal(job.path, '/api/cron/refresh', name)
    assert.equal(job.requestMethod, 'GET', name)
    oncePerDay(job.schedule)
  }
  for (const [name, schedule] of Object.entries(GAME_WINDOWS)) {
    assert.ok(schedules[name], name)
    assert.equal(schedules[name].schedule, schedule)
    assert.equal(schedules[name].path, '/api/cron/refresh')
    assert.equal(schedules[name].requestMethod, 'GET')
  }
})
