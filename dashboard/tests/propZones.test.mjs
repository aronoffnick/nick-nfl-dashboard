import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { STAT_VIEWS, parseMatchupHash } from '../src/props/matchupTabs.js'
import { RANK_LEGEND, gameKeyOf, heatColor, heatInk, isWeekStatsHash, playerInitials, teamColor, weekStatsView } from '../src/props/propZones.js'

const payload = JSON.parse(readFileSync(new URL('../src/data/prop-zones-wk16.json', import.meta.url)))

test('week stats hashes stay off the matchup dialog routes', () => {
  assert.equal(isWeekStatsHash('#week-stats'), true)
  assert.equal(isWeekStatsHash('#week-stats/players'), true)
  assert.equal(isWeekStatsHash('#stats'), false)
  assert.equal(weekStatsView('#week-stats/players'), 'players')
  assert.equal(weekStatsView('#week-stats'), 'eruption')
})

test('explore stats can open the field-zone map', () => {
  assert.equal(STAT_VIEWS.includes('zones'), true)
  assert.deepEqual(parseMatchupHash('#stats/zones?game=CIN-IND'), { tab: 'stats', view: 'zones', game: 'CIN-IND' })
  assert.equal(gameKeyOf('WAS', 'MIN'), 'WSH-MIN')
  assert.equal(gameKeyOf('LA', 'SEA'), 'LAR-SEA')
})

test('heat scale keeps rank 1 darkest and rank 32 lightest', () => {
  assert.equal(heatInk(1), '#f8f5ff')
  assert.equal(heatInk(32), '#2e1065')
  assert.notEqual(heatColor(1), heatColor(32))
})

test('matchup lab covers 16 games with non-overlapping zones and five starter cards', () => {
  const lab = payload.matchupLab
  assert.deepEqual(lab.zoneOrder, ['air_deep', 'air_mid', 'air_short', 'runDefense'])
  assert.equal(Object.keys(lab.games).length, 16)
  const slots = ['wrDeep', 'wrMid', 'teShort', 'qb', 'rb']
  for (const game of Object.values(lab.games)) {
    for (const side of [game.awayOffense, game.homeOffense]) {
      assert.deepEqual(Object.keys(side.players).sort(), [...slots].sort())
      for (const slot of slots) {
        assert.ok(side.players[slot].espnId)
        assert.ok(side.players[slot].stats.length >= 3)
        for (const stat of side.players[slot].stats) {
          assert.equal(Number.isFinite(stat.value), true)
        }
      }
    }
  }
  const cin = lab.games['CIN-IND'].awayOffense
  assert.equal(cin.headline, 'Bengals offense vs. Colts defense')
  assert.equal(cin.offenseSeason.passYdsG, 276.1)
  assert.equal(cin.defenseSeason.passYdsAllowedG, 212.6)
  assert.equal(lab.games['WSH-MIN'].isSaturdayGame, true)
})

test('matchup lab v2 keeps badges, tactical ranks, ngs nullability, and backups', () => {
  const lab = payload.matchupLab
  assert.equal(lab.schemaVersion, 3)
  assert.equal(payload.meta.ftnJoinRate >= 0.95, true)
  const ranks = { blitz: new Map(), box: new Map(), pressure: new Map(), rz: new Map() }
  for (const game of Object.values(lab.games)) {
    for (const side of [game.awayOffense, game.homeOffense]) {
      ranks.blitz.set(side.defense, side.tacticalOverlay.blitzRateRank)
      ranks.box.set(side.defense, side.tacticalOverlay.heavyBoxRateRank)
      ranks.pressure.set(side.defense, side.tacticalOverlay.pressureRateRank)
      ranks.rz.set(side.defense, side.rzSplits.rzTdRateRank)
      assert.deepEqual(Object.keys(side.backups).sort(), ['deep', 'intermediate', 'run', 'short'])
      for (const rows of Object.values(side.backups)) {
        assert.equal(rows.length >= 1 && rows.length <= 4, true)
        for (const row of rows) {
          assert.ok(row.roleBadge)
          assert.ok(row.headshotUrl)
          assert.equal(Number.isFinite(row.snapPctL4), true)
        }
      }
      for (const card of Object.values(side.players)) {
        assert.ok(card.roleBadge)
        assert.ok(card.rzSplits)
        assert.equal(card.ngs.avgSeparation == null || Number.isFinite(card.ngs.avgSeparation), true)
      }
    }
  }
  for (const byDefense of Object.values(ranks)) {
    assert.deepEqual([...byDefense.values()].sort((a, b) => a - b), Array.from({ length: 32 }, (_, i) => i + 1))
  }
  assert.equal(lab.games['CIN-IND'].awayOffense.players.wrDeep.roleBadge, 'WR1')
  const banned = new Set(['Jauan Jennings', 'Beaux Collins', 'Aaron Rodgers', 'Najee Harris', 'Dare Ogunbowale', 'Marquise Brown', 'Elijah Mitchell', 'Tua Tagovailoa'])
  for (const metric of Object.values(payload.playerMatchups.metrics)) {
    for (const player of metric.players) assert.equal(banned.has(player.name), false, player.name)
  }
  for (const game of Object.values(lab.games)) {
    for (const side of [game.awayOffense, game.homeOffense]) {
      for (const card of Object.values(side.players)) assert.equal(banned.has(card.name), false, card.name)
      for (const rows of Object.values(side.backups)) {
        for (const row of rows) assert.equal(banned.has(row.name), false, row.name)
      }
    }
  }
})

test('edgehalla fixture fallback metadata stays honest for Matchup Lab consumers', () => {
  const edgehalla = payload.externalSources?.edgehalla
  assert.ok(edgehalla)
  assert.equal(edgehalla.updatedLabel, 'Week 16 2026')
  if (edgehalla.fallback) {
    assert.equal(edgehalla.ok, false)
    assert.ok(edgehalla.fallbackSource)
    if (edgehalla.fetchedAtUnknown) assert.equal(edgehalla.fetchedAt, null)
    else assert.equal(typeof edgehalla.fetchedAt, 'string')
  } else {
    assert.equal(edgehalla.ok, true)
    assert.equal(typeof edgehalla.fetchedAt, 'string')
  }
  const edgeBit = edgehalla.updatedLabel ? `Edgehalla (${edgehalla.updatedLabel})` : 'Edgehalla'
  assert.equal(edgeBit, 'Edgehalla (Week 16 2026)')
})

test('rank legend and headshot fallback helpers stay compact', () => {
  assert.equal(RANK_LEGEND, 'Capsules: #1 = best unit (fewest allowed on defense) · Zones: #1 = softest / most allowed')
  assert.equal(playerInitials("Ja'Marr Chase"), 'JC')
  assert.equal(playerInitials('Jack Strand'), 'JS')
  assert.equal(teamColor('CIN'), '#FB4F14')
})

test('matchup lab uses frosted pastel zone colors instead of traffic-light fills', () => {
  const css = readFileSync(new URL('../src/props/propZones.css', import.meta.url), 'utf8')
  assert.match(css, /\.lab-fav\{[^}]*rgba\(155,\s*200,\s*172/)
  assert.match(css, /\.lab-neu\{[^}]*rgba\(243,\s*220,\s*155/)
  assert.match(css, /\.lab-diff\{[^}]*rgba\(242,\s*159,\s*151/)
  assert.match(css, /backdrop-filter:blur\(8px\)/)
  assert.match(css, /\.lab-band:before\{[^}]*backdrop-filter:blur\(8px\)/)
  assert.equal(css.includes('#145c3a'), false)
  assert.equal(css.includes('#6d2b32'), false)
  assert.equal(css.includes('#6a5420'), false)
})

test('week 16 prop-zone file covers 32 teams, 16 games, and 24 rank bijections', () => {
  assert.equal(payload.meta.week, 16)
  assert.deepEqual(payload.meta.pbpWeeks, [1, 15])
  for (const metric of Object.values(payload.teamEruption.metrics)) {
    assert.equal(metric.teams.length, 32)
  }
  const games = payload.fieldZoneHeatMaps.games
  assert.equal(Object.keys(games).length, 16)
  const ranks = new Map()
  for (const game of Object.values(games)) {
    for (const side of [game.awayOffense, game.homeOffense]) {
      for (const zone of payload.fieldZoneHeatMaps.zoneOrder) {
        for (const metric of ['yards', 'receptions', 'tds']) {
          const key = `${zone}:${metric}`
          if (!ranks.has(key)) ranks.set(key, new Map())
          ranks.get(key).set(side.defense, side.zones[zone].metrics[metric].rank)
        }
      }
    }
  }
  assert.equal(ranks.size, 24)
  for (const byDefense of ranks.values()) {
    assert.deepEqual([...byDefense.values()].sort((a, b) => a - b), Array.from({ length: 32 }, (_, i) => i + 1))
  }
})
