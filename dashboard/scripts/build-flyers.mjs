// Score, freeze, and grade weekly Flyers. Timestamp-only rewrites are skipped.
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildBoard, validateBoard } from '../src/props/flyersWeekly.js'
import { bucketRows, emptyGrades, gradeRow } from '../src/props/flyersGrade.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dataDir = join(root, 'src', 'data')

function arg(name, fallback = null) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : fallback
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function weeks() {
  const one = arg('--week')
  if (one) return [Number(one)]
  return readdirSync(dataDir)
    .map(name => name.match(/^flyers-inputs-wk(\d+)\.json$/))
    .filter(Boolean)
    .map(match => Number(match[1]))
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable)
  if (value && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value).sort()) {
      if (['generatedAt', 'updatedAt', 'asOf', 'gradedAt'].includes(key)) continue
      out[key] = stable(value[key])
    }
    return out
  }
  return value
}

function writeIfChanged(path, payload) {
  const next = `${JSON.stringify(payload, null, 2)}\n`
  if (existsSync(path)) {
    try {
      const previous = readJson(path)
      if (JSON.stringify(stable(previous)) === JSON.stringify(stable(payload))) {
        console.log(`${path} unchanged aside from timestamps`)
        return false
      }
    } catch { /* rewrite a broken file */ }
  }
  writeFileSync(path, next)
  return true
}

function gradeWeek(week, board) {
  const resultsPath = join(dataDir, `flyers-results-wk${week}.json`)
  const results = existsSync(resultsPath) ? readJson(resultsPath) : { players: [] }
  const byPlayer = new Map((results.players || []).map(row => [`${row.espnId}:${row.gameId}`, row]))
  const graded = (board.rows || []).filter(row => row.frozen && row.score >= 35 && row.priced !== false).map(row => {
    const box = byPlayer.get(`${row.espnId}:${row.gameId}`)
    const grade = gradeRow(row, box)
    return { ...grade, score: row.score, market: row.market, pos: row.pos, inTop10AtFreeze: row.inTop10AtFreeze, tierGrade: row.tierGrade, impBook: row.impBook, fairP: row.fairP }
  })
  const final = graded.length > 0 && graded.every(row => row.result !== 'pending')
  return {
    final,
    gradedAt: new Date().toISOString(),
    rows: graded.map(row => ({ id: row.id, result: row.result, actual: row.actual, price: row.price, units: row.units, voidReason: row.voidReason })),
    summary: bucketRows(graded),
  }
}

const season = Number(arg('--season', '2026'))
const gradesPath = join(dataDir, `flyers-grades-${season}.json`)
const grades = existsSync(gradesPath) ? readJson(gradesPath) : emptyGrades(season)
let wrote = false
for (const week of weeks()) {
  const inputsPath = join(dataDir, `flyers-inputs-wk${week}.json`)
  if (!existsSync(inputsPath)) {
    console.log(`no inputs for week ${week}`)
    continue
  }
  const inputs = readJson(inputsPath)
  const boardPath = join(dataDir, `flyers-wk${week}.json`)
  const previous = existsSync(boardPath) ? readJson(boardPath) : null
  const board = buildBoard(inputs, { now: new Date().toISOString(), previous })
  const errors = validateBoard(board)
  if (errors.length) {
    console.error(errors.slice(0, 12).join('\n'))
    process.exit(1)
  }
  if (writeIfChanged(boardPath, board)) {
    console.log(`wrote flyers-wk${week}.json (${board.rows.length} priced, state ${board.state})`)
    wrote = true
  }
  grades.weeks[String(week)] = gradeWeek(week, board)
}
const settled = Object.values(grades.weeks).flatMap(week => (week.summary?.all ? [] : []))
grades.updatedAt = new Date().toISOString()
grades.seasonToDate = {
  all: merge(grades, 'all'),
  top10: merge(grades, 'top10'),
  tierA: merge(grades, 'tierA'),
}
void settled
if (writeIfChanged(gradesPath, grades)) wrote = true
if (!wrote) console.log('flyers files had no material change')

function merge(doc, key) {
  const rows = Object.values(doc.weeks || {}).flatMap(week => week.rows || [])
  const tagged = rows.map(row => ({ ...row, score: row.score ?? 35, inTop10AtFreeze: key === 'top10' ? true : row.inTop10AtFreeze, tierGrade: key === 'tierA' ? 'A' : row.tierGrade }))
  if (key === 'all') return bucketRows(tagged).all
  if (key === 'top10') return bucketRows(tagged.filter(row => row.inTop10AtFreeze)).top10
  return bucketRows(tagged.filter(row => row.tierGrade === 'A')).tierA
}
