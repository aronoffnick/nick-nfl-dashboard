// Client schedule for /api/status. The page always fetches once. On a game day
// it fetches again every 5 minutes. ESPN's own post time is the remaining lag.

export function easternDay(value) {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const get = type => parts.find(part => part.type === type)?.value || ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

export function isGameDay(matchups, now = new Date()) {
  const today = easternDay(now)
  return (matchups || []).some(game => {
    if (game?.started && !game?.final) return true
    return Boolean(today) && easternDay(game?.date) === today
  })
}

export function injuryFeedLabel(payload) {
  if (!payload) return 'injury feed loading'
  if (payload.empty || !payload.updatedAt) return 'injury feed unavailable'
  const time = new Date(payload.updatedAt).toLocaleTimeString('en-US', {
    timeZone: 'America/New_York',
    hour: 'numeric',
    minute: '2-digit',
  })
  const stale = payload.stale ? ' · last good' : ''
  return `injury feed updated ${time} ET${stale}`
}

export const STATUS_POLL_MS = 5 * 60 * 1000
