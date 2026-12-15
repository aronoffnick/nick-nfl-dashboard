import { Fragment, useMemo, useState } from 'react'
import AvailTag from '../AvailTag.jsx'
import { breakoutRating } from './breakout.js'
import ColorLegend from './ColorLegend.jsx'
import {
  buildPilotProfile,
  cellTone,
  formatStat,
  metricLabel,
  projectionCaption,
  notableBreakoutLabel,
  notableFlyerLabel,
  recentWeekRows,
  recentWeekSpan,
  recentWeeksTitle,
  selectNotableBreakouts,
  selectNotableFlyers,
  selectView,
  supportFlagClass,
  tdTotal,
  weekCell,
} from './ramsChiefsPilot.js'
import './ramsChiefsPilot.css'

function bandUnit(metric) {
  if (metric === 'td') return 'TD'
  if (metric === 'rec') return 'rec'
  return 'yd'
}
function bandAria(band, metric) {
  const unit = bandUnit(metric)
  return `P26 ${formatStat(band.p26, metric)}, median ${formatStat(band.median, metric)}, P75 ${formatStat(band.p75, metric)}, breakout average ${formatStat(band.breakoutAvg, metric)} ${unit}`
}

function bandDetail(band, metric) {
  const max = `Max ${formatStat(band.max, metric, metric === 'td' ? 0 : 1)}${band.maxWeek ? ` (W${band.maxWeek})` : ''}`
  const twoPlus = metric === 'td' && band.twoPlus != null ? `2+ TD: ${band.twoPlus}×` : ''
  return [max, twoPlus].filter(Boolean).join(' · ')
}

function BreakoutBand({ band, metric, compact = false }) {
  if (!band) return <span className="pilot-band-empty">Fewer than 4 games</span>
  const unit = bandUnit(metric)
  const pct = value => {
    const scale = band.scale || 1
    return Math.max(0, Math.min(100, (value / scale) * 100))
  }
  const left = pct(band.p26)
  const right = pct(band.p75)
  const width = Math.max(right - left, 1.5)
  const aria = bandAria(band, metric)
  if (compact) {
    const text = `P26–P75 ${formatStat(band.p26, metric)}–${formatStat(band.p75, metric)} ${unit} · med ${formatStat(band.median, metric)} · breakout ${formatStat(band.breakoutAvg, metric)}`
    const title = [text, bandDetail(band, metric)].filter(Boolean).join(' · ')
    return <div className="pilot-band pilot-band-compact" role="img" aria-label={aria} title={title}>
      <span className="pilot-band-inline-copy">{text}</span>
      <span className="pilot-track pilot-track-slim" aria-hidden="true">
        <i className="pilot-floor" style={{ left: `${left}%`, width: `${width}%` }} />
        <i className="pilot-median" style={{ left: `${pct(band.median)}%` }} />
        <i className="pilot-breakout-mark" style={{ left: `${pct(band.breakoutAvg)}%` }} />
      </span>
    </div>
  }
  return <div className="pilot-band" role="img" aria-label={aria}>
    <div className="pilot-band-top">
      <span>P26–P75: {formatStat(band.p26, metric)}–{formatStat(band.p75, metric)} {unit}</span>
      <span className="pilot-breakout-label">Breakout Avg: {formatStat(band.breakoutAvg, metric)}</span>
    </div>
    <div className="pilot-track" aria-hidden="true">
      <i className="pilot-floor" style={{ left: `${left}%`, width: `${width}%` }} />
      <i className="pilot-median" style={{ left: `${pct(band.median)}%` }} />
      <i className="pilot-breakout-mark" style={{ left: `${pct(band.breakoutAvg)}%` }} />
    </div>
    <div className="pilot-band-foot">
      <span>Median {formatStat(band.median, metric)} {unit}</span>
      <span>{metric === 'td' && band.twoPlus != null ? `2+ TD: ${band.twoPlus}× · ` : ''}Max {formatStat(band.max, metric, metric === 'td' ? 0 : 1)}{band.maxWeek ? ` (W${band.maxWeek})` : ''}</span>
    </div>
  </div>
}

function SignalFlag({ signal, side = 'over' }) {
  const flag = supportFlagClass(signal, side)
  if (!flag) return null
  return <div className="pilot-signal">
    <span className={flag}>{signal.label}</span>
    {signal.detail ? <span className="pilot-flag-detail">{signal.detail}</span> : null}
  </div>
}

export function PilotFilters({ status, stat, onStatus, onStat, shown, total, noun = 'players' }) {
  return <div className="pilot-filters">
    <label>Breakout status
      <select value={status} onChange={event => onStatus(event.target.value)} aria-label="Breakout status">
        <option value="all">All</option>
        <option value="breakout">Breakout candidates</option>
        <option value="non">Non-breakout candidates</option>
      </select>
    </label>
    <label>Stat
      <select value={stat} onChange={event => onStat(event.target.value)} aria-label="Stat">
        <option value="all">All</option>
        <option value="recYds">Receiving yards</option>
        <option value="rushYds">Rush yards</option>
        <option value="passYds">Pass yards</option>
        <option value="td">Touchdown expectancy</option>
      </select>
    </label>
    <span className="pilot-count">Showing {shown} of {total} {noun}</span>
  </div>
}

function WeekDrawer({ profile, metric, band, signal, onOpen, player, throughWeek }) {
  const rows = recentWeekRows(profile, profile.games, throughWeek)
  return <div className="pilot-drawer-grid">
    <div>
      <p className="pilot-drawer-kicker">{recentWeeksTitle(rows.map(row => row.week))} · {metricLabel(metric)}</p>
      <div className="pilot-weeks">
        {rows.map(row => {
          const cell = weekCell(row.log, profile.position, metric)
          const value = metric === 'td' ? tdTotal(row.log, profile.position) : row.log?.[metric]
          const tone = row.missing ? 'missing' : cellTone(value, band)
          return <div key={row.week} className={`pilot-week${row.missing ? ' is-missing' : ''}${tone === 'high' ? ' is-high' : ''}${tone === 'low' ? ' is-low' : ''}`}>
            <b>W{row.week}{row.opponent ? ` ${row.opponent}` : ''}</b>
            {row.missing ? <span>{row.label}</span> : <>
              <span>{cell?.primary}</span>
              <small>{cell?.workload}</small>
            </>}
          </div>
        })}
      </div>
      {onOpen ? <button type="button" className="pilot-log" onClick={() => onOpen(player)}>Full game log &amp; lines</button> : null}
    </div>
    <aside className={`pilot-callout is-${signal?.tone || 'steady'}`}>
      <b>{signal?.label || 'Recent weeks'}</b>
      <p>{signal?.note}</p>
    </aside>
  </div>
}

function ProjectionCell({ view, week }) {
  const metric = view?.metric
  const unit = bandUnit(metric)
  const digits = metric === 'td' ? 2 : 1
  const value = view?.projection
  const shown = formatStat(value ?? view?.seasonAvg, metric, digits)
  const caption = projectionCaption({ metric, projection: value, band: view?.band, week })
  return <div className="pilot-proj">
    <b>{shown} {unit}</b>
    <small>{caption}</small>
  </div>
}

export default function PilotBoard({ players, games, mode = 'yards', onOpen, week, throughWeek }) {
  const [status, setStatus] = useState('all')
  const [stat, setStat] = useState('all')
  const [openIds, setOpenIds] = useState(() => new Set())
  const profiles = useMemo(
    () => (players || []).map(player => ({ player, profile: { ...buildPilotProfile(player, games), games } })),
    [players, games],
  )
  const rows = profiles.map(entry => ({ ...entry, selected: selectView(entry.profile, { mode, stat, status }) }))
  const visible = rows.filter(row => row.selected.visible)
  const title = mode === 'td'
    ? 'Touchdowns — breakout band, role-shift & recent weeks'
    : 'Projections — breakout band, role-shift & recent weeks'
  const activeWeek = week ?? players?.find(player => player?.week)?.week
  const recentTitle = recentWeeksTitle(recentWeekSpan(games, throughWeek)).replace(/^Recent /, '')
  const empty = status === 'breakout'
    ? 'No breakout candidates match these filters.'
    : status === 'non'
      ? 'No non-breakout players match these filters.'
      : stat === 'td'
        ? 'No players meet the touchdown-expectancy filter (0.30 projected TD, or at least two scoring games at a 25% rate).'
        : 'No players match this stat filter.'
  function toggle(id) {
    setOpenIds(current => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  return <section className="pilot-board" aria-label={title}>
    <ColorLegend />
    <div className="pilot-head">
      <div>
        <span className="pilot-pill">Pilot</span>
        <h3>{title}</h3>
        <p>Blue bar is P26–P75. White tick is the median. Green dot is the top-25% breakout average. ▸ and ▾ open {recentTitle}.</p>
      </div>
    </div>
    <PilotFilters status={status} stat={stat} onStatus={setStatus} onStat={setStat} shown={visible.length} total={profiles.length} />
    {!visible.length ? <p className="pilot-empty">{profiles.length ? empty : 'No players in the current tab filters.'}</p> : <div className="pilot-scroll"><table className="pilot-table">
      <colgroup>
        <col className="pilot-col-player" />
        <col className="pilot-col-proj" />
        <col className="pilot-col-band" />
        <col className="pilot-col-flag" />
      </colgroup>
      <thead>
        <tr>
          <th scope="col">Player</th>
          <th scope="col">{mode === 'td' ? 'TD proj' : 'Adj. proj'}</th>
          <th scope="col">Breakout-percentile band (P26–P75 → top-25% breakout)</th>
          <th scope="col">Role-shift &amp; signal flags</th>
        </tr>
      </thead>
      <tbody>
        {visible.map(({ player, profile, selected }) => {
          const id = String(player.id)
          const open = openIds.has(id)
          const view = selected.view
          const drawerId = `pilot-weeks-${mode}-${id}`
          return <Fragment key={id}>
            <tr className={`pilot-main${open ? ' is-open' : ''}${player.availabilityState === 'out' ? ' is-out' : ''}`}>
              <td>
                <div className="pilot-player">
                  <button type="button" className="pilot-chevron" aria-expanded={open} aria-controls={drawerId} onClick={() => toggle(id)}>{open ? '▾' : '▸'}</button>
                  <div className="pilot-player-copy">
                    <strong>{player.name}<AvailTag tag={player.availabilityTag} />{(player.gate?.note==='Shared role'||player.gate?.note==='Backup')&&<em className={player.gate.note==='Shared role'?'role-shared':'role-backup'}>{player.gate.note}</em>}</strong>
                    <small>{profile.team} · {profile.position} · {profile.gamesPlayed} GP{(() => { const index = player.breakoutScore ?? breakoutRating(player); return index == null ? '' : ` · breakout index ${index}` })()}{player.availabilityState === 'out' ? ` · ${player.injury || 'Out'}` : ''}</small>
                  </div>
                </div>
              </td>
              <td><ProjectionCell view={view} week={activeWeek} /></td>
              <td><BreakoutBand band={view.band} metric={view.metric} /></td>
              <td><SignalFlag signal={view.signal} /></td>
            </tr>
            {open ? <tr id={drawerId} className="pilot-drawer">
              <td colSpan={4}><WeekDrawer profile={profile} metric={view.metric} band={view.band} signal={view.signal} onOpen={onOpen} player={player} throughWeek={throughWeek} /></td>
            </tr> : null}
          </Fragment>
        })}
      </tbody>
    </table></div>}
  </section>
}

function PropRecommendation({ label }) {
  if (!label) return null
  return <p className="notable-prop">{label}</p>
}

function tabPill(tabs) {
  if (tabs === 'Both') return 'In Projections + Touchdowns'
  if (tabs === 'Projections') return 'In Projections'
  return 'In Touchdowns'
}

export function NotableBreakouts({ profiles }) {
  const rows = useMemo(() => selectNotableBreakouts(profiles), [profiles])
  return <section className="pilot-flyers" aria-label="Notable Breakout Players">
    <div className="pilot-flyers-head">
      <div>
        <span className="pilot-pill">Pilot</span>
        <h3>Notable Breakout Players</h3>
      </div>
      <p className="pilot-note">{rows.length} with a green Repeatable Ceiling tag</p>
    </div>
    <p className="pilot-note">Players who carry a green Repeatable Ceiling tag on Player Projections or Touchdowns. Injured and out players are left off. The card uses that tab’s band.</p>
    {!rows.length ? <p className="pilot-empty">0 players currently carry a green Repeatable Ceiling tag.</p> : <div className="pilot-flyers-grid">
      {rows.map(row => {
        const signal = row.view?.signal
        const band = row.view?.band
        return <article key={row.profile.id || row.profile.name} className="pilot-flyer-card is-green">
          <PropRecommendation label={notableBreakoutLabel(row)} />
          <div className="pilot-flyer-top">
            <div>
              <h4>{row.profile.name}</h4>
              <small>{row.profile.team} · {row.profile.position} · {row.profile.gamesPlayed} GP</small>
            </div>
            <div className="pilot-flyer-avg">
              {formatStat(band?.breakoutAvg, row.view?.metric)}
              <span>Breakout avg</span>
            </div>
          </div>
          <div className="pilot-pills">
            <span className="pilot-flag pilot-flag-green">REPEATABLE CEILING</span>
            <span className="pilot-mini is-tab">{tabPill(row.tabs)}</span>
          </div>
          {signal?.detail ? <span className="pilot-card-note" title={signal.note || signal.detail}>{signal.detail}</span> : null}
          <BreakoutBand band={band} metric={row.view?.metric || 'rushYds'} compact />
        </article>
      })}
    </div>}
  </section>
}

export function NotableFlyers({ flyers, profiles, scorers }) {
  const result = useMemo(
    () => selectNotableFlyers({ flyers, profiles, scorers }),
    [flyers, profiles, scorers],
  )
  return <section className="pilot-flyers" aria-label="Notable Flyers">
    <div className="pilot-flyers-head">
      <div>
        <span className="pilot-pill">Pilot</span>
        <h3>Notable Flyers</h3>
      </div>
      <p className="pilot-note">{result.qualifying ? `Showing ${result.shown.length} of ${result.qualifying} qualifying · never padded` : 'Showing 0 qualifying · never padded'}</p>
    </div>
    <p className="pilot-note">A player is listed only when they appear on the Flyers tab and also have a green repeatable-ceiling or elite-floor projection, or a touchdown-scorer entry. Injured and out players are left off. The list caps at 3 and is never padded.</p>
    {!result.shown.length ? <p className="pilot-empty">0 players qualify. Nobody on the Flyers tab for this game also has a green ceiling projection or a touchdown-scorer entry.</p> : <div className="pilot-flyers-grid">
      {result.shown.map(match => {
        const view = match.tabs === 'Touchdowns' ? match.profile?.tds : match.profile?.yards
        const signal = view?.signal
        const band = view?.band
        return <article key={match.flyer.id} className={`pilot-flyer-card${match.onProj ? ' is-green' : ''}`}>
          <PropRecommendation label={notableFlyerLabel(match.flyer)} />
          <div className="pilot-flyer-top">
            <div>
              <h4>{match.flyer.name}</h4>
              <small>{match.flyer.team} · {match.flyer.position} · {match.profile?.gamesPlayed ?? '—'} GP · {Math.round((match.flyer.rate || 0) * 100)}% hit rate</small>
            </div>
            <div className="pilot-flyer-avg">
              {formatStat(band?.breakoutAvg, view?.metric)}
              <span>Breakout avg</span>
            </div>
          </div>
          <div className="pilot-pills">
            {signal ? <span className={supportFlagClass(signal) || 'pilot-flag pilot-flag-neutral'}>{signal.label}</span> : null}
            <span className="pilot-mini">In Flyers tab</span>
            <span className="pilot-mini is-tab">{tabPill(match.tabs)}</span>
          </div>
          <BreakoutBand band={band} metric={view?.metric || 'td'} compact />
        </article>
      })}
    </div>}
  </section>
}

export function PilotLegContext({ profile, view, side = 'over' }) {
  const shown = view || profile?.yards
  if (!shown) return null
  const signal = shown.signal
  const note = signal?.detail || signal?.note || ''
  const title = [signal?.detail, signal?.note].filter((value, index, list) => value && list.indexOf(value) === index).join(' — ')
  const flag = supportFlagClass(signal, side)
  return <div className="pilot-leg-context">
    <BreakoutBand band={shown.band} metric={shown.metric} compact />
    {flag ? <span className={flag}>{signal.label}</span> : null}
    {note ? <span className="pilot-leg-note" title={title}>{note}</span> : null}
  </div>
}

