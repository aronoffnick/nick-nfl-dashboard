import { access, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'

const site = 'https://nick-nfl-dashboard.vercel.app/'
const archive = process.argv[2]
const preview = process.env.ARCHIVE_PREVIEW === 'true'
const views = ['Parlays', 'Player Projections', 'Touchdowns', 'Flyers']
const browser = await chromium.launch()
const page = await browser.newPage({
  viewport: { width: 1440, height: 1000 },
  reducedMotion: 'reduce',
  timezoneId: 'America/New_York',
})
const captureWindow = 30 * 60_000

async function saveView(locator, directory, name) {
  await locator.evaluate(el => document.fonts.ready.then(() => {
    for (const detail of el.querySelectorAll('details')) detail.open = true
  }))
  const content = await locator.evaluate(el => {
    const text = node => node.innerText.trim()
    const groups = selector => [...el.querySelectorAll(selector)]
      .filter(node => node.getClientRects().length)
      .map(text)
    return {
      text: text(el),
      cards: groups('article'),
      lists: [...el.querySelectorAll('ol, ul')]
        .filter(node => node.getClientRects().length)
        .map(list => [...list.children].map(text)),
      tables: [...el.querySelectorAll('table')]
        .filter(node => node.getClientRects().length)
        .map(table => [...table.rows].map(row => [...row.cells].map(text))),
    }
  })
  await locator.screenshot({
    path: join(directory, name + '.png'),
    animations: 'disabled',
    style: '.prop-overlay {position:absolute !important; align-items:start !important; overflow:visible !important} .prop-modal {max-height:none !important; height:auto !important; overflow:visible !important}',
  })
  return { at: new Date().toISOString(), ...content }
}

try {
  await page.goto(site, { timeout: 45_000 })
  const rows = page.locator('tr[data-game-id][data-kickoff][data-pregame=true]')
  await rows.first().waitFor({ timeout: 100_000 })
  const games = await rows.evaluateAll(items => items.map(row => ({
    id: row.dataset.gameId,
    kickoff: row.dataset.kickoff,
    matchup: [row.cells[4].innerText, row.cells[6].innerText],
    modelPick: row.querySelector('.pick-readout').innerText,
  })))
  const due = games.filter(game => {
    const remaining = Date.parse(game.kickoff) - Date.now()
    return /^\d+$/.test(game.id) && remaining > 0 && (preview || remaining <= captureWindow)
  }).sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff))
  const failures = []
  for (const game of preview ? due.slice(0, 1) : due) {
    const kickoff = Date.parse(game.kickoff)
    const destination = join(archive, game.id)
    if (await access(destination).then(() => true, () => false)) continue
    const directory = await mkdtemp(join(tmpdir(), 'nfl-bets-'))
    try {
      const captures = {}
      const response = await page.goto(site, { timeout: 45_000 })
      const currentRow = page.locator(`tr[data-game-id="${game.id}"][data-pregame=true]`)
      await currentRow.waitFor({ timeout: 100_000 })
      if (Date.parse(await currentRow.getAttribute('data-kickoff')) !== kickoff) {
        throw new Error('Kickoff changed during capture')
      }
      const generator = page.locator('#parlay-generator')
      await page.waitForFunction(() => {
        const feed = document.querySelector('.injury-feed')
        return feed && feed.textContent !== 'injury feed loading'
      }, null, { timeout: 30_000 })
      await generator.locator('#parlay-result').waitFor()
      captures.generator = await saveView(generator, directory, 'generator')
      await currentRow.getByRole('button', { name: 'Explore' }).click()
      const dialog = page.locator(`.prop-modal[data-game-id="${game.id}"][data-bets-ready="true"]`)
      await dialog.waitFor({ timeout: 100_000 })
      for (const name of views) {
        await dialog.getByRole('button', { name, exact: true }).click()
        const slug = name.toLowerCase().replaceAll(' ', '-')
        captures[slug] = await saveView(dialog, directory, slug)
      }
      const savedAt = new Date().toISOString()
      if (Date.parse(savedAt) >= kickoff) throw new Error('Capture did not finish before kickoff')
      await writeFile(join(directory, 'bets.json'), JSON.stringify({
        preview, ...game, savedAt, minutesBeforeKickoff: (kickoff - Date.parse(savedAt)) / 60_000,
        url: site, deploymentCacheId: response?.headers()['x-vercel-id'] ?? null,
        assets: await page.locator('script[type="module"][src]').evaluateAll(scripts => scripts.map(script => script.src)),
        captures,
      }, null, 2) + '\n')
      await mkdir(archive, { recursive: true })
      await rename(directory, destination)
      console.log(`Saved ${game.id}`)
    } catch (error) {
      failures.push(`${game.id}: ${error.message}`)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }
  if (preview && !due.length) throw new Error('No upcoming matchup available for preview')
  if (failures.length) throw new Error(failures.join('\n'))
} finally {
  await browser.close()
}
