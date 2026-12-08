import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { alignPicksDocument } from '../src/pickAlignment.js'

const dataDir = join(dirname(fileURLToPath(import.meta.url)), '../src/data')
const path = join(dataDir, 'picks-2026.json')
const picks = JSON.parse(readFileSync(path, 'utf8'))
const { picks: aligned, changed } = alignPicksDocument(picks, dataDir)
if (!changed) {
  console.log('Pick teams already match their margins.')
  process.exit(0)
}
writeFileSync(path, `${JSON.stringify(aligned, null, 2)}\n`)
const board = (aligned.board || []).find(row => row.id === '401873107')
const money = (aligned.moneylines || []).find(row => row.id === '401873107')
console.log(`Aligned pick teams with the signed margin. HOU @ PIT tracker ${board?.winnerAbbr} by ${board?.margin} ${board?.result}; moneyline ${money?.team} by ${money?.margin} ${money?.result}.`)
