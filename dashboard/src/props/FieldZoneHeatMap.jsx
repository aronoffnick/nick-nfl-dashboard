import { useState } from 'react'
import { fileForWeek } from '../data/weekFiles.js'
import { isOutPlayer } from './availability.js'
import { useAvailability } from './statusContext.js'
import { gameKeyOf, headlineColor } from './propZones.js'
import './propZones.css'

const ZONE_ORDER = ['air_deep', 'air_mid', 'air_short', 'runDefense']

function Headshot({ name, url }) {
  const [failed, setFailed] = useState(false)
  if (!url || failed) return <span className="lab-avatar lab-avatar-fallback" aria-hidden="true">{String(name || '?').slice(0, 1)}</span>
  return <img className="lab-avatar" src={url} alt="" onError={() => setFailed(true)} />
}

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

function PropCard({ card, team, book, slot }) {
  const out = isOutPlayer({ name: card?.name, team, id: card?.espnId }, book)
  return <article className={`lab-prop lab-prop-${slot}`}>
    <div className="lab-prop-head">
      <span className="lab-pos">{card?.position || '—'}</span>
      <Headshot name={card?.name} url={card?.headshotUrl} />
      <b>{out ? `${card?.name} · OUT` : card?.name}</b>
    </div>
    <div className="lab-prop-stats">
      {(card?.stats || []).map(stat => <div key={stat.key}>
        <strong>{stat.value}</strong>
        <small>{stat.label}</small>
      </div>)}
    </div>
  </article>
}

export default function FieldZoneHeatMap({ week, away, home }) {
  const file = fileForWeek('propZones', week)
  const book = useAvailability()
  const [side, setSide] = useState('away')
  const key = gameKeyOf(away?.abbr || away, home?.abbr || home)
  const game = file.data?.matchupLab?.games?.[key]
  const view = side === 'away' ? game?.awayOffense : game?.homeOffense

  if (!file.matched && file.loading) return <p className="prop-zones-empty">Loading Week {week} matchup lab…</p>
  if (!game || !view) return <p className="prop-zones-empty">No Week {week} matchup lab for {key}.</p>

  const zones = view.zones || {}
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
          <button type="button" aria-pressed={side === 'away'} onClick={() => setSide('away')}>Away O</button>
          <button type="button" aria-pressed={side === 'home'} onClick={() => setSide('home')}>Home O</button>
        </div>
        <span className="lab-badge">{game.badge || `WEEK ${week}`}</span>
      </div>
    </header>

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

    <div className="lab-board">
      <aside>
        <p className="lab-rail-title">{view.defense} DEFENSIVE ZONES</p>
        {ZONE_ORDER.map(id => <ZoneCard key={id} zone={zones[id]} />)}
      </aside>
      <div className="lab-field" role="img" aria-label={`${view.offenseName} route concepts versus ${view.defenseName} zones`}>
        <p className="lab-field-title">{view.offense} PLAYER PROJECTIONS / ROUTE CONCEPTS</p>
        <div className={`lab-band ${tierClass(zones.air_deep?.tier)}`}>
          <span>20+</span>
          <PropCard card={view.players.wrDeep} team={view.offense} book={book} slot="deep" />
        </div>
        <div className={`lab-band ${tierClass(zones.air_mid?.tier)}`}>
          <span>10–19</span>
          <PropCard card={view.players.wrMid} team={view.offense} book={book} slot="mid" />
        </div>
        <div className={`lab-band ${tierClass(zones.air_short?.tier)}`}>
          <span>0–9</span>
          <PropCard card={view.players.teShort} team={view.offense} book={book} slot="short" />
        </div>
        <div className="lab-los">
          <i /><i className="lab-split" />
          <b /><b /><b /><b /><b />
          <i className="lab-split" /><i />
          <em>LINE OF SCRIMMAGE</em>
        </div>
        <div className={`lab-band lab-backfield ${tierClass(zones.runDefense?.tier)}`}>
          <span>RUN</span>
          <PropCard card={view.players.qb} team={view.offense} book={book} slot="qb" />
          <PropCard card={view.players.rb} team={view.offense} book={book} slot="rb" />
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
