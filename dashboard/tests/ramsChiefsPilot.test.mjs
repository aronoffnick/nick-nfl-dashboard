import test from 'node:test'
import assert from 'node:assert/strict'
import {
  isRamsChiefsMatchup,
  isRepeatableCeiling,
  legMatchesPilotFilters,
  legStatFamily,
  quantile,
  recentWeekRows,
  selectNotableBreakouts,
  selectNotableFlyers,
  selectView,
  buildPilotProfile,
} from '../src/props/ramsChiefsPilot.js'

test('Rams–Chiefs matchup accepts LA, LAR, and KC only as a pair', () => {
  assert.equal(isRamsChiefsMatchup('LAR', 'KC'), true)
  assert.equal(isRamsChiefsMatchup('KC', 'LA'), true)
  assert.equal(isRamsChiefsMatchup('la', 'kc'), true)
  assert.equal(isRamsChiefsMatchup('LAR', 'SEA'), false)
  assert.equal(isRamsChiefsMatchup('KC', 'BUF'), false)
  assert.equal(isRamsChiefsMatchup('SF', 'DAL'), false)
})

test('percentile band uses an inclusive rank', () => {
  const values = [10, 20, 30, 40, 50]
  assert.equal(quantile(values, 50), 30)
  assert.equal(quantile(values, 75), 40)
  assert.ok(Math.abs(quantile(values, 26) - 20.4) < 1e-9)
})

function signal(label, kind, breakout) {
  return { label, kind, tone: kind === 'down' ? 'down' : 'green', breakout, band: { breakoutAvg: 100 } }
}

test('notable breakouts keep only the green Repeatable Ceiling tag', () => {
  const profiles = [
    { id: 'a', name: 'Ceiling', team: 'LAR', position: 'WR', gamesPlayed: 11, yards: { signal: signal('REPEATABLE CEILING', 'repeatable', true), band: { breakoutAvg: 140 }, metric: 'recYds' }, tds: { signal: signal('STEADY ROLE', 'steady', false) } },
    { id: 'b', name: 'Elite', team: 'KC', position: 'RB', gamesPlayed: 11, yards: { signal: signal('ELITE FLOOR & CEILING', 'elite', true), band: { breakoutAvg: 90 }, metric: 'rushYds' }, tds: { signal: signal('STEADY ROLE', 'steady', false) } },
    { id: 'c', name: 'Shift', team: 'LAR', position: 'RB', gamesPlayed: 11, yards: { signal: signal('ROLE SHIFT ↑ LEAD BACK', 'up', true), band: { breakoutAvg: 160 }, metric: 'rushYds' }, tds: { signal: signal('REPEATABLE CEILING', 'repeatable', true), band: { breakoutAvg: 2.2 }, metric: 'td' } },
    { id: 'd', name: 'Other', team: 'SEA', position: 'WR', gamesPlayed: 11, yards: { signal: signal('REPEATABLE CEILING', 'repeatable', true) }, tds: { signal: signal('STEADY ROLE', 'steady', false) } },
  ]
  const rows = selectNotableBreakouts(profiles)
  assert.deepEqual(rows.map(row => row.profile.name), ['Ceiling', 'Shift'])
  assert.equal(rows[0].tabs, 'Projections')
  assert.equal(rows[1].tabs, 'Touchdowns')
  assert.equal(isRepeatableCeiling(profiles[1].yards.signal), false)
})

test('notable flyers cap at 3 and never pad', () => {
  const flyer = (name, team, rate) => ({ id: name, name, team, position: 'WR', rate, line: 90, title: 'Receiving yards' })
  const profile = (name, team, kind) => ({
    name,
    team,
    yards: { signal: { kind, breakout: kind !== 'steady' }, band: { breakoutAvg: name.length } },
    tds: { signal: { kind: 'steady' }, qualifies: false },
  })
  const empty = selectNotableFlyers({ flyers: [flyer('Only Flyer', 'LAR', 0.4)], profiles: [profile('Only Flyer', 'LAR', 'steady')], scorers: [] })
  assert.equal(empty.qualifying, 0)
  assert.equal(empty.shown.length, 0)
  const one = selectNotableFlyers({
    flyers: [flyer('Puka', 'LAR', 0.5), flyer('Sea', 'SEA', 0.9)],
    profiles: [profile('Puka', 'LAR', 'repeatable')],
    scorers: [],
  })
  assert.equal(one.qualifying, 1)
  assert.equal(one.shown.length, 1)
  assert.equal(one.shown[0].tabs, 'Projections')
  const many = selectNotableFlyers({
    flyers: ['A', 'B', 'C', 'D'].map((name, index) => flyer(name, 'KC', 0.4 + index / 10)),
    profiles: ['A', 'B', 'C', 'D'].map(name => profile(name, 'KC', 'elite')),
    scorers: [],
  })
  assert.equal(many.qualifying, 4)
  assert.equal(many.shown.length, 3)
})

test('parlay leg filters use the leg market and the matching signal', () => {
  const profile = {
    yards: { signal: { breakout: true, label: 'REPEATABLE CEILING' } },
    tds: { signal: { breakout: false, label: 'STEADY ROLE' } },
  }
  const rush = { player: 'Kyren Williams', team: 'LAR', market: 'Rush yds' }
  const rec = { player: 'Kyren Williams', team: 'LAR', market: 'Rec yds' }
  const receptions = { player: 'Kyren Williams', team: 'LAR', market: 'Receptions' }
  assert.equal(legStatFamily(rush), 'rushYds')
  assert.equal(legStatFamily(rec), 'recYds')
  assert.equal(legStatFamily(receptions), 'other')
  assert.equal(legMatchesPilotFilters(profile, rush, { status: 'all', stat: 'all' }), true)
  assert.equal(legMatchesPilotFilters(profile, rush, { status: 'all', stat: 'passYds' }), false)
  assert.equal(legMatchesPilotFilters(profile, rush, { status: 'breakout', stat: 'rushYds' }), true)
  assert.equal(legMatchesPilotFilters(profile, rush, { status: 'non', stat: 'all' }), false)
  assert.equal(legMatchesPilotFilters(profile, receptions, { status: 'all', stat: 'recYds' }), false)
  assert.equal(legMatchesPilotFilters(null, { player: 'Other', team: 'SEA', market: 'Pass yds' }, { status: 'breakout', stat: 'all' }), false)
})

test('a backup back is not labeled the lead back when the role sheet says RB2', () => {
  const games = [7, 8, 9, 10, 11, 12].map(week => ({
    id: `g${week}`,
    week,
    away: { id: 'kc', abbr: 'KC', playerBox: { players: [{ id: 'ej', position: 'RB', carries: week >= 10 ? 18 : 4 }] } },
    home: { id: 'opp', abbr: 'DEN' },
  }))
  const logs = [7, 8, 9, 10, 11, 12].map(week => ({
    gameId: `g${week}`,
    rushYds: week >= 10 ? 90 : 20,
    rushTD: 0,
    recTD: 0,
    carries: week >= 10 ? 18 : 4,
    rec: 1,
    recYds: 8,
    targets: 2,
  }))
  const profile = buildPilotProfile({
    id: 'ej',
    name: 'Emmett Johnson',
    position: 'RB',
    team: { id: 'kc', abbr: 'KC' },
    logs,
    stats: { rushYds: { projection: 29.3 }, rushTD: { projection: 0.3 }, recTD: { projection: 0.15 } },
  }, games)
  assert.equal(profile.yards.signal.label, 'ROLE SHIFT ↑ RB2')
  assert.equal(profile.yards.signal.label.includes('LEAD BACK'), false)
})

test('an injured-reserve player is left off notable breakouts', () => {
  const rows = selectNotableBreakouts([
    { id: 'da', name: 'Davis Allen', team: 'LAR', position: 'TE', availabilityState: 'out', gamesPlayed: 10, yards: { signal: signal('REPEATABLE CEILING', 'repeatable', true), band: { breakoutAvg: 40 }, metric: 'recYds' }, tds: { signal: signal('STEADY ROLE', 'steady', false) } },
  ])
  assert.equal(rows.length, 0)
})

test('weeks 7–12 mark a team bye separately from a player who did not play', () => {
  const games = [7, 9, 10, 11, 12].map(week => ({
    id: `g${week}`,
    week,
    away: { id: 'lar', abbr: 'LAR' },
    home: { id: 'opp', abbr: 'SEA' },
  }))
  const profile = buildPilotProfile({
    id: 'p',
    name: 'Back',
    position: 'RB',
    team: { id: 'lar', abbr: 'LAR' },
    logs: [
      { gameId: 'g7', rushYds: 40, rushTD: 0, recTD: 0, carries: 10, rec: 1, recYds: 5, targets: 2 },
      { gameId: 'g9', rushYds: 80, rushTD: 1, recTD: 0, carries: 18, rec: 2, recYds: 10, targets: 3 },
      { gameId: 'g12', rushYds: 120, rushTD: 1, recTD: 0, carries: 22, rec: 1, recYds: 8, targets: 2 },
    ],
    stats: { rushYds: { projection: 70 } },
  }, games)
  const rows = recentWeekRows(profile, games)
  assert.deepEqual(rows.map(row => row.label), [null, 'BYE', null, 'DNP', 'DNP', null])
  assert.equal(rows[0].log.rushYds, 40)
  const hidden = selectView(profile, { mode: 'yards', stat: 'passYds', status: 'all' })
  assert.equal(hidden.visible, false)
  const rush = selectView(profile, { mode: 'yards', stat: 'rushYds', status: 'all' })
  assert.equal(rush.visible, true)
  assert.equal(rush.metric, 'rushYds')
})
