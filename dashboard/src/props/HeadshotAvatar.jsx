import { useState } from 'react'
import { playerInitials, teamColor } from './propZones.js'

export default function HeadshotAvatar({ name, url, team, color, className = 'lab-avatar', size }) {
  const [failed, setFailed] = useState(false)
  const fill = color || teamColor(team)
  const style = size ? { width: size, height: size, background: fill } : { background: fill }
  if (!url || failed) {
    return <span className={`${className} lab-avatar-fallback`} style={style} aria-hidden="true">{playerInitials(name)}</span>
  }
  return <img
    className={className}
    src={url}
    alt=""
    width={size}
    height={size}
    onError={() => setFailed(true)}
  />
}

export function ScatterHeadshot({ name, url, team, x, y, size = 18 }) {
  const [failed, setFailed] = useState(false)
  const r = size / 2
  if (!url || failed) {
    return <g>
      <circle cx={x} cy={y} r={r} fill={teamColor(team)} />
      <text x={x} y={y + 3} textAnchor="middle" fill="#f8fafc" fontSize="7" fontWeight="800">{playerInitials(name)}</text>
    </g>
  }
  return <image
    href={url}
    x={x - r}
    y={y - r}
    width={size}
    height={size}
    clipPath={`circle(${r}px at ${r}px ${r}px)`}
    onError={() => setFailed(true)}
  />
}
