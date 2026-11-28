export function accuracyLines(data) {
  return Array.isArray(data?.lines) ? data.lines.filter(line => typeof line === 'string' && line.trim()) : []
}

export function pickFeedbackLine(data) {
  const line = data?.picks?.line
  return typeof line === 'string' && line.trim() ? line.trim() : ''
}
