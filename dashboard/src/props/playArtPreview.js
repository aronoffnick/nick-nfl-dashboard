export function gameKeyOf(away, home) {
  const alias = { WAS: 'WSH', LA: 'LAR', JAC: 'JAX' }
  const canon = value => {
    const key = String(value || '').toUpperCase()
    return alias[key] || key
  }
  const left = canon(away)
  const right = canon(home)
  return left && right ? `${left}-${right}` : null
}

export function openingGameKey(payload, preferredKey, now = Date.now()) {
  if (preferredKey && findGame(payload, preferredKey)) return preferredKey
  const games = payload?.games || []
  const upcoming = games.find(game => {
    const kickoff = Date.parse(game.kickoffUtc || '')
    return Number.isFinite(kickoff) && kickoff >= now - 4 * 60 * 60 * 1000
  })
  return upcoming?.gameKey || games[games.length - 1]?.gameKey || null
}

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

export function illustrativeCoverageKey(side) {
  const man = Number(side?.manRatePct)
  const zone = Number(side?.zoneRatePct)
  const single = Number(side?.singleHighRatePct)
  const two = Number(side?.twoHighRatePct)
  const manHeavy = Number.isFinite(man) && Number.isFinite(zone) && man > zone
  const twoHigh = Number.isFinite(single) && Number.isFinite(two) && two > single
  if (manHeavy) return twoHigh ? '2_MAN' : 'COVER_1'
  if (twoHigh) return 'COVER_2'
  return 'COVER_3'
}

export function openingCoverage(side) {
  const measured = mostCommonCoverage(side?.coverageMix)
  if (measured) return { key: measured, illustrative: false }
  return { key: illustrativeCoverageKey(side), illustrative: true }
}

export function defaultCoverageKey(side) {
  return openingCoverage(side).key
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
    { id: 'flat-left', label: 'FLAT', x: 20, y: 46, rx: 11, ry: 7, roles: ['X', 'RB', 'TE'] },
    { id: 'flat-right', label: 'FLAT', x: 80, y: 46, rx: 11, ry: 7, roles: ['Z', 'RB'] },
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
    { id: 'flat-left', label: 'FLAT', x: 20, y: 46, rx: 11, ry: 7, roles: ['X', 'TE', 'RB'] },
    { id: 'flat-right', label: 'FLAT', x: 80, y: 46, rx: 11, ry: 7, roles: ['Z', 'RB'] },
  ],
  COVER_3: [
    { id: 'deep-left', label: 'DEEP THIRD', x: 24, y: 20, rx: 18, ry: 12, roles: ['X', 'TE'], labelDx: 4 },
    { id: 'deep-mid', label: 'DEEP MIDDLE', x: 50, y: 18, rx: 18, ry: 12, roles: ['SL', 'TE', 'Z', 'X'] },
    { id: 'deep-right', label: 'DEEP THIRD', x: 76, y: 20, rx: 18, ry: 12, roles: ['Z', 'SL'], labelDx: -4 },
    { id: 'curl-left', label: 'CURL', x: 36, y: 36, rx: 12, ry: 8, roles: ['X', 'TE'], labelDy: -2 },
    { id: 'hook', label: 'HOOK', x: 50, y: 40, rx: 12, ry: 8, roles: ['SL', 'RB', 'QB'] },
    { id: 'curl-right', label: 'CURL', x: 64, y: 36, rx: 12, ry: 8, roles: ['Z', 'SL'], labelDy: -2 },
    { id: 'flat-left', label: 'FLAT', x: 14, y: 44, rx: 10, ry: 6, roles: ['X', 'RB', 'TE'] },
    { id: 'flat-right', label: 'FLAT', x: 86, y: 44, rx: 10, ry: 6, roles: ['Z', 'RB'] },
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
    { id: 'flat-right', label: 'FLAT', x: 80, y: 46, rx: 11, ry: 7, roles: ['Z', 'RB'] },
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

function routeFromPoints(id, label, points, kind = 'route') {
  const d = points.map((point, index) => `${index ? 'L' : 'M'} ${point[0]} ${point[1]}`).join(' ')
  const end = points[points.length - 1]
  const prev = points[points.length - 2] || points[0]
  return { id, label, d, end, prev, kind }
}

export function arrowHead(prev, end, size = 2.1) {
  const dx = end[0] - prev[0]
  const dy = end[1] - prev[1]
  const length = Math.hypot(dx, dy) || 1
  const ux = dx / length
  const uy = dy / length
  const px = -uy
  const py = ux
  const left = [end[0] - ux * size + px * size * 0.55, end[1] - uy * size + py * size * 0.55]
  const right = [end[0] - ux * size - px * size * 0.55, end[1] - uy * size - py * size * 0.55]
  return `${end[0]},${end[1]} ${left[0]},${left[1]} ${right[0]},${right[1]}`
}

export function illustratedRoutes(player, viewport) {
  if (!player) return []
  const origin = playerAnchor(player, viewport)
  const start = [origin.x, origin.y - 3.2]
  const deep = viewport === 'red_zone' ? 20 : 14
  const mid = viewport === 'red_zone' ? 36 : 32
  const los = viewport === 'red_zone' ? 64 : 58
  const role = player.role
  if (role === 'X') {
    return [
      routeFromPoints('go', 'Go', [start, [8, los - 16], [8, deep + 2]]),
      routeFromPoints('slant', 'Slant', [start, [origin.x + 4, los - 12], [origin.x + 10, los - 18]]),
      routeFromPoints('out', 'Out', [start, [origin.x - 2, los - 3], [Math.max(10, origin.x - 5), los - 2]]),
    ]
  }
  if (role === 'Z') {
    return [
      routeFromPoints('go', 'Go', [start, [92, los - 16], [92, deep + 2]]),
      routeFromPoints('dig', 'Dig', [start, [origin.x - 4, los - 12], [origin.x - 10, los - 18]]),
      routeFromPoints('comeback', 'Comeback', [start, [origin.x + 2, los - 3], [Math.min(90, origin.x + 5), los - 2]]),
    ]
  }
  if (role === 'SL') {
    return [
      routeFromPoints('seam', 'Seam', [start, [origin.x + 4, deep + 6], [origin.x + 6, deep + 2]]),
      routeFromPoints('option', 'Option', [start, [origin.x + 2, mid + 4], [origin.x + 7, mid + 1]]),
      routeFromPoints('sit', 'Sit', [start, [origin.x - 4, los - 6]]),
    ]
  }
  if (role === 'TE') {
    return [
      routeFromPoints('seam', 'Seam', [start, [origin.x + 6, deep + 8], [origin.x + 8, deep + 6]]),
      routeFromPoints('out', 'Out', [start, [origin.x - 2, los - 7], [origin.x - 8, los - 6]]),
      routeFromPoints('flat', 'Flat', [start, [origin.x - 6, los - 1]]),
    ]
  }
  if (role === 'RB') {
    const back = [origin.x, origin.y - 2]
    return [
      routeFromPoints('inside', 'Inside zone', [back, [54, los + 12], [50, los - 2]], 'run'),
      routeFromPoints('bounce-left', 'Bounce left', [back, [50, los + 12], [34, los + 10], [24, los + 4], [23, los - 3]], 'run'),
      routeFromPoints('bounce-right', 'Bounce right', [back, [62, los + 12], [74, los + 8], [76, los + 2], [75, los - 3]], 'run'),
    ]
  }
  return [
    routeFromPoints('keep', 'Keep', [[origin.x, origin.y - 2], [origin.x + 8, origin.y - 8]]),
    routeFromPoints('scramble', 'Scramble', [[origin.x, origin.y - 2], [origin.x - 10, los - 2]]),
  ]
}

export function coverageLabel(coverages, key) {
  return coverages?.find(item => item.key === key)?.label || key || 'Unavailable'
}
