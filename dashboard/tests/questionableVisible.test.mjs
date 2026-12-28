import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { availabilityBook, availabilityTag, isOutPlayer, tagTouchdownGame } from '../src/availability.js'
import { dropOutPlayers } from '../src/props/availability.js'

const td = JSON.parse(readFileSync(new URL('../src/data/td-riskscale-wk16.json', import.meta.url)))
const scatter = JSON.parse(readFileSync(new URL('../src/data/scatter-wk16.json', import.meta.url)))
const breakout = JSON.parse(readFileSync(new URL('../src/data/breakout-wk16.json', import.meta.url)))
const zones = JSON.parse(readFileSync(new URL('../src/data/prop-zones-wk16.json', import.meta.url)))

const book = availabilityBook({
  roster: {
    arsb: { id: '4374302', name: 'Amon-Ra St. Brown', teamId: 'det', status: 'Active', injury: 'Questionable' },
    pacheco: { id: '4361529', name: 'Isiah Pacheco', teamId: 'det', status: 'Active', injury: 'Questionable' },
  },
  teams: { det: { id: 'det', abbr: 'DET', name: 'Detroit Lions' } },
})

function tdPicks(game) {
  return (game.sides || []).flatMap(side => (side.rows || []).flatMap(row => [
    row.confident, row.relativelySafe, ...(row.upside || []),
  ].filter(Boolean)))
}

test('Questionable Amon-Ra and Pacheco stay visible with a Q label off the parlay hold', () => {
  assert.equal(isOutPlayer({ name: 'Amon-Ra St. Brown', team: 'DET', id: '4374302' }, book), false)
  assert.equal(isOutPlayer({ name: 'Isiah Pacheco', team: 'DET', id: '4361529' }, book), false)
  assert.equal(availabilityTag({ name: 'Amon-Ra St. Brown', team: 'DET', id: '4374302' }, book), 'Q')
  assert.equal(availabilityTag({ name: 'Isiah Pacheco', team: 'DET', id: '4361529' }, book), 'Q')

  const game = td.games.find(item => item.key === 'NYG@DET')
  const tagged = tagTouchdownGame(game, book)
  const picks = tdPicks(tagged)
  const amon = picks.filter(pick => pick.player === 'Amon-Ra St. Brown')
  const pacheco = picks.filter(pick => pick.player === 'Isiah Pacheco')
  assert.ok(amon.length)
  assert.ok(pacheco.length)
  assert.ok(amon.every(pick => /questionable/i.test(pick.status || '')))
  assert.ok(pacheco.every(pick => /questionable/i.test(pick.status || '')))

  const scatterGame = scatter.games['NYG-DET']
  const kept = dropOutPlayers(scatterGame.players, book, { name: 'n', team: 't', id: 'e' }).players
  assert.ok(kept.some(row => row.n === 'Amon-Ra St. Brown'))
  assert.ok(kept.some(row => row.n === 'Isiah Pacheco'))
  assert.equal(availabilityTag({ name: 'Amon-Ra St. Brown', team: 'DET', id: '4374302' }, book), 'Q')

  const breakoutNames = [...(breakout.candidates || []), ...(breakout.players || []), ...(breakout.unvalidated || [])].map(row => row.name)
  assert.ok(breakoutNames.includes('Amon-Ra St. Brown'))

  const rec = zones.playerMatchups.metrics.receiving_yards.players
  assert.ok(rec.some(row => row.name === 'Amon-Ra St. Brown' && row.gameKey === 'NYG-DET'))
  assert.ok(rec.some(row => row.name === 'Isiah Pacheco' && row.gameKey === 'NYG-DET'))
  const lab = zones.matchupLab.games['NYG-DET'].homeOffense
  const labNames = [
    ...Object.values(lab.players || {}).map(row => row.name),
    ...Object.values(lab.backups || {}).flat().map(row => row.name),
  ]
  assert.ok(labNames.includes('Amon-Ra St. Brown'))
  assert.ok(labNames.includes('Isiah Pacheco'))
})
