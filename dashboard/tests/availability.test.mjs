import assert from 'node:assert/strict'
import test from 'node:test'
import { applyOutToGame, availabilityBook, decorateProjection, dropOutLegs, dropOutPlayers, isOutPlayer, removedLabel, stripTouchdownGame, tagTouchdownGame } from '../src/props/availability.js'
import { picksFromTouchdownGame } from '../src/props/weekTouchdowns.js'
import { generatorPool } from '../src/props/betGenerator.js'
import { buildTdScorers } from '../src/props/tdScorers.js'

const status = {
  teams: {
    CIN: {
      abbr: 'CIN',
      starter: { name: 'Joe Flacco', id: '11252' },
      expected: { name: 'Joe Burrow', id: '3915511' },
      out: [
        { name: 'Tee Higgins', id: '4241389', position: 'WR', status: 'Out', asOf: '2026-11-29T18:00Z' },
        { name: 'Mike Gesicki', id: '3121023', position: 'TE', status: 'Doubtful', asOf: '2026-11-29T15:00Z' },
      ],
    },
    WAS: {
      abbr: 'WAS',
      out: [{ name: 'Terry McLaurin', id: '3121422', status: 'Inactive', asOf: '2026-11-29T17:00Z' }],
    },
  },
}

test('out and inactive legs drop, questionable and other teams stay', () => {
  const legs = [
    { id: 'a', kind: 'prop', player: 'Tee Higgins', team: 'CIN', p: 0.5 },
    { id: 'b', kind: 'prop', player: "Ja'Marr Chase", team: 'CIN', p: 0.6 },
    { id: 'c', kind: 'prop', player: 'Mike Gesicki', team: 'CIN', p: 0.4 },
    { id: 'd', kind: 'prop', player: 'Tee Higgins', team: 'LAR', p: 0.55 },
    { id: 'e', kind: 'ml', player: 'Bengals moneyline', team: 'CIN', p: 0.7 },
    { id: 'f', kind: 'prop', player: 'Terry McLaurin', team: 'WSH', p: 0.5 },
  ]
  const { legs: kept, removed } = dropOutLegs(legs, status)
  assert.deepEqual(kept.map(leg => leg.id), ['b', 'd', 'e'])
  assert.equal(isOutPlayer({ name: "Ja'Marr Chase", team: 'CIN' }, status), false)
  assert.equal(isOutPlayer({ name: 'Terry McLaurin', team: 'WAS' }, status), true)
  assert.equal(removedLabel(removed), 'removed: player out · Tee Higgins, Mike Gesicki, Terry McLaurin')
  assert.match(removedLabel(removed), /removed: player out/)
})

test('a parlay is repriced when a leg drops and hidden when one leg is left', () => {
  const game = {
    legs: [
      { id: 'a', kind: 'prop', player: 'Tee Higgins', team: 'CIN', p: 0.5, price: -110, priced: true },
      { id: 'b', kind: 'prop', player: "Ja'Marr Chase", team: 'CIN', p: 0.6, price: -110, priced: true },
      { id: 'c', kind: 'prop', player: 'Joe Burrow', team: 'CIN', p: 0.4, price: 120, priced: true },
    ],
    safe_overlap_cards: [
      { label: '3-LEG', legs: ['a', 'b', 'c'], combined: 0.12, payout: '+600' },
      { label: '2-LEG', legs: ['a', 'b'], combined: 0.3, payout: '+300' },
    ],
    parlays: {
      favorite: {
        legs: [
          { id: 'a', player: 'Tee Higgins', team: 'CIN', p: 0.5, price: -110 },
          { id: 'b', player: "Ja'Marr Chase", team: 'CIN', p: 0.6, price: -110 },
        ],
        combined: 0.3,
        payout: '+300',
      },
    },
  }
  const next = applyOutToGame(game, status)
  assert.deepEqual(next.game.legs.map(leg => leg.id), ['b', 'c'])
  assert.equal(next.game.safe_overlap_cards.length, 1)
  assert.deepEqual(next.game.safe_overlap_cards[0].legs, ['b', 'c'])
  assert.equal(next.game.safe_overlap_cards[0].combined, 0.24)
  assert.equal(next.game.safe_overlap_cards[0].payout, '+320')
  assert.equal(next.game.parlays.favorite.hidden, true)
  assert.equal(next.game.parlays.favorite.legs.length, 0)
  assert.match(removedLabel(next.removed), /Tee Higgins/)
})

test('touchdowns omit backup quarterbacks even on an older snapshot', () => {
  const board = stripTouchdownGame({
    sides: [{
      rows: [{
        position: 'QB',
        confident: { player: 'Caleb Williams', team: 'CHI', position: 'QB', role: 'QB1', prop: 'Anytime TD' },
        relativelySafe: { player: 'Case Keenum', team: 'CHI', position: 'QB', role: 'QB3', prop: 'Anytime TD' },
        upside: [
          { player: 'Case Keenum', team: 'CHI', position: 'QB', role: 'QB3', prop: '2+ TDs' },
          { player: 'Jameis Winston', team: 'NYG', position: 'QB', role: 'QB2', prop: 'Anytime TD' },
          { player: 'J.J. McCarthy', team: 'NYG', position: 'QB', role: 'QB1', prop: 'Anytime TD' },
        ],
      }],
    }],
  }, null)
  const row = board.game.sides[0].rows[0]
  assert.equal(row.confident.player, 'Caleb Williams')
  assert.equal(row.relativelySafe, null)
  assert.deepEqual(row.upside.map(pick => pick.player), ['J.J. McCarthy'])
  assert.equal(board.removed.length, 0)
})

test('touchdown picks and the bet generator omit an out player', () => {
  const board = stripTouchdownGame({
    sides: [{
      rows: [{
        position: 'WR',
        confident: { player: 'Tee Higgins', team: 'CIN', prop: 'Anytime TD', modelProb: 0.4 },
        relativelySafe: { player: "Ja'Marr Chase", team: 'CIN', prop: 'Anytime TD', modelProb: 0.3 },
        upside: [
          { player: 'Tee Higgins', team: 'CIN', prop: 'Anytime TD', modelProb: 0.2 },
          { player: 'Andrei Iosivas', team: 'CIN', prop: 'Anytime TD', modelProb: 0.1 },
        ],
      }],
    }],
  }, status)
  assert.equal(board.game.sides[0].rows[0].confident, null)
  assert.equal(board.game.sides[0].rows[0].relativelySafe.player, "Ja'Marr Chase")
  assert.deepEqual(board.game.sides[0].rows[0].upside.map(pick => pick.player), ['Andrei Iosivas'])
  const pool = generatorPool({
    legs: [
      { id: 'out', kind: 'prop', player: 'Tee Higgins', team: 'CIN', pos: 'WR', p: 0.8, priced: true, price: -120 },
      { id: 'in', kind: 'prop', player: "Ja'Marr Chase", team: 'CIN', pos: 'WR', p: 0.6, priced: true, price: -110 },
      { id: 'td', kind: 'td', player: 'Mike Gesicki', team: 'CIN', pos: 'TE', p: 0.3, priced: true, price: 150 },
    ],
  }, { teams: ['CIN'], includeTD: true, unavailable: status })
  assert.deepEqual(pool.legs.map(leg => leg.id), ['in'])
  assert.equal(pool.excluded.out, 2)
})

test('the bet generator touchdown pool never returns an out player', () => {
  const player = (id, name, position, rushTD, recTD, targets, carries) => ({
    id, name, position, rushTD, recTD, targets, carries, passYds: 0, passTD: 0, passAtt: 0, rushYds: 0, rec: 0, recYds: 0,
  })
  const side = (id, abbr, name, players) => ({ id, abbr, name, logo: null, playerBox: { players, available: ['passing', 'rushing', 'receiving'] } })
  const games = [1, 2, 3, 4].flatMap(n => ([
    { id: `d${n}`, date: `2026-09-0${n}T17:00:00Z`, away: side('def', 'DEF', 'Defense', []), home: side('opp', 'OPP', 'Opponents', [player(`${n}-te`, 'Some Tight', 'TE', 0, 1, 6, 0)]) },
    { id: `o${n}`, date: `2026-09-1${n}T17:00:00Z`, away: side('off', 'OFF', 'Offense', [
      player('star', 'Star Tight', 'TE', 0, 1, 8, 0),
      player('backup', 'Backup Tight', 'TE', 0, n === 4 ? 1 : 0, 3, 0),
    ]), home: side('other', 'OTH', 'Other', []) },
  ]))
  const matchup = {
    id: 'live', date: '2026-11-30T18:00:00Z', started: false, final: null,
    away: { id: 'off', abbr: 'OFF', name: 'Offense' },
    home: { id: 'def', abbr: 'DEF', name: 'Defense' },
  }
  const book = { matched: false, rbByName: new Map(), wrByName: new Map() }
  const open = buildTdScorers({ data: { games }, matchups: [matchup], halfLife: 3, book, prices: new Map() })
  assert.equal(open.some(leg => leg.playerName === 'Backup Tight'), true)
  const closed = buildTdScorers({
    data: { games }, matchups: [matchup], halfLife: 3, book, prices: new Map(),
    unavailable: { teams: { OFF: { out: [{ name: 'Backup Tight', id: 'backup', status: 'Out' }] } } },
  })
  assert.equal(closed.some(leg => leg.playerName === 'Backup Tight'), false)
  assert.equal(closed.some(leg => leg.playerName === 'Star Tight'), true)
  assert.ok(closed.removed.some(row => row.name === 'Backup Tight'))
})

test('the shared book merges the live feed, the ESPN roster, and the saved sheet', () => {
  const book = availabilityBook({
    status,
    roster: {
      chase: { id: '9', name: "Ja'Marr Chase", teamId: 'cin', status: 'Active', injury: 'Questionable (Ankle)' },
      hubbard: { id: '8', name: 'Sam Hubbard', teamId: 'cin', status: 'Injured Reserve', injury: '' },
    },
    teams: { cin: { id: 'cin', abbr: 'CIN', name: 'Cincinnati Bengals' } },
    sheets: [
      { name: 'Chase Brown', team: 'CIN', injury: '', out: true },
      { name: 'Josh Jacobs', team: 'GB', injury: 'Questionable (Finger)', out: false },
      { name: 'Kaleb Johnson', team: 'GB', injury: 'Doubtful (Knee)', out: false },
    ],
  })
  assert.equal(isOutPlayer({ name: 'Tee Higgins', team: 'CIN' }, book), true)
  assert.equal(isOutPlayer({ name: 'Mike Gesicki', team: 'CIN' }, book), true)
  assert.equal(isOutPlayer({ name: 'Sam Hubbard', team: 'CIN' }, book), true)
  assert.equal(isOutPlayer({ name: 'Chase Brown', team: 'CIN' }, book), true)
  assert.equal(isOutPlayer({ name: 'Kaleb Johnson', team: 'GB' }, book), true)
  assert.equal(isOutPlayer({ name: "Ja'Marr Chase", team: 'CIN' }, book), false)
  assert.equal(isOutPlayer({ name: 'Josh Jacobs', team: 'GB' }, book), false)
  assert.equal(isOutPlayer({ name: 'Chase Brown', team: 'CIN' }, status), false)
  const dropped = dropOutPlayers([
    { name: 'Chase Brown', team: 'CIN' },
    { name: 'Josh Jacobs', team: 'GB' },
    { name: "Ja'Marr Chase", team: 'CIN' },
  ], book)
  assert.deepEqual(dropped.players.map(player => player.name), ['Josh Jacobs', "Ja'Marr Chase"])
  assert.equal(removedLabel(dropped.removed), 'removed: player out · Chase Brown')
  const out = decorateProjection({ name: 'Chase Brown', team: { abbr: 'CIN' }, status: 'Active', stats: { rushYds: { projection: 80 }, recYds: { projection: 20 } } }, book)
  assert.equal(out.availabilityTag, 'OUT')
  assert.equal(out.unavailable, true)
  assert.equal(out.stats.rushYds.projection, 0)
  assert.equal(out.stats.recYds.projection, 0)
  const questionable = decorateProjection({ name: "Ja'Marr Chase", team: { abbr: 'CIN' }, id: '9', status: 'Active', stats: { recYds: { projection: 88 } } }, book)
  assert.equal(questionable.availabilityTag, 'Q')
  assert.equal(questionable.stats.recYds.projection, 88)
  assert.notEqual(questionable.unavailable, true)
  const fromRosterText = decorateProjection({ name: 'Only Roster', status: 'Out', injury: 'Hamstring', stats: { rec: { projection: 4 } } }, null)
  assert.equal(fromRosterText.availabilityTag, 'OUT')
  assert.equal(fromRosterText.stats.rec.projection, 0)
})

test('josh palmer drops by espn id and by alias, and two aliases drop nobody', () => {
  const byId = availabilityBook({
    status: { teams: { BUF: { abbr: 'BUF', out: [{ name: 'Joshua Palmer', id: '4242433', status: 'Injured Reserve' }] } } },
  })
  assert.equal(isOutPlayer({ name: 'Josh Palmer', team: 'BUF', id: '4242433' }, byId), true)
  assert.deepEqual(dropOutPlayers([{ n: 'Josh Palmer', t: 'BUF', e: '4242433' }], byId, { name: 'n', team: 't', id: 'e' }).players, [])
  assert.equal(dropOutLegs([{ player: 'Josh Palmer', team: 'BUF', espnId: '4242433' }], byId).legs.length, 0)
  const stripped = stripTouchdownGame({
    sides: [{ rows: [{ confident: { player: 'Josh Palmer', team: 'BUF', espnId: '4242433' }, relativelySafe: null, upside: [] }] }],
  }, byId)
  assert.equal(stripped.game.sides[0].rows[0].confident, null)

  const byAlias = availabilityBook({
    status: { teams: { BUF: { abbr: 'BUF', out: [{ name: 'Joshua Palmer', status: 'Injured Reserve' }] } } },
  })
  assert.equal(isOutPlayer({ name: 'Josh Palmer', team: 'BUF' }, byAlias), true)
  assert.deepEqual(dropOutPlayers([{ n: 'Josh Palmer', t: 'BUF' }], byAlias, { name: 'n', team: 't', id: 'e' }).players, [])
  assert.equal(dropOutLegs([{ player: 'Josh Palmer', team: 'BUF' }], byAlias).legs.length, 0)
  const aliasStrip = stripTouchdownGame({
    sides: [{ rows: [{ confident: { player: 'Josh Palmer', team: 'BUF' }, relativelySafe: null, upside: [] }] }],
  }, byAlias)
  assert.equal(aliasStrip.game.sides[0].rows[0].confident, null)

  const both = availabilityBook({
    status: { teams: { BUF: { abbr: 'BUF', out: [
      { name: 'Robert Smith', id: '1', status: 'Out' },
      { name: 'Bob Smith', id: '2', status: 'Out' },
    ] } } },
  })
  assert.equal(isOutPlayer({ name: 'Rob Smith', team: 'BUF' }, both), false)
  assert.equal(dropOutLegs([{ player: 'Rob Smith', team: 'BUF' }], both).legs.length, 1)
  const kept = stripTouchdownGame({
    sides: [{ rows: [{ confident: { player: 'Rob Smith', team: 'BUF' }, relativelySafe: null, upside: [] }] }],
  }, both)
  assert.equal(kept.game.sides[0].rows[0].confident.player, 'Rob Smith')
  assert.equal(dropOutPlayers([{ n: 'Rob Smith', t: 'BUF' }], both, { name: 'n', team: 't', id: 'e' }).players.length, 1)
})

test('rendered pick lists omit Out and Inactive players and keep an Active player', () => {
  const book = availabilityBook({
    status: {
      teams: {
        MIN: {
          abbr: 'MIN',
          out: [{ name: 'Jordan Addison', status: 'Out' }],
          active: [{ name: 'Jordan Addison', status: 'Active' }],
        },
        NE: {
          abbr: 'NE',
          out: [{ name: 'Drake Maye', status: 'Out' }, { name: 'Harold Landry III', status: 'Inactive' }],
          active: [{ name: 'DeMario Douglas', status: 'Active' }],
        },
      },
    },
    sheets: { rb: [{ name: 'DeMario Douglas', team: 'NE', injury: 'Questionable' }], usage: [] },
  })
  const game = {
    sides: [{
      offense: 'NE',
      rows: [{
        position: 'QB',
        confident: { player: 'Drake Maye', team: 'NE', position: 'QB', role: 'QB1', prop: 'Anytime TD', modelProb: 0.2 },
        relativelySafe: { player: 'Tommy DeVito', team: 'NE', position: 'QB', role: 'QB1', prop: 'Anytime TD', modelProb: 0.1 },
        upside: [{ player: 'Harold Landry III', team: 'NE', position: 'LB', prop: 'Anytime TD', modelProb: 0.05 }],
      }],
    }, {
      offense: 'MIN',
      rows: [{
        position: 'WR',
        confident: { player: 'Jordan Addison', team: 'MIN', prop: 'Anytime TD', modelProb: 0.3 },
        relativelySafe: { player: 'Justin Jefferson', team: 'MIN', prop: 'Anytime TD', modelProb: 0.4 },
        upside: [],
      }],
    }],
  }
  const stripped = stripTouchdownGame(game, book)
  const tagged = tagTouchdownGame(stripped.game, book)
  const rendered = picksFromTouchdownGame(tagged).map(pick => pick.player)
  for (const name of ['Drake Maye', 'Harold Landry III']) assert.equal(rendered.includes(name), false)
  for (const name of ['Tommy DeVito', 'Jordan Addison', 'Justin Jefferson']) assert.equal(rendered.includes(name), true)
  const addison = picksFromTouchdownGame(tagged).find(pick => pick.player === 'Jordan Addison')
  assert.equal(/questionable/i.test(addison.status || ''), false)
  const parlay = applyOutToGame({
    legs: [
      { id: 'maye', kind: 'prop', player: 'Drake Maye', team: 'NE', market: 'Pass yds' },
      { id: 'devito', kind: 'prop', player: 'Tommy DeVito', team: 'NE', market: 'Pass yds' },
      { id: 'landry', kind: 'prop', player: 'Harold Landry III', team: 'NE', market: 'Tackles' },
      { id: 'addison', kind: 'prop', player: 'Jordan Addison', team: 'MIN', market: 'Rec yds' },
      { id: 'doug', kind: 'prop', player: 'DeMario Douglas', team: 'NE', market: 'Rec yds' },
    ],
  }, book)
  assert.deepEqual(parlay.game.legs.map(leg => leg.player), ['Tommy DeVito', 'Jordan Addison', 'DeMario Douglas'])
})
