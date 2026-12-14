import type { ContextMessage } from './group-context';
import { networkSettings } from './public-search';
export type Pair = [string, string];
type Team = { code: string; name: string; region: string; wins: number; losses: number; opponents: string[]; gpr?: number; rank?: number; ratingAt?: string };
type Match = { id: string; startAt: string; state: string; teams: Pair; score: [number, number]; winner?: string; round?: number; before?: [number,number]; bestOf?: number };
export type DrawScenario = { condition: string; conditional: boolean; pool: string[]; legalCount: number; legalOpponents: Record<string,string[]>; blockedPairs: Pair[]; preferred: Pair[][]; rankingsAvailable: boolean };
export type WorldsSnapshot = { status: 'ok' | 'partial' | 'unavailable'; year: number; checkedAt: string; sources: string[]; completedSeries: number; rulesVerified: boolean; problems: string[]; teams: Team[]; pool21: string[]; unresolved: string[]; scenarios: DrawScenario[]; announcedPairs: Pair[]; matches?: Match[]; stageMatches?: Array<Match & { stage: string }> };
const scheduleURL = 'https://lolesports.com/en-US?leagueGroup=worlds';
const beijing = (value = Date.now()): string => new Intl.DateTimeFormat('sv-SE', { timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'medium' }).format(value) + ' +08:00';
export function isWorldsDataQuestion(text: string): boolean {
  return /世界[赛賽]|全球[总總]决[赛賽]|\bWorlds\b|(?:英雄联盟|英雄聯盟|\bLOL\b).{0,25}(?:八强|四强|半决赛|决赛)/i.test(text) &&
    /瑞士|swiss|八[强強]|四[强強]|半[决決][赛賽]|[决決][赛賽]|淘汰|对阵|對陣|对局|對局|比分|赛程|賽程|战绩|戰績|抽签|抽籤|分析|预测|預測|数据|數據|再搜|重新查/i.test(text);
}
export function isSwiss21Question(text: string): boolean { return /瑞士轮|瑞士輪|swiss/i.test(text) && /2\s*[-:：–]\s*1|两胜一负|兩勝一負/.test(text); }
function objectEnd(text: string, start: number): number {
  let depth=0, quoted=false, escaped=false;
  for (let i=start; i<text.length; i++) { const c=text[i]; if (quoted) { if (escaped) escaped=false; else if (c==='\\') escaped=true; else if (c==='"') quoted=false; } else if (c==='"') quoted=true; else if (c==='{') depth++; else if (c==='}' && --depth===0) return i+1; }
  return -1;
}
// Read JSON objects embedded in Riot SSR output. Never evaluate remote scripts.
export function extractRiotObjects(html: string, typename: 'EventMatch' | 'TeamGPR'): any[] {
  const objects: any[] = [], pattern = new RegExp('\\{"__typename":"'+typename+'"','g');
  for (const m of html.matchAll(pattern)) { if (objects.length>=500) break; const end=objectEnd(html,m.index!); if (end<0) continue; try { objects.push(JSON.parse(html.slice(m.index,end))); } catch { /* non-JSON script data is not executable input */ } }
  return objects;
}
function pairKey(a: string,b: string): string { return [a,b].sort().join(':'); }
export function enumerateSwissDraws(pool: string[], played: Pair[]): Pair[][] {
  if (pool.length<2 || pool.length>8 || pool.length%2!==0 || new Set(pool).size!==pool.length || pool.some(t=>!/^[A-Z0-9-]{1,12}$/.test(t))) return [];
  const blocked=new Set(played.map(([a,b])=>pairKey(a,b))), result: Pair[][]=[];
  function visit(rest: string[], pairs: Pair[]): void {
    if (!rest.length) { result.push(pairs); return; }
    for (let i=1;i<rest.length;i++) if (!blocked.has(pairKey(rest[0],rest[i]))) visit(rest.slice(1).filter((_,j)=>j!==i-1),[...pairs,[rest[0],rest[i]]]);
  }
  visit([...pool].sort(),[]); return result;
}
function scenario(pool: string[], condition: string, conditional: boolean, played: Pair[], teams: Team[]): DrawScenario {
  const draws=enumerateSwissDraws(pool,played), map=new Map(teams.map(t=>[t.code,t])), lpl=pool.filter(t=>map.get(t)?.region==='cn');
  const rankingsAvailable=pool.every(t=>Number.isFinite(map.get(t)?.gpr));
  const derbies = (draw: Pair[]) => draw.filter(([a, b]) => map.get(a)?.region === 'cn' && map.get(b)?.region === 'cn').length;
  const compare = (a: Pair[], b: Pair[]) => derbies(a) - derbies(b) || JSON.stringify(a).localeCompare(JSON.stringify(b));
  const sorted=[...draws].sort(compare);
  return {condition,conditional,pool:[...pool].sort(),legalCount:draws.length,rankingsAvailable,
    legalOpponents:Object.fromEntries(lpl.map(t=>[t,[...new Set(draws.flatMap(d=>d.filter(p=>p.includes(t)).map(p=>p[0]===t?p[1]:p[0])))].sort()])),
    blockedPairs:played.filter(([a,b])=>pool.includes(a)&&pool.includes(b)),preferred:sorted.slice(0,2)};
}
export function buildWorldsSnapshot(html: string, primer: string, year: number, now=Date.now()): WorldsSnapshot {
  const base: WorldsSnapshot={status:'unavailable',year,checkedAt:beijing(now),sources:[scheduleURL,`https://lolesports.com/en-US/news/worlds-${year}-primer`],completedSeries:0,rulesVerified:false,problems:[],teams:[],pool21:[],unresolved:[],scenarios:[],announcedPairs:[]};
  base.rulesVerified = /same record/i.test(primer) && /not be re-matched against a repeat opponent/i.test(primer) && /same-region matchups are permitted starting with Round 2/i.test(primer);
  if(!base.rulesVerified)base.problems.push('未从当届官方说明同时核实同战绩、不重复交手及第二轮起允许同赛区三项规则，暂不枚举。');
  base.stageMatches = extractWorldsStages(html, year, now);
  const matches=new Map<string,Match>(),conflicts=new Set<string>();
  for(const e of extractRiotObjects(html,'EventMatch')) {
    if(e.league?.slug!=='worlds'||String(e.tournament?.name)!==String(year)||e.blockName!=='Swiss'||!/^\d+$/.test(String(e.id))||!Number.isFinite(Date.parse(e.startTime))||new Date(e.startTime).getUTCFullYear()!==year)continue;
    const ts=e.matchTeams;if(!Array.isArray(ts)||ts.length!==2||ts.some((t:any)=>!/^[A-Z0-9-]{1,12}$/.test(t.code)||t.code==='TBD')||ts[0].code===ts[1].code)continue;
    if(e.state==='completed'&&e.match?.state!=='completed')continue;
    const completed=e.state==='completed'&&e.match?.state==='completed', winner=ts.find((t:any)=>t.result?.outcome==='win');
    const score=ts.map((t:any)=>Number(t.result?.gameWins)),bestOf=Number(e.match?.strategy?.count);
    if(completed&&(![1,3].includes(bestOf)||!winner||Number(winner.result?.gameWins)!==Math.ceil(bestOf/2)||ts.filter((t:any)=>t.result?.outcome==='win').length!==1||ts.filter((t:any)=>t.result?.outcome==='loss').length!==1||score.some((n:number)=>!Number.isInteger(n)||n<0)||Math.max(...score)!==Math.ceil(bestOf/2)||Math.min(...score)>=Math.ceil(bestOf/2)||Date.parse(e.startTime)>now))continue;
    const match:Match={id:String(e.id),startAt:e.startTime,state:completed?'completed':String(e.state),bestOf,teams:[ts[0].code,ts[1].code],score:[score[0],score[1]],...(completed?{winner:winner.code}:{})};
    const old=matches.get(match.id);if(old&&old.state==='completed'&&match.state==='completed'&&JSON.stringify([old.teams,old.score])!==JSON.stringify([match.teams,match.score])){conflicts.add(match.id);continue;}
    if(!old||match.state==='completed')matches.set(match.id,match);
  }
  if(conflicts.size)base.problems.push('官网页面内存在互相冲突的赛果，冲突记录未用于推算。');for(const id of conflicts)matches.delete(id);
  const teamMap=new Map<string,Team>(),atTwo=new Map<string,Team>(),atThree=new Map<string,Team>();
  const completed=[...matches.values()].filter(m=>m.state==='completed').sort((a,b)=>a.startAt.localeCompare(b.startAt)||a.id.localeCompare(b.id));
  const raw=extractRiotObjects(html,'EventMatch').filter(e=>e.league?.slug==='worlds'&&String(e.tournament?.name)===String(year));
  function team(code:string):Team { if(!teamMap.has(code)){const t=raw.flatMap(e=>e.matchTeams??[]).find(t=>t.code===code);teamMap.set(code,{code,name:String(t?.name??code),region:String(t?.homeLeague?.regionSlug??''),wins:0,losses:0,opponents:[]});}return teamMap.get(code)!; }
  const played:Pair[]=[];
  for(const m of completed) {
    const a=team(m.teams[0]),b=team(m.teams[1]);
    if(a.wins!==b.wins||a.losses!==b.losses||a.opponents.includes(b.code)||a.wins>=3||a.losses>=3){base.problems.push('部分赛果缺少前序记录或不符合同战绩/不重赛条件，不能把当前数据视为完整战绩。');continue;}
    m.round=a.wins+a.losses+1; m.before=[a.wins,a.losses]; a.opponents.push(b.code);b.opponents.push(a.code); if(m.winner===a.code){a.wins++;b.losses++;}else{b.wins++;a.losses++;}
    base.completedSeries++;
    for(const t of [a,b]) {if(t.wins+t.losses===2)atTwo.set(t.code,structuredClone(t));if(t.wins+t.losses===3)atThree.set(t.code,structuredClone(t));}
    if(m.round<=3)played.push(m.teams);
  }
  if(teamMap.size!==16||atTwo.size!==16){base.problems.push('官网当前返回数据未覆盖16队各自前两轮，不能确认完整2-1抽签池。');}
  for(const g of extractRiotObjects(html,'TeamGPR')) {
    const t=teamMap.get(g.team?.code),r=g.currentTeamGPR;
    if(!t||!Number.isFinite(r?.gprScore)||!Number.isInteger(r?.rank)||r.rank<1||!Number.isFinite(Date.parse(r.dateCalculated))||Date.parse(r.dateCalculated)>now||now-Date.parse(r.dateCalculated)>7*86400000)continue;
    if(!t.ratingAt||Date.parse(r.dateCalculated)>=Date.parse(t.ratingAt)){t.gpr=r.gprScore;t.rank=r.rank;t.ratingAt=r.dateCalculated;}
  }
  base.teams=[...teamMap.values()].sort((a,b)=>a.code.localeCompare(b.code));
  base.pool21=[...atThree.values()].filter(t=>t.wins===2&&t.losses===1).map(t=>t.code).sort();
  const undecided=[...atTwo.values()].filter(t=>t.wins>=1&&!atThree.has(t.code));base.unresolved=undecided.map(t=>t.code).sort();
  const safe=atTwo.size===16&&teamMap.size===16&&!conflicts.size&&!base.problems.some(p=>p.includes('前序记录'));
  if(safe&&base.rulesVerified) {
    if(base.pool21.length===6&&!undecided.length)base.scenarios.push(scenario(base.pool21,'已核实的第三轮2-1队伍',false,played,base.teams));
    else if(base.pool21.length===5&&undecided.length===2&&undecided[0].wins===undecided[1].wins&&undecided[0].losses===undecided[1].losses&&!undecided[0].opponents.includes(undecided[1].code)) {
      const [a,b]=undecided;
      const winEnters=a.wins===1;
      for(const chosen of [a,b]) {const other=chosen.code===a.code?b:a;const condition=chosen.code+(winEnters?'胜过':'负于')+other.code+'（条件推演，当前返回数据未核实该场结果）';base.scenarios.push(scenario([...base.pool21,chosen.code],condition,true,[...played,[a.code,b.code]],base.teams));}
      base.problems.push('还缺'+a.code+'与'+b.code+'的第三轮结果；缺数据不等于比赛尚未进行，以下两分支均不能当成已确定名单。');
    }
  }
  const pool=new Set(base.pool21);
  if(base.scenarios.some(s=>!s.conditional))for(const m of matches.values())if(m.teams.every(t=>pool.has(t))&&!played.some(p=>pairKey(...p)===pairKey(...m.teams)))base.announcedPairs.push(m.teams);
  base.matches=[...matches.values()];
  if(!base.completedSeries && base.stageMatches.length) { base.status = 'partial'; return base; }
  if(!base.completedSeries){base.problems.push('未取得可核实的本届瑞士轮完赛数据。');return base;}
  base.status=base.scenarios.some(s=>!s.conditional)?'ok':'partial';return base;
}
export async function riotPage(url: string, signal:AbortSignal):Promise<string> {
  let u=new URL(url);const deadline=AbortSignal.any([signal,AbortSignal.timeout(20000)]);
  for(let hop=0;hop<4;hop++) {
    if(u.protocol!=='https:'||!['lolesports.com','www.lolesports.com'].includes(u.hostname)||u.username||u.password||u.port)throw Error('OFFICIAL_URL_ONLY');
    const response=await fetch(u,{redirect:'manual',credentials:'omit',cache:'no-store',headers:{'cache-control':'no-cache'},signal:deadline});
    if([301,302,303,307,308].includes(response.status)){const next=response.headers.get('location');await response.body?.cancel();if(!next)throw Error('NO_REDIRECT');u=new URL(next,u);continue;}
    if(!response.ok||!response.body||!/text\/html|application\/xhtml/i.test(response.headers.get('content-type')??''))throw Error('OFFICIAL_PAGE_UNAVAILABLE');
    const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;
    try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>6*1024*1024)throw Error('OFFICIAL_PAGE_TOO_LARGE');chunks.push(part.value);}}finally{await reader.cancel().catch(()=>{});}
    return Buffer.concat(chunks).toString('utf8');
  }
  throw Error('OFFICIAL_REDIRECT_LIMIT');
}
export async function getWorldsSnapshot(year:number,signal:AbortSignal):Promise<WorldsSnapshot> {
  const fail=(message:string):WorldsSnapshot=>({status:'unavailable',year,checkedAt:beijing(),sources:[scheduleURL],completedSeries:0,rulesVerified:false,problems:[message],teams:[],pool21:[],unresolved:[],scenarios:[],announcedPairs:[]});
  if(!Number.isInteger(year)||year<2020||year>Number(new Intl.DateTimeFormat('en',{timeZone:'Asia/Shanghai',year:'numeric'}).format(new Date()))+1)return fail('年份不在可查询范围。');
  try { if(!networkSettings().enabled)return fail('联网查询已关闭。');const [schedule,primer]=await Promise.allSettled([riotPage(scheduleURL,signal),riotPage(`https://lolesports.com/en-US/news/worlds-${year}-primer`,signal)]);signal.throwIfAborted();if(schedule.status!=='fulfilled')return fail('官网赛事页面本次未能读取；不能仅凭搜索入口页分析具体对阵。');return buildWorldsSnapshot(schedule.value,primer.status==='fulfilled'?primer.value:'',year); }
  catch{signal.throwIfAborted();return fail('官方赛事数据读取失败或配置有误，本次不能确认当前抽签池。');}
}
export function compactWorldsSnapshot(data:WorldsSnapshot):string {
  return JSON.stringify({...data,matches:undefined,upcomingMatches:data.matches?.filter(m=>m.state!=='completed').slice(0,4).map(m=>({teams:m.teams,state:m.state,startAt:m.startAt,score:m.score})),recentMatches:data.matches?.filter(m=>m.state==='completed').slice(-8).map(m=>({teams:m.teams,score:m.score,round:m.round})),teams:data.teams.map(t=>({code:t.code,region:t.region,record:t.wins+'-'+t.losses,rank:t.rank,gpr:t.gpr,ratingAt:t.ratingAt})),scenarios:data.scenarios.map(s=>({...s,preferred:s.preferred.slice(0,1)}))});
}
export function renderSwiss21Report(data:WorldsSnapshot):string {
  const lines=[`截至${data.checkedAt}，核对${data.year}全球总决赛官网数据：`];
  if(data.status==='unavailable')return lines.concat(data.problems,'本次没有足够资料列出具体2-1对局；不会用赛区刻板印象补空白。','来源：'+data.sources[0]).join('\n');
  lines.push('已核实的2-1队伍：'+(data.pool21.join('、')||'当前数据不足以确认')+'。');
  if(data.unresolved.length)lines.push('尚缺第三轮结果：'+data.unresolved.join('、')+'。这表示当前页面缺数据，不能据此断言尚未比赛。');
  lines.push(data.rulesVerified?'配对：同战绩、常规不重赛；同赛区第二轮起可相遇。2-1组为Bo3晋级战。':'当前规则核验不完整，暂不枚举配对。');
  if(data.announcedPairs.length)lines.push('官网已列出同池对局：'+data.announcedPairs.map(p=>p.join('—')).join('；')+'。这是已公布安排，不再当成未抽签预测。');
  for(const [i,s]of data.scenarios.entries()){
    lines.push('',`${data.scenarios.length>1?'情景'+(i+1)+'：':''}${s.condition}`, '池内：'+s.pool.join('、')+`；常规合法组合${s.legalCount}种。`);
    for(const [t,opponents]of Object.entries(s.legalOpponents))lines.push(t+'可遇到：'+opponents.join('、')+'。');
    if(s.blockedPairs.length)lines.push('排除已经交手：'+s.blockedPairs.map(p=>p.join('—')).join('、')+'。');
    if(!data.announcedPairs.length&&s.preferred.length)lines.push('以减少LPL内战为目标的合法组合示例：'+s.preferred[0].map(p=>p.join('—')).join('；')+'。');
    if(!s.legalCount)lines.push('常规限制下无完整方案，需要核对官方裁判处理，程序不会自行放宽重赛条件。');
  }
  if(!data.scenarios.length)lines.push('第三轮名单或前序战绩仍不完整，当前只能列已确认队伍，不能给出完整可能对局。');
  const relevant=new Set(data.scenarios.flatMap(s=>s.pool));const ranks=data.teams.filter(t=>relevant.has(t.code)&&t.rank).sort((a,b)=>a.rank!-b.rank!);
  if(ranks.length)lines.push('官网GPR排名参考（数据日期：'+[...new Set(ranks.map(t=>beijing(Date.parse(t.ratingAt!)).slice(0,10)))].join('、')+'）：'+ranks.map(t=>t.code+'第'+t.rank).join('、')+'。');
  if(data.scenarios.length)lines.push('内战能保证一支LPL晋级，却会压低本轮全部晋级的上限；避免内战不代表稳赢。GPR不是单场胜率，合法组合也不保证等概率，不能据此编造晋级百分比。');
  lines.push('来源：',...data.sources);return lines.join('\n');
}
export function lowerSwissQuestion(text:string):boolean {return /(?<!\d)(?:0|1)\s*[-:：–]\s*2(?!\d)/.test(text)&&/预测|預測|分析|结果|結果|对阵|對陣|对局|對局|情况|情況|谁|誰|名单|名單/.test(text)&&!/CS2|CSGO|反恐|DOTA|无畏契约|無畏契約/i.test(text);}
export function resolveWorldsQuestion(source:ContextMessage,messages:ContextMessage[]):string|undefined {
  if(isWorldsDataQuestion(source.text))return source.text;
  if(!isWorldsFollowupQuestion(source.text))return;
  const index=messages.findIndex(m=>m.messageId===source.messageId);
  const before=index>=0?messages.slice(0,index):messages;
  for(const m of before.slice().reverse()){
    if(m.groupId!==source.groupId||(!m.isSelf&&m.userId!==source.userId)||m.timestamp>source.timestamp||source.timestamp-m.timestamp>30*60000)continue;
    if(isWorldsDataQuestion(m.text)||(m.isSelf&&/核对20\d{2}全球总决赛官网数据|世界赛.*官网核验/.test(m.text))){
      const year=/20\d{2}/.exec(source.text)?.[0]??/20\d{2}/.exec(m.text)?.[0]??'';
      return '英雄联盟'+year+'全球总决赛：'+source.text;
    }
  }
}
export function renderLowerSwissReport(data:WorldsSnapshot):string {
  const lines=['英雄联盟'+data.year+'世界赛，官网核验时间：'+data.checkedAt];
  if(data.status==='unavailable')return lines.concat(data.problems,'本次未取得官网数据，不能确认0-2结果或1-2对阵。').join('\n');
  const map=new Map(data.teams.map(t=>[t.code,t]));
  const zero=data.teams.filter(t=>t.wins===0&&t.losses===2),pool=data.teams.filter(t=>t.wins===1&&t.losses===2).map(t=>t.code).sort();
  const pending:Pair[]=[];const known=new Set<string>();
  lines.push('0-2组：');
  for(const m of data.matches??[]){
    if(m.round===3&&m.winner){const loser=m.teams.find(t=>t!==m.winner)!;const record=map.get(loser);if(record?.wins===0&&record.losses===3)lines.push(m.teams[0]+' '+m.score[0]+'-'+m.score[1]+' '+m.teams[1]+'；'+m.winner+'进入1-2，'+loser+'以0-3出局。');}
    else if(m.teams.every(t=>zero.some(z=>z.code===t))){if(pending.some(p=>pairKey(...p)===pairKey(...m.teams)))continue;pending.push(m.teams);m.teams.forEach(t=>known.add(t));lines.push(m.teams.join('—')+'：官网暂未返回确定完赛结果。');}
  }
  const remaining=zero.filter(t=>!known.has(t.code));
  if(remaining.length===2&&!remaining[0].opponents.includes(remaining[1].code)){pending.push([remaining[0].code,remaining[1].code]);lines.push(remaining.map(t=>t.code).join('—')+'：按剩余同战绩队伍推得，尚未从当前页面核实这场安排/结果。');}
  if(!zero.length&&!lines.some(l=>l.includes('以0-3出局')))lines.push('当前页面没有足够的0-2组赛果，不能把缺数据当作比赛未打。');
  lines.push('','当前已核实的1-2队伍：'+(pool.join('、')||'暂无完整名单')+'。');
  const ended12=(data.matches??[]).filter(m=>m.before?.[0]===1&&m.before?.[1]===2&&m.winner);
  const fixed12=(data.matches??[]).filter(m=>m.state!=='completed'&&m.teams.every(t=>pool.includes(t)));
  if(ended12.length||fixed12.length){
    for(const m of ended12)lines.push('1-2组已结束：'+m.teams[0]+' '+m.score[0]+'-'+m.score[1]+' '+m.teams[1]+'；胜者'+m.winner+'进入2-2，败者出局。');
    for(const m of fixed12){lines.push((/inprogress|in_progress|live/i.test(m.state)?'1-2组进行中：':'1-2组官网已列出：')+m.teams.join('—')+'。');}
    return lines.concat('已经公布/结束的对局按实际状态展示，不重新拼接对阵。','来源：',...data.sources).join('\n');
  }
  const played:Pair[]=[];for(const t of data.teams)for(const o of t.opponents)if(!played.some(p=>pairKey(...p)===pairKey(t.code,o)))played.push([t.code,o]);
  const show=(members:string[],condition:string)=>{const draw=scenario(members,condition,condition!=='完整1-2池',played,data.teams);lines.push(condition+'：'+draw.pool.join('、')+'；常规合法配对'+draw.legalCount+'种。');for(const [t,opponents]of Object.entries(draw.legalOpponents))lines.push(t+'可遇到：'+opponents.join('、')+'。');if(draw.blockedPairs.length)lines.push('排除重赛：'+draw.blockedPairs.map(p=>p.join('—')).join('、')+'。');if(draw.preferred.length)lines.push((Object.keys(draw.legalOpponents).length?'以避免内战为目标的合法组合示例：':'此分支没有LPL队伍，一种可行配对示例：')+draw.preferred[0].map(p=>p.join('—')).join('；')+'。');};
  if(data.rulesVerified&&pool.length===6)show(pool,'完整1-2池');
  else if(data.rulesVerified&&pending.length>0&&pending.length<=2&&pool.length+pending.length===6&&new Set(pending.flat()).size===zero.length){
    let choices:{members:string[];label:string[]}[]=[{members:pool,label:[]}];for(const pair of pending)choices=choices.flatMap(c=>pair.map(winner=>({members:[...c.members,winner],label:[...c.label,winner+'胜过'+pair.find(t=>t!==winner)]})));
    for(const c of choices)show(c.members,'若'+c.label.join('且'));
    lines.push('以上是待核实赛果下的条件分支，不是已公布对阵。');
  }else lines.push('1-2名单或规则数据仍不完整，暂不虚构完整对阵。');
  lines.push('1-2组为Bo3淘汰战，胜者进2-2、败者出局；同战绩常规不重赛。GPR只是粗略参考，配对组合不等于抽签概率。','来源：',...data.sources);return lines.join('\n');
}

export function swissScoreQuestion(text:string):boolean {
  return /(?<!\d)[012]\s*[-:：–]\s*[012](?!\d)/.test(text)&&(/预测|預測|分析|结果|結果|对阵|對陣|对局|對局|情况|情況|名单|名單|谁|誰|呢|怎么样|怎麼樣|[？?]/.test(text)||/^\s*[012]\s*[-:：–]\s*[012]\s*$/.test(text))&&!/CS2|CSGO|反恐|DOTA|无畏契约|無畏契約|足球|篮球|籃球|NBA|英超|欧冠|歐冠|MSI|季中赛|季中賽/i.test(text);
}
export function renderLiveSwissReport(data:WorldsSnapshot,question:string):string {
  if (/八[强強]|四[强強]|半[决決][赛賽]|淘汰|quarter|semi|finals/i.test(question) &&
      !/瑞士|swiss/i.test(question)) return renderWorldsStages(data, question);
  const requested=[...new Set([...question.matchAll(/(?<!\d)([012])\s*[-:：–]\s*([012])(?!\d)/g)].map(m=>m[1]+'-'+m[2]))];
  if(requested.length&&requested.every(r=>r==='0-2'||r==='1-2'))return renderLowerSwissReport(data);
  const lines=['英雄联盟'+data.year+'全球总决赛瑞士轮实时查询，核验时间：'+data.checkedAt];
  if(data.status==='unavailable')return lines.concat(data.problems,'当前数据不足，不能编造赛果或对阵。','来源：',...data.sources).join('\n');
  const map=new Map(data.teams.map(t=>[t.code,t])),played:Pair[]=[];for(const t of data.teams)for(const o of t.opponents)if(!played.some(p=>pairKey(...p)===pairKey(t.code,o)))played.push([t.code,o]);
  if(!requested.length){
    const groups=new Map<string,string[]>();for(const t of data.teams){const key=t.wins+'-'+t.losses;groups.set(key,[...(groups.get(key)??[]),t.code]);}
    lines.push('当前已核实战绩：',...[...groups].sort((a,b)=>Number(b[0][0])-Number(a[0][0])||Number(a[0][2])-Number(b[0][2])).map(([r,teams])=>r+'：'+teams.sort().join('、')));
    const done=(data.matches??[]).filter(m=>m.winner).sort((a,b)=>a.startAt.localeCompare(b.startAt)).slice(-4);
    if(done.length)lines.push('最近已完成对局：',...done.map(m=>m.teams[0]+' '+m.score[0]+'-'+m.score[1]+' '+m.teams[1]));
    const pending=(data.matches??[]).filter(m=>m.state!=='completed').sort((a,b)=>a.startAt.localeCompare(b.startAt)).slice(0,4);
    for(const m of pending){lines.push((/inprogress|in_progress|live/i.test(m.state)?'官网进行中：':'官网已列出：')+m.teams.join('—')+'，'+beijing(Date.parse(m.startAt)));}
    return lines.concat('上述是本次重新读取的数据；官网未给出具体名单或赛果的部分仍待核实。','来源：',...data.sources).join('\n');
  }
  const expected:Record<string,number>={'0-0':16,'1-0':8,'0-1':8,'1-1':8,'2-0':4,'0-2':4,'2-1':6,'1-2':6,'2-2':6};
  for(const record of requested){const [w,l]=record.split('-').map(Number),pool=data.teams.filter(t=>t.wins===w&&t.losses===l).map(t=>t.code).sort();lines.push('',record+'组当前已核实队伍：'+(pool.join('、')||'当前没有完整可核实名单')+'。');
    const completed=(data.matches??[]).filter(m=>m.before?.[0]===w&&m.before?.[1]===l&&m.winner);
    for(const m of completed.slice(-8))lines.push('已结束：'+m.teams[0]+' '+m.score[0]+'-'+m.score[1]+' '+m.teams[1]+'；胜者'+m.winner+'。');
    const fixtures=(data.matches??[]).filter(m=>m.state!=='completed'&&m.teams.every(t=>pool.includes(t)));
    for(const m of fixtures){lines.push((/inprogress|in_progress|live/i.test(m.state)?'进行中':'官网已列出')+'：'+m.teams.join('—')+'；时间'+beijing(Date.parse(m.startAt))+'。');}
    if(!fixtures.length&&!completed.length&&pool.length===expected[record]&&pool.length<=8&&data.rulesVerified&&!data.problems.some(p=>p.includes('前序'))){const draw=scenario(pool,'当前'+record+'池',false,played,data.teams);lines.push('按同战绩、常规不重赛，完整合法配对'+draw.legalCount+'种。');for(const[t,opp]of Object.entries(draw.legalOpponents))lines.push(t+'可遇到：'+opp.join('、')+'。');if(draw.blockedPairs.length)lines.push('排除重赛：'+draw.blockedPairs.map(p=>p.join('—')).join('、')+'。');if(draw.preferred.length)lines.push('以减少LPL内战为目标的合法组合示例：'+draw.preferred[0].map(p=>p.join('—')).join('；')+'。');}
    else if(!fixtures.length&&!completed.length)lines.push('当前池不完整或首轮抽签另有分档限制，不能把剩余队伍重新拼成已确定对阵。');
  }
  lines.push('进行中和未完赛的结果只作条件预测；已公布对阵不再当作待抽签。GPR不是胜率，合法组合不保证等概率。','来源：',...data.sources);return lines.join('\n');
}

export function isWorldsFollowupQuestion(text:string):boolean {
  return !/CS2|CSGO|反恐|DOTA|无畏契约|足球|篮球|NBA|英超|欧冠|MSI|面试|笔试|考试|抽卡/i.test(text) && (swissScoreQuestion(text)||/八[强強]|四[强強]|半[决決][赛賽]|淘汰赛|淘汰賽|重新搜|重新查|再搜|最新数据|最新數據|下一轮|下一輪|下轮|下輪|后续对阵|後續對陣|现在.*(?:战绩|对阵|比赛|打到哪)|谁晋级|谁出局|^那?(?:接下来|接下來)呢[？?]?$/.test(text));
}


export function extractWorldsStages(html: string, year: number, now = Date.now()): Array<Match & { stage: string }> {
  const matches = new Map<string, Match & { stage: string }>();
  const conflicts = new Set<string>();
  for (const event of extractRiotObjects(html, 'EventMatch')) {
    if (event.league?.slug !== 'worlds' || String(event.tournament?.name) !== String(year) ||
        !['Quarterfinals', 'Semifinals', 'Finals'].includes(event.blockName) ||
        !/^\d+$/.test(String(event.id)) || !Number.isFinite(Date.parse(event.startTime))) continue;
    const teams = event.matchTeams;
    if (!Array.isArray(teams) || teams.length !== 2 || teams.some(team => !/^[A-Z0-9-]{1,12}$/.test(team.code))) continue;
    const score = teams.map(team => Number(team.result?.gameWins));
    const bestOf = Number(event.match?.strategy?.count);
    const completed = event.state === 'completed' && event.match?.state === 'completed';
    const winner = teams.find(team => team.result?.outcome === 'win');
    if (completed && (bestOf !== 5 || !winner || teams.some(team => team.code === 'TBD') ||
        teams.filter(team => team.result?.outcome === 'win').length !== 1 ||
        teams.filter(team => team.result?.outcome === 'loss').length !== 1 ||
        score.some(value => !Number.isInteger(value) || value < 0) ||
        Number(winner.result.gameWins) !== 3 || Math.max(...score) !== 3 || Math.min(...score) >= 3 ||
        Date.parse(event.startTime) > now)) continue;
    if (event.state === 'completed' && !completed) continue;
    const item: Match & { stage: string } = {
      id: String(event.id), stage: event.blockName, startAt: event.startTime,
      state: completed ? 'completed' : String(event.state), teams: [teams[0].code, teams[1].code],
      score: completed ? [score[0], score[1]] : [0, 0], bestOf,
      ...(completed ? { winner: winner.code } : {}),
    };
    const previous = matches.get(item.id);
    if (previous?.winner && item.winner && JSON.stringify([previous.teams, previous.score]) !== JSON.stringify([item.teams, item.score])) conflicts.add(item.id);
    if (!previous || item.winner) matches.set(item.id, item);
  }
  return [...matches.values()].filter(match => !conflicts.has(match.id)).sort((a, b) => a.startAt.localeCompare(b.startAt));
}

export function renderWorldsStages(snapshot: WorldsSnapshot, question: string): string {
  const stage = /四[强強]|半[决決][赛賽]|semi/i.test(question) ? 'Semifinals' :
    /八[强強]|quarter/i.test(question) ? 'Quarterfinals' : undefined;
  const labels: Record<string, string> = { Quarterfinals: '八强', Semifinals: '四强', Finals: '决赛' };
  const matches = (snapshot.stageMatches ?? []).filter(match => !stage || match.stage === stage);
  return ['Worlds ' + snapshot.year + ' 淘汰赛，核验时间 ' + snapshot.checkedAt,
    ...matches.map(match => labels[match.stage] + ' ' + beijing(Date.parse(match.startAt)) + ' Bo' + match.bestOf +
      ' ' + match.teams.join(match.winner ? ' ' + match.score.join('-') + ' ' : ' 对 ') +
      (match.winner ? '，胜者 ' + match.winner : match.state === 'inProgress' ? '，官网标记进行中' : '，官网尚无最终比分')),
    ...(!matches.length ? ['本次官网返回未覆盖该阶段，保留缺失状态。'] : []),
  ].join('\n');
}
