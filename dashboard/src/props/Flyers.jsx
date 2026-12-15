import {useMemo,useState} from 'react'
import {historyFor,sides,positionOf,valid,weighted,sampleRows,isSeasonWindow} from './model.js'
import {THRESHOLDS,boardFor} from './gameBoard.js'
import {depthLabel,rbStarter} from './roleData.js'
import {findRb,roleDecision} from './roleEligibility.js'
import {fileForWeek,roleBookForWeek} from '../data/weekFiles.js'
import {raisedBreakoutLine,scatterProjection} from './scatterCheck.js'
import {FLYER_MIN_HIT_RATE,MIN_SIMILARITY,flyersEmptyNote,qualifyClosest,selectFlyerRows} from './flyersView.js'
import {decorateProjection,playerIsOut,removedLabel} from '../availability.js'
import {useAvailability} from './statusContext.js'
import AvailTag from '../AvailTag.jsx'
import ColorLegend from './ColorLegend.jsx'
import './flyers.css'

export {FLYER_MIN_HIT_RATE,MIN_SIMILARITY}

const wrLookupFor=week=>{
  const file=fileForWeek('wr',week)
  return file.matched?new Map(file.data.map(row=>[row.name.trim().toLowerCase(),row])):new Map()
}
const fmt=n=>Number.isInteger(n)?String(n):Number(n).toFixed(1)
const roleName=p=>p==='RB'?'RB/FB':p
function posMatch(player,pos,roster){const actual=positionOf(player,roster);return actual===pos||(pos==='RB'&&actual==='FB')}
function boxValue(player,key){return key==='totalTD'?(valid(player.rushTD)&&valid(player.recTD)?player.rushTD+player.recTD:null):player[key]}
function gameEligible(side,spec){return !!side.playerBox&&spec.group.every(group=>side.playerBox.available.includes(group))}
function mean(values){const validValues=values.filter(valid);return validValues.length?validValues.reduce((a,b)=>a+b,0)/validValues.length:null}
function recentDefenseGames(data,defense,lookbackWindow,matchup){return sampleRows(historyFor(data,defense.id).filter(g=>new Date(g.date)<new Date(matchup.date)),lookbackWindow)}
function rateForTheme(games,defense,pos,spec,threshold,roster){
  const outcomes=[]
  for(const game of games){
    const [defSide,offSide]=sides(game,defense.id)
    if(!gameEligible(offSide,spec))continue
    const players=offSide.playerBox.players.filter(p=>posMatch(p,pos,roster)&&valid(boxValue(p,spec.key)))
    if(!players.length)continue
    const highest=Math.max(...players.map(p=>boxValue(p,spec.key)))
    const crossed=highest>=threshold
    const crossingPlayers=crossed?players.filter(p=>boxValue(p,spec.key)>=threshold):[]
    outcomes.push({game,highest,crossed,crossingPlayers,opponent:offSide})
  }
  const hits=outcomes.filter(row=>row.crossed)
  const players=hits.flatMap(row=>row.crossingPlayers.map(p=>({player:p,game:row.game,opponent:row.opponent,usage:p[spec.usage]}))).filter(row=>valid(row.usage))
  return {hits: hits.length,n:outcomes.length,rate:outcomes.length?hits.length/outcomes.length:null,hitPlayers:players,gameHighs:outcomes.map(row=>row.highest)}
}
export function rateAtLine(theme,line){
  const highs=theme.gameHighs
  if(!highs?.length)return {hits:theme.hits,n:theme.n,rate:theme.rate}
  const hits=highs.filter(value=>value>=line).length
  return {hits,n:highs.length,rate:hits/highs.length}
}
function wrRoleSimilarity(a,b){
  if(!a||!b)return null
  let score=0,weight=0
  if(a.rank&&b.rank){score+=Math.max(0,1-Math.abs(Number(a.rank.replace(/\D/g,''))-Number(b.rank.replace(/\D/g,'')))/2)*.55;weight+=.55}
  score+=(a.slot===b.slot?1:0)*.25;weight+=.25
  if(a.alignment&&b.alignment){score+=(a.alignment===b.alignment?1:0)*.12;weight+=.12}
  if(a.side&&b.side){score+=(a.side===b.side?1:0)*.08;weight+=.08}
  return weight?score/weight:null
}
// RB matching uses the Week 12 RB starters sheet: depth label (RB1/RB2/RB3), primary role, goal-line/red-zone role.
const GL_ORDER={primary:3,shared:2,occasional:1,none:0}
function rbRoleSimilarity(a,b){
  if(!a||!b)return null
  let score=0,weight=0
  const d=x=>/^RB\d/.test(x||'')?Number(x.replace(/\D/g,'')):null
  if(d(a.depth)!=null&&d(b.depth)!=null){score+=Math.max(0,1-Math.abs(d(a.depth)-d(b.depth))/2)*.45;weight+=.45}
  if(a.primary&&b.primary){score+=(a.primary===b.primary?1:0)*.30;weight+=.30}
  if(a.glRole in GL_ORDER&&b.glRole in GL_ORDER){score+=Math.max(0,1-Math.abs(GL_ORDER[a.glRole]-GL_ORDER[b.glRole])/3)*.25;weight+=.25}
  return weight?score/weight:null
}
const rbEvidence=r=>[r.primary, r.glRole!=='none'?r.glLabel:''].filter(Boolean).join(' · ')
export function closestPlayer(candidates,theme,pos,week){
  if(!candidates.length)return null
  const referenceUsage=mean(theme.hitPlayers.map(row=>row.usage))
  const wrLookup=wrLookupFor(week)
  const book=roleBookForWeek(week)
  const referenceWrRoles=pos==='WR'?theme.hitPlayers.map(row=>wrLookup.get(row.player.name.trim().toLowerCase())).filter(Boolean):[]
  const referenceRbRoles=pos==='RB'?theme.hitPlayers.map(row=>rbStarter(row.player.name,week)).filter(Boolean):[]
  const ranked=candidates.map(player=>{
    const usage=weighted(player.logs,theme.spec.usage,3)
    const usageScore=valid(referenceUsage)&&referenceUsage>0&&valid(usage)?Math.max(0,1-Math.abs(usage-referenceUsage)/referenceUsage):valid(usage)?Math.min(usage/10,1):0
    let roleScore=null,matchedRole=null
    if(pos==='WR'){
      const playerRole=wrLookup.get(player.name.trim().toLowerCase())
      const roleMatches=referenceWrRoles.map(role=>wrRoleSimilarity(playerRole,role)).filter(valid)
      if(roleMatches.length){roleScore=Math.max(...roleMatches);matchedRole=playerRole}
    }
    if(pos==='RB'){
      const playerRole=rbStarter(player.name,week)
      const roleMatches=referenceRbRoles.map(role=>rbRoleSimilarity(playerRole,role)).filter(valid)
      if(roleMatches.length){roleScore=Math.max(...roleMatches);matchedRole=playerRole}
    }
    const similarity=roleScore==null?usageScore:usageScore*.65+roleScore*.35
    const sheet=pos==='RB'?findRb(player.name,book):null
    return {...player,similarity,usage,role:matchedRole,carryShare:sheet?.seasonCarryShare??null}
  }).sort((a,b)=>b.similarity-a.similarity||(theme.spec.key==='rushYds'?(b.carryShare??-1)-(a.carryShare??-1):0)||(b.breakoutScore??-1)-(a.breakoutScore??-1))
  return qualifyClosest(ranked[0])
}
export function matchEvidence(theme,closest){
  const pos=theme.position
  if(pos==='RB'&&closest.role)return rbEvidence(closest.role)
  if(pos==='WR'&&closest.role){
    const place=[closest.role.alignment, closest.role.side].filter(Boolean).join('/')
    return [closest.role.slot?'slot':'', place].filter(Boolean).join(' · ')
  }
  return `Recent ${theme.spec.usage==='passAtt'?'pass attempts':theme.spec.usage} role`
}
export function breakoutView(theme,matchup){
  const book=roleBookForWeek(theme.week)
  const closest=closestPlayer(theme.candidates,theme,theme.position,theme.week)
  const decision=closest?roleDecision({...closest,position:theme.position,team:{name:theme.offense.name}},{statKey:theme.spec.key,book,includeBackups:!!theme.includeBackups,teammates:theme.position==='WR'?theme.teammates:undefined}):null
  let line=theme.threshold,hits=theme.hits,n=theme.n,rate=theme.rate,note=null
  if(theme.tier==='Breakout'&&(theme.position==='RB'||theme.position==='WR')&&closest){
    const scatter=scatterProjection(fileForWeek('scatter',theme.week).data?.games,{awayAbbr:matchup.away.abbr,homeAbbr:matchup.home.abbr,playerName:closest.name,statKey:theme.spec.key})
    const raised=raisedBreakoutLine(theme.threshold,scatter)
    note=raised.note
    if(raised.raised){
      const rated=rateAtLine(theme,raised.line)
      line=raised.line;hits=rated.hits;n=rated.n;rate=rated.rate
    }
  }
  return {closest,decision,line,hits,n,rate,note}
}
function FlyerTheme({theme,index,lookbackWindow,view}){
  const pos=theme.position
  const closest=view.closest
  const chip=closest?depthLabel({name:closest.name,position:pos==='RB'?'RB':pos},theme.week)||roleName(pos):''
  const evidence=closest?matchEvidence(theme,closest):''
  return <article className={`flyer-theme flyer-${theme.tier.toLowerCase()} flyer-player-prop`}>
    <div className="flyer-rank">#{index+1}</div>
    <div className="flyer-player-side">
      <div className="flyer-theme-top"><span className="flyer-tier">{theme.tier}</span></div>
      {closest?<>
        <h4>{closest.name}{(closest.availabilityTag==='Q'||/^Questionable/i.test(view.decision?.flag||''))?<AvailTag tag="Q"/>:null}{view.decision?.flag?<em className="role-flag">{view.decision.flag}</em>:null}{view.decision?.note?<em className="role-note">{view.decision.note}</em>:null}</h4>
        <span className="flyer-player-meta">{closest.team?.abbr||theme.offense.abbr}</span>
        <span className="flyer-pos-slot">{chip?<span className="flyer-position">{chip}</span>:null}</span>
        <small title={evidence}>Closest role match · {Math.round(closest.similarity*100)}% similarity{evidence?` · ${evidence}`:''}</small>
      </>:<p className="flyers-no-player">No current active player with a recent role was identified for this position.</p>}
    </div>
    <div className="flyer-prop-side">
      <h4>{theme.spec.title} · {fmt(view.line)}+</h4>
      <strong className="flyer-rate">{view.rate==null?'—':`${Math.round(view.rate*100)}%`}</strong>
      <span className="flyer-count">{view.hits}/{view.n} recent opponent games</span>
      <small title={`Defense: ${theme.defense.name}`}>Defense: {theme.defense.name} · {isSeasonWindow(lookbackWindow)?'this season':'the most recent '+lookbackWindow+' games'} with this stat data</small>
      <small className="flyer-line-note" title={view.note || ''}>{view.note || '\u00a0'}</small>
    </div>
  </article>
}
export function buildFlyerThemes(data,matchup,roster,halfLife,lookbackWindow,book=null,includeBackups=false){
  const offenses=[{offense:matchup.away,defense:matchup.home},{offense:matchup.home,defense:matchup.away}]
  const rows=[]
  for(const side of offenses){
    const games=recentDefenseGames(data,side.defense,lookbackWindow,matchup)
    const currentPlayers=boardFor(data,matchup,roster,halfLife,lookbackWindow).players.filter(player=>player.offense.id===side.offense.id).map(player=>decorateProjection(player,book))
    const teammates=currentPlayers.filter(player=>!player.unavailable&&!player.stale&&!playerIsOut(player,book))
    for(const position of Object.keys(THRESHOLDS))for(const spec of THRESHOLDS[position])for(const tier of ['Safe','Breakout']){
      const threshold=tier==='Safe'?spec.safe:spec.breakout
      const result=rateForTheme(games,side.defense,position,spec,threshold,roster)
      if(result.n<2||result.hits===0)continue
      const removed=[]
      const receiverMates=position==='WR'?teammates:undefined
      const candidates=currentPlayers.filter(p=>{
        if(!posMatch(p,position,roster)||p.stale)return false
        if(playerIsOut(p,book)){removed.push({name:p.name,team:p.team?.abbr||p.offense?.abbr||''});return false}
        if(p.unavailable)return false
        return roleDecision({...p,team:{name:side.offense.name}},{statKey:spec.key,book:roleBookForWeek(data.week),includeBackups,teammates:receiverMates}).eligible
      })
      rows.push({...result,position,spec,tier,threshold,defense:side.defense,offense:side.offense,data,
        week:data.week,includeBackups,teammates:receiverMates,candidates,removed})
    }
  }
  return rows.sort((a,b)=>(b.rate??-1)-(a.rate??-1)||b.hits-a.hits|| (a.tier==='Safe'?-1:1)||a.position.localeCompare(b.position)||a.spec.title.localeCompare(b.spec.title))
}
// Every defense × position × stat × tier, including a defense that never allowed the line.
export function defenseAllowanceTable(data, matchup, roster, lookbackWindow) {
  const table = new Map()
  if (!matchup?.away || !matchup?.home) return table
  const sides = [{ defense: matchup.home }, { defense: matchup.away }]
  for (const side of sides) {
    const games = recentDefenseGames(data, side.defense, lookbackWindow, matchup)
    for (const position of Object.keys(THRESHOLDS)) for (const spec of THRESHOLDS[position]) for (const tier of ['Safe', 'Breakout']) {
      const threshold = tier === 'Safe' ? spec.safe : spec.breakout
      const result = rateForTheme(games, side.defense, position, spec, threshold, roster)
      table.set(`${side.defense.abbr}|${position}|${spec.key}|${tier}`, {
        defense: side.defense.abbr,
        hits: result.hits,
        n: result.n,
        rate: result.rate,
      })
    }
  }
  return table
}
// Breakout rows for one game, using the same hit-rate and role-match filter as the in-game board.
export function breakoutFlyerRows(data,matchup,roster,halfLife,lookbackWindow,book=null,includeBackups=false,filters={}){
  const themes=buildFlyerThemes(data,matchup,roster,halfLife,lookbackWindow,book,includeBackups)
  const matchupRows=themes.filter(theme=>theme.tier==='Breakout').map(theme=>({theme,view:breakoutView(theme,matchup)}))
    .sort((a,b)=>(b.view.rate??-1)-(a.view.rate??-1)||b.view.hits-a.view.hits||a.theme.position.localeCompare(b.theme.position)||a.theme.spec.title.localeCompare(b.theme.spec.title))
  return {...selectFlyerRows(matchupRows,filters),matchupRows,removed:themes.flatMap(theme=>theme.removed||[])}
}
export default function Flyers({data,matchup,roster,halfLife,lookbackWindow,includeBackups=false}){
  const book=useAvailability()
  const [teamFilter,setTeamFilter]=useState('all')
  const [positionFilter,setPositionFilter]=useState('all')
  const offenses=[{offense:matchup.away,defense:matchup.home},{offense:matchup.home,defense:matchup.away}]
  const pack=useMemo(()=>breakoutFlyerRows(data,matchup,roster,halfLife,lookbackWindow,book,includeBackups),[data,matchup,roster,halfLife,lookbackWindow,book,includeBackups])
  const {shown:items,scoped}=selectFlyerRows(pack.matchupRows,{teamFilter,positionFilter})
  const removedNote=removedLabel(pack.removed)
  const teams=[...new Map(offenses.map(side=>[side.offense.id,side.offense])).values()]
  const emptyNote=flyersEmptyNote({shown:items,matchupRows:pack.matchupRows,scoped,teamFilter,positionFilter})

  return <section className="flyers-section" aria-label="Matchup themes">
    <p className="prop-help"><button type="button" onClick={() => { if (window.location.hash !== '#flyers') window.location.hash = '#flyers'; window.dispatchEvent(new window.HashChangeEvent('hashchange')) }}>See week flyers</button></p>
    <div className="prop-section-title"><h3>Matchup themes</h3><span>Position + stat + threshold · ranked by {isSeasonWindow(lookbackWindow)?'season':'recent'} hit rate</span></div>
    <p className="prop-help">Each row shows how often a player at that position crossed the <b>Breakout</b> line in the defense’s selected games (the season, unless Last 4 or Last 6 is on), then identifies the closest-role player on the upcoming offense. This board keeps rows at a {Math.round(FLYER_MIN_HIT_RATE*100)}% hit rate or higher. A theme whose closest role match is under {Math.round(MIN_SIMILARITY*100)}% is left off. Safe thresholds are retained as background support for the PARLAYS overlap range. The hit rate is historical evidence, not a forecast probability. QB “TDs” means rushing TDs; other positions’ TDs combine rushing and receiving.</p>
    <div className="flyers-filters" aria-label="Filter Flyers themes">
      <label>Team<select value={teamFilter} onChange={event=>setTeamFilter(event.target.value)}><option value="all">All teams</option>{teams.map(team=><option key={team.id} value={team.id}>{team.name}</option>)}</select></label>
      <label>Position<select value={positionFilter} onChange={event=>setPositionFilter(event.target.value)}><option value="all">All positions</option>{Object.keys(THRESHOLDS).map(pos=><option key={pos} value={pos}>{roleName(pos)}</option>)}</select></label>
      <button type="button" onClick={()=>{setTeamFilter('all');setPositionFilter('all')}}>Reset</button>
    </div>
    {removedNote&&<p className="removed-out">{removedNote}</p>}
    <ColorLegend />
    <div className="flyers-legend"><span className="flyer-breakout-swatch">Breakout line</span><span>Safe thresholds remain as background support for PARLAYS overlap ranges. RB and WR lines use the higher of the sheet threshold and that player’s Week {data.week} scatter projection. Green, amber, and grey on a flag follow the legend above.</span></div>
    {!items.length?<p className="prop-warning">{emptyNote}</p>:<div className="flyers-board">{items.map(({theme,view},index)=><FlyerTheme key={`${theme.defense.id}:${theme.position}:${theme.spec.key}:${theme.tier}`} theme={theme} view={view} index={index} lookbackWindow={lookbackWindow}/>)}</div>}
    <details className="prop-method"><summary>Threshold rules and data sources</summary>
      <p>Thresholds come from your supplied reference: QB pass yards 260/300, pass TDs 2/3, rush yards 20/35, rushing TDs 1/2; RB rush yards 80/100, receptions 4/6, receiving yards 20/40, total TDs 1/2; WR receptions 6/8, receiving yards 80/100, total TDs 1/2; TE receptions 4/6, receiving yards 40/60, total TDs 1/2. “Safe” and “Breakout” list first and second values respectively.</p>
      <p>For each game, the position group counts as crossing when at least one player at that position reaches the threshold. Hit rates use the selected games (every prior game this season, unless Last 4 or Last 6 is on) with complete box-score categories and position data. A theme enters the shared ranking with at least two usable games and one crossing. This board then keeps Breakout rows at a {Math.round(FLYER_MIN_HIT_RATE*100)}% hit rate or higher, ordered by percentage and hit count. PARLAYS still reads every Safe theme from that ranking. Closest player selection uses current-team workload, weighted with a 3-game half-life, compared with the workloads of historical players who crossed the threshold. A match under {Math.round(MIN_SIMILARITY*100)}% similar is left off this board. WR role matching also consults the Week {data.week} starter sheet (slot/depth/alignment fields marked inferred in that source); it is a supplemental role hint, not tracking data.</p>
      <p>Source: ESPN prior-week individual box scores and current roster positions. WR and RB starter files are built from ESPN depth charts and box scores for the current week when that week's file is in the app; slot, alignment, and goal-line fields ESPN does not publish are marked Uncertain. No sportsbook prices, confirmed starters, snap counts, or route participation are modeled.</p>
      <p>Role gate, with Include backups off: a WR must be WR1, WR2, or WR3 for his current team. An RB receiving theme requires at least 25% of team RB targets or a pass-catching or 3rd-down tag. Rush closest-match ties prefer the higher season carry share. Questionable backs stay and are flagged on the card; Doubtful and Out are excluded, and so are players the roster marks inactive, injured reserve, suspended, retired, or stale from the last game. Depth or minimal-use backs are excluded unless a shared-role signal lets them back in. A back missing from the sheet stays in and is marked “No role data.” Turning Include backups on adds the remaining depth backs and receivers outside the top three. It does not bring Out, Doubtful, unavailable, or stale players back. A backup whose recorded usage overlaps a listed starter stays in either way and is marked Shared role. WR3 target-share fringe is not applied, because the WR sheet has no target shares. RB and WR breakout cards show max(sheet breakout line, that player’s Week {data.week} scatter projection rounded to the nearest 0.5). The hit rate on those cards is recomputed at the line shown. The Top Three favorites board is not rendered.</p>
    </details>
  </section>
}
