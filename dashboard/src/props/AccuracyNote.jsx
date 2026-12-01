import { accuracyLines, latestCalibration, pickFeedbackLine } from '../data/accuracy.js'

export default function AccuracyNote({ compact = false }) {
  const report = latestCalibration()
  const partial = report?.partial === true
  const lines = accuracyLines(report).filter(line => !partial || !/^(Next week uses|Tier and probability-band scales use)/i.test(line))
  const pickLine = pickFeedbackLine(report)
  if (!lines.length && !pickLine) return null
  const warning = partial ? 'Preliminary: this report covers only part of the week. It is shown for transparency but is not used to tune a future week.' : null
  if (compact) return <p className="prop-help">{[warning, ...lines.slice(0, 2), pickLine].filter(Boolean).join(' ')}</p>
  return <details className="pick-accuracy">
    <summary><span className="pick-chevron" aria-hidden="true" />Projection accuracy</summary>
    {warning && <p><b>{warning}</b></p>}
    {lines.map(line => <p key={line}>{line}</p>)}
    {pickLine && <p>{pickLine}</p>}
  </details>
}
