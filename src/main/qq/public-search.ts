import fs from 'node:fs';
import path from 'node:path';
import { isIP } from 'node:net';
import { app } from 'electron';
import { z } from 'zod';
import { validCoordinates } from './dining-location';
import type { DiningChoice } from './dining-adoption';

const settingsSchema = z.object({ enabled: z.boolean().default(true), tavilyApiKey: z.string().max(300).default(''), amapApiKey: z.string().max(300).default('') });
export function networkSettings() {
  const file = path.join(app.getAppPath(), 'qq-network.json');
  const settings = settingsSchema.parse(fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : {});
  return { ...settings, tavilyApiKey: process.env.TAVILY_API_KEY || settings.tavilyApiKey, amapApiKey: process.env.AMAP_WEB_SERVICE_KEY || process.env.AMAP_API_KEY || settings.amapApiKey };
}
export type WebResult = { title: string; url: string; snippet: string; publishedAt?: string };
export type SearchResult = { status: 'ok' | 'unavailable'; provider: string; checkedAt: string; query: string; results: WebResult[]; note: string };
function beijingNow(): string { return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium' }).format(new Date()) + ' +08:00'; }
export function safePublicURL(value: string): string | undefined {
  try {
    if (value.length > 900) return;
    const u = new URL(value), host = u.hostname.toLowerCase();
    decodeURI(u.pathname);
    if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password || u.port || isIP(host.replace(/^\[|\]$/g, '')) || !host.includes('.') || /(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(host)) return;
    return u.href;
  } catch { return; }
}
function decodeXML(text: string): string {
  return text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&#(x[\da-f]+|\d+);/gi, (_, n: string) => {
    const code = n[0].toLowerCase() === 'x' ? parseInt(n.slice(1), 16) : Number(n); return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  }).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}
export function parseSearchRSS(xml: string): WebResult[] {
  if (!/<rss\b/i.test(xml)) return [];
  const tag = (item: string, name: string) => decodeXML(new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/' + name + '>', 'i').exec(item)?.[1] ?? '');
  const results: WebResult[] = [];
  for (const match of xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)) {
    const item = match[1], url = safePublicURL(tag(item, 'link')), title = tag(item, 'title');
    if (!url || !title || results.some(old => old.url === url)) continue;
    const publishedAt = tag(item, 'pubDate');
    results.push({ title: title.slice(0, 180), url, snippet: tag(item, 'description').slice(0, 650), ...(publishedAt ? { publishedAt: publishedAt.slice(0, 100) } : {}) });
    if (results.length >= 3) break;
  }
  return results;
}
async function requestText(url: string | URL, signal: AbortSignal, init: RequestInit = {}): Promise<string> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
  let destination = new URL(url), response: Response;
  for (let hop = 0; ; hop++) {
    response = await fetch(destination, { ...init, redirect: 'manual', signal: deadline });
    if (![301,302,303,307,308].includes(response.status)) break;
    const location = response.headers.get('location');
    if (!location || hop >= 3) throw new Error('QQ_NETWORK_REDIRECT');
    const next = new URL(location, destination);
    const bing = ['www.bing.com','cn.bing.com'];
    if (next.protocol !== 'https:' || next.username || next.password || next.port || !(next.origin === destination.origin || (bing.includes(destination.hostname) && bing.includes(next.hostname)))) throw new Error('QQ_NETWORK_REDIRECT_DENIED');
    await response.body?.cancel(); destination = next;
  }
  if (!response.ok || !response.body) throw new Error('QQ_NETWORK_HTTP_ERROR');
  const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
  try { for (;;) { const part = await reader.read(); if (part.done) break; size += part.value.length; if (size > 1024 * 1024) throw new Error('QQ_NETWORK_TOO_LARGE'); chunks.push(part.value); } }
  finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks).toString('utf8');
}
function queryAllowed(query: string): boolean {
  return query.trim().length > 0 && query.length <= 220 && !/api[ _-]?key|access[ _-]?token|bearer\s|cookie|密码|密钥|私钥|身份证|银行卡|\b1[3-9]\d{9}\b|[A-Za-z]:[\\/]|file:\/\//i.test(query);
}
export function needsCurrentSearch(text: string): boolean {
  if (/本机|本機|桌面文件|桌面檔案|数据库|資料庫|截图|截圖|天气|天氣|气温|氣溫/.test(text)) return false;
  return /联网|聯網|网上|網上|搜一下|搜一搜|搜索|搜尋|新闻|新聞|热搜|熱搜|最新|实时|實時|赛程|賽程|比分|战报|戰報|对阵|對陣|(?:赛事|賽事|总决赛|總決賽).{0,30}(?:分析|结果|結果)|(?:分析|查询|查詢).{0,30}(?:赛事|賽事|总决赛|總決賽)/.test(text);
}
export function isRestaurantRequest(text: string): boolean { return /今天吃什么|今天吃什麼|吃点什么|吃點什麼|(?:推荐|推薦).{0,10}吃什么|(?:推荐|推薦).{0,10}吃什麼|(?:附近|周围|周圍).{0,12}(?:好吃|美食)|(?:早饭|午饭|晚饭|早飯|午飯|晚飯).{0,8}(?:推荐|推薦|吃什么|吃什麼)|附近.{0,8}(?:吃|餐厅|餐廳|饭店|飯店)|(?:推荐|推薦|找).{0,20}(?:餐厅|餐廳|饭店|飯店|店面|火锅店|火鍋店|烤肉店|吃饭|吃飯)/.test(text); }
export async function searchPublicWeb(query: string, signal: AbortSignal, topic: 'general' | 'news' = 'general'): Promise<SearchResult> {
  const base = { checkedAt: beijingNow(), query: query.slice(0, 220), results: [] as WebResult[] };
  const fail = (note: string): SearchResult => ({ ...base, status: 'unavailable', provider: 'none', note });
  if (!queryAllowed(query)) return fail('查询为空或包含不适合发送到搜索服务的凭据、联系方式或本机路径，未执行搜索。');
  try {
    const settings = networkSettings();
    if (!settings.enabled) return fail('机器人主人关闭了联网搜索。');
    if (settings.tavilyApiKey) {
      try {
        const data = JSON.parse(await requestText('https://api.tavily.com/search', signal, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + settings.tavilyApiKey }, body: JSON.stringify({ query, topic, max_results: 5, search_depth: 'basic', include_answer: false, include_raw_content: false, ...(topic === 'news' ? { time_range: 'week' } : {}) }) }));
        const results: WebResult[] = (Array.isArray(data.results) ? data.results : []).flatMap((r: any) => {
          const url = safePublicURL(String(r.url ?? '')); return url && r.title ? [{ title: String(r.title).slice(0, 180), url, snippet: String(r.content ?? '').slice(0, 650), ...(r.published_date ? { publishedAt: String(r.published_date).slice(0, 100) } : {}) }] : [];
        }).slice(0, 3);
        if (results.length) return { ...base, status: 'ok', provider: 'tavily', results, note: '搜索摘要是外部资料。检查文章发布日期、赛事年份和官方来源；检索时间不等于内容发布时间。未读取完整网页。' };
      } catch { signal.throwIfAborted(); }
    }
    const url = new URL('https://www.bing.com/search'); url.searchParams.set('format', 'rss'); url.searchParams.set('q', query);
    const relevant = (results: WebResult[]) => results.filter(r => {
      if (!/英雄联盟|英雄聯盟|全球总决赛|全球總決賽|\blol\b|worlds/i.test(query)) return true;
      const text = r.title + ' ' + r.snippet;
      const year = /20\d{2}/.exec(query)?.[0];
      return /英雄联盟|英雄聯盟|worlds|world championship|league of legends/i.test(text) && (!year || text.includes(year));
    });
    let results = relevant(parseSearchRSS(await requestText(url, signal)));
    if (!results.length && /英雄联盟|英雄聯盟|全球总决赛|全球總決賽|worlds/i.test(query)) {
      url.searchParams.set('q', 'Worlds ' + (/20\d{2}/.exec(query)?.[0] ?? '') + ' League of Legends Swiss stage schedule');
      results = relevant(parseSearchRSS(await requestText(url, signal)));
    }
    return results.length ? { ...base, status: 'ok', provider: 'bing-rss', results, note: '免Key搜索摘要可能过时或偏题，并非官方赛事数据。核对年份、发布日期和主办方，不足以确认的比分/抽签不得推测。Bing RSS非稳定API，失败时需配置Tavily。' } : fail('搜索没有返回可用结果，不能据此编造新闻、比分、对阵或店面。');
  } catch { signal.throwIfAborted(); return fail('搜索服务暂时不可用或本地配置有误，请稍后重试；可由主人配置Tavily搜索Key。'); }
}
export type RestaurantQuery = { city: string; area: string; cuisine: string; budgetPerPerson?: number; preferredRestaurants?: DiningChoice[]; location?: { longitude: number; latitude: number; label?: string } };
function poiNumber(value: unknown, max: number): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 && n <= max ? n : undefined;
}
function metresBetween(a: { longitude: number; latitude: number }, b: { longitude: number; latitude: number }): number {
  const rad = Math.PI / 180, lat = (b.latitude - a.latitude) * rad, lon = (b.longitude - a.longitude) * rad;
  const h = Math.sin(lat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(lon / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}
async function amapJSON(endpoint: '/v3/geocode/geo' | '/v3/place/around', key: string, params: Record<string, string>, signal: AbortSignal): Promise<any> {
  const url = new URL('https://restapi.amap.com' + endpoint);
  for (const [name, value] of Object.entries({ ...params, key, output: 'JSON' })) url.searchParams.set(name, value);
  return JSON.parse(await requestText(url, signal, { cache: 'no-store' }));
}
function amapFailure(data: any): string {
  const code = typeof data?.infocode === 'string' ? data.infocode : '';
  if (['10001', '10002', '10005', '10006', '10007', '10008', '10009', '10012', '10013'].includes(code)) return '高德服务鉴权或授权未通过，请主人核对Web服务Key、IP白名单和接口权限。';
  if (['10003', '10004', '10010', '10014', '10019', '10020', '10021', '10029', '10044'].includes(code)) return '高德查询额度或频率受限，请稍后再试或由主人检查额度。';
  return '这次高德地图没有返回可用结果，请稍后重试。';
}
export async function searchRestaurants(input: RestaurantQuery, signal: AbortSignal): Promise<Record<string, unknown>> {
  signal.throwIfAborted();
  const checkedAt = beijingNow(), settings = networkSettings();
  const fail = (message: string, extra = {}) => ({ status: 'unavailable', checkedAt, provider: 'amap', message, ...extra });
  if (!settings.enabled) return fail('联网搜索已关闭。');
  if (!queryAllowed([input.city, input.area, input.cuisine].join(' '))) return fail('地点或口味为空、过长或包含凭据，本次未查询。');
  if (!settings.amapApiKey) return fail('尚未配置高德Web服务Key，不能核实附近5公里内的餐馆。');
  try {
    let centre = input.location ? validCoordinates(input.location.longitude, input.location.latitude) : undefined;
    let centreKind: 'shared-location' | 'landmark' = 'shared-location';
    let centreLabel = input.location?.label?.slice(0, 100) || '你本人分享的位置';
    if (input.location && !centre) return fail('分享的位置坐标无效，请重新发送位置卡片。');
    if (!centre) {
      if (!input.city.trim() || !input.area.trim()) return fail('请发一个QQ位置卡片，或提供城市和具体地标/店名。我会以该地点为中心查附近5公里的餐馆。', { needsLocation: true });
      const geo = await amapJSON('/v3/geocode/geo', settings.amapApiKey, { city: input.city, address: input.city + input.area }, signal);
      if (geo.status !== '1') return fail(amapFailure(geo));
      const geocodes = (Array.isArray(geo.geocodes) ? geo.geocodes : []).filter((g: any) => typeof g.location === 'string' && typeof g.formatted_address === 'string');
      // Province/city/district/administrative-centre matches cannot locate a nearby meal.
      if (geocodes.length !== 1 || !/^(?:兴趣点|门牌号|道路|道路交叉口|公交站点|地铁站点)$/.test(String(geocodes[0].level))) return fail('这个地点还不能唯一定位到具体地标，请发送QQ位置卡片，或补充更准确的地标/门牌。不会把整个城市当作你的位置。', { needsLocation: true });
      const [lon, lat] = geocodes[0].location.split(',');
      centre = validCoordinates(lon, lat); centreKind = 'landmark'; centreLabel = input.city + input.area;
      if (!centre) return fail('高德没有返回有效地标坐标，请改发位置卡片。', { needsLocation: true });
    }
    const data = await amapJSON('/v3/place/around', settings.amapApiKey, { location: `${centre.longitude.toFixed(6)},${centre.latitude.toFixed(6)}`, radius: '5000', types: '050000', keywords: /^(?:美食|餐馆|餐廳|餐厅)$/.test(input.cuisine) ? '' : input.cuisine, sortrule: 'distance', offset: '25', page: '1', extensions: 'all' }, signal);
    if (data.status !== '1' || !Array.isArray(data.pois)) return fail(amapFailure(data));
    signal.throwIfAborted();
    const restaurants: Array<Record<string, any>> = [];
    for (const p of data.pois.slice(0, 25)) {
      if (typeof p.name !== 'string' || !p.name.trim() || typeof p.address !== 'string' || !p.address.trim() || typeof p.location !== 'string') continue;
      if (!/^05\d{4}$/.test(String(p.typecode ?? '')) && !/餐饮|餐飲/.test(String(p.type ?? ''))) continue;
      const [lon, lat] = p.location.split(','), coordinates = validCoordinates(lon, lat);
      if (!coordinates) continue;
      const distance = metresBetween(centre, coordinates), apiDistance = poiNumber(p.distance, 10000000);
      if (distance > 5000 || (apiDistance !== undefined && apiDistance > 5000)) continue;
      const cost = poiNumber(p.biz_ext?.cost, 100000), rating = poiNumber(p.biz_ext?.rating, 5);
      if (input.budgetPerPerson && cost && cost > input.budgetPerPerson) continue;
      const name = p.name.trim().slice(0, 100), id = typeof p.id === 'string' && /^[A-Za-z\d]{1,40}$/.test(p.id) ? p.id : undefined;
      if (restaurants.some(old => (id && old.id === id) || (old.name === name && old.address.endsWith(p.address)))) continue;
      const point = new URL('https://uri.amap.com/marker');
      for (const [key, value] of Object.entries({ position: `${coordinates.longitude},${coordinates.latitude}`, name, coordinate: 'gaode', callnative: '1' })) point.searchParams.set(key, value);
      restaurants.push({ ...(id ? { id } : {}), name, address: [p.pname, p.cityname, p.adname, p.address].filter(v => typeof v === 'string').join(' ').slice(0, 220), category: typeof p.type === 'string' ? p.type.slice(0, 120) : '', distanceMeters: Math.round(distance), ...(cost ? { costPerPerson: cost } : {}), ...(rating ? { rating } : {}), source: '高德POI', url: point.href });
    }
    for (const p of restaurants) p.adoptedBefore = !!input.preferredRestaurants?.some(old => old.poiId ? old.poiId === p.id : old.name === p.name);
    restaurants.sort((a, b) => Number(b.adoptedBefore) - Number(a.adoptedBefore) || (b.rating ?? 0) - (a.rating ?? 0) || a.distanceMeters - b.distanceMeters);
    if (!restaurants.length) return fail('以你提供的地点为中心，5公里内暂未找到符合本次口味和已知预算的可核实餐馆。可以换个口味或预算；不会自动扩大范围。', { radiusMeters: 5000 });
    return { status: 'ok', checkedAt, provider: 'amap', radiusMeters: 5000, centreKind, centreLabel, cuisine: input.cuisine, budgetPerPerson: input.budgetPerPerson, restaurants: restaurants.slice(0, 6), note: '中心来自本人主动分享的位置/明确提供的地标，并非实时追踪手机。距离为地图坐标估算的直线距离，不是步行路程。按本次返回候选的地图参考评分优先、同分距离近优先；不是完整榜单。评分和人均以地图返回为准，缺失不补造。营业、价格与排队请到店前核实。' };
  } catch { signal.throwIfAborted(); return fail('这次高德请求超时或服务异常，请稍后重试。'); }
}
export function renderRestaurantResult(found?: Record<string, unknown>): string {
  if (!found) return '请先发一个QQ位置卡片，再@我说“今天吃什么”；也可以告诉我城市和具体地标、预算及口味。我会查这个地点周围5公里的实际餐馆。';
  const places = Array.isArray(found.restaurants) ? found.restaurants.slice(0, 6) as Array<Record<string, any>> : [];
  if (!places.length) return typeof found.message === 'string' ? found.message : '这次没查到可核实的附近餐馆，请补充位置或换个口味重试。';
  const label = found.centreKind === 'landmark' ? '你指定地标' : '你分享的位置';
  const budget = typeof found.budgetPerPerson === 'number' ? `，参考人均上限${found.budgetPerPerson}元（人均未知者需另行确认）` : '';
  return `以${label}为中心，附近5公里可以考虑这些${found.cuisine === '美食' ? '餐馆' : String(found.cuisine || '餐馆')}${budget}：\n` + places.map((p, i) => `${i + 1}. ${p.name}${p.adoptedBefore ? '（你之前采纳过，优先推荐）' : ''}\n直线距离约${p.distanceMeters < 1000 ? p.distanceMeters + '米' : (p.distanceMeters / 1000).toFixed(1) + '公里'}${p.rating ? '｜地图参考评分' + p.rating + '/5' : '｜评分未提供'}\n${p.costPerPerson ? '地图参考人均：' + p.costPerPerson + '元' : '人均：未提供'}\n地址：${p.address}`).join('\n\n');
}

export function restaurantChoices(found?: Record<string, unknown>): DiningChoice[] {
  return Array.isArray(found?.restaurants) ? found.restaurants.slice(0, 6).flatMap((p: any) => typeof p.name === 'string' ? [{ name: p.name.slice(0, 100), ...(typeof p.id === 'string' ? { poiId: p.id } : {}) }] : []) : [];
}
