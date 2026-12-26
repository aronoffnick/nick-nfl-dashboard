import { useMemo, useState } from 'react'
import { fileForWeek } from '../data/weekFiles.js'
import { TEAM_METRIC_PILLS, formatStat, placeLabels, teamLogoUrl } from './propZones.js'
import './propZones.css'

const QUADS = [
  ['Eruption Spot', 'top-right'],
  ['Bad O vs. Bad D', 'top-left'],
  ['Good O vs. Good D', 'bottom-right'],
  ['Bad O vs. Good D', 'bottom-left'],
]

export default function TeamEruptionScatter({ week }) {
  const file = fileForWeek('propZones', week)
  const data = file.data
  const [metric, setMetric] = useState('passing_yards')
  const [saturdayOnly, setSaturdayOnly] = useState(false)
  const [hover, setHover] = useState(null)
  const block = data?.teamEruption?.metrics?.[metric]
  const points = useMemo(() => {
    const rows = block?.teams || []
    return saturdayOnly ? rows.filter(row => row.isSaturdayGame) : rows
  }, [block, saturdayOnly])

  if (!file.matched && file.loading) return <p className="prop-zones-empty">Loading Week {week} team eruption chart…</p>
  if (!block) return <p className="prop-zones-empty">No Week {week} prop-zone file. Team eruption stays blank until prop-zones-wk{week}.json is generated.</p>

  const width = 920
  const height = 560
  const margin = { l: 62, r: 24, t: 28, b: 52 }
  const xs = (block.teams || []).map(row => row.x)
  const ys = (block.teams || []).map(row => row.y)
  const xMin = Math.min(...xs, block.xMid)
  const xMax = Math.max(...xs, block.xMid)
  const yMin = Math.min(...ys, block.yMid)
  const yMax = Math.max(...ys, block.yMid)
  const padX = Math.max((xMax - xMin) * 0.12, 0.4)
  const padY = Math.max((yMax - yMin) * 0.12, 0.4)
  const x0 = xMin - padX
  const x1 = xMax + padX
  const y0 = yMin - padY
  const y1 = yMax + padY
  const X = value => margin.l + ((value - x0) / (x1 - x0)) * (width - margin.l - margin.r)
  const Y = value => height - margin.b - ((value - y0) / (y1 - y0)) * (height - margin.t - margin.b)
  const labels = placeLabels(points.map(row => ({
    ...row,
    cx: X(row.x),
    cy: Y(row.y),
    label: row.matchupLabel,
    priority: row.isSaturdayGame ? 2 : 1,
  })), width, height, 10)

  return <section className="prop-zones" aria-label="Team Eruption Scatter">
    <div className="prop-zones-card">
      <h2>Team Eruption Scatter</h2>
      <p className="prop-zones-help">X is the offense’s last-8 average. Y is the Week 16 opponent defense’s last-8 yards or EPA allowed. Median dashed crosshairs split the league into four quadrants. Saturday games are CIN, IND, WSH, and MIN.</p>
      <div className="prop-zones-toolbar">
        <div className="prop-zones-pills" role="group" aria-label="Team eruption metrics">
          {TEAM_METRIC_PILLS.map(([key, label]) => <button key={key} type="button" aria-pressed={metric === key} onClick={() => setMetric(key)}>{label}</button>)}
        </div>
        <button type="button" className="prop-zones-toggle" aria-pressed={saturdayOnly} onClick={() => setSaturdayOnly(value => !value)}>Highlight Saturday Games</button>
      </div>
      <div className="prop-zones-plot" style={{ position: 'relative' }}>
        <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${block.label} team eruption scatter`} style={{ width: '100%', height: 'auto', display: 'block' }}>
          <rect x={margin.l} y={margin.t} width={width - margin.l - margin.r} height={height - margin.t - margin.b} fill="#101820" />
          <line x1={X(block.xMid)} x2={X(block.xMid)} y1={margin.t} y2={height - margin.b} stroke="#8aa0ae" strokeDasharray="5 5" />
          <line x1={margin.l} x2={width - margin.r} y1={Y(block.yMid)} y2={Y(block.yMid)} stroke="#8aa0ae" strokeDasharray="5 5" />
          <text x={width - margin.r - 8} y={margin.t + 16} textAnchor="end" fill="#d8c4ff" fontSize="12">Eruption Spot</text>
          <text x={margin.l + 8} y={margin.t + 16} fill="#f0c9a0" fontSize="12">Bad O vs. Bad D</text>
          <text x={width - margin.r - 8} y={height - margin.b - 10} textAnchor="end" fill="#9fd4b5" fontSize="12">Good O vs. Good D</text>
          <text x={margin.l + 8} y={height - margin.b - 10} fill="#9eb0bc" fontSize="12">Bad O vs. Good D</text>
          <text x={width / 2} y={height - 16} textAnchor="middle" fill="#9cabb7" fontSize="12">Offense last 8 · {block.label}</text>
          <text x={16} y={height / 2} textAnchor="middle" fill="#9cabb7" fontSize="12" transform={`rotate(-90 16 ${height / 2})`}>Opp defense allowed last 8</text>
          {points.map(row => {
            const highlight = row.isSaturdayGame
            return <g key={row.team}
              onMouseEnter={event => setHover({ row, x: event.clientX, y: event.clientY })}
              onMouseMove={event => setHover({ row, x: event.clientX, y: event.clientY })}
              onMouseLeave={() => setHover(null)}>
              <circle cx={X(row.x)} cy={Y(row.y)} r={highlight ? 16 : 14} fill={highlight ? '#2a2140' : '#18242f'} stroke={highlight ? '#c4b5fd' : '#4b6272'} />
              <image href={teamLogoUrl(row.team)} x={X(row.x) - 11} y={Y(row.y) - 11} width="22" height="22" />
              <title>{`${row.team} ${row.matchupLabel}`}</title>
            </g>
          })}
          {labels.map(row => <text key={`l-${row.team}`} x={row.lx} y={row.ly} fill={row.isSaturdayGame ? '#e9d5ff' : '#c9d6df'} fontSize="10">{row.team} {row.label}</text>)}
        </svg>
        {hover && <div className="prop-zones-tooltip" style={{ left: 16, top: 16 }}>
          <b>{hover.row.team} {hover.row.matchupLabel}</b>
          <div>Offense L8: {formatStat(hover.row.x, metric)} {block.unit}</div>
          <div>{hover.row.opp} defense allowed L8: {formatStat(hover.row.y, metric)} {block.unit}</div>
          <div>{hover.row.quadrant} · {hover.row.gamesOff} / {hover.row.gamesDef} games</div>
        </div>}
      </div>
      <div className="prop-zones-legend">
        {QUADS.map(([label]) => <span className="prop-zones-quad" key={label}>{label}</span>)}
        <span>League median {formatStat(block.xMid, metric)} / {formatStat(block.yMid, metric)} · mean {formatStat(block.xMean, metric)} / {formatStat(block.yMean, metric)}</span>
      </div>
    </div>
  </section>
}
