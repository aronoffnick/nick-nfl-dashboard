import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { applyQbStarter, applyTeamStarter, DEFAULT_BACKUP_EFFICIENCY, passingScale, resolveStarter, starterFor, starterWeightShare } from '../src/props/qbStarter.js'

const spec = JSON.parse(fs.readFileSync(new URL('../src/data/qb-starters.json', import.meta.url))).weeks['12'].PIT

test('week 13 Arizona starts Slovis and does not keep Beck pass yards', () => {
  const arizona = JSON.parse(fs.readFileSync(new URL('../src/data/qb-starters.json', import.meta.url))).weeks['13'].ARI
  const override = JSON.parse(fs.readFileSync(new URL('../../pipeline/overrides/qb_starters.json', import.meta.url))).weeks['13'].ARI
  assert.equal(arizona.qb, 'Kedon Slovis')
  assert.equal(arizona.out, 'Carson Beck')
  assert.equal(override.qb, 'Kedon Slovis')
  assert.equal(override.out, 'Carson Beck')
  assert.equal(arizona.passYds, undefined)
  assert.equal(starterFor('ARI', 13).qb, 'Kedon Slovis')
  const team = { abbr: 'ARI', pf: 22, recent: { passO: 200, rushO: 80 } }
  const adjusted = applyTeamStarter(team, 13)
  assert.equal(adjusted.pf, 22)
  assert.equal(adjusted.recent.passO, 200)
  const players = applyQbStarter([
    { name: 'Kedon Slovis', position: 'QB', team: { abbr: 'ARI', id: '22' }, offense: { abbr: 'ARI', id: '22' }, stats: { passYds: { projection: 210, baseline: 200 } } },
  ], 13)
  assert.equal(players[0].stats.passYds.projection, 210)
  assert.equal(players.find(player => player.name === 'Carson Beck'), undefined)
})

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
  assert.equal(starterFor('MIA', 14).qb, 'Kyle McCord')
  assert.equal(starterFor('MIA', 15), null)
  assert.equal(starterFor('MIA', 16), null)
  assert.equal(starterFor('JAX', 15).qb, 'Quinn Ewers')
  assert.equal(starterFor('JAX', 15).out, 'Trevor Lawrence')
  assert.ok(starterFor('JAX', 15).efficiency < 1)
  assert.ok(starterFor('MIA', 12).efficiency < 1)
  assert.equal(starterFor('NE', 13).qb, 'Tommy DeVito')
  assert.equal(starterFor('LAC', 12).qb, 'DJ Uiagalelei')
  assert.ok(starterFor('LAC', 12).efficiency <= 1)
  assert.equal(starterFor('LAC', 13), null)
  assert.equal(starterFor('LAC', 14), null)
  const lac = { abbr: 'LAC', pf: 20, recent: { passO: 200, rushO: 100 } }
  assert.equal(applyTeamStarter(lac, 13), lac)
})

test('a named week in qb-starters.json wins, and a live backup uses the file rate or 0.90', () => {
  const table = {
    weeks: {
      '12': {
        PIT: { qb: 'Mason Rudolph', out: 'Aaron Rodgers', efficiency: 0.93, note: 'file rudolph' },
        DEN: { qb: 'Jarrett Stidham', efficiency: 0.91, note: 'file stidham' },
      },
      '13': { PIT: null },
    },
  }
  const rodgers = { starter: { name: 'Aaron Rodgers', id: '1' }, expected: { name: 'Aaron Rodgers', id: '1' } }
  const manual = resolveStarter('PIT', 12, rodgers, table)
  assert.equal(manual.qb, 'Mason Rudolph')
  assert.equal(manual.source, 'manual')
  assert.equal(manual.efficiency, 0.93)
  assert.equal(starterFor('PIT', 13, table), null)
  assert.equal(starterFor('PIT', 14, table), null)
  const carried = { weeks: { '12': table.weeks['12'] } }
  assert.equal(resolveStarter('PIT', 14, null, carried).qb, 'Mason Rudolph')
  const otherBackup = { starter: { name: 'Kyle Allen', id: '9' }, expected: { name: 'Aaron Rodgers', id: '1' } }
  const fallback = resolveStarter('PIT', 14, otherBackup, carried)
  assert.equal(fallback.source, 'live-default')
  assert.equal(fallback.efficiency, DEFAULT_BACKUP_EFFICIENCY)
  assert.equal(fallback.efficiency, 0.9)
  assert.match(fallback.note, /0\.9/)
  const sameName = resolveStarter('PIT', 14, { starter: { name: 'Mason Rudolph', id: '2' }, expected: { name: 'Aaron Rodgers', id: '1' } }, carried)
  assert.equal(sameName.source, 'file')
  assert.equal(sameName.efficiency, 0.93)
  assert.equal(resolveStarter('DEN', 14, { starter: { name: 'Bo Nix', id: '3' }, expected: { name: 'Bo Nix', id: '3' } }, carried), null)
  const team = { abbr: 'NYJ', pf: 20, recent: { passO: 200, rushO: 100, passD: 180, rushD: 90 } }
  const adjusted = applyTeamStarter(team, 14, { starter: { name: 'Backup', id: '8' }, expected: { name: 'Starter', id: '7' } }, { weeks: {} })
  assert.equal(adjusted.recent.passO, 180)
  assert.ok(adjusted.pf < team.pf)
  assert.equal(adjusted.qbOverride.efficiency, 0.9)
  assert.equal(applyTeamStarter(team, 14, { starter: { name: 'Starter', id: '7' }, expected: { name: 'Starter', id: '7' } }, { weeks: {} }), team)
})

function passerGames(abbr, names) {
  return names.map((name, index) => ({
    id: `${abbr}-${index + 1}`,
    date: `2026-09-${String(index + 1).padStart(2, '0')}T17:00:00Z`,
    away: { abbr, playerBox: { players: [{ name, passAtt: 30 }] } },
    home: { abbr: 'OPP', playerBox: { players: [] } },
  }))
}

test('the efficiency scale uses only the starter weight, not the backup starts', () => {
  const balWeeks = ['Lamar Jackson', 'Lamar Jackson', 'Lamar Jackson', 'Lamar Jackson', 'Tyler Huntley', 'Tyler Huntley', 'Tyler Huntley', 'Joe Fagnano', 'Joe Fagnano', 'Jacoby Brissett', 'Jacoby Brissett']
  const balRows = passerGames('BAL', balWeeks).map(game => ({ passer: game.away.playerBox.players[0].name }))
  const balShare = starterWeightShare(balRows, 'Lamar Jackson')
  const balScale = passingScale(0.575, balShare)
  assert.ok(Math.abs(balShare - 0.1299) < 0.001)
  assert.ok(Math.abs(balScale - 0.9448) < 0.001)
  assert.ok(balScale > 0.575)
  const neNames = Array(9).fill('Drake Maye').concat('Tommy DeVito')
  const neRows = passerGames('NE', neNames).map(game => ({ passer: game.away.playerBox.players[0].name }))
  const neScale = passingScale(0.6709, starterWeightShare(neRows, 'Drake Maye'))
  assert.ok(Math.abs(neScale - 0.7463) < 0.001)
  assert.ok(Math.abs(neScale - 0.671) > 0.01)
  const team = { abbr: 'BAL', pf: 24, recent: { passO: 200, rushO: 100 } }
  const full = applyTeamStarter(team, 12)
  assert.equal(full.recent.passO, 200 * 0.575)
  const adjusted = applyTeamStarter(team, 12, null, null, passerGames('BAL', balWeeks))
  assert.ok(adjusted.recent.passO > 200 * 0.9)
  assert.ok(adjusted.recent.passO < 200)
})

test('Anthony Richardson Sr. matches the named starter', () => {
  const players = applyQbStarter([
    {
      name: 'Anthony Richardson Sr.',
      position: 'QB',
      team: { abbr: 'IND', id: '11' },
      offense: { abbr: 'IND', id: '11' },
      stats: { passYds: { projection: 10 }, passTD: { projection: 1 } },
    },
  ], 12)
  const quarterbacks = players.filter(player => player.position === 'QB')
  assert.equal(quarterbacks.length, 1)
  assert.equal(quarterbacks[0].unavailable, undefined)
  assert.equal(quarterbacks[0].stats.passYds.projection, starterFor('IND', 12).passYds)
})
