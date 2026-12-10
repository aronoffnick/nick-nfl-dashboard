import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, readFileSync } from 'node:fs'
import { Window } from 'happy-dom'
import { createServer } from 'vite'

test('the parlays tab no longer mounts the favorite position panel', () => {
  const parlays = readFileSync(new URL('../src/props/Parlays.jsx', import.meta.url), 'utf8')
  const css = readFileSync(new URL('../src/props/parlays.css', import.meta.url), 'utf8')
  assert.equal(parlays.includes('FavoritePosition'), false)
  assert.equal(parlays.includes('favorite-position'), false)
  assert.equal(css.includes('favorite-'), false)
  assert.equal(existsSync(new URL('../src/props/FavoritePosition.jsx', import.meta.url)), false)
  assert.equal(existsSync(new URL('../src/props/favoritePosition.js', import.meta.url)), false)
})

test('notable cards show the stored prop on the shared green banner', async () => {
  const dom = new Window({ url: 'http://127.0.0.1:5173/' })
  const previous = {}
  const globals = {
    window: dom,
    document: dom.document,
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
    server: { middlewareMode: true, hmr: false },
    appType: 'custom',
    logLevel: 'error',
  })
  let root
  try {
    const [{ createElement, act }, { createRoot }, pilot] = await Promise.all([
      import('react'),
      import('react-dom/client'),
      server.ssrLoadModule('/src/props/RamsChiefsPilot.jsx'),
    ])
    const mount = document.createElement('div')
    document.body.appendChild(mount)
    const breakout = {
      id: 'hh',
      name: 'Hunter Henry',
      team: 'NE',
      position: 'TE',
      gamesPlayed: 12,
      yards: {
        metric: 'recYds',
        signal: { label: 'REPEATABLE CEILING', kind: 'repeatable', tone: 'green', breakout: true, detail: '3× 48+ · no role shift' },
        band: { p26: 29.4, median: 36.5, p75: 45, breakoutAvg: 60.3, topMin: 48, scale: 80, max: 70 },
      },
      tds: { signal: { label: 'STEADY ROLE', kind: 'steady', breakout: false } },
    }
    const flyer = { id: 'rs', name: 'Rhamondre Stevenson', team: 'NE', position: 'RB', rate: 0.33, line: 100, title: 'Rush yards' }
    const profile = {
      name: 'Rhamondre Stevenson',
      team: 'NE',
      position: 'RB',
      gamesPlayed: 12,
      yards: { signal: { kind: 'steady', breakout: false, label: 'STEADY ROLE' }, band: { breakoutAvg: 40, p26: 20, median: 30, p75: 50, scale: 80 } },
      tds: { signal: { kind: 'up', label: 'ROLE SHIFT ↑ TD EXPLOSION', breakout: true, tone: 'up' }, qualifies: true, metric: 'td', band: { breakoutAvg: 2, p26: 0, median: 0, p75: 1, scale: 3 } },
    }
    await act(async () => {
      root = createRoot(mount)
      root.render(createElement('div', null,
        createElement(pilot.NotableBreakouts, { profiles: [breakout] }),
        createElement(pilot.NotableFlyers, { flyers: [flyer], profiles: [profile], scorers: [{ name: 'Rhamondre Stevenson', team: 'NE' }] }),
      ))
    })
    const breakouts = document.querySelector('[aria-label="Notable Breakout Players"]')
    const flyers = document.querySelector('[aria-label="Notable Flyers"]')
    const breakoutProp = breakouts.querySelector('.notable-prop')
    const flyerProp = flyers.querySelector('.notable-prop')
    assert.equal(breakoutProp.textContent, 'Hunter Henry 48+ receiving yards')
    assert.equal(flyerProp.textContent, 'Rhamondre Stevenson 100+ rush yards')
    assert.equal(breakouts.querySelector('.pilot-flyer-top small').textContent.includes('NE · TE · 12 GP'), true)
    assert.equal(flyers.querySelector('.pilot-flyer-top small').textContent, 'NE · RB · 12 GP · 33% hit rate')
    assert.equal(flyers.textContent.includes('Flyers Rush yards'), false)
    assert.equal(flyers.querySelector('.pilot-flyer-avg').textContent.includes('Breakout avg'), true)
    const sheet = readFileSync(new URL('../src/props/ramsChiefsPilot.css', import.meta.url), 'utf8')
    assert.match(sheet, /\.notable-prop\{[^}]*background:#14291f/)
    assert.match(sheet, /\.notable-prop\{[^}]*border:1px solid #3c684d/)
    assert.match(sheet, /\.notable-prop\{[^}]*border-radius:999px/)
    assert.match(sheet, /\.notable-prop\{[^}]*color:#9fe2b4/)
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
