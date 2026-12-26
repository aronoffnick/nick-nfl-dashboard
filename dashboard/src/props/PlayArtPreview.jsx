import { useRef, useState } from 'react'
import previewData from '../data/play-art-preview-wk16.json'
import HeadshotAvatar from './HeadshotAvatar.jsx'
import {
  DEFAULT_GAME_KEY,
  DEFAULT_OFFENSE,
  PREVIEW_WEEK,
  coverageLabel,
  coverageRows,
  defaultCoverageKey,
  findGame,
  findSide,
  formatPctPoints,
  illustratedRoutes,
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

export default function PlayArtPreview({ week }) {
  const payload = week === PREVIEW_WEEK ? previewData : null
  const [gameKey, setGameKey] = useState(DEFAULT_GAME_KEY)
  const [offense, setOffense] = useState(DEFAULT_OFFENSE)
  const [viewport, setViewport] = useState('midfield')
  const [coverageKey, setCoverageKey] = useState(() => defaultCoverageKey(findSide(findGame(previewData, DEFAULT_GAME_KEY), DEFAULT_OFFENSE)))
  const [blitzOn, setBlitzOn] = useState(false)
  const game = findGame(payload, gameKey)
  const side = findSide(game, offense)
  const [playerId, setPlayerId] = useState(side?.players?.[0]?.id || null)
  const player = playerById(side, playerId)
  const fieldRef = useRef(null)

  function resetForSide(nextSide) {
    setCoverageKey(defaultCoverageKey(nextSide))
    setPlayerId(nextSide?.players?.[0]?.id || null)
    setBlitzOn(false)
  }

  const mixRows = coverageRows(side?.coverageMix, payload?.coverages)
  const zones = coverageKey ? relevantZones(coverageKey, player, viewport) : []
  const routes = illustratedRoutes(player, viewport)
  const stats = playerStatRows(player, viewport)
  const mixUnavailable = !side?.coverageMix

  if (!payload) {
    return <section className="play-art-preview" aria-label="Play-art preview">
      <p className="pap-unavailable">Play-art preview data is only built for Week 16.</p>
    </section>
  }
  if (!game || !side || !player) {
    return <section className="play-art-preview" aria-label="Play-art preview">
      <p className="pap-unavailable">Play-art preview is unavailable for this matchup.</p>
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

  return <section className="play-art-preview" aria-label="Matchup Lab play-art preview">
    <header className="pap-top">
      <div>
        <p className="pap-kicker">MATCHUP LAB / PLAY-ART PREVIEW</p>
        <h3>
          <span>{side.offenseName} offense</span>
          <span className="pap-vs"> vs </span>
          <span>{side.defenseName} defense</span>
        </h3>
        <p className="pap-help">Preview only. Existing Matchup Lab stays on the other toggle. Drawn routes are illustrations; free data does not track exact routes. The game selector can open any Week 16 matchup without changing the card behind this dialog.</p>
      </div>
      <span className="pap-badge">PREVIEW · NOT LIVE DATA CHANGE</span>
    </header>

    <div className="pap-toolbar">
      <label>
        Game
        <select value={gameKey} onChange={event => {
          const nextKey = event.target.value
          const nextGame = findGame(payload, nextKey)
          setGameKey(nextKey)
          const nextOffense = nextGame?.sides?.[0]?.offense || DEFAULT_OFFENSE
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
          aria-describedby="pap-coverage-note"
        >
          {mixUnavailable ? <option value="">Most common coverage unavailable</option> : null}
          {payload.coverages.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
        </select>
      </label>
      <button type="button" className="pap-blitz" aria-pressed={blitzOn} onClick={() => setBlitzOn(value => !value)}>Blitz</button>
    </div>
    <p id="pap-coverage-note" className="pap-note">
      {mixUnavailable
        ? `${side.defenseName} coverage mix is unavailable in the Week 16 coverage file. Pick a shell to illustrate zones; rates stay blank.`
        : `${side.defenseName} opens on its most common carried-forward mix${side.coverageStaleFrom ? ` (${side.coverageStaleFrom}, labeled stale)` : ''}.`}
    </p>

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
            <text x="3.2" y={y - 1.4} className="pap-yard-label">{label}</text>
            <text x="96.8" y={y - 1.4} textAnchor="end" className="pap-yard-label">{label}</text>
          </g>)}
          <line x1="4" x2="96" y1={losY} y2={losY} className="pap-los" />
          {zones.map(zone => <g key={zone.id}>
            <ellipse className="pap-zone" cx={zone.x} cy={zone.y} rx={zone.rx} ry={zone.ry} />
            <text className="pap-zone-label" x={zone.x} y={zone.y + 1} textAnchor="middle">{zone.label}</text>
          </g>)}
          {blitzOn ? <>
            <ellipse className="pap-blitz-oval" cx="8" cy={losY + 4} rx="7" ry="9" />
            <ellipse className="pap-blitz-oval" cx="92" cy={losY + 4} rx="7" ry="9" />
          </> : null}
          {routes.map(route => <path key={route.id} className="pap-route" d={route.d} />)}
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
        <p className="pap-route-caption">Illustrated routes for {player.name} · {coverageKey ? coverageLabel(payload.coverages, coverageKey) : 'coverage shell not selected'}</p>
      </div>

      <aside className="pap-side">
        <p className="pap-side-kicker">SELECTED PLAYER</p>
        <div className="pap-player-card">
          <HeadshotAvatar name={player.name} url={player.headshotUrl} team={side.offense} size={48} className="pap-avatar" />
          <div>
            <strong>{player.name}</strong>
            <span>{player.position} · {player.align} · {viewport === 'red_zone' ? 'Red zone' : 'Midfield'}</span>
          </div>
        </div>
        <dl className="pap-stats">
          {stats.map(row => <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}
        </dl>
        <p className="pap-side-kicker">{side.defense} COVERAGE AND BLITZ</p>
        <CoverageBars
          rows={mixRows}
          unavailableNote={`${side.defense} coverage frequencies unavailable.`}
        />
        {side.coverageMixNote === 'stale' ? <p className="pap-note">{payload.meta.coverageStaleNote}</p> : null}
        <dl className="pap-stats">
          <div><dt>Blitz rate</dt><dd>{formatPctPoints(side.blitzRatePct)}{side.blitzRateRank != null ? ` · #${side.blitzRateRank}` : ''}</dd></div>
          <div><dt>Man rate</dt><dd>{formatPctPoints(side.manRatePct)}</dd></div>
          <div><dt>Zone rate</dt><dd>{formatPctPoints(side.zoneRatePct)}</dd></div>
        </dl>
        <p className="pap-note">Season-to-date nflverse splits through Week 16. Midfield is own 30 to opponent 20. Red zone is opponent 20 into the end zone. Missing values stay Unavailable.</p>
      </aside>
    </div>
  </section>
}
