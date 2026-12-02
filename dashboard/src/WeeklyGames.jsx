import { useMemo } from 'react'
import { resolveWeeklyFavorites } from './data/weeklyFavoritesBoard.js'

function logoFor(matchups, pill) {
  if (pill.logo) return pill.logo
  const game = (matchups || []).find(item => String(item.id) === String(pill.gameId))
  const sides = [game?.away, game?.home].filter(side => side && typeof side === 'object')
  return sides.find(side => side.abbr === pill.abbr)?.logo || ''
}

export default function WeeklyGames({ matchups, onOpen }) {
  const resolved = useMemo(() => resolveWeeklyFavorites(matchups), [matchups])
  return <div className="weekly-favorites">
    <div className="weekly-favorites-head">
      <h2>Weekly Favorites</h2>
      <p className="weekly-favorites-source">{resolved.sourceLabel}</p>
      {!resolved.fallback && resolved.snapshotEt ? <p className="weekly-favorites-asof">{resolved.snapshotEt}</p> : null}
    </div>
    {resolved.pills.length ? <div className="model-picks-row" role="region" aria-label={resolved.fallback ? 'Model favorites and possible upsets' : 'Weekly favorites'}>
      {resolved.pills.map(pill => {
        const logo = logoFor(matchups, pill)
        return <button key={pill.gameId} type="button" className={pill.upset ? 'model-pick model-pick-upset' : 'model-pick'} onClick={() => onOpen(pill.gameId)} title={pill.rationale || undefined}>
          {logo ? <img src={logo} alt="" onError={event => event.currentTarget.remove()} /> : null}
          <span className="pick-card-copy">
            <span className="pick-card-title">
              <span className="pick-card-name">{pill.label}</span>
              {pill.upset ? <span className="pick-card-tag">(upset)</span> : null}
            </span>
            {!resolved.fallback && (pill.matchup || pill.kickoff) ? <span className="pick-card-sub">{[pill.matchup, pill.kickoff].filter(Boolean).join(' · ')}</span> : null}
          </span>
        </button>
      })}
    </div> : <p className="weekly-favorites-empty">No favorites this week.</p>}
  </div>
}
