import { access, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { chromium } from 'playwright'
import {
  BET_VIEWS,
  SELECTORS,
  SITE,
  archiveRecord,
  dialogTitleMatches,
  normalizePregameRow,
  readRenderedView,
  selectDueGames,
  viewSlug,
} from './archive-bets-plan.mjs'

const archive = process.argv[2]
const preview = process.env.ARCHIVE_PREVIEW === 'true'
const dialogShot = {
  animations: 'disabled',
  style: '.prop-overlay {position:absolute !important; align-items:start !important; overflow:visible !important} .prop-modal {max-height:none !important; height:auto !important; overflow:visible !important}',
}

async function saveView(locator, directory, name, screenshot = { animations: 'disabled' }) {
  await locator.evaluate(el => document.fonts.ready.then(() => {
    for (const detail of el.querySelectorAll('details')) detail.open = true
  }))
  const content = await locator.evaluate(readRenderedView)
  await locator.screenshot({ path: join(directory, `${name}.png`), ...screenshot })
  return { at: new Date().toISOString(), ...content }
}

async function openMilestones(page) {
  const button = page.getByRole('button', { name: /Milestones Drawer/ })
  if (!(await button.count())) return
  if ((await button.first().getAttribute('aria-expanded')) !== 'true') await button.first().click()
  await page.locator(SELECTORS.milestones).waitFor()
}

async function captureGame(page, game, directory) {
  const response = await page.goto(SITE, { timeout: 60_000, waitUntil: 'domcontentloaded' })
  const row = page.locator(`tr[data-game-id="${game.id}"][data-pregame="true"]`)
  await row.waitFor({ timeout: 180_000 })
  if (await row.getAttribute('data-kickoff') !== game.kickoff) throw new Error('Kickoff changed during capture')
  await page.waitForFunction(selector => {
    const feed = document.querySelector(selector)
    return feed && feed.textContent !== 'injury feed loading'
  }, SELECTORS.injuryFeed, { timeout: 30_000 })

  const captures = {}
  await openMilestones(page)
  const slate = page.locator(SELECTORS.slate)
  await slate.waitFor()
  captures.homepage = await saveView(slate, directory, 'homepage')
  const generator = page.locator(SELECTORS.generator)
  await generator.locator(SELECTORS.generatorResult).waitFor()
  captures.generator = await saveView(generator, directory, 'generator')

  await row.getByRole('button', { name: 'Explore', exact: true }).click()
  const dialog = page.locator(SELECTORS.dialog)
  await dialog.waitFor({ timeout: 180_000 })
  const title = await dialog.locator(SELECTORS.title).innerText()
  if (!dialogTitleMatches(title, game)) throw new Error(`Opened ${title.trim()} instead of ${game.away} at ${game.home}`)
  await dialog.locator(SELECTORS.betsNav).waitFor()
  await dialog.locator(SELECTORS.betsReady).waitFor({ timeout: 180_000 })

  for (const view of BET_VIEWS) {
    const slug = viewSlug(view.name)
    await dialog.getByRole('button', { name: view.name, exact: true }).click()
    await dialog.locator(view.ready).first().waitFor()
    captures[slug] = await saveView(dialog, directory, slug, dialogShot)
  }

  const savedAt = new Date().toISOString()
  await writeFile(join(directory, 'bets.json'), `${JSON.stringify(archiveRecord({
    preview,
    game,
    savedAt,
    site: SITE,
    deploymentCacheId: response?.headers()?.['x-vercel-id'] ?? null,
    assets: await page.locator('script[type="module"][src]').evaluateAll(scripts => scripts.map(script => script.src)),
    captures,
  }), null, 2)}\n`)
}

export async function main() {
  if (!archive) throw new Error('Pass the archive directory')
  const browser = await chromium.launch()
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    reducedMotion: 'reduce',
    timezoneId: 'America/New_York',
    // ESPN rejects the default headless Chromium user agent with HTTP 403.
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  })
  const failures = []
  try {
    await page.goto(SITE, { timeout: 60_000, waitUntil: 'domcontentloaded' })
    const rows = page.locator(SELECTORS.pregameRow)
    await rows.first().waitFor({ timeout: 180_000 })
    const games = selectDueGames((await rows.evaluateAll(items => items.map(row => ({
      id: row.dataset.gameId || '',
      kickoff: row.dataset.kickoff || '',
      away: row.dataset.away || '',
      home: row.dataset.home || '',
      awayAbbr: row.dataset.awayAbbr || '',
      homeAbbr: row.dataset.homeAbbr || '',
      modelPick: row.querySelector('.pick-readout')?.innerText || '',
    })))).map(normalizePregameRow), Date.now(), { preview })
    const due = preview ? games.slice(0, 1) : games
    if (preview && !due.length) throw new Error('No upcoming matchup available for preview')
    for (const game of due) {
      const destination = join(archive, game.id)
      if (await access(destination).then(() => true, () => false)) continue
      await mkdir(archive, { recursive: true })
      const directory = await mkdtemp(join(dirname(archive), '.bets-partial-'))
      try {
        await captureGame(page, game, directory)
        await rename(directory, destination)
        console.log(`Saved ${game.id}`)
      } catch (error) {
        failures.push(`${game.id}: ${error.message}`)
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    }
    if (failures.length) throw new Error(failures.join('\n'))
  } finally {
    await browser.close()
  }
}

await main()
