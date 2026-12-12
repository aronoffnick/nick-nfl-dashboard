// Saved snapshots store strings such as "Dec 10, 11:21 PM ET" with no year.
// The year comes from the week file's season. January and February belong to
// the next calendar year of that NFL season. A stamp that already has a year
// is left as written.

const EARLY = new Set(['jan', 'feb'])

export function completeSavedStamp(asOf, year) {
  const text = String(asOf || '').trim()
  if (!text) return ''
  if (/\b20\d{2}\b/.test(text)) return /\bET\b/.test(text) ? text : `${text} ET`
  const season = Number(year)
  if (!Number.isInteger(season) || !/^[A-Za-z]{3} \d{1,2}, /.test(text)) return text
  const month = text.slice(0, 3).toLowerCase()
  const fullYear = EARLY.has(month) ? season + 1 : season
  return text.replace(',', `, ${fullYear},`)
}

export function formatEtStamp(value) {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const day = date.toLocaleDateString('en-US', {
    timeZone: 'America/New_York',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
  const time = date.toLocaleTimeString('en-US', {
    timeZone: 'America/New_York',
    hour: 'numeric',
    minute: '2-digit',
  })
  return `${day}, ${time} ET`
}
