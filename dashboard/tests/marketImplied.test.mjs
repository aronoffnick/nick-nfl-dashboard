import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { marketImpliedPoints } from '../src/props/gamePredict.js'

function read(name) {
  return JSON.parse(readFileSync(new URL(`../src/data/${name}`, import.meta.url), 'utf8'))
}

function close(actual, expected) {
  assert.ok(Math.abs(Number(actual) - expected) < 0.02, `${actual} vs ${expected}`)
}

test('week 14 implied points match the market on the board, touchdowns, parlays, and breakouts', () => {
  const odds = read('team-odds-wk14.json')
  const board = read('board-wk14.json')
  const td = read('td-riskscale-wk14.json')
  const parlays = read('parlays-wk14.json')
  const breakout = read('breakout-wk14.json')
  const minNe = marketImpliedPoints(39.5, 4.5)
  assert.ok(Math.abs(minNe.away - 22) < 1e-9)
  assert.ok(Math.abs(minNe.home - 17.5) < 1e-9)

  let checked = 0
  for (const [key, game] of Object.entries(odds.games || {})) {
    const total = game.total?.line
    const homeLine = game.spread?.homeLine
    const implied = marketImpliedPoints(total, homeLine)
    if (!implied || !game.away || !game.home) continue
    checked += 1
    const [away, home] = key.split('-')
    const frozen = (board.games || []).find(row => row.away === away && row.home === home)
    if (frozen?.pick) {
      close(frozen.pick.awayPoints, implied.away)
      close(frozen.pick.homePoints, implied.home)
    }
    const card = (td.games || []).find(row => row.key === `${away}@${home}`)
    if (card) {
      const byOffense = Object.fromEntries((card.sides || []).map(side => [side.offense, side.impliedTeamPoints]))
      close(byOffense[away], implied.away)
      close(byOffense[home], implied.home)
    }
    const parlay = parlays.games?.[key]
    if (parlay?.dashboard) {
      close(parlay.dashboard.awayPoints, implied.away)
      close(parlay.dashboard.homePoints, implied.home)
    }
    for (const row of [...(breakout.players || []), ...(breakout.candidates || [])]) {
      if (row.team === away && row.opponent === home) close(row.implied, implied.away)
      if (row.team === home && row.opponent === away) close(row.implied, implied.home)
    }
  }
  assert.ok(checked >= 1)
})
