import { readFileSync, writeFileSync } from 'node:fs'
import { mergePicks, samePicks, stablePicks } from '../api/picksCore.js'

const [, , currentPath, incomingPath, outPath] = process.argv
if (!currentPath || !incomingPath || !outPath) {
  console.error('usage: merge-data-sync-picks.mjs <data-sync-picks> <run-picks> <out>')
  process.exit(1)
}

function readPicks(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return { season: 2026, props: [], board: [], moneylines: [] }
  }
}

const current = readPicks(currentPath)
const merged = mergePicks(current, readPicks(incomingPath))
const payload = samePicks(current, merged) ? current : merged
writeFileSync(outPath, `${JSON.stringify(stablePicks(payload), null, 2)}\n`)
