import { requestText, type WebResult } from './qq/public-search';

// Provider routes, never match results. Unknown competitions continue through web discovery.
const routes: Array<[RegExp, string]> = [
  [/\bWNBA\b/i, 'basketball/wnba'], [/\bNBA\b/i, 'basketball/nba'],
  [/\bNFL\b/i, 'football/nfl'], [/\bNHL\b/i, 'hockey/nhl'], [/\bMLB\b/i, 'baseball/mlb'],
  [/英超|Premier League|\bEPL\b/i, 'soccer/eng.1'], [/西甲|La Liga/i, 'soccer/esp.1'],
  [/德甲|Bundesliga/i, 'soccer/ger.1'], [/意甲|Serie A/i, 'soccer/ita.1'],
  [/法甲|Ligue 1/i, 'soccer/fra.1'], [/欧冠|歐冠|Champions League/i, 'soccer/uefa.champions'],
  [/\bATP\b/i, 'tennis/atp'], [/\bWTA\b/i, 'tennis/wta'],
];
function dateInQuestion(question: string): string {
  const now = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' }).format(new Date());
  const explicit = /\b(20\d{2})[年\-/](\d{1,2})[月\-/](\d{1,2})/.exec(question);
  if (explicit) {
    const date = [explicit[1], explicit[2].padStart(2, '0'), explicit[3].padStart(2, '0')].join('-');
    const parsed = Date.parse(date);
    if (Number.isFinite(parsed) && new Date(parsed).toISOString().startsWith(date)) return date;
  }
  const day = /明天|tomorrow/i.test(question) ? 1 : /昨天|yesterday/i.test(question) ? -1 : 0;
  return new Date(Date.parse(now) + day * 86400000).toISOString().slice(0, 10);
}
const slimStatus = (status: any) => ({ state: status?.type?.state, completed: status?.type?.completed,
  detail: status?.type?.detail, description: status?.type?.description, clock: status?.displayClock, period: status?.period });
const slimTeam = (side: any) => ({ name: side.team?.displayName ?? side.athlete?.displayName,
  abbreviation: side.team?.abbreviation, homeAway: side.homeAway, score: side.score,
  winner: side.winner, records: side.records?.slice(0, 2).map((r: any) => ({ name: r.name, summary: r.summary, type: r.type })),
  statistics: side.statistics?.slice(0, 25).map((s: any) => ({ name: s.name, displayValue: s.displayValue, label: s.label })) });

export async function collectSportsScoreboard(question: string, signal: AbortSignal): Promise<WebResult[]> {
  const route = routes.find(([pattern]) => pattern.test(question))?.[1];
  if (!route) return [];
  const year = /(?:19|20)\d{2}/.exec(question)?.[0];
  if (year && Number(year) !== new Date().getFullYear() && !/20\d{2}[年\-/]\d{1,2}[月\-/]\d{1,2}/.test(question)) return [];
  if (/下周|下週|上周|上週|下个月|下個月|下赛季|下賽季/.test(question) && !/20\d{2}[年\-/]\d{1,2}[月\-/]\d{1,2}/.test(question)) return [];
  const day = dateInQuestion(question);
  // ESPN's date is a provider calendar date; include the prior day for US evening games.
  const days = [day, new Date(Date.parse(day) - 86400000).toISOString().slice(0, 10)];
  const endpoint = `https://site.api.espn.com/apis/site/v2/sports/${route}/`;
  const budget = AbortSignal.any([signal, AbortSignal.timeout(16000)]);
  const boards = await Promise.allSettled(days.map(async date => {
    const url = endpoint + 'scoreboard?dates=' + date.replace(/-/g, '') + '&limit=100';
    const data = JSON.parse(await requestText(url, budget, { cache: 'no-store' }));
    const events = Array.isArray(data.events) ? data.events : [];
    return { url, events };
  }));
  signal.throwIfAborted();
  const found = new Map<string, any>();
  for (const item of boards) if (item.status === 'fulfilled') for (const event of item.value.events) {
    if (!/^\d+$/.test(String(event.id)) || !Number.isFinite(Date.parse(event.date))) continue;
    if (new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' }).format(new Date(event.date)) !== day) continue;
    found.set(String(event.id), event);
  }
  const events = [...found.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(0, 20);
  if (!events.length) return [];
  const result: WebResult[] = [{ title: `ESPN ${route} ${day} 北京时间赛程及即时状态`,
    url: endpoint + 'scoreboard?dates=' + day.replace(/-/g, ''),
    snippet: events.map(e => e.name).join('；').slice(0, 650),
    pageContent: JSON.stringify({ scope: `${day} 北京时间，包含前一服务商日历日；即时状态不是整日最终结果。scoreboard仅作当前状态来源，未完赛的score是进行中比分。`,
      requests: days.map(date => endpoint + 'scoreboard?dates=' + date.replace(/-/g, '')),
      events: events.map(e => ({ id: e.id, name: e.name, start: e.date, season: e.season,
        status: slimStatus(e.status), competitions: e.competitions?.slice(0, 1).map((c: any) => ({ status: slimStatus(c.status), venue: c.venue?.fullName,
          competitors: c.competitors?.slice(0, 2).map(slimTeam) })) })) }) }];
  const names = question.toLowerCase();
  const focus = events.filter(e => e.competitions?.some((c: any) => c.competitors?.some((s: any) =>
    [s.team?.abbreviation, s.team?.shortDisplayName, s.team?.displayName, s.athlete?.displayName].some(n => n && n.length > 2 && names.includes(n.toLowerCase())))));
  const details = await Promise.allSettled((focus.length ? focus : events).slice(0, 2).map(async event => {
    const api = endpoint + 'summary?event=' + event.id;
    const data = JSON.parse(await requestText(api, budget, { cache: 'no-store' }));
    if (!data.header && !data.boxscore) return;
    const text = JSON.stringify({ scope: '该场比赛数据，缺项不是零；进行中的数据会变化。',
      header: data.header ? { id: data.header.id, season: data.header.season,
        competitions: data.header.competitions?.map((c: any) => ({ date: c.date, status: slimStatus(c.status), competitors: c.competitors?.map(slimTeam) })) } : undefined,
      injuries: data.injuries?.map((t: any) => ({ team: t.team?.displayName,
        injuries: t.injuries?.map((i: any) => ({ name: i.athlete?.displayName, status: i.status, date: i.date })) })),
      gameInfo: { attendance: data.gameInfo?.attendance, venue: data.gameInfo?.venue?.fullName },
      boxscore: { teams: data.boxscore?.teams?.map((t: any) => ({ team: t.team?.displayName, statistics: t.statistics })),
        players: data.boxscore?.players?.map((t: any) => ({ team: t.team?.displayName,
          statistics: t.statistics?.map((s: any) => ({ names: s.names, labels: s.labels, athletes: s.athletes?.slice(0, 15).map((a: any) =>
            ({ name: a.athlete?.displayName, starter: a.starter, didNotPlay: a.didNotPlay, stats: a.stats })) })) })) } });
    return { title: 'ESPN 单场数据 ' + event.name, url: api, snippet: event.name, pageContent: text };
  }));
  signal.throwIfAborted();
  for (const detail of details) if (detail.status === 'fulfilled' && detail.value) result.push(detail.value);
  return result;
}
