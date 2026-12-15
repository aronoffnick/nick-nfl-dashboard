import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import rbSheet from '../src/props/rb-starters-week13.json' with { type: 'json' }
import {
  NFL_TEAMS,
  canonTeam,
  isRepeatableCeiling,
  legMatchesPilotFilters,
  legStatFamily,
  legView,
  supportTone,
  profileForLeg,
  pilotWeeks,
  projectionCaption,
  quantile,
  notableBreakoutLabel,
  notableFlyerLabel,
  notablePropLabel,
  recentWeekRows,
  recentWeeksTitle,
  selectNotableBreakouts,
  selectNotableFlyers,
  selectView,
  buildPilotProfile,
  signalForTouchdownCard,
  touchdownFlagClass,
  touchdownFlagDetail,
  touchdownSignalsFromGames,
} from '../src/props/ramsChiefsPilot.js'

test('every club abbreviation resolves, including LA/LAR, WAS/WSH, and JAC/JAX', () => {
  assert.equal(NFL_TEAMS.length, 32)
  assert.equal(new Set(NFL_TEAMS).size, 32)
  for (const abbr of NFL_TEAMS) {
    assert.equal(canonTeam(abbr), abbr)
    assert.equal(canonTeam(` ${abbr.toLowerCase()} `), abbr)
  }
  assert.equal(canonTeam('LA'), 'LAR')
  assert.equal(canonTeam('lar'), 'LAR')
  assert.equal(canonTeam('WAS'), 'WSH')
  assert.equal(canonTeam('wsh'), 'WSH')
  assert.equal(canonTeam('JAC'), 'JAX')
  assert.equal(canonTeam('jax'), 'JAX')
  assert.equal(canonTeam(''), '')
  assert.equal(canonTeam(null), '')
  const lions = selectView({
    team: 'DET',
    position: 'WR',
    yards: { metric: 'recYds', signal: { breakout: true, label: 'REPEATABLE CEILING' }, qualifies: true },
    tds: { qualifies: false, signal: { breakout: false } },
  }, { mode: 'yards', stat: 'recYds', status: 'all' })
  assert.equal(lions.visible, true)
  const falcons = selectView({
    team: 'ATL',
    position: 'WR',
    yards: { metric: 'recYds', signal: { breakout: false } },
    tds: {},
  }, { mode: 'yards', stat: 'passYds' })
  assert.equal(falcons.visible, false)
  const sheet = profileForLeg(
    [{ name: 'Terry McLaurin', team: 'WSH', yards: { signal: { breakout: true } }, tds: { signal: { breakout: false } } }],
    { player: 'Terry McLaurin', team: 'WAS', market: 'Rec yds' },
  )
  assert.equal(sheet?.name, 'Terry McLaurin')
  const jags = profileForLeg(
    [{ name: 'Trevor Lawrence', team: 'JAX', yards: {}, tds: {} }],
    { player: 'Trevor Lawrence', team: 'JAC', market: 'Pass yds' },
  )
  assert.equal(jags?.name, 'Trevor Lawrence')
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
  assert.deepEqual(rows.map(row => row.profile.name), ['Ceiling', 'Shift', 'Other'])
  assert.equal(rows[0].tabs, 'Projections')
  assert.equal(rows[1].tabs, 'Touchdowns')
  assert.equal(rows[2].profile.team, 'SEA')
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
  const out = selectNotableFlyers({
    flyers: [flyer('Hurt Back', 'DET', 0.99), flyer('Healthy', 'ATL', 0.7)],
    profiles: [
      { name: 'Hurt Back', team: 'DET', availabilityState: 'out', yards: { signal: { kind: 'repeatable', breakout: true }, band: { breakoutAvg: 200 } }, tds: { signal: { kind: 'steady' }, qualifies: false } },
      { name: 'Healthy', team: 'ATL', yards: { signal: { kind: 'elite', breakout: true }, band: { breakoutAvg: 40 } }, tds: { signal: { kind: 'steady' }, qualifies: false } },
    ],
    scorers: [],
  })
  assert.equal(out.qualifying, 1)
  assert.equal(out.shown[0].flyer.name, 'Healthy')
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
  assert.equal(legStatFamily(receptions), 'rec')
  assert.equal(legView({ ...profile, receptions: { metric: 'rec', signal: { breakout: false } } }, receptions).metric, 'rec')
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
    away: { id: 'kc', abbr: 'KC', playerBox: { players: [{ id: 'jo', position: 'RB', carries: week >= 10 ? 18 : 4 }] } },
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
    id: 'jo',
    name: 'Jaydn Ott',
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

test('recent weeks follow the latest completed week and still separate a bye from a player who did not play', () => {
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
  const through12 = recentWeekRows(profile, games, 12)
  assert.deepEqual(through12.map(row => row.week), pilotWeeks(12))
  assert.deepEqual(through12.map(row => row.label), [null, 'BYE', null, 'DNP', 'DNP', null])
  assert.equal(through12[0].log.rushYds, 40)
  const through13 = recentWeekRows(profile, [
    ...games,
    { id: 'g13', week: 13, away: { id: 'lar', abbr: 'LAR' }, home: { id: 'opp', abbr: 'GB' } },
  ], 13)
  assert.deepEqual(through13.map(row => row.week), [8, 9, 10, 11, 12, 13])
  assert.equal(through13[0].label, 'BYE')
  assert.equal(through13.at(-1).label, 'DNP')
  assert.equal(recentWeeksTitle(through13.map(row => row.week)), 'Recent weeks 8–13')
  assert.equal(projectionCaption({ metric: 'recYds', projection: 82.2, week: 14 }), 'Week 14 projection')
  assert.equal(projectionCaption({ metric: 'recYds', projection: null, week: 14 }), 'Season avg · no adjusted projection')
  const hidden = selectView(profile, { mode: 'yards', stat: 'passYds', status: 'all' })
  assert.equal(hidden.visible, false)
  const rush = selectView(profile, { mode: 'yards', stat: 'rushYds', status: 'all' })
  assert.equal(rush.visible, true)
  assert.equal(rush.metric, 'rushYds')
})

function boxPlayer(name, position, row, id) {
  return {
    id,
    name,
    position,
    passYds: row.passYds ?? 0,
    passTD: position === 'QB' ? row.td : 0,
    passAtt: row.passAtt ?? (position === 'QB' ? 30 : 0),
    rushYds: row.rushYds ?? (position === 'RB' ? 40 : 0),
    rushTD: position === 'QB' ? 0 : row.td,
    carries: row.carries ?? (position === 'RB' ? 12 : 1),
    rec: row.rec ?? 3,
    recYds: row.recYds ?? 20,
    recTD: 0,
    targets: row.targets ?? (position === 'RB' ? 3 : 6),
  }
}

function slate(homeAbbr, homeId, rows) {
  const weeks = [...new Set(rows.flatMap(row => row.weeks.map(week => week.week)))].sort((a, b) => a - b)
  return weeks.map(week => ({
    id: `g${week}`,
    week,
    date: `2026-10-${String(week).padStart(2, '0')}`,
    away: { id: 'sea', abbr: 'SEA', playerBox: { players: [] } },
    home: {
      id: homeId,
      abbr: homeAbbr,
      playerBox: {
        players: rows.map(row => boxPlayer(row.name, row.position, row.weeks.find(item => item.week === week) || { td: 0 }, row.id)),
      },
    },
  }))
}

function yardsRoleLabel(name) {
  const row = rbSheet.find(item => item.name === name || item.sheetName === name)
  const depth = row?.depth || ''
  return /^RB\d/.test(depth) && depth !== 'RB1' ? `ROLE SHIFT ↑ ${depth}` : 'ROLE SHIFT ↑ LEAD BACK'
}

test('touchdown risk-scale cards take the touchdown signal and its flag color', () => {
  const games = slate('LA', 'lar', [
    {
      id: 'kyren',
      name: 'Kyren Williams',
      position: 'RB',
      weeks: [1, 2, 3, 4, 5, 6].map(week => ({ week, td: week <= 3 ? 1 : 2, carries: week <= 3 ? 8 : 18, rushYds: week <= 3 ? 30 : 90 })),
    },
    {
      id: 'blake',
      name: 'Blake Corum',
      position: 'RB',
      weeks: [1, 1, 1, 0, 0, 0].map((td, index) => ({ week: index + 1, td, carries: 10, rushYds: 40 })),
    },
    {
      id: 'puka',
      name: 'Puka Nacua',
      position: 'WR',
      weeks: [1, 1, 1, 1, 1, 1].map((td, index) => ({ week: index + 1, td, targets: 10, recYds: 80 })),
    },
    {
      id: 'adams',
      name: 'Davante Adams',
      position: 'WR',
      weeks: [0, 0, 0, 0, 1, 0].map((td, index) => ({ week: index + 1, td, targets: 7, recYds: 40 })),
    },
  ])
  const flags = touchdownSignalsFromGames(games, 'KC', 'LA')
  const explosion = signalForTouchdownCard(flags, { player: 'Kyren Williams', team: 'LAR', prop: 'Anytime TD' })
  const drought = signalForTouchdownCard(flags, { player: 'Blake Corum', team: 'LAR' })
  const floor = signalForTouchdownCard(flags, { player: 'Puka Nacua', team: 'LAR' })
  const steady = signalForTouchdownCard(flags, { player: 'Davante Adams', team: 'LAR' })
  assert.equal(explosion.label, 'ROLE SHIFT ↑ TD EXPLOSION')
  assert.equal(explosion.tone, 'up')
  assert.equal(touchdownFlagClass(explosion), 'pilot-flag pilot-flag-green')
  assert.equal(supportTone(explosion, 'under'), 'against')
  assert.match(touchdownFlagDetail(explosion), /Last 3/)
  assert.equal(drought.label, 'TD DROUGHT')
  assert.equal(drought.tone, 'down')
  assert.equal(touchdownFlagClass(drought), 'pilot-flag pilot-flag-amber')
  assert.equal(touchdownFlagClass(drought, 'under'), 'pilot-flag pilot-flag-green')
  assert.equal(supportTone(drought, 'under'), 'support')
  assert.equal(floor.label, 'ELITE TD FLOOR')
  assert.equal(floor.tone, 'green')
  assert.equal(touchdownFlagClass(floor), 'pilot-flag pilot-flag-green')
  assert.equal(steady.label, 'STEADY ROLE')
  assert.equal(steady.tone, 'steady')
  assert.equal(touchdownFlagClass(steady), 'pilot-flag pilot-flag-neutral')
  assert.equal(touchdownFlagDetail(steady), '')
  const yards = buildPilotProfile({
    id: 'kyren',
    name: 'Kyren Williams',
    position: 'RB',
    team: { id: 'lar', abbr: 'LAR' },
    logs: games.flatMap(game => game.home.playerBox.players.filter(player => player.name === 'Kyren Williams').map(player => ({ ...player, gameId: game.id }))),
  }, games)
  assert.equal(yards.yards.signal.label, yardsRoleLabel('Kyren Williams'))
  assert.notEqual(explosion.label, yards.yards.signal.label)
})

test('touchdown cards skip thin samples on every matchup', () => {
  const games = slate('KC', 'kc', [{
    id: 'short',
    name: 'Noah Gray',
    position: 'TE',
    weeks: [{ week: 10, td: 1 }, { week: 11, td: 0 }, { week: 12, td: 0 }],
  }])
  const bills = touchdownSignalsFromGames(games, 'KC', 'BUF')
  assert.equal(bills.size, 1)
  assert.equal(signalForTouchdownCard(bills, { player: 'Noah Gray', team: 'KC' }), null)
  assert.equal(signalForTouchdownCard(bills, { player: 'Noah Gray', team: 'BUF' }), null)
  assert.equal(touchdownSignalsFromGames(games, 'DET', 'ATL').size, 0)
  assert.equal(signalForTouchdownCard(null, { player: 'Noah Gray', team: 'KC' }), null)
  assert.equal(touchdownFlagClass(null), '')
  assert.equal(touchdownFlagClass({ tone: 'limited', label: 'LIMITED SAMPLE' }), '')
})

function anytimePicks(game) {
  const picks = []
  for (const side of game?.sides || []) {
    for (const row of side.rows || []) {
      for (const slot of ['confident', 'relativelySafe', 'upside']) {
        const value = row[slot]
        const list = Array.isArray(value) ? value : value ? [value] : []
        for (const pick of list) if (pick?.prop === 'Anytime TD') picks.push(pick)
      }
    }
  }
  return picks
}

function flaggedPicks(flags, picks) {
  return picks
    .map(pick => ({ player: pick.player, team: pick.team, signal: signalForTouchdownCard(flags, pick) }))
    .filter(row => row.signal)
}

test('week 13 touchdown cards resolve a saved-game flag for every matchup', () => {
  const history = JSON.parse(readFileSync(new URL('../src/data/history-2026.json', import.meta.url)))
  const board = JSON.parse(readFileSync(new URL('../src/data/td-riskscale-wk13.json', import.meta.url)))
  const expectFlags = (key, minimum) => {
    const [away, home] = key.split('@')
    const game = board.games.find(row => row.key === key)
    assert.ok(game, key)
    const flags = touchdownSignalsFromGames(history.games, away, home)
    const teams = new Set([...flags.keys()].map(item => item.split(':')[0]))
    assert.ok(teams.has(canonTeam(away)) && teams.has(canonTeam(home)), `${key} teams ${[...teams].join(',')}`)
    const flagged = flaggedPicks(flags, anytimePicks(game))
    assert.ok(flagged.length >= minimum, `expected ${key} anytime cards to carry a flag, got ${flagged.length}`)
    for (const row of flagged) {
      assert.notEqual(row.signal.kind, 'limited')
      assert.match(touchdownFlagClass(row.signal), /^pilot-flag pilot-flag-(green|amber|neutral)$/)
      assert.match(row.signal.label, /ROLE SHIFT|ELITE|REPEATABLE|TD DROUGHT|TD DIP|STEADY ROLE/)
    }
    return flagged
  }
  const chiefs = expectFlags('KC@LAR', 8)
  const tones = new Set(chiefs.map(row => row.signal.tone))
  // Week 14 finals shifted the six-week window. The role-shift-up cards are steady, and Kenneth Walker III is elite.
  assert.ok(tones.has('green') && tones.has('down') && tones.has('steady'))
  assert.equal(tones.has('up'), false)
  const labels = new Set(chiefs.map(row => row.signal.label))
  assert.ok([...labels].some(label => label.startsWith('ELITE') || label.startsWith('REPEATABLE')))
  assert.ok([...labels].some(label => label === 'TD DROUGHT' || label.startsWith('TD DIP') || label.startsWith('ROLE SHIFT ↓')))
  assert.equal(chiefs.find(row => row.player === 'Kenneth Walker III')?.signal?.label, 'ELITE MULTI-TD CEILING')
  assert.ok(chiefs.find(row => row.player === 'Kyren Williams')?.signal?.label)
  assert.ok(chiefs.find(row => row.player === 'Travis Kelce')?.signal?.label)
  expectFlags('DET@ATL', 4)
  expectFlags('HOU@PIT', 4)
  expectFlags('JAX@CHI', 4)
  expectFlags('WAS@TEN', 4)

  const kcBuf = touchdownSignalsFromGames(history.games, 'KC', 'BUF')
  const kcBufTeams = new Set([...kcBuf.keys()].map(item => item.split(':')[0]))
  assert.ok(kcBufTeams.has('KC') && kcBufTeams.has('BUF'))
  assert.equal(signalForTouchdownCard(kcBuf, { player: 'Sam LaPorta', team: 'DET' }), null)
  const shown = [...kcBuf.values()].filter(signal => signal?.label && signal.kind !== 'limited')
  assert.ok(shown.length > 0)
  for (const signal of shown) assert.match(signal.label, /ROLE SHIFT|ELITE|REPEATABLE|TD DROUGHT|TD DIP|STEADY ROLE/)

  const was = touchdownSignalsFromGames(history.games, 'WAS', 'TEN')
  const wsh = touchdownSignalsFromGames(history.games, 'WSH', 'TEN')
  assert.equal(was.size, wsh.size)
  assert.ok(was.size > 0)
  const jax = touchdownSignalsFromGames(history.games, 'JAX', 'CHI')
  const jac = touchdownSignalsFromGames(history.games, 'JAC', 'CHI')
  assert.equal(jax.size, jac.size)
  const la = touchdownSignalsFromGames(history.games, 'LA', 'KC')
  const lar = touchdownSignalsFromGames(history.games, 'LAR', 'KC')
  assert.equal(la.size, lar.size)
  assert.equal(la.size, touchdownSignalsFromGames(history.games, 'KC', 'LAR').size)
})

test('a bye week still resolves when the log uses a different team abbreviation', () => {
  const games = [{ id: 'g8', week: 8, away: { id: 'wsh', abbr: 'WSH' }, home: { id: 'nyg', abbr: 'NYG' } }]
  const profile = {
    team: 'WAS',
    teamId: null,
    position: 'WR',
    logs: [],
  }
  const rows = recentWeekRows(profile, games)
  assert.deepEqual(rows.map(row => row.week), pilotWeeks(8))
  assert.equal(rows.find(row => row.week === 8).label, 'DNP')
  assert.equal(rows.find(row => row.week === 7).label, 'BYE')
  const jags = recentWeekRows({ team: 'JAC', teamId: null, position: 'QB', logs: [] }, [
    { id: 'g9', week: 9, away: { id: 'jax', abbr: 'JAX' }, home: { id: 'chi', abbr: 'CHI' } },
  ])
  assert.deepEqual(jags.map(row => row.week), pilotWeeks(9))
  assert.equal(jags.find(row => row.week === 9).label, 'DNP')
})

test('the bundled history throughWeek sets the recent window instead of a fixed week list', () => {
  const history = JSON.parse(readFileSync(new URL('../src/data/history-2026.json', import.meta.url)))
  const weeks = pilotWeeks(history.throughWeek)
  assert.ok(history.throughWeek > 12)
  assert.equal(weeks.at(-1), history.throughWeek)
  assert.equal(weeks[0], history.throughWeek - 5)
  assert.equal(weeks.length, 6)
  assert.equal(recentWeeksTitle(weeks), `Recent weeks ${weeks[0]}\u2013${weeks.at(-1)}`)
  assert.equal(projectionCaption({ metric: 'recYds', projection: 82.2, week: history.throughWeek + 1 }), `Week ${history.throughWeek + 1} projection`)
})

test('a notable prop label is the player, the stored line, and the stat', () => {
  assert.equal(notablePropLabel('Rhamondre Stevenson', 100, 'Rush yards'), 'Rhamondre Stevenson 100+ rush yards')
  assert.equal(notablePropLabel('Jordan Addison', 100.5, 'Receiving yards'), 'Jordan Addison 100.5+ receiving yards')
  assert.equal(notablePropLabel('Justin Jefferson', 1, 'Touchdowns'), 'Justin Jefferson 1+ touchdowns')
  assert.equal(notablePropLabel('', 100, 'Rush yards'), '')
  assert.equal(notablePropLabel('Name', null, 'Rush yards'), '')
  assert.equal(notableFlyerLabel({ name: 'Rhamondre Stevenson', line: 100, title: 'Rush yards' }), 'Rhamondre Stevenson 100+ rush yards')
  assert.equal(notableFlyerLabel({ name: 'Rhamondre Stevenson', title: 'Rush yards' }), '')
  const ceiling = notableBreakoutLabel({
    profile: { name: 'Hunter Henry' },
    view: { metric: 'recYds', band: { topMin: 48.2 } },
  })
  assert.equal(ceiling, 'Hunter Henry 48+ receiving yards')
  const score = notableBreakoutLabel({
    profile: { name: 'Hunter Henry' },
    view: { metric: 'td', band: { topMin: 0.84 } },
  })
  assert.equal(score, 'Hunter Henry 0.8+ touchdowns')
  assert.equal(notableBreakoutLabel({ profile: { name: 'Hunter Henry' }, view: { metric: 'recYds', band: {} } }), '')
})
