import { useEffect, useMemo, useState } from 'react'
import AvailTag from '../AvailTag.jsx'
import { fileForWeek, subscribeWeekFiles } from '../data/weekFiles.js'
import gradesFile from '../data/flyers-grades-2026.json' with { type: 'json' }
import { getRosters } from './data.js'
import Flyers from './Flyers.jsx'
import { resultLabel } from './flyersGrade.js'
import { DISCLAIMER, marketLabel } from './flyersWeeklyConfig.js'
import { filterRows, flyerQuery, isWeeklyRankingHash, parseFlyerQuery, sortRows } from './flyersWeekly.js'
import RoleTags from './RoleTags.jsx'
import './weeklyFlyers.css'

const COLUMNS = [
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

export default function WeeklyFlyers({ data, matchups, halfLife, onOpenGame }) {
  const [tick, setTick] = useState(0)
  const [surface, setSurface] = useState('weekly')
  const [filters, setFilters] = useState(() => parseFlyerQuery(typeof window === 'undefined' ? '' : window.location.hash.split('?')[1] || ''))
  const [sort, setSort] = useState({ key: filters.sort || 'score', dir: filters.dir || 'desc' })
  const [openPlayers, setOpenPlayers] = useState({})
  const [gameId, setGameId] = useState(matchups?.[0]?.id || '')
  const [rosters, setRosters] = useState(null)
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
    function onHash() {
      if (isWeeklyRankingHash(window.location.hash)) setSurface('weekly')
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])
  useEffect(() => {
    const next = flyerQuery({ ...filters, sort: sort.key, dir: sort.dir })
    if (isWeeklyRankingHash(window.location.hash) || window.location.hash === '') {
      if (window.location.hash !== next) window.history.replaceState(null, '', next)
    }
  }, [filters, sort])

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
    return sortRows(rows, sort.key, sort.dir).map((row, index) => ({ ...row, rank: index + 1 }))
  }, [board, filters, sort])

  const visible = useMemo(() => {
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

  useEffect(() => {
    if (surface !== 'matchup' || rosters || !data) return
    let live = true
    getRosters(data, () => {}).then(pack => { if (live) setRosters(pack) }).catch(() => { if (live) setRosters({ roster: {}, failed: [] }) })
    return () => { live = false }
  }, [surface, rosters, data])

  const selected = (matchups || []).find(game => String(game.id) === String(gameId)) || matchups?.[0]

  function header(key, label) {
    const active = sort.key === key
    const dir = active && sort.dir === 'asc' ? 'ascending' : active ? 'descending' : 'none'
    return <th aria-sort={dir} className={['name', 'market', 'kickoffEt', 'drivers', 'result'].includes(key) ? '' : 'num'}><button type="button" className="sort" onClick={() => setSort(current => ({ key, dir: current.key === key && current.dir === 'desc' ? 'asc' : 'desc' }))}>{label}</button></th>
  }

  const noGrades = !gradesFile?.weeks || !Object.values(gradesFile.weeks).some(week => (week.rows || []).some(row => row.result && row.result !== 'pending'))

  return <section className="weekly-flyers" aria-label="Weekly Flyers">
    <p className="weekly-flyers-disclaimer">{DISCLAIMER}</p>
    <div className="weekly-flyers-switch" role="group" aria-label="Flyers view">
      <button type="button" aria-pressed={surface === 'weekly'} onClick={() => setSurface('weekly')}>Weekly ranking</button>
      <button type="button" aria-pressed={surface === 'matchup'} onClick={() => setSurface('matchup')}>By matchup</button>
    </div>
    {surface === 'matchup' ? <MatchupSurface data={data} matchup={selected} matchups={matchups} halfLife={halfLife} gameId={selected?.id || ''} setGameId={setGameId} rosters={rosters} onWeekly={() => { setSurface('weekly'); if (window.location.hash !== '#flyers') window.location.hash = '#flyers'; window.dispatchEvent(new window.HashChangeEvent('hashchange')) }} /> : <>
      <div className="weekly-flyers-strip">
        <span>Week {data?.week ?? 'n/a'} · {board?.games?.length || matchups?.length || 0} games</span>
        <span>{board?.counts?.shown ?? ranked.length} priced rows</span>
        <span>{board?.counts?.droppedNoPrice ?? 0} dropped for no price</span>
        <span>{board?.counts?.droppedStale ?? 0} dropped for stale odds</span>
        <span>{noGrades ? 'No graded weeks yet' : `Season ${gradeText(season)}`}</span>
      </div>
      <div className="weekly-flyers-filters">
        <label>Position<select value={filters.pos} onChange={event => update({ pos: event.target.value })}><option value="">All</option>{['QB', 'RB', 'WR', 'TE'].map(pos => <option key={pos}>{pos}</option>)}</select></label>
        <label>Prop<select value={filters.type} onChange={event => update({ type: event.target.value })}><option value="">All</option><option value="atd">Anytime TD</option><option value="td2">2+ TDs</option><option value="rushYds">Rush yds</option><option value="recYds">Rec yds</option><option value="rec">Receptions</option><option value="passYds">Pass yds</option></select></label>
        <label>Game<select value={filters.game} onChange={event => update({ game: event.target.value })}><option value="">All</option>{(matchups || []).map(game => <option key={game.id} value={game.id}>{game.away?.abbr} at {game.home?.abbr}</option>)}</select></label>
        <label>Team<select value={filters.team} onChange={event => update({ team: event.target.value })}><option value="">All</option>{[...new Set((board?.rows || []).map(row => row.team))].sort().map(team => <option key={team}>{team}</option>)}</select></label>
        <label>Min odds<select value={filters.minOdds || '250'} onChange={event => update({ minOdds: event.target.value })}>{[250, 400, 600, 1000, 2000].map(value => <option key={value} value={value}>+{value}</option>)}</select></label>
        <label>Min score<input value={filters.minScore} onChange={event => update({ minScore: event.target.value })} inputMode="decimal" /></label>
        <label><span>Hide Questionable</span><input type="checkbox" checked={filters.hideQuestionable} onChange={event => update({ hideQuestionable: event.target.checked })} /></label>
        <label><span>Show all</span><input type="checkbox" checked={filters.showAll} onChange={event => update({ showAll: event.target.checked })} /></label>
      </div>
      {!ranked.length && (board?.state === 'stale' || (board?.counts?.droppedStale || 0) > 0) ? <p className="weekly-empty">Odds are older than 12 hours. Waiting for the next snapshot.</p> : null}
      {!ranked.length && board?.state !== 'stale' && !(board?.counts?.droppedStale > 0) ? <p className="weekly-empty">No priced flyers yet. Prices post later in the week. Nothing is estimated without a price.</p> : null}
      {file.loading && !board ? <p className="notice">Loading the weekly board…</p> : null}
      {ranked.length ? <div className="weekly-flyers-table"><table>
        <thead><tr>{COLUMNS.map(([key, label]) => header(key, label))}</tr></thead>
        <tbody>{visible.map(row => {
          const grade = gradedById.get(row.id)
          return <tr key={row.id}>
            <td className="num">{row.rank}</td>
            <td><strong>{row.name}</strong> <small>{row.team} {row.pos}</small> {row.tier ? <em className="weekly-flag">{row.tier}</em> : null} <RoleTags player={row} week={data?.week} /> {row.flags?.includes('Q') ? <AvailTag tag="Q" /> : null} {(row.flags || []).filter(flag => flag !== 'Q').map(flag => <em key={flag} className="weekly-flag">{flag}</em>)} {extra[row.espnId] > 2 && !openPlayers[row.espnId] ? <button type="button" className="weekly-more" onClick={() => setOpenPlayers(current => ({ ...current, [row.espnId]: true }))}>+{extra[row.espnId] - 2} more</button> : null}</td>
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
      {(board?.modelOnly || []).length ? <details><summary>Model ladder, unpriced, not graded ({board.modelOnly.length})</summary><p>These rungs have no regulated-book price. The number is the model probability, not a sportsbook quote, and it is never graded.</p><ul>{board.modelOnly.slice(0, 40).map(row => <li key={row.id}>{row.name} {row.team} {marketLabel(row.market, row.threshold)} · model {pct(row.pModel)} · score {num(row.score)}</li>)}</ul></details> : null}
      {(board?.dropped || []).length ? <details><summary>Dropped ({board.dropped.length})</summary><ul>{board.dropped.slice(0, 80).map((row, index) => <li key={`${row.name}-${row.market}-${index}`}>{row.name} {row.team} · {row.reason}{row.market ? ` · ${row.market}` : ''}</li>)}</ul></details> : null}
      <GradeTable grades={gradesFile} week={data?.week} />
    </>}
  </section>
}

function GradeTable({ grades, week }) {
  const weeks = Object.keys(grades?.weeks || {})
  if (!weeks.length) return <p className="weekly-empty">No graded weeks yet</p>
  const block = grades.weeks[String(week)]
  if (!block) return <p className="weekly-empty">No graded weeks yet</p>
  return <div className="weekly-flyers-strip"><span>This week {gradeText(block.summary?.all)}</span><span>Top 10 {gradeText(block.summary?.top10)}</span><span>A-tier {gradeText(block.summary?.tierA)}</span></div>
}

function MatchupSurface({ data, matchup, matchups, halfLife, gameId, setGameId, rosters, onWeekly }) {
  return <div>
    <p className="weekly-flyers-strip"><button type="button" onClick={onWeekly}>See weekly ranking</button></p>
    {!matchup ? <p className="weekly-empty">No matchup is on the slate.</p> : <>
      <label>Matchup<select value={gameId || ''} onChange={event => setGameId(event.target.value)}>{(matchups || []).map(game => <option key={game.id} value={game.id}>{game.away?.abbr} at {game.home?.abbr}</option>)}</select></label>
      {rosters?.roster ? <Flyers data={data} matchup={matchup} roster={rosters.roster} halfLife={halfLife} lookbackWindow={null} includeBackups={false} /> : <p className="notice">Loading the matchup board…</p>}
    </>}
  </div>
}
