import assert from 'node:assert/strict'
import test from 'node:test'
import {
  spreadEdge,
  spreadEdgeClass,
  spreadEdgeTier,
  spreadEdgeTitle,
} from '../src/spreadValue.js'

const seaHome = {
  away: { abbr: 'LAR' },
  home: { abbr: 'SEA' },
  winner: { abbr: 'SEA' },
  margin: 6.5,
  pickType: 'pick',
}

test('favorite value: pick by 6.5 vs SEA -3.5 is +3.0', () => {
  const edge = spreadEdge(seaHome, null, -3.5)
  assert.equal(edge, 3)
  assert.equal(spreadEdgeTier(edge), 'moderate')
  assert.equal(spreadEdgeClass(edge), 'edge-value')
  assert.equal(spreadEdgeTitle(edge), 'Proj vs Spread: +3.0 pts')
})

test('steep favorite: pick by 1.5 vs SEA -5.5 is -4.0', () => {
  const game = { ...seaHome, margin: 1.5 }
  const edge = spreadEdge(game, null, -5.5)
  assert.equal(edge, -4)
  assert.equal(spreadEdgeTier(edge), 'steep')
  assert.equal(spreadEdgeClass(edge), '')
  assert.equal(spreadEdgeTitle(edge), 'Proj vs Spread: -4.0 pts')
})

test('underdog pick: Team B by 2.0 vs +3.5 is +5.5', () => {
  const game = {
    away: { abbr: 'NYJ' },
    home: { abbr: 'BUF' },
    winner: { abbr: 'NYJ' },
    margin: 2,
    pickType: 'pick',
  }
  const edge = spreadEdge(game, null, -3.5)
  assert.equal(edge, 5.5)
  assert.equal(spreadEdgeTier(edge), 'strong')
  assert.equal(spreadEdgeClass(edge), 'edge-strong')
})

test('neutral band stays unshaded inside 1.5 points', () => {
  const game = { ...seaHome, margin: 4.5 }
  const edge = spreadEdge(game, null, -3.5)
  assert.equal(edge, 1)
  assert.equal(spreadEdgeTier(edge), 'neutral')
  assert.equal(spreadEdgeClass(edge), '')
  assert.equal(spreadEdgeTier(1.5), 'neutral')
  assert.equal(spreadEdgeTier(-1.5), 'neutral')
  assert.equal(spreadEdgeTier(1.6), 'moderate')
  assert.equal(spreadEdgeTier(3.5), 'strong')
})

test('missing spread stays neutral', () => {
  assert.equal(spreadEdge(seaHome, null, null), null)
  assert.equal(spreadEdgeTier(null), 'neutral')
  assert.equal(spreadEdgeClass(null), '')
  assert.equal(spreadEdgeTitle(null), '')
})

test('frozen board pick is the margin used for the edge', () => {
  const frozen = { pick: { winnerAbbr: 'SEA', margin: 6.5, pickType: 'pick' } }
  const live = { ...seaHome, margin: 1.2, winner: { abbr: 'LAR' } }
  assert.equal(spreadEdge(live, frozen, -3.5), 3)
})
