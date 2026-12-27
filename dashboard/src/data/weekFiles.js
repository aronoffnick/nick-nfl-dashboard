// Weekly files are picked by the ESPN week number in the filename
// (scatter-wk12.json, wr-starters-week12.json, …). A missing week is blank,
// not the previous week's file.
//
// Only the week that is actually opened is fetched. Past weeks stay in their
// own chunks until preloadWeek (or a fileForWeek miss) asks for them, so the
// main bundle is not the whole season of JSON.
import { bookFrom } from '../props/roleEligibility.js'

const groups = {
  scatter: import.meta.glob('./scatter-wk*.json'),
  tdRisk: import.meta.glob('./td-riskscale-wk*.json'),
  tdCoverage: import.meta.glob('./td-coverage-wk*.json'),
  coverage: import.meta.glob('./coverage-wk*.json'),
  parlays: import.meta.glob('./parlays-wk*.json'),
  teamOdds: import.meta.glob('./team-odds-wk*.json'),
  defense: import.meta.glob('./defense-vs-opponents-wk*.json'),
  wr: import.meta.glob('../props/wr-starters-week*.json'),
  rb: import.meta.glob('../props/rb-starters-week*.json'),
  usage: import.meta.glob('../props/rb-usage-week*.json'),
  calibration: import.meta.glob('./calibration-wk*.json'),
  stocks: import.meta.glob('./stocks-wk*.json'),
  breakout: import.meta.glob('./breakout-wk*.json'),
  momentum: import.meta.glob('./momentum-wk*.json'),
  board: import.meta.glob('./board-wk*.json'),
  flyers: import.meta.glob('./flyers-wk*.json'),
  flyersGrades: import.meta.glob('./flyers-grades-*.json'),
  propZones: import.meta.glob('./prop-zones-wk*.json'),
  playArtSplits: import.meta.glob('./play-art-splits-wk*.json'),
}

const cache = new Map()
const inflight = new Map()
const listeners = new Set()

function weekFromPath(path) {
  const match = String(path).match(/(?:wk|week)(\d+)/i)
  return match ? Number(match[1]) : null
}

function rowsFor(kind) {
  return Object.entries(groups[kind] || {})
    .map(([path, loader]) => ({ path, loader, week: weekFromPath(path) }))
    .filter(row => row.week != null)
    .sort((a, b) => a.week - b.week)
}

function rowFor(kind, week) {
  const rows = rowsFor(kind)
  if (!rows.length) return null
  if (week == null) return rows[rows.length - 1]
  return rows.find(row => row.week === Number(week)) || null
}

function publish() {
  for (const listener of listeners) listener()
}

function ensurePath(target) {
  if (!target) return Promise.resolve(null)
  if (cache.has(target.path)) return Promise.resolve(cache.get(target.path))
  if (!inflight.has(target.path)) {
    inflight.set(target.path, Promise.resolve()
      .then(() => target.loader())
      .then(mod => {
        const data = mod?.default ?? mod
        cache.set(target.path, data)
        publish()
        return data
      })
      .catch(() => null)
      .finally(() => inflight.delete(target.path)))
  }
  return inflight.get(target.path)
}

export function subscribeWeekFiles(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Load one week of every weekly file, plus calibration reports through that week. */
export function preloadWeek(week) {
  const jobs = []
  for (const kind of Object.keys(groups)) {
    const target = rowFor(kind, week)
    if (target) jobs.push(ensurePath(target))
  }
  for (const row of rowsFor('calibration')) {
    if (week == null || row.week <= Number(week)) jobs.push(ensurePath(row))
  }
  return Promise.all(jobs).then(() => undefined)
}

export function roleBookForWeek(week) {
  const rb = fileForWeek('rb', week)
  const wr = fileForWeek('wr', week)
  const usage = fileForWeek('usage', week)
  if (week != null && (!rb.matched || !wr.matched)) return { matched: false, week: Number(week), rbByName: new Map(), wrByName: new Map() }
  return bookFrom(rb.data || [], usage.data || [], wr.data || [], { matched: true, week: rb.week })
}

export function weeksOnDisk(kind) {
  return rowsFor(kind).map(row => row.week)
}

export function fileForWeek(kind, week) {
  const rows = rowsFor(kind)
  if (!rows.length) return { data: null, week: null, matched: false }
  const target = week == null ? rows[rows.length - 1] : rows.find(row => row.week === Number(week))
  if (!target) return { data: null, week: week == null ? null : Number(week), matched: false }
  if (cache.has(target.path)) return { data: cache.get(target.path), week: target.week, matched: true }
  void ensurePath(target)
  return { data: null, week: target.week, matched: false, loading: true }
}
