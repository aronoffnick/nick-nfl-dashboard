import board from './breakouts-board.json' with { type: 'json' }

function text(value) {
  return String(value ?? '').trim()
}

function completeBreakout(pick) {
  return Boolean(
    text(pick?.player) &&
    text(pick?.team) &&
    text(pick?.prop) &&
    text(pick?.bookOdds) &&
    text(pick?.book) &&
    text(pick?.note) &&
    Number.isFinite(Number(pick?.edgePct))
  )
}

function completeLongshot(prop) {
  return Boolean(
    text(prop?.tier) &&
    text(prop?.player) &&
    text(prop?.team) &&
    text(prop?.game) &&
    text(prop?.prop) &&
    text(prop?.odds) &&
    text(prop?.note) &&
    typeof prop?.posted === 'boolean' &&
    Number.isFinite(Number(prop?.modelPct)) &&
    (!prop.posted || text(prop?.book))
  )
}

function completeMilestoneRow(row) {
  return Boolean(
    text(row?.player) &&
    text(row?.team) &&
    text(row?.hit) &&
    text(row?.odds) &&
    Number.isFinite(Number(row?.modelPct))
  )
}

export function formatEdge(edgePct) {
  const value = Number(edgePct)
  if (!Number.isFinite(value)) return ''
  return `${value > 0 ? '+' : ''}${value.toFixed(1)}% EV`
}

export function formatModelPct(modelPct) {
  const value = Number(modelPct)
  if (!Number.isFinite(value)) return ''
  return `${value.toFixed(1)}%`
}

export function longshotOddsLabel(prop) {
  if (!prop) return ''
  if (prop.posted) return `${prop.odds} ${prop.book} (real)`
  return `${prop.odds} fair* (unposted)`
}

export function breakoutPicks(source = board) {
  const picks = Array.isArray(source?.picks) ? source.picks : []
  return picks.filter(completeBreakout)
}

export function longshotProps(source = board) {
  const props = Array.isArray(source?.longshots?.props) ? source.longshots.props : []
  return props.filter(completeLongshot)
}

export function longshotTierCounts(props = longshotProps()) {
  const counts = {}
  for (const prop of props) counts[prop.tier] = (counts[prop.tier] || 0) + 1
  return counts
}

export function milestoneBoards(source = board) {
  const boards = Array.isArray(source?.milestones?.boards) ? source.milestones.boards : []
  return boards.filter(item => text(item?.title)).map(item => ({
    id: item.id,
    title: item.title,
    rows: (Array.isArray(item.rows) ? item.rows : []).filter(completeMilestoneRow),
  }))
}

export function milestonesFootnote(source = board) {
  return text(source?.milestones?.footnote)
}

function keptRow(row, isOut) {
  return !isOut({ name: row?.player, team: row?.team, id: row?.id || row?.espnId || '' })
}

/** Same Out / IR / inactive check the parlay, touchdown, and scatter views use. */
export function hideUnavailable(board, isOut) {
  if (!board || typeof isOut !== 'function') return board
  const picks = (board.picks || []).filter(row => keptRow(row, isOut))
  const longshots = board.longshots && typeof board.longshots === 'object'
    ? { ...board.longshots, props: (board.longshots.props || []).filter(row => keptRow(row, isOut)) }
    : board.longshots
  const milestones = board.milestones && typeof board.milestones === 'object'
    ? {
      ...board.milestones,
      boards: (board.milestones.boards || []).map(item => (
        item && typeof item === 'object'
          ? { ...item, rows: (item.rows || []).filter(row => keptRow(row, isOut)) }
          : item
      )),
    }
    : board.milestones
  return { ...board, picks, longshots, milestones }
}

export { board as breakoutsBoard }
