import { useState } from 'react'
import { resolveAvailability } from '../availability.js'
import ColorLegend from './ColorLegend.jsx'
import { useAvailability } from './statusContext.js'
import { findPlayerTouchdown } from './tdRiskBoard.js'
import { completeSavedStamp } from './stamps.js'
import {
  BEST_CRITERION,
  BEST_TIER,
  INDEPENDENCE_NOTE,
  MISSING_PROP_PRICE,
  correlatedStackOptions,
  edgePoints,
  failReason,
  formatAmerican,
  formatLine,
  ladderRows,
  legEstimate,
  percentText,
  propsUnpriced,
  slipKind,
  summarizeSelection,
  touchdownGapText,
} from './gatedParlay.js'

const TIERS = [
  ['safe', 'Safe'],
  ['balanced', 'Balanced'],
  ['upside', 'Upside'],
]

function mark(pass) {
  return pass ? '✓' : '✗'
}

function GateRow({ pass, label }) {
  return <span className={pass ? 'gated-gate is-pass' : 'gated-gate is-fail'}>{label} {mark(pass)}</span>
}

function injuryFactText(row) {
  if (!row) return 'Injury status: none listed on the live ESPN feed, the roster, or this week’s saved sheet.'
  const label = row.status || (row.state === 'questionable' ? 'Questionable' : row.state === 'out' ? 'Out' : 'Listed')
  return `Injury status: ${label}.`
}

function PropFacts({ leg, tdGame, book }) {
  const sample = legEstimate(leg)
  const count = sample.hits == null || sample.n == null ? 'Hit count —' : `${sample.hits}/${sample.n} games`
  const injury = injuryFactText(resolveAvailability({ name: leg.player, team: leg.team, id: leg.playerId }, book))
  const board = findPlayerTouchdown(tdGame, leg.player, leg.statKey, leg.line)
  const gap = touchdownGapText(leg, board)
  const gates = leg.gates
  return <>
    <span className="gated-gates">
      <span className="gated-gate is-context">{count}</span>
      <span className="gated-gate is-context">{sample.method}</span>
      <span className="gated-gate is-context">{injury}</span>
      {gates ? <>
        <GateRow pass={gates.projection.pass} label={gates.projection.projection == null ? 'Projection —' : `Projection ${gates.projection.projection}`} />
        <GateRow pass={gates.defense.pass} label={`${leg.tier === 'upside' ? 'Breakout' : 'Safe'} line ${formatLine(gates.defense.threshold)}`} />
        <span className="gated-gate is-context">{gates.defense.text}</span>
        <GateRow pass={gates.hitRate.pass} label={gates.hitRate.text} />
        <span className={gates.breakout.pass ? 'gated-gate is-pass' : 'gated-gate is-neutral'}>Index {gates.breakout.index ?? '—'}{leg.tier === 'upside' ? ` ${mark(gates.breakout.pass)}` : ''}</span>
      </> : null}
    </span>
    {gap ? <p className="gated-gap">{gap}</p> : null}
  </>
}

function MoneylineFacts({ leg, year }) {
  const bits = [`Board ${percentText(leg.chance)}`]
  if (leg.priceText) bits.push(leg.priceText)
  else bits.push('No DraftKings price in the file')
  const when = completeSavedStamp(leg.priceAsOf, year)
  if (when) bits.push(when)
  if (leg.priceSource) bits.push(leg.priceSource)
  if (leg.noVig != null) bits.push(`no-vig ${percentText(leg.noVig)}`)
  const edge = edgePoints(leg.edge)
  if (edge) bits.push(`edge ${edge}`)
  return <span className="gated-ml">{bits.join(' · ')}</span>
}

function rateLabel(leg) {
  const fraction = leg.gates?.hitRate?.text
  const percent = percentText(leg.chance)
  if (fraction && percent !== '—') return `${fraction} · ${percent}`
  return percent
}

function ExtraToggle({ leg, checked, onToggle }) {
  return <label className={`gated-extra${checked ? ' is-on' : ''}`}>
    <input type="checkbox" checked={checked} onChange={() => onToggle(leg.id)} />
    <span>{leg.label}{leg.stackNote ? <small> · {leg.stackNote}</small> : null}</span>
    <span className="gated-extra-rate">{rateLabel(leg)}</span>
  </label>
}

function LegDetails({ leg, tdGame, book, year }) {
  return <details className="gated-leg-details">
    <summary aria-label={`Details for ${leg.label}`}>
      <span className="gated-leg-chevron" aria-hidden="true" />
    </summary>
    {leg.kind === 'ml' ? <MoneylineFacts leg={leg} year={year} /> : <PropFacts leg={leg} tdGame={tdGame} book={book} />}
  </details>
}

function LegRow({ leg, alternates, extraIds, onToggle, tdGame, book, year }) {
  const mine = alternates.filter(item => item.alternateOf === leg.id)
  return <li className="gated-leg">
    <div className="gated-leg-copy">
      <strong>{leg.label}</strong>
      <LegDetails leg={leg} tdGame={tdGame} book={book} year={year} />
      {mine.length ? <div className="gated-extras" role="group" aria-label={`Alternates for ${leg.player}`}>
        {mine.map(item => <ExtraToggle key={item.id} leg={item} checked={extraIds.has(item.id)} onToggle={onToggle} />)}
      </div> : null}
    </div>
    <b>{percentText(leg.chance)}</b>
  </li>
}

function emptyCopy(tier) {
  if (tier === 'upside') return 'No upside leg passed. A leg needs the Flyers Breakout line, a projection that reaches the Safe line, a 40% hit rate over the last 10 recorded games, and a breakout index of 70 or more. Nothing was added.'
  if (tier === 'safe') return 'No safe leg passed the projection, Flyers Safe line, and 60% hit-rate gates. Nothing was added.'
  return 'No balanced leg passed the overlap screen, and this game has no board win probability. Nothing was added.'
}

function optionCount(row) {
  if (row.empty) return 'No legs passed'
  if (row.legs.length === 1) return 'Single'
  return `${row.legs.length} legs`
}

export default function GatedParlay({ cards, seasonYear, tdGame }) {
  const book = useAvailability()
  const [tier, setTier] = useState(BEST_TIER)
  const [extraIds, setExtraIds] = useState(() => new Set())
  const [showStacks, setShowStacks] = useState(false)
  if (!cards) return null
  const selected = cards[tier] || cards.safe
  const rows = ladderRows(cards)
  const alternates = selected.alternates || []
  const pool = selected.pool || []
  const checkedAlternates = alternates.filter(leg => extraIds.has(leg.id))
  const hiddenIds = [...selected.legs, ...alternates].map(leg => leg.id)
  const anchors = [
    ...selected.legs,
    ...checkedAlternates,
    ...pool.filter(leg => extraIds.has(leg.id) && !hiddenIds.includes(leg.id)),
  ]
  const stackOptions = correlatedStackOptions(anchors, pool, hiddenIds)
  const listedStacks = [...stackOptions]
  for (const leg of pool) {
    if (!extraIds.has(leg.id) || hiddenIds.includes(leg.id)) continue
    if (listedStacks.some(item => item.id === leg.id)) continue
    listedStacks.push(leg)
  }
  const checkedStacks = listedStacks.filter(leg => extraIds.has(leg.id))
  const summary = summarizeSelection(selected, [...checkedAlternates, ...checkedStacks])
  const odds = formatAmerican(summary.odds)
  const tierName = TIERS.find(item => item[0] === tier)?.[1] || 'Parlay'
  const kind = slipKind(summary.legs.length)
  const isBest = tier === BEST_TIER && !summary.empty
  const badge = summary.empty ? tierName : (isBest ? `Best ${kind}` : (kind === 'single' ? `${tierName} single` : tierName))
  const names = summary.legs.map(leg => leg.label).join(' + ')
  const banner = summary.empty
    ? 'No legs passed'
    : `${names} · ${kind === 'single' ? 'Single' : `${summary.legs.length} legs`} · ${odds || '—'}${summary.oddsLabel === 'model fair odds' ? ' model fair odds' : ''}`
  const missingProps = !summary.empty && propsUnpriced(summary.legs)
  const chanceLabel = summary.legs.length === 1 ? 'Single hit rate' : 'Independence estimate'
  function chooseTier(id) {
    setTier(id)
    setExtraIds(new Set())
  }
  function toggleExtra(id) {
    setExtraIds(current => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  const extrasOn = summary.correlated
  return <section className="gated" aria-label="Gated parlay">
    <p className="gated-banner"><span>{badge}</span> {banner}</p>
    <p className="gated-criterion">{BEST_CRITERION}</p>
    <ColorLegend />
    <div className="gated-layout">
      <article className="gated-card">
        <header>
          <div className="gated-card-title">
            <h3>{summary.legs.length === 1 ? 'Your single' : 'Your parlay'}</h3>
            <div className="gated-tools">
              <label className="gated-check">
                <input type="checkbox" checked={showStacks} onChange={event => setShowStacks(event.target.checked)} />
                Show correlated stacks
              </label>
              {extrasOn ? <button type="button" className="gated-reset" onClick={() => setExtraIds(new Set())}>Reset extras</button> : null}
            </div>
          </div>
          <div className="gated-toggle" role="group" aria-label="Parlay tier">
            {TIERS.map(([id, label]) => <button key={id} type="button" aria-pressed={tier === id} onClick={() => chooseTier(id)}>{label}</button>)}
          </div>
        </header>
        {selected.empty ? <p className="gated-empty" data-gated-empty={tier}>{emptyCopy(tier)}</p> : <ol className="gated-legs">
          {selected.legs.map(leg => <LegRow key={leg.id} leg={leg} alternates={alternates} extraIds={extraIds} onToggle={toggleExtra} tdGame={tdGame} book={book} year={seasonYear} />)}
        </ol>}
        {showStacks ? <div className="gated-stacks">
          <h4>Correlated stacks</h4>
          <p className="gated-note">These same-game stacks are still multiplied as independent legs. Checking one does not apply a correlation adjustment.</p>
          {listedStacks.length ? <div className="gated-extras" role="group" aria-label="Correlated stack legs">
            {listedStacks.map(leg => <ExtraToggle key={leg.id} leg={leg} checked={extraIds.has(leg.id)} onToggle={toggleExtra} />)}
          </div> : <p className="gated-empty">No correlated stack legs for this parlay.</p>}
        </div> : null}
        <footer>
          <div>
            <small>{summary.oddsLabel === 'sportsbook' ? 'Sportsbook odds' : 'Model fair odds · independence estimate'}</small>
            <b data-odds-label={summary.oddsLabel}>{summary.empty ? '—' : (odds || '—')}</b>
            {missingProps ? <p className="gated-missing-price">{MISSING_PROP_PRICE}</p> : null}
          </div>
          <div>
            <small>{chanceLabel}</small>
            <b className="gated-chance">{summary.empty ? '—' : percentText(summary.chance)}</b>
          </div>
        </footer>
        <p className="gated-note">{summary.legs.length === 1 ? 'This option is a single. The chance is that leg’s own hit rate, so there is no parlay product and no same-game combination to price.' : INDEPENDENCE_NOTE} The team win uses the board win probability.</p>
        {extrasOn ? <p className="gated-note is-live">Added legs stay in the same product. Same-game dependence is still not jointly modeled.</p> : null}
      </article>
      <aside className="gated-ladder" aria-label="What each added leg does">
        <h3>What each added leg does</h3>
        <table>
          <thead><tr><th>Option</th><th>Odds</th><th>Chance</th></tr></thead>
          <tbody>
            {rows.map(row => {
              const label = TIERS.find(item => item[0] === row.tier)?.[1]
              const rowOdds = row.empty ? '—' : formatAmerican(row.odds) || '—'
              const delta = row.delta == null ? '' : `${row.delta > 0 ? '+' : ''}${row.delta.toFixed(1)} pts`
              return <tr key={row.tier} className={row.tier === tier ? 'is-selected' : ''} data-ladder={row.tier}>
                <td><b>{label}</b><small>{optionCount(row)}{row.tier === BEST_TIER && !row.empty ? ' · Best' : ''}</small></td>
                <td>{rowOdds}{!row.empty && row.oddsLabel === 'model fair odds' ? <small> model fair</small> : null}</td>
                <td>{row.empty ? '—' : percentText(row.chance)} {delta ? <small className={row.delta < 0 ? 'is-down' : ''}>{delta}</small> : null}</td>
              </tr>
            })}
          </tbody>
        </table>
        <p>Chance is an independence estimate, the product of the leg probabilities, except a one-leg option, which is that leg’s hit rate and is labeled Single. Safe stays at least as likely to hit as Balanced when both have legs. An empty tier stays empty.</p>
      </aside>
    </div>
    {selected.failed.length ? <details className="gated-failed">
      <summary>Didn’t qualify ({selected.failed.length})</summary>
      <ul>{selected.failed.map(leg => <li key={leg.id}><b>{leg.label}</b> — {failReason(leg)}{leg.gates ? ` · ${leg.gates.defense.text}` : ''}</li>)}</ul>
    </details> : null}
  </section>
}
