import assert from 'node:assert/strict'
import test from 'node:test'
import { Window } from 'happy-dom'
import { createServer } from 'vite'
import { readFileSync } from 'node:fs'
import { AvailabilityContext } from '../src/props/statusContext.js'
import { RANK_LEGEND } from '../src/props/propZones.js'

const payload = JSON.parse(readFileSync(new URL('../src/data/prop-zones-wk16.json', import.meta.url)))
const css = readFileSync(new URL('../src/props/propZones.css', import.meta.url), 'utf8')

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

test('Matchup Lab v2 legend, toggles, expansion, and headshot fallback', async () => {
  assert.match(css, /\.lab-band-deep\{[^}]*min-height:146px/)
  assert.match(css, /\.lab-backfield\{[^}]*min-height:108px/)
  assert.match(css, /\.lab-tactical-footer\{/)
  assert.equal(css.includes('.lab-tactical-pills{position:relative'), false)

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
      createElement(lab.default, { key: 'CIN-IND', week: 16, away: { abbr: 'CIN' }, home: { abbr: 'IND' } }),
      createElement(avatar.default, {
        name: 'Jack Strand',
        url: 'https://a.espncdn.com/i/headshots/nfl/players/full/5344782.png',
        team: 'NYJ',
      }),
    )
    let root
    await act(async () => { root = createRoot(mount); setRoot(root); root.render(tree) })
    await act(async () => { await waitFor(() => document.querySelector('.matchup-lab')) })

    assert.equal(document.querySelector('.lab-rank-legend')?.textContent, RANK_LEGEND)
    assert.ok([...document.querySelectorAll('.lab-role')].some(node => node.textContent === 'WR1'))
    assert.ok(document.querySelector('.lab-band-deep'))

    const tactical = [...document.querySelectorAll('button')].find(button => button.textContent === 'Tactical Overlay: Blitz & Box')
    const backups = [...document.querySelectorAll('button')].find(button => button.textContent === 'Show Backups')
    assert.equal(tactical.getAttribute('aria-pressed'), 'false')
    assert.equal(backups.getAttribute('aria-pressed'), 'false')
    assert.equal(document.querySelector('.lab-tactical'), null)
    assert.equal(document.querySelector('.lab-tactical-footer'), null)
    assert.equal(document.querySelector('.lab-backups'), null)
    assert.equal(document.querySelector('.lab-expand'), null)

    await act(async () => { tactical.click() })
    assert.equal(tactical.getAttribute('aria-pressed'), 'true')
    const field = document.querySelector('.lab-field')
    const board = document.querySelector('.lab-board')
    const footer = document.querySelector('.lab-tactical-footer')
    const los = document.querySelector('.lab-los')
    const svg = document.querySelector('.lab-tactical')
    assert.ok(svg)
    assert.ok(footer)
    assert.equal(field.querySelector('.lab-tactical-pills'), null)
    assert.equal(field.querySelector('.lab-tactical-footer'), null)
    assert.equal(los.nextElementSibling?.classList.contains('lab-tactical-pills'), false)
    assert.ok(board.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING)
    assert.equal(document.querySelectorAll('.lab-oval-deep').length, 2)
    assert.equal(document.querySelectorAll('.lab-oval-mid').length, 3)
    assert.equal(document.querySelectorAll('.lab-oval-short').length, 2)
    assert.equal(document.querySelectorAll('.lab-oval-box').length, 1)
    assert.equal(document.querySelectorAll('.lab-oval-edge').length, 2)
    assert.equal(document.querySelectorAll('.lab-blitz-arrows path').length, 2)
    assert.match(svg.textContent, /1-HIGH 47\.8%/)
    assert.match(svg.textContent, /2-HIGH 46\.7%/)
    assert.match(footer.textContent, /Blitz Rate: 21\.1% \(#31\)/)
    assert.match(footer.textContent, /Heavy Box: 8\.6% \(#11\)/)
    assert.match(footer.textContent, /Pressure Rate: 23\.2% \(#20\)/)
    assert.match(footer.textContent, /RZ \/ I10 \/ I5 TD Allowed: 69% \/ 61% \/ 75%/)
    assert.match(footer.textContent, /Man 22\.7%/)
    assert.match(footer.textContent, /Zone 70\.3%/)
    assert.match(footer.textContent, /1-High 47\.8%/)
    assert.match(footer.textContent, /2-High 46\.7%/)
    assert.match(footer.textContent, /WR 8\.9 YPT/)
    assert.ok(document.querySelector('.lab-coverage-strip'))
    assert.ok(document.querySelector('.lab-ypt-strip'))
    assert.match(footer.textContent, /COVERAGE SCHEME/)
    assert.match(footer.textContent, /POSITIONAL YPT ALLOWED/)
    assert.match(document.querySelector('.lab-provenance')?.textContent || '', /Sharp Football \(Updated Dec 15\)/)
    assert.match(document.querySelector('.lab-provenance')?.textContent || '', /SumerSports \(2026\)/)
    assert.match(document.querySelector('.lab-provenance')?.textContent || '', /Likely WR\/CB: Edgehalla \(Week 16 2026\)/)
    assert.equal(svg.getAttribute('data-blitz-rate'), '21.11')
    assert.ok(Number(svg.getAttribute('data-blitz-emphasis')) < 0.35)
    assert.ok(Number(document.querySelector('.lab-oval-edge').getAttribute('rx')) < 82)
    assert.ok(Number(document.querySelector('.lab-blitz-arrows path').getAttribute('stroke-width')) < 1.8)

    await act(async () => { backups.click() })
    assert.equal(backups.getAttribute('aria-pressed'), 'true')
    assert.ok(document.querySelector('.lab-backups'))
    assert.ok(document.querySelectorAll('.lab-backup-zone li').length >= 3)
    assert.ok(footer.compareDocumentPosition(document.querySelector('.lab-backups')) & Node.DOCUMENT_POSITION_FOLLOWING)

    const chase = [...document.querySelectorAll('.lab-prop-toggle')].find(button => button.textContent.includes("Ja'Marr Chase"))
    await act(async () => { chase.click() })
    assert.ok(document.querySelector('.lab-expand')?.textContent.includes('RZ / I10 / I5'))
    assert.ok(document.querySelector('.lab-expand')?.textContent.includes('NGS'))
    assert.ok(document.querySelector('.lab-expand')?.textContent.includes('Route Efficiency (SumerSports)'))
    assert.ok(document.querySelector('.lab-expand')?.textContent.includes('YPRR 2.58'))
    assert.ok(document.querySelector('.lab-expand')?.textContent.includes('TPRR 0.29'))
    assert.ok(document.querySelector('.lab-expand')?.textContent.includes('Routes 503'))
    assert.ok(document.querySelector('.lab-expand')?.textContent.includes('Likely Primary CB (Edgehalla)'))
    assert.ok(document.querySelector('.lab-expand')?.textContent.includes('Likely CB: Charvarius Ward'))
    assert.ok(document.querySelector('.lab-expand')?.textContent.includes('7.3 YPT'))
    assert.ok(document.querySelector('.lab-expand')?.textContent.includes('79.7 rtg'))
    assert.ok(document.querySelector('.lab-expand')?.textContent.includes('51 tgt'))
    assert.ok(document.querySelector('.lab-expand')?.textContent.includes('#12/176'))
    assert.ok(document.querySelector('.lab-expand')?.textContent.includes('Left outside'))
    assert.equal(payload.matchupLab.games['CIN-IND'].awayOffense.players.wrDeep.primaryCorner.name, 'Charvarius Ward')

    const img = [...document.querySelectorAll('img.lab-avatar')].find(node => node.getAttribute('src')?.includes('5344782'))
    assert.ok(img)
    await act(async () => { img.dispatchEvent(new window.Event('error')) })
    const fallback = [...document.querySelectorAll('.lab-avatar-fallback')].find(node => node.textContent === 'JS')
    assert.ok(fallback)
    assert.equal(payload.matchupLab.games['CIN-IND'].awayOffense.players.wrDeep.name, "Ja'Marr Chase")
    assert.equal(payload.matchupLab.games['CIN-IND'].awayOffense.tacticalOverlay.blitzRatePct, 21.11)

    const minTree = createElement(AvailabilityContext.Provider, { value: { teams: {} } },
      createElement(lab.default, { key: 'WSH-MIN', week: 16, away: { abbr: 'WSH' }, home: { abbr: 'MIN' } }),
    )
    await act(async () => { root.render(minTree) })
    await act(async () => { await waitFor(() => document.querySelector('.matchup-lab')?.textContent.includes('WSH')) })
    const minTactical = [...document.querySelectorAll('button')].find(button => button.textContent === 'Tactical Overlay: Blitz & Box')
    assert.equal(minTactical.getAttribute('aria-pressed'), 'false')
    await act(async () => { minTactical.click() })
    const minSvg = document.querySelector('.lab-tactical')
    const minPills = document.querySelector('.lab-tactical-footer')?.textContent || ''
    assert.match(minPills, /Blitz Rate: 67\.0% \(#1\)/)
    assert.match(minPills, /Heavy Box: 11\.7% \(#6\)/)
    assert.match(minPills, /Pressure Rate: 35\.3% \(#1\)/)
    assert.match(minPills, /RZ \/ I10 \/ I5 TD Allowed: 53% \/ 57% \/ 75%/)
    assert.match(minPills, /Man 7\.5%/)
    assert.match(minPills, /Zone 84\.6%/)
    assert.match(minPills, /1-High 31\.0%/)
    assert.match(minPills, /2-High 63\.6%/)
    assert.match(minPills, /Slot /)
    assert.equal(minSvg.getAttribute('data-blitz-rate'), '67.02')
    assert.equal(minSvg.getAttribute('data-shell'), 'split')
    assert.match(minSvg.textContent, /2-HIGH 63\.6%/)
    assert.equal(document.querySelectorAll('.lab-oval-deep').length, 2)
    assert.ok(Number(minSvg.getAttribute('data-blitz-emphasis')) > 0.9)
    assert.ok(Number(document.querySelector('.lab-oval-edge').getAttribute('rx')) > 88)
    assert.ok(Number(document.querySelector('.lab-blitz-arrows path').getAttribute('stroke-width')) > 2.3)
    assert.equal(payload.matchupLab.games['WSH-MIN'].awayOffense.tacticalOverlay.blitzRatePct, 67.02)

    const diggs = [...document.querySelectorAll('.lab-prop-toggle')].find(button => button.textContent.includes('Stefon Diggs'))
    await act(async () => { diggs.click() })
    assert.ok(document.querySelector('.lab-expand')?.textContent.includes('Likely CB: Byron Murphy Jr.'))
    assert.ok(document.querySelector('.lab-expand')?.textContent.includes('Slot'))
    assert.ok(document.querySelector('.lab-expand')?.textContent.includes('6.4 YPT'))
    assert.ok(document.querySelector('.lab-expand')?.textContent.includes('54.7 rtg'))
    assert.ok(document.querySelector('.lab-expand')?.textContent.includes('71 tgt'))
    assert.ok(document.querySelector('.lab-expand')?.textContent.includes('#107/176'))
    assert.ok(document.querySelector('.lab-expand')?.textContent.includes('YPRR 1.79'))
    assert.equal(payload.matchupLab.games['WSH-MIN'].awayOffense.players.wrMid.primaryCorner.name, 'Byron Murphy Jr.')
  })
})
