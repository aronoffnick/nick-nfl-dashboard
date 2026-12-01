import { useState } from 'react'
import { breakoutsBoard, breakoutsCanExpand, visibleBreakouts } from './data/breakoutsBoard.js'
import './Breakouts.css'

export default function Breakouts() {
  const [expanded, setExpanded] = useState(false)
  const picks = visibleBreakouts(breakoutsBoard, expanded)
  if (!picks.length) return null
  const canToggle = breakoutsCanExpand(breakoutsBoard)
  return <section className="breakouts-box" aria-label="Breakouts">
    <div className="breakouts-head">
      <h2>Breakouts</h2>
      {canToggle && <button
        type="button"
        className="breakouts-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded(open => !open)}
      >{expanded ? 'Show top 3' : 'Show top 6'}</button>}
    </div>
    {breakoutsBoard.meta ? <p className="breakouts-meta">{breakoutsBoard.meta}</p> : null}
    <ol className="breakouts-list">
      {picks.map(pick => <li key={pick.callId || `${pick.player}-${pick.prop}`} className="breakouts-card">
        <span className="breakouts-copy">
          <span className="breakouts-player">{pick.player}</span>
          <span className="breakouts-detail">{pick.team} · {pick.prop}</span>
        </span>
        <span className="breakouts-odds" title={pick.book || undefined}>{pick.bookOdds}</span>
      </li>)}
    </ol>
  </section>
}
