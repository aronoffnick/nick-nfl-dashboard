import assert from 'node:assert/strict'
import test from 'node:test'
import { availabilityBook, availabilityTag, isOutPlayer, tagTouchdownGame } from '../src/availability.js'
import { dropOutPlayers } from '../src/props/availability.js'

const book = availabilityBook({
  roster: {
    questionable: { id: '99', name: 'Questionable Receiver', teamId: 'det', status: 'Active', injury: 'Questionable' },
  },
  teams: { det: { id: 'det', abbr: 'DET', name: 'Detroit Lions' } },
})

test('a Questionable player stays visible with a Q label', () => {
  const person = { name: 'Questionable Receiver', team: 'DET', id: '99' }
  assert.equal(isOutPlayer(person, book), false)
  assert.equal(availabilityTag(person, book), 'Q')

  const game = tagTouchdownGame({
    key: 'NYG@DET',
    sides: [{
      offense: 'DET',
      rows: [{
        confident: { player: 'Questionable Receiver', team: 'DET', prop: 'Anytime TD' },
        relativelySafe: null,
        upside: [],
      }],
    }],
  }, book)
  const pick = game.sides[0].rows[0].confident
  assert.equal(pick.player, 'Questionable Receiver')
  assert.match(pick.status || '', /questionable/i)

  const kept = dropOutPlayers(
    [{ n: 'Questionable Receiver', t: 'DET', e: '99' }],
    book,
    { name: 'n', team: 't', id: 'e' },
  ).players
  assert.equal(kept.length, 1)
  assert.equal(availabilityTag({ name: kept[0].n, team: kept[0].t, id: kept[0].e }, book), 'Q')
})
