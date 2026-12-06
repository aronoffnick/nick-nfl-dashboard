import assert from 'node:assert/strict'
import test from 'node:test'
import { Window } from 'happy-dom'
import { createServer } from 'vite'
import { isWeeklyRankingHash } from '../src/props/flyersWeekly.js'

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function scoreboard() {
  return {
    season: { year: 2026, type: 2 },
    week: { number: 14 },
    events: [{
      id: '401873096',
      date: '2027-02-01T18:00:00Z',
      name: 'Kansas City Chiefs at Los Angeles Rams',
      competitions: [{
        neutralSite: false,
        status: { type: { state: 'pre', completed: false, name: 'STATUS_SCHEDULED', description: 'Scheduled' } },
        competitors: [
          { homeAway: 'away', team: { id: '12', abbreviation: 'KC', displayName: 'Kansas City Chiefs' } },
          { homeAway: 'home', team: { id: '14', abbreviation: 'LAR', displayName: 'Los Angeles Rams' } },
        ],
      }],
    }],
  }
}

function roster() {
  return {
    athletes: [{
      position: 'offense',
      items: [{ id: '1', displayName: 'Pat Player', position: { abbreviation: 'WR' }, status: { name: 'Active' } }],
    }],
  }
}

test('See weekly ranking closes the game window and shows Weekly ranking', async () => {
  assert.equal(isWeeklyRankingHash('#flyers'), true)
  assert.equal(isWeeklyRankingHash('#flyers?minOdds=250'), true)
  assert.equal(isWeeklyRankingHash('#bets/flyers'), false)
  const dom = new Window({ url: 'http://127.0.0.1:5173/' })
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
  globalThis.fetch = dom.fetch = async url => {
    const text = String(url)
    if (text.includes('/api/status')) return json({ ok: true, empty: true, teams: {} })
    if (text.includes('/roster')) return json(roster())
    if (text.includes('scoreboard')) return json(scoreboard())
    return json({})
  }
  const server = await createServer({
    root: new URL('..', import.meta.url).pathname,
    server: { middlewareMode: true, hmr: false },
    appType: 'custom',
    logLevel: 'error',
  })
  let root
  try {
    const [{ createElement, act }, { createRoot }, app] = await Promise.all([
      import('react'),
      import('react-dom/client'),
      server.ssrLoadModule('/src/App.jsx'),
    ])
    const mount = document.createElement('div')
    document.body.appendChild(mount)
    await act(async () => { root = createRoot(mount); root.render(createElement(app.default)) })
    const explore = await waitFor(() => [...document.querySelectorAll('button')].find(button => button.textContent === 'Explore'))
    await act(async () => { explore.click() })
    const flyersTab = await waitFor(() => [...document.querySelectorAll('nav[aria-label="Bets views"] button')].find(button => button.textContent === 'Flyers'))
    await act(async () => { flyersTab.click() })
    // The empty-state sentence is only there until this week's priced rows load.
    // Week 14 already has rows, so the contract is the game panel and the link.
    await waitFor(() => document.querySelector('[aria-label="Game Flyers"]') && document.querySelector('section.flyers-section') && [...document.querySelectorAll('button')].some(button => button.textContent === 'See weekly ranking'))
    assert.equal(flyersTab.getAttribute('aria-pressed'), 'true')
    assert.equal(document.querySelector('[role="dialog"] nav[aria-label="Bets views"] button.active, [role="dialog"] nav[aria-label="Bets views"] button[aria-pressed="true"]').textContent, 'Flyers')
    const link = await waitFor(() => [...document.querySelectorAll('button')].find(button => button.textContent === 'See weekly ranking'))
    assert.ok(document.querySelector('[role="dialog"]'))
    await act(async () => { link.click() })
    await waitFor(() => !document.querySelector('[role="dialog"]') && pressedWeekly())
    assert.equal(document.querySelector('[role="dialog"]'), null)
    assert.equal(pressedWeekly().textContent, 'Weekly ranking')
    assert.equal(isWeeklyRankingHash(window.location.hash), true)
    await act(async () => { window.history.back() })
    await waitFor(() => document.querySelector('[role="dialog"]') && document.body.innerText.includes('See weekly ranking'))
    assert.equal(window.location.hash.includes('bets/flyers'), true)
    await act(async () => { window.history.forward() })
    await waitFor(() => !document.querySelector('[role="dialog"]') && pressedWeekly())
    assert.equal(pressedWeekly().textContent, 'Weekly ranking')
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

function pressedWeekly() {
  return [...document.querySelectorAll('.weekly-flyers-switch button')].find(button => button.getAttribute('aria-pressed') === 'true' && button.textContent === 'Weekly ranking')
}

function waitFor(read, timeout = 30000) {
  const start = Date.now()
  return new Promise((resolve, reject) => {
    const tick = () => {
      let value
      try { value = read() } catch (error) { reject(error); return }
      if (value) { resolve(value); return }
      if (Date.now() - start > timeout) { reject(new Error(`timed out waiting. hash=${window.location.hash} text=${document.body.innerText.slice(0, 400)}`)); return }
      setTimeout(tick, 40)
    }
    tick()
  })
}
