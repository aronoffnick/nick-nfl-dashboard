import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mergePicks, samePicks, stablePicks } from '../api/picksCore.js'

const [, , currentPath, incomingPath, outPath] = process.argv
if (!currentPath || !incomingPath || !outPath) {
  console.error('usage: merge-data-sync-picks.mjs <data-sync-picks> <run-picks> <out>')
  process.exit(1)
}

function readPicks(path, { required = false } = {}) {
  if (!existsSync(path)) {
    if (required) {
      console.error(`Picks file is missing: ${path}`)
      process.exit(1)
    }
    return { season: 2026, props: [], board: [], moneylines: [] }
  }
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    console.error(`Picks file could not be parsed: ${path} (${error.message})`)
    process.exit(1)
  }
}

const current = readPicks(currentPath)
const merged = mergePicks(current, readPicks(incomingPath, { required: true }))
const payload = samePicks(current, merged) ? current : merged
writeFileSync(outPath, `${JSON.stringify(stablePicks(payload), null, 2)}\n`)
