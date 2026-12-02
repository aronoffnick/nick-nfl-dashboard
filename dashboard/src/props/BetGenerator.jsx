// Kept for the priced-leg helpers and tests. The Bets sub-nav no longer mounts this screen.
// The live generator is the panel at the top of Parlays.
import { useMemo, useState } from 'react'
import { applyOutToGame, removedLabel } from './availability.js'
import { boardGame, pctText } from './parlayBoard.js'
import { generateBets, POSITIONS } from './betGenerator.js'
import { FLYER_TIERS, flyerThemeOptions, ROLE_FILTERS, TREND_FILTERS } from './generatorFilters.js'
import { labeledPrice } from './lineLabel.js'
import { useAvailability } from './statusContext.js'
import { scatterAbbrev } from './scatterCheck.js'
import { fileForWeek, roleBookForWeek } from '../data/weekFiles.js'
import './betGenerator.css'

function LegRow({ leg }) {
  return <li>
    <div><span className="parlay-team">{leg.team} · {leg.pos}</span><strong>{leg.card_label}{leg.roleNote === 'Shared role' || leg.roleNote === 'Backup' ? <em className={leg.roleNote === 'Shared role' ? 'role-shared' : 'role-backup'}>{leg.roleNote}</em> : null}</strong></div>
    <div className="parlay-leg-evidence">
      <span><b>{leg.rating}/100</b> model</span>
      <span>Best price: {labeledPrice(leg)}</span>
      <span>{leg.kind === 'ml' ? `Record: ${leg.season}` : `Season: ${leg.season}`}</span>
      <span>Market implied: {pctText(leg.value?.devig ?? leg.market_p)}</span>
      {leg.value?.edge != null ? <span>Edge {`${leg.value.edge >= 0 ? '+' : ''}${(leg.value.edge * 100).toFixed(1)} pts`}</span> : null}
      {leg.value?.mismatch ? <em className="mismatch-flag">Mismatch</em> : null}
      <small className="scatter-mark">{leg.kind === 'prop' ? `Week matchup model line · projection ${leg.center} ${leg.center_kind || ''}` : leg.kind === 'td' ? `Anytime TD · ${leg.center} exp. TDs` : 'Dashboard team margin → win chance'}{leg.asof ? ` · snapshot ${leg.asof}` : ''}</small>
    </div>
  </li>
}

export default function BetGenerator({ matchup, week }) {
  const book = useAvailability()
  const away = scatterAbbrev(matchup.away.abbr), home = scatterAbbrev(matchup.home.abbr)
  const filtered = useMemo(() => applyOutToGame(boardGame(fileForWeek('parlays', week), matchup.away.abbr, matchup.home.abbr), book), [week, matchup.away.abbr, matchup.home.abbr, book])
  const game = filtered.game
  const removedNote = removedLabel(filtered.removed)
  const [legs, setLegs] = useState(2)
  const [team, setTeam] = useState(home)
  const [both, setBoth] = useState(true)
  const [position, setPosition] = useState('All positions')
  const [includeTD, setIncludeTD] = useState(false)
  const [minOdds, setMinOdds] = useState('')
  const [maxOdds, setMaxOdds] = useState('')
  const [role, setRole] = useState('all')
  const [includeBackups, setIncludeBackups] = useState(false)
  const [flyerTheme, setFlyerTheme] = useState('all')
  const [flyerTier, setFlyerTier] = useState('any')
  const [trend, setTrend] = useState('any')
  const [mismatchesOnly, setMismatchesOnly] = useState(false)
  const [output, setOutput] = useState(null)
  const themes = flyerThemeOptions()
  const roleBook = roleBookForWeek(week)
  const teamName = abbr => abbr === away ? matchup.away.name : abbr === home ? matchup.home.name : abbr
  if (!game) return <section className="bet-generator" aria-label="Bet generator">
    <div className="prop-section-title"><h3>Bet generator</h3><span>Model picks + saved odds snapshot</span></div>
    <p className="prop-warning">No saved odds snapshot for this game yet. The game-day refresh adds it; the generator never invents prices.</p>
  </section>
  const namedGame = { ...game, legs: (game.legs || []).map(leg => ({ ...leg, teamName: leg.team === away ? matchup.away.name : leg.team === home ? matchup.home.name : leg.teamName })) }
  const run = () => setOutput({ opts: { legs, teams: both ? [away, home] : [team], position, includeTD, minOdds, maxOdds, role, includeBackups, flyerTheme, flyerTier, trend, mismatchesOnly }, ...generateBets(namedGame, { legs, teams: both ? [away, home] : [team], position, includeTD, minOdds, maxOdds, unavailable: book, role, includeBackups, flyerTheme, flyerTier, trend, mismatchesOnly, book: roleBook }) })
  return <section className="bet-generator" aria-label="Bet generator">
    <div className="prop-section-title"><h3>Bet generator</h3><span>Model picks + getoddy snapshot {game.snapshot?.props_asof || ''}</span></div>
    <form className="bet-generator-form" onSubmit={event => { event.preventDefault(); run() }}>
      <label>Legs<select value={legs} onChange={event => setLegs(Number(event.target.value))}>{[1, 2, 3, 4, 5, 6].map(n => <option key={n} value={n}>{n}</option>)}</select></label>
      <label>Team<select value={team} disabled={both} onChange={event => setTeam(event.target.value)}>{[away, home].map(abbr => <option key={abbr} value={abbr}>{teamName(abbr)}</option>)}</select></label>
      <label className="bet-generator-check"><input type="checkbox" checked={both} onChange={event => setBoth(event.target.checked)} />Include both teams</label>
      <label>Position<select value={position} onChange={event => setPosition(event.target.value)}>{POSITIONS.map(p => <option key={p} value={p}>{p}</option>)}</select></label>
      <label>Min odds<input inputMode="numeric" placeholder="e.g. +200" value={minOdds} onChange={event => setMinOdds(event.target.value)} /></label>
      <label>Max odds<input inputMode="numeric" placeholder="e.g. +600" value={maxOdds} onChange={event => setMaxOdds(event.target.value)} /></label>
      <label className="bet-generator-check"><input type="checkbox" checked={includeTD} onChange={event => setIncludeTD(event.target.checked)} />Include TD scorers</label>
      <label>Role<select aria-label="Role filter" value={role} onChange={event => { const next = event.target.value; setRole(next); if (next === 'backups') setIncludeBackups(true) }}>{ROLE_FILTERS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
      <label className="bet-generator-check"><input type="checkbox" checked={includeBackups} onChange={event => { const next = event.target.checked; setIncludeBackups(next); if (!next && role === 'backups') setRole('all') }} />Include backups</label>
      <label className="bet-generator-check"><input type="checkbox" checked={mismatchesOnly} data-mismatch-toggle="true" aria-label="Mismatches only" onChange={event => setMismatchesOnly(event.target.checked)} />Mismatches only</label>
      <label>Flyer theme<select aria-label="Flyer theme" value={flyerTheme} onChange={event => setFlyerTheme(event.target.value)}>{themes.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
      <label>Theme tier<select aria-label="Flyer theme tier" value={flyerTier} disabled={flyerTheme === 'all'} onChange={event => setFlyerTier(event.target.value)}>{FLYER_TIERS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
      <label>Trend<select aria-label="Trend rule" value={trend} onChange={event => setTrend(event.target.value)}>{TREND_FILTERS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
      <button type="submit">Generate</button>
    </form>
    {removedNote && <p className="removed-out">{removedNote}</p>}
    <p className="prop-help">Legs come from the same pool as the Parlays tab: player props at the Week {week} matchup model’s own lines on the side the model favors, team moneylines (all positions only), and anytime TD scorers only when you tick the box. Include backups off keeps starters and a shared-role backup. Out, Doubtful, unavailable, and stale players stay out. One leg per player, one moneyline at most, and a player never appears on both sides. Prices are a saved getoddy.com snapshot, not live odds. An exact line is the best price at the model line. A nearest line is the closest quoted line within 15% of the model line or the market floor, and the price says so. A wider gap is left out. Same-game results rank by the correlation-adjusted hit chance. An empty correlation table uses the product of the leg probabilities. Boost and trend rules follow feature-weights.json and stay off while every weight is 0. Odds range filters the combined price. Mismatches only keeps a leg when the model beats the de-vigged book price by the saved cutoff. A one-sided price is scored without inventing the other side, and a missing price stays blank.</p>
    {output && <div className="bet-generator-results">
      {output.error && <p className="prop-warning">{output.error}</p>}
      {!output.error && !output.results.length && <p className="prop-warning">No {output.opts.legs}-leg combination fits these filters ({output.pool} priced legs available).</p>}
      {!!output.results.length && <div className="parlay-card-grid">{output.results.map((result, index) => <article className="parlay-card" key={result.legs.map(leg => leg.id).join('|')}>
        <header><div><small>{index === 0 ? 'TOP GENERATED PICK' : `GENERATED PICK ${index + 1}`}</small><h4>{result.legs.length}-LEG {result.legs.length === 1 ? 'BET' : 'PARLAY'} · {result.payout}</h4></div><strong>{pctText(result.adjusted)}</strong></header>
        <ol>{result.legs.map(leg => <LegRow key={leg.id} leg={leg} />)}</ol>
        <small className="parlay-disclaimer">Model hit chance {pctText(result.adjusted)} with same-game correlation{result.hit !== result.adjusted ? `, ${pctText(result.hit)} if the legs were independent` : ''}. Combined price {result.payout} multiplies the snapshot leg prices (implied {pctText(result.implied)}); a real same-game parlay pays less. Estimates only, entertainment, not advice.</small>
      </article>)}</div>}
      <p className="bet-generator-excluded">Left out: {output.excluded.unpriced} legs with no snapshot quote{output.opts.includeTD ? '' : `, ${output.excluded.td} TD scorer legs (box unticked)`}{output.excluded.out ? `. removed: player out (${output.excluded.out})` : ''}{output.excluded.role ? `, ${output.excluded.role} outside the role filter` : ''}{output.excluded.flyer ? `, ${output.excluded.flyer} outside the flyer theme` : ''}{output.excluded.trend ? `, ${output.excluded.trend} outside the trend rule` : ''}{output.excluded.mismatch ? `, ${output.excluded.mismatch} outside the mismatch filter` : ''}.</p>
    </div>}
  </section>
}
