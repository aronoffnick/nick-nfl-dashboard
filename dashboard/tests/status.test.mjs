import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CACHE_CONTROL,
  ERROR_CACHE_CONTROL,
  GAME_DAY_CACHE_CONTROL,
  assembleStatus,
  cacheControlFor,
  cacheHeaderFor,
  chooseStarter,
  emptyStatus,
  eventsForInactives,
  failSoft,
  isScoreboardGameDay,
  nextSlateWeek,
  orderSummaryEvents,
  parseInjuryReport,
  parseRosterOut,
  ruledOut,
} from '../api/statusCore.js'
import { createHandler, loadEspn } from '../api/status.js'
import { injuryFeedLabel, isGameDay, STATUS_POLL_LIVE_MS, STATUS_POLL_MS, statusPollMs } from '../src/props/statusFeed.js'

const injuries = {
  season: { year: 2026 },
  injuries: [
    {
      id: '4',
      displayName: 'Cincinnati Bengals',
      injuries: [
        {
          status: 'Out',
          date: '2026-11-28T16:39Z',
          athlete: {
            displayName: 'Tee Higgins',
            position: { abbreviation: 'WR' },
            team: { abbreviation: 'CIN' },
            links: [{ href: 'https://www.espn.com/nfl/player/_/id/4241389/tee-higgins' }],
          },
        },
        {
          status: 'Questionable',
          date: '2026-11-29T12:00Z',
          athlete: {
            displayName: "Ja'Marr Chase",
            position: { abbreviation: 'WR' },
            team: { abbreviation: 'CIN' },
            links: [{ href: 'https://www.espn.com/nfl/player/_/id/4362628/jamarr-chase' }],
          },
        },
        {
          status: 'Doubtful',
          date: '2026-11-29T15:00Z',
          athlete: {
            displayName: 'Mike Gesicki',
            position: { abbreviation: 'TE' },
            team: { abbreviation: 'CIN' },
            links: [{ href: 'https://www.espn.com/nfl/player/_/id/3121023/mike-gesicki' }],
          },
        },
        {
          status: 'Active',
          date: '2026-11-29T12:00Z',
          athlete: {
            displayName: 'Joe Burrow',
            position: { abbreviation: 'QB' },
            team: { abbreviation: 'CIN' },
            links: [{ href: 'https://www.espn.com/nfl/player/_/id/3915511/joe-burrow' }],
          },
        },
      ],
    },
  ],
}

test('parseRosterOut keeps Day-To-Day and Questionable and still flags IR, Out, and Doubtful', () => {
  const rows = parseRosterOut({
    team: { abbreviation: 'MIN' },
    athletes: [
      { position: 'injuredReserveOrOut', items: [
        { id: '1', displayName: 'Jordan Addison', position: { abbreviation: 'WR' }, status: { name: 'Day-To-Day' }, injuries: [{ status: 'Questionable' }] },
        { id: '2', displayName: 'Pat Bryant', position: { abbreviation: 'WR' }, status: { name: 'Day-To-Day' }, injuries: [] },
        { id: '3', displayName: 'Tank Dell', position: { abbreviation: 'WR' }, status: { name: 'Day-To-Day' } },
        { id: '4', displayName: 'Davis Allen', position: { abbreviation: 'TE' }, status: { name: 'Day-To-Day' }, injuries: [{ status: 'Injured Reserve' }] },
        { id: '5', displayName: 'Blank Reserve', position: { abbreviation: 'RB' }, status: { name: '' } },
        { id: '6', displayName: 'Ruled Out', position: { abbreviation: 'RB' }, status: { name: 'Out' } },
        { id: '7', displayName: 'Season Doubt', position: { abbreviation: 'RB' }, status: { name: 'Doubtful' } },
      ] },
      { position: 'offense', items: [
        { id: '8', displayName: 'Active Starter', position: { abbreviation: 'QB' }, status: { name: 'Questionable' } },
      ] },
      { position: 'suspended', items: [
        { id: '9', displayName: 'Suspended Back', position: { abbreviation: 'RB' }, status: { name: '' } },
      ] },
    ],
  })
  const byName = Object.fromEntries(rows.map(row => [row.name, row.status]))
  assert.equal(byName['Jordan Addison'], undefined)
  assert.equal(byName['Pat Bryant'], undefined)
  assert.equal(byName['Tank Dell'], undefined)
  assert.equal(byName['Active Starter'], undefined)
  assert.equal(byName['Davis Allen'], 'Injured Reserve')
  const staleIr = parseRosterOut({
    team: { abbreviation: 'TB' },
    athletes: [
      { position: 'injuredReserveOrOut', items: [
        { id: 'gainwell', displayName: 'Kenny Gainwell', position: { abbreviation: 'RB' }, status: { name: 'Day-To-Day' }, injuries: [{ status: 'Injured Reserve', date: '2026-12-02T21:06Z' }] },
      ] },
    ],
  }, Date.parse('2026-12-20T04:25:00.000Z'))
  assert.equal(staleIr[0]?.status, 'Injured Reserve')
  assert.equal(byName['Blank Reserve'], 'Out')
  assert.equal(byName['Ruled Out'], 'Out')
  assert.equal(byName['Season Doubt'], 'Doubtful')
  assert.equal(byName['Suspended Back'], 'Suspended')
  assert.equal(ruledOut('Day-To-Day'), false)
  assert.equal(ruledOut('Questionable'), false)
})

test('a finished scoreboard advances to the next slate week', () => {
  const done = {
    season: { year: 2026 },
    week: { number: 12 },
    events: [{ competitions: [{ status: { type: { completed: true } } }] }],
  }
  assert.equal(nextSlateWeek(done), 13)
  assert.equal(nextSlateWeek({ week: { number: 12 }, events: [] }), null)
  assert.equal(nextSlateWeek({ week: { number: 13 }, events: [{ competitions: [{ status: { type: { completed: false } } }] }] }), null)
  assert.equal(nextSlateWeek({ week: { number: 18 }, events: [{ competitions: [{ status: { type: { completed: true } } }] }] }), null)
})

test('ruled-out statuses skip questionable and active', () => {
  assert.equal(ruledOut('Out'), true)
  assert.equal(ruledOut('Inactive'), true)
  assert.equal(ruledOut('Doubtful'), true)
  assert.equal(ruledOut('Injured Reserve'), true)
  assert.equal(ruledOut('IR'), true)
  assert.equal(ruledOut('Exempt'), true)
  assert.equal(ruledOut("Commissioner's Exempt List"), true)
  assert.equal(ruledOut('RESERVE-CEL'), true)
  assert.equal(ruledOut('SUSP'), true)
  assert.equal(ruledOut('Questionable'), false)
  assert.equal(ruledOut('Active'), false)
  assert.equal(ruledOut('Probable'), false)
  const names = parseInjuryReport(injuries).map(row => row.name).sort()
  assert.deepEqual(names, ['Mike Gesicki', 'Tee Higgins'])
  assert.equal(parseInjuryReport(injuries).find(row => row.name === 'Tee Higgins').id, '4241389')
})

test('assemble keeps the current starter, the expected starter, and game-day inactives', () => {
  const payload = assembleStatus({
    injuries,
    scoreboard: { season: { year: 2026 }, week: { number: 12 }, events: [] },
    depthCharts: [{
      team: { abbreviation: 'CIN', id: '4' },
      depthchart: [
        { name: 'Base', positions: { lde: { athletes: [] } } },
        { name: '3WR', positions: { qb: { athletes: [
          { displayName: 'Joe Burrow', id: '3915511' },
          { displayName: 'Joe Flacco', id: '11252' },
        ] } } },
      ],
    }],
    rosters: [{
      team: { abbreviation: 'PIT' },
      timestamp: '2026-11-29T12:00Z',
      athletes: [
        { position: 'offense', items: [{ id: '3115293', displayName: 'Aaron Rodgers', position: { abbreviation: 'QB' }, status: { name: 'Active' } }] },
        { position: 'injuredReserveOrOut', items: [{ id: '15818', displayName: 'Tyler Willis', position: { abbreviation: 'QB' }, status: { name: 'Injured Reserve' } }] },
      ],
    }],
    summaries: [{
      injuries: [{
        team: { abbreviation: 'CIN' },
        injuries: [{
          status: 'Questionable',
          date: '2026-11-29T18:00Z',
          details: { fantasyStatus: { description: 'INACTIVE' } },
          athlete: { id: '4241389', displayName: 'Tee Higgins', position: { abbreviation: 'WR' }, team: { abbreviation: 'CIN' } },
        }],
      }],
    }],
    fetchedAt: '2026-11-29T18:05:00.000Z',
  })
  assert.equal(payload.ok, true)
  assert.equal(payload.empty, false)
  assert.equal(payload.week, 12)
  assert.equal(payload.updatedAt, '2026-11-29T18:05:00.000Z')
  const tee = payload.teams.CIN.out.find(row => row.name === 'Tee Higgins')
  assert.equal(tee.status, 'Inactive')
  assert.equal(tee.asOf, '2026-11-29T18:00Z')
  assert.equal(payload.teams.CIN.out.some(row => row.name === "Ja'Marr Chase"), false)
  assert.equal(payload.teams.CIN.out.some(row => row.name === 'Mike Gesicki'), true)
  assert.equal(payload.teams.CIN.starter.name, 'Joe Burrow')
  assert.equal(payload.teams.CIN.starter.id, '3915511')
  assert.equal(payload.teams.CIN.expected.name, 'Joe Burrow')
  assert.equal(payload.teams.PIT.out[0].name, 'Tyler Willis')
  assert.equal(payload.teams.PIT.out[0].status, 'Injured Reserve')
  assert.equal(payload.teams.PIT.out[0].asOf, null)
  const hurt = chooseStarter(
    [{ name: 'Joe Burrow', id: '3915511' }, { name: 'Joe Flacco', id: '11252' }],
    [{ name: 'Joe Burrow', id: '3915511', status: 'Out' }],
  )
  assert.equal(hurt.expected.name, 'Joe Burrow')
  assert.equal(hurt.starter.name, 'Joe Flacco')
})

test('a dated injury-report row keeps its IR label over a later roster-group fetch', () => {
  const payload = assembleStatus({
    rosters: [{
      team: { abbreviation: 'PIT' },
      timestamp: '2026-11-29T18:30:00.000Z',
      athletes: [
        { position: 'injuredReserveOrOut', items: [{ id: '15818', displayName: 'Tyler Willis', position: { abbreviation: 'QB' }, status: { name: 'Active' } }] },
      ],
    }],
    summaries: [{
      injuries: [{
        team: { abbreviation: 'PIT' },
        injuries: [{
          status: 'Injured Reserve',
          date: '2026-11-27T15:00:00.000Z',
          athlete: { id: '15818', displayName: 'Tyler Willis', position: { abbreviation: 'QB' }, team: { abbreviation: 'PIT' } },
        }],
      }],
    }],
    fetchedAt: '2026-11-29T18:30:00.000Z',
  })
  const row = payload.teams.PIT.out.find(player => player.name === 'Tyler Willis')
  assert.equal(row.status, 'Injured Reserve')
  assert.equal(row.asOf, '2026-11-27T15:00:00.000Z')
  assert.equal(ruledOut(row.status), true)
})

test('a missing ESPN payload is an empty flagged feed, and the last good copy is reused', () => {
  const empty = assembleStatus({})
  assert.equal(empty.ok, false)
  assert.equal(empty.empty, true)
  assert.deepEqual(empty.teams, {})
  assert.match(empty.reason, /unavailable/i)
  const good = assembleStatus({ injuries, fetchedAt: '2026-11-29T18:05:00.000Z' })
  const again = failSoft(new Error('timeout'), good)
  assert.equal(again.stale, true)
  assert.equal(again.ok, true)
  assert.equal(again.teams.CIN.out.some(row => row.name === 'Tee Higgins'), true)
  assert.equal(failSoft(new Error('down'), null).empty, true)
  assert.equal(emptyStatus().updatedAt, null)
})

test('inactives are requested for today and for games already started', () => {
  const now = new Date('2026-11-29T18:00:00.000Z')
  const events = eventsForInactives({
    events: [
      { id: '1', date: '2026-11-29T18:00:00.000Z', competitions: [{ status: { type: { state: 'pre' } } }] },
      { id: '2', date: '2026-11-30T18:00:00.000Z', competitions: [{ status: { type: { state: 'pre' } } }] },
      { id: '3', date: '2026-11-26T17:30:00.000Z', competitions: [{ status: { type: { state: 'in' } } }] },
    ],
  }, now)
  assert.deepEqual(events.map(event => event.id), ['1', '3'])
})

test('the route answers 200 with a cache header and keeps the last good payload', async () => {
  const good = assembleStatus({ injuries, fetchedAt: '2026-11-29T18:05:00.000Z' })
  const store = { current: null }
  let mode = 'good'
  const handler = createHandler({
    load: async () => {
      if (mode === 'boom') throw new Error('espn down')
      if (mode === 'empty') return emptyStatus('espn down')
      return { ...good, gameDay: false }
    },
    store,
  })
  function response() {
    return {
      statusCode: 0,
      body: null,
      headers: {},
      setHeader(name, value) { this.headers[name] = value },
      status(code) { this.statusCode = code; return this },
      json(body) { this.body = body },
    }
  }
  const first = response()
  await handler({ method: 'GET' }, first)
  assert.equal(first.statusCode, 200)
  assert.equal(first.headers['Cache-Control'], CACHE_CONTROL)
  assert.match(CACHE_CONTROL, /s-maxage=300/)
  assert.match(CACHE_CONTROL, /stale-while-revalidate=600/)
  assert.equal(first.body.teams.CIN.starter, null)
  mode = 'boom'
  const second = response()
  await handler({ method: 'GET' }, second)
  assert.equal(second.statusCode, 200)
  assert.equal(second.statusCode, 200)
  assert.equal(second.headers['Cache-Control'], CACHE_CONTROL)
  assert.equal(second.body.stale, true)
  assert.equal(second.body.teams.CIN.out.some(row => row.name === 'Tee Higgins'), true)
  mode = 'empty'
  store.current = null
  const third = response()
  await handler({ method: 'GET' }, third)
  assert.equal(third.statusCode, 200)
  assert.equal(third.body.empty, true)
  assert.equal(third.body.ok, false)
  assert.equal(third.headers['Cache-Control'], ERROR_CACHE_CONTROL)
})

test('game-day cache follows the scoreboard, with Thu/Sun/Mon as the fallback', () => {
  const sunday = new Date('2026-11-29T18:00:00.000Z')
  const tuesday = new Date('2026-11-24T18:00:00.000Z')
  const monday = new Date('2026-11-30T15:00:00.000Z')
  const today = {
    events: [{ id: '1', date: '2026-11-29T18:00:00.000Z' }],
  }
  const anotherDay = {
    events: [{ id: '9', date: '2026-11-30T18:00:00.000Z' }],
  }
  assert.equal(isScoreboardGameDay(today, sunday), true)
  assert.equal(cacheControlFor(today, sunday), GAME_DAY_CACHE_CONTROL)
  assert.match(GAME_DAY_CACHE_CONTROL, /max-age=30/)
  assert.match(GAME_DAY_CACHE_CONTROL, /s-maxage=60/)
  assert.match(GAME_DAY_CACHE_CONTROL, /stale-while-revalidate=60/)
  assert.equal(isScoreboardGameDay(anotherDay, sunday), false)
  assert.equal(cacheControlFor(anotherDay, sunday), CACHE_CONTROL)
  assert.equal(isScoreboardGameDay({ events: [] }, sunday), false)
  assert.equal(isScoreboardGameDay(null, sunday), true)
  assert.equal(isScoreboardGameDay(null, new Date('2026-11-26T18:00:00.000Z')), true)
  assert.equal(isScoreboardGameDay(null, monday), true)
  assert.equal(cacheControlFor(null, tuesday), CACHE_CONTROL)
  assert.equal(cacheHeaderFor({ gameDay: true }, tuesday), GAME_DAY_CACHE_CONTROL)
  assert.equal(cacheHeaderFor({ gameDay: false }, sunday), CACHE_CONTROL)
  assert.equal(cacheHeaderFor({}, sunday), GAME_DAY_CACHE_CONTROL)
  assert.equal(cacheHeaderFor({}, tuesday), CACHE_CONTROL)
})

test('the route sends the short cache header when the payload is a game day', async () => {
  const good = { ...assembleStatus({ injuries, fetchedAt: '2026-11-29T18:05:00.000Z' }), gameDay: true }
  const handler = createHandler({
    load: async () => good,
    store: { current: null },
    now: () => new Date('2026-11-24T18:00:00.000Z'),
  })
  const res = {
    statusCode: 0,
    headers: {},
    setHeader(name, value) { this.headers[name] = value },
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body },
  }
  await handler({ method: 'GET' }, res)
  assert.equal(res.statusCode, 200)
  assert.equal(res.headers['Cache-Control'], GAME_DAY_CACHE_CONTROL)
  assert.equal(res.body.gameDay, true)
})

test('the status poll is 2 minutes near kickoff or in progress, otherwise 5', () => {
  const now = new Date('2026-11-29T18:00:00.000Z')
  const at = minutes => new Date(now.getTime() + minutes * 60 * 1000).toISOString()
  assert.equal(STATUS_POLL_MS, 5 * 60 * 1000)
  assert.equal(STATUS_POLL_LIVE_MS, 2 * 60 * 1000)
  assert.equal(statusPollMs([{ date: at(90), started: false, final: null }], now), STATUS_POLL_LIVE_MS)
  assert.equal(statusPollMs([{ date: at(120), started: false, final: null }], now), STATUS_POLL_LIVE_MS)
  assert.equal(statusPollMs([{ date: at(120 + 1 / 60), started: false, final: null }], now), STATUS_POLL_MS)
  assert.equal(statusPollMs([{ date: at(180), started: false, final: null }], now), STATUS_POLL_MS)
  assert.equal(statusPollMs([{ date: at(-30), started: true, final: null }], now), STATUS_POLL_LIVE_MS)
  assert.equal(statusPollMs([{ date: at(-30), started: true, final: { away: { points: 7 }, home: { points: 3 } } }], now), STATUS_POLL_MS)
  assert.equal(statusPollMs([
    { date: at(240), started: false, final: null },
    { date: at(30), started: false, final: null },
  ], now), STATUS_POLL_LIVE_MS)
  assert.equal(statusPollMs([], now), STATUS_POLL_MS)
})

test('unstarted summaries are ordered before live games, earliest kickoff first', () => {
  const now = new Date('2026-11-29T18:00:00.000Z')
  const ordered = orderSummaryEvents([
    { id: 'live', date: '2026-11-29T17:00:00.000Z', state: 'in' },
    { id: 'later', date: '2026-11-29T21:00:00.000Z', state: 'pre' },
    { id: 'final', date: '2026-11-29T16:00:00.000Z', state: 'post' },
    { id: 'early', date: '2026-11-29T18:30:00.000Z', state: 'pre' },
  ], now)
  assert.deepEqual(ordered.map(event => event.id), ['early', 'later', 'final', 'live'])
})

test('summary fetches start before roster calls and keep their own budget', { timeout: 2000 }, async () => {
  const now = new Date('2026-11-29T18:00:00.000Z')
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, opts) => {
    const target = String(url)
    calls.push(target)
    if (target.includes('/roster') || target.includes('/depthcharts')) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('roster fetch was not aborted')), 1000)
        const fail = () => {
          clearTimeout(timer)
          reject(new DOMException('The operation was aborted', 'AbortError'))
        }
        if (opts?.signal?.aborted) { fail(); return }
        opts?.signal?.addEventListener('abort', fail, { once: true })
      })
    }
    if (target.includes('summary?event=early')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          injuries: [{
            team: { abbreviation: 'CIN' },
            injuries: [{
              status: 'Active',
              date: '2026-11-29T18:10:00.000Z',
              details: { fantasyStatus: { description: 'Inactive' } },
              athlete: { id: '99', displayName: 'Early Inactive', position: { abbreviation: 'WR' }, team: { abbreviation: 'CIN' } },
            }],
          }],
        }),
      }
    }
    if (target.includes('/injuries')) {
      return { ok: true, status: 200, json: async () => ({ injuries: [{ id: '4', injuries: [] }] }) }
    }
    if (target.includes('/scoreboard')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          season: { year: 2026 },
          week: { number: 12 },
          events: [
            { id: 'later', date: '2026-11-29T21:00:00.000Z', competitions: [{ status: { type: { state: 'pre' } }, competitors: [] }] },
            { id: 'early', date: '2026-11-29T18:30:00.000Z', competitions: [{ status: { type: { state: 'pre' } }, competitors: [{ team: { id: '17' } }] }] },
            { id: 'live', date: '2026-11-29T17:00:00.000Z', competitions: [{ status: { type: { state: 'in' } }, competitors: [] }] },
          ],
        }),
      }
    }
    return { ok: true, status: 200, json: async () => ({}) }
  }
  try {
    const payload = await loadEspn(now, { totalBudgetMs: 300, summaryBudgetMs: 250, fetchTimeoutMs: 5000 })
    const summaryIds = calls.filter(url => url.includes('/summary')).map(url => url.split('event=')[1])
    const summaryAt = calls.findIndex(url => url.includes('/summary'))
    const rosterAt = calls.findIndex(url => url.includes('/roster') || url.includes('/depthcharts'))
    assert.deepEqual(summaryIds, ['early', 'later', 'live'])
    assert.ok(summaryAt !== -1 && rosterAt !== -1 && summaryAt < rosterAt)
    assert.equal(payload.gameDay, true)
    assert.equal(payload.teams.CIN.out.some(row => row.name === 'Early Inactive'), true)
  } finally {
    globalThis.fetch = original
  }
})

test('the indicator uses Eastern time and game day follows the slate', () => {
  const label = injuryFeedLabel({ ok: true, empty: false, updatedAt: '2026-11-29T18:05:00.000Z' })
  assert.equal(label, 'Injuries · ESPN · updated Nov 29, 2026, 1:05 PM ET')
  assert.equal(injuryFeedLabel({ ok: false, empty: true, updatedAt: null }), 'injury feed unavailable')
  assert.equal(injuryFeedLabel(null), 'injury feed loading')
  assert.equal(injuryFeedLabel({ ok: true, stale: true, updatedAt: '2026-11-29T18:05:00.000Z' }), 'Injuries · ESPN · updated Nov 29, 2026, 1:05 PM ET · last good')
  const slate = [{ date: '2026-11-29T18:00:00.000Z', started: false, final: null }]
  assert.equal(isGameDay(slate, new Date('2026-11-29T15:00:00.000Z')), true)
  assert.equal(isGameDay(slate, new Date('2026-11-28T15:00:00.000Z')), false)
  assert.equal(isGameDay([{ date: '2026-11-28T18:00:00.000Z', started: true, final: null }], new Date('2026-11-29T15:00:00.000Z')), true)
})

test('a stale roster Out does not override Day-To-Day, Active, or the practice squad', () => {
  // Pin now inside the 10-day freshness window. The Dec 9 Out is current on
  // Dec 12 and leftover once that window expires, which is what broke CI on Dec 20.
  const roster = {
    team: { abbreviation: 'NE' },
    athletes: [
      { position: 'injuredReserveOrOut', items: [
        { id: 'landry', displayName: 'Harold Landry III', position: { abbreviation: 'LB' }, status: { name: 'Day-To-Day' }, injuries: [{ status: 'Out', date: '2026-08-31T18:30Z' }] },
      ] },
      { position: 'offense', items: [
        { id: 'maye', displayName: 'Drake Maye', position: { abbreviation: 'QB' }, status: { name: 'Active' }, injuries: [{ status: 'Out', date: '2026-12-09T19:52Z' }] },
        { id: 'douglas', displayName: 'DeMario Douglas', position: { abbreviation: 'WR' }, status: { name: 'Active' }, injuries: [] },
      ] },
      { position: 'practiceSquad', items: [
        { id: 'briscoe', displayName: 'Michael Briscoe', position: { abbreviation: 'WR' }, status: { name: 'Practice Squad' }, injuries: [{ status: 'Out', date: '2026-10-28T23:37Z' }] },
      ] },
    ],
  }
  const current = Object.fromEntries(parseRosterOut(roster, Date.parse('2026-12-12T20:00:00.000Z')).map(row => [row.name, row.status]))
  assert.equal(current['Harold Landry III'], undefined)
  assert.equal(current['Michael Briscoe'], undefined)
  assert.equal(current['DeMario Douglas'], undefined)
  assert.equal(current['Drake Maye'], 'Out')
  const expired = Object.fromEntries(parseRosterOut(roster, Date.parse('2026-12-20T04:25:00.000Z')).map(row => [row.name, row.status]))
  assert.equal(expired['Drake Maye'], undefined)
})

test('an Active injury-report row is not an Out and is listed as active', () => {
  const payload = assembleStatus({
    injuries: {
      injuries: [{ displayName: 'Minnesota Vikings', injuries: [
        { status: 'Active', date: '2026-12-09T00:47Z', athlete: { displayName: 'Jordan Addison', team: { abbreviation: 'MIN' } } },
        { status: 'Out', date: '2026-12-09T19:52Z', athlete: { displayName: 'Drake Maye', team: { abbreviation: 'NE' } } },
      ] }],
    },
  })
  assert.equal(payload.teams.MIN.out.some(row => row.name === 'Jordan Addison'), false)
  assert.equal(payload.teams.MIN.active.some(row => row.name === 'Jordan Addison'), true)
  assert.equal(payload.teams.NE.out.some(row => row.name === 'Drake Maye'), true)
})
