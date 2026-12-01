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
    assert.ok(keys.length >= (week === 12 ? 16 : 14))
    const tdKeys = new Set(touchdowns.games.map(game => game.key.replace('@', '-')))
    for (const key of keys) {
      assert.ok(tdKeys.has(key), `touchdowns missing ${key}`)
      assert.ok(parlays.games[key]?.legs?.length, `parlays missing ${key}`)
      assert.ok(scatter.games[key].players.length > 0, `scatter empty ${key}`)
    }
  }
})

const SNAPSHOT_AS_OF = /^[A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M ET$/

test('pipeline games leave prices blank and the saved snapshot prices stay', () => {
  const week12 = read('../src/data/td-riskscale-wk12.json')
  const lions = week12.games.find(game => game.key === 'CHI@DET').sides[1].rows[0].confident
  assert.equal(lions.player, 'Jahmyr Gibbs')
  assert.equal(lions.price, '-263')
  const packers = week12.games.find(game => game.key === 'GB@LAR')
  assert.ok(pricesOf(packers).every(pick => pick.price == null))

  const week13 = read('../src/data/td-riskscale-wk13.json')
  const chiefs = week13.games.find(game => game.key === 'KC@LAR')
  const chiefsPriced = pricesOf(chiefs).filter(pick => pick.price != null)
  assert.equal(chiefs.priceSnapshot.playersPriced, 16)
  assert.equal(chiefsPriced.length, chiefs.priceSnapshot.playersPriced)
  assert.match(chiefs.priceSnapshot.asOf, SNAPSHOT_AS_OF)
  assert.ok(chiefsPriced.some(pick => pick.team === 'KC'))
  assert.ok(chiefsPriced.some(pick => pick.team === 'LAR'))
  for (const pick of chiefsPriced) {
    assert.match(pick.price, /^[+-]\d+$/, pick.player)
    assert.ok(pick.book, pick.player)
  }
  for (const game of week13.games) {
    if (game.key === 'KC@LAR') continue
    assert.equal(game.priceSnapshot?.playersPriced || 0, 0, game.key)
    assert.ok(pricesOf(game).every(pick => pick.price == null), game.key)
  }

  const parlays = read('../src/data/parlays-wk13.json')
  for (const [key, game] of Object.entries(parlays.games)) {
    const props = game.legs.filter(leg => leg.market !== 'ML')
    const priced = props.filter(leg => leg.priced)
    if (key === 'KC-LAR') {
      assert.match(game.snapshot.props_asof, SNAPSHOT_AS_OF)
      assert.ok(priced.length > 0, 'KC-LAR keeps its saved prop prices')
    } else {
      assert.equal(priced.length, 0, `${key} props stay blank`)
    }
    for (const leg of props) {
      if (leg.priced) {
        assert.equal(typeof leg.price, 'number', leg.id)
        assert.ok(Number.isFinite(leg.price) && leg.price !== 0, leg.id)
        assert.ok(leg.book, leg.id)
        assert.equal(leg.asof, game.snapshot.props_asof, leg.id)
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
