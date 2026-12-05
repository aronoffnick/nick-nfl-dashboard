// Pure planning for the pregame Bets archive. The Playwright runner imports this.
// Selectors match the Matchups homepage and the four Bets tabs on current main.
// The modal is identified without attributes on MatchupExplorer.

export const SITE = 'https://nick-nfl-dashboard.vercel.app/'
export const CAPTURE_WINDOW_MS = 30 * 60_000

export const BET_VIEWS = [
  { id: 'parlays', name: 'Parlays', ready: 'section.parlays-section' },
  { id: 'projections', name: 'Player Projections', ready: '.projection-sort' },
  { id: 'touchdowns', name: 'Touchdowns', ready: 'section.td-board' },
  { id: 'flyers', name: 'Matchup themes', ready: 'section.flyers-section' },
]

export const SELECTORS = {
  pregameRow: 'tr[data-game-id][data-kickoff][data-pregame="true"]',
  pick: '.pick-readout',
  dialog: '.prop-modal[role="dialog"]',
  title: '#prop-title',
  betsNav: 'nav[aria-label="Bets views"]',
  betsReady: 'section.parlays-section',
  generator: '#parlay-generator',
  generatorResult: '#parlay-result',
  slate: '.slate-stack',
  milestones: '#milestones-drawer',
  injuryFeed: '.injury-feed',
}

export function viewSlug(name) {
  return String(name).toLowerCase().replaceAll(' ', '-')
}

export function scoreboardDue(events, now, windowMs = CAPTURE_WINDOW_MS) {
  return (events || []).some(event => {
    const remaining = Date.parse(event?.date) - now
    return event?.status?.type?.state === 'pre' && remaining > 0 && remaining <= windowMs
  })
}

export function normalizePregameRow(row) {
  const id = String(row?.id || '')
  const away = String(row?.away || '').trim()
  const home = String(row?.home || '').trim()
  const kickoff = String(row?.kickoff || '')
  if (!/^\d+$/.test(id)) throw new Error(`Game id is not an ESPN id: ${id || '(blank)'}`)
  if (!Number.isFinite(Date.parse(kickoff))) throw new Error(`Kickoff is not a time: ${kickoff || '(blank)'}`)
  if (!away || !home) throw new Error(`Matchup names missing for ${id}`)
  if (!String(row?.modelPick || '').trim()) throw new Error(`Model pick missing for ${id}`)
  return {
    id,
    kickoff,
    away,
    home,
    awayAbbr: String(row?.awayAbbr || '').trim(),
    homeAbbr: String(row?.homeAbbr || '').trim(),
    matchup: [away, home],
    modelPick: String(row.modelPick).trim(),
  }
}

export function selectDueGames(games, now, { preview = false, windowMs = CAPTURE_WINDOW_MS } = {}) {
  return [...games].filter(game => {
    const remaining = Date.parse(game.kickoff) - now
    return remaining > 0 && (preview || remaining <= windowMs)
  }).sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff))
}

export function dialogTitleMatches(title, game) {
  const text = String(title || '').replace(/\s+/g, ' ').trim()
  return text.includes(`${game.away} at ${game.home}`)
}

export function archiveRecord({ preview, game, savedAt, site, deploymentCacheId, assets, captures }) {
  const kickoff = Date.parse(game.kickoff)
  const saved = Date.parse(savedAt)
  if (!Number.isFinite(saved) || saved >= kickoff) throw new Error('Capture did not finish before kickoff')
  return {
    preview: Boolean(preview),
    ...game,
    savedAt,
    minutesBeforeKickoff: (kickoff - saved) / 60_000,
    url: site,
    deploymentCacheId: deploymentCacheId ?? null,
    assets,
    captures,
  }
}

// Runs in the page. Keep it free of closures so Playwright can serialize it.
export function readRenderedView(el) {
  const text = node => node.innerText.trim()
  const visible = node => node.getClientRects().length > 0
  return {
    text: text(el),
    cards: [...el.querySelectorAll('article')].filter(visible).map(text),
    lists: [...el.querySelectorAll('ol, ul')].filter(visible).map(list => [...list.children].map(text)),
    tables: [...el.querySelectorAll('table')].filter(visible).map(table => [...table.rows].map(row => [...row.cells].map(text))),
  }
}
