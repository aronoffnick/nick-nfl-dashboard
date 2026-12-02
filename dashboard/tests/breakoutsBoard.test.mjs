import assert from 'node:assert/strict'
import test from 'node:test'
import {
  breakoutPicks,
  breakoutsBoard,
  formatEdge,
  formatModelPct,
  longshotOddsLabel,
  longshotProps,
  longshotTierCounts,
  milestoneBoards,
  milestonesFootnote,
} from '../src/data/breakoutsBoard.js'
import { loadWeeklyFavorites, resolveWeeklyFavorites, weeklyFavoritesBoard } from '../src/data/weeklyFavoritesBoard.js'

const BREAKOUTS = [
  ['Bucky Irving', 'TB', '2+ TDs', '+420', 'FanDuel', 26, '69% i10 share · 22 car/g'],
  ['Chuba Hubbard', 'CAR', '2+ TDs', '+650', 'DraftKings', 19.8, '80% i10 share · sole lead'],
  ['Bucky Irving', 'TB', 'Rush yds o82.5', '-111', 'DraftKings', 5.6, 'proj 103.3'],
]

const LONGSHOTS = [
  ['+500', 'Kenneth Walker III', 'KC', 'KC@LAR Thu 8:15', '2+ TDs', '+550', 'FanDuel', true, 31.2, '77% i10 share · 5/8 games 2+ TD'],
  ['+500', 'Tony Pollard', 'TEN', 'WAS@TEN Sun 1:00', '100+ Rush Yds', '+515', null, false, 16.2, 'Snaps +11 pts · 19 car/g'],
  ['+500', 'Harold Fannin Jr.', 'CLE', 'CIN@CLE Sun 1:00', '100+ Rec Yds', '+529', null, false, 15.9, '8 tgts/g · L3 1.76× season'],
  ['+1000', 'Jonah Coleman', 'DEN', 'MIA@DEN Sun 4:05', '100+ Rush Yds', '+1038', null, false, 8.8, '81% snaps (Harvey IR) · DEN -16.5'],
  ['+1500', 'KC Concepcion', 'CLE', 'CIN@CLE Sun 1:00', '100+ Rec Yds', '+1626', null, false, 5.8, 'Snaps +12 pts · 7 tgts/g'],
]

const MILESTONES = [
  ['2+ Touchdowns (Top 5)', [
    ['Jahmyr Gibbs', 'DET', 56.2, '6/11', '-128*', false, ''],
    ['Javonte Williams', 'DAL', 39.4, '4/12', '+154*', false, ''],
    ['Bucky Irving', 'TB', 31.9, '3/10', '+213*', false, ''],
    ['Kenneth Walker III', 'KC', 31.2, '5/8', '+550 FD', true, ''],
    ['Chuba Hubbard', 'CAR', 29.4, '4/10', '+240*', false, ''],
  ]],
  ['100+ Receiving Yards (Top 5)', [
    ['Jaxon Smith-Njigba', 'SEA', 66.9, '8/10', '-202*', false, ''],
    ['Chris Olave', 'NO', 32.4, '4/10', '+209*', false, ''],
    ['DeVonta Smith', 'PHI', 31.7, '2/6', '+216*', false, 'Q'],
    ['Amon-Ra St. Brown', 'DET', 31.4, '3/11', '+218*', false, ''],
    ['Drake London', 'ATL', 28.0, '3/10', '+258*', false, ''],
  ]],
  ['100+ Rushing Yards (Top 5)', [
    ['Jahmyr Gibbs', 'DET', 68.6, '6/11', '-218*', false, ''],
    ['James Cook', 'BUF', 56.8, '6/11', '-132*', false, ''],
    ['Bucky Irving', 'TB', 48.1, '3/10', '+108*', false, ''],
    ['Chuba Hubbard', 'CAR', 46.9, '3/10', '+113*', false, ''],
    ['Bijan Robinson', 'ATL', 33.7, '3/10', '+197*', false, ''],
  ]],
  ['300+ Passing Yards (Top 5)', [
    ['Jared Goff', 'DET', 36.1, '5/11', '+177*', false, ''],
    ['C.J. Stroud', 'HOU', 33.7, '5/11', '+197*', false, ''],
    ['Joe Burrow', 'CIN', 32.4, '4/11', '+209*', false, 'Q'],
    ['Jordan Love', 'GB', 31.5, '4/11', '+217*', false, ''],
    ['Trevor Lawrence', 'JAX', 24.7, '4/11', '+305*', false, ''],
  ]],
]

test('v3 breakouts keep only the three posted qualifiers', () => {
  assert.equal(breakoutsBoard.schemaVersion, 3)
  assert.equal(breakoutsBoard.criteria, 'v3')
  assert.equal(breakoutsBoard.slate.date, '2026-11-30')
  assert.equal(breakoutsBoard.slate.game, 'CAR @ TB')
  assert.equal(breakoutsBoard.snapshot.oddsSnapshotEt, '2026-11-30 18:01')
  assert.equal(breakoutsBoard.snapshot.oddsSource, 'getoddy.com best regulated-sportsbook price')
  assert.equal(breakoutsBoard.meta, 'Mon Nov 30, 2026 · CAR @ TB · props snapshot 6:01 PM ET')
  assert.equal(breakoutsBoard.criteriaLabel, 'Tightened v3 criteria · role-shift & ceiling qualifiers only')
  const picks = breakoutPicks()
  assert.equal(picks.length, 3)
  BREAKOUTS.forEach(([player, team, prop, bookOdds, book, edgePct, note], index) => {
    const pick = picks[index]
    assert.equal(pick.player, player)
    assert.equal(pick.team, team)
    assert.equal(pick.prop, prop)
    assert.equal(pick.bookOdds, bookOdds)
    assert.equal(pick.book, book)
    assert.equal(pick.edgePct, edgePct)
    assert.equal(pick.note, note)
    assert.equal(formatEdge(pick.edgePct), `+${edgePct.toFixed(1)}% EV`)
  })
  assert.equal(breakoutPicks({ picks: [picks[0]] }).length, 1)
  assert.equal(breakoutPicks({ picks: [] }).length, 0)
  assert.equal(breakoutPicks({ picks: [{ player: 'Bucky Irving' }] }).length, 0)
})

test('longshots are five props in a 3/1/1 odds-tier split', () => {
  const props = longshotProps()
  assert.equal(props.length, 5)
  assert.equal(breakoutsBoard.longshots.week, 13)
  assert.equal(breakoutsBoard.longshots.title, 'Longshots by Odds Tier (Week 13)')
  assert.deepEqual(longshotTierCounts(props), { '+500': 3, '+1000': 1, '+1500': 1 })
  LONGSHOTS.forEach(([tier, player, team, game, prop, odds, book, posted, modelPct, note], index) => {
    const row = props[index]
    assert.equal(row.tier, tier)
    assert.equal(row.player, player)
    assert.equal(row.team, team)
    assert.equal(row.game, game)
    assert.equal(row.prop, prop)
    assert.equal(row.odds, odds)
    assert.equal(row.book, book)
    assert.equal(row.posted, posted)
    assert.equal(row.modelPct, modelPct)
    assert.equal(row.note, note)
    assert.equal(formatModelPct(row.modelPct), `${modelPct.toFixed(1)}%`)
  })
  assert.equal(longshotOddsLabel(props[0]), '+550 FanDuel (real)')
  assert.equal(longshotOddsLabel(props[1]), '+515 fair* (unposted)')
  assert.equal(props.filter(prop => prop.posted).length, 1)
  assert.equal(longshotProps({ longshots: { props: [] } }).length, 0)
})

test('milestone drawer keeps four boards in left-to-right order', () => {
  const boards = milestoneBoards()
  assert.equal(boards.length, 4)
  assert.deepEqual(boards.map(board => board.title), MILESTONES.map(([title]) => title))
  assert.equal(boards[3].title, '300+ Passing Yards (Top 5)')
  MILESTONES.forEach(([, rows], boardIndex) => {
    assert.equal(boards[boardIndex].rows.length, 5)
    rows.forEach(([player, team, modelPct, hit, odds, posted, availability], rowIndex) => {
      const row = boards[boardIndex].rows[rowIndex]
      assert.equal(row.player, player)
      assert.equal(row.team, team)
      assert.equal(row.modelPct, modelPct)
      assert.equal(row.hit, hit)
      assert.equal(row.odds, odds)
      assert.equal(row.posted, posted)
      assert.equal(row.availability || '', availability)
    })
  })
  assert.equal(boards[0].rows[3].odds, '+550 FD')
  assert.equal(boards[1].rows[2].availability, 'Q')
  assert.equal(boards[3].rows[2].availability, 'Q')
  assert.equal(milestonesFootnote(), '*Model-only fair odds where sportsbook milestone lines are unposted (only KC@LAR Thu game posted as of Dec 1, 6:37 PM ET)')
})

function side(id, abbr, wins, losses) {
  return {
    id, abbr, name: `${abbr} Team`, wins, losses, ties: 0,
    pf: 20, pa: 20, logo: `${abbr}.png`,
    ranks: { passO: 10, rushO: 10, passD: 10, rushD: 10 },
  }
}

function slateGame(id, margin, winner, opponent, started = false) {
  return { id, margin, started, winner, away: winner, home: opponent }
}

function fallbackMatchups() {
  const strong = side('w', 'BUF', 10, 1)
  const weak = side('l', 'NYJ', 2, 9)
  const favorite = (id, margin) => slateGame(id, margin, strong, weak)
  const upsetWinner = side('u', 'JAX', 2, 8)
  const upsetFoe = side('c', 'CHI', 10, 1)
  const upset = (id, margin) => slateGame(id, margin, upsetWinner, upsetFoe)
  return [favorite('fav-10', 10), upset('up-9', 9), favorite('fav-8', 8), upset('up-7', 7), favorite('fav-6', 6), favorite('fav-4', 4)]
}

const PREDICTOR_IDS = ['401873096', '401873098', '401873100', '401873105', '401873107']

test('Game Predictor weekly favorites load the Week 13 top 5 and fall back when incomplete', () => {
  assert.equal(weeklyFavoritesBoard.source, 'NFL Game Predictor')
  assert.equal(weeklyFavoritesBoard.week, 13)
  assert.equal(weeklyFavoritesBoard.generatedAtEt, 'Tue Dec 1, 6:53 PM ET')
  assert.equal(weeklyFavoritesBoard.odds.snapshotEt, 'Tue Dec 1, 6:48 PM ET')
  const loaded = loadWeeklyFavorites()
  assert.equal(loaded.source, 'NFL Game Predictor')
  assert.equal(loaded.week, 13)
  assert.equal(loaded.updatedEt, 'Tue Dec 1, 6:53 PM ET')
  assert.equal(loaded.snapshotEt, 'Tue Dec 1, 6:48 PM ET')
  assert.deepEqual(loaded.picks.map(pick => pick.gameId), PREDICTOR_IDS)
  assert.deepEqual(loaded.picks.map(pick => pick.label), ['KC by 2.0', 'DET by 16.6', 'JAX by 4.0', 'BUF by 13.3', 'HOU by 3.0'])
  assert.deepEqual(loaded.picks.map(pick => pick.kickoff), ['Thu 8:15 PM ET', 'Sun 1:00 PM ET', 'Sun 1:00 PM ET', 'Sun 4:25 PM ET', 'Sun 8:20 PM ET'])
  assert.deepEqual(loaded.picks.map(pick => pick.spread), ['KC -2.5', 'DET -5.5', 'CHI -3.5', 'BUF -9.5', 'HOU -2.5'])
  assert.deepEqual(loaded.picks.map(pick => pick.upset), [false, false, true, false, false])
  assert.equal(loaded.picks[2].opponent, 'CHI')
  assert.equal(loaded.picks[2].matchup, 'JAX @ CHI')

  const shown = resolveWeeklyFavorites(fallbackMatchups())
  assert.equal(shown.fallback, false)
  assert.equal(shown.sourceLabel, 'Source: NFL Game Predictor')
  assert.deepEqual(shown.pills.map(pill => pill.gameId), PREDICTOR_IDS)

  const matchups = fallbackMatchups()
  const expectedFallback = ['fav-10', 'fav-8', 'fav-6', 'up-9', 'up-7']
  for (const source of [
    { source: 'NFL Game Predictor', week: 13, updatedEt: 'Tue Dec 1, 6:48 PM ET', picks: [] },
    { source: 'NFL Game Predictor', week: 13, updatedEt: 'Tue Dec 1, 6:48 PM ET' },
    {
      source: 'NFL Game Predictor',
      week: 13,
      updatedEt: 'Tue Dec 1, 6:48 PM ET',
      picks: [{ team: 'KC', abbr: 'KC', opponent: 'LAR', margin: 2, spread: 'KC -2.5', upset: false, gameId: '401873096' }],
    },
  ]) {
    const fallback = resolveWeeklyFavorites(matchups, source)
    assert.equal(fallback.fallback, true)
    assert.equal(fallback.sourceLabel, 'Source: dashboard model')
    assert.deepEqual(fallback.pills.map(pill => pill.gameId), expectedFallback)
    assert.deepEqual(fallback.pills.map(pill => pill.upset), [false, false, false, true, true])
  }

  const custom = resolveWeeklyFavorites(matchups, {
    source: 'NFL Game Predictor',
    week: 13,
    updatedEt: 'Tue Dec 1, 6:48 PM ET',
    picks: [{ team: 'KC', abbr: 'KC', opponent: 'LAR', margin: 2, spread: 'KC -2.5', upset: false, gameId: '401873096', rationale: 'Close game' }],
  })
  assert.equal(custom.fallback, false)
  assert.deepEqual(custom.pills.map(pill => pill.gameId), ['401873096'])
  assert.equal(custom.pills[0].label, 'KC by 2.0')
})
