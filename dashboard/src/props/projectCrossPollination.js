// Turns the saved Week 13 snapshot into the gated Breakouts, longshot, and
// milestone boards. Sportsbook prices stay the saved getoddy numbers.
import { nameKey } from './roleEligibility.js'
import { buildPilotProfile } from './ramsChiefsPilot.js'
import { defenseLeaks, defenseTdProfile } from './tdScorers.js'
import { allowedText } from './tdRiskBoard.js'
import {
  coverageMultiplier,
  coverageSentence,
  leagueManShare,
  mixManShare,
  normCoverageName,
} from './tdCoverage.js'
import {
  blendedCv,
  breakoutRoleGate,
  gammaAtLeast,
  honestOdds,
  playerHitRate,
  postedMainLine,
  rankLongshots,
  rankMilestones,
  sameRoom,
  selectBreakouts,
  shrinkMeanToLine,
  shrinkProbToMarket,
  signalFragile,
  signalTag,
  longshotAdmitted,
} from './crossPollination.js'

const BOARDS = {
  td2: { metric: 'td', line: 2, threshold: 2, kind: 'td2' },
  rec100: { metric: 'recYds', line: 100, threshold: 99.5, kind: 'yards' },
  rush100: { metric: 'rushYds', line: 100, threshold: 99.5, kind: 'yards' },
  pass300: { metric: 'passYds', line: 300, threshold: 299.5, kind: 'yards' },
}

const STALE_NOTE = 'Man/zone coverage mixes are stale week-12 labels and are used only as a tie-break or to flag a thin sample that hits the ±10% cap.'

export function describeProp(prop) {
  const text = String(prop || '')
  const lower = text.toLowerCase()
  if (lower.includes('td')) return { lane: 'td', metric: 'td', line: 2, statKey: 'totalTD' }
  const over = text.match(/o(\d+(?:\.\d+)?)/i)
  const plus = text.match(/(\d+(?:\.\d+)?)\s*\+/)
  const line = over ? Number(over[1]) : plus ? Number(plus[1]) : null
  if (lower.includes('pass')) return { lane: 'yards', metric: 'passYds', line: line ?? 300, statKey: 'passYds' }
  if (lower.includes('rush')) return { lane: 'yards', metric: 'rushYds', line: line ?? 100, statKey: 'rushYds' }
  return { lane: 'yards', metric: 'recYds', line: line ?? 100, statKey: 'recYds' }
}

function indexHistory(history) {
  const logs = new Map()
  const teams = new Map()
  for (const game of history?.games || []) {
    for (const side of [game.away, game.home]) {
      if (!side) continue
      teams.set(side.abbr, { id: side.id, abbr: side.abbr, name: side.name })
      const opponent = side === game.away ? game.home : game.away
      for (const player of side.playerBox?.players || []) {
        const key = nameKey(player.name)
        const list = logs.get(key) || []
        list.push({
          ...player,
          name: player.name,
          week: game.week,
          gameId: game.id,
          date: game.date,
          teamId: side.id,
          abbr: side.abbr,
          teamName: side.name,
          opponent: opponent?.abbr || '',
          opponentId: opponent?.id || null,
        })
        logs.set(key, list)
      }
    }
  }
  return { logs, teams }
}

function playerLogs(index, name) {
  return index.logs.get(nameKey(name)) || []
}

function scatterRow(scatter, name) {
  const want = nameKey(name)
  for (const game of Object.values(scatter?.games || {})) {
    const row = (game.players || []).find(player => nameKey(player.n) === want)
    if (row) return row
  }
  return null
}

function scatterProjection(row, metric) {
  const key = metric === 'td' ? 'td' : metric
  const value = row?.s?.[key]?.[1]
  return Number.isFinite(value) ? value : null
}

function statsFromScatter(row, position) {
  const stats = {}
  for (const [key, arr] of Object.entries(row?.s || {})) {
    const projection = arr?.[1]
    if (!Number.isFinite(projection)) continue
    if (key === 'td') {
      if (position === 'QB') stats.passTD = { projection }
      else {
        stats.rushTD = { projection }
        stats.recTD = { projection: 0 }
      }
    } else stats[key] = { projection }
  }
  return stats
}

function series(logs, position, metric) {
  return logs.map(log => {
    if (metric === 'td') {
      return position === 'QB' ? Number(log.passTD) + Number(log.rushTD) : Number(log.rushTD) + Number(log.recTD)
    }
    return Number(log[metric])
  }).filter(value => Number.isFinite(value))
}

function profileFor(logs, history, scatter) {
  const last = logs.at(-1)
  if (!last) return null
  const row = scatterRow(scatter, last.name)
  const player = {
    id: last.id,
    name: last.name,
    position: last.position,
    team: { id: last.teamId, abbr: last.abbr, name: last.teamName },
    logs,
    stats: statsFromScatter(row, last.position),
  }
  return {
    player,
    last,
    scatter: row,
    profile: buildPilotProfile(player, history.games || []),
  }
}

function metricView(built, metric) {
  if (!built) return null
  if (metric === 'td') return built.profile.tds
  if (built.profile.yards.metric === metric) return built.profile.yards
  return null
}

function irCatalyst(name, last, position, rbRows, wrRows) {
  const rows = position === 'WR' ? wrRows : position === 'RB' || position === 'FB' ? rbRows : []
  const self = nameKey(name)
  return rows.some(row => {
    if (nameKey(row.name) === self || nameKey(row.sheetName) === self) return false
    if (!sameRoom(row.team, last?.abbr, last?.teamName)) return false
    return /injured reserve|\bIR\b|^out\b/i.test(String(row.injury || ''))
  })
}

function fairToken(odds) {
  const match = String(odds || '').match(/[+-]\d+/)
  return match ? match[0] : ''
}

function round1(value) {
  return Math.round(Number(value) * 10) / 10
}

function withTag(note, tag) {
  if (!tag) return note || ''
  if (note && note.includes(tag)) return note
  return note ? `${note} · ${tag}` : tag
}

function flattenPicks(value) {
  if (!value) return []
  return Array.isArray(value) ? value.filter(Boolean) : [value]
}

function tdSpot(tdRisk, name, team, prop) {
  for (const game of tdRisk?.games || []) {
    for (const side of game.sides || []) {
      if (team && side.offense !== team) continue
      for (const row of side.rows || []) {
        for (const pick of [...flattenPicks(row.confident), ...flattenPicks(row.relativelySafe), ...flattenPicks(row.upside)]) {
          if (pick.player === name && (!prop || pick.prop === prop)) {
            return { pick, row, side, game }
          }
        }
      }
    }
  }
  return null
}

function coverageFor(coverage, tdCoverage, name, team, opponent, position, baseProb) {
  if (!coverage || !team || !opponent) return null
  let offense = null
  for (const [key, game] of Object.entries(coverage.games || {})) {
    const parts = key.split('-')
    if (!parts.includes(team) || !parts.includes(opponent)) continue
    offense = game.offenses?.[team] || null
    if (offense) break
  }
  if (!offense?.mix) return null
  const manDef = mixManShare(offense.mix)
  const manLg = leagueManShare(coverage)
  if (manDef == null || manLg == null) return null
  const sample = tdCoverage?.players?.[`${normCoverageName(name)}|${position}`] || null
  const factor = coverageMultiplier({
    idxMan: sample?.idxMan,
    idxZone: sample?.idxZone,
    manDef,
    zoneDef: 1 - manDef,
    manLg,
    zoneLg: 1 - manLg,
    position,
    recTd: sample?.recTd2025 || 0,
    rushTd: sample?.rushTd2025 || 0,
    hasSample: Boolean(sample),
    hasMix: true,
  })
  const adjusted = baseProb == null ? null : baseProb * factor.mAdj
  const sentence = coverageSentence({
    defense: opponent,
    manDef,
    manLg,
    sample: factor.reason ? null : sample,
    base: baseProb,
    adjusted,
    reason: factor.reason,
  })
  const stale = offense.mixNote === 'stale'
  const label = stale ? `Stale ${offense.staleFrom || 'week 12'} mix. ${sentence}` : sentence
  return { factor, sentence: label, stale, score: factor.mAdj - 1 }
}

function postedLines(parlays) {
  const found = []
  for (const game of Object.values(parlays?.games || {})) {
    for (const leg of game?.legs || []) {
      const line = postedMainLine(leg.flags)
      if (line == null) continue
      found.push({ player: leg.player, market: leg.market, line, team: leg.team })
    }
  }
  return found
}

function marketMetric(market) {
  const text = String(market || '').toLowerCase()
  if (text.includes('pass')) return 'passYds'
  if (text.includes('rush')) return 'rushYds'
  if (text.includes('rec') && !text.includes('reception')) return 'recYds'
  return null
}

export function projectCrossPollination(snapshot, sources = {}) {
  const history = sources.history
  const index = indexHistory(history)
  const scatter = sources.scatter
  const minUpside = sources.tdRisk?.rules?.upside2plusMinProb ?? 0.12
  const before = snapshot?.slate?.date || null
  const cache = new Map()

  function builtFor(name, cutoff) {
    const key = `${nameKey(name)}|${cutoff || 'all'}`
    if (cache.has(key)) return cache.get(key)
    const logs = playerLogs(index, name).filter(log => !cutoff || String(log.date).slice(0, 10) < cutoff)
    const built = logs.length ? profileFor(logs, history, scatter) : null
    cache.set(key, built)
    return built
  }

  const breakoutCandidates = (snapshot?.picks || []).map(pick => {
    const spec = describeProp(pick.prop)
    const built = builtFor(pick.player, before)
    const view = spec.lane === 'td' ? built?.profile?.tds : metricView(built, spec.metric)
    const role = built ? breakoutRoleGate(
      { name: pick.player, position: built.last.position, team: { name: built.last.teamName } },
      { statKey: spec.statKey, book: sources.breakoutBook },
    ) : { pass: false, reason: 'No game log', decision: null }
    const values = built ? series(built.profile.logs, built.last.position, spec.metric) : []
    return {
      ...pick,
      lane: spec.lane,
      position: built?.last.position || '',
      signal: view?.signal || null,
      qualifies: Boolean(built?.profile?.tds?.qualifies),
      weight: role.decision?.weight,
      values,
      line: spec.line,
      projection: scatterProjection(built?.scatter, spec.metric),
      role,
    }
  })
  const breakouts = selectBreakouts(breakoutCandidates)
  const picks = breakouts.picks.map(pick => ({
    rank: pick.rank,
    player: pick.player,
    team: pick.team,
    prop: pick.prop,
    bookOdds: pick.bookOdds,
    book: pick.book,
    edgePct: pick.edgePct,
    posted: pick.posted,
    note: withTag(pick.note, pick.tag),
    tag: pick.tag,
  }))

  const longshotCandidates = []
  const longshotDropped = []
  for (const prop of snapshot?.longshots?.props || []) {
    const spec = describeProp(prop.prop)
    const built = builtFor(prop.player, null)
    const view = spec.lane === 'td' ? built?.profile?.tds : metricView(built, spec.metric)
    const values = built ? series(built.profile.logs, built.last.position, spec.metric) : []
    const hits = values.filter(value => value >= spec.line)
    const rate = playerHitRate(values, spec.line)
    const role = built ? breakoutRoleGate(
      { name: prop.player, position: built.last.position, team: { name: built.last.teamName } },
      { statKey: spec.statKey, book: sources.week13Book },
    ) : { pass: false, decision: null }
    const rawProb = Number(prop.modelPct) / 100
    const candidate = {
      ...prop,
      lane: spec.lane,
      metric: spec.metric,
      position: built?.last.position || '',
      signal: view?.signal || null,
      gamesAtCeiling: view?.gamesAtCeiling ?? 0,
      games: values.length,
      milestoneHits: hits.length,
      qualifies: Boolean(built?.profile?.tds?.qualifies),
      weight: role.decision?.weight,
      irCatalyst: irCatalyst(prop.player, built?.last, built?.last?.position, sources.rbRows || [], sources.wrRows || []),
      rawProb,
      hitRate: rate.rate,
      freq: values.length ? `${hits.length}/${values.length}` : '',
    }
    const gate = longshotAdmitted(candidate, { minUpside })
    if (!gate.pass) {
      longshotDropped.push({ ...candidate, reason: gate.reason })
      continue
    }
    const shrunk = prop.posted ? shrinkProbToMarket(rawProb, prop.odds) : { probability: rawProb, shrunk: false }
    const modelPct = round1(shrunk.probability * 100)
    const leak = defenseFlag(sources, built, spec.lane === 'td' ? 'RB' : built?.last?.position)
    const coverage = coverageFor(
      sources.coverage,
      sources.tdCoverage,
      prop.player,
      built?.last?.abbr,
      built?.scatter?.o,
      built?.last?.position,
      shrunk.probability,
    )
    longshotCandidates.push({
      ...candidate,
      modelPct,
      shrunk: shrunk.shrunk,
      flavor: gate.flavor,
      tag: signalTag(candidate.signal),
      leak: Boolean(leak),
      oddsLabel: honestOdds({
        posted: prop.posted,
        price: prop.odds,
        book: prop.book || '',
        fair: prop.odds,
      }),
      note: longshotNote({ modelPct, freq: candidate.freq, tag: signalTag(candidate.signal), shrunk: shrunk.shrunk, flavor: gate.flavor, leak }),
      coverageStale: Boolean(coverage?.stale),
    })
  }

  const lines = postedLines(sources.parlays)
  const lineShrinks = []
  const boards = (snapshot?.milestones?.boards || []).map(board => {
    const spec = BOARDS[board.id] || { metric: 'recYds', line: 100, threshold: 99.5, kind: 'yards' }
    const prepared = (board.rows || []).map(row => decorateMilestone(row, spec, sources, builtFor))
    const names = new Set(prepared.map(row => nameKey(row.player)))
    for (const line of lines) {
      if (marketMetric(line.market) !== spec.metric || names.has(nameKey(line.player))) continue
      const challenger = milestoneChallenger(line, spec, sources, builtFor)
      if (!challenger) continue
      lineShrinks.push(challenger.shrink)
      prepared.push(challenger.row)
    }
    for (const row of prepared) {
      if (!row.postedLine) continue
      const shrunk = shrinkMilestone(row, spec)
      if (!shrunk) continue
      row.modelPct = shrunk.modelPct
      row.shrunkToLine = shrunk.postedLine
      lineShrinks.push(shrunk)
    }
    const ranked = rankMilestones(prepared, { kind: spec.kind })
    const shown = new Set(ranked.rows.map(row => nameKey(row.player)))
    for (const shrink of lineShrinks) {
      if (shrink.metric === spec.metric) shrink.admitted = shown.has(nameKey(shrink.player))
    }
    return {
      id: board.id,
      title: board.title,
      rankStart: ranked.rankStart,
      rows: ranked.rows.map(row => ({
        ...row,
        odds: row.oddsLabel,
        tag: row.tag,
      })),
    }
  })

  const footnote = [snapshot?.milestones?.footnote, STALE_NOTE].filter(Boolean).join(' ')
  return {
    criteriaLabel: 'Tightened v3 · hit rate ≥30%, role gate, and role-shift / ceiling intersection. Boards are not padded.',
    meta: snapshot?.meta || '',
    snapshot: snapshot?.snapshot || null,
    picks,
    droppedBreakouts: breakouts.dropped.map(pick => ({ player: pick.player, prop: pick.prop, reason: pick.reason })),
    longshots: {
      week: snapshot?.longshots?.week,
      title: snapshot?.longshots?.title || 'Longshots by Odds Tier',
      props: rankLongshots(longshotCandidates),
    },
    droppedLongshots: longshotDropped.map(prop => ({ player: prop.player, prop: prop.prop, reason: prop.reason })),
    milestones: { footnote, boards },
    lineShrinks,
  }
}

function defenseFlag(sources, built, position) {
  const team = sources.history ? defenseTeam(sources.history, built?.scatter?.o) : null
  if (!team || !position) return false
  const profile = defenseTdProfile(sources.history, team.id, 3)
  return defenseLeaks(profile?.[position])
}

function defenseTeam(history, abbr) {
  for (const game of history.games || []) {
    for (const side of [game.away, game.home]) {
      if (side?.abbr === abbr) return { id: side.id, abbr: side.abbr }
    }
  }
  return null
}

function decorateMilestone(row, spec, sources, builtFor) {
  const built = builtFor(row.player, null)
  const view = metricView(built, spec.metric) || (spec.metric === 'td' ? built?.profile?.tds : null)
  const values = built ? series(built.profile.logs, built.last.position, spec.metric) : []
  const hits = values.filter(value => value >= spec.line)
  const spot = spec.kind === 'td2' ? tdSpot(sources.tdRisk, row.player, row.team, '2+ TDs') : null
  const quote = spot?.pick?.price ? { price: spot.pick.price, book: spot.pick.book || '' } : null
  const posted = Boolean(row.posted && (quote || fairToken(row.odds)))
  const oddsLabel = honestOdds({
    posted,
    price: quote?.price || fairToken(row.odds),
    book: posted ? (quote?.book || '') : '',
    fair: fairToken(row.odds),
  })
  const coverage = coverageFor(
    sources.coverage,
    sources.tdCoverage,
    row.player,
    built?.last?.abbr || row.team,
    built?.scatter?.o,
    built?.last?.position,
    Number(row.modelPct) / 100,
  )
  const games = values.length
  const thinCap = games > 0 && games < 4 && coverage?.factor?.capped
  const tag = signalTag(view?.signal)
  return {
    ...row,
    position: built?.last?.position || '',
    signal: view?.signal || null,
    tag,
    fragile: signalFragile(view?.signal),
    freq: games ? `${hits.length}/${games}` : row.hit,
    hit: games ? `${hits.length}/${games}` : row.hit,
    games,
    tdsAllowed: spot?.row?.tdsAllowed ?? null,
    byRole: spot?.row?.byRole || null,
    leak: spec.kind === 'td2' ? defenseFlag(sources, built, built?.last?.position || 'RB') : false,
    defenseNote: spot?.row ? allowedText(spot.row) : '',
    coverageScore: coverage?.score ?? 0,
    coverageSentence: coverage?.sentence || '',
    coverageNote: thinCap ? coverage.sentence : '',
    oddsLabel,
    posted,
    postedLine: null,
    values,
    projection: scatterProjection(built?.scatter, spec.metric),
  }
}

function milestoneChallenger(line, spec, sources, builtFor) {
  const built = builtFor(line.player, null)
  if (!built || built.profile.logs.length < 4) return null
  const values = series(built.profile.logs, built.last.position, spec.metric)
  const projection = scatterProjection(built.scatter, spec.metric)
  const season = values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null
  if (!Number.isFinite(projection) || !Number.isFinite(season) || projection < 30) return null
  const capped = Math.min(projection, season * 1.15)
  const shrunk = shrinkMeanToLine(capped, line.line)
  const probability = gammaAtLeast(shrunk.mean, blendedCv(values, spec.metric), spec.threshold)
  if (probability == null) return null
  const view = metricView(built, spec.metric)
  const hits = values.filter(value => value >= spec.line)
  const tag = signalTag(view?.signal)
  const modelPct = round1(probability * 100)
  return {
    shrink: {
      player: line.player,
      metric: spec.metric,
      postedLine: line.line,
      rawMean: round1(capped),
      shrunkMean: round1(shrunk.mean),
      modelPct,
      admitted: false,
    },
    row: {
      player: line.player,
      team: built.last.abbr,
      modelPct,
      hit: `${hits.length}/${values.length}`,
      odds: 'Unposted (model-only fair)',
      oddsLabel: 'Unposted (model-only fair)',
      posted: false,
      signal: view?.signal || null,
      tag,
      fragile: signalFragile(view?.signal),
      games: values.length,
      freq: `${hits.length}/${values.length}`,
      tdsAllowed: null,
      leak: false,
      coverageScore: 0,
      coverageSentence: '',
      postedLine: line.line,
      challenger: true,
    },
  }
}

function shrinkMilestone(row, spec) {
  if (!Number.isFinite(row.postedLine) || !Number.isFinite(row.projection)) return null
  const season = row.values?.length ? row.values.reduce((sum, value) => sum + value, 0) / row.values.length : null
  if (!Number.isFinite(season)) return null
  const capped = Math.min(row.projection, season * 1.15)
  const shrunk = shrinkMeanToLine(capped, row.postedLine)
  const probability = gammaAtLeast(shrunk.mean, blendedCv(row.values, spec.metric), spec.threshold)
  if (probability == null) return null
  return {
    player: row.player,
    metric: spec.metric,
    postedLine: row.postedLine,
    rawMean: round1(capped),
    shrunkMean: round1(shrunk.mean),
    modelPct: round1(probability * 100),
    admitted: true,
  }
}

function longshotNote({ modelPct, freq, tag, shrunk, flavor, leak }) {
  const bits = [`${modelPct.toFixed(1)}% model`]
  if (freq) bits.push(freq)
  if (tag) bits.push(tag)
  if (flavor === 'long_shot') bits.push('long shot')
  if (shrunk) bits.push('shrunk to market')
  if (leak) bits.push('DEF LEAK')
  return bits.join(' · ')
}
