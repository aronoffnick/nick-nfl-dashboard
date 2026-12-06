import { useMemo, useState } from 'react'
import WeeklyGames from './WeeklyGames.jsx'
import { isOutPlayer, removedLabel } from './availability.js'
import { formatEdge, formatModelPct, hideUnavailable } from './data/breakoutsBoard.js'
import { liveBreakouts } from './data/liveBreakouts.js'
import { useAvailability } from './props/statusContext.js'
import './Breakouts.css'

function BreakoutColumn({ board }) {
  const picks = board.picks
  return <section className="breakouts-column" aria-label="Breakouts (v3)">
    <h3>Breakouts (v3)</h3>
    {board.meta ? <p className="breakouts-meta">{board.meta}</p> : null}
    {board.snapshot?.oddsSource ? <p className="breakouts-source">{board.snapshot.oddsSource}</p> : null}
    {picks.length ? <ol className="breakouts-list">
      {picks.map(pick => <li key={`${pick.player}-${pick.prop}`} className="breakouts-card">
        <span className="breakouts-copy">
          <span className="breakouts-player">{pick.player}</span>
          <span className="breakouts-detail">{pick.team} · {pick.prop}</span>
          <span className="breakouts-edge">{formatEdge(pick.edgePct)}</span>
          <span className="breakouts-note">{pick.note}</span>
        </span>
        <span className="breakouts-odds is-real">
          <span>{pick.bookOdds}</span>
          <small>{pick.book}</small>
        </span>
      </li>)}
    </ol> : <p className="breakouts-empty">No v3 qualifiers in this snapshot.</p>}
  </section>
}

function LongshotColumn({ board }) {
  const props = board.longshots.props
  const title = board.longshots.title || 'Longshots by Odds Tier'
  return <section className="breakouts-column" aria-label={title}>
    <h3>{title}</h3>
    {props.length ? <ol className="breakouts-list">
      {props.map(prop => <li key={`${prop.player}-${prop.prop}`} className="breakouts-card longshot-card">
        <span className="longshot-tier">{prop.tier}</span>
        <span className="breakouts-copy">
          <span className="breakouts-player">{prop.player}</span>
          <span className="breakouts-detail">{prop.team} · {prop.prop}</span>
          <span className="breakouts-detail">{prop.game}</span>
          <span className="breakouts-note">{prop.note}</span>
        </span>
        <span className={prop.posted ? 'breakouts-odds is-real' : 'breakouts-odds is-fair'}>{prop.oddsLabel}</span>
      </li>)}
    </ol> : <p className="breakouts-empty">No longshots in this snapshot.</p>}
  </section>
}

function MilestonesDrawer({ board }) {
  const boards = board.milestones.boards
  const footnote = board.milestones.footnote
  return <div className="milestones-drawer" id="milestones-drawer">
    <div className="milestones-grid">
      {boards.map(item => <section key={item.id || item.title} className="milestone-board" aria-label={item.title}>
        <h3>{item.title}</h3>
        <ol className="milestone-list" start={item.rankStart || 1}>
          {item.rows.map(row => <li key={`${item.title}-${row.player}`} className="milestone-row">
            <span className="milestone-player">
              {row.player}
              <span className="milestone-team">{row.team}</span>
              {row.availability === 'Q' ? <span className="milestone-q">Q</span> : null}
              {row.tag ? <span className={row.fragile ? 'milestone-signal is-down' : 'milestone-signal'}>{row.tag}</span> : null}
              {row.coverageNote ? <small className="milestone-flag">{row.coverageNote}</small> : null}
            </span>
            <span className="milestone-stat">{formatModelPct(row.modelPct)}</span>
            <span className="milestone-stat">{row.hit}</span>
            <span className={row.posted ? 'milestone-odds is-real' : 'milestone-odds is-fair'}>{row.odds}</span>
          </li>)}
        </ol>
      </section>)}
    </div>
    {footnote ? <p className="milestones-note">{footnote}</p> : null}
  </div>
}

function namedRows(board) {
  return [
    ...(board?.picks || []),
    ...(board?.longshots?.props || []),
    ...(board?.milestones?.boards || []).flatMap(item => item?.rows || []),
  ]
}

function BreakoutsPanel({ open, onToggle, board, removed }) {
  const subtitle = board.criteriaLabel || 'Tightened v3 criteria · role-shift & ceiling qualifiers only'
  return <section className="breakouts-box" aria-label="Breakouts and longshots">
    <div className="breakouts-head">
      <div className="breakouts-title">
        <h2>Breakouts & Longshots</h2>
        <p className="breakouts-sub">{subtitle}</p>
      </div>
      <button
        type="button"
        className="breakouts-toggle"
        aria-expanded={open}
        aria-controls="milestones-drawer"
        onClick={onToggle}
      >Milestones Drawer {open ? '▴' : '▾'}</button>
    </div>
    <div className="breakouts-columns">
      <BreakoutColumn board={board} />
      <LongshotColumn board={board} />
    </div>
    {removed ? <p className="breakouts-source">{removed}</p> : null}
  </section>
}

export default function MatchupStrip({ matchups, onOpen }) {
  const [open, setOpen] = useState(false)
  const book = useAvailability()
  const raw = liveBreakouts()
  const board = useMemo(
    () => hideUnavailable(raw, person => isOutPlayer(person, book)),
    [book, raw],
  )
  const removed = removedLabel(namedRows(raw).filter(row => isOutPlayer({ name: row.player, team: row.team, id: row.id || row.espnId }, book)).map(row => ({ name: row.player, team: row.team })))
  return <div className="slate-stack">
    <div className="slate-strip">
      <div className="slate-strip-favorites">
        <WeeklyGames matchups={matchups} onOpen={onOpen} />
      </div>
      <BreakoutsPanel open={open} onToggle={() => setOpen(value => !value)} board={board} removed={removed} />
    </div>
    {open ? <MilestonesDrawer board={board} /> : null}
  </div>
}
