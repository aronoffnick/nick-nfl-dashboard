import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Window } from 'happy-dom'
import { createServer } from 'vite'
import { countRecord, lockedWeekRows } from '../src/data/lockedWeek.js'

const read = name => JSON.parse(readFileSync(new URL(`../src/data/${name}`, import.meta.url)))

test('the Week 13 panel reads 8-6 from the locked board, and the season total follows', async () => {
  const board = read('board-wk13.json')
  const history = read('history-2026.json')
  const finals = new Map(history.games.map(game => [String(game.id), game]))
  const locked = lockedWeekRows(board, finals)
  assert.deepEqual(countRecord(locked), { wins: 8, losses: 6, pushes: 0, pending: 0 })

  const dom = new Window({ url: 'http://127.0.0.1:5173/' })
  const stale = {}
  board.games.forEach((game, index) => {
    stale[game.id] = {
      week: '2026 Week 13',
      date: game.kickoff,
      team: 'OLD',
      teamId: '0',
      matchup: `${game.away} @ ${game.home}`,
      teams: '',
      result: index < 6 ? 'Win' : 'Loss',
      margin: 1,
    }
  })
  stale['week12-a'] = { week: '2026 Week 12', matchup: 'GB @ LAR', teams: '', result: 'Win', margin: 7 }
  dom.localStorage.setItem('nfl-moneyline-picks-v1', JSON.stringify(stale))

  const previous = {}
  const globals = {
    window: dom,
    document: dom.document,
    localStorage: dom.localStorage,
    HTMLElement: dom.HTMLElement,
    Node: dom.Node,
    Element: dom.Element,
    MutationObserver: dom.MutationObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  for (const [key, value] of Object.entries(globals)) {
    previous[key] = globalThis[key]
    globalThis[key] = value
  }
  previous.fetch = globalThis.fetch
  globalThis.fetch = dom.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })

  const server = await createServer({
    root: new URL('..', import.meta.url).pathname,
    server: { middlewareMode: true, hmr: false },
    appType: 'custom',
    logLevel: 'error',
  })
  let root
  try {
    const [{ createElement, act }, { createRoot }, tracker] = await Promise.all([
      import('react'),
      import('react-dom/client'),
      server.ssrLoadModule('/src/PickTracker.jsx'),
    ])
    const mount = document.createElement('div')
    document.body.appendChild(mount)
    const props = {
      data: { year: 2026, week: 13, games: [], matchups: [] },
      matchups: [{
        id: 'toss',
        date: '2026-12-20T18:00:00Z',
        started: false,
        winner: null,
        pickType: 'no-pick',
        margin: 0.2,
        away: { id: '1', abbr: 'NO', name: 'Saints' },
        home: { id: '2', abbr: 'CAR', name: 'Panthers' },
      }],
      historicalPicks: [['week12-b', { week: '2026 Week 12', matchup: 'PHI @ DAL', teams: '', result: 'Loss', margin: 3 }]],
      lockedRows: locked,
      props: {},
      saveProp() {},
    }
    await act(async () => { root = createRoot(mount); root.render(createElement(tracker.default, props)) })
    const record = document.querySelector('[data-weekly-record]')
    assert.equal(record.getAttribute('data-weekly-record'), '8-6-0-0')
    assert.equal(record.textContent, '8 wins · 6 losses · 0 pushes · 0 pending')
    assert.equal(document.body.textContent.includes('6 wins · 8 losses'), false)
    assert.equal(document.body.textContent.includes('7–7'), false)
    const select = document.querySelector('select')
    await act(async () => {
      select.value = 'All weeks'
      select.dispatchEvent(new dom.Event('change', { bubbles: true }))
    })
    const season = document.querySelector('[data-weekly-record]')
    assert.equal(season.getAttribute('data-weekly-record'), '9-7-0-0')
    assert.equal(season.textContent, '9 wins · 7 losses · 0 pushes · 0 pending')
    assert.equal(document.body.textContent.includes('6 wins · 8 losses'), false)
  } finally {
    if (root) await import('react').then(({ act }) => act(() => root.unmount()))
    await server.close()
    for (const [key, value] of Object.entries(previous)) {
      try {
        if (value === undefined) delete globalThis[key]
        else globalThis[key] = value
      } catch { /* read-only globals stay as they are */ }
    }
  }
})
