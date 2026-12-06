import { appendFileSync } from 'node:fs'
import { refreshPlan } from '../dashboard/api/refreshCron.js'

const plan = refreshPlan(new Date())
const lines = plan
  ? [`skip=false`, `mode=${plan.mode}`, `season=${plan.season}`, `week=${plan.week || ''}`]
  : ['skip=true', 'mode=', 'season=2026', 'week=']
appendFileSync(process.env.GITHUB_OUTPUT, lines.join('\n') + '\n')
