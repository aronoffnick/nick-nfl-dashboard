import { useEffect, useMemo, useRef, useState } from 'react'
import { mergeOdds } from '../matchupValue.js'
import { fileForWeek, roleBookForWeek, subscribeWeekFiles } from '../data/weekFiles.js'
import {
  bookQuote,
  buildCustomParlays,
  combineLegs,
  filterByMatchups,
  formatChance,
  filterMismatchPools,
  formatSignedChance,
  gameCorrelations,
  groupMatchupsByKickoff,
  kickoffWindowNotes,
  MATCHUP_LABEL,
  matchupLabel,
  matchupSelectionState,
  oddsDirection,
  outcomeCandidates,
  planMatchupSlip,
  presentLegs,
  propCandidates,
  revealedLegs,
  runningAmerican,
  selectAllMatchupIds,
  setWindowMatchups,
  shortTeamName,
  slateMismatchSummary,
  teamSpreadLabel,
  toggleMatchupId,
  windowSelectionState,
} from './customParlay.js'
import { shippedFeatureWeights } from './featureRank.js'
import { FLYER_TIERS, flyerThemeOptions, ROLE_FILTERS, TREND_FILTERS } from './generatorFilters.js'
import { availabilityTag, dropOutLegs, removedLabel } from './availability.js'
import { useAvailability } from './statusContext.js'
import AvailTag from '../AvailTag.jsx'
import { mismatchPointsPhrase, mismatchRuleText, mismatchTuningNote } from './mismatchThresholds.js'
import { bookShort, buildTdScorers, collectTdPrices, filterTdAxis } from './tdScorers.js'
import './customParlay.css'

const EMPTY_TYPES = { outcome: true, td: true, prop: true }
const MISMATCH_RULE = mismatchRuleText()
const MISMATCH_POINTS = mismatchPointsPhrase()
const MISMATCH_TUNING = mismatchTuningNote()
const SNAPSHOT_NOTE = 'Unstarted games only. Prices are a static snapshot, not live odds. A getoddy moneyline is kept when one was already saved. Otherwise the price is the ESPN scoreboard odds snapshot. A nearest-line prop price is labeled with the book line and is not the model line.'

function formatBook(price) {
  const n = Number(price)
  if (!Number.isFinite(n) || n === 0) return '—'
  return n > 0 ? `+${n}` : String(n)
}

function valueDetail(leg) {
  const bookName = leg.book ? ` ${bookShort(leg.book)}` : ''
  const nearest = leg.lineNote ? ` · ${leg.lineNote}` : ''
  if (!leg.hasLine) return `No line yet · Fair ${formatBook(leg.fairLine)}`
  const tag = leg.valueTag === 'undervalued' ? 'Undervalued ↑' : leg.valueTag === 'overvalued' ? 'Overvalued ↓' : 'Fair'
  return `Book ${formatBook(leg.bookLine)}${bookName}${nearest} · Fair ${formatBook(leg.fairLine)} · ${tag}`
}

function mismatchCopy(leg) {
  if (!leg.mismatch || !leg.hasLine) return ''
  const fair = formatBook(leg.fairLine)
  const book = `${bookShort(leg.book)} ${formatBook(leg.bookLine)}`
  return `Model fair ${fair} vs ${book} — you're paid extra`
}

function LegBadges({ leg }) {
  const badges = []
  if (leg.type === 'td' && (leg.axis === 'confidence' || leg.axis === 'both')) badges.push(['confidence', 'High confidence'])
  if (leg.type === 'td' && (leg.axis === 'value' || leg.axis === 'both')) badges.push(['value', 'High value'])
  if (leg.mismatch) {
    const points = `${leg.mismatch.edge >= 0 ? '+' : ''}${(leg.mismatch.edge * 100).toFixed(1)}%`
    if (leg.type === 'td' && leg.mismatch.likely) badges.push(['both', `MISMATCH + HIGH CONFIDENCE ${points}`])
    else if (leg.mismatch.big) badges.push(['big', `BIG MISMATCH ${points}`])
    else badges.push(['mismatch', `MISMATCH ${points}`])
  }
  if (!badges.length) return null
  const note = mismatchCopy(leg)
  return <span className="custom-parlay-badges">
    {badges.map(([kind, label]) => <b key={kind} className={`custom-parlay-badge custom-parlay-badge-${kind}`} title={note || label}>{label}</b>)}
    {note ? <span className="custom-parlay-detail">{note}</span> : null}
  </span>
}

function LegRow({ leg }) {
  const book = useAvailability()
  const tag = availabilityTag({ name: leg.playerName || (typeof leg.player === 'string' ? leg.player : leg.player?.name), team: leg.team, id: leg.espnId || leg.playerId }, book)
  const pct = Math.max(0, Math.min(100, Math.round((leg.confidence || 0) * 100)))
  return <li className="custom-parlay-leg">
    {leg.logo ? <img className="custom-parlay-logo" src={leg.logo} alt="" /> : <span className="custom-parlay-logo custom-parlay-logo-fallback" aria-hidden="true">{leg.team || '•'}</span>}
    <div className="custom-parlay-copy">
      <span className="custom-parlay-kicker">{leg.subtitle}</span>
      <strong>{leg.title}{tag === 'Q' ? <AvailTag tag="Q" /> : null}{leg.roleNote === 'Shared role' || leg.roleNote === 'Backup' ? <em className={leg.roleNote === 'Shared role' ? 'custom-parlay-role custom-parlay-role-shared' : 'custom-parlay-role custom-parlay-role-backup'}>{leg.roleNote}</em> : null}</strong>
      <LegBadges leg={leg} />
      {leg.detail ? <span className="custom-parlay-detail">{leg.detail}</span> : null}
    </div>
    <div className="custom-parlay-confidence" role="img" aria-label={`${formatChance(leg.confidence)} confidence for ${leg.title}`}>
      <strong>{formatChance(leg.confidence)}</strong>
      <span className="custom-parlay-bar" aria-hidden="true"><span style={{ width: `${pct}%` }} /></span>
      <small className={leg.valueTag === 'undervalued' ? 'custom-parlay-up' : leg.valueTag === 'overvalued' ? 'custom-parlay-down' : ''}>{valueDetail(leg)}</small>
    </div>
  </li>
}

function Ticker({ legs, slipLegs, active }) {
  const full = bookQuote(slipLegs || legs, 'price')
  const shown = bookQuote(legs, 'price')
  const book = full.kind === 'complete' ? shown : full
  const joint = combineLegs(legs)
  const fairRunning = runningAmerican(legs, 'fairLine')
  const earlier = legs.slice(0, -1)
  const bookArrow = book.kind === 'complete' && earlier.length
    ? oddsDirection(runningAmerican(earlier, 'price')?.number, book.number)
    : null
  const fairArrow = !joint.correlated && earlier.length
    ? oddsDirection(runningAmerican(earlier, 'fairLine')?.number, fairRunning?.number)
    : null
  const fairText = joint.correlated && joint.fair != null ? formatBook(joint.fair) : (fairRunning?.text || '—')
  const arrow = direction => direction === 'up' ? ' ↑' : direction === 'down' ? ' ↓' : ''
  const bookCaption = `Book odds${book.kind === 'complete' && active ? ' · building' : ''}`
  const bookValue = book.kind === 'complete' ? `${book.text}${arrow(bookArrow)}` : book.label
  const latest = legs.at(-1)
  return <div className="custom-parlay-ticker" aria-live="polite">
    <div>
      <small>{bookCaption}</small>
      <strong className={bookArrow === 'down' ? 'custom-parlay-down' : bookArrow === 'up' ? 'custom-parlay-up' : ''}>{bookValue}</strong>
    </div>
    <div>
      <small>{joint.correlated ? 'Model fair · correlated' : 'Model fair'}</small>
      <strong className={fairArrow === 'down' ? 'custom-parlay-down' : fairArrow === 'up' ? 'custom-parlay-up' : ''}>{fairText}{arrow(fairArrow)}</strong>
    </div>
    {latest?.type === 'td' ? <div>
      <small>This TD</small>
      <strong>{latest.hasLine ? formatBook(latest.bookLine) : 'No line'} · fair {formatBook(latest.fairLine)}</strong>
    </div> : null}
  </div>
}

function unstarted(game) {
  return game && !game.started && !game.final && game.away?.abbr && game.home?.abbr
}

function TriStateCheckbox({ checked, indeterminate = false, ...props }) {
  const ref = useRef(null)
  const mixed = Boolean(indeterminate) && !checked
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = mixed
  }, [mixed])
  return <input {...props} ref={ref} type="checkbox" checked={checked} />
}

function TeamLogo({ team }) {
  const [failed, setFailed] = useState(false)
  if (!team?.logo || failed) {
    return <span className="kickoff-tile-logo kickoff-tile-logo-fallback" aria-hidden="true">{team?.abbr || '•'}</span>
  }
  return <img className="kickoff-tile-logo" src={team.logo} alt="" onError={() => setFailed(true)} />
}

function TeamMark({ team, line }) {
  return <span className="kickoff-tile-side">
    <TeamLogo team={team} />
    <span className={line === '—' ? 'kickoff-tile-line is-open' : 'kickoff-tile-line'}>{line}</span>
    <span className="kickoff-tile-name">{shortTeamName(team)}</span>
  </span>
}

function MatchupTile({ game, odds, selected, onToggle }) {
  return <label className={selected ? 'kickoff-tile is-selected' : 'kickoff-tile'}>
    <input
      className="kickoff-tile-check"
      type="checkbox"
      checked={selected}
      onChange={() => onToggle(game.id)}
      aria-label={matchupLabel(game)}
    />
    <TeamMark team={game.away} line={teamSpreadLabel(game, odds, 'away')} />
    <TeamMark team={game.home} line={teamSpreadLabel(game, odds, 'home')} />
  </label>
}

function KickoffWindow({ bucket, selectedIds, odds, onToggleWindow, onToggleOne }) {
  const state = windowSelectionState(bucket.games, selectedIds)
  return <div className={`kickoff-window kickoff-window-${bucket.id}`} role="group" aria-label={bucket.label} data-kickoff-window={bucket.label}>
    <label className="kickoff-window-parent">
      <TriStateCheckbox
        checked={state === 'checked'}
        indeterminate={state === 'indeterminate'}
        onChange={() => onToggleWindow(bucket.games)}
        aria-label={`${bucket.label} matchups`}
      />
      {bucket.label}
    </label>
    <div className="kickoff-window-games">
      {bucket.games.map(game => <MatchupTile
        key={game.id}
        game={game}
        odds={odds}
        selected={selectedIds.includes(String(game.id))}
        onToggle={onToggleOne}
      />)}
    </div>
  </div>
}

function groupLegs(legs) {
  const groups = []
  for (const leg of legs) {
    let group = groups.find(item => item.id === leg.gameId)
    if (!group) {
      group = { id: leg.gameId, label: leg.gameLabel, legs: [] }
      groups.push(group)
    }
    group.legs.push(leg)
  }
  return groups
}

export default function CustomParlay({ data, matchups, halfLife }) {
  const availability = useAvailability()
  const slate = useMemo(() => (matchups || []).filter(unstarted), [matchups])
  const windows = useMemo(() => groupMatchupsByKickoff(slate), [slate])
  const windowNotes = useMemo(() => kickoffWindowNotes(slate), [slate])
  const [legs, setLegs] = useState('4')
  const [legsPerGame, setLegsPerGame] = useState('')
  const [types, setTypes] = useState(EMPTY_TYPES)
  const [picked, setPicked] = useState(null)
  const [valueMode, setValueMode] = useState(false)
  const [tdMode, setTdMode] = useState('mix')
  const [mismatchesOnly, setMismatchesOnly] = useState(false)
  const [role, setRole] = useState('all')
  const [includeBackups, setIncludeBackups] = useState(false)
  const [flyerTheme, setFlyerTheme] = useState('all')
  const [flyerTier, setFlyerTier] = useState('any')
  const [trend, setTrend] = useState('any')
  const themes = useMemo(() => flyerThemeOptions(), [])
  const [weekFilesTick, setWeekFilesTick] = useState(0)
  useEffect(() => subscribeWeekFiles(() => setWeekFilesTick(tick => tick + 1)), [])
  const [expandAll, setExpandAll] = useState(false)
  const [shown, setShown] = useState(1)
  const [option, setOption] = useState(0)
  const reset = setter => event => { setter(event.target.value); setOption(0) }
  const toggleType = key => event => { setTypes(current => ({ ...current, [key]: event.target.checked })); setOption(0) }
  const selectedIds = useMemo(() => {
    const ids = selectAllMatchupIds(slate)
    if (picked == null) return ids
    const open = new Set(ids)
    return picked.map(id => String(id)).filter(id => open.has(id))
  }, [slate, picked])
  const slateState = matchupSelectionState(slate, selectedIds)
  const allSelected = slateState === 'checked'
  const selectedGames = useMemo(
    () => slate.filter(game => selectedIds.includes(String(game.id))),
    [slate, selectedIds],
  )

  const validation = useMemo(
    () => planMatchupSlip({ legs, legsPerGame, checkedIds: selectedIds, matchups: slate, types }),
    [legs, legsPerGame, selectedIds, slate, types],
  )
  const odds = useMemo(() => {
    void weekFilesTick
    const week = data?.week
    const teamOdds = fileForWeek('teamOdds', week)
    const parlays = fileForWeek('parlays', week)
    return {
      merged: mergeOdds(teamOdds.matched ? teamOdds.data : null, parlays.matched ? parlays.data : null),
      parlays: parlays.matched ? parlays.data : null,
      touchdowns: fileForWeek('tdRisk', week).data,
    }
  }, [data?.week, weekFilesTick])
  const prices = useMemo(() => collectTdPrices(odds.touchdowns, odds.parlays), [odds])
  const roleBook = useMemo(() => {
    void weekFilesTick
    return roleBookForWeek(data?.week)
  }, [data?.week, weekFilesTick])
  const pools = useMemo(() => {
    const props = dropOutLegs(propCandidates(odds.parlays, selectedGames), availability)
    const td = buildTdScorers({ data, matchups: selectedGames, halfLife, book: roleBook, prices, unavailable: availability })
    return { td, prop: props.legs, removed: [...props.removed, ...(td.removed || [])] }
  }, [selectedGames, odds, data, halfLife, roleBook, prices, availability])
  const correlations = useMemo(
    () => gameCorrelations(odds.parlays, selectedGames),
    [odds.parlays, selectedGames],
  )
  const readyPools = useMemo(() => {
    const td = filterTdAxis(pools.td, tdMode)
    const filtered = filterByMatchups({
      outcome: outcomeCandidates(selectedGames, odds.merged),
      td,
      prop: pools.prop,
    }, selectedIds)
    return mismatchesOnly ? filterMismatchPools(filtered) : filtered
  }, [pools.td, pools.prop, selectedGames, selectedIds, odds.merged, tdMode, mismatchesOnly])
  const slateSummary = useMemo(() => slateMismatchSummary(filterByMatchups({
    outcome: outcomeCandidates(selectedGames, odds.merged),
    td: pools.td,
    prop: pools.prop,
  }, selectedIds)), [pools.td, pools.prop, selectedGames, selectedIds, odds.merged])
  const built = useMemo(() => (
    validation.ok
      ? buildCustomParlays(readyPools, validation.input, {
        mode: valueMode ? 'value' : 'confidence',
        prioritizeMismatch: valueMode || tdMode === 'value' || tdMode === 'mix',
        correlations,
        role,
        flyerTheme,
        flyerTier,
        trend,
        includeBackups,
        book: roleBook,
        unavailable: availability,
      })
      : null
  ), [validation, readyPools, valueMode, tdMode, correlations, role, flyerTheme, flyerTier, trend, includeBackups, roleBook, availability])
  const parlays = built?.parlays || []
  const index = parlays.length ? Math.min(option, parlays.length - 1) : 0
  const parlay = parlays[index] || null
  const reduceMotion = useMemo(() => Boolean(globalThis.window?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches), [])
  const showAll = expandAll || reduceMotion
  const parlayKey = parlay?.id || ''
  const revealKey = `${parlayKey}:${showAll ? 'all' : 'step'}`
  const [trackedKey, setTrackedKey] = useState('')
  if (revealKey !== trackedKey) {
    setTrackedKey(revealKey)
    setShown(showAll ? (parlay?.legs.length || 0) : Math.min(1, parlay?.legs.length || 0))
  }
  useEffect(() => {
    if (!parlay || showAll) return undefined
    const timer = setInterval(() => {
      setShown(current => {
        if (current >= parlay.legs.length) {
          clearInterval(timer)
          return current
        }
        return current + 1
      })
    }, 320)
    return () => clearInterval(timer)
  }, [parlay, showAll])
  const emptySlate = slate.length === 0
  const mismatchRows = mismatchesOnly && validation.ok && !parlay
    ? presentLegs(readyPools)
      .filter(leg => leg.mismatch)
      .sort((a, b) => (b.mismatch?.edge || 0) - (a.mismatch?.edge || 0) || String(a.id).localeCompare(String(b.id)))
    : []
  const message = emptySlate
    ? 'Every game this week has already kicked off. The generator only uses games that have not started, so there is no parlay to build.'
    : !validation.ok ? validation.message
      : mismatchRows.length ? null
        : mismatchesOnly && !parlay
          ? `Mismatches only is on, and no unstarted leg clears ${MISMATCH_RULE}.`
          : built?.reason
  const skippedNote = parlay && built?.note ? built.note : ''
  const visibleLegs = revealedLegs(parlay?.legs, shown, showAll)
  const building = Boolean(parlay && visibleLegs.length < (parlay.legs.length || 0))
  const groups = groupLegs(visibleLegs)
  const mismatchGroups = groupLegs(mismatchRows)
  const legCap = validation.ok ? validation.input.legsPerGame : null
  const unpricedFill = valueMode && parlay?.legs.some(leg => leg.type !== 'outcome' && !leg.priced)
  const summary = 'One parlay from the checked matchups'

  function toggleAll() {
    setPicked(slateState === 'checked' ? [] : null)
    setOption(0)
  }
  function toggleWindow(games) {
    setPicked(setWindowMatchups(selectedIds, games, windowSelectionState(games, selectedIds) !== 'checked'))
    setOption(0)
  }
  function toggleOne(id) {
    setPicked(toggleMatchupId(selectedIds, id))
    setOption(0)
  }
  function generate(event) {
    event.preventDefault()
    setOption(0)
    document.getElementById('parlay-result')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }

  return <section className="custom-parlay" id="parlay-generator" aria-label="Bet generator" data-custom-parlay>
    <div className="custom-parlay-title"><h3>Bet generator</h3><span>Week {data?.week} · {summary}</span></div>
    {removedLabel(pools.removed) && <p className="removed-out">{removedLabel(pools.removed)}</p>}
    <p className="custom-parlay-mismatches">{slateSummary.count} mismatches found this slate</p>
    <p className="custom-parlay-note" data-mismatch-thresholds>{MISMATCH_TUNING}</p>
    {slateSummary.count === 0 ? <p className="custom-parlay-note">{slateSummary.near.length
      ? `No mismatch at ${MISMATCH_RULE}. Closest: ${slateSummary.near.map(leg => `${leg.playerName || leg.title} +${(leg.edge * 100).toFixed(1)} pts`).join(', ')}.`
      : `No mismatch at ${MISMATCH_RULE} on this slate.`}</p> : null}
    <p className="custom-parlay-help">Check the matchups to include. Games are grouped by Eastern kickoff into 1 PM, 4 PM, and Prime Time. Select all starts with every unstarted game, and each window checkbox checks or clears that window. Number of legs is the slip size. Legs per game caps how many legs can come from one checked game; leave it blank for no cap. If the checked games cannot hold that many legs under the cap, the slip is rejected.</p>
    <p className="custom-parlay-note">{SNAPSHOT_NOTE}</p>
    <form className="custom-parlay-form" onSubmit={generate}>
      <fieldset className="custom-parlay-include custom-parlay-matchups">
        <legend>{MATCHUP_LABEL}</legend>
        <label className="kickoff-select-all">
          <TriStateCheckbox
            checked={allSelected}
            indeterminate={slateState === 'indeterminate'}
            onChange={toggleAll}
            aria-label="Select all matchups"
          />
          Select all
        </label>
        {windowNotes.map(note => <p key={note} className="custom-parlay-note kickoff-window-note">{note}</p>)}
        <div className="kickoff-windows">
          {windows.filter(item => item.id === 'early').map(item => <KickoffWindow
            key={item.id}
            bucket={item}
            selectedIds={selectedIds}
            odds={odds.merged}
            onToggleWindow={toggleWindow}
            onToggleOne={toggleOne}
          />)}
          {windows.some(item => item.id === 'late' || item.id === 'prime') ? <div className="kickoff-window-split">
            {windows.filter(item => item.id === 'late' || item.id === 'prime').map(item => <KickoffWindow
              key={item.id}
              bucket={item}
              selectedIds={selectedIds}
              odds={odds.merged}
              onToggleWindow={toggleWindow}
              onToggleOne={toggleOne}
            />)}
          </div> : null}
        </div>
        {!slate.length ? <p className="custom-parlay-note">No unstarted matchups.</p> : null}
      </fieldset>
      <label>Number of legs
        <input value={legs} onChange={reset(setLegs)} inputMode="numeric" aria-label="Number of legs" />
      </label>
      <label>Legs per game
        <input value={legsPerGame} onChange={reset(setLegsPerGame)} inputMode="numeric" placeholder="No cap" aria-label="Legs per game" />
      </label>
      <label>TD scorers
        <select value={tdMode} aria-label="Touchdown scorer mode" onChange={event => { setTdMode(event.target.value); setOption(0) }}>
          <option value="mix">Mix</option>
          <option value="confidence">Confidence</option>
          <option value="value">Value</option>
        </select>
      </label>
      <fieldset className="custom-parlay-include">
        <legend>Include</legend>
        <label><input type="checkbox" checked={types.outcome} onChange={toggleType('outcome')} />Game outcomes (ML or spread)</label>
        <label><input type="checkbox" checked={types.td} onChange={toggleType('td')} />Touchdown scorers</label>
        <label><input type="checkbox" checked={types.prop} onChange={toggleType('prop')} />Props</label>
      </fieldset>
      <label>Role
        <select value={role} aria-label="Role filter" onChange={event => {
          const next = event.target.value
          setRole(next)
          if (next === 'backups') setIncludeBackups(true)
          setOption(0)
        }}>
          {ROLE_FILTERS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>
      <label>Flyer theme
        <select value={flyerTheme} aria-label="Flyer theme" onChange={event => { setFlyerTheme(event.target.value); setOption(0) }}>
          {themes.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>
      <label>Theme tier
        <select value={flyerTier} aria-label="Flyer theme tier" disabled={flyerTheme === 'all'} onChange={event => { setFlyerTier(event.target.value); setOption(0) }}>
          {FLYER_TIERS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>
      <label>Trend
        <select value={trend} aria-label="Trend rule" onChange={event => { setTrend(event.target.value); setOption(0) }}>
          {TREND_FILTERS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>
      <label className="custom-parlay-value" title="Off keeps starters, plus a backup whose usage overlaps a listed starter. Out, Doubtful, unavailable, and stale players stay hidden.">
        <input type="checkbox" checked={includeBackups} onChange={event => {
          const next = event.target.checked
          setIncludeBackups(next)
          if (!next && role === 'backups') setRole('all')
          setOption(0)
        }} />
        Include backups
      </label>
      <label className="custom-parlay-value">
        <input type="checkbox" checked={valueMode} onChange={event => { setValueMode(event.target.checked); setOption(0) }} />
        Optimize for value
      </label>
      <label className="custom-parlay-value" title={`Keep only legs the model prices at least ${MISMATCH_POINTS} above the book.`}>
        <input type="checkbox" checked={mismatchesOnly} data-mismatch-toggle="true" aria-label="Mismatches only" onChange={event => { setMismatchesOnly(event.target.checked); setOption(0) }} />
        Mismatches only
      </label>
      <label className="custom-parlay-value" title="Show every leg of the parlay at once. Uncheck to reveal them one by one.">
        <input
          type="checkbox"
          checked={showAll}
          disabled={reduceMotion || undefined}
          onChange={event => setExpandAll(event.target.checked)}
        />
        Expand all parlay legs
      </label>
      <div className="custom-parlay-generate">
        <button type="submit">Generate</button>
        <span>The result below updates as you change the controls. Generate jumps to it.</span>
      </div>
    </form>
    <p className="custom-parlay-mode">{valueMode
      ? 'Value ranks by expected profit per dollar: model probability times the decimal price, minus 1. A book −500 the model makes −220 is overvalued. A +150 the model makes +110 is undervalued. Mismatch touchdowns rank first. A touchdown with no line yet can still fill a leg.'
      : 'Confidence ranks the moneyline or spread model probability, the touchdown model, and each prop’s hit chance. Same-game parlays rank by the correlation-adjusted hit chance from that game’s corr table. An empty table, or legs from different games, keeps the product of the leg probabilities. Mix and Value still put mismatch touchdowns first.'}{mismatchesOnly ? ` Mismatches only keeps a leg when the model beats the book by at least ${MISMATCH_POINTS}, including moneylines and spreads. Two posted sides use the de-vigged price. A one-sided price is scored as posted, and a missing price is not filled in.` : ''}{shippedFeatureWeights().enabled ? ' Feature weights are on, so boost and the selected trend rule can change the order.' : ' Feature weights are off, so boost stays at 1 and a trend rule does not drop or reorder legs.'}{built?.trendIgnored ? ' The trend control is waiting on a non-zero trend weight.' : ''}{reduceMotion ? ' Legs stay expanded because this browser is set to reduce motion.' : ''}</p>
    <div id="parlay-result">
    {validation.note ? <p className="custom-parlay-note">{validation.note}</p> : null}
    {skippedNote ? <p className="custom-parlay-note">{skippedNote}</p> : null}
    {message ? <p className="custom-parlay-error" role="alert">{message}</p> : null}
    {mismatchRows.length ? <article className="custom-parlay-card" aria-live="polite" data-mismatch-rows>
      <header>
        <div>
          <small>MISMATCHES ONLY</small>
          <h4>{mismatchRows.length} {mismatchRows.length === 1 ? 'leg' : 'legs'} on this slate</h4>
        </div>
      </header>
      <p className="custom-parlay-note">These legs beat the book by at least {MISMATCH_POINTS}. There are not enough of them to fill {validation.input.legs} {validation.input.legs === 1 ? 'leg' : 'legs'} across {validation.input.games} {validation.input.games === 1 ? 'game' : 'games'}.</p>
      {mismatchGroups.map(group => <div key={group.id} className="custom-parlay-game">
        <h5>{group.label}</h5>
        <ol>{group.legs.map(leg => <LegRow key={leg.id} leg={leg} />)}</ol>
      </div>)}
    </article> : null}
    {parlay ? <article className="custom-parlay-card" aria-live="polite">
      <header>
        <div>
          <small>{index === 0 ? 'BEST MIX' : `NEXT BEST · ${index + 1} OF ${parlays.length}`}</small>
          <h4>{parlay.legs.length} {parlay.legs.length === 1 ? 'leg' : 'legs'} across {parlay.games} {parlay.games === 1 ? 'game' : 'games'}{legCap != null ? ` · up to ${legCap} per game` : ''}</h4>
        </div>
        <div className="custom-parlay-score">
          <strong>{formatChance(parlay.combined)}</strong>
          <small>Combined estimate</small>
          {parlay.bookKind === 'complete' && parlay.priceText ? <small>Snapshot {parlay.priceText}</small> : null}
          {parlay.bookKind === 'none' ? <small>No line</small> : null}
          {parlay.correlated ? <small>Includes same-game correlation</small> : null}
          {valueMode && parlay.value != null ? <small>EV {formatSignedChance(parlay.value)} per $1</small> : null}
        </div>
      </header>
      <Ticker legs={visibleLegs} slipLegs={parlay.legs} active={building} />
      {groups.map(group => <div key={group.id} className="custom-parlay-game">
        <h5>{group.label}</h5>
        <ol>{group.legs.map(leg => <LegRow key={leg.id} leg={leg} />)}</ol>
      </div>)}
      {unpricedFill ? <p className="custom-parlay-note">A leg with no saved price is marked no line yet. Checked touchdown scorers are still included while Optimize for value is on.</p> : null}
      <div className="custom-parlay-actions">
        {building ? <button type="button" onClick={() => setShown(parlay.legs.length)}>Skip</button> : null}
        <button type="button" onClick={() => setOption(current => (Math.min(current, parlays.length - 1) + 1) % parlays.length)} disabled={parlays.length < 2}>
          {parlays.length < 2 ? 'Only mix that fits' : 'Next best'}
        </button>
      </div>
      <small className="custom-parlay-disclaimer">Estimates only. Same-game legs use the saved correlation from this week’s parlay file when one exists. Legs from different games stay independent. A partial book price is not labeled as the parlay’s book odds. Confirm status, lines, and odds with your sportsbook.</small>
    </article> : null}
    </div>
  </section>
}
