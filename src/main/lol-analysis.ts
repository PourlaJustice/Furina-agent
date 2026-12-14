import type { ContextMessage } from './qq/group-context';
import { extractRiotObjects, riotPage, extractWorldsStages } from './qq/worlds-data';
import { decodeXML, networkSettings, requestText, type WebResult } from './qq/public-search';

const leagueNames = { worlds: '全球总决赛', lpl: 'LPL', lck: 'LCK', lec: 'LEC', lcs: 'LCS', lcp: 'LCP', msi: 'MSI' } as const;
type League = keyof typeof leagueNames;
type Dimension = 'official' | 'schedule' | 'champions' | 'teams' | 'players';
type LolEvidence = WebResult & { dimension: Dimension; facts: string[]; teamsCovered?: string[] };
const analysisTerms = /分析|預測|预测|赛程|賽程|赛果|結果|战绩|戰績|八强|八強|四强|四強|半决赛|半決賽|淘汰赛|淘汰賽|重新搜|再搜|最新数据|最新數據|前瞻|勝率|胜率|选禁|選禁|版本|发挥|發揮|状态|狀態|对局|對局|表现|表現|统计|統計|看好|实力|實力|晋级|晉級|有利|(?:谁|誰).{0,6}(?:赢|贏|强|強)|\bbp\b/i;
export function lolLeague(question: string): League | undefined {
  if (/世界[赛賽]|全球[总總]决[赛賽]|瑞士[轮輪]|\bworlds\b/i.test(question)) return 'worlds';
  const league = /\b(lpl|lck|lec|lcs|lcp|msi)\b/i.exec(question)?.[1]?.toLowerCase() as League | undefined;
  return league;
}
export function isLolAnalysisQuestion(question: string): boolean {
  return !!lolLeague(question) && (analysisTerms.test(question) || isNamedMatchup(question)) &&
    !/无畏契约|VALORANT|CS2|DOTA|王者荣耀/i.test(question);
}
export const LOL_ANALYSIS_GUIDANCE = '综合核对已完成赛果和赛程、职业赛补丁、英雄选禁与小局胜率、队伍经济和资源表现、选手对位与英雄池。每个关键判断写明赛事阶段、样本小局数和来源。按阵容、对手与赛制解释倾向，区分事实和预测。赛事胜率不等于排位胜率或下一场获胜概率，GPR只作背景。不同统计口径分开，回溯已经结束的轮次时，不能用目前的累计统计复原当时赛前强弱。若明确要求历史赛前快照，现有累计表不能作为该快照。数据缺失时说明哪些维度未知。只有单项数据时只解释已有事实，不给胜负倾向。不按单一排名选胜者，也不捏造百分比。';

function rows(html: string, header: string): string[][] {
  const result: string[][] = [];
  for (const table of html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    if (!table[1].includes(header)) continue;
    const parsed = [...table[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(row =>
      [...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(cell => decodeXML(cell[1])));
    if (parsed[0]?.includes(header)) result.push(...parsed);
    if (result.length) break;
  }
  return result;
}

function makeEvidence(dimension: Dimension, title: string, url: string, content: unknown, facts: string[]): LolEvidence {
  const pageContent = typeof content === 'string' ? content : JSON.stringify(content);
  return { title, url, snippet: pageContent.slice(0, 650), pageContent, dimension, facts };
}

function rankTable(html: string, header: string, columns: string[], limit: number, sort?: string): string | undefined {
  const [keys, ...body] = rows(html, header);
  if (!keys || columns.some(key => !keys.includes(key))) return;
  const fields = columns.map(key => keys.indexOf(key));
  const data = body.filter(row => row[fields[0]] && row.length >= Math.max(...fields) + 1);
  if (sort) {
    const indexes = sort.split('+').map(field => keys.indexOf(field));
    const score = (row: string[]) => indexes.reduce((sum, i) => sum + (Number.parseFloat(row[i]) || 0), 0);
    data.sort((a, b) => score(b) - score(a));
  }
  if (data.length) return [columns.join(' | '), ...data.slice(0, limit).map(row => fields.map(i => row[i]).join(' | '))].join('\n');
}

function key(value: string): string { return value.toLowerCase().replace(/[^a-z0-9]/g, ''); }
const aliases: Record<string, string> = { t1: 't1', geng: 'geng', gen: 'geng', blg: 'bilibiligaming', tes: 'topesports', dk: 'dpluskia', ig: 'invictusgaming', kc: 'karminecorp', hle: 'hanwhalifeesports', g2: 'g2esports', al: 'anyoneslegend', cfo: 'ctbcflyingoyster', tl: 'teamliquid' };
function namedTeams(question: string): string[] {
  const tokens = question.replace(/([a-z0-9])vs(?=[a-z0-9])/gi, '$1 vs ').match(/\b[A-Za-z][A-Za-z0-9.]{1,11}\b/g) ?? [];
  return [...new Set(tokens.map(key).filter(token => Object.hasOwn(aliases, token)).map(token => aliases[token]))];
}
function isNamedMatchup(question: string): boolean {
  return namedTeams(question).length >= 2 && /对|對|打|交手|预测|預測|胜|勝|赢|贏|vs|分析/i.test(question);
}
function chooseTeams<T>(rows: T[], name: (row: T) => string, targets: Set<string>, limit: number): T[] {
  const matches = rows.filter(row => targets.has(key(name(row))));
  return (matches.length ? matches : rows).slice(0, limit);
}

export function renderLolEvidence(sources: LolEvidence[], question: string): { text: string; complete: boolean } {
  const labels = { official: 'Riot 官方对阵', schedule: '赛程、赛果与赛事补丁', champions: '英雄选禁与小局胜率', teams: '战队经济与资源', players: '选手表现与英雄池' } as const;
  const inferred = isNamedMatchup(question) && !/世界[赛賽]|全球[总總]决[赛賽]|瑞士[轮輪]|\b(?:worlds|lpl|lck|lec|lcs|lcp|msi)\b/i.test(question);
  const lines = inferred ? ['未指定赛事，先按当年世界赛口径核对。'] : [];
  const dimensions = Object.keys(labels) as Dimension[];
  const required = dimensions.filter(key => key !== 'official' && (key !== 'schedule' || lolLeague(question) === 'worlds'));
  const missing = required.filter(dimension => !sources.some(source => source.dimension === dimension && source.facts.length));
  for (const dimension of dimensions) {
    const index = sources.findIndex(source => source.dimension === dimension);
    if (index < 0 && !required.includes(dimension)) continue;
    const facts = sources[index]?.facts ?? [];
    lines.push(labels[dimension] + '：' + (facts.length ? facts.join('；') + ' [' + (index + 1) + ']' : '本次未取得可用数据。'));
  }
  const teams = namedTeams(question);
  const missingTeams = teams.length >= 2 ? teams.filter(team => ['teams', 'players'].some(dimension =>
    !sources.some(source => source.dimension === dimension && source.teamsCovered?.includes(team)))) : [];
  if (missingTeams.length) lines.push('指定队伍的战队或选手资料不齐，无法完整对位。');
  return { text: lines.join('\n'), complete: !missing.length && !missingTeams.length };
}

async function officialMatchup(year: number, teams: string[], signal: AbortSignal, question = ''): Promise<LolEvidence | undefined> {
  const schedule = 'https://lolesports.com/en-US?leagueGroup=worlds';
  const html = await riotPage(schedule, signal);
  if (teams.length !== 2) {
    const stages = extractWorldsStages(html, year);
    if (!stages.length) return;
    const facts = stages.slice(-8).map(match => {
      const when = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(match.startAt));
      return when + ' 北京时间 ' + match.stage + ' ' + match.teams.join(match.winner ? ' ' + match.score.join('-') + ' ' : ' 对 ') + ' Bo' + match.bestOf +
        (match.winner ? '（已完赛）' : '（官网尚无最终比分）');
    });
    const phase = /半决赛|半決賽|四强|四強|semifinal/i.test(question) ? 'Semifinals' : /决赛|決賽|final/i.test(question) ? 'Finals' : /八强|八強|quarterfinal/i.test(question) ? 'Quarterfinals' : '';
    const phaseMatches = stages.filter(match => !phase || match.stage === phase);
    const selected = phaseMatches.length ? phaseMatches : stages;
    const candidateMatches = phase === 'Finals' && selected.some(match => match.teams.some(team => /TBD/i.test(team)))
      ? [...selected, ...stages.filter(match => match.stage === 'Semifinals')] : selected;
    const teamsCovered = [...new Set(candidateMatches.flatMap(match => match.teams).filter(team => !/TBD/i.test(team)).map(team => aliases[key(team)] ?? key(team)))];
    return { ...makeEvidence('official', 'Riot 官方八强、四强、决赛', schedule, facts.join('\n'), facts), teamsCovered };
  }
  const matches = extractRiotObjects(html, 'EventMatch').filter(event => {
    if (event.league?.slug !== 'worlds' || String(event.tournament?.name) !== String(year) ||
      !/^\d+$/.test(String(event.id)) || !Number.isFinite(Date.parse(event.startTime))) return false;
    const sides = event.matchTeams;
    return Array.isArray(sides) && sides.length === 2 && teams.every(team => sides.some(side =>
      aliases[key(String(side.code))] === team || key(String(side.name)) === team));
  }).sort((a, b) => b.startTime.localeCompare(a.startTime));
  const match = matches[0];
  if (!match) return;
  const sides = match.matchTeams as Array<{ code: string; result?: { gameWins?: number } }>;
  const bestOf = Number(match.match?.strategy?.count);
  const score = sides.map(side => Number(side.result?.gameWins));
  const completed = match.state === 'completed' && match.match?.state === 'completed' &&
    [1, 3, 5].includes(bestOf) && score.every(n => Number.isInteger(n) && n >= 0) &&
    Math.max(...score) === Math.ceil(bestOf / 2) && Math.min(...score) < Math.ceil(bestOf / 2);
  const when = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date(match.startTime));
  const label = ({ Quarterfinals: '八强', Semifinals: '半决赛', Finals: '决赛', Swiss: '瑞士轮' } as Record<string, string>)[match.blockName] ?? match.blockName;
  const fact = when + ' 北京时间，' + label + ' ' + ([1, 3, 5].includes(bestOf) ? 'Bo' + bestOf + ' ' : '') +
    sides[0].code + (completed ? ' ' + score.join('-') + ' ' : ' 对 ') + sides[1].code + (completed ? '（官网已完赛）' : '（官网尚无可核实的最终比分）');
  return makeEvidence('official', 'LoL Esports 世界赛官方对阵', 'https://lolesports.com/en-US/live/worlds/' + match.id, fact, [fact]);
}

function focusedTeamNames(question: string, focus: string[]): Set<string> {
  const abbreviations = question.match(/\b[A-Za-z][A-Za-z0-9.]{1,11}\b/g) ?? [];
  return new Set([...focus, ...abbreviations].flatMap(name => {
    const normalized = key(name);
    return aliases[normalized] ? [normalized, aliases[normalized]] : [normalized];
  }));
}

async function pulseRows(kind: 'teams' | 'players' | 'champions', league: League, year: number, signal: AbortSignal): Promise<Record<string, unknown>[]> {
  const url = `https://api.pulselol.com/v1/esports-stats/${kind}?league=${league}&season=${year}`;
  const rows: unknown = JSON.parse(await requestText(url, signal, { cache: 'no-store' }));
  return Array.isArray(rows) ? rows.filter(row => row && typeof row === 'object' && Number.isFinite(row.games) && row.games > 0) : [];
}

export async function collectLolAnalysis(question: string, signal: AbortSignal, focus: string[] = []): Promise<LolEvidence[]> {
  const league = lolLeague(question);
  if (!league) return [];
  try { if (!networkSettings().enabled) return []; } catch { return []; }
  const year = Number(/\b20\d{2}\b/.exec(question)?.[0] ?? new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Asia/Shanghai' }).format(new Date()));
  const scope = `${year} ${leagueNames[league]}`;
  const chineseAliases: Record<string, string> = { 滔搏: 'TES', 哔哩哔哩: 'BLG', 韩华: 'HLE', 三星: 'GEN', 李相赫: 'T1' };
  const fromChinese = Object.entries(chineseAliases).filter(([name]) => question.includes(name)).map(([, code]) => code);
  const target = focusedTeamNames(question, [...focus, ...fromChinese, ...namedTeams(question)]);
  const budget = AbortSignal.any([signal, AbortSignal.timeout(24000)]);
  const retry = async (job: () => Promise<string>): Promise<string> => {
    try { return await job(); } catch {
      budget.throwIfAborted();
      return job();
    }
  };
  const pulse = `https://pulselol.com/esports/stats/${league}?season=${year}`;
  const jobs: Array<Promise<LolEvidence | undefined>> = [];
  const official = league === 'worlds' ? officialMatchup(year, namedTeams(question), budget, question).catch(() => undefined) : Promise.resolve(undefined);
  jobs.push(official);
  const tournament = encodeURIComponent(`Worlds ${year} Main Event`);
  const tableBase = `list/season-ALL/split-ALL/tournament-${tournament}/`;
  const teamsUrl = 'https://gol.gg/teams/' + tableBase;
  const get = (url: string) => retry(() => requestText(url, budget, { cache: 'no-store' }));
  const teamPage = league === 'worlds' ? get(teamsUrl) : undefined;
  const lplNames = teamPage && /\bLPL\b|中国队|中國隊/i.test(question) ? teamPage.then(html => {
    const [columns, ...teams] = rows(html, 'GD@15');
    const region = columns?.indexOf('Region') ?? -1, name = columns?.indexOf('Name') ?? -1;
    return region >= 0 && name >= 0 ? teams.filter(row => row[region] === 'CN').map(row => key(row[name])) : [];
  }, () => []) : Promise.resolve([]);
  jobs.push(Promise.all([pulseRows('players', league, year, budget), lplNames, official]).then(([data, names, stage]) => {
    if (namedTeams(question).length < 2) for (const name of stage?.teamsCovered ?? []) target.add(name);
    for (const name of names) target.add(name);
    const selected = data.filter(row => target.has(key(String(row.teamname))) ||
      String(row.playername ?? '').split(' ').some(name => (target.has(key(name)) || target.has(aliases[key(name)] ?? '')) && name.length > 1));
    const sample = (selected.length ? selected : data).slice(0, selected.length ? 40 : 15);
    const groups = new Map<string, Record<string, unknown>>();
    for (const player of sample) if (!groups.has(key(String(player.teamname)))) groups.set(key(String(player.teamname)), player);
    const matchup = namedTeams(question);
    const sameRole = ['mid', 'jungle', 'top', 'bot', 'support'].map(role => matchup.map(team =>
      sample.find(player => key(String(player.teamname)) === team && player.position === role)))
      .find(pair => pair.length === 2 && pair.every(Boolean));
    const shown = sameRole?.filter((player): player is Record<string, unknown> => !!player) ?? [...groups.values()].slice(0, 3);
    const facts = shown.map(player => {
      const pool = Array.isArray(player.champions) ? player.champions.slice(0, 3).join('、') : '';
      return String(player.playername) + '（' + (player.position ?? '位置未知') + '，赛事汇总 ' + player.games + ' 局，KDA ' + (player.kda ?? '未知') +
        '，15分钟经济差 ' + (player.gd15 ?? '未知') + (pool ? '，用过 ' + pool : '，英雄池未取到') + '）';
    });
    if (sample.length) return { ...makeEvidence('players', scope + '选手数据（PulseLoL 赛事汇总）', pulse + '&tab=players',
      sample.map(({ playername, teamname, position, games, wins, kda, gd15, cs15, kp, dmgshare, champions }) => ({
        player: playername, team: teamname, position, games, wins, kda, gd15, cs15, kp, dmgshare,
        usedChampions: Array.isArray(champions) ? champions.slice(0, 8) : undefined,
      })), facts), teamsCovered: [...groups.keys()] };
  }));
  if (league === 'worlds') {
    const matchUrl = `https://gol.gg/tournament/tournament-matchlist/${tournament}/`;
    const championsUrl = 'https://gol.gg/champion/' + tableBase;
    jobs.push(get(matchUrl).then(html => {
      const [, ...data] = rows(html, 'Patch');
      const matches = data.filter(row => /^\d{4}-\d{2}-\d{2}$/.test(row[6] ?? '') && row[6].startsWith(String(year)));
      if (!matches.length) return;
      const complete = matches.filter(row => /^\d+\s*-\s*\d+$/.test(row[2]) && /^\d+\.\d+$/.test(row[5]));
      const patches = [...new Set(complete.map(row => row[5]))];
      const headToHead = matches.filter(row => target.has(key(row[1])) && target.has(key(row[3])));
      const recent = matches.filter(row => target.has(key(row[1])) || target.has(key(row[3])));
      const reportRows = [...new Set([...headToHead, ...recent, ...matches])];
      const lines = reportRows.slice(0, 18).map(([, a, score, b, round, patch, date]) =>
        [date, round, a, score === '-' ? '该表暂无赛果' : score, b, patch || '补丁待核实'].join(' | '));
      const facts = ['正赛已记录补丁 ' + (patches.join('、') || '待核实')];
      const pair = headToHead[0];
      if (pair) facts.push(pair[6] + ' ' + pair[4] + ' ' + pair[1] + (pair[2] === '-' ? ' 对 ' : ' ' + pair[2] + ' ') + pair[3] + (pair[2] === '-' ? '（来源尚无赛果）' : ''));
      else if (target.size && recent.length) facts.push('本次列表未核实指定双方直接交手', ...recent.slice(0, 2).map(row => row[6] + ' ' + row[1] + ' ' + (row[2] === '-' ? '对' : row[2]) + ' ' + row[3]));
      else facts.push(lines[0]);
      return makeEvidence('schedule', scope + '正赛对阵与比赛补丁（Games of Legends）', matchUrl,
        '已记录小局所属补丁（按已完赛系列记录核对） ' + (patches.join('、') || '未知') + '\n' + lines.join('\n'), facts);
    }));
    jobs.push(get(championsUrl).then(html => {
      const table = rankTable(html, 'Champion', ['Champion', 'Picks', 'Bans', 'Wins', 'Losses', 'Winrate', 'BP%'], 18, 'Picks+Bans');
      if (!table) return;
      const facts = table.split('\n').slice(1).map(line => line.split(' | ')).filter(row => Number(row[1]) > 0).slice(0, 2)
        .map(([name, picks, bans, wins, , winrate]) => name + ' 选 ' + picks + '、禁 ' + bans + '，' + wins + '/' + picks + ' 胜（' + winrate + '）');
      return makeEvidence('champions', scope + '正赛英雄选禁和小局胜率（Games of Legends）', championsUrl, table, facts);
    }));
    jobs.push(teamPage!.then(html => {
      const table = rankTable(html, 'GD@15', ['Name', 'Games', 'Win rate', 'K:D', 'GD@15', 'GDM', 'DRA%', 'NASH%', 'DPM'], 24);
      if (!table) return;
      const facts = chooseTeams(table.split('\n').slice(1).map(line => line.split(' | ')), row => row[0], target, 3)
        .map(([name, games, winrate, , gold15, , dragon, baron]) => name + ' ' + games + ' 局（胜率 ' + winrate +
          '，15分钟经济差 ' + gold15 + '，小龙控制率 ' + dragon + '%、大龙控制率 ' + baron + '%）');
      return { ...makeEvidence('teams', scope + '正赛战队表现（Games of Legends）', teamsUrl, table, facts), teamsCovered: table.split('\n').slice(1).map(line => key(line.split(' | ')[0])) };
    }));
  } else {
    for (const kind of ['teams', 'champions'] as const) jobs.push(pulseRows(kind, league, year, signal).then(data => {
      if (!data.length) return;
      const sample = kind === 'teams' ? data.slice(0, 22).map(({ teamname, games, wins, winrate, gd15, kd, dragons, barons, towers }) =>
        ({ teamname, games, wins, winrate, gd15, kd, dragons, barons, towers })) :
        data.slice(0, 18).map(({ champion, games, wins, winrate, presence }) => ({ champion, games, wins, winrate, presence }));
      const facts = kind === 'teams'
        ? chooseTeams(data, row => String(row.teamname), target, 3).map(row => row.teamname + ' ' + row.games + ' 局，15分钟经济差 ' + (row.gd15 ?? '未知') + '，场均小龙 ' + (row.dragons ?? '未知'))
        : data.slice(0, 2).map(row => row.champion + ' ' + row.games + ' 局、' + (row.wins ?? '未知') + ' 胜');
      return { ...makeEvidence(kind, scope + (kind === 'teams' ? '战队表现' : '职业赛英雄小局胜率') + '（PulseLoL 赛季汇总，可能跨补丁）',
        pulse + '&tab=' + kind, sample, facts), teamsCovered: kind === 'teams' ? data.map(row => key(String(row.teamname))) : undefined };
    }));
  }
  const settled = await Promise.allSettled(jobs);
  signal.throwIfAborted();
  return settled.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : []);
}


export function resolveLolQuestion(source: ContextMessage, messages: ContextMessage[]): string | undefined {
  if (isLolAnalysisQuestion(source.text)) return source.text;
  if (/CS2|DOTA|VALORANT|无畏契约|王者荣耀/i.test(source.text) ||
      !/八[强強]|四[强強]|半[决決][赛賽]|淘汰|赛程|賽程|赛果|赛况|数据|數據|再搜|重新搜|重新查|再查|继续|最新|补丁|英雄|选手|预测|分析|对阵/i.test(source.text)) return;
  const before = messages.filter(message => message.messageId !== source.messageId &&
    message.groupId === source.groupId && (message.userId === source.userId || message.isSelf) &&
    message.timestamp <= source.timestamp && source.timestamp - message.timestamp <= 30 * 60 * 1000);
  for (const previous of before.slice().reverse()) {
    const league = lolLeague(previous.text);
    if (!league) continue;
    const year = /20\d{2}/.exec(source.text)?.[0] ?? /20\d{2}/.exec(previous.text)?.[0] ?? '';
    return year + ' ' + league + ' ' + source.text;
  }
}
