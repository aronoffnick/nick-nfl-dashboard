import board from './breakouts-board.json' with { type: 'json' }

const REQUIRED = ['player', 'team', 'prop', 'bookOdds']

export function visibleBreakouts(source = board, expanded = false) {
  const picks = Array.isArray(source?.picks) ? source.picks : []
  const complete = picks.filter(pick => REQUIRED.every(key => String(pick?.[key] ?? '').trim()))
  return complete.slice(0, expanded ? 6 : 3)
}

export function breakoutsCanExpand(source = board) {
  const picks = Array.isArray(source?.picks) ? source.picks : []
  return picks.filter(pick => REQUIRED.every(key => String(pick?.[key] ?? '').trim())).length > 3
}

export { board as breakoutsBoard }
