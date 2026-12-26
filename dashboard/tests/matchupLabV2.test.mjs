import assert from 'node:assert/strict'
import test from 'node:test'
import { Window } from 'happy-dom'
import { createServer } from 'vite'
import { readFileSync } from 'node:fs'
import { AvailabilityContext } from '../src/props/statusContext.js'
import { RANK_LEGEND } from '../src/props/propZones.js'

const payload = JSON.parse(readFileSync(new URL('../src/data/prop-zones-wk16.json', import.meta.url)))

function waitFor(read, timeout = 20000) {
  const start = Date.now()
  return new Promise((resolve, reject) => {
    const tick = () => {
      let value
      try { value = read() } catch (error) { reject(error); return }
      if (value) { resolve(value); return }
      if (Date.now() - start > timeout) { reject(new Error(`timed out waiting. text=${document.body?.innerText?.slice(0, 400)}`)); return }
      setTimeout(tick, 40)
    }
    tick()
  })
}

async function withDom(run) {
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
  const server = await createServer({
    root: new URL('..', import.meta.url).pathname,
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: 'custom',
    logLevel: 'error',
  })
  let root
  try {
    await run({ server, setRoot: value => { root = value } })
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
}

test('Matchup Lab v2 legend, toggles, expansion, and headshot fallback', async () => {
  await withDom(async ({ server, setRoot }) => {
    const [{ createElement, act }, { createRoot }, lab, avatar, weekFiles] = await Promise.all([
      import('react'),
      import('react-dom/client'),
      server.ssrLoadModule('/src/props/FieldZoneHeatMap.jsx'),
      server.ssrLoadModule('/src/props/HeadshotAvatar.jsx'),
      server.ssrLoadModule('/src/data/weekFiles.js'),
    ])
    await weekFiles.preloadWeek(16)
    const mount = document.createElement('div')
    document.body.appendChild(mount)
    const tree = createElement(AvailabilityContext.Provider, { value: { teams: {} } },
      createElement(lab.default, { week: 16, away: { abbr: 'CIN' }, home: { abbr: 'IND' } }),
      createElement(avatar.default, {
        name: 'Jack Strand',
        url: 'https://a.espncdn.com/i/headshots/nfl/players/full/5344782.png',
        team: 'NYJ',
      }),
    )
    await act(async () => { const root = createRoot(mount); setRoot(root); root.render(tree) })
    await act(async () => { await waitFor(() => document.querySelector('.matchup-lab')) })

    assert.equal(document.querySelector('.lab-rank-legend')?.textContent, RANK_LEGEND)
    assert.ok([...document.querySelectorAll('.lab-role')].some(node => node.textContent === 'WR1'))

    const tactical = [...document.querySelectorAll('button')].find(button => button.textContent === 'Tactical Overlay: Blitz & Box')
    const backups = [...document.querySelectorAll('button')].find(button => button.textContent === 'Show Backups')
    assert.equal(tactical.getAttribute('aria-pressed'), 'false')
    assert.equal(backups.getAttribute('aria-pressed'), 'false')
    assert.equal(document.querySelector('.lab-tactical'), null)
    assert.equal(document.querySelector('.lab-backups'), null)
    assert.equal(document.querySelector('.lab-expand'), null)

    await act(async () => { tactical.click() })
    assert.equal(tactical.getAttribute('aria-pressed'), 'true')
    assert.ok(document.querySelector('.lab-tactical'))
    assert.ok(document.querySelector('.lab-tactical-pills')?.textContent.includes('Blitz'))

    await act(async () => { backups.click() })
    assert.equal(backups.getAttribute('aria-pressed'), 'true')
    assert.ok(document.querySelector('.lab-backups'))
    assert.ok(document.querySelectorAll('.lab-backup-zone li').length >= 3)

    const chase = [...document.querySelectorAll('.lab-prop-toggle')].find(button => button.textContent.includes("Ja'Marr Chase"))
    await act(async () => { chase.click() })
    assert.ok(document.querySelector('.lab-expand')?.textContent.includes('RZ / I10 / I5'))
    assert.ok(document.querySelector('.lab-expand')?.textContent.includes('NGS'))

    const img = [...document.querySelectorAll('img.lab-avatar')].find(node => node.getAttribute('src')?.includes('5344782'))
    assert.ok(img)
    await act(async () => { img.dispatchEvent(new window.Event('error')) })
    const fallback = [...document.querySelectorAll('.lab-avatar-fallback')].find(node => node.textContent === 'JS')
    assert.ok(fallback)
    assert.equal(payload.matchupLab.games['CIN-IND'].awayOffense.players.wrDeep.name, "Ja'Marr Chase")
  })
})
