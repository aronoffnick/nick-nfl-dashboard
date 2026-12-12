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

function tab(name) {
  const button = [...document.querySelectorAll('.tabs button')].find(item => item.textContent === name)
  if (!button) throw new Error(`missing tab ${name}`)
  button.click()
}

function exploreButton() {
  return [...document.querySelectorAll('button')].find(button => button.textContent === 'Explore')
}

test('Explore keeps opening a game after Flyers, Position Rankings, and browser back', async () => {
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
    const explore = await waitFor(exploreButton)

    await act(async () => { explore.click() })
    await waitFor(() => document.querySelector('[role="dialog"]'))
    assert.equal(window.location.hash, '#bets/parlays?game=KC-LAR')
    await act(async () => { document.querySelector('[role="dialog"] button.close').click() })
    await waitFor(() => !document.querySelector('[role="dialog"]'))

    await act(async () => { tab('Flyers') })
    await waitFor(() => isWeeklyRankingHash(window.location.hash))
    await act(async () => { tab('Matchups') })
    assert.equal(isWeeklyRankingHash(window.location.hash), false, 'leaving Flyers should drop the weekly hash')
    await act(async () => { exploreButton().click() })
    await waitFor(() => document.querySelector('[role="dialog"]'))
    assert.ok(document.querySelector('[role="dialog"]'), 'Explore does nothing while #flyers is still in the URL')
    assert.equal(isWeeklyRankingHash(window.location.hash), false)
    await act(async () => { document.querySelector('[role="dialog"] button.close').click() })
    await waitFor(() => !document.querySelector('[role="dialog"]'))
    assert.equal(isWeeklyRankingHash(window.location.hash), false, 'closing the game should not put #flyers back')

    await act(async () => { tab('Flyers') })
    await waitFor(() => isWeeklyRankingHash(window.location.hash))
    await act(async () => { tab('Position Rankings') })
    assert.equal(isWeeklyRankingHash(window.location.hash), false)
    await act(async () => { tab('Matchups') })
    await act(async () => { exploreButton().click() })
    await waitFor(() => document.querySelector('[role="dialog"]'))
    const flyersTab = await waitFor(() => [...document.querySelectorAll('nav[aria-label="Bets views"] button')].find(button => button.textContent === 'Flyers'))
    await act(async () => { flyersTab.click() })
    const ranking = await waitFor(() => [...document.querySelectorAll('button')].find(button => button.textContent === 'See week flyers'))
    await act(async () => { ranking.click() })
    await waitFor(() => !document.querySelector('[role="dialog"]') && isWeeklyRankingHash(window.location.hash))

    await act(async () => { window.history.back() })
    await waitFor(() => document.querySelector('[role="dialog"]') && window.location.hash.includes('bets/flyers'))
    await act(async () => { document.querySelector('[role="dialog"] button.close').click() })
    await waitFor(() => !document.querySelector('[role="dialog"]'))
    await act(async () => { tab('Matchups') })
    assert.equal(isWeeklyRankingHash(window.location.hash), false)
    await act(async () => { exploreButton().click() })
    await waitFor(() => document.querySelector('[role="dialog"]'))
    assert.equal(document.querySelectorAll('.overlay').length, 1)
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
