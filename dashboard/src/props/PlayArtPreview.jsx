import { useEffect, useMemo, useRef, useState } from 'react'
import { fileForWeek, subscribeWeekFiles } from '../data/weekFiles.js'
import HeadshotAvatar from './HeadshotAvatar.jsx'
import { buildPlayArtPayload, withoutRuledOut } from './playArtData.js'
import { useAvailability } from './statusContext.js'
import {
  arrowHead,
  coverageLabel,
  coverageRows,
  defaultCoverageKey,
  findGame,
  findSide,
  formatPctPoints,
  gameKeyOf,
  illustratedRoutes,
  openingCoverage,
  openingGameKey,
  playerAnchor,
  playerById,
  playerStatRows,
  relevantZones,
  viewportLabel,
} from './playArtPreview.js'
import './playArtPreview.css'

function CoverageBars({ rows, unavailableNote }) {
  if (!rows.length) {
    return <p className="pap-unavailable" role="status">{unavailableNote || 'Coverage mix unavailable.'}</p>
  }
  return <ul className="pap-rates">
    {rows.map(row => <li key={row.key}>
      <span>{row.label}</span>
      <i style={{ width: `${Math.max(4, row.rate * 100)}%` }} />
      <b>{Math.round(row.rate * 1000) / 10}%</b>
    </li>)}
  </ul>
}

function openingSide(payload, away, home) {
  const key = openingGameKey(payload, gameKeyOf(away?.abbr || away, home?.abbr || home))
  const game = findGame(payload, key)
  const offense = game?.away || game?.sides?.[0]?.offense
  return { key, offense, side: findSide(game, offense) }
}

export default function PlayArtPreview({ week, away, home }) {
  const [, setTick] = useState(0)
  useEffect(() => subscribeWeekFiles(() => setTick(value => value + 1)), [])
  const propZones = fileForWeek('propZones', week)
  const coverage = fileForWeek('coverage', week)
  const splits = fileForWeek('playArtSplits', week)
  const book = useAvailability()
  const payload = useMemo(() => {
    if (!propZones.data) return null
    return withoutRuledOut(buildPlayArtPayload({
      week,
      propZones: propZones.data,
      coverage: coverage.data,
      splits: splits.data,
    }), book, splits.data)
  }, [week, propZones.data, coverage.data, splits.data, book])
  const opening = openingSide(payload, away, home)
  const openedKey = gameKeyOf(away?.abbr || away, home?.abbr || home)
  const [gameKey, setGameKey] = useState(opening.key)
  const [offense, setOffense] = useState(opening.offense)
  const [viewport, setViewport] = useState('midfield')
  const [coverageKey, setCoverageKey] = useState(() => defaultCoverageKey(opening.side))
  const [blitzOn, setBlitzOn] = useState(false)
  const game = findGame(payload, gameKey)
  const side = findSide(game, offense)
  const [playerId, setPlayerId] = useState(side?.players?.[0]?.id || null)
  const player = playerById(side, playerId)
  const fieldRef = useRef(null)

  useEffect(() => {
    if (!payload) return
    const next = openingSide(payload, away, home)
    setGameKey(next.key)
    setOffense(next.offense)
    setCoverageKey(defaultCoverageKey(next.side))
    setPlayerId(next.side?.players?.[0]?.id || null)
    setBlitzOn(false)
  }, [openedKey, week, Boolean(payload)])

  useEffect(() => {
    if (!side) return
    if (!playerById(side, playerId) || !(side.players || []).some(item => item.id === playerId)) {
      setPlayerId(side.players?.[0]?.id || null)
    }
  }, [side, playerId])

  function resetForSide(nextSide) {
    setCoverageKey(defaultCoverageKey(nextSide))
    setPlayerId(nextSide?.players?.[0]?.id || null)
    setBlitzOn(false)
  }

  const mixRows = coverageRows(side?.coverageMix, payload?.coverages)
  const openingLook = openingCoverage(side)
  const zones = coverageKey ? relevantZones(coverageKey, player, viewport) : []
  const routes = illustratedRoutes(player, viewport)
  const stats = playerStatRows(player, viewport)
  const mixUnavailable = !side?.coverageMix
  const showingIllustration = mixUnavailable && coverageKey === openingLook.key
  const corner = player?.primaryCorner

  if (propZones.loading || coverage.loading || splits.loading) {
    return <section className="play-art-preview" aria-label="Matchup Lab play art">
      <p className="pap-unavailable">Loading Week {week} play art…</p>
    </section>
  }
  if (!payload) {
    return <section className="play-art-preview" aria-label="Matchup Lab play art">
      <p className="pap-unavailable">No Week {week} Matchup Lab file yet. Use Classic view once that week’s data is refreshed.</p>
    </section>
  }
  if (!game || !side || !player) {
    return <section className="play-art-preview" aria-label="Matchup Lab play art">
      <p className="pap-unavailable">Play art is unavailable for this matchup.</p>
    </section>
  }

  function movePlayer(delta) {
    const list = side.players
    const index = Math.max(0, list.findIndex(item => item.id === player.id))
    const next = list[(index + delta + list.length) % list.length]
    setPlayerId(next.id)
    fieldRef.current?.querySelector(`[data-player-id="${next.id}"]`)?.focus()
  }

  function onFieldKey(event) {
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault()
      movePlayer(1)
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault()
      movePlayer(-1)
    }
  }

  const losY = viewport === 'red_zone' ? 64 : 58
  const yardMarks = viewport === 'red_zone'
    ? [['EZ', 8], ['5', 22], ['10', 36], ['15', 50], ['20', 64], ['30', 80]]
    : [['OPP 20', 10], ['OPP 30', 24], ['OPP 40', 38], ['50', 58], ['OWN 40', 72], ['OWN 30', 88]]

  return <section className="play-art-preview" aria-label="Matchup Lab play art">
    <header className="pap-top">
      <div>
        <p className="pap-kicker">MATCHUP LAB</p>
        <h3>
          <span>{side.offenseName} offense</span>
          <span className="pap-vs"> vs </span>
          <span>{side.defenseName} defense</span>
        </h3>
        <p className="pap-help">Routes are illustrations.</p>
      </div>
    </header>

    <div className="pap-toolbar">
      <label>
        Game
        <select value={gameKey} onChange={event => {
          const nextKey = event.target.value
          const nextGame = findGame(payload, nextKey)
          setGameKey(nextKey)
          const nextOffense = nextGame?.sides?.[0]?.offense || nextGame?.away
          setOffense(nextOffense)
          resetForSide(findSide(nextGame, nextOffense))
        }}>
          {payload.games.map(item => <option key={item.gameKey} value={item.gameKey}>{item.away} at {item.home}</option>)}
        </select>
      </label>
      <label>
        Offense
        <select value={side.offense} onChange={event => {
          const nextOffense = event.target.value
          setOffense(nextOffense)
          resetForSide(findSide(game, nextOffense))
        }}>
          {game.sides.map(item => <option key={item.offense} value={item.offense}>{item.offenseName} offense vs {item.defenseName} defense</option>)}
        </select>
      </label>
      <div className="pap-switch" role="group" aria-label="Field position">
        <button type="button" aria-pressed={viewport === 'midfield'} onClick={() => setViewport('midfield')}>Midfield</button>
        <button type="button" aria-pressed={viewport === 'red_zone'} onClick={() => setViewport('red_zone')}>Red zone</button>
      </div>
      <label>
        Coverage
        <select
          value={coverageKey || ''}
          onChange={event => setCoverageKey(event.target.value || null)}
        >
          {payload.coverages.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
        </select>
      </label>
      <button type="button" className="pap-blitz" aria-pressed={blitzOn} onClick={() => setBlitzOn(value => !value)}>Blitz</button>
    </div>
    {showingIllustration ? <p className="pap-note">Illustrative {coverageLabel(payload.coverages, coverageKey)} shell. Coverage mix unavailable.</p> : null}
    {!showingIllustration && side.coverageStaleFrom ? <p className="pap-note">Coverage mix is the {side.coverageStaleFrom} mix, carried forward and labeled stale.</p> : null}

      <div className="pap-board">
      <div className="pap-field-wrap">
      <div
        ref={fieldRef}
        className={`pap-field ${viewport === 'red_zone' ? 'is-redzone' : ''}`}
        role="group"
        aria-label={`${side.offenseName} personnel. Use arrow keys to move between players.`}
        onKeyDown={onFieldKey}
      >
        <p className="pap-field-title">{viewportLabel(viewport)}</p>
        <svg className="pap-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <rect x="0" y="0" width="100" height="100" className="pap-grass" />
          {viewport === 'red_zone' ? <rect x="0" y="0" width="100" height="16" className="pap-endzone" /> : null}
          {yardMarks.map(([label, y]) => <g key={label}>
            <line x1="4" x2="96" y1={y} y2={y} className="pap-yard" />
            <text x="68" y={y - 1.6} textAnchor="middle" className="pap-yard-label">{label}</text>
          </g>)}
          <line x1="4" x2="96" y1={losY} y2={losY} className="pap-los" />
          {zones.map(zone => <ellipse key={zone.id} className="pap-zone" cx={zone.x} cy={zone.y} rx={zone.rx} ry={zone.ry} />)}
          {blitzOn ? <>
            <ellipse className="pap-blitz-oval" cx="6.4" cy={losY - 1} rx="3.1" ry="5.2" />
            <ellipse className="pap-blitz-oval" cx="93.6" cy={losY - 1} rx="3.1" ry="5.2" />
          </> : null}
          {routes.map(route => <g key={route.id}>
            <path className={route.kind === 'run' ? 'pap-run' : 'pap-route'} d={route.d} />
            <polygon className="pap-arrow" points={arrowHead(route.prev, route.end)} />
          </g>)}
          {zones.map(zone => <text key={`${zone.id}-label`} className="pap-zone-label" x={zone.x + (zone.labelDx || 0)} y={zone.y - zone.ry * 0.28 + (zone.labelDy || 0)} textAnchor="middle">{zone.label}</text>)}
        </svg>
        {side.players.map(item => {
          const anchor = playerAnchor(item, viewport)
          const selected = item.id === player.id
          return <button
            key={item.id}
            type="button"
            className={`pap-player ${selected ? 'is-selected' : ''}`}
            style={{ left: `${anchor.x}%`, top: `${anchor.y}%` }}
            data-player-id={item.id}
            aria-pressed={selected}
            aria-label={`${item.name}, ${item.position}, ${item.role}`}
            onClick={() => setPlayerId(item.id)}
          >
            <HeadshotAvatar name={item.name} url={item.headshotUrl} team={side.offense} size={36} className="pap-avatar" />
            <span>{item.role}</span>
            <b>{item.name.split(' ').slice(-1)[0]}</b>
          </button>
        })}
      </div>
        <p className="pap-route-caption">{player.name} · {coverageKey ? coverageLabel(payload.coverages, coverageKey) : 'No coverage selected'}{showingIllustration ? ' · illustration' : ''}</p>
      </div>

      <aside className="pap-side">
        <p className="pap-side-kicker">SELECTED PLAYER</p>
        <div className="pap-player-card">
          <HeadshotAvatar name={player.name} url={player.headshotUrl} team={side.offense} size={48} className="pap-avatar" />
          <div>
            <strong>{player.name}</strong>
            <span>{player.roleBadge || player.position} · {player.align} · {viewport === 'red_zone' ? 'Red zone' : 'Midfield'}</span>
          </div>
        </div>
        {corner?.name ? <p className="pap-matchup">Likely CB {corner.name}{corner.alignment ? ` · ${corner.alignment}` : ''}{corner.yptAllowed != null ? ` · ${corner.yptAllowed} YPT` : ''}{player.shadowRiskProxy ? ' · shadow risk' : ''}</p> : null}
        <dl className="pap-stats">
          {stats.map(row => <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}
        </dl>
        <p className="pap-side-kicker">{side.defense} COVERAGE AND BLITZ</p>
        <CoverageBars
          rows={mixRows}
          unavailableNote={`${side.defense} coverage frequencies unavailable.`}
        />
        <dl className="pap-stats">
          <div><dt>Blitz rate</dt><dd>{formatPctPoints(side.blitzRatePct)}{side.blitzRateRank != null ? ` · #${side.blitzRateRank}` : ''}</dd></div>
          <div><dt>Man rate</dt><dd>{formatPctPoints(side.manRatePct)}</dd></div>
          <div><dt>Zone rate</dt><dd>{formatPctPoints(side.zoneRatePct)}</dd></div>
        </dl>
      </aside>
    </div>
  </section>
}
