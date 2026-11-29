import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { applyTeamStarter, starterFor } from '../src/props/qbStarter.js'

const spec = JSON.parse(fs.readFileSync(new URL('../src/data/qb-starters.json', import.meta.url))).weeks['12'].PIT

test('week 12 Pittsburgh starts Rudolph and the note is the one on the card', () => {
  assert.equal(spec.qb, 'Mason Rudolph')
  assert.equal(spec.out, 'Aaron Rodgers')
  assert.equal(spec.note, 'QB override: Rudolph starting (Rodgers out)')
  assert.ok(spec.passYds > 173.5)
  assert.ok(spec.efficiency < 1)
  assert.equal(spec.sample2026Attempts, 4)
})

test('the Pittsburgh override carries into later weeks until a new one replaces it', () => {
  assert.equal(starterFor('PIT', 11), null)
  assert.equal(starterFor('PIT', 13).qb, 'Mason Rudolph')
  assert.equal(starterFor('PIT', 14).qb, 'Mason Rudolph')
  assert.equal(starterFor('PIT', 13).passYds, 255)
  const adjusted = applyTeamStarter({ abbr: 'PIT', pf: 20, recent: { passO: 200, rushO: 100, passD: 180, rushD: 90 } }, 14)
  assert.ok(adjusted.pf < 20)
  assert.equal(adjusted.qbOverride.note, 'QB override: Rudolph starting (Rodgers out)')
})

test('the team score uses a lower Pittsburgh total and leaves Denver alone', () => {
  const pit = { abbr: 'PIT', pf: 20, recent: { passO: 200, rushO: 100, passD: 180, rushD: 90 } }
  const adjusted = applyTeamStarter(pit, 12)
  assert.ok(adjusted.pf < pit.pf)
  assert.ok(adjusted.recent.passO < pit.recent.passO)
  assert.equal(adjusted.qbOverride.qb, 'Mason Rudolph')
  assert.equal(applyTeamStarter({ abbr: 'DEN', pf: 21, recent: { passO: 10, rushO: 10 } }, 12).pf, 21)
})

test('backup QB overrides for Miami, New England and the Chargers, and null clears a carry-over', () => {
  assert.equal(starterFor('MIA', 12).qb, 'Kyle McCord')
  assert.equal(starterFor('MIA', 13).qb, 'Kyle McCord')
  assert.ok(starterFor('MIA', 12).efficiency < 1)
  assert.equal(starterFor('NE', 13).qb, 'Tommy DeVito')
  assert.equal(starterFor('LAC', 12).qb, 'DJ Uiagalelei')
  assert.ok(starterFor('LAC', 12).efficiency <= 1)
  assert.equal(starterFor('LAC', 13), null)
  assert.equal(starterFor('LAC', 14), null)
  const lac = { abbr: 'LAC', pf: 20, recent: { passO: 200, rushO: 100 } }
  assert.equal(applyTeamStarter(lac, 13), lac)
})
