// Pre-kickoff picks for board-wkN.json. The dashboard model is the only copy.
import { readFileSync } from 'node:fs'
import { preKickoffBoard } from '../dashboard/src/boardModel.js'

const request = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const history = JSON.parse(readFileSync(request.historyPath, 'utf8'))
const teams = {}
const byAbbr = {}
for (const game of history.games || []) {
  for (const side of [game.away, game.home]) {
    if (!side?.id) continue
    const team = { id: String(side.id), abbr: side.abbr, name: side.name, logo: side.logo }
    teams[team.id] = team
    if (team.abbr) byAbbr[team.abbr] = team
  }
}
// Week is applied later in Python from qb-starters.json. Passing it here would
// scale points only by the pass share inside the blended team model, which left
// NO +0.5 with Shough out, PIT +1 with Rudolph, and BUF +4.5 with DeVito.
const data = { year: request.season, week: null, teams, games: history.games || [] }
const picks = (request.games || []).map(game => {
  const away = byAbbr[game.away]
  const home = byAbbr[game.home]
  if (!away || !home) {
    return { id: String(game.id), pick: null, error: `missing ${game.away} or ${game.home} in history` }
  }
  return {
    id: String(game.id),
    awayId: away.id,
    homeId: home.id,
    pick: preKickoffBoard(data, {
      id: String(game.id),
      date: game.kickoff,
      away: away.id,
      home: home.id,
      neutral: Boolean(game.neutral),
    }),
  }
})
process.stdout.write(`${JSON.stringify({ picks })}\n`)
