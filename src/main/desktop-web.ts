import { classifySearchIntent } from './intent';
import { collectSportsResearch, isSportsQuestion } from './sports-research';
import { decodeXML, networkSettings, queryAllowed, requestText, searchPublicWeb, type WebResult } from './qq/public-search';

const genshin = /原神|genshin(?: impact)?/i;
const genshinVersion = /版本|卡池|前瞻|维护|維護|角色|主线|主線|剧情|劇情|魔神任务|魔神任務|活动|活動|\b\d{1,2}\.\d{1,2}\b/i;
const officialNews = 'https://act-api-takumi-static.mihoyo.com/content_v2_user/app/16471662a82d418a/getContentList';

function exactVersion(version: string): RegExp {
  return new RegExp('(?<![\\d.])' + version.replace('.', '\\.') + '(?![\\d.])');
}

export function shouldSearchDesktopWeb(query: string): boolean {
  const intent = classifySearchIntent(query);
  return ['web', 'sports', 'genshin'].includes(intent.kind) && queryAllowed(intent.query);
}

export function shouldSearchOnKnowledgeMiss(query: string, hasRelevantEvidence: boolean): boolean {
  return !hasRelevantEvidence && query.length >= 4 && queryAllowed(query) && classifySearchIntent(query).kind === 'knowledge';
}

async function searchGenshinAnnouncements(query: string, signal: AbortSignal): Promise<WebResult[]> {
  const version = /\b(\d{1,2}\.\d{1,2})(?![.\d])/.exec(query)?.[1];
  const matchingVersion = version ? exactVersion(version) : undefined;
  const results = await Promise.allSettled([721, 719].map(async channel => {
    const url = new URL(officialNews);
    url.search = new URLSearchParams({ iAppId: '43', iChanId: String(channel), iPageSize: '12', iPage: '1', sLangKey: 'zh-cn' }).toString();
    const response = JSON.parse(await requestText(url, signal, { cache: 'no-store' }));
    if (response.retcode !== 0 || !Array.isArray(response.data?.list)) return [];
    return response.data.list.flatMap((item: Record<string, unknown>): WebResult[] => {
      const { sTitle, sContent, iInfoId, dtStartTime } = item;
      if (typeof sTitle !== 'string' || typeof sContent !== 'string' || !Number.isSafeInteger(iInfoId)) return [];
      if (!/版本更新说明|版本更新维护|活动速递|祈愿|版本活动|更新内容/.test(sTitle)) return [];
      if (matchingVersion && !matchingVersion.test(sTitle + ' ' + decodeXML(sContent).slice(0, 1200))) return [];
      const article = decodeXML(sContent.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')).slice(0, 10500);
      if (article.length < 80) return [];
      return [{ title: sTitle, url: `https://ys.mihoyo.com/main/news/detail/${iInfoId}`,
        snippet: article.slice(0, 650), pageContent: article, publishedAt: typeof dtStartTime === 'string' ? dtStartTime : undefined }];
    });
  }));
  signal.throwIfAborted();
  const byUrl = new Map<string, WebResult>();
  for (const batch of results) if (batch.status === 'fulfilled') for (const item of batch.value) byUrl.set(item.url, item);
  const sorted = [...byUrl.values()].sort((a, b) => {
    const announcement = (item: WebResult) => Number(/版本更新说明|更新内容/.test(item.title));
    return announcement(b) - announcement(a) || (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '');
  });
  const latest = !version && /\b(\d{1,2}\.\d{1,2})\b/.exec(sorted[0]?.title ?? '')?.[1];
  return (latest ? sorted.filter(item => exactVersion(latest).test(item.title + ' ' + item.snippet)) : sorted).slice(0, 3);
}

export async function collectDesktopWebEvidence(query: string, signal: AbortSignal): Promise<WebResult[]> {
  if (!queryAllowed(query)) return [];
  let hasSearchKey: boolean;
  try {
    const settings = networkSettings();
    if (!settings.enabled) return [];
    hasSearchKey = Boolean(settings.tavilyApiKey);
  } catch { return []; }
  if (isSportsQuestion(query)) return (await collectSportsResearch(query, signal)).sources;
  const forGenshin = genshin.test(query) && genshinVersion.test(query);
  const version = /\b(\d{1,2}\.\d{1,2})(?![.\d])/.exec(query)?.[1];
  const publicQuery = query;
  const [search, official] = await Promise.all([
    searchPublicWeb(publicQuery, signal, 'general', true),
    forGenshin ? searchGenshinAnnouncements(query, signal) : Promise.resolve([]),
  ]);
  const keywords = query.replace(/^(?:请问|帮我查一下|查一下|请介绍|请解释|请联网搜索|什么是)\s*/u, '')
    .replace(/(?:是什么|是什么意思|有哪些|是[谁誰]|的原理)[？?。！!\s]*$/u, '').trim();
  let candidates = search.results;
  if (!forGenshin && !hasSearchKey && keywords.length >= 3 && keywords !== query.trim()) {
    const followup = await searchPublicWeb(keywords, signal, 'general', true);
    candidates = [...candidates, ...followup.results];
  }
  // Short fact questions often produce dictionary pages for a single character.
  // Require topic overlap and rank title matches above snippets.
  if (!forGenshin && /^[\p{L}\p{N} \-]{2,32}$/u.test(keywords) && keywords !== query.trim()) {
    const terms = new Set(keywords.toLowerCase().match(/[a-z0-9][a-z0-9-]{1,}/g) ?? []);
    for (const word of keywords.match(/\p{Script=Han}+/gu) ?? []) {
      for (let i = 0; i < word.length - 1; i++) terms.add(word.slice(i, i + 2));
    }
    if (terms.size) {
      const score = (value: string) => {
        const lower = value.toLowerCase();
        return Number(lower.includes(keywords.toLowerCase())) * 3 +
          [...terms].filter(term => lower.includes(term)).length;
      };
      candidates = candidates.map(item => ({ item, score: score(item.title) * 3 + score(item.snippet) }))
        .filter(entry => entry.score > 0).sort((a, b) => b.score - a.score).map(entry => entry.item);
    }
  }
  const seen = new Set(official.map(item => item.url));
  const external = candidates.filter(item => {
    if (seen.has(item.url)) return false;
    const text = item.title + ' ' + item.snippet;
    if (forGenshin && (!genshin.test(text) || (version && !exactVersion(version).test(text)))) return false;
    seen.add(item.url);
    return true;
  });
  const hosts = new Set<string>();
  const diverse = external.filter(item => {
    const hostname = new URL(item.url).hostname;
    if (hosts.has(hostname)) return false;
    hosts.add(hostname);
    return true;
  });
  return [...official, ...diverse, ...external.filter(item => !diverse.includes(item))].slice(0, 6);
}
