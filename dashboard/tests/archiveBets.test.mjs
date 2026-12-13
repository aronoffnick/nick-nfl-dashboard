import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { BET_VIEWS as TAB_IDS } from '../src/props/matchupTabs.js'
import {
  BET_VIEWS,
  CAPTURE_WINDOW_MS,
  SELECTORS,
  archiveRecord,
  dialogTitleMatches,
  normalizePregameRow,
  readRenderedView,
  scoreboardDue,
  selectDueGames,
  viewSlug,
} from '../scripts/archive-bets-plan.mjs'

const source = path => readFileSync(new URL(path, import.meta.url), 'utf8')

function row(overrides = {}) {
  return {
    id: '401772810',
    kickoff: '2026-12-06T18:00:00Z',
    away: 'Kansas City Chiefs',
    home: 'Los Angeles Rams',
    awayAbbr: 'KC',
    homeAbbr: 'LAR',
    modelPick: 'LAR by 1.4',
    ...overrides,
  }
}

test('the four Bets tabs match the matchup tab ids and the live button labels', () => {
  assert.deepEqual(BET_VIEWS.map(view => view.id), TAB_IDS)
  const explorer = source('../src/props/MatchupExplorer.jsx')
  const projections = source('../src/props/PlayerProjections.jsx')
  const touchdowns = source('../src/props/Touchdowns.jsx')
  const flyers = source('../src/props/Flyers.jsx')
  const parlays = source('../src/props/Parlays.jsx')
  const markers = { parlays: 'parlays-section', projections: 'projection-sort', touchdowns: 'td-board', flyers: 'flyers-section' }
  const views = `${parlays}\n${projections}\n${touchdowns}\n${flyers}`
  for (const view of BET_VIEWS) {
    assert.match(explorer, new RegExp(`'${view.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`))
    assert.match(view.ready, new RegExp(markers[view.id]))
    assert.match(views, new RegExp(markers[view.id]))
  }
  assert.match(parlays, /parlay-leg-list/)
  assert.match(touchdowns, /className="td-board"/)
  assert.match(flyers, /className="flyers-section"/)
})

test('homepage and matchup-row selectors are the ones the page renders', () => {
  const app = source('../src/App.jsx')
  const breaks = source('../src/Breakouts.jsx')
  const generator = source('../src/props/CustomParlay.jsx')
  const workflow = source('../../.github/workflows/bets-archive.yml')
  const vercel = JSON.parse(source('../vercel.json'))
  assert.match(app, /data-game-id=\{row\.id\}/)
  assert.match(app, /data-kickoff=\{row\.date\}/)
  assert.match(app, /data-pregame=\{row\.started \|\| row\.final \? 'false' : 'true'\}/)
  assert.match(app, /data-away=\{row\.away\.name\}/)
  assert.match(app, /data-home=\{row\.home\.name\}/)
  assert.match(app, /className=\{`pick-readout \$\{pickClass\}`\}/)
  assert.match(app, /\{officialPickText\(row, frozen, fmt\)\}<\/span><\/td>/)
  assert.doesNotMatch(app, /winnerProbText|winnerOutputLabel/)
  assert.match(breaks, /className="slate-stack"/)
  assert.match(breaks, /Milestones Drawer/)
  assert.match(breaks, /id="milestones-drawer"/)
  assert.match(generator, /id="parlay-generator"/)
  assert.match(generator, /id="parlay-result"/)
  assert.match(generator, /aria-label="Role filter"/)
  assert.match(generator, /aria-label="Flyer theme"/)
  assert.match(generator, /aria-label="Flyer theme tier"/)
  assert.match(generator, /aria-label="Trend rule"/)
  assert.match(generator, /Include backups/)
  assert.match(generator, /Mismatches only/)
  assert.match(workflow, /scoreboardDue/)
  assert.match(workflow, /playwright@1\.61\.1/)
  assert.match(workflow, /switch --orphan bets-archive/)
  assert.equal(vercel.git.deploymentEnabled['bets-archive'], false)
  assert.equal(SELECTORS.pregameRow, 'tr[data-game-id][data-kickoff][data-pregame="true"]')
  assert.equal(SELECTORS.slate, '.slate-stack')
  assert.equal(SELECTORS.generator, '#parlay-generator')
})

test('a scoreboard game is due only inside the pregame window', () => {
  const now = Date.parse('2026-12-06T17:40:00Z')
  const events = [
    { date: '2026-12-06T18:00:00Z', status: { type: { state: 'pre' } } },
    { date: '2026-12-06T21:30:00Z', status: { type: { state: 'pre' } } },
    { date: '2026-12-06T17:00:00Z', status: { type: { state: 'in' } } },
  ]
  assert.equal(scoreboardDue(events, now), true)
  assert.equal(scoreboardDue([events[1]], now), false)
  assert.equal(scoreboardDue([events[2]], now), false)
  assert.equal(CAPTURE_WINDOW_MS, 30 * 60_000)
})

test('pregame rows keep a numeric id, both names, and the model pick', () => {
  const game = normalizePregameRow(row())
  assert.deepEqual(game.matchup, ['Kansas City Chiefs', 'Los Angeles Rams'])
  assert.equal(game.modelPick, 'LAR by 1.4')
  assert.throws(() => normalizePregameRow(row({ id: 'kc-lar' })), /ESPN id/)
  assert.throws(() => normalizePregameRow(row({ modelPick: '  ' })), /Model pick/)
  assert.throws(() => normalizePregameRow(row({ away: '' })), /names missing/)
})

test('preview keeps the next kickoff and a scheduled run stays inside 30 minutes', () => {
  const now = Date.parse('2026-12-06T17:40:00Z')
  const soon = normalizePregameRow(row())
  const later = normalizePregameRow(row({ id: '401772811', kickoff: '2026-12-06T21:25:00Z', away: 'Buffalo Bills' }))
  const started = normalizePregameRow(row({ id: '401772812', kickoff: '2026-12-06T17:00:00Z' }))
  assert.deepEqual(selectDueGames([later, started, soon], now).map(game => game.id), ['401772810'])
  assert.deepEqual(selectDueGames([later, soon], now, { preview: true }).map(game => game.id), ['401772810', '401772811'])
})

test('the dialog title has to be the row that was opened', () => {
  const game = normalizePregameRow(row())
  assert.equal(dialogTitleMatches('Kansas City Chiefs at Los Angeles Rams', game), true)
  assert.equal(dialogTitleMatches('Kansas City Chiefs  at  Los Angeles Rams', game), true)
  assert.equal(dialogTitleMatches('Buffalo Bills at Los Angeles Rams', game), false)
})

test('a capture that reaches kickoff is rejected', () => {
  const game = normalizePregameRow(row())
  const saved = archiveRecord({
    preview: true,
    game,
    savedAt: '2026-12-06T17:50:00.000Z',
    site: 'https://nick-nfl-dashboard.vercel.app/',
    deploymentCacheId: 'sfo1::abc',
    assets: ['https://nick-nfl-dashboard.vercel.app/assets/index.js'],
    captures: { parlays: { text: 'legs' } },
  })
  assert.equal(saved.minutesBeforeKickoff, 10)
  assert.equal(saved.preview, true)
  assert.equal(viewSlug('Player Projections'), 'player-projections')
  assert.throws(() => archiveRecord({
    preview: false,
    game,
    savedAt: '2026-12-06T18:00:00.000Z',
    site: 'https://nick-nfl-dashboard.vercel.app/',
    assets: [],
    captures: {},
  }), /before kickoff/)
})

test('rendered cards, compact lists, and tables are kept and hidden nodes are dropped', () => {
  const hidden = { innerText: 'hidden', getClientRects: () => [] }
  const item = text => ({ innerText: text })
  const list = {
    innerText: 'Kyren Williams\nBlake Corum',
    children: [item('Kyren Williams'), item('Blake Corum')],
    getClientRects: () => [{}],
  }
  const table = {
    innerText: 'Player\tYards',
    rows: [{ cells: [item('Player'), item('Yards')] }],
    getClientRects: () => [{}],
  }
  const root = {
    innerText: 'Core Parlay Legs',
    querySelectorAll(selector) {
      if (selector === 'article') return [{ innerText: 'Notable', getClientRects: () => [{}] }, hidden]
      if (selector === 'ol, ul') return [list, hidden]
      if (selector === 'table') return [table]
      return []
    },
  }
  assert.deepEqual(readRenderedView(root), {
    text: 'Core Parlay Legs',
    cards: ['Notable'],
    lists: [['Kyren Williams', 'Blake Corum']],
    tables: [[['Player', 'Yards']]],
  })
})
