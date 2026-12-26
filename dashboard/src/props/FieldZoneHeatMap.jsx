import { useEffect, useState } from 'react'
import { fileForWeek, subscribeWeekFiles } from '../data/weekFiles.js'
import { isOutPlayer } from './availability.js'
import { useAvailability } from './statusContext.js'
import HeadshotAvatar from './HeadshotAvatar.jsx'
import { RANK_LEGEND, gameKeyOf, headlineColor, teamColor } from './propZones.js'
import './propZones.css'

const ZONE_ORDER = ['air_deep', 'air_mid', 'air_short', 'runDefense']
const BACKUP_ZONES = [
  ['deep', 'Deep'],
  ['intermediate', 'Intermediate'],
  ['short', 'Short'],
  ['run', 'Run'],
]
function tierClass(tier) {
  if (tier === 'FAVORABLE') return 'lab-fav'
  if (tier === 'DIFFICULT') return 'lab-diff'
  return 'lab-neu'
}

function formatCatch(rate) {
  const n = Number(rate)
  return Number.isFinite(n) ? `${(n * 100).toFixed(1)}%` : '—'
}

function n0(value) {
  const n = Number(value)
  return Number.isFinite(n) ? String(Math.round(n)) : '—'
}

function n1(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n.toFixed(1) : '—'
}

function n2(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n.toFixed(2) : '—'
}

function ngsText(value, digits = 2) {
  const n = Number(value)
  return Number.isFinite(n) ? n.toFixed(digits) : '—'
}

function ZoneCard({ zone }) {
  if (!zone) return null
  const run = zone.id === 'runDefense'
  return <article className={`lab-zone-card ${tierClass(zone.tier)}`}>
    <header>
      <strong>{zone.label}</strong>
      <span>{zone.tier} · #{zone.rank}</span>
    </header>
    {run ? <ul>
      <li>RUSH YDS ALLOWED/G: {n1(zone.rushYdsAllowedG)}</li>
      <li>RUSH TD ALLOWED: {n0(zone.rushTdAllowedSeason)} (season) · {n2(zone.rushTdAllowedG)}/G</li>
      <li>QB RUSH YDS ALLOWED/G: {n1(zone.qbRushYdsAllowedG)}</li>
      <li>RB RUSH YDS ALLOWED/G: {n1(zone.rbRushYdsAllowedG)}</li>
      <li>RB RUSH TD ALLOWED/G: {n2(zone.rbRushTdAllowedG)}</li>
    </ul> : <ul>
      <li>REC YDS ALLOWED/G: {n1(zone.recYdsAllowedG)}</li>
      <li>REC TD ALLOWED/G: {n2(zone.recTdAllowedG)}</li>
      <li>CATCH RATE ALLOWED: {formatCatch(zone.catchRateAllowed)}</li>
    </ul>}
  </article>
}

function ExpandedCard({ card, overlay, defenseRz }) {
  const rz = card?.rzSplits || {}
  const ngs = card?.ngs || {}
  const tac = card?.tacticalContext || {}
  return <div className="lab-expand" role="region" aria-label={`${card?.name || 'Player'} breakdown`}>
    <p><b>RZ / I10 / I5</b> {n0(rz.rzCarries)} car · {n0(rz.rzTargets)} tgt · {n0(rz.rzTds)} TD
      {' · '}I10 {n0(rz.i10Carries)}/{n0(rz.i10Targets)}/{n0(rz.i10Tds)}
      {' · '}I5 {n0(rz.i5Carries)}/{n0(rz.i5Targets)}/{n0(rz.i5Tds)}
      {Number(rz.rzPassAttempts) > 0 ? ` · RZ pass att ${n0(rz.rzPassAttempts)}` : ''}
    </p>
    <p><b>NGS</b> Sep {ngsText(ngs.avgSeparation)} · Cushion {ngsText(ngs.avgCushion)} · IAY {ngsText(ngs.avgIntendedAirYards, 1)}
      {ngs.ryoe != null ? ` · RYOE ${ngsText(ngs.ryoe, 1)}` : ''}
      {ngs.avgTimeToThrow != null ? ` · TTT ${ngsText(ngs.avgTimeToThrow)}s` : ''}
    </p>
    <p><b>Blitz / Box</b> {n0(tac.blitzTargets)} blitz tgt · {n0(tac.blitzCarries)} blitz car · {n0(tac.heavyBoxCarries)} heavy-box car
      {overlay ? ` · DEF blitz ${n1(overlay.blitzRatePct)}% (#${overlay.blitzRateRank}) · box ${n1(overlay.heavyBoxRatePct)}% (#${overlay.heavyBoxRateRank})` : ''}
      {defenseRz ? ` · RZ TD allowed ${n2(defenseRz.rzTdRateAllowed)}` : ''}
    </p>
  </div>
}

function PropCard({ card, team, color, book, slot, expanded, onToggle, overlay, defenseRz }) {
  const out = isOutPlayer({ name: card?.name, team, id: card?.espnId }, book)
  return <article className={`lab-prop lab-prop-${slot}${expanded ? ' is-expanded' : ''}`}>
    <button type="button" className="lab-prop-toggle" aria-expanded={expanded} onClick={onToggle}>
      <div className="lab-prop-head">
        <span className="lab-pos">{card?.position || '—'}</span>
        {card?.roleBadge ? <span className="lab-role">{card.roleBadge}</span> : null}
        <HeadshotAvatar name={card?.name} url={card?.headshotUrl} team={team} color={color} />
        <b>{out ? `${card?.name} · OUT` : card?.name}</b>
      </div>
      <div className="lab-prop-stats">
        {(card?.stats || []).map(stat => <div key={stat.key}>
          <strong>{stat.value}</strong>
          <small>{stat.label}</small>
        </div>)}
      </div>
    </button>
    {expanded ? <ExpandedCard card={card} overlay={overlay} defenseRz={defenseRz} /> : null}
  </article>
}

function TacticalBackdrop({ overlay, rz }) {
  if (!overlay) return null
  return <>
    <svg className="lab-tactical" viewBox="0 0 640 520" aria-hidden="true">
      <ellipse cx="320" cy="392" rx="210" ry="46" fill="rgba(94,234,212,0.08)" />
      <path d="M210 430 L250 392" />
      <path d="M270 438 L300 392" />
      <path d="M370 438 L340 392" />
      <path d="M430 430 L390 392" />
      <path d="M320 448 L320 392" />
    </svg>
    <div className="lab-tactical-pills" aria-label="Defense tactical overlay">
      <span>Blitz {n1(overlay.blitzRatePct)}% (#{overlay.blitzRateRank})</span>
      <span>Heavy Box {n1(overlay.heavyBoxRatePct)}% (#{overlay.heavyBoxRateRank})</span>
      <span>Pressure {n1(overlay.pressureRatePct)}% (#{overlay.pressureRateRank})</span>
      <span>RZ / I10 / I5 TD Allowed {n2(rz?.rzTdRateAllowed)} / {n2(rz?.i10TdRateAllowed)} / {n2(rz?.i5TdRateAllowed)}</span>
    </div>
  </>
}

function BackupDrawer({ backups, team, color, book }) {
  if (!backups) return null
  return <section className="lab-backups" aria-label="Backup flyers">
    <p className="lab-rail-title">{team} BACKUPS / ROTATION</p>
    {BACKUP_ZONES.map(([zone, label]) => <div key={zone} className="lab-backup-zone">
      <strong>{label}</strong>
      <ul>
        {(backups[zone] || []).map(row => {
          const out = isOutPlayer({ name: row.name, team, id: row.espnId }, book)
          if (out) return null
          return <li key={`${zone}-${row.espnId}-${row.name}`}>
            {row.roleBadge ? <span className="lab-role">{row.roleBadge}</span> : null}
            <HeadshotAvatar name={row.name} url={row.headshotUrl} team={team} color={color} size={22} />
            <b>{row.name}</b>
            <span>{n1(row.snapPctL4)}% L4 snaps</span>
            <span>{n0(row.rzTouches)} RZ touches</span>
            <span>{n1(row.ydsPerGame)} yd/gm</span>
          </li>
        })}
      </ul>
    </div>)}
  </section>
}

export default function FieldZoneHeatMap({ week, away, home }) {
  const [, setTick] = useState(0)
  useEffect(() => subscribeWeekFiles(() => setTick(value => value + 1)), [])
  const file = fileForWeek('propZones', week)
  const book = useAvailability()
  const [side, setSide] = useState('away')
  const [tacticalOn, setTacticalOn] = useState(false)
  const [backupsOn, setBackupsOn] = useState(false)
  const [expanded, setExpanded] = useState(null)
  const key = gameKeyOf(away?.abbr || away, home?.abbr || home)
  const game = file.data?.matchupLab?.games?.[key]
  const view = side === 'away' ? game?.awayOffense : game?.homeOffense

  if (!file.matched && file.loading) return <p className="prop-zones-empty">Loading Week {week} matchup lab…</p>
  if (!game || !view) return <p className="prop-zones-empty">No Week {week} matchup lab for {key}.</p>

  const zones = view.zones || {}
  const color = view.offenseColor || teamColor(view.offense)
  const toggleCard = slot => setExpanded(current => current === slot ? null : slot)
  return <section className="matchup-lab" aria-label="NFL Matchup Lab Game Plan Visual">
    <header className="lab-top">
      <div>
        <p className="lab-kicker">NFL MATCHUP LAB / GAME PLAN VISUAL</p>
        <h3>
          <span style={{ color: headlineColor(view.offense, view.offenseColor) }}>{view.offenseName} offense</span>
          <span className="lab-vs"> vs. </span>
          <span style={{ color: headlineColor(view.defense, view.defenseColor) }}>{view.defenseName} defense</span>
        </h3>
      </div>
      <div className="lab-top-right">
        <div className="lab-toggle" role="group" aria-label="Offense side">
          <button type="button" aria-pressed={side === 'away'} onClick={() => { setSide('away'); setExpanded(null) }}>Away O</button>
          <button type="button" aria-pressed={side === 'home'} onClick={() => { setSide('home'); setExpanded(null) }}>Home O</button>
        </div>
        <span className="lab-badge">{game.badge || `WEEK ${week}`}</span>
      </div>
    </header>

    <div className="lab-toolbar">
      <button type="button" className="lab-tool" aria-pressed={tacticalOn} onClick={() => setTacticalOn(value => !value)}>Tactical Overlay: Blitz & Box</button>
      <button type="button" className="lab-tool" aria-pressed={backupsOn} onClick={() => setBackupsOn(value => !value)}>Show Backups</button>
    </div>

    <div className="lab-capsules">
      <article>
        <small>{view.offense} OFFENSE | SEASON YARDS PER GAME</small>
        <div>
          <b>{view.offenseSeason.passYdsG} PASS (#{view.offenseSeason.passRank})</b>
          <b>{view.offenseSeason.rushYdsG} RUSH (#{view.offenseSeason.rushRank})</b>
        </div>
      </article>
      <article>
        <small>{view.defense} DEFENSE | SEASON YARDS ALLOWED PER GAME</small>
        <div>
          <b>{view.defenseSeason.passYdsAllowedG} PASS (#{view.defenseSeason.passRank})</b>
          <b>{view.defenseSeason.rushYdsAllowedG} RUSH (#{view.defenseSeason.rushRank})</b>
        </div>
      </article>
    </div>
    <p className="lab-rank-legend">{RANK_LEGEND}</p>

    <div className="lab-board">
      <aside>
        <p className="lab-rail-title">{view.defense} DEFENSIVE ZONES</p>
        {ZONE_ORDER.map(id => <ZoneCard key={id} zone={zones[id]} />)}
      </aside>
      <div className="lab-field" role="img" aria-label={`${view.offenseName} route concepts versus ${view.defenseName} zones`}>
        <p className="lab-field-title">{view.offense} PLAYER PROJECTIONS / ROUTE CONCEPTS</p>
        <div className={`lab-band ${tierClass(zones.air_deep?.tier)}`}>
          <span>20+</span>
          <PropCard card={view.players.wrDeep} team={view.offense} color={color} book={book} slot="deep" expanded={expanded === 'wrDeep'} onToggle={() => toggleCard('wrDeep')} overlay={view.tacticalOverlay} defenseRz={view.rzSplits} />
        </div>
        <div className={`lab-band ${tierClass(zones.air_mid?.tier)}`}>
          <span>10–19</span>
          <PropCard card={view.players.wrMid} team={view.offense} color={color} book={book} slot="mid" expanded={expanded === 'wrMid'} onToggle={() => toggleCard('wrMid')} overlay={view.tacticalOverlay} defenseRz={view.rzSplits} />
        </div>
        <div className={`lab-band ${tierClass(zones.air_short?.tier)}`}>
          <span>0–9</span>
          <PropCard card={view.players.teShort} team={view.offense} color={color} book={book} slot="short" expanded={expanded === 'teShort'} onToggle={() => toggleCard('teShort')} overlay={view.tacticalOverlay} defenseRz={view.rzSplits} />
        </div>
        <div className="lab-los">
          <i /><i className="lab-split" />
          <b /><b /><b /><b /><b />
          <i className="lab-split" /><i />
          <em>LINE OF SCRIMMAGE</em>
        </div>
        {tacticalOn ? <TacticalBackdrop overlay={view.tacticalOverlay} rz={view.rzSplits} /> : null}
        <div className={`lab-band lab-backfield ${tierClass(zones.runDefense?.tier)}`}>
          <span>RUN</span>
          <PropCard card={view.players.qb} team={view.offense} color={color} book={book} slot="qb" expanded={expanded === 'qb'} onToggle={() => toggleCard('qb')} overlay={view.tacticalOverlay} defenseRz={view.rzSplits} />
          <PropCard card={view.players.rb} team={view.offense} color={color} book={book} slot="rb" expanded={expanded === 'rb'} onToggle={() => toggleCard('rb')} overlay={view.tacticalOverlay} defenseRz={view.rzSplits} />
        </div>
        <svg className="lab-arrows" viewBox="0 0 640 520" aria-hidden="true">
          <path d="M150 430 C 150 300, 180 180, 210 70" />
          <path d="M500 430 C 520 300, 500 190, 470 120" />
          <path d="M320 430 C 320 340, 330 280, 340 230" />
          <path d="M250 470 C 270 450, 300 440, 330 432" />
          <path d="M400 470 C 430 450, 460 440, 490 432" />
        </svg>
      </div>
    </div>

    {backupsOn ? <BackupDrawer backups={view.backups} team={view.offense} color={color} book={book} /> : null}

    <footer className="lab-footer">
      <p>HOW TO READ: Field color = opponent weakness by zone. Player cards = projected result. Arrows = primary target areas.</p>
      <div className="lab-formulas">
        <span><b>PASS YARDS</b> Attempts × yards/attempt</span>
        <span><b>RUSH YARDS</b> Carries × yards/carry</span>
        <span><b>REC YARDS</b> Targets × catch rate × (air yds completed + YAC)</span>
      </div>
      <p>TDs | Team scoring opportunities × player scoring share. Passing TDs are distinct from individual rushing/receiving TDs.</p>
      <p>Real 2026 Week {week} rates use regular-season weeks 1–15. Zone colors follow the opponent’s allowed rank. Model estimates for research and entertainment, not betting advice.</p>
    </footer>
  </section>
}
