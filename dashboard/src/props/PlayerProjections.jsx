import { useMemo, useState } from 'react'
import { valid, sampleRows, isSeasonWindow } from './model.js'
import { boardFor } from './gameBoard.js'
import { breakoutRating, ratingLevel } from './breakout.js'
import { roleDecision } from './roleEligibility.js'
import { roleBookForWeek } from '../data/weekFiles.js'
import { decorateProjection } from '../availability.js'
import { useAvailability } from './statusContext.js'
import PilotBoard from './RamsChiefsPilot.jsx'

const format=(n,key='')=>valid(n)?n.toFixed(key.endsWith('TD')?2:1):'—'
const date=d=>new Date(d).toLocaleDateString('en-US',{timeZone:'America/New_York',month:'short',day:'numeric'})
export const projectionGroups={Passing:['passYds'],Rushing:['rushYds'],Receiving:['rec','recYds']}
const fields=[
  ['rec','Receptions'],
  ['recYds','Receiving yards'],
  ['rushYds','Rush yards'],
  ['passYds','Pass yards'],
]
const fieldCategory={rec:['Receiving'],recYds:['Receiving'],rushYds:['Rushing'],passYds:['Passing']}
const fieldLabel=Object.fromEntries(fields)
function categoryAllows(key,categories){return fieldCategory[key].some(category=>categories.includes(category))}
function logValue(log,key){
  if(key!=='totalTD')return log[key]
  return valid(log.rushTD)&&valid(log.recTD)?log.rushTD+log.recTD:null
}
function projectedValue(player,key){
  if(key!=='totalTD')return player.stats[key]?.projection
  const rush=player.stats.rushTD?.projection,rec=player.stats.recTD?.projection
  return valid(rush)&&valid(rec)?rush+rec:null
}
const roleStats={
  QB:['passYds','rushYds'],
  RB:['rushYds','rec','recYds'],
  FB:['rushYds','rec','recYds'],
  WR:['rec','recYds'],
  TE:['rec','recYds'],
}
function slotsFor(player,categories){
  return (roleStats[player.position]||[]).filter(key=>categoryAllows(key,categories))
}
function listedPosition(player){return player.position==='FB'?'RB':player.position}
function betterPlayer(next,prev){
  const aligned=player=>String(player.teamId)===String(player.team?.id)
  if(aligned(next)!==aligned(prev))return aligned(next)?next:prev
  return (next.logs?.length||0)>=(prev.logs?.length||0)?next:prev
}
function dedupePlayers(list){
  const byId=new Map()
  for(const player of list){
    const prev=byId.get(player.id)
    byId.set(player.id,prev?betterPlayer(player,prev):player)
  }
  const byName=new Map()
  for(const player of byId.values()){
    const key=`${player.team?.id}:${player.name.trim().toLowerCase()}`
    const prev=byName.get(key)
    byName.set(key,prev?betterPlayer(player,prev):player)
  }
  return [...byName.values()]
}
const breakoutBuckets=[['all','All'],['low','Low'],['moderate','Moderate'],['high','High']]
export default function PlayerProjections({matchup,saveProp,data,teams,roster,halfLife,window,positions,categories,includeBackups=false}){
  const book=useAvailability()
  const [chosen,setChosen]=useState(''),[line,setLine]=useState(''),[lineMetric,setLineMetric]=useState(''),[trackMessage,setTrackMessage]=useState(''),[sortKey,setSortKey]=useState('recYds'),[ascending,setAscending]=useState(false),[roleOnly,setRoleOnly]=useState(true),[breakoutFilter,setBreakoutFilter]=useState('all')
  const sortableKeys=fields.map(([key])=>key).filter(key=>categoryAllows(key,categories))
  const activeSortKey=sortableKeys.includes(sortKey)?sortKey:sortableKeys[0]||'recYds'
  const players=useMemo(()=>{
    const projected=dedupePlayers(boardFor(data,matchup,roster,halfLife,window).players.filter(player=>teams.some(({team})=>team.id===player.team.id)))
      .filter(player=>positions.includes(listedPosition(player))&&slotsFor(player,categories).length)
      .map(player=>decorateProjection(player,book))
    const roleBook=roleBookForWeek(data.week)
    return projected.map(player=>({...player,week:data.week,gate:roleDecision(player,{book:roleBook,includeBackups,teammates:projected.filter(other=>other.team?.id===player.team?.id)}),breakoutScore:breakoutRating(player)}))
      .sort((a,b)=>{const av=projectedValue(a,activeSortKey),bv=projectedValue(b,activeSortKey);if(!valid(av))return valid(bv)?1:a.name.localeCompare(b.name);if(!valid(bv))return -1;return (av-bv)*(ascending?1:-1)||a.name.localeCompare(b.name)})
  },[teams,data,matchup,roster,halfLife,window,positions,categories,activeSortKey,ascending,book,includeBackups])
  const hiddenCount=players.filter(player=>player.availabilityState!=='out'&&!player.gate.eligible).length
  const roleVisible=roleOnly?players.filter(player=>player.availabilityState==='out'||player.gate.eligible):players
  const outPlayers=roleVisible.filter(player=>player.availabilityState==='out')
  const activePlayers=roleVisible.filter(player=>player.availabilityState!=='out')
  const visible=breakoutFilter==='all'?activePlayers:activePlayers.filter(player=>ratingLevel(player.breakoutScore)===breakoutFilter)
  const breakoutHidden=activePlayers.length-visible.length
  const selected=visible.find(player=>`${player.team.id}:${player.id}`===chosen)
  const selectedMetrics=selected?slotsFor(selected,categories).filter(Boolean):[]
  const validLine=line.trim()!==''&&Number.isFinite(Number(line))&&Number(line)>=0
  const selectedStat=selected&&lineMetric?projectedValue(selected,lineMetric):null
  const sample=sampleRows(selected?.logs,window).map(log=>logValue(log,lineMetric)).filter(valid)
  const over=validLine?sample.filter(value=>value>Number(line)).length:0
  const pushes=validLine?sample.filter(value=>value===Number(line)).length:0
  function choosePlayer(player,key){setChosen(`${player.team.id}:${player.id}`);setLineMetric(key||slotsFor(player,categories).find(Boolean)||'');setLine('');setTrackMessage('')}
  return <section><div className="prop-section-title"><h3>Player projections · both teams</h3><span>One row per player · {ascending?'lowest':'highest'} selected stat first</span></div>
    <div className="projection-sort"><label>Order by <select value={activeSortKey} onChange={event=>setSortKey(event.target.value)}>{sortableKeys.map(key=><option key={key} value={key}>{fieldLabel[key]}</option>)}</select></label><button className="prop-action" onClick={()=>setAscending(value=>!value)}>{ascending?'Lowest first':'Highest first'}</button><label className="projection-role-toggle"><input type="checkbox" checked={roleOnly} onChange={event=>setRoleOnly(event.target.checked)}/> Role players only</label>{roleOnly?<span className="projection-hidden-count">{hiddenCount} non-role player{hiddenCount===1?'':'s'} hidden</span>:null}<div className="projection-window" aria-label="Breakout index filter"><strong>Breakout index</strong>{breakoutBuckets.map(([id,name])=><button key={id} type="button" aria-pressed={breakoutFilter===id} onClick={()=>setBreakoutFilter(id)}>{name}</button>)}</div>{breakoutFilter!=='all'?<span className="projection-hidden-count">{breakoutHidden} outside {breakoutFilter} hidden</span>:null}</div>
    {outPlayers.length?<details className="projection-out"><summary>{outPlayers.length} OUT {outPlayers.length===1?'player':'players'} (0 yd)</summary><ul>{outPlayers.map(player=><li key={`${player.team.id}:${player.id}`}>{player.name} · {listedPosition(player)} · {player.team?.abbr||''} · 0 yd</li>)}</ul></details>:null}
    {visible.length?<PilotBoard players={visible} games={data.games} week={data.week} throughWeek={data.throughWeek} mode="yards" onOpen={choosePlayer}/>:<p className="prop-warning">No players match the selected team, position, stat, and breakout filters.</p>}
    {selected&&<div className="prop-comparison"><h3>{selected.name} · {fieldLabel[lineMetric]||'Game log'}</h3>
      <label>Your prop line <input type="number" min="0" step="0.5" placeholder="Enter a line, e.g. 64.5" value={line} onChange={event=>setLine(event.target.value)}/></label>
      {validLine&&!selected.unavailable&&valid(selectedStat)&&selectedStat!==Number(line)&&!matchup.started&&<button onClick={()=>{
        if(Date.now()>=Date.parse(matchup.date))return setTrackMessage('Kickoff has passed.')
        const pick=selectedStat>Number(line)?'Over':'Under'
        try{saveProp(`${matchup.id}:${selected.id}:${lineMetric}`,{week:`${data.year} Week ${data.week}`,weekNumber:data.week,season:data.year,date:matchup.date,player:selected.name,position:selected.position,team:selected.team.abbr,teamName:selected.team.name,metric:fieldLabel[lineMetric],stat:lineMetric,line:Number(line),pick,result:'Pending'});setTrackMessage(`Saved ${selected.name} ${pick.toLowerCase()} ${line}.`)}catch{setTrackMessage('This browser could not save the prop.')}
      }}>Track model pick</button>}
      {trackMessage&&<p role="status">{trackMessage}</p>}
      {validLine&&<p>{valid(selectedStat)?<>Projection <b>{format(selectedStat,lineMetric)}</b> · difference from line <b>{format(selectedStat-Number(line),lineMetric)}</b> · </>:null}Over this line in <b>{over}/{sample.length}</b> {isSeasonWindow(window)?'season':'recent'} appearances{pushes?` (${pushes} pushes)`:''}. Historical frequency is not a probability.</p>}
      <div className="table-wrap"><table><thead><tr><th>Date</th><th>Opponent</th>{selectedMetrics.map(key=><th key={key}>{fieldLabel[key]}</th>)}</tr></thead><tbody>{[...selected.logs].reverse().map(log=><tr key={log.gameId}><td>{date(log.date)}</td><td>{log.opponent}</td>{selectedMetrics.map(key=><td key={key}>{format(logValue(log,key),key)}</td>)}</tr>)}</tbody></table></div>
    </div>}
  </section>
}
