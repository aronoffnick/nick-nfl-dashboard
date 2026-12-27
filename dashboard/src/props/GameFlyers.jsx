import { useEffect, useMemo, useState } from 'react'
import { fileForWeek, subscribeWeekFiles } from '../data/weekFiles.js'
import Flyers from './Flyers.jsx'
import { marketLabel } from './flyersWeeklyConfig.js'
import { rowsForMatchup } from './flyersWeekly.js'
import { keepFlyerRow } from './weekFlyers.js'
import { useAvailability } from './statusContext.js'
import './weeklyFlyers.css'

export const RANKING_PENDING = 'ranking appears once props are priced'

function odds(price) {
  const number = Number(price)
  if (!Number.isFinite(number) || number === 0) return ''
  return number > 0 ? `+${number}` : String(number)
}

export default function GameFlyers({ data, matchup, roster, halfLife, lookbackWindow, includeBackups }) {
  const book = useAvailability()
  const [tick, setTick] = useState(0)
  useEffect(() => subscribeWeekFiles(() => setTick(value => value + 1)), [])
  const file = useMemo(() => {
    void tick
    return fileForWeek('flyers', data?.week)
  }, [tick, data?.week])
  const ranked = useMemo(
    () => rowsForMatchup(file.data?.rows || [], matchup?.away?.abbr, matchup?.home?.abbr)
      .filter(row => keepFlyerRow(row, book)),
    [file, matchup, book],
  )
  return <div className="game-flyers" aria-label="Game Flyers">
    {ranked.length ? <section className="game-flyers-rank" aria-label="This game's weekly ranking">
      <h3>This game</h3>
      <ol>{ranked.map(row => <li key={row.id}><strong>{row.name}</strong> {row.team} · {marketLabel(row.market, row.threshold)}{odds(row.price) ? ` · ${odds(row.price)}` : ''}{row.book && row.book !== 'Model' ? ` ${row.book}` : ''}</li>)}</ol>
    </section> : <p className="weekly-empty game-flyers-pending">{RANKING_PENDING}</p>}
    <Flyers data={data} matchup={matchup} roster={roster} halfLife={halfLife} lookbackWindow={lookbackWindow} includeBackups={includeBackups} />
  </div>
}
