import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { accuracyLines } from '../src/data/accuracyLines.js'
import { scatterGameKey } from '../src/props/scatterCheck.js'

function read(path) {
  return JSON.parse(readFileSync(new URL(path, import.meta.url)))
}

function pricesOf(game) {
  const picks = []
  for (const side of game.sides || []) {
    for (const row of side.rows || []) {
      for (const pick of [row.confident, row.relativelySafe, ...(row.upside || [])]) {
        if (pick) picks.push(pick)
      }
    }
  }
  return picks
}

test('week 12 and week 13 boards cover every scatter game', () => {
  for (const week of [12, 13]) {
    const scatter = read(`../src/data/scatter-wk${week}.json`)
    const touchdowns = read(`../src/data/td-riskscale-wk${week}.json`)
    const parlays = read(`../src/data/parlays-wk${week}.json`)
    const keys = Object.keys(scatter.games)
    assert.ok(keys.length > 0, `week ${week} scatter is empty`)
    const tdKeys = new Set(touchdowns.games.map(game => game.key.replace('@', '-')))
    for (const key of keys) {
      assert.ok(tdKeys.has(key), `touchdowns missing ${key}`)
      assert.ok(parlays.games[key]?.legs?.length, `parlays missing ${key}`)
      assert.ok(scatter.games[key].players.length > 0, `scatter empty ${key}`)
    }
  }
})

const SNAPSHOT_AS_OF = /^[A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M ET$/

function pricedProps(game) {
  return (game.legs || []).filter(leg => leg.market !== 'ML')
}

// A locked board row has kicked off. Every locked game keeps its earlier
// price stamps. Every unlocked game still has to match the snapshot.
function finishedKeys(games) {
  return new Set((games || []).filter(game => game.locked).map(game => scatterGameKey(game.away, game.home)))
}

function asofAgrees(game, finished) {
  if (finished) return true
  const stamp = game.snapshot?.props_asof
  if (!stamp) return true
  return pricedProps(game).filter(leg => leg.priced).every(leg => leg.asof === stamp)
}

test('pipeline games leave prices blank and the saved snapshot prices stay', () => {
  const week12 = read('../src/data/td-riskscale-wk12.json')
  const lions = week12.games.find(game => game.key === 'CHI@DET').sides[1].rows[0].confident
  assert.equal(lions.player, 'Jahmyr Gibbs')
  assert.equal(lions.price, '-263')
  const packers = week12.games.find(game => game.key === 'GB@LAR')
  assert.ok(pricesOf(packers).every(pick => pick.price == null))

  const week13 = read('../src/data/td-riskscale-wk13.json')
  assert.ok(week13.games.length > 0)
  for (const game of week13.games) {
    const priced = pricesOf(game).filter(pick => pick.price != null)
    const declared = Number(game.priceSnapshot?.playersPriced)
    if (Number.isFinite(declared) && declared > 0) assert.equal(priced.length, declared, game.key)
    if (priced.length === 0) assert.ok(pricesOf(game).every(pick => pick.price == null), game.key)
    if (game.priceSnapshot?.asOf) assert.match(game.priceSnapshot.asOf, SNAPSHOT_AS_OF, game.key)
    const teams = new Set((game.sides || []).map(side => side.offense))
    for (const pick of priced) {
      assert.match(String(pick.price), /^[+-]\d+$/, pick.player)
      assert.ok(pick.book, pick.player)
      if (teams.size) assert.ok(teams.has(pick.team), `${pick.player} team ${pick.team}`)
    }
  }

  const parlays = read('../src/data/parlays-wk13.json')
  const board = read('../src/data/board-wk13.json')
  // KC-LAR is already locked. Later kickoffs lock too, so the count is not fixed.
  const finished = finishedKeys(board.games)
  assert.ok(finished.has('KC-LAR'))
  const stale = {
    snapshot: { props_asof: 'Dec 3, 8:06 PM ET' },
    legs: [{ market: 'Receptions', priced: true, asof: 'Dec 1, 6:25 AM ET', price: -110, book: 'DraftKings' }],
  }
  const fresh = {
    snapshot: { props_asof: 'Dec 3, 8:06 PM ET' },
    legs: [{ market: 'Receptions', priced: true, asof: 'Dec 3, 8:06 PM ET', price: -110, book: 'DraftKings' }],
  }
  assert.equal(asofAgrees(stale, true), true)
  assert.equal(asofAgrees(stale, false), false)
  assert.equal(asofAgrees(fresh, false), true)
  assert.ok(Object.keys(parlays.games).length > 0)
  for (const [key, game] of Object.entries(parlays.games)) {
    const props = pricedProps(game)
    const priced = props.filter(leg => leg.priced)
    if (priced.length && game.snapshot?.props_asof) assert.match(game.snapshot.props_asof, SNAPSHOT_AS_OF, key)
    const started = finished.has(key)
    assert.equal(asofAgrees(game, started), true, key)
    for (const leg of props) {
      if (leg.priced) {
        assert.equal(typeof leg.price, 'number', leg.id)
        assert.ok(Number.isFinite(leg.price) && leg.price !== 0, leg.id)
        assert.ok(leg.book, leg.id)
        if (!started && game.snapshot?.props_asof) assert.equal(leg.asof, game.snapshot.props_asof, leg.id)
      } else {
        assert.equal(leg.price, null, leg.id)
        assert.equal(leg.priced, false, leg.id)
      }
    }
  }
})

test('every locked game skips the asof check and every unlocked game keeps it', () => {
  const slate = [
    { away: 'KC', home: 'LAR', locked: true },
    { away: 'CIN', home: 'CLE', locked: true },
    { away: 'DET', home: 'ATL', locked: true },
    { away: 'WSH', home: 'TEN', locked: true },
    { away: 'GB', home: 'NO', locked: false },
    { away: 'JAX', home: 'CHI', locked: false },
  ]
  const finished = finishedKeys(slate)
  assert.deepEqual([...finished].sort(), ['CIN-CLE', 'DET-ATL', 'KC-LAR', 'WAS-TEN'])
  const staleLegs = [
    { id: 'old', market: 'Receptions', priced: true, asof: 'Dec 1, 6:25 AM ET', price: -110, book: 'DraftKings' },
    { id: 'later', market: 'Rush yds', priced: true, asof: 'Dec 5, 4:23 PM ET', price: -105, book: 'DraftKings' },
  ]
  const stamp = 'Dec 6, 12:30 PM ET'
  for (const row of slate) {
    const key = scatterGameKey(row.away, row.home)
    const started = finished.has(key)
    assert.equal(started, row.locked, key)
    const game = { snapshot: { props_asof: stamp }, legs: staleLegs }
    assert.equal(asofAgrees(game, started), started, key)
    for (const leg of pricedProps(game).filter(item => item.priced)) {
      if (!started) assert.notEqual(leg.asof, stamp, `${key} ${leg.id}`)
    }
  }
  const open = { snapshot: { props_asof: stamp }, legs: [{ market: 'Receptions', priced: true, asof: stamp, price: -110, book: 'DraftKings' }] }
  assert.equal(asofAgrees(open, false), true)
})

test('calibration summary is present and scales stay within 10 percent', () => {
  const report = read('../src/data/calibration-wk12.json')
  const lines = accuracyLines(report)
  assert.ok(lines.some(line => /Week 12/.test(line)))
  assert.ok(lines.some(line => /Anytime/.test(line)))
  assert.equal(accuracyLines({ lines: ['  ', 3, 'ok'] }).join(), 'ok')
  assert.deepEqual(accuracyLines(null), [])
  for (const stats of Object.values(report.adjustments.projection)) {
    for (const value of Object.values(stats)) assert.ok(value >= 0.9 && value <= 1.1)
  }
  for (const value of Object.values(report.adjustments.tdLambda)) assert.ok(value >= 0.9 && value <= 1.1)
  assert.ok(report.adjustments.coverageDamp >= 0.5 && report.adjustments.coverageDamp <= 1)
})
