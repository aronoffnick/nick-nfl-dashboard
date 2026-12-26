import { useState } from 'react'
import TeamEruptionScatter from './TeamEruptionScatter.jsx'
import PlayerMatchupScatter from './PlayerMatchupScatter.jsx'
import './propZones.css'

export default function PropZonesBoard({ week, initialView = 'eruption' }) {
  const [view, setView] = useState(initialView === 'players' ? 'players' : 'eruption')
  return <section className="prop-zones" aria-label="Week stats">
    <nav className="week-stats-nav" aria-label="Stats views">
      <button type="button" className={view === 'eruption' ? 'active' : ''} aria-pressed={view === 'eruption'} onClick={() => { setView('eruption'); if (typeof window !== 'undefined') window.location.hash = '#week-stats' }}>Team Eruption Scatter</button>
      <button type="button" className={view === 'players' ? 'active' : ''} aria-pressed={view === 'players'} onClick={() => { setView('players'); if (typeof window !== 'undefined') window.location.hash = '#week-stats/players' }}>Player Matchup Scatter</button>
    </nav>
    {view === 'eruption' ? <TeamEruptionScatter week={week} /> : <PlayerMatchupScatter week={week} />}
  </section>
}
