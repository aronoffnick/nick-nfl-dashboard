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

function finiteNumber(value) {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function n0(value) {
  const n = finiteNumber(value)
  return n == null ? '—' : String(Math.round(n))
}

function n1(value) {
  const n = finiteNumber(value)
  return n == null ? '—' : n.toFixed(1)
}

function n2(value) {
  const n = finiteNumber(value)
  return n == null ? '—' : n.toFixed(2)
}

function ngsText(value, digits = 2) {
  const n = finiteNumber(value)
  return n == null ? '—' : n.toFixed(digits)
}

function pctWhole(rate) {
  const n = finiteNumber(rate)
  return n == null ? '—' : `${Math.round(n * 100)}%`
}

function pct1(value) {
  const n = finiteNumber(value)
  return n == null ? '—' : `${n.toFixed(1)}%`
}

function rankText(rank) {
  const n = finiteNumber(rank)
  return n == null ? '—' : `#${n}`
}

function yptTier(rank) {
  const n = finiteNumber(rank)
  if (n == null) return ''
  if (n <= 10) return 'lab-fav'
  if (n >= 23) return 'lab-diff'
  return 'lab-neu'
}

function isRoutePlayer(card) {
  const pos = String(card?.position || '').toUpperCase()
  return pos === 'WR' || pos === 'TE'
}

function provenanceText(sources) {
  const sharp = sources?.sharpCoverageSchemes?.updatedLabel || sources?.sharpPositionalYpt?.updatedLabel
  const sumer = sources?.sumerSports?.updatedLabel
  const edge = sources?.edgehalla?.updatedLabel
  const sharpBit = sharp ? `Sharp Football (Updated ${sharp})` : 'Sharp Football'
  const sumerBit = sumer ? `SumerSports (${String(sumer).replace(' Season', '')})` : 'SumerSports'
  const edgeBit = edge ? `Edgehalla (${edge})` : 'Edgehalla'
  return `Coverage & Positional YPT: ${sharpBit} · WR/TE Route Efficiency: ${sumerBit} · Likely WR/CB: ${edgeBit}`
}

function matchupTierClass(tier) {
  if (tier === 'Favorable') return 'lab-fav'
  if (tier === 'Tough') return 'lab-diff'
  return 'lab-neu'
}

function fallbackYpt(card, overlay) {
  const alignment = String(card?.primaryCorner?.alignment || '')
  const ypt = overlay?.positionalYpt || {}
  if (alignment === 'Slot') return { label: 'Slot', cell: ypt.slot }
  return { label: 'Outside', cell: ypt.outside }
}

function shellCue(scheme) {
  const one = finiteNumber(scheme?.singleHighRatePct)
  const two = finiteNumber(scheme?.twoHighRatePct)
  if (one == null && two == null) return { mode: 'split', label: null }
  if (two != null && (one == null || two - one >= 3)) {
    return { mode: 'split', label: `2-HIGH ${two.toFixed(1)}%` }
  }
  if (one != null && (two == null || one - two >= 3)) {
    return { mode: 'single', label: `1-HIGH ${one.toFixed(1)}%` }
  }
  const bits = []
  if (one != null) bits.push(`1-HIGH ${one.toFixed(1)}%`)
  if (two != null) bits.push(`2-HIGH ${two.toFixed(1)}%`)
  return { mode: 'split', label: bits.join(' · ') || null }
}

function frostFill(tier, alpha = 0.10) {
  if (tier === 'FAVORABLE') return `rgba(155,200,172,${alpha})`
  if (tier === 'DIFFICULT') return `rgba(242,159,151,${alpha})`
  if (tier === 'NEUTRAL') return `rgba(243,220,155,${alpha})`
  return `rgba(232,238,243,${alpha})`
}

function frostStroke(tier, alpha = 0.48) {
  if (tier === 'FAVORABLE') return `rgba(187,224,200,${alpha})`
  if (tier === 'DIFFICULT') return `rgba(247,193,188,${alpha})`
  if (tier === 'NEUTRAL') return `rgba(246,229,181,${alpha})`
  return `rgba(214,226,234,${alpha})`
}

function blitzEmphasis(pct) {
  const n = Number(pct)
  const t = Number.isFinite(n) ? Math.min(1, Math.max(0, n / 70)) : 0.28
  return {
    t,
    fill: 0.07 + t * 0.16,
    stroke: 0.28 + t * 0.42,
    ovalRx: 44 + t * 18,
    ovalRy: 17 + t * 9,
    arrowOpacity: 0.28 + t * 0.52,
    arrowWidth: 1.25 + t * 1.7,
  }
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

function RouteEfficiency({ card }) {
  if (!isRoutePlayer(card)) return null
  const route = card?.routeEfficiency || {}
  return <p className="lab-route">
    <b>Route Efficiency (SumerSports)</b>
    {' '}YPRR {n2(route.yprr)} · TPRR {n2(route.tprr)} · Routes {n0(route.routesRun)}
    {' · '}Tgt Share {pct1(route.targetSharePct)}
    {' · '}ADoT {n1(route.adot)} · YAC {n0(route.yac)}
    {' · '}Catch % {pct1(route.catchPct)}
    {' · '}EPA {n1(route.totalEpa)}
  </p>
}

function LikelyPrimaryCb({ card, overlay }) {
  if (String(card?.position || '').toUpperCase() !== 'WR') return null
  const corner = card?.primaryCorner
  const shadow = card?.shadowRiskProxy ? card : (overlay?.shadowRiskProxy && (card?.roleBadge === 'WR1' || ['Left outside', 'Right outside', 'Outside'].includes(corner?.alignment)) ? overlay : null)
  if (!corner) {
    const fallback = fallbackYpt(card, overlay)
    return <div className="lab-cb">
      <p>
        <b>Likely Primary CB (Edgehalla)</b>
        {' '}Team Outside/Slot YPT fallback
        {' · '}{fallback.label} {n1(fallback.cell?.yptAllowed)} YPT
        {fallback.cell?.rank != null ? ` (${rankText(fallback.cell.rank)})` : ''}
      </p>
      {shadow ? <p className="lab-shadow">
        <span className="lab-shadow-badge">Likely Shadow Risk (Proxy)</span>
        {' '}{shadow.shadowRiskReason} · Man % + elite CB proxy — not per-play shadow charting
      </p> : null}
    </div>
  }
  return <div className="lab-cb">
    <p>
      <b>Likely Primary CB (Edgehalla)</b>
      {' '}{corner.alignment || 'Alignment n/a'}
      {corner.alignmentBasis ? ` (${corner.alignmentBasis})` : ''}
      {' → '}<b>Likely CB: {corner.name}</b>
      {corner.spot ? ` (${corner.spot}` : ' ('}
      {corner.rank != null ? `${corner.spot ? ', ' : ''}#${corner.rank}/${corner.rankTotal || 176}` : ''}
      {')'}
      {' · '}{n1(corner.yptAllowed)} YPT
      {' · '}{n1(corner.passerRatingAllowed)} rtg
      {' · '}{n0(corner.targets)} tgt
      {' · '}{n1(corner.cmpPct)}% cmp
      {' · '}{n0(corner.tdAllowed)} TD / {n0(corner.intCount)} INT
      {corner.matchupTier ? <> {' '}<span className={`lab-cb-tier ${matchupTierClass(corner.matchupTier)}`}>{corner.matchupTier}</span></> : null}
    </p>
    {shadow ? <p className="lab-shadow">
      <span className="lab-shadow-badge">Likely Shadow Risk (Proxy)</span>
      {' '}{shadow.shadowRiskReason} · Man % + elite CB proxy — not per-play shadow charting
    </p> : null}
  </div>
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
      {overlay ? ` · DEF Blitz Rate ${n1(overlay.blitzRatePct)}% (#${overlay.blitzRateRank}) · Heavy Box ${n1(overlay.heavyBoxRatePct)}% (#${overlay.heavyBoxRateRank})` : ''}
      {defenseRz ? ` · RZ TD Allowed ${pctWhole(defenseRz.rzTdRateAllowed)}` : ''}
    </p>
    <RouteEfficiency card={card} />
    <LikelyPrimaryCb card={card} overlay={overlay} />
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
        {isRoutePlayer(card) && finiteNumber(card?.routeEfficiency?.yprr) != null ? <div className="lab-yprr-pill">
          <strong>{n2(card.routeEfficiency.yprr)}</strong>
          <small>YPRR</small>
        </div> : null}
      </div>
    </button>
    {expanded ? <ExpandedCard card={card} overlay={overlay} defenseRz={defenseRz} /> : null}
  </article>
}

function ZoneOval({ className, cx, cy, rx, ry, tier, fillAlpha = 0.18 }) {
  return <ellipse
    className={className}
    cx={cx}
    cy={cy}
    rx={rx}
    ry={ry}
    fill={frostFill(tier, fillAlpha)}
    stroke={frostStroke(tier)}
    strokeWidth="1"
  />
}

function TacticalBackdrop({ overlay, zones }) {
  if (!overlay) return null
  const blitz = blitzEmphasis(overlay.blitzRatePct)
  const deep = zones?.air_deep?.tier
  const mid = zones?.air_mid?.tier
  const short = zones?.air_short?.tier
  const run = zones?.runDefense?.tier
  const shell = shellCue(overlay.coverageScheme)
  return <svg
    className="lab-tactical"
    viewBox="0 0 1040 680"
    aria-hidden="true"
    data-blitz-rate={overlay.blitzRatePct}
    data-blitz-emphasis={blitz.t.toFixed(3)}
    data-shell={shell.mode}
  >
    {shell.mode === 'single'
      ? <ZoneOval className="lab-oval lab-oval-deep" cx="460" cy="92" rx="168" ry="36" tier={deep} />
      : <>
        <ZoneOval className="lab-oval lab-oval-deep" cx="240" cy="92" rx="150" ry="38" tier={deep} />
        <ZoneOval className="lab-oval lab-oval-deep" cx="680" cy="92" rx="143" ry="38" tier={deep} />
      </>}
    {shell.label ? <text className="lab-shell-label" x="520" y="58" textAnchor="middle">{shell.label}</text> : null}
    <ZoneOval className="lab-oval lab-oval-mid" cx="214" cy="248" rx="136" ry="34" tier={mid} />
    <ZoneOval className="lab-oval lab-oval-mid lab-oval-seam" cx="488" cy="252" rx="120" ry="32" tier={mid} fillAlpha={0.16} />
    <ZoneOval className="lab-oval lab-oval-mid" cx="700" cy="248" rx="130" ry="34" tier={mid} />
    <ZoneOval className="lab-oval lab-oval-short" cx="237" cy="404" rx="143" ry="32" tier={short} />
    <ZoneOval className="lab-oval lab-oval-short" cx="803" cy="404" rx="143" ry="32" tier={short} />
    <ellipse
      className="lab-oval lab-oval-box"
      cx="520"
      cy="512"
      rx="322"
      ry="42"
      fill={frostFill(run, 0.18)}
      stroke={frostStroke(run, 0.46)}
      strokeWidth="1"
    />
    <ellipse
      className="lab-oval lab-oval-edge"
      cx="84"
      cy="508"
      rx={blitz.ovalRx * 1.625}
      ry={blitz.ovalRy}
      fill={`rgba(155,200,172,${blitz.fill.toFixed(3)})`}
      stroke={`rgba(187,224,200,${blitz.stroke.toFixed(3)})`}
      strokeWidth={1 + blitz.t * 0.55}
    />
    <ellipse
      className="lab-oval lab-oval-edge"
      cx="956"
      cy="508"
      rx={blitz.ovalRx * 1.625}
      ry={blitz.ovalRy}
      fill={`rgba(155,200,172,${blitz.fill.toFixed(3)})`}
      stroke={`rgba(187,224,200,${blitz.stroke.toFixed(3)})`}
      strokeWidth={1 + blitz.t * 0.55}
    />
    <g className="lab-rush-arrows">
      <path d="M348 548 L410 516" />
      <path d="M442 556 L491 516" />
      <path d="M598 556 L549 516" />
      <path d="M692 548 L630 516" />
      <path d="M520 564 L520 516" />
    </g>
    <g className="lab-blitz-arrows" opacity={blitz.arrowOpacity}>
      <path d="M75 492 C 13 528, 29 586, 150 592 C 224 596, 273 562, 302 538" strokeWidth={blitz.arrowWidth} />
      <path d="M965 492 C 1027 528, 1011 586, 890 592 C 816 596, 767 562, 738 538" strokeWidth={blitz.arrowWidth} />
    </g>
  </svg>
}

function TacticalFooter({ overlay, rz }) {
  if (!overlay) return null
  const scheme = overlay.coverageScheme || {}
  const ypt = overlay.positionalYpt || {}
  const yptItems = [
    ['WR', ypt.wr],
    ['TE', ypt.te],
    ['RB', ypt.rb],
    ['Outside', ypt.outside],
    ['Slot', ypt.slot],
  ]
  return <div className="lab-tactical-footer" aria-label="Defense tactical overlay">
    <p className="lab-tactical-caption">DEFENSE TACTICAL RATES</p>
    <div className="lab-tactical-pills">
      <span>Blitz Rate: {n1(overlay.blitzRatePct)}% (#{overlay.blitzRateRank})</span>
      <span>Heavy Box: {n1(overlay.heavyBoxRatePct)}% (#{overlay.heavyBoxRateRank})</span>
      <span>Pressure Rate: {n1(overlay.pressureRatePct)}% (#{overlay.pressureRateRank})</span>
      <span>RZ / I10 / I5 TD Allowed: {pctWhole(rz?.rzTdRateAllowed)} / {pctWhole(rz?.i10TdRateAllowed)} / {pctWhole(rz?.i5TdRateAllowed)}</span>
    </div>
    <p className="lab-strip-caption">COVERAGE SCHEME</p>
    <div className="lab-coverage-strip" aria-label="Coverage scheme rates">
      <span>Man {pct1(scheme.manRatePct)} ({rankText(scheme.manRank)})</span>
      <span>Zone {pct1(scheme.zoneRatePct)} ({rankText(scheme.zoneRank)})</span>
      <span>1-High {pct1(scheme.singleHighRatePct)} ({rankText(scheme.singleHighRank)})</span>
      <span>2-High {pct1(scheme.twoHighRatePct)} ({rankText(scheme.twoHighRank)})</span>
    </div>
    <p className="lab-strip-caption">POSITIONAL YPT ALLOWED</p>
    <div className="lab-ypt-strip" aria-label="Positional yards per target allowed">
      {yptItems.map(([label, cell]) => <span key={label} className={yptTier(cell?.rank)}>
        {label} {n1(cell?.yptAllowed)} YPT ({rankText(cell?.rank)})
      </span>)}
    </div>
  </div>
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
            {isRoutePlayer(row) ? <span>YPRR {n2(row.routeEfficiency?.yprr)}</span> : null}
            {row.position === 'WR' && row.primaryCorner?.name ? <span>vs {row.primaryCorner.name} · {n1(row.primaryCorner.yptAllowed)} YPT</span> : null}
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
  const sources = file.data?.externalSources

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
        <div className={`lab-band lab-band-deep ${tierClass(zones.air_deep?.tier)}`}>
          <span>20+</span>
          <PropCard card={view.players.wrDeep} team={view.offense} color={color} book={book} slot="deep" expanded={expanded === 'wrDeep'} onToggle={() => toggleCard('wrDeep')} overlay={view.tacticalOverlay} defenseRz={view.rzSplits} />
        </div>
        <div className={`lab-band lab-band-mid ${tierClass(zones.air_mid?.tier)}`}>
          <span>10–19</span>
          <PropCard card={view.players.wrMid} team={view.offense} color={color} book={book} slot="mid" expanded={expanded === 'wrMid'} onToggle={() => toggleCard('wrMid')} overlay={view.tacticalOverlay} defenseRz={view.rzSplits} />
        </div>
        <div className={`lab-band lab-band-short ${tierClass(zones.air_short?.tier)}`}>
          <span>0–9</span>
          <PropCard card={view.players.teShort} team={view.offense} color={color} book={book} slot="short" expanded={expanded === 'teShort'} onToggle={() => toggleCard('teShort')} overlay={view.tacticalOverlay} defenseRz={view.rzSplits} />
        </div>
        <div className="lab-los">
          <i /><i className="lab-split" />
          <b /><b /><b /><b /><b />
          <i className="lab-split" /><i />
          <em>LINE OF SCRIMMAGE</em>
        </div>
        {tacticalOn ? <TacticalBackdrop overlay={view.tacticalOverlay} zones={zones} /> : null}
        <div className={`lab-band lab-backfield ${tierClass(zones.runDefense?.tier)}`}>
          <span>RUN</span>
          <PropCard card={view.players.qb} team={view.offense} color={color} book={book} slot="qb" expanded={expanded === 'qb'} onToggle={() => toggleCard('qb')} overlay={view.tacticalOverlay} defenseRz={view.rzSplits} />
          <PropCard card={view.players.rb} team={view.offense} color={color} book={book} slot="rb" expanded={expanded === 'rb'} onToggle={() => toggleCard('rb')} overlay={view.tacticalOverlay} defenseRz={view.rzSplits} />
        </div>
        <svg className="lab-arrows" viewBox="0 0 1040 680" aria-hidden="true">
          <path d="M244 508 C 244 340, 289 190, 348 78" />
          <path d="M812 508 C 852 350, 826 210, 760 128" />
          <path d="M520 508 C 520 400, 540 330, 556 268" />
          <path d="M403 612 C 442 586, 494 568, 543 548" />
          <path d="M653 612 C 702 586, 751 568, 800 548" />
        </svg>
      </div>
    </div>

    {tacticalOn ? <TacticalFooter overlay={view.tacticalOverlay} rz={view.rzSplits} /> : null}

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
      <p className="lab-provenance">{provenanceText(sources)}</p>
    </footer>
  </section>
}
