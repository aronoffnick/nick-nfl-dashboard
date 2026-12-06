import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { accuracyLines } from '../src/data/accuracyLines.js'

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

function finishedKeys(games) {
  return new Set((games || []).filter(game => game.locked).map(game => `${game.away}-${game.home}`))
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
  // KC-LAR kicked off Thursday and stays locked. Later kickoffs lock too.
  const finished = finishedKeys(board.games)
  assert.ok(finished.has('KC-LAR'))
  assert.ok(Object.keys(parlays.games).length > 0)
  // props_asof is the latest getoddy snapshot. A priced leg keeps the asof
  // of the quote that wrote it. Refresh moves props_asof and restamps only
  // the legs that snapshot re-prices. An exact saved price stays, with its
  // earlier asof, when the new getoddy line does not match. An Odds API fill
  // stamps the leg with the quote time and leaves props_asof alone once set.
  for (const [key, game] of Object.entries(parlays.games)) {
    const props = pricedProps(game)
    const priced = props.filter(leg => leg.priced)
    if (priced.length && game.snapshot?.props_asof) assert.match(game.snapshot.props_asof, SNAPSHOT_AS_OF, key)
    for (const leg of props) {
      if (leg.priced) {
        assert.equal(typeof leg.price, 'number', leg.id)
        assert.ok(Number.isFinite(leg.price) && leg.price !== 0, leg.id)
        assert.ok(leg.book, leg.id)
        assert.match(String(leg.asof), SNAPSHOT_AS_OF, leg.id)
      } else {
        assert.equal(leg.price, null, leg.id)
        assert.equal(leg.priced, false, leg.id)
      }
    }
  }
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
