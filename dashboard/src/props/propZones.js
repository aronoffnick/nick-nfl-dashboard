export const TEAM_METRIC_PILLS = [
  ['passing_epa', 'Passing EPA'],
  ['passing_yards', 'Passing Yards/G'],
  ['receiving_tds', 'Receiving TDs/G'],
  ['rushing_yards', 'Rushing Yards/G'],
  ['rushing_tds', 'Rushing TDs/G'],
]

export const PLAYER_METRIC_PILLS = [
  ['receiving_yards', 'Receiving Yards'],
  ['receptions', 'Receptions'],
  ['rushing_yards', 'Rushing Yards'],
  ['passing_yards', 'Passing Yards'],
  ['tds', 'TDs'],
]

export const ZONE_METRIC_PILLS = [
  ['yards', 'Yards'],
  ['receptions', 'Receptions'],
  ['tds', 'TDs'],
]

export function isWeekStatsHash(hash) {
  const path = String(hash || '').replace(/^#/, '').split('?')[0].trim().toLowerCase()
  return path === 'week-stats' || path.startsWith('week-stats/')
}

export function weekStatsView(hash) {
  const path = String(hash || '').replace(/^#/, '').split('?')[0].trim().toLowerCase()
  if (path === 'week-stats/players' || path === 'week-stats/player-matchup') return 'players'
  return 'eruption'
}

const DARK_HEADLINE = {
  IND: '#7DD3FC',
  WSH: '#F87171',
  CHI: '#FDBA74',
  DAL: '#E5E7EB',
  NE: '#93C5FD',
  NYG: '#93C5FD',
  BAL: '#C4B5FD',
  MIN: '#C4B5FD',
  GB: '#86EFAC',
  PHI: '#5EEAD4',
  NYJ: '#6EE7B7',
  HOU: '#FCA5A5',
  ARI: '#FCA5A5',
  SF: '#FCA5A5',
  KC: '#FCA5A5',
  TB: '#FCA5A5',
  ATL: '#FCA5A5',
}

export function headlineColor(abbr, fallback) {
  const key = String(abbr || '').toUpperCase()
  return DARK_HEADLINE[key] || fallback || '#F8FAFC'
}

export const RANK_LEGEND = 'Capsules: #1 = best unit (fewest allowed on defense) · Zones: #1 = softest / most allowed'

export const TEAM_COLORS = {
  ARI: '#97233F', ATL: '#A71930', BAL: '#241773', BUF: '#00338D', CAR: '#0085CA',
  CHI: '#0B162A', CIN: '#FB4F14', CLE: '#FF3C00', DAL: '#869397', DEN: '#FB4F14',
  DET: '#0076B6', GB: '#203731', HOU: '#A71930', IND: '#002C5F', JAX: '#006778',
  KC: '#E31837', LAC: '#0080C6', LAR: '#003594', LV: '#A5ACAF', MIA: '#008E97',
  MIN: '#4F2683', NE: '#002244', NO: '#D3BC8D', NYG: '#0B2265', NYJ: '#125740',
  PHI: '#004C54', PIT: '#FFB612', SEA: '#69BE28', SF: '#AA0000', TB: '#D50A0A',
  TEN: '#4B92DB', WSH: '#5A1414', WAS: '#5A1414', LA: '#003594',
}

export function teamColor(abbr, fallback = '#1c2a34') {
  const key = String(abbr || '').trim().toUpperCase()
  return TEAM_COLORS[key] || fallback
}

export function playerInitials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(part => part && !/^(jr|sr|ii|iii|iv|v)\.?$/i.test(part))
  if (!parts.length) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
}

export function teamLogoUrl(abbr) {
  const key = String(abbr || '').trim().toLowerCase()
  return key ? `https://a.espncdn.com/i/teamlogos/nfl/500/${key}.png` : ''
}

export function heatColor(rank) {
  const n = Math.min(32, Math.max(1, Number(rank) || 32))
  const t = (n - 1) / 31
  const from = [76, 29, 149]
  const to = [237, 233, 254]
  const rgb = from.map((channel, i) => Math.round(channel + (to[i] - channel) * t))
  return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`
}

export function heatInk(rank) {
  return Number(rank) <= 18 ? '#f8f5ff' : '#2e1065'
}

export function formatStat(value, metric) {
  const n = Number(value)
  if (!Number.isFinite(n)) return '—'
  if (metric === 'passing_epa') return n.toFixed(2)
  if (String(metric).includes('td')) return n.toFixed(2)
  return n.toFixed(1)
}

export function gameKeyOf(away, home) {
  const alias = { WAS: 'WSH', LA: 'LAR', JAC: 'JAX' }
  const left = alias[String(away || '').toUpperCase()] || String(away || '').toUpperCase()
  const right = alias[String(home || '').toUpperCase()] || String(home || '').toUpperCase()
  return `${left}-${right}`
}

export function placeLabels(points, width, height, fontSize = 10) {
  const placed = []
  return [...points]
    .sort((a, b) => (b.priority || 0) - (a.priority || 0))
    .map(point => {
      const text = point.label || ''
      const tw = text.length * fontSize * 0.58
      const candidates = [
        [point.cx + 8, point.cy + 3],
        [point.cx - 8 - tw, point.cy + 3],
        [point.cx + 8, point.cy - 10],
        [point.cx - 8 - tw, point.cy - 10],
      ]
      for (const [x, y] of candidates) {
        const box = [x, y - fontSize, x + tw, y + 2]
        if (box[0] < 4 || box[2] > width - 4 || box[1] < 4 || box[3] > height - 4) continue
        if (placed.some(other => !(box[2] < other[0] || box[0] > other[2] || box[3] < other[1] || box[1] > other[3]))) continue
        placed.push(box)
        return { ...point, lx: x, ly: y }
      }
      return null
    })
    .filter(Boolean)
}
