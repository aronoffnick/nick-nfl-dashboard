import {useMemo,useState} from 'react'
import {valid,sampleRows,isSeasonWindow,weightedShare} from './model.js'
import {betSignalScore} from './Bets.jsx'
import {breakoutRating} from './breakout.js'
import {boardFor} from './gameBoard.js'
import {breakoutView,buildFlyerThemes,defenseAllowanceTable,rateAtLine} from './Flyers.jsx'
import {selectFlyerRows} from './flyersView.js'
import {findTdGame} from './tdRiskBoard.js'
import {lookupBoardGame} from '../boardFile.js'
import {fileForWeek,roleBookForWeek} from '../data/weekFiles.js'
import {roleDecision} from './roleEligibility.js'
import {decorateProjection} from '../availability.js'
import {NotableBreakouts,NotableFlyers,PilotFilters,PilotLegContext} from './RamsChiefsPilot.jsx'
import {flyerEntries,legMatchesPilotFilters,legView,pilotProfiles,profileForLeg,supportTone,touchdownScorers} from './ramsChiefsPilot.js'
import {buildGatedParlays,moneylineLeg} from './gatedParlay.js'
import GatedParlay from './GatedParlay.jsx'
import {decideScatterLine,scatterAbbrev,scatterProjection} from './scatterCheck.js'
import {labeledPrice} from './lineLabel.js'
import {boardGame,filePropCandidates,legHit,uniqueProps} from './parlayBoard.js'
import {applyOutToGame,availabilityTag,isOutPlayer,removedLabel} from './availability.js'
import {useAvailability} from './statusContext.js'
import AvailTag from '../AvailTag.jsx'
import FavoritePosition from './FavoritePosition.jsx'
import './parlays.css'

const fmt=(value,key)=>valid(value)?value.toFixed(key.toLowerCase().includes('td')?2:1):'—'
function boxValue(log,key){
  if(key!=='totalTD')return log[key]
  return valid(log.rushTD)&&valid(log.recTD)?log.rushTD+log.recTD:null
}
function projectionFor(player,key){
  if(key!=='totalTD')return player.stats[key]?.projection
  const rush=player.stats.rushTD?.projection,rec=player.stats.recTD?.projection
  return valid(rush)&&valid(rec)?rush+rec:null
}
function scoreLeg(theme,player,projection,observations,line,betsRaw,betsIndex,weightedRate){
  const playerHits=observations.filter(value=>value>=line).length
  const playerRate=weightedRate==null?playerHits/observations.length:weightedRate
  const projectionCoverage=Math.min(projection/line,1)
  const betsStrength=Math.min(betsRaw/8,1)*.45+Math.min(betsIndex/100,1)*.55
  const concentration=Math.round(100*(theme.rate*.4+betsStrength*.3+projectionCoverage*.15+playerRate*.15))
  return {playerHits,playerN:observations.length,playerRate,concentration}
}
function safeOverlapLeg(theme,player,window,scatterGames,awayAbbr,homeAbbr,halfLife){
  const betsRaw=betSignalScore(player,halfLife),betsIndex=breakoutRating(player)
  if(betsRaw<=0||betsIndex==null)return null
  const projection=projectionFor(player,theme.spec.key)
  const safeLine=theme.threshold
  if(!valid(projection)||projection<safeLine)return null
  const rows=sampleRows(player.logs,window)
  const observations=rows.map(log=>boxValue(log,theme.spec.key)).filter(valid)
  if(observations.length<3)return null
  if(!observations.some(value=>value>=safeLine))return null
  const rateAt=line=>weightedShare(rows,halfLife,log=>{const value=boxValue(log,theme.spec.key);return valid(value)?value>=line:null}).rate
  const scatter=scatterProjection(scatterGames,{awayAbbr,homeAbbr,playerName:player.name,statKey:theme.spec.key})
  const decision=decideScatterLine({line:safeLine,statKey:theme.spec.key,projection:scatter,liveProjection:projection})
  const label=`${player.name} · ${safeLine}+ ${theme.spec.title.toLowerCase()}`
  if(decision.action==='remove')return {removed:true,decision,label}
  const prior=scoreLeg(theme,player,projection,observations,safeLine,betsRaw,betsIndex,rateAt(safeLine))
  const priorDefense={hits:theme.hits,n:theme.n,rate:theme.rate}
  const rated={...theme,...rateAtLine(theme,decision.line)}
  const scored=scoreLeg(rated,player,projection,observations,decision.line,betsRaw,betsIndex,rateAt(decision.line))
  return {removed:false,decision,prior,priorDefense,leg:{id:`${theme.offense.id}:${player.id}:${theme.spec.key}`,player,theme:rated,safeLine,line:decision.line,projection,scatter,betsIndex,scatterMark:decision.mark,scatterFlag:decision.flag||null,prior,priorDefense,...scored}}
}
function teamSide(matchup,abbr){
  const key=scatterAbbrev(abbr)
  if(scatterAbbrev(matchup.away.abbr)===key)return matchup.away
  if(scatterAbbrev(matchup.home.abbr)===key)return matchup.home
  return {abbr,logo:null}
}
function lineLabel(leg){
  if(typeof leg.player==='string')return `${leg.side} ${leg.line}`
  return `${leg.line}+`
}
function PropRow({leg,matchup,gameLabel,scope,pilotProfile,pilotView}){
  const book=useAvailability()
  const file=typeof leg.player==='string'
  const name=file?leg.player:leg.player.name
  const pos=file?leg.pos:leg.player.position
  const abbr=file?leg.team:leg.theme.offense.abbr
  const team=teamSide(matchup,abbr)
  const prop=file?leg.market:leg.theme.spec.title
  const hit=legHit(leg)
  const pct=hit==null?null:Math.round(hit*100)
  const note=file?(leg.confidence?`hit chance · ${leg.confidence}`:'hit chance'):'overlap'
  const tag=availabilityTag({name,team:abbr,id:leg.espnId||leg.player?.id},book)
  const side=file?(leg.side||'Over'):'Over'
  const tone=supportTone(pilotView?.signal,side)||'neutral'
  return <li className={`parlay-leg-card is-${tone}${pilotProfile ? ' has-pilot-leg' : ''}`}>
    {team.logo?<img className="parlay-leg-logo" src={team.logo} alt=""/>:<span className="parlay-leg-logo parlay-leg-logo-fallback" aria-hidden="true">{abbr}</span>}
    <div className="parlay-leg-copy">
      <span className="parlay-team">{abbr} · {pos}</span>
      <strong>{name}<AvailTag tag={tag==='Q'?'Q':''}/></strong>
      <span className="parlay-leg-prop">{prop} · {lineLabel(leg)}</span>
      <span className="parlay-leg-game">{gameLabel}</span>
      {file?<small className="scatter-mark">{[leg.season,labeledPrice(leg),leg.flags].filter(Boolean).join(' · ')}</small>:<>
        <small className="scatter-mark">Safe defense {leg.theme.hits}/{leg.theme.n} ({Math.round(leg.theme.rate*100)}%) · {scope} {leg.playerHits}/{leg.playerN} ({Math.round(leg.playerRate*100)}% weighted) · projection {fmt(leg.projection,leg.theme.spec.key)}</small>
        {leg.scatterFlag?<em className="scatter-flag">{leg.scatterFlag}</em>:null}
      </>}
    </div>
    <div className="parlay-confidence" role="img" aria-label={pct==null?`No hit chance for ${name}`:`${pct}% ${note} for ${name}`}>
      <strong>{pct==null?'—':`${pct}%`}</strong>
      <span className="parlay-confidence-bar" aria-hidden="true"><span style={{width:`${Math.max(0,Math.min(100,pct??0))}%`}}/></span>
      <small>{note}</small>
    </div>
    {pilotProfile?<PilotLegContext profile={pilotProfile} view={pilotView} side={side}/>:null}
  </li>
}
export default function Parlays({data,matchup,roster,halfLife,window,includeBackups=false}){
  const book=useAvailability()
  const rawGame=useMemo(()=>boardGame(fileForWeek('parlays',data.week),matchup.away.abbr,matchup.home.abbr),[data.week,matchup.away.abbr,matchup.home.abbr])
  const filtered=useMemo(()=>applyOutToGame(rawGame,book),[rawGame,book])
  const game=filtered.game
  const themes=useMemo(()=>buildFlyerThemes(data,matchup,roster,halfLife,window,book,includeBackups),[data,matchup,roster,halfLife,window,book,includeBackups])
  const reviewed=useMemo(()=>themes
    .filter(theme=>theme.tier==='Safe')
    .flatMap(theme=>theme.candidates.map(player=>safeOverlapLeg(theme,player,window,fileForWeek('scatter',data.week).data?.games,matchup.away.abbr,matchup.home.abbr,halfLife)).filter(Boolean)),[themes,window,matchup.away.abbr,matchup.home.abbr,halfLife])
  const outPerson=item=>{
    const player=item.leg?.player
    return {name:player?.name||'', team:player?.team?.abbr||player?.offense?.abbr||item.leg?.theme?.offense?.abbr||'', id:player?.id}
  }
  const screened=useMemo(()=>reviewed.filter(item=>!isOutPlayer(outPerson(item),book)),[reviewed,book])
  const legs=useMemo(()=>screened.filter(item=>item.leg).map(item=>item.leg).sort((a,b)=>b.concentration-a.concentration||b.theme.rate-a.theme.rate),[screened])
  // One row per player + stat + line. The week file's prop pool when this game is in it; otherwise the live Safe-overlap legs.
  const candidates=useMemo(()=>game?filePropCandidates(game):uniqueProps(legs),[game,legs])
  const removedNote=removedLabel([...(game?filtered.removed:[]), ...themes.flatMap(theme=>theme.removed||[]), ...reviewed.filter(item=>isOutPlayer(outPerson(item),book)).map(item=>({name:outPerson(item).name}))])
  const gameLabel=`${matchup.away.abbr} at ${matchup.home.abbr}`
  const scope=isSeasonWindow(window)?'season':'recent'
  const profiles=useMemo(()=>{
    const roleBook=roleBookForWeek(data.week)
    const projected=boardFor(data,matchup,roster,halfLife,window).players.map(player=>decorateProjection(player,book))
    const players=projected
      .map(player=>({...player,gate:roleDecision(player,{book:roleBook,includeBackups,teammates:projected.filter(other=>other.team?.id===player.team?.id)})}))
      .filter(player=>player.availabilityState==='out'||player.gate?.eligible)
    return pilotProfiles(players,data.games)
  },[data,matchup,roster,halfLife,window,book,includeBackups])
  const flyerHits=useMemo(()=>{
    const viewed=themes.filter(theme=>theme.tier==='Breakout').map(theme=>({theme,view:breakoutView(theme,matchup)}))
    return flyerEntries(selectFlyerRows(viewed).shown)
  },[themes,matchup])
  const tdGame=useMemo(()=>findTdGame(fileForWeek('tdRisk',data.week).data,matchup.away.abbr,matchup.home.abbr),[data.week,matchup.away.abbr,matchup.home.abbr])
  const scorers=useMemo(()=>touchdownScorers(tdGame),[tdGame])
  const [legStatus,setLegStatus]=useState('all')
  const [legStat,setLegStat]=useState('all')
  const scatterGroups={
    pass:screened.filter(item=>item.decision.kind==='pass'),
    bump:screened.filter(item=>item.decision.kind==='bump'),
    changed:screened.filter(item=>item.decision.kind==='changed'),
    removed:screened.filter(item=>item.decision.kind==='removed'),
    skipped:screened.filter(item=>item.decision.kind==='skipped'),
    'no-data':screened.filter(item=>item.decision.kind==='no-data'),
  }
  const gated=useMemo(()=>{
    const roleBook=roleBookForWeek(data.week)
    const projected=boardFor(data,matchup,roster,halfLife,window).players.map(player=>decorateProjection(player,book))
    const eligible=projected.filter(player=>{
      if(player.availabilityState==='out'||player.unavailable||player.stale)return false
      return roleDecision(player,{book:roleBook,includeBackups,teammates:projected.filter(other=>other.team?.id===player.team?.id)}).eligible
    })
    const allowance=defenseAllowanceTable(data,matchup,roster,window)
    const allowanceFor=(player,position,spec,tier)=>{
      const defense=player.opponent?.abbr
      const name=tier==='upside'?'Breakout':'Safe'
      return allowance.get(`${defense}|${position}|${spec.key}|${name}`)||{defense,hits:0,n:0}
    }
    const board=lookupBoardGame(fileForWeek('board',data.week),matchup)
    const sampleLabel=isSeasonWindow(window)?'Season':`Last ${window}`
    return buildGatedParlays({
      players:eligible,
      allowanceFor,
      safeLegs:legs,
      moneyline:moneylineLeg(board,game),
      sampleLabel,
    })
  },[data,matchup,roster,halfLife,window,book,includeBackups,legs,game])
  const shownLegs=candidates.filter(leg=>legMatchesPilotFilters(profileForLeg(profiles,leg),leg,{status:legStatus,stat:legStat}))
  const emptyLegs=candidates.length
    ? 'No parlay legs match these filters.'
    : game
      ? 'No player props are in the week file for this game.'
      : `No individual legs currently satisfy the Bets signal, FLYERS Safe screen, Player Projection target, and ${scope} hit requirements.`
  return <><section className="parlays-section pilot-parlay-stack" aria-label="Parlays">
    <FavoritePosition data={data} matchup={matchup} roster={roster} halfLife={halfLife} lookback={window}/>
    <p className="prop-help">The bet generator is kept in the app and is not mounted on the matchups page.</p>
    <GatedParlay cards={gated} seasonYear={data.year} tdGame={tdGame}/>
    <NotableBreakouts profiles={profiles}/>
    <NotableFlyers flyers={flyerHits} profiles={profiles} scorers={scorers}/>
    <details className="gated-more">
    <summary>See all individual prop legs and checks</summary>
    <section className="pilot-board" aria-label="Core parlay legs">
      <div className="pilot-head">
        <div>
          <span className="pilot-pill">Pilot</span>
          <h3>Core Parlay Legs</h3>
          <p>A flag is green when the recent trend supports the leg as written, amber when it works against that side, and grey when it is neutral. An Under with a downward role shift is green. The filters below narrow these legs. {game?`Week ${data.week} matchup model lines${game.snapshot?.props_asof?` · snapshot ${game.snapshot.props_asof}`:''}.`:'Bets signals + FLYERS Safe history.'}</p>
        </div>
      </div>
      <PilotFilters status={legStatus} stat={legStat} onStatus={setLegStatus} onStat={setLegStat} shown={shownLegs.length} total={candidates.length} noun="parlay legs"/>
      {!game&&<p className="prop-warning">No saved odds snapshot for this game yet, so the list uses the live Safe-overlap legs, ranked by overlap score.</p>}
      {shownLegs.length?<ol className="parlay-leg-list">{shownLegs.map(leg=>{
        const profile=profileForLeg(profiles,leg)
        return <PropRow key={leg.id} leg={leg} matchup={matchup} gameLabel={gameLabel} scope={scope} pilotProfile={profile} pilotView={legView(profile,leg)}/>
      })}</ol>:<p className="pilot-empty">{emptyLegs}</p>}
      <small className="parlay-disclaimer">Suggested milestones only · confirm player status, line availability, and odds with your sportsbook</small>
    </section>
    </details>
    <details className="scatter-check">
      <summary className="prop-section-title"><span><h3>Scatter cross-check</h3><span>Week {data.week} projection vs the Safe line</span></span><span className="scatter-chevron" aria-hidden="true"/></summary>
      {[['pass','Passed'],['bump','Bumped'],['changed','Lowered'],['removed','Removed'],['skipped','Skipped'],['no-data','No scatter data']].map(([kind,title])=><div key={kind}><h4>{title}</h4>{scatterGroups[kind].length?<ul>{scatterGroups[kind].map(item=><li key={item.leg?.id||item.label}>{item.leg?`${item.leg.player.name} · ${item.leg.line}+ ${item.leg.theme.spec.title.toLowerCase()}`:item.label} — {item.decision.mark}{item.leg?` · player ${item.prior.playerHits}/${item.prior.playerN} -> ${item.leg.playerHits}/${item.leg.playerN} · defense ${item.priorDefense.hits}/${item.priorDefense.n} -> ${item.leg.theme.hits}/${item.leg.theme.n} · ${item.leg.concentration}/100`:''}</li>)}</ul>:<p>None</p>}</div>)}
    </details>
    {game&&!!game.dropped?.length&&<details className="scatter-check"><summary className="prop-section-title"><span><h3>Legs left out</h3><span>Same-player conflicts, missing prices and line rules</span></span><span className="scatter-chevron" aria-hidden="true"/></summary><ul>{game.dropped.map(item=><li key={`${item.label ?? item.player}-${item.reason}`}>{item.label ?? item.player} — {item.reason}</li>)}</ul></details>}
    {removedNote&&<p className="removed-out">{removedNote}</p>}
    <details className="prop-method"><summary>Parlay rules and limitations</summary><p>When a week file is saved, this list is every player prop in that file. Each player, stat, and line appears once, ordered by the model hit chance already stored on the leg. That chance is the player’s games on this side of the line, shrunk toward one half. The pilot adds the breakout band and signal beside those legs and does not change which legs qualify. When no file is saved, FLYERS Safe results are only a position, stat, and opponent-history screen. FLYERS Breakout candidates do not enter the leg calculation. The model does not fetch live sportsbook prices or estimate expected value.</p></details>
  </section>
  </>
}
