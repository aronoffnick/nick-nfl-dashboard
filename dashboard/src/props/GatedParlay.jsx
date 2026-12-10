import { useState } from 'react'
import ColorLegend from './ColorLegend.jsx'
import { edgePoints, failReason, formatAmerican, formatLine, ladderRows, percentText } from './gatedParlay.js'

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

function PropGates({ leg }) {
  const gates = leg.gates
  if (!gates) return <span className="gated-gate is-neutral">Current Safe screen</span>
  return <>
    <GateRow pass={gates.projection.pass} label={gates.projection.projection == null ? 'Projection —' : `Projection ${gates.projection.projection}`} />
    <GateRow pass={gates.defense.pass} label={`${leg.tier === 'upside' ? 'Breakout' : 'Safe'} line ${formatLine(gates.defense.threshold)}`} />
    <span className="gated-gate is-context">{gates.defense.text}</span>
    <GateRow pass={gates.hitRate.pass} label={gates.hitRate.text} />
    <span className={gates.breakout.pass ? 'gated-gate is-pass' : 'gated-gate is-neutral'}>Index {gates.breakout.index ?? '—'}{leg.tier === 'upside' ? ` ${mark(gates.breakout.pass)}` : ''}</span>
  </>
}

function MoneylineFacts({ leg }) {
  const bits = [`Board ${percentText(leg.chance)}`]
  if (leg.priceText) bits.push(`DK ${leg.priceText}`)
  else bits.push('No DraftKings price in the file')
  if (leg.noVig != null) bits.push(`no-vig ${percentText(leg.noVig)}`)
  const edge = edgePoints(leg.edge)
  if (edge) bits.push(`edge ${edge}`)
  return <span className="gated-ml">{bits.join(' · ')}</span>
}

function LegRow({ leg, alternates }) {
  const mine = alternates.filter(item => item.alternateOf === leg.id)
  return <li className="gated-leg">
    <div className="gated-leg-copy">
      <strong>{leg.label}</strong>
      {leg.kind === 'ml' ? <MoneylineFacts leg={leg} /> : <span className="gated-gates"><PropGates leg={leg} /></span>}
      {mine.length ? <span className="gated-alt">Alternate{mine.length === 1 ? '' : 's'}: {mine.map(item => `${item.label} · ${item.gates?.hitRate?.text || percentText(item.chance)}`).join('; ')}. One player per parlay, so the higher chance stays.</span> : null}
    </div>
    <b>{percentText(leg.chance)}</b>
  </li>
}

function emptyCopy(tier) {
  if (tier === 'upside') return 'No upside leg passed. A leg needs the Flyers Breakout line, a projection that reaches it, a 60% hit rate over the last 10 recorded games, and a breakout index of 70 or more. Nothing was added.'
  if (tier === 'balanced') return 'No balanced leg passed the projection, Flyers Safe line, and 60% hit-rate gates. Nothing was added.'
  return 'No Safe leg passed the current screen, and this game has no board win probability. Nothing was added.'
}

export default function GatedParlay({ cards }) {
  const [tier, setTier] = useState('balanced')
  if (!cards) return null
  const selected = cards[tier] || cards.safe
  const rows = ladderRows(cards)
  const names = selected.legs.map(leg => leg.kind === 'ml' ? leg.label : leg.label).join(' + ')
  const odds = formatAmerican(selected.odds)
  const banner = selected.empty
    ? `${TIERS.find(item => item[0] === tier)?.[1] || 'Parlay'} · no legs passed`
    : `${TIERS.find(item => item[0] === tier)?.[1]} · ${names} · ${odds || '—'}${selected.oddsLabel === 'model fair odds' ? ' model fair odds' : ''}`
  return <section className="gated" aria-label="Gated parlay">
    <p className="gated-banner"><span>Best parlay</span> {banner}</p>
    <ColorLegend />
    <div className="gated-layout">
      <article className="gated-card">
        <header>
          <h3>Your parlay</h3>
          <div className="gated-toggle" role="group" aria-label="Parlay tier">
            {TIERS.map(([id, label]) => <button key={id} type="button" aria-pressed={tier === id} onClick={() => setTier(id)}>{label}</button>)}
          </div>
        </header>
        {selected.empty ? <p className="gated-empty" data-gated-empty={tier}>{emptyCopy(tier)}</p> : <ol className="gated-legs">
          {selected.legs.map(leg => <LegRow key={leg.id} leg={leg} alternates={selected.alternates} />)}
        </ol>}
        <footer>
          <div>
            <small>{selected.oddsLabel === 'sportsbook' ? 'Sportsbook odds' : 'Combined odds · model fair'}</small>
            <b data-odds-label={selected.oddsLabel}>{selected.empty ? '—' : (odds || '—')}</b>
          </div>
          <div>
            <small>Model chance</small>
            <b className="gated-chance">{selected.empty ? '—' : percentText(selected.chance)}</b>
          </div>
        </footer>
        <p className="gated-note">{selected.oddsLabel === 'model fair odds' && !selected.empty ? 'Model fair odds come from the model chance. No sportsbook price is saved for every leg.' : 'Only legs that passed are in the chance.'} Legs are treated as independent. The team win uses the board win probability. A second leg for the same player is an alternate and is not in the price.</p>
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
                <td><b>{label}</b><small>{row.empty ? 'No legs passed' : `${row.legs.length} leg${row.legs.length === 1 ? '' : 's'}`}</small></td>
                <td>{rowOdds}{!row.empty && row.oddsLabel === 'model fair odds' ? <small> model fair</small> : null}</td>
                <td>{row.empty ? '—' : percentText(row.chance)} {delta ? <small className={row.delta < 0 ? 'is-down' : ''}>{delta}</small> : null}</td>
              </tr>
            })}
          </tbody>
        </table>
        <p>Each extra leg that passes pays more and hits less often. An empty tier stays empty.</p>
      </aside>
    </div>
    {selected.failed.length ? <details className="gated-failed">
      <summary>Didn’t qualify ({selected.failed.length})</summary>
      <ul>{selected.failed.map(leg => <li key={leg.id}><b>{leg.label}</b> — {failReason(leg)}{leg.gates ? ` · ${leg.gates.defense.text}` : ''}</li>)}</ul>
    </details> : null}
  </section>
}
