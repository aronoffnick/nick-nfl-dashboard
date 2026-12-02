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

const MILESTONE_TITLES = [
  '2+ Touchdowns (Top 5)',
  '100+ Receiving Yards (Top 5)',
  '100+ Rushing Yards (Top 5)',
  '300+ Passing Yards (Top 5)',
]

test('v3 breakouts are a Week 13 slate of complete posted picks', () => {
  assert.equal(breakoutsBoard.schemaVersion, 3)
  assert.equal(breakoutsBoard.criteria, 'v3')
  assert.equal(breakoutsBoard.slate.week, 13)
  assert.match(breakoutsBoard.slate.date, /^\d{4}-\d{2}-\d{2}$/)
  assert.notEqual(breakoutsBoard.slate.game, 'CAR @ TB')
  assert.ok(breakoutsBoard.slate.game)
  assert.equal(breakoutsBoard.snapshot.oddsSource, 'getoddy.com best regulated-sportsbook price')
  assert.match(breakoutsBoard.meta, /Week 13|KC @ LAR/)
  assert.doesNotMatch(breakoutsBoard.meta, /CAR @ TB/)
  assert.equal(breakoutsBoard.criteriaLabel, 'Tightened v3 criteria · role-shift & ceiling qualifiers only')
  const picks = breakoutPicks()
  assert.ok(picks.length > 0)
  assert.ok(picks.length <= 5)
  for (const pick of picks) {
    assert.ok(pick.player)
    assert.ok(pick.team)
    assert.ok(pick.prop)
    assert.match(String(pick.bookOdds), /^[+-]\d+$/)
    assert.ok(pick.book)
    assert.ok(pick.note)
    assert.equal(pick.week ?? breakoutsBoard.slate.week, 13)
    const edge = Number(pick.edgePct)
    assert.ok(Number.isFinite(edge))
    assert.equal(formatEdge(edge), `${edge > 0 ? '+' : ''}${edge.toFixed(1)}% EV`)
  }
  assert.equal(breakoutPicks({ picks: [picks[0]] }).length, 1)
  assert.equal(breakoutPicks({ picks: [] }).length, 0)
  assert.equal(breakoutPicks({ picks: [{ player: 'Incomplete Pick' }] }).length, 0)
})

test('longshots keep an odds-tier split and a finite model percent', () => {
  const props = longshotProps()
  assert.equal(props.length, 5)
  assert.equal(breakoutsBoard.longshots.week, 13)
  assert.equal(breakoutsBoard.longshots.title, 'Longshots by Odds Tier (Week 13)')
  assert.deepEqual(longshotTierCounts(props), { '+500': 3, '+1000': 1, '+1500': 1 })
  for (const row of props) {
    assert.ok(['+500', '+1000', '+1500'].includes(row.tier))
    assert.ok(row.player)
    assert.ok(row.team)
    assert.ok(row.game)
    assert.ok(row.prop)
    assert.match(String(row.odds), /^[+-]\d+$/)
    assert.equal(typeof row.posted, 'boolean')
    assert.ok(Number.isFinite(Number(row.modelPct)))
    assert.ok(row.modelPct > 0 && row.modelPct < 100)
    assert.ok(row.note)
    assert.equal(formatModelPct(row.modelPct), `${Number(row.modelPct).toFixed(1)}%`)
    if (row.posted) {
      assert.ok(row.book)
      assert.equal(longshotOddsLabel(row), `${row.odds} ${row.book} (real)`)
    } else {
      assert.equal(longshotOddsLabel(row), `${row.odds} fair* (unposted)`)
    }
  }
  const walker = props.find(row => row.player === 'Kenneth Walker III' && row.prop === '2+ TDs')
  const milestoneWalker = milestoneBoards()[0]?.rows.find(row => row.player === 'Kenneth Walker III')
  if (walker && milestoneWalker) assert.equal(walker.modelPct, milestoneWalker.modelPct)
  assert.equal(longshotProps({ longshots: { props: [] } }).length, 0)
})

test('milestone drawer keeps four boards in left-to-right order', () => {
  const boards = milestoneBoards()
  assert.equal(boards.length, 4)
  assert.deepEqual(boards.map(board => board.title), MILESTONE_TITLES)
  assert.equal(boards[3].title, '300+ Passing Yards (Top 5)')
  for (const board of boards) {
    assert.ok(board.rows.length > 0 && board.rows.length <= 5)
    for (const row of board.rows) {
      assert.ok(row.player)
      assert.ok(row.team)
      assert.ok(Number.isFinite(Number(row.modelPct)))
      assert.ok(row.modelPct > 0 && row.modelPct < 100)
      assert.match(String(row.hit), /^\d+\/\d+$/)
      assert.ok(row.odds)
      assert.equal(typeof row.posted, 'boolean')
      if (row.availability) assert.equal(row.availability, 'Q')
    }
  }
  assert.match(milestonesFootnote(), /unposted|fair/i)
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
