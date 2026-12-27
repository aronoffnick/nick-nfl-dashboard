import { useEffect, useMemo, useState } from 'react'
import AvailTag from '../AvailTag.jsx'
import { fileForWeek, subscribeWeekFiles } from '../data/weekFiles.js'
import gradesFile from '../data/flyers-grades-2026.json' with { type: 'json' }
import { useAvailability } from './statusContext.js'
import { bindHistoryPlayers } from './bindHistory.js'
import { breakoutFlyerRows, matchEvidence } from './Flyers.jsx'
import { SEASON_WINDOW } from './model.js'
import { FLYER_MIN_HIT_RATE, MIN_SIMILARITY } from './flyersView.js'
import { resultLabel } from './flyersGrade.js'
import { DISCLAIMER, marketLabel } from './flyersWeeklyConfig.js'
import { THRESHOLDS } from './thresholds.js'
import { filterRows, parseFlyerQuery, rankRows, sortRows } from './flyersWeekly.js'
import {
  aggregateWeekFlyers,
  filterWeekFlyers,
  flyerPriceText,
  keepFlyerRow,
  kickoffEt,
} from './weekFlyers.js'
import { depthLabel } from './roleData.js'
import './weeklyFlyers.css'

const PRICED_COLUMNS = [
  ['rank', '#'],
  ['name', 'Player'],
  ['market', 'Type'],
  ['kickoffEt', 'Game'],
  ['price', 'Best price'],
  ['priceAsOfEt', 'Odds as of'],
  ['impBook', 'Implied %'],
  ['fairP', 'Fair %'],
  ['edgePp', 'Edge pp'],
  ['evPct', 'EV %'],
  ['pModel', 'Model %'],
  ['score', 'Score'],
  ['M', 'M'],
  ['V', 'V'],
  ['S', 'S'],
  ['T', 'T'],
  ['P', 'P'],
  ['roleCertainty', 'RC'],
  ['drivers', 'Why'],
  ['result', 'Result'],
]

const HIT_COLUMNS = [
  ['rank', '#'],
  ['player', 'Player'],
  ['team', 'Team'],
  ['rate', 'Hit rate'],
  ['stat', 'Stat line'],
  ['game', 'Game'],
  ['price', 'Odds'],
  ['similarity', 'Role match'],
  ['sample', 'Sample'],
  ['opponent', 'Opponent'],
]

function pct(value) {
  return Number.isFinite(Number(value)) ? `${(Number(value) * 100).toFixed(1)}%` : 'n/a'
}

function num(value) {
  return Number.isFinite(Number(value)) ? Number(value).toFixed(1) : 'n/a'
}

function odds(price) {
  const n = Number(price)
  if (!Number.isFinite(n)) return 'n/a'
  return n > 0 ? `+${n}` : String(n)
}

function ageClass(iso) {
  const then = Date.parse(iso || '')
  if (!Number.isFinite(then)) return ''
  return Date.now() - then > 3 * 3600 * 1000 ? 'weekly-stale' : ''
}

function gradeText(summary) {
  if (!summary || !summary.settled) return 'No graded weeks yet'
  if (summary.countsOnly || summary.settled < 10) return `${summary.hits}/${summary.settled} settled`
  const rate = `${(summary.hitRate * 100).toFixed(1)}%`
  const band = summary.wilson90 ? ` (${(summary.wilson90[0] * 100).toFixed(0)}–${(summary.wilson90[1] * 100).toFixed(0)}%)` : ''
  const sample = summary.smallSample ? ' · small sample' : ''
  return `${summary.hits}/${summary.settled} · ${rate}${band} · ${summary.units}u · ROI ${summary.roi == null ? 'n/a' : `${(summary.roi * 100).toFixed(1)}%`}${sample}`
}

function hitPct(rate) {
  return Number.isFinite(rate) ? `${Math.round(rate * 100)}%` : '—'
}

function lineText(row) {
  if (!Number.isFinite(Number(row.line))) return row.statTitle || '—'
  const line = Number.isInteger(Number(row.line)) ? String(row.line) : Number(row.line).toFixed(1)
  return `${row.statTitle} · ${line}+`
}

function roleName(pos) {
  return pos === 'RB' ? 'RB/FB' : pos
}

function positionChip(row, week) {
  if (row.tier && /^(WR|RB|TE)\d/.test(row.tier)) return row.tier
  return depthLabel({
    name: row.player || row.name,
    pos: row.pos || (row.position === 'RB' ? 'RB' : row.position),
    position: row.pos || row.position,
  }, week) || row.position || row.pos || ''
}

function PlayerCell({ name, chip, extra, evidence }) {
  const title = [name, chip, evidence].filter(Boolean).join(' · ')
  return <td className="flyer-player-cell" title={title}>
    <span className="flyer-player-name"><strong>{name || 'No current player'}</strong>{extra}</span>
    <span className="flyer-pos-slot">{chip ? <span className="flyer-pos-chip">{chip}</span> : null}</span>
    <small className="weekly-evidence">{evidence || '\u00a0'}</small>
  </td>
}

function compareHitRows(a, b, key, dir) {
  const sign = dir === 'asc' ? 1 : -1
  let primary = 0
  if (key === 'player') primary = String(a.player).localeCompare(String(b.player))
  else if (key === 'team') primary = String(a.team).localeCompare(String(b.team))
  else if (key === 'stat') primary = String(a.statTitle).localeCompare(String(b.statTitle)) || Number(a.line) - Number(b.line)
  else if (key === 'similarity') primary = (a.similarity ?? -1) - (b.similarity ?? -1)
  else if (key === 'game' || key === 'kickoff') primary = String(a.kickoff).localeCompare(String(b.kickoff))
  else if (key === 'opponent') primary = String(a.opponentName || a.opponent).localeCompare(String(b.opponentName || b.opponent))
  else if (key === 'sample') primary = (a.hits ?? -1) - (b.hits ?? -1)
  else primary = (a.rate ?? -1) - (b.rate ?? -1)
  if (primary) return primary * sign
  return (b.rate ?? -1) - (a.rate ?? -1) || (b.hits ?? 0) - (a.hits ?? 0) || (b.similarity ?? -1) - (a.similarity ?? -1) || String(a.player).localeCompare(String(b.player)) || String(a.statTitle || '').localeCompare(String(b.statTitle || ''))
}

export default function WeeklyFlyers({ data, matchups, halfLife, roster, onOpenGame }) {
  const book = useAvailability()
  const [tick, setTick] = useState(0)
  const [team, setTeam] = useState('all')
  const [position, setPosition] = useState('all')
  const [sort, setSort] = useState({ key: 'rate', dir: 'desc' })
  const [filters, setFilters] = useState(() => parseFlyerQuery(typeof window === 'undefined' ? '' : window.location.hash.split('?')[1] || ''))
  const [pricedSort, setPricedSort] = useState({ key: filters.sort || 'score', dir: filters.dir || 'desc' })
  const [openPlayers, setOpenPlayers] = useState({})
  const [listed, setListed] = useState([])
  const [building, setBuilding] = useState(false)
  useEffect(() => subscribeWeekFiles(() => setTick(value => value + 1)), [])
  const file = useMemo(() => {
    void tick
    return fileForWeek('flyers', data?.week)
  }, [tick, data?.week])
  const board = file.data
  const grades = gradesFile?.weeks?.[String(data?.week)]
  const season = gradesFile?.seasonToDate?.all
  const gradedById = useMemo(() => new Map((grades?.rows || []).map(row => [row.id, row])), [grades])

  useEffect(() => {
    if (!data || !roster) {
      setListed([])
      setBuilding(false)
      return
    }
    let cancel = false
    setBuilding(true)
    const handle = setTimeout(() => {
      bindHistoryPlayers(data, roster)
      const rows = aggregateWeekFlyers({
        matchups,
        pricedRows: board?.rows || [],
        rowsForMatchup: matchup => {
          const pack = breakoutFlyerRows(data, matchup, roster, halfLife, SEASON_WINDOW, book, false)
          return pack.shown.map(item => ({
            ...item,
            evidence: item.view?.closest ? matchEvidence(item.theme, item.view.closest) : '',
          }))
        },
      }).filter(row => keepFlyerRow(row, book))
      if (cancel) return
      setListed(rows)
      setBuilding(false)
    }, 0)
    return () => { cancel = true; clearTimeout(handle) }
  }, [data, matchups, roster, halfLife, book, board])

  const filtered = useMemo(() => filterWeekFlyers(listed, { team, position }), [listed, team, position])
  const visible = useMemo(
    () => [...filtered].sort((a, b) => compareHitRows(a, b, sort.key, sort.dir)).map((row, index) => ({ ...row, rank: index + 1 })),
    [filtered, sort],
  )
  const teams = useMemo(() => [...new Set(listed.map(row => row.team).filter(Boolean))].sort(), [listed])

  function update(partial) {
    setFilters(current => ({ ...current, ...partial }))
  }

  const ranked = useMemo(() => {
    const rows = filterRows(board?.rows || [], {
      pos: filters.pos,
      type: filters.type,
      game: filters.game,
      team: filters.team,
      minOdds: filters.minOdds,
      minScore: filters.minScore,
      hideQuestionable: filters.hideQuestionable,
      showAll: filters.showAll,
    })
    return sortRows(rows, pricedSort.key, pricedSort.dir)
      .filter(row => keepFlyerRow(row, book))
      .map((row, index) => ({ ...row, rank: index + 1 }))
  }, [board, filters, pricedSort, book])

  const pricedVisible = useMemo(() => {
    const counts = {}
    return ranked.filter(row => {
      counts[row.espnId] = (counts[row.espnId] || 0) + 1
      return openPlayers[row.espnId] || counts[row.espnId] <= 2
    })
  }, [ranked, openPlayers])

  const extra = useMemo(() => {
    const counts = {}
    for (const row of ranked) counts[row.espnId] = (counts[row.espnId] || 0) + 1
    return counts
  }, [ranked])
  const modelOnlyVisible = useMemo(
    () => rankRows((board?.modelOnly || []).filter(row => keepFlyerRow(row, book))),
    [board, book],
  )

  function hitHeader(key, label) {
    const active = sort.key === key
    const dir = active && sort.dir === 'asc' ? 'ascending' : active ? 'descending' : 'none'
    const numeric = ['rank', 'rate', 'similarity', 'sample'].includes(key)
    return <th key={key} aria-sort={dir} className={numeric ? 'num' : ''}><button type="button" className="sort" onClick={() => setSort(current => ({ key, dir: current.key === key && current.dir === 'desc' ? 'asc' : 'desc' }))}>{label}</button></th>
  }

  function pricedHeader(key, label) {
    const active = pricedSort.key === key
    const dir = active && pricedSort.dir === 'asc' ? 'ascending' : active ? 'descending' : 'none'
    return <th key={key} aria-sort={dir} className={['name', 'market', 'kickoffEt', 'drivers', 'result'].includes(key) ? '' : 'num'}><button type="button" className="sort" onClick={() => setPricedSort(current => ({ key, dir: current.key === key && current.dir === 'desc' ? 'asc' : 'desc' }))}>{label}</button></th>
  }

  const noGrades = !gradesFile?.weeks || !Object.values(gradesFile.weeks).some(week => (week.rows || []).some(row => row.result && row.result !== 'pending'))
  const rateFloor = Math.round(FLYER_MIN_HIT_RATE * 100)
  const roleFloor = Math.round(MIN_SIMILARITY * 100)
  const empty = !roster || building
    ? null
    : !listed.length
      ? `No themes at ${rateFloor}%+ for this week.`
      : !visible.length
        ? 'No themes match these filters.'
        : null

  return <section className="weekly-flyers" aria-label="Week Flyers">
    <p className="weekly-flyers-disclaimer">{DISCLAIMER}</p>
    <p className="weekly-flyers-intro">Breakout lines from every game this week, the same rows as each game’s Flyers tab. A row stays when the hit rate is at least {rateFloor}% and the closest role match is at least {roleFloor}%. One row per player and stat, sorted by hit rate. The hit rate is historical evidence against that defense, not a forecast.</p>
    <div className="weekly-flyers-strip">
      <span>Week {data?.week ?? 'n/a'} · {matchups?.length || 0} games</span>
      <span>{visible.length} flyer {visible.length === 1 ? 'row' : 'rows'}</span>
      <span>Sorted by hit rate</span>
    </div>
    <div className="weekly-flyers-filters" aria-label="Filter week flyers">
      <label>Team<select value={team} onChange={event => setTeam(event.target.value)}><option value="all">All teams</option>{teams.map(abbr => <option key={abbr} value={abbr}>{abbr}</option>)}</select></label>
      <label>Position<select value={position} onChange={event => setPosition(event.target.value)}><option value="all">All positions</option>{Object.keys(THRESHOLDS).map(pos => <option key={pos} value={pos}>{roleName(pos)}</option>)}</select></label>
      <button type="button" onClick={() => { setTeam('all'); setPosition('all') }}>Reset</button>
    </div>
    {!roster || building ? <p className="notice">{roster ? 'Building the week board…' : 'Loading rosters for the week board…'}</p> : null}
    {empty ? <p className="weekly-empty">{empty}</p> : null}
    {visible.length ? <div className="weekly-flyers-table weekly-hit-table"><table>
      <thead><tr>{HIT_COLUMNS.map(([key, label]) => hitHeader(key, label))}</tr></thead>
      <tbody>{visible.map(row => {
        const price = flyerPriceText(row)
        return <tr key={`${row.gameId}:${row.position}:${row.player || row.teamId}:${row.statKey}:${row.line}`} data-player={row.player} data-stat={row.statKey} data-rate={row.rate ?? ''}>
          <td className="num">{row.rank}</td>
          <PlayerCell
            name={row.player}
            chip={positionChip(row, data?.week)}
            evidence={row.evidence}
            extra={<>
              {row.availabilityTag === 'Q' || /^Questionable/i.test(row.flag) ? <AvailTag tag="Q" /> : null}
              {row.flag ? <em className="weekly-flag">{row.flag}</em> : null}
              {row.roleNote ? <em className="weekly-flag">{row.roleNote}</em> : null}
            </>}
          />
          <td>{row.team}</td>
          <td className="num weekly-hit">{hitPct(row.rate)}</td>
          <td>{lineText(row)}{row.note ? <small className="weekly-evidence">{row.note}</small> : null}</td>
          <td><button type="button" className="linkish" onClick={() => onOpenGame?.(row.gameId)}>{row.away} at {row.home}<br />{kickoffEt(row.kickoff) || 'n/a'}</button></td>
          <td>{price || '—'}</td>
          <td className="num">{row.similarity == null ? '—' : `${Math.round(row.similarity * 100)}%`}</td>
          <td className="num">{Number.isFinite(row.hits) && Number.isFinite(row.n) ? `${row.hits}/${row.n}` : '—'}</td>
          <td>{row.opponentName || row.opponent}</td>
        </tr>
      })}</tbody>
    </table></div> : null}
    <details className="weekly-priced">
      <summary>Priced ranking</summary>
      <p className="weekly-flyers-intro">The priced board is a separate ranking by model score. It is not the hit-rate list above. Grades still read this board.</p>
      <div className="weekly-flyers-strip">
        <span>{board?.counts?.shown ?? ranked.length} priced rows</span>
        <span>{board?.counts?.droppedNoPrice ?? 0} dropped for no price</span>
        <span>{board?.counts?.droppedStale ?? 0} dropped for stale odds</span>
        <span>{noGrades ? 'No graded weeks yet' : `Season ${gradeText(season)}`}</span>
      </div>
      <div className="weekly-flyers-filters">
        <label>Position<select value={filters.pos} onChange={event => update({ pos: event.target.value })}><option value="">All</option>{['QB', 'RB', 'WR', 'TE'].map(pos => <option key={pos}>{pos}</option>)}</select></label>
        <label>Prop<select value={filters.type} onChange={event => update({ type: event.target.value })}><option value="">All</option><option value="atd">Anytime TD</option><option value="td2">2+ TDs</option><option value="rushYds">Rush yds</option><option value="recYds">Rec yds</option><option value="rec">Receptions</option><option value="passYds">Pass yds</option></select></label>
        <label>Game<select value={filters.game} onChange={event => update({ game: event.target.value })}><option value="">All</option>{(matchups || []).map(game => <option key={game.id} value={game.id}>{game.away?.abbr} at {game.home?.abbr}</option>)}</select></label>
        <label>Team<select value={filters.team} onChange={event => update({ team: event.target.value })}><option value="">All</option>{[...new Set((board?.rows || []).map(row => row.team))].sort().map(abbr => <option key={abbr}>{abbr}</option>)}</select></label>
        <label>Min odds<select value={filters.minOdds || '250'} onChange={event => update({ minOdds: event.target.value })}>{[250, 400, 600, 1000, 2000].map(value => <option key={value} value={value}>+{value}</option>)}</select></label>
        <label>Min score<input value={filters.minScore} onChange={event => update({ minScore: event.target.value })} inputMode="decimal" /></label>
        <label><span>Hide Questionable</span><input type="checkbox" checked={filters.hideQuestionable} onChange={event => update({ hideQuestionable: event.target.checked })} /></label>
        <label><span>Show all</span><input type="checkbox" checked={filters.showAll} onChange={event => update({ showAll: event.target.checked })} /></label>
      </div>
      {!ranked.length && (board?.state === 'stale' || (board?.counts?.droppedStale || 0) > 0) ? <p className="weekly-empty">Odds are older than 12 hours. Waiting for the next snapshot.</p> : null}
      {!ranked.length && board?.state !== 'stale' && !(board?.counts?.droppedStale > 0) ? <p className="weekly-empty">No priced flyers yet. Prices post later in the week. Nothing is estimated without a price.</p> : null}
      {file.loading && !board ? <p className="notice">Loading the weekly board…</p> : null}
      {ranked.length ? <div className="weekly-flyers-table"><table>
        <thead><tr>{PRICED_COLUMNS.map(([key, label]) => pricedHeader(key, label))}</tr></thead>
        <tbody>{pricedVisible.map(row => {
          const grade = gradedById.get(row.id)
          return <tr key={row.id}>
            <td className="num">{row.rank}</td>
            <PlayerCell
              name={row.name}
              chip={positionChip(row, data?.week)}
              extra={<>
                <small className="flyer-player-team">{row.team}</small>
                {row.flags?.includes('Q') ? <AvailTag tag="Q" /> : null}
                {(row.flags || []).filter(flag => flag !== 'Q').map(flag => <em key={flag} className="weekly-flag">{flag}</em>)}
                {extra[row.espnId] > 2 && !openPlayers[row.espnId] ? <button type="button" className="weekly-more" onClick={() => setOpenPlayers(current => ({ ...current, [row.espnId]: true }))}>+{extra[row.espnId] - 2} more</button> : null}
              </>}
            />
            <td>{marketLabel(row.market, row.threshold)}</td>
            <td><button type="button" className="linkish" onClick={() => onOpenGame?.(row.gameId)}>{row.team} at {row.opp}<br />{row.kickoffEt || 'n/a'}</button></td>
            <td>{odds(row.price)} {row.book || 'n/a'}</td>
            <td className={ageClass(row.priceAsOf)}>{row.priceAsOfEt || 'n/a'}</td>
            <td className="num">{pct(row.impBook)}</td>
            <td className="num">{pct(row.fairP)}</td>
            <td className="num">{num(row.edgePp)}</td>
            <td className="num">{num(row.evPct)}</td>
            <td className="num">{pct(row.pModel)}</td>
            <td className="num">{num(row.score)} {row.tierGrade || ''}</td>
            {['M', 'V', 'S', 'T', 'P'].map(key => <td key={key} className="num"><span className="weekly-bars"><i style={{ height: `${Math.max(4, (row.components?.[key] || 0) / 5)}px` }} /></span> {num(row.components?.[key])}</td>)}
            <td className="num">{num(row.roleCertainty)}</td>
            <td>{(row.drivers || []).map(line => <div key={line}>{line}</div>)}</td>
            <td>{grade ? resultLabel(grade) : ''}</td>
          </tr>
        })}</tbody>
      </table></div> : null}
      {modelOnlyVisible.length ? <details><summary>Model ladder, unpriced, not graded ({modelOnlyVisible.length})</summary><p>These rungs have no regulated-book price. The number is the model probability, not a sportsbook quote, and it is never graded.</p><ul>{modelOnlyVisible.slice(0, 40).map(row => <li key={row.id}>{row.name} {row.team} {marketLabel(row.market, row.threshold)} · model {pct(row.pModel)} · score {num(row.score)}</li>)}</ul></details> : null}
      {(board?.dropped || []).length ? <details><summary>Dropped ({board.dropped.length})</summary><ul>{board.dropped.slice(0, 80).map((row, index) => <li key={`${row.name}-${row.market}-${index}`}>{row.name} {row.team} · {row.reason}{row.market ? ` · ${row.market}` : ''}</li>)}</ul></details> : null}
      <GradeTable grades={gradesFile} week={data?.week} />
    </details>
  </section>
}

function GradeTable({ grades, week }) {
  const weeks = Object.keys(grades?.weeks || {})
  if (!weeks.length) return <p className="weekly-empty">No graded weeks yet</p>
  const block = grades.weeks[String(week)]
  if (!block) return <p className="weekly-empty">No graded weeks yet</p>
  return <div className="weekly-flyers-strip"><span>This week {gradeText(block.summary?.all)}</span><span>Top 10 {gradeText(block.summary?.top10)}</span><span>A-tier {gradeText(block.summary?.tierA)}</span></div>
}
