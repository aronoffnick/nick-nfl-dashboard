export const BET_VIEWS = ['parlays', 'projections', 'touchdowns', 'flyers']
export const STAT_VIEWS = ['scatter', 'coverage', 'stocks', 'history', 'zones', 'eruption', 'players']

const ALIAS = {
  scatter: ['stats', 'scatter'],
  coverage: ['stats', 'coverage'],
  'coverage-breakdown': ['stats', 'coverage'],
  'coverage breakdown': ['stats', 'coverage'],
  history: ['stats', 'history'],
  'recent-opponents': ['stats', 'history'],
  'recent opponents': ['stats', 'history'],
  stocks: ['stats', 'stocks'],
  'stat-metrics': ['stats', 'stocks'],
  'stat metrics': ['stats', 'stocks'],
  zones: ['stats', 'zones'],
  'field-zones': ['stats', 'zones'],
  'field zones': ['stats', 'zones'],
  eruption: ['stats', 'eruption'],
  players: ['stats', 'players'],
  bets: ['bets', 'parlays'],
  generator: ['bets', 'parlays'],
  'bets/generator': ['bets', 'parlays'],
  'flyers-weekly': ['bets', 'flyers'],
  parlays: ['bets', 'parlays'],
  script: ['bets', 'parlays'],
  'bets/script': ['bets', 'parlays'],
  'game script': ['bets', 'parlays'],
  'game-script': ['bets', 'parlays'],
  projections: ['bets', 'projections'],
  touchdowns: ['bets', 'touchdowns'],
}

const TEAM = { WAS: 'WSH', WSH: 'WSH', LA: 'LAR', LAR: 'LAR', JAC: 'JAX', JAX: 'JAX' }

const VIEW_LABEL = {
  parlays: 'Parlays',
  projections: 'Player Projections',
  touchdowns: 'Touchdowns',
  flyers: 'Flyers',
  scatter: 'Scatter Plot',
  coverage: 'Coverage',
  stocks: 'Stat Metrics',
  history: 'Opponents',
  zones: 'Field Zones',
  eruption: 'Team Eruption Scatter',
  players: 'Player Matchup Scatter',
}

export function canonTeam(abbr) {
  const key = String(abbr || '').trim().toUpperCase()
  return TEAM[key] || key
}

export function gameSlug(away, home) {
  const left = canonTeam(away)
  const right = canonTeam(home)
  if (!/^[A-Z]{2,3}$/.test(left) || !/^[A-Z]{2,3}$/.test(right)) return null
  return `${left}-${right}`
}

export function parseGameSlug(value) {
  const text = String(value || '').trim().toUpperCase().replace(/\s+/g, '')
  const match = text.match(/^([A-Z]{2,3})(?:@|-|VS)([A-Z]{2,3})$/)
  if (!match) return null
  return gameSlug(match[1], match[2])
}

function splitHash(hash) {
  const raw = String(hash || '').replace(/^#/, '').trim()
  const cut = raw.indexOf('?')
  const path = (cut === -1 ? raw : raw.slice(0, cut)).replace(/\+/g, ' ')
  const query = cut === -1 ? '' : raw.slice(cut + 1)
  return { path, query }
}

function gameFromQuery(query) {
  if (!query) return null
  return parseGameSlug(new URLSearchParams(query).get('game'))
}

function resolveKnown(raw) {
  const text = String(raw || '').trim().toLowerCase()
  if (!text) return { tab: 'bets', view: 'parlays' }
  const [main, sub] = text.split('/')
  if (main === 'bets' && BET_VIEWS.includes(sub)) return { tab: 'bets', view: sub }
  if (main === 'stats' && STAT_VIEWS.includes(sub)) return { tab: 'stats', view: sub }
  if (main === 'stats') return { tab: 'stats', view: 'scatter' }
  if (ALIAS[text]) {
    const [tab, view] = ALIAS[text]
    return { tab, view }
  }
  return { tab: 'bets', view: 'parlays' }
}

function viewFromLeaf(leaf) {
  const name = String(leaf || 'parlays').trim().toLowerCase()
  if (BET_VIEWS.includes(name)) return { tab: 'bets', view: name }
  if (STAT_VIEWS.includes(name)) return { tab: 'stats', view: name }
  return resolveKnown(name)
}

export function parseMatchupHash(hash) {
  const { path, query } = splitHash(hash)
  const fromQuery = gameFromQuery(query)
  const parts = path.split('/').filter(Boolean)
  const main = (parts[0] || '').toLowerCase()
  if (main === 'matchup' && parts[1]) {
    const base = viewFromLeaf(parts[2] || 'parlays')
    return { ...base, game: parseGameSlug(parts[1]) || fromQuery }
  }
  return { ...resolveKnown(path.toLowerCase()), game: fromQuery }
}

export function formatMatchupHash(tab, view, game) {
  const base = `#${tab}/${view}`
  const slug = parseGameSlug(game)
  return slug ? `${base}?game=${slug}` : base
}

export function isSharedMatchupHash(hash) {
  const { path } = splitHash(hash)
  const key = path.trim().toLowerCase()
  if (!key) return false
  if (key === 'flyers' || key === 'week-touchdowns' || key === 'parlay-generator') return false
  if (key.startsWith('matchup/')) return true
  if (key === 'bets' || key.startsWith('bets/') || key === 'stats' || key.startsWith('stats/')) return true
  return Boolean(ALIAS[key])
}

export function matchupViewLabel(view) {
  return VIEW_LABEL[view] || 'Parlays'
}

export function findMatchup(matchups, slug) {
  const target = parseGameSlug(slug)
  if (!target) return null
  return (matchups || []).find(game => gameSlug(game?.away?.abbr || game?.away, game?.home?.abbr || game?.home) === target) || null
}

export function easternWeekday(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'long' })
}

export function sundayMatchups(matchups) {
  return (matchups || [])
    .filter(game => easternWeekday(game?.date) === 'Sunday')
    .sort((a, b) => new Date(a.date) - new Date(b.date))
}
