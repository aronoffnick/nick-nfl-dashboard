import assert from 'node:assert/strict'
import test from 'node:test'
import { Window } from 'happy-dom'
import { createServer } from 'vite'
import { readFileSync } from 'node:fs'
import {
  coverageRows,
  defaultCoverageKey,
  findGame,
  findSide,
  illustratedRoutes,
  mostCommonCoverage,
  openingCoverage,
  openingGameKey,
  playerStatRows,
  relevantZones,
} from '../src/props/playArtPreview.js'
import { buildPlayArtPayload, withoutRuledOut } from '../src/props/playArtData.js'
import { availabilityBook } from '../src/availability.js'

const propZones = JSON.parse(readFileSync(new URL('../src/data/prop-zones-wk16.json', import.meta.url)))
const coverage = JSON.parse(readFileSync(new URL('../src/data/coverage-wk16.json', import.meta.url)))
const splits = JSON.parse(readFileSync(new URL('../src/data/play-art-splits-wk16.json', import.meta.url)))
const payload = buildPlayArtPayload({ week: 16, propZones, coverage, splits })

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
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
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

test('preview data covers every Week 16 game and does not invent Colts coverage mix', () => {
  assert.equal(payload.games.length, 16)
  assert.equal(openingGameKey(payload, 'CIN-IND'), 'CIN-IND')
  assert.notEqual(openingGameKey(payload, null, Date.parse('2026-12-27T23:00:00Z')), 'CIN-IND')
  const cin = findSide(findGame(payload, 'CIN-IND'), 'CIN')
  assert.equal(cin.coverageMix, null)
  assert.equal(cin.coverageMixNote, 'unavailable')
  assert.equal(coverage.games['CIN-IND'].offenses.CIN.mix, null)
  assert.equal(mostCommonCoverage(cin.coverageMix), null)
  assert.equal(cin.manRatePct, 22.7)
  assert.equal(cin.zoneRatePct, 70.3)
  assert.equal(cin.singleHighRatePct, 47.8)
  assert.equal(cin.twoHighRatePct, 46.7)
  assert.deepEqual(openingCoverage(cin), { key: 'COVER_3', illustrative: true })
  assert.equal(defaultCoverageKey(cin), 'COVER_3')
  assert.equal(cin.blitzRatePct, 21.11)
  const chase = cin.players.find(player => player.name === "Ja'Marr Chase")
  const rb = cin.players.find(player => player.role === 'RB')
  assert.equal(chase.splits.midfield.targets, 99)
  assert.equal(chase.splits.red_zone.targets, 20)
  assert.equal(chase.primaryCorner?.name, 'Charvarius Ward')
  assert.equal(rb.name, 'Samaje Perine')
  assert.equal(cin.players.some(player => player.name === 'Chase Brown'), false)
  assert.ok(Number.isFinite(rb.splits.midfield.carries))
  const ind = findSide(findGame(payload, 'CIN-IND'), 'IND')
  assert.equal(mostCommonCoverage(ind.coverageMix), 'COVER_3')
  assert.equal(ind.coverageMix.COVER_3, coverage.games['CIN-IND'].offenses.IND.mix.COVER_3)
  assert.ok(coverageRows(ind.coverageMix, payload.coverages)[0].key === 'COVER_3')
})

test('selected player stats and zones stay scoped to that player', () => {
  const cin = findSide(findGame(payload, 'CIN-IND'), 'CIN')
  const chase = cin.players.find(player => player.role === 'X')
  const rb = cin.players.find(player => player.role === 'RB')
  const chaseStats = playerStatRows(chase, 'midfield')
  assert.equal(chaseStats.find(row => row.label === 'Targets').value, '99')
  const rbStats = playerStatRows(rb, 'red_zone')
  assert.equal(rbStats.find(row => row.label === 'Carries').value, String(rb.splits.red_zone.carries))
  const chaseZones = relevantZones('COVER_2', chase, 'midfield')
  const rbZones = relevantZones('COVER_2', rb, 'midfield')
  assert.ok(chaseZones.some(zone => zone.id === 'deep-left'))
  assert.equal(chaseZones.some(zone => zone.id === 'deep-right'), false)
  assert.ok(rbZones.some(zone => zone.id === 'flat-left' || zone.id === 'middle'))
  assert.ok(illustratedRoutes(rb, 'midfield').some(route => route.id === 'inside'))
  assert.ok(illustratedRoutes(rb, 'red_zone').some(route => route.id === 'bounce-left'))
  assert.equal(illustratedRoutes(rb, 'red_zone').some(route => route.id === 'swing-left'), false)
  assert.ok(illustratedRoutes(chase, 'red_zone').length >= 2)
})

test('play-art interactions: field position, players, coverage, blitz, games', async () => {
  await withDom(async ({ server, setRoot }) => {
    const [{ createElement, act }, { createRoot }, preview, weekFiles, status] = await Promise.all([
      import('react'),
      import('react-dom/client'),
      server.ssrLoadModule('/src/props/PlayArtPreview.jsx'),
      server.ssrLoadModule('/src/data/weekFiles.js'),
      server.ssrLoadModule('/src/props/statusContext.js'),
    ])
    await weekFiles.preloadWeek(16)
    const mount = document.createElement('div')
    document.body.appendChild(mount)
    let root
    await act(async () => {
      root = createRoot(mount)
      setRoot(root)
      root.render(createElement(status.AvailabilityContext.Provider, { value: { teams: {} } },
        createElement(preview.default, { week: 16, away: { abbr: 'CIN' }, home: { abbr: 'IND' } })))
    })
    await act(async () => { await waitFor(() => document.querySelector('.pap-field')) })

    assert.match(document.querySelector('.pap-top')?.textContent || '', /Bengals offense/)
    assert.match(document.querySelector('.pap-top')?.textContent || '', /Colts defense/)
    assert.match(document.body.textContent, /Routes are illustrations/)
    assert.equal(document.body.textContent.includes('PREVIEW'), false)
    assert.match(document.body.textContent, /Likely CB Charvarius Ward/)
    assert.match(document.body.textContent, /Illustrative Cover 3 shell/)
    assert.equal(document.querySelector('.pap-unavailable')?.textContent.includes('unavailable'), true)
    assert.ok(document.querySelectorAll('.pap-zone').length >= 1)
    assert.ok(document.querySelectorAll('.pap-arrow').length >= 2)

    const redZone = [...document.querySelectorAll('button')].find(button => button.textContent === 'Red zone')
    await act(async () => { redZone.click() })
    assert.equal(redZone.getAttribute('aria-pressed'), 'true')
    assert.match(document.querySelector('.pap-field-title')?.textContent || '', /Red zone/)
    assert.ok(document.querySelector('.pap-endzone'))
    assert.equal(document.querySelector('.pap-stats')?.textContent.includes('End-zone targets'), true)

    const higgins = [...document.querySelectorAll('.pap-player')].find(button => button.getAttribute('aria-label')?.includes('Tee Higgins'))
    await act(async () => { higgins.click() })
    assert.equal(higgins.getAttribute('aria-pressed'), 'true')
    assert.match(document.querySelector('.pap-player-card')?.textContent || '', /Tee Higgins/)

    const rb = [...document.querySelectorAll('.pap-player')].find(button => button.getAttribute('aria-label')?.includes('Samaje Perine'))
    await act(async () => { rb.click() })
    assert.match(document.querySelector('.pap-player-card')?.textContent || '', /Samaje Perine/)
    assert.equal(document.querySelector('.pap-stats')?.textContent.includes('Carries'), true)
    assert.ok(document.querySelectorAll('.pap-run').length >= 2)
    assert.ok(document.querySelectorAll('.pap-arrow').length >= 2)

    const coverageSelect = [...document.querySelectorAll('select')].find(select => [...select.options].some(option => option.textContent === 'Cover 2'))
    await act(async () => {
      coverageSelect.value = 'COVER_2'
      coverageSelect.dispatchEvent(new window.Event('change', { bubbles: true }))
    })
    assert.equal(coverageSelect.value, 'COVER_2')
    assert.ok(document.querySelectorAll('.pap-zone').length >= 1)
    assert.equal(document.querySelectorAll('.pap-blitz-oval').length, 0)

    const blitz = [...document.querySelectorAll('button')].find(button => button.textContent === 'Blitz')
    await act(async () => { blitz.click() })
    assert.equal(blitz.getAttribute('aria-pressed'), 'true')
    assert.equal(document.querySelectorAll('.pap-blitz-oval').length, 2)

    const midfield = [...document.querySelectorAll('button')].find(button => button.textContent === 'Midfield')
    await act(async () => { midfield.click() })
    assert.match(document.querySelector('.pap-field-title')?.textContent || '', /Midfield/)

    const gameSelect = [...document.querySelectorAll('select')][0]
    await act(async () => {
      gameSelect.value = 'SF-KC'
      gameSelect.dispatchEvent(new window.Event('change', { bubbles: true }))
    })
    await act(async () => { await waitFor(() => document.querySelector('.pap-top')?.textContent.includes('49ers')) })
    assert.match(document.querySelector('.pap-top')?.textContent || '', /Chiefs defense/)

    const offenseSelect = [...document.querySelectorAll('select')][1]
    await act(async () => {
      offenseSelect.value = 'KC'
      offenseSelect.dispatchEvent(new window.Event('change', { bubbles: true }))
    })
    await act(async () => { await waitFor(() => document.querySelector('.pap-top')?.textContent.includes('Chiefs offense')) })
    assert.match(document.querySelector('.pap-top')?.textContent || '', /49ers defense/)
  })
})

test('live status removes a newly ruled-out starter and Week 17 play art can be built', () => {
  const cin = findSide(findGame(payload, 'CIN-IND'), 'CIN')
  const chase = cin.players.find(player => player.name === "Ja'Marr Chase")
  const book = availabilityBook({
    status: { teams: { CIN: { out: [{ id: chase.espnId, name: chase.name, status: 'Out' }] } } },
  })
  const filtered = withoutRuledOut(payload, book, splits)
  const next = findSide(findGame(filtered, 'CIN-IND'), 'CIN')
  assert.equal(next.players.some(player => player.name === "Ja'Marr Chase"), false)
  assert.ok(next.players.some(player => player.role === 'X'))

  const week17Zones = JSON.parse(readFileSync(new URL('../src/data/prop-zones-wk17.json', import.meta.url)))
  const week17Coverage = JSON.parse(readFileSync(new URL('../src/data/coverage-wk17.json', import.meta.url)))
  const week17 = buildPlayArtPayload({ week: 17, propZones: week17Zones, coverage: week17Coverage, splits: null })
  assert.ok(week17.games.length >= 1)
  const bal = findGame(week17, 'BAL-CIN')
  assert.ok(bal)
  assert.equal(findSide(bal, 'BAL').players.length >= 5, true)
  const week17Chase = week17Zones.matchupLab.games['BAL-CIN'].homeOffense.players.wrDeep
  assert.equal(week17Chase.name, "Ja'Marr Chase")
  assert.equal(week17Chase.primaryCorner, null)
  assert.equal(week17Coverage.games['WAS-JAX'] != null, true)
  assert.ok(findGame(week17, 'WSH-JAX'))
})
