const loaders = import.meta.glob('./history-*.json')
const cache = new Map()

function rememberHistory(year, data) {
  if (!data) return null
  cache.set(Number(year), data)
  if (data.season != null) cache.set(Number(data.season), data)
  return data
}

export function bundledHistory(year) {
  const key = Number(year)
  if (cache.has(key)) return cache.get(key)
  for (const data of cache.values()) {
    if (Number(data?.season) === key) return data
  }
  return null
}

/** Fetch the season box-score archive. The JSON stays out of the main chunk. */
export function loadBundledHistory(year) {
  const existing = bundledHistory(year)
  if (existing) return Promise.resolve(existing)
  const path = Object.keys(loaders).find(item => item.includes(String(year)))
  if (!path) return Promise.resolve(null)
  return loaders[path]().then(mod => rememberHistory(year, mod?.default ?? mod)).catch(() => null)
}

export function remember(key, value) {
  try {
    localStorage.setItem(key, value)
    return true
  } catch (error) {
    const quota = error?.name === 'QuotaExceededError' || error?.code === 22
    if (!quota) return false
    try {
      for (const saved of Object.keys(localStorage)) {
        if (saved.startsWith('nick-nfl-boxscore-')) localStorage.removeItem(saved)
      }
      localStorage.setItem(key, value)
      return true
    } catch {
      return false
    }
  }
}
