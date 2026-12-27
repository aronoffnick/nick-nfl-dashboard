import { isOutPlayer } from '../availability.js'
import { gameKeyOf } from './playArtPreview.js'

const STARTER_SLOTS = [
  ['wrDeep', 'X', 'left'],
  ['wrMid', 'Z', 'right'],
  ['teShort', 'TE', 'left-inside'],
  ['qb', 'QB', 'backfield'],
  ['rb', 'RB', 'backfield'],
]

const TEAM_ALIAS = { WAS: 'WSH', WSH: 'WAS', LA: 'LAR', LAR: 'LA', JAC: 'JAX', JAX: 'JAC' }

function canonTeam(value) {
  const key = String(value || '').toUpperCase()
  if (key === 'WAS' || key === 'LA' || key === 'JAC') return { WAS: 'WSH', LA: 'LAR', JAC: 'JAX' }[key]
  return key
}

function coverageRow(coverage, gameKey, offense) {
  const games = coverage?.games || {}
  const direct = games[gameKey]
  const altKey = gameKey?.split('-').map(team => TEAM_ALIAS[team] || team).join('-')
  const game = direct || games[altKey] || null
  const offenses = game?.offenses || {}
  return offenses[offense] || offenses[TEAM_ALIAS[offense]] || offenses[canonTeam(offense)] || null
}

function headshot(espnId) {
  const id = String(espnId || '')
  return /^\d+$/.test(id) ? `https://a.espncdn.com/i/headshots/nfl/players/full/${id}.png` : null
}

function splitFor(splits, espnId) {
  const row = splits?.players?.[String(espnId || '')]
  return row?.splits || null
}

function formationPlayer(card, role, align, splits) {
  const espnId = String(card?.espnId || '')
  return {
    id: espnId || card?.name,
    espnId: espnId || null,
    name: card?.name,
    position: card?.position,
    role,
    align,
    roleBadge: card?.roleBadge || null,
    primaryCorner: card?.primaryCorner || null,
    shadowRiskProxy: Boolean(card?.shadowRiskProxy),
    headshotUrl: card?.headshotUrl || headshot(espnId),
    splits: splitFor(splits, espnId),
  }
}

function slotReceiver(view, taken) {
  const rows = []
  for (const group of Object.values(view?.backups || {})) {
    for (const row of group || []) {
      if (row?.position !== 'WR') continue
      const espnId = String(row.espnId || '')
      if (!espnId || taken.has(espnId)) continue
      rows.push(row)
    }
  }
  rows.sort((a, b) => (Number(b.targetsOrCarries) || 0) - (Number(a.targetsOrCarries) || 0) || String(a.name).localeCompare(String(b.name)))
  return rows[0] || null
}

function offenseSide(view, coverage, gameKey, splits) {
  const taken = new Set()
  const formation = []
  for (const [slot, role, align] of STARTER_SLOTS) {
    const card = view?.players?.[slot]
    if (!card?.name) continue
    const espnId = String(card.espnId || '')
    if (espnId) taken.add(espnId)
    formation.push(formationPlayer(card, role, align, splits))
  }
  const extra = slotReceiver(view, taken)
  if (extra) formation.splice(2, 0, formationPlayer(extra, 'SL', 'slot', splits))
  const overlay = view?.tacticalOverlay || {}
  const scheme = overlay.coverageScheme || {}
  const mix = coverageRow(coverage, gameKey, view?.offense)
  return {
    offense: view?.offense,
    defense: view?.defense,
    offenseName: view?.offenseName,
    defenseName: view?.defenseName,
    players: formation,
    backups: view?.backups || {},
    blitzRatePct: overlay.blitzRatePct ?? null,
    blitzRateRank: overlay.blitzRateRank ?? null,
    manRatePct: scheme.manRatePct ?? null,
    zoneRatePct: scheme.zoneRatePct ?? null,
    singleHighRatePct: scheme.singleHighRatePct ?? null,
    twoHighRatePct: scheme.twoHighRatePct ?? null,
    coverageMix: mix?.mix ?? null,
    coverageMixNote: mix?.mixNote || (mix?.mix ? null : 'unavailable'),
    coverageStaleFrom: mix?.staleFrom ?? null,
  }
}

export function buildPlayArtPayload({ week, propZones, coverage, splits }) {
  const games = propZones?.matchupLab?.games || {}
  const built = Object.values(games).map(game => {
    const gameKey = game.gameKey || gameKeyOf(game.away, game.home)
    return {
      gameKey,
      away: game.away,
      home: game.home,
      kickoffUtc: game.kickoffUtc || null,
      sides: [
        offenseSide(game.awayOffense, coverage, gameKey, splits),
        offenseSide(game.homeOffense, coverage, gameKey, splits),
      ],
    }
  })
  return {
    meta: {
      week: Number(week),
      routesNote: 'Free data does not track exact routes. Drawn paths are illustrations.',
    },
    coverages: coverage?.coverages || [],
    games: built,
  }
}

function replacementFor(side, player, taken, book) {
  const want = player?.position
  const rows = []
  for (const group of Object.values(side?.backups || {})) {
    for (const row of group || []) {
      const espnId = String(row?.espnId || '')
      if (!row?.name || (espnId && taken.has(espnId))) continue
      if (want && row.position !== want) continue
      if (isOutPlayer({ name: row.name, team: side.offense, id: row.espnId }, book)) continue
      rows.push(row)
    }
  }
  rows.sort((a, b) => (Number(b.targetsOrCarries) || 0) - (Number(a.targetsOrCarries) || 0))
  return rows[0] || null
}

export function withoutRuledOut(payload, book, splits) {
  if (!payload || !book) return payload
  return {
    ...payload,
    games: (payload.games || []).map(game => ({
      ...game,
      sides: (game.sides || []).map(side => {
        const taken = new Set()
        const players = []
        for (const player of side.players || []) {
          const out = isOutPlayer({ name: player.name, team: side.offense, id: player.espnId }, book)
          if (!out) {
            players.push(player)
            if (player.espnId) taken.add(String(player.espnId))
            continue
          }
          const backup = replacementFor(side, player, taken, book)
          if (!backup) continue
          const next = formationPlayer(backup, player.role, player.align, splits)
          players.push(next)
          if (next.espnId) taken.add(String(next.espnId))
        }
        return { ...side, players }
      }),
    })),
  }
}
