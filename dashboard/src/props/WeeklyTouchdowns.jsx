import { useMemo, useState } from 'react'
import { calibrationBefore } from '../data/accuracy.js'
import { fileForWeek } from '../data/weekFiles.js'
import AvailTag from '../AvailTag.jsx'
import { useAvailability } from './statusContext.js'
import { bindHistoryPlayers } from './bindHistory.js'
import ColorLegend from './ColorLegend.jsx'
import { signalForTouchdownCard, touchdownFlagClass, touchdownFlagDetail, touchdownSignalsFromGames } from './ramsChiefsPilot.js'
import { chanceText, displayFlavor, priceText } from './tdRiskBoard.js'
import { aggregateWeekTouchdowns, filterWeekTouchdowns } from './weekTouchdowns.js'
import { kickoffEt } from './weekFlyers.js'
import './ramsChiefsPilot.css'
import './touchdowns.css'
import './weeklyFlyers.css'

const COLUMNS = [
  ['rank', '#'],
  ['player', 'Player'],
  ['team', 'Team'],
  ['modelProb', 'TD %'],
  ['prop', 'Prop'],
  ['game', 'Game'],
  ['price', 'Odds'],
  ['position', 'Pos'],
  ['role', 'Role'],
  ['slot', 'Slot'],
  ['status', 'Status'],
]

const POSITIONS = ['QB', 'RB', 'WR', 'TE']

function compareRows(a, b, key, dir) {
  const sign = dir === 'asc' ? 1 : -1
  let primary = 0
  if (key === 'player') primary = String(a.player).localeCompare(String(b.player))
  else if (key === 'team') primary = String(a.team).localeCompare(String(b.team))
  else if (key === 'prop') primary = String(a.prop).localeCompare(String(b.prop))
  else if (key === 'position') primary = String(a.position).localeCompare(String(b.position))
  else if (key === 'role') primary = String(a.role).localeCompare(String(b.role))
  else if (key === 'slot') primary = String(a.slot).localeCompare(String(b.slot))
  else if (key === 'game') primary = String(a.kickoff).localeCompare(String(b.kickoff))
  else primary = (a.modelProb ?? -1) - (b.modelProb ?? -1)
  if (primary) return primary * sign
  return (b.modelProb ?? -1) - (a.modelProb ?? -1) || String(a.player).localeCompare(String(b.player))
}

export default function WeeklyTouchdowns({ data, matchups, roster, onOpenGame }) {
  const book = useAvailability()
  const [team, setTeam] = useState('all')
  const [position, setPosition] = useState('all')
  const [sort, setSort] = useState({ key: 'modelProb', dir: 'desc' })
  const week = data?.week
  const risk = fileForWeek('tdRisk', week)
  const coverage = fileForWeek('coverage', week)
  const tdCoverage = fileForWeek('tdCoverage', week)
  const prior = calibrationBefore(week)
  const signals = useMemo(() => {
    if (data && roster) bindHistoryPlayers(data, roster)
    const map = new Map()
    for (const matchup of matchups || []) {
      map.set(matchup.id, touchdownSignalsFromGames(data?.games, matchup.away?.abbr, matchup.home?.abbr))
    }
    return map
  }, [data, roster, matchups])
  const listed = useMemo(() => aggregateWeekTouchdowns({
    file: risk.data,
    matchups,
    book,
    coverage: coverage.matched ? coverage.data : null,
    tdCoverage: tdCoverage.matched ? tdCoverage.data : null,
    rules: risk.data?.rules,
    coverageDamp: prior?.adjustments?.coverageDamp ?? 1,
  }), [risk, matchups, book, coverage, tdCoverage, prior])
  const filtered = useMemo(() => filterWeekTouchdowns(listed, { team, position }), [listed, team, position])
  const visible = useMemo(
    () => [...filtered].sort((a, b) => compareRows(a, b, sort.key, sort.dir)).map((row, index) => ({ ...row, rank: index + 1 })),
    [filtered, sort],
  )
  const teams = useMemo(() => [...new Set(listed.map(row => row.team).filter(Boolean))].sort(), [listed])
  const disclaimer = risk.data?.disclaimer || 'Model estimates for entertainment only, not betting advice.'
  const stale = tdCoverage.data

  function header(key, label) {
    const active = sort.key === key
    const dir = active && sort.dir === 'asc' ? 'ascending' : active ? 'descending' : 'none'
    const numeric = key === 'rank' || key === 'modelProb'
    return <th key={key} aria-sort={dir} className={numeric ? 'num' : ''}><button type="button" className="sort" onClick={() => setSort(current => ({ key, dir: current.key === key && current.dir === 'desc' ? 'asc' : 'desc' }))}>{label}</button></th>
  }

  return <section className="weekly-flyers" aria-label="Week Touchdowns">
    <p className="weekly-flyers-disclaimer">{disclaimer}</p>
    <ColorLegend />
    <p className="weekly-flyers-intro">Every player on this week’s Touchdowns boards, prepared the same way as the in-game tab. One row per player, at that player’s highest touchdown probability. Out, inactive, doubtful, and backup quarterbacks are left off.</p>
    {(stale?.stale || stale?.copyNote) ? <p className="td-stale" role="status"><strong>Stale coverage is off.</strong><span>2025 man/zone rates and the carried-forward defensive mix are not applied to these chances.</span></p> : null}
    {!risk.matched ? <p className="weekly-empty">Touchdown board for Week {week ?? '—'} is coming soon.</p> : <>
      <div className="weekly-flyers-strip">
        <span>Week {week ?? 'n/a'} · {matchups?.length || 0} games</span>
        <span>{visible.length} player {visible.length === 1 ? 'row' : 'rows'}</span>
        <span>Sorted by TD probability</span>
      </div>
      <div className="weekly-flyers-filters" aria-label="Filter week touchdowns">
        <label>Team<select value={team} onChange={event => setTeam(event.target.value)}><option value="all">All teams</option>{teams.map(abbr => <option key={abbr} value={abbr}>{abbr}</option>)}</select></label>
        <label>Position<select value={position} onChange={event => setPosition(event.target.value)}><option value="all">All positions</option>{POSITIONS.map(pos => <option key={pos}>{pos}</option>)}</select></label>
        <button type="button" onClick={() => { setTeam('all'); setPosition('all') }}>Reset</button>
      </div>
      {!visible.length ? <p className="weekly-empty">{listed.length ? 'No players match these filters.' : 'No touchdown rankings for this week.'}</p> : <div className="weekly-flyers-table"><table>
        <thead><tr>{COLUMNS.map(([key, label]) => header(key, label))}</tr></thead>
        <tbody>{visible.map(row => {
          const signal = signalForTouchdownCard(signals.get(row.gameId), row)
          const flagClass = touchdownFlagClass(signal)
          const flavor = displayFlavor(row)
          const odds = priceText(row)
          return <tr key={row.id} data-player={row.player} data-team={row.team} data-prob={row.modelProb}>
            <td className="num">{row.rank}</td>
            <td className="wrap"><strong>{row.player}</strong> {row.estimate ? <i className="td-flag">Estimate</i> : null} {flavor ? <em className="weekly-flag">{flavor}</em> : null} {flagClass ? <span className={flagClass} title={signal.note || signal.detail || signal.label}>{signal.label}</span> : null} {touchdownFlagDetail(signal) ? <small className="weekly-evidence">{touchdownFlagDetail(signal)}</small> : null} {row.reason ? <small className="weekly-evidence">{row.reason}</small> : null}</td>
            <td>{row.team}</td>
            <td className="num weekly-hit">{chanceText(row.modelProb)}</td>
            <td>{row.prop}</td>
            <td><button type="button" className="linkish" onClick={() => onOpenGame?.(row.gameId)}>{row.away} at {row.home}<br />{kickoffEt(row.kickoff) || 'n/a'}</button></td>
            <td>{odds === 'No price in the snapshot' ? '—' : odds}</td>
            <td>{row.position}</td>
            <td>{row.role || '—'}</td>
            <td>{row.slot}</td>
            <td>{/questionable/i.test(row.status || '') ? <AvailTag tag="Q" /> : row.status || '—'}</td>
          </tr>
        })}</tbody>
      </table></div>}
    </>}
  </section>
}
