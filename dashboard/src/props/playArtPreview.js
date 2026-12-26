export const PREVIEW_WEEK = 16
export const DEFAULT_GAME_KEY = 'CIN-IND'
export const DEFAULT_OFFENSE = 'CIN'

export function mostCommonCoverage(mix) {
  if (!mix || typeof mix !== 'object') return null
  let bestKey = null
  let bestRate = -1
  for (const [key, value] of Object.entries(mix)) {
    const rate = Number(value)
    if (!Number.isFinite(rate)) continue
    if (rate > bestRate) {
      bestKey = key
      bestRate = rate
    }
  }
  return bestKey
}

export function coverageRows(mix, coverages = []) {
  if (!mix) return []
  return coverages
    .map(item => ({
      key: item.key,
      label: item.label,
      scheme: item.scheme,
      rate: Number.isFinite(Number(mix[item.key])) ? Number(mix[item.key]) : null,
    }))
    .filter(row => row.rate != null)
    .sort((a, b) => b.rate - a.rate)
}

export function formatRate(rate) {
  const n = Number(rate)
  if (!Number.isFinite(n)) return 'Unavailable'
  return `${Math.round(n * 1000) / 10}%`
}

export function formatPctPoints(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 'Unavailable'
  return `${n.toFixed(1)}%`
}

export function formatStat(value, digits = 0) {
  if (value == null || value === '') return 'Unavailable'
  const n = Number(value)
  if (!Number.isFinite(n)) return 'Unavailable'
  return digits ? n.toFixed(digits) : String(Math.round(n) === n ? n : n.toFixed(digits))
}

export function findGame(payload, gameKey) {
  return (payload?.games || []).find(game => game.gameKey === gameKey) || null
}

export function findSide(game, offense) {
  return (game?.sides || []).find(side => side.offense === offense) || game?.sides?.[0] || null
}

export function defaultCoverageKey(side) {
  return mostCommonCoverage(side?.coverageMix)
}

export function playerById(side, playerId) {
  return (side?.players || []).find(player => player.id === playerId) || side?.players?.[0] || null
}

export function viewportLabel(viewport) {
  return viewport === 'red_zone'
    ? 'Red zone · opponent 20 into the end zone'
    : 'Midfield · own 30 to opponent 20'
}

export function playerStatRows(player, viewport) {
  const split = player?.splits?.[viewport] || null
  if (!player) return []
  if (!split) return [{ label: 'Viewport stats', value: 'Unavailable' }]
  if (player.position === 'QB') {
    return [
      ['Pass attempts', split.pass_attempts],
      ['Completions', split.completions],
      ['Pass yards', split.pass_yards],
      ['Pass TDs', split.pass_tds],
      ['INTs', split.ints],
      ['Sacks', split.sacks],
      ['Carries', split.carries],
      ['Rush yards', split.rush_yards],
    ].map(([label, value]) => ({ label, value: formatStat(value) }))
  }
  if (player.position === 'RB') {
    const rows = [
      ['Carries', split.carries],
      ['Rush yards', split.rush_yards],
      ['Rush TDs', split.rush_tds],
      ['Targets', split.targets],
      ['Receptions', split.receptions],
      ['Rec yards', split.rec_yards],
    ]
    if (viewport === 'red_zone') rows.push(['RZ carry share', split.rz_carry_share == null ? null : `${Math.round(split.rz_carry_share * 1000) / 10}%`])
    return rows.map(([label, value]) => ({ label, value: typeof value === 'string' ? value : formatStat(value) }))
  }
  const rows = [
    ['Targets', split.targets],
    ['Receptions', split.receptions],
    ['Rec yards', split.rec_yards],
    ['Rec TDs', split.rec_tds],
    ['Air yards', split.air_yards],
    ['YAC', split.yac],
  ]
  if (viewport === 'red_zone') {
    rows.push(['End-zone targets', split.end_zone_targets])
    rows.push(['RZ target share', split.rz_target_share == null ? null : `${Math.round(split.rz_target_share * 1000) / 10}%`])
  }
  return rows.map(([label, value]) => ({ label, value: typeof value === 'string' ? value : formatStat(value) }))
}

const ZONE_LIBRARY = {
  COVER_0: [
    { id: 'under-left', label: 'UNDER', x: 28, y: 58, rx: 16, ry: 10, roles: ['X', 'TE', 'RB', 'QB'] },
    { id: 'under-mid', label: 'BOX', x: 50, y: 62, rx: 14, ry: 9, roles: ['SL', 'TE', 'RB', 'QB'] },
    { id: 'under-right', label: 'UNDER', x: 72, y: 58, rx: 16, ry: 10, roles: ['Z', 'SL', 'RB'] },
  ],
  COVER_1: [
    { id: 'deep-mid', label: 'DEEP MIDDLE', x: 50, y: 22, rx: 28, ry: 12, roles: ['X', 'Z', 'SL', 'TE'] },
    { id: 'hook-left', label: 'HOOK', x: 32, y: 48, rx: 14, ry: 10, roles: ['X', 'TE'] },
    { id: 'hook-mid', label: 'MIDDLE', x: 50, y: 50, rx: 13, ry: 9, roles: ['SL', 'TE', 'RB'] },
    { id: 'hook-right', label: 'HOOK', x: 68, y: 48, rx: 14, ry: 10, roles: ['Z', 'SL'] },
    { id: 'flat-left', label: 'FLAT', x: 16, y: 62, rx: 12, ry: 8, roles: ['X', 'RB', 'TE'] },
    { id: 'flat-right', label: 'FLAT', x: 84, y: 62, rx: 12, ry: 8, roles: ['Z', 'RB'] },
  ],
  '2_MAN': [
    { id: 'deep-left', label: 'DEEP HALF', x: 30, y: 22, rx: 22, ry: 12, roles: ['X', 'TE', 'SL'] },
    { id: 'deep-right', label: 'DEEP HALF', x: 70, y: 22, rx: 22, ry: 12, roles: ['Z', 'SL'] },
    { id: 'under-left', label: 'MAN', x: 28, y: 52, rx: 14, ry: 9, roles: ['X', 'TE'] },
    { id: 'under-right', label: 'MAN', x: 72, y: 52, rx: 14, ry: 9, roles: ['Z', 'SL'] },
  ],
  COVER_2: [
    { id: 'deep-left', label: 'DEEP HALF', x: 30, y: 20, rx: 24, ry: 12, roles: ['X', 'TE', 'SL'] },
    { id: 'deep-right', label: 'DEEP HALF', x: 70, y: 20, rx: 24, ry: 12, roles: ['Z', 'SL'] },
    { id: 'hook-left', label: 'HOOK', x: 32, y: 46, rx: 14, ry: 10, roles: ['X', 'TE'] },
    { id: 'middle', label: 'MIDDLE', x: 50, y: 48, rx: 13, ry: 9, roles: ['SL', 'TE', 'RB', 'QB'] },
    { id: 'hook-right', label: 'HOOK', x: 68, y: 46, rx: 14, ry: 10, roles: ['Z', 'SL'] },
    { id: 'flat-left', label: 'FLAT', x: 15, y: 62, rx: 12, ry: 8, roles: ['X', 'TE', 'RB'] },
    { id: 'flat-right', label: 'FLAT', x: 85, y: 62, rx: 12, ry: 8, roles: ['Z', 'RB'] },
  ],
  COVER_3: [
    { id: 'deep-left', label: 'DEEP THIRD', x: 22, y: 20, rx: 18, ry: 12, roles: ['X', 'TE'] },
    { id: 'deep-mid', label: 'DEEP MIDDLE', x: 50, y: 18, rx: 18, ry: 12, roles: ['SL', 'TE', 'Z', 'X'] },
    { id: 'deep-right', label: 'DEEP THIRD', x: 78, y: 20, rx: 18, ry: 12, roles: ['Z', 'SL'] },
    { id: 'curl-left', label: 'CURL', x: 28, y: 48, rx: 14, ry: 9, roles: ['X', 'TE'] },
    { id: 'hook', label: 'HOOK', x: 50, y: 50, rx: 13, ry: 9, roles: ['SL', 'RB', 'QB'] },
    { id: 'curl-right', label: 'CURL', x: 72, y: 48, rx: 14, ry: 9, roles: ['Z', 'SL'] },
    { id: 'flat-left', label: 'FLAT', x: 15, y: 62, rx: 12, ry: 8, roles: ['X', 'RB', 'TE'] },
    { id: 'flat-right', label: 'FLAT', x: 85, y: 62, rx: 12, ry: 8, roles: ['Z', 'RB'] },
  ],
  COVER_4: [
    { id: 'q-left', label: 'QUARTER', x: 18, y: 22, rx: 14, ry: 11, roles: ['X'] },
    { id: 'q-mid-left', label: 'QUARTER', x: 40, y: 20, rx: 14, ry: 11, roles: ['TE', 'SL', 'X'] },
    { id: 'q-mid-right', label: 'QUARTER', x: 60, y: 20, rx: 14, ry: 11, roles: ['SL', 'Z'] },
    { id: 'q-right', label: 'QUARTER', x: 82, y: 22, rx: 14, ry: 11, roles: ['Z'] },
    { id: 'under-left', label: 'UNDER', x: 30, y: 52, rx: 15, ry: 9, roles: ['X', 'TE', 'RB'] },
    { id: 'under-right', label: 'UNDER', x: 70, y: 52, rx: 15, ry: 9, roles: ['Z', 'SL', 'RB'] },
  ],
  COVER_6: [
    { id: 'q-left', label: 'QUARTER', x: 22, y: 22, rx: 15, ry: 11, roles: ['X', 'TE'] },
    { id: 'q-mid', label: 'QUARTER', x: 46, y: 20, rx: 15, ry: 11, roles: ['SL', 'TE', 'X'] },
    { id: 'half-right', label: 'DEEP HALF', x: 74, y: 20, rx: 20, ry: 12, roles: ['Z', 'SL'] },
    { id: 'under-left', label: 'UNDER', x: 30, y: 52, rx: 15, ry: 9, roles: ['X', 'TE', 'RB'] },
    { id: 'flat-right', label: 'FLAT', x: 84, y: 60, rx: 12, ry: 8, roles: ['Z', 'RB'] },
  ],
}

export function relevantZones(coverageKey, player, viewport) {
  const zones = ZONE_LIBRARY[coverageKey] || []
  const role = player?.role
  const matched = zones.filter(zone => !role || zone.roles.includes(role))
  const scaleY = viewport === 'red_zone' ? 0.78 : 1
  const shiftY = viewport === 'red_zone' ? 8 : 0
  return matched.map(zone => ({
    ...zone,
    y: Math.min(70, zone.y * scaleY + shiftY),
    ry: viewport === 'red_zone' ? Math.max(6, zone.ry * 0.82) : zone.ry,
  }))
}

export function playerAnchor(player, viewport) {
  const red = viewport === 'red_zone'
  const los = red ? 64 : 58
  const map = {
    X: { x: 18, y: los },
    TE: { x: 34, y: los },
    SL: { x: 60, y: red ? 65 : 60 },
    Z: { x: 82, y: los },
    RB: { x: 58, y: red ? 82 : 74 },
    QB: { x: 42, y: red ? 88 : 86 },
  }
  return map[player?.role] || { x: 50, y: los }
}

export function illustratedRoutes(player, viewport) {
  if (!player) return []
  const origin = playerAnchor(player, viewport)
  const deep = viewport === 'red_zone' ? 18 : 12
  const mid = viewport === 'red_zone' ? 34 : 30
  const short = viewport === 'red_zone' ? 48 : 44
  const role = player.role
  if (role === 'X') {
    return [
      { id: 'go', label: 'Go', d: `M ${origin.x} ${origin.y} L ${origin.x} ${deep}` },
      { id: 'slant', label: 'Slant', d: `M ${origin.x} ${origin.y} L ${origin.x + 16} ${mid}` },
      { id: 'out', label: 'Out', d: `M ${origin.x} ${origin.y} L ${origin.x} ${short} L ${Math.max(4, origin.x - 6)} ${short}` },
    ]
  }
  if (role === 'Z') {
    return [
      { id: 'go', label: 'Go', d: `M ${origin.x} ${origin.y} L ${origin.x} ${deep}` },
      { id: 'dig', label: 'Dig', d: `M ${origin.x} ${origin.y} L ${origin.x} ${mid} L ${origin.x - 18} ${mid}` },
      { id: 'comeback', label: 'Comeback', d: `M ${origin.x} ${origin.y} L ${origin.x} ${short} L ${origin.x + 5} ${short + 6}` },
    ]
  }
  if (role === 'SL') {
    return [
      { id: 'seam', label: 'Seam', d: `M ${origin.x} ${origin.y} L ${origin.x - 4} ${deep + 4}` },
      { id: 'option', label: 'Option', d: `M ${origin.x} ${origin.y} L ${origin.x} ${mid} L ${origin.x + 10} ${mid - 4}` },
      { id: 'sit', label: 'Sit', d: `M ${origin.x} ${origin.y} L ${origin.x - 8} ${short}` },
    ]
  }
  if (role === 'TE') {
    return [
      { id: 'seam', label: 'Seam', d: `M ${origin.x} ${origin.y} L ${origin.x + 6} ${deep + 8}` },
      { id: 'out', label: 'Out', d: `M ${origin.x} ${origin.y} L ${origin.x} ${short} L ${origin.x - 12} ${short}` },
      { id: 'flat', label: 'Flat', d: `M ${origin.x} ${origin.y} L ${origin.x - 10} ${origin.y - 4}` },
    ]
  }
  if (role === 'RB') {
    return [
      { id: 'inside', label: 'Inside', d: `M ${origin.x} ${origin.y} L ${origin.x} ${short}` },
      { id: 'swing-left', label: 'Swing L', d: `M ${origin.x} ${origin.y} C ${origin.x - 18} ${origin.y - 2}, ${origin.x - 28} ${short + 6}, ${origin.x - 32} ${short}` },
      { id: 'swing-right', label: 'Swing R', d: `M ${origin.x} ${origin.y} C ${origin.x + 18} ${origin.y - 2}, ${origin.x + 28} ${short + 6}, ${origin.x + 32} ${short}` },
    ]
  }
  return [
    { id: 'keep', label: 'Keep', d: `M ${origin.x} ${origin.y} L ${origin.x + 10} ${origin.y - 8}` },
    { id: 'scramble', label: 'Scramble', d: `M ${origin.x} ${origin.y} L ${origin.x - 12} ${short + 4}` },
  ]
}

export function coverageLabel(coverages, key) {
  return coverages?.find(item => item.key === key)?.label || key || 'Unavailable'
}
