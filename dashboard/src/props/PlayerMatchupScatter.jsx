import { useEffect, useMemo, useState } from 'react'
import { fileForWeek, subscribeWeekFiles } from '../data/weekFiles.js'
import { dropOutPlayers, removedLabel } from './availability.js'
import { useAvailability } from './statusContext.js'
import { ScatterHeadshot } from './HeadshotAvatar.jsx'
import { PLAYER_METRIC_PILLS, formatStat, placeLabels } from './propZones.js'
import './propZones.css'

export default function PlayerMatchupScatter({ week }) {
  const [, setTick] = useState(0)
  useEffect(() => subscribeWeekFiles(() => setTick(value => value + 1)), [])
  const file = fileForWeek('propZones', week)
  const book = useAvailability()
  const data = file.data
  const [metric, setMetric] = useState('receiving_yards')
  const [team, setTeam] = useState('ALL')
  const [saturdayOnly, setSaturdayOnly] = useState(false)
  const [hover, setHover] = useState(null)
  const block = data?.playerMatchups?.metrics?.[metric]
  const dropped = dropOutPlayers(block?.players, book, { name: 'name', team: 'team', id: 'espnId' })
  const teams = useMemo(() => ['ALL', ...new Set((block?.players || []).map(player => player.team))].sort((a, b) => a === 'ALL' ? -1 : b === 'ALL' ? 1 : a.localeCompare(b)), [block])
  const players = useMemo(() => {
    return (dropped.players || []).filter(player => (team === 'ALL' || player.team === team) && (!saturdayOnly || player.isSaturdayGame))
  }, [dropped.players, team, saturdayOnly])

  if (!file.matched && file.loading) return <p className="prop-zones-empty">Loading Week {week} player matchup chart…</p>
  if (!block) return <p className="prop-zones-empty">No Week {week} prop-zone file. Player matchups stay blank until prop-zones-wk{week}.json is generated.</p>

  const width = 920
  const height = 560
  const margin = { l: 62, r: 24, t: 28, b: 52 }
  const xs = players.map(player => player.x)
  const ys = players.map(player => player.y)
  const xMin = Math.min(0, ...xs, block.xMid)
  const xMax = Math.max(...xs, block.xMid, 1)
  const yMin = Math.min(...ys, block.yMid, 0)
  const yMax = Math.max(...ys, block.yMid, 1)
  const padX = Math.max((xMax - xMin) * 0.1, 0.4)
  const padY = Math.max((yMax - yMin) * 0.12, 0.4)
  const x0 = xMin - padX
  const x1 = xMax + padX
  const y0 = yMin - padY
  const y1 = yMax + padY
  const X = value => margin.l + ((value - x0) / (x1 - x0 || 1)) * (width - margin.l - margin.r)
  const Y = value => height - margin.b - ((value - y0) / (y1 - y0 || 1)) * (height - margin.t - margin.b)
  const contours = [0.25, 0.5, 0.75].map(share => {
    const xA = x0 + (x1 - x0) * share
    return { xA, yA: y0, xB: x0, yB: y0 + (y1 - y0) * share }
  })
  const labels = placeLabels(players.map(player => ({
    ...player,
    cx: X(player.x),
    cy: Y(player.y),
    label: player.lastName,
    priority: player.x + Math.max(player.y, 0),
  })), width, height, 10)
  const great = players.filter(player => player.x >= block.xMid && player.y >= block.yMid).length
  const tough = players.filter(player => player.x >= block.xMid && player.y < block.yMid).length

  return <section className="prop-zones" aria-label="Player Matchup Scatter">
    <div className="prop-zones-card">
      <h2>Player Matchup Scatter</h2>
      <p className="prop-zones-help">X is the player’s rolling last-6 average. Y is the Week 16 opponent’s weeks 10–15 SOS-adjusted allowed residual versus each facing offense’s 2026 season average. Positive Y is a softer matchup. Out, IR, Doubtful, and Inactive players are removed from the live status feed.</p>
      <div className="prop-zones-pills" role="group" aria-label="Player matchup metrics">
        {PLAYER_METRIC_PILLS.map(([key, label]) => <button key={key} type="button" aria-pressed={metric === key} onClick={() => setMetric(key)}>{label}</button>)}
      </div>
      <div className="prop-zones-toolbar">
        <label>Team
          <select value={team} onChange={event => setTeam(event.target.value)} style={{ marginLeft: 8, background: '#0b131a', color: '#e4eef5', border: '1px solid #394b58', borderRadius: 6, padding: '8px 10px' }}>
            {teams.map(value => <option key={value} value={value}>{value === 'ALL' ? 'All teams' : value}</option>)}
          </select>
        </label>
        <button type="button" className="prop-zones-toggle" aria-pressed={saturdayOnly} onClick={() => setSaturdayOnly(value => !value)}>Saturday games only</button>
      </div>
      {removedLabel(dropped.removed) ? <p className="prop-zones-help">{removedLabel(dropped.removed)}</p> : null}
      <div className="prop-zones-plot" style={{ position: 'relative' }}>
        <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${block.label} player matchup scatter`} style={{ width: '100%', height: 'auto', display: 'block' }}>
          <rect x={margin.l} y={margin.t} width={width - margin.l - margin.r} height={height - margin.t - margin.b} fill="#101820" />
          {contours.map((line, index) => <line key={index} x1={X(line.xA)} y1={Y(line.yA)} x2={X(line.xB)} y2={Y(line.yB)} stroke="#3d5568" strokeDasharray="3 4" />)}
          <line x1={X(block.xMid)} x2={X(block.xMid)} y1={margin.t} y2={height - margin.b} stroke="#8aa0ae" strokeDasharray="5 5" />
          <line x1={margin.l} x2={width - margin.r} y1={Y(block.yMid)} y2={Y(block.yMid)} stroke="#8aa0ae" strokeDasharray="5 5" />
          <text x={width / 2} y={height - 16} textAnchor="middle" fill="#9cabb7" fontSize="12">Player last-6 average · {block.label}</text>
          <text x={16} y={height / 2} textAnchor="middle" fill="#9cabb7" fontSize="12" transform={`rotate(-90 16 ${height / 2})`}>SOS-adjusted opp allowed</text>
          {players.map(player => <g key={`${player.team}-${player.espnId}-${player.name}`}
            onMouseEnter={() => setHover(player)}
            onMouseLeave={() => setHover(null)}>
            <circle cx={X(player.x)} cy={Y(player.y)} r="11" fill="#1a1528" stroke={player.isSaturdayGame ? '#c4b5fd' : '#4b6272'} />
            <ScatterHeadshot name={player.name} url={player.headshotUrl} team={player.team} x={X(player.x)} y={Y(player.y)} />
          </g>)}
          {labels.map(player => <text key={`n-${player.espnId}-${player.name}`} x={player.lx} y={player.ly} fill="#d5e1ea" fontSize="10">{player.label}</text>)}
        </svg>
        {hover && <div className="prop-zones-tooltip" style={{ left: 16, top: 16 }}>
          <b>{hover.name} · {hover.team} vs {hover.opp}</b>
          <div>L6 average: {formatStat(hover.avgL6, metric)} {block.unit} · {hover.gamesL6} games</div>
          <div>SOS-adjusted allowed: {formatStat(hover.sosAdjOppAllowed, metric)}</div>
          <div>{hover.position} · {hover.isSaturdayGame ? 'Saturday game' : hover.gameKey}</div>
        </div>}
      </div>
      <div className="prop-zones-legend">
        <span className="prop-zones-quad">Great Player · Great Matchup · {great}</span>
        <span className="prop-zones-quad">Great Player · Bad Matchup · {tough}</span>
        <span>{players.length} healthy players · median {formatStat(block.xMid, metric)} / {formatStat(block.yMid, metric)}</span>
      </div>
    </div>
  </section>
}
