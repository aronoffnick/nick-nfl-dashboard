import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CACHE_CONTROL,
  assembleStatus,
  chooseStarter,
  emptyStatus,
  eventsForInactives,
  failSoft,
  parseInjuryReport,
  ruledOut,
} from '../api/statusCore.js'
import { createHandler } from '../api/status.js'
import { injuryFeedLabel, isGameDay } from '../src/props/statusFeed.js'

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

test('ruled-out statuses skip questionable and active', () => {
  assert.equal(ruledOut('Out'), true)
  assert.equal(ruledOut('Inactive'), true)
  assert.equal(ruledOut('Doubtful'), true)
  assert.equal(ruledOut('Injured Reserve'), true)
  assert.equal(ruledOut('IR'), true)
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
      return good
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
  assert.equal(second.body.stale, true)
  assert.equal(second.body.teams.CIN.out.some(row => row.name === 'Tee Higgins'), true)
  mode = 'empty'
  store.current = null
  const third = response()
  await handler({ method: 'GET' }, third)
  assert.equal(third.statusCode, 200)
  assert.equal(third.body.empty, true)
  assert.equal(third.body.ok, false)
})

test('the indicator uses Eastern time and game day follows the slate', () => {
  const label = injuryFeedLabel({ ok: true, empty: false, updatedAt: '2026-11-29T18:05:00.000Z' })
  assert.match(label, /^injury feed updated \d{1,2}:\d{2} (AM|PM) ET$/)
  assert.equal(injuryFeedLabel({ ok: false, empty: true, updatedAt: null }), 'injury feed unavailable')
  assert.equal(injuryFeedLabel(null), 'injury feed loading')
  assert.match(injuryFeedLabel({ ok: true, stale: true, updatedAt: '2026-11-29T18:05:00.000Z' }), /last good/)
  const slate = [{ date: '2026-11-29T18:00:00.000Z', started: false, final: null }]
  assert.equal(isGameDay(slate, new Date('2026-11-29T15:00:00.000Z')), true)
  assert.equal(isGameDay(slate, new Date('2026-11-28T15:00:00.000Z')), false)
  assert.equal(isGameDay([{ date: '2026-11-28T18:00:00.000Z', started: true, final: null }], new Date('2026-11-29T15:00:00.000Z')), true)
})
