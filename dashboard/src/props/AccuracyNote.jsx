import { accuracyLines, latestCalibration, pickFeedbackLine } from '../data/accuracy.js'

export default function AccuracyNote({ compact = false }) {
  const report = latestCalibration()
  const lines = accuracyLines(report)
  const pickLine = pickFeedbackLine(report)
  if (!lines.length && !pickLine) return null
  if (compact) return <p className="prop-help">{[...lines.slice(0, 2), pickLine].filter(Boolean).join(' ')}</p>
  return <details className="pick-accuracy">
    <summary><span className="pick-chevron" aria-hidden="true" />Projection accuracy</summary>
    {lines.map(line => <p key={line}>{line}</p>)}
    {pickLine && <p>{pickLine}</p>}
  </details>
}
