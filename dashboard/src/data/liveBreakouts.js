import { bundledHistory } from './historyFile.js'
import { fileForWeek, roleBookForWeek, weeksOnDisk } from './weekFiles.js'
import { bookFrom } from '../props/roleEligibility.js'
import { projectCrossPollination } from '../props/projectCrossPollination.js'
import board from './breakouts-board.json' with { type: 'json' }
import rb12 from '../props/rb-starters-week12.json' with { type: 'json' }
import usage12 from '../props/rb-usage-week12.json' with { type: 'json' }
import wr12 from '../props/wr-starters-week12.json' with { type: 'json' }
import rb13 from '../props/rb-starters-week13.json' with { type: 'json' }
import usage13 from '../props/rb-usage-week13.json' with { type: 'json' }
import wr13 from '../props/wr-starters-week13.json' with { type: 'json' }

const breakoutBook = bookFrom(rb12, usage12, wr12, { matched: true, week: 12 })
const week13Book = bookFrom(rb13, usage13, wr13, { matched: true, week: 13 })

let cached = null

export function liveBreakouts() {
  if (cached) return cached
  const history = bundledHistory(2026)
  const scatterReady = !weeksOnDisk('scatter').includes(13) || fileForWeek('scatter', 13).matched
  if (!history || !scatterReady) {
    return projectCrossPollination(board, {
      history: null,
      breakoutBook,
      week13Book,
      rbRows: rb13,
      wrRows: wr13,
      scatter: fileForWeek('scatter', 13).data,
      tdRisk: fileForWeek('tdRisk', 13).data,
      coverage: fileForWeek('coverage', 13).data,
      tdCoverage: fileForWeek('tdCoverage', 13).data,
      parlays: fileForWeek('parlays', 13).data,
    })
  }
  const week13 = roleBookForWeek(13)
  cached = projectCrossPollination(board, {
    history,
    breakoutBook,
    week13Book: week13.matched ? week13 : week13Book,
    rbRows: rb13,
    wrRows: wr13,
    scatter: fileForWeek('scatter', 13).data,
    tdRisk: fileForWeek('tdRisk', 13).data,
    coverage: fileForWeek('coverage', 13).data,
    tdCoverage: fileForWeek('tdCoverage', 13).data,
    parlays: fileForWeek('parlays', 13).data,
  })
  return cached
}
