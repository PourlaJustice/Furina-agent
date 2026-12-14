import { classifySearchIntent } from '../intent';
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
export type WebResult = { title: string; url: string; snippet: string; publishedAt?: string; pageContent?: string };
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
export function decodeXML(text: string): string {
  return text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&#(x[\da-f]+|\d+);/gi, (_, n: string) => {
    const code = n[0].toLowerCase() === 'x' ? parseInt(n.slice(1), 16) : Number(n); return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  }).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}
export function parseSearchRSS(xml: string, limit = 3): WebResult[] {
  if (!/<rss\b/i.test(xml)) return [];
  const tag = (item: string, name: string) => decodeXML(new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/' + name + '>', 'i').exec(item)?.[1] ?? '');
  const results: WebResult[] = [];
  for (const match of xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)) {
    const item = match[1], url = safePublicURL(tag(item, 'link')), title = tag(item, 'title');
    if (!url || !title || results.some(old => old.url === url)) continue;
    const publishedAt = tag(item, 'pubDate');
    results.push({ title: title.slice(0, 180), url, snippet: tag(item, 'description').slice(0, 650), ...(publishedAt ? { publishedAt: publishedAt.slice(0, 100) } : {}) });
    if (results.length >= limit) break;
  }
  return results;
}
export async function requestText(url: string | URL, signal: AbortSignal, init: RequestInit = {}): Promise<string> {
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
export function queryAllowed(query: string): boolean {
  return query.trim().length > 0 && query.length <= 260 && !/api[ _-]?key|access[ _-]?token|bearer\s|cookie|密码|密钥|私钥|身份证|银行卡|\b1[3-9]\d{9}\b|[A-Za-z]:[\\/]|file:\/\//i.test(query);
}
export function needsCurrentSearch(text: string): boolean {
  const intent = classifySearchIntent(text);
  return (intent.kind === 'web' || intent.kind === 'sports' || intent.kind === 'genshin') && queryAllowed(intent.query);
}
export function isRestaurantRequest(text: string): boolean { return /今天吃什么|今天吃什麼|吃点什么|吃點什麼|(?:推荐|推薦).{0,10}吃什么|(?:推荐|推薦).{0,10}吃什麼|(?:附近|周围|周圍|周边|周邊).{0,12}(?:好吃|美食)|(?:早饭|午饭|晚饭|早飯|午飯|晚飯).{0,8}(?:推荐|推薦|吃什么|吃什麼)|(?:附近|周边|周邊).{0,12}(?:吃|餐厅|餐廳|餐[馆館]|饭店|飯店|吃饭)|(?:推荐|推薦|找|哪家).{0,20}(?:餐厅|餐廳|餐[馆館]|饭店|飯店|店面|火锅店|火鍋店|烤肉店|吃饭|吃飯)|(?:有没有|有沒有|哪里有|哪裡有|哪有|有啥|有什么|有什麼|推荐|推薦|找).{0,15}(?:好吃|美食|抓饭|抓飯|新疆菜|拌面|拌麵|大盘鸡|大盤雞)|(?:好吃|抓饭|抓飯).{0,8}(?:店|推荐|推薦|哪里|哪裡)/.test(text); }
export async function searchPublicWeb(query: string, signal: AbortSignal, topic: 'general' | 'news' = 'general', withPageContent = false): Promise<SearchResult> {
  const base = { checkedAt: beijingNow(), query: query.slice(0, 220), results: [] as WebResult[] };
  const fail = (note: string): SearchResult => ({ ...base, status: 'unavailable', provider: 'none', note });
  if (!queryAllowed(query)) return fail('查询为空或包含不适合发送到搜索服务的凭据、联系方式或本机路径，未执行搜索。');
  try {
    const settings = networkSettings();
    if (!settings.enabled) return fail('机器人主人关闭了联网搜索。');
    if (settings.tavilyApiKey) {
      try {
        const data = JSON.parse(await requestText('https://api.tavily.com/search', signal, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + settings.tavilyApiKey }, body: JSON.stringify({ query, topic, max_results: 5, search_depth: 'basic', include_answer: false, include_raw_content: withPageContent, ...(topic === 'news' ? { time_range: 'week' } : {}) }) }));
        const results: WebResult[] = (Array.isArray(data.results) ? data.results : []).flatMap((r: any) => {
          const url = safePublicURL(String(r.url ?? '')); return url && r.title ? [{ title: String(r.title).slice(0, 180), url, snippet: String(r.content ?? '').slice(0, 650), ...(withPageContent && typeof r.raw_content === 'string' ? { pageContent: r.raw_content.slice(0, 3200) } : {}), ...(r.published_date ? { publishedAt: String(r.published_date).slice(0, 100) } : {}) }] : [];
        }).slice(0, withPageContent ? 5 : 3);
        if (results.length) return { ...base, status: 'ok', provider: 'tavily', results, note: '搜索摘要是外部资料。检查文章发布日期、赛事年份和官方来源；检索时间不等于内容发布时间。pageContent 为搜索服务提供的网页正文摘录，缺失时仅有摘要。' };
      } catch { signal.throwIfAborted(); }
    }
    const url = new URL('https://www.bing.com/search'); url.searchParams.set('format', 'rss'); url.searchParams.set('q', query);
    const results = parseSearchRSS(await requestText(url, signal, { cache: 'no-store' }), withPageContent ? 8 : 3);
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
async function amapJSON(endpoint: '/v3/geocode/geo' | '/v3/place/around' | '/v3/place/text', key: string, params: Record<string, string>, signal: AbortSignal): Promise<any> {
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
function withinMapRegion(adcode: unknown, region: string): boolean {
  if (!region) return true;
  const prefix = region.endsWith('0000') ? region.slice(0, 2) : region.endsWith('00') ? region.slice(0, 4) : region;
  return typeof adcode === 'string' && adcode.startsWith(prefix);
}
function landmarkMatches(pois: any[], name: string): any[] {
  const compact = (value: string) => value.normalize('NFKC').replace(/[()，,、\s]/g, '').replace(/地铁站|地鐵站/g, '站');
  const exact = pois.filter(p => compact(p.name) === compact(name));
  if (exact.length) return exact;
  const related = pois.filter(p => {
    let query = compact(name);
    for (const part of [p.pname, p.cityname, p.adname]) {
      if (typeof part !== 'string') continue;
      const full = compact(part);
      const short = full.replace(/[省市区區县縣]$/u, '');
      if (short.length < 2) continue;
      if (query.startsWith(full)) query = query.slice(full.length);
      else if (query.startsWith(short)) query = query.slice(short.length);
    }
    return query.length >= 3 && compact(p.name).includes(query);
  });
  if (!related.length) return [];
  // A station search includes station entrances. An explicitly requested exit
  // keeps its number/direction, while a station query selects station POIs.
  if (/地铁|地鐵/.test(name) && !/(?:[A-Z]\d*|出口|出入口|门|門|口)$/i.test(name)) {
    const stations = related.filter(p => typeof p.type === 'string' && p.type.split(';').at(-1) === '地铁站');
    if (stations.length) return stations;
  }
  // Highde returns a parent POI together with its entrances/faculties. Use the
  // common parent when all returned points are in that family.
  const parent = related.find(p => typeof p.id === 'string' && related.length > 1
    && related.every(other => other.id === p.id || other.parent === p.id));
  return parent ? [parent] : related;
}
export async function searchRestaurants(input: RestaurantQuery, signal: AbortSignal): Promise<Record<string, unknown>> {
  signal.throwIfAborted();
  const checkedAt = beijingNow(), settings = networkSettings();
  const fail = (message: string, extra = {}) => ({ status: 'unavailable', checkedAt, provider: 'amap', message, ...extra });
  if (!settings.enabled) return fail('联网搜索已关闭。');
  if (!queryAllowed([input.city, input.area, input.cuisine].join(' '))) return fail('地点或口味为空、过长或包含凭据，本次未查询。');
  if (!settings.amapApiKey) return fail('尚未配置高德Web服务Key，暂时不能查询实际餐馆。');
  try {
    let centre = input.location ? validCoordinates(input.location.longitude, input.location.latitude) : undefined;
    let centreKind: 'shared-location' | 'landmark' | 'city' = 'shared-location';
    let centreLabel = input.location?.label?.slice(0, 100) || '你本人分享的位置';
    let cityCode = '';
    if (input.location && !centre) return fail('分享的位置坐标无效，请重新发送位置卡片。');
    if (!centre) {
      if (!input.city.trim() && !input.area.trim()) return fail('想查哪个城市或地标？例如“临沂市的抓饭店”“威海山东大学附近吃什么”，也可以分享QQ位置卡片。', { needsLocation: true });
      if (input.city.trim()) {
        const cityGeo = await amapJSON('/v3/geocode/geo', settings.amapApiKey, { city: input.city, address: input.city }, signal);
        if (cityGeo.status !== '1') return fail(amapFailure(cityGeo));
        const cities = (Array.isArray(cityGeo.geocodes) ? cityGeo.geocodes : []).filter((g: any) => /^(?:市|区县)$/.test(g.level) && /^\d{6}$/.test(g.adcode));
        if (cities.length !== 1) return fail('这个城市或区县名称还不够明确，请补充省市名称，例如“山东临沂市”。', { needsLocation: true });
        cityCode = cities[0].adcode;
        centreLabel = input.city.trim();
      }
      if (!input.area.trim()) {
        centreKind = 'city';
      } else {
        // Geocoding handles hierarchical addresses and villages that are not
        // POIs. Keep the full requested detail, including gate/exit identifiers.
        const geo = await amapJSON('/v3/geocode/geo', settings.amapApiKey, { ...(cityCode ? { city: cityCode } : {}), address: input.city + input.area }, signal);
        if (geo.status !== '1') return fail(amapFailure(geo));
        const compactAddress = (value: string) => value.normalize('NFKC').replace(/[()，,、\s]/g, '');
        const geocoded = Array.isArray(geo.geocodes) ? geo.geocodes : [];
        // Bare city names in a follow-up may arrive as an area. Only upgrade to city scope
        // when the geocoder actually identifies that same name as an administrative region.
        if (!cityCode) {
          const normalizeRegion = (value: string) => compactAddress(value).replace(/[市区區县縣旗]$/u, '');
          const requested = normalizeRegion(input.area);
          const regions = geocoded.filter((g: any) => /^(市|区县)$/.test(g.level) && /^\d{6}$/.test(g.adcode) &&
            [g.level === '市' ? g.city : g.district, g.formatted_address].some(value =>
              typeof value === 'string' && normalizeRegion(value) === requested));
          if (regions.length === 1) {
            cityCode = regions[0].adcode;
            centreKind = 'city';
            centreLabel = input.area;
          }
        }
        const geocodes = geocoded.filter((g: any) => typeof g.location === 'string'
          && typeof g.formatted_address === 'string' && compactAddress(g.formatted_address).includes(compactAddress(input.area))
          && typeof g.level === 'string' && g.level && !['国家', '省', '市', '区县'].includes(g.level) && withinMapRegion(g.adcode, cityCode));
        if (cityCode && geocodes.length === 1) {
          const [lon, lat] = geocodes[0].location.split(',');
          centre = validCoordinates(lon, lat);
          centreLabel = geocodes[0].formatted_address;
        }
        if (!centre && centreKind !== 'city') {
          const places = await amapJSON('/v3/place/text', settings.amapApiKey, { keywords: input.area, ...(cityCode ? { city: cityCode, citylimit: 'true' } : {}), children: '1', offset: '10', page: '1', extensions: 'all' }, signal);
          if (places.status !== '1') return fail(amapFailure(places));
          const candidates = (Array.isArray(places.pois) ? places.pois : []).filter((p: any) => {
            if (typeof p.name !== 'string' || typeof p.location !== 'string' || !withinMapRegion(p.adcode, cityCode)) return false;
            const [lon, lat] = p.location.split(',');
            return !!validCoordinates(lon, lat);
          });
          const matches = landmarkMatches(candidates, input.area);
          if (matches.length > 1) {
            const choices = matches.slice(0, 5).map((p: any) => [p.name, p.cityname, p.adname, typeof p.address === 'string' ? p.address : ''].filter(Boolean).join(' '));
            return fail('找到多个同名或相近地标，请指定其中一个或补充区县、校区名。\n' + choices.join('\n'), { needsLocation: true, candidates: choices });
          }
          if (matches.length === 1) {
            const [lon, lat] = matches[0].location.split(',');
            centre = validCoordinates(lon, lat);
            centreLabel = [matches[0].cityname, matches[0].name].filter(Boolean).join(' ');
          }
        }
        if (!centre && centreKind !== 'city') return fail('没有找到明确的地标，请补充城市、区县或完整地标名，例如校区、车站或商场名称。', { needsLocation: true });
        if (centre) centreKind = 'landmark';
      }
    }
    const keywords = /^(?:美食|餐馆|餐廳|餐厅)$/.test(input.cuisine) ? '' : input.cuisine;
    let data;
    if (centreKind === 'city') {
      data = await amapJSON('/v3/place/text', settings.amapApiKey, { city: cityCode, citylimit: 'true', types: '050000', keywords, offset: '25', page: '1', extensions: 'all' }, signal);
    } else {
      if (!centre) return fail('请补充明确的城市或地标。', { needsLocation: true });
      data = await amapJSON('/v3/place/around', settings.amapApiKey, { location: `${centre.longitude.toFixed(6)},${centre.latitude.toFixed(6)}`, radius: '5000', types: '050000', keywords, sortrule: 'distance', offset: '25', page: '1', extensions: 'all' }, signal);
    }
    if (data.status !== '1' || !Array.isArray(data.pois)) return fail(amapFailure(data));
    signal.throwIfAborted();
    const restaurants: Array<Record<string, any>> = [];
    for (const p of data.pois.slice(0, 25)) {
      if (typeof p.name !== 'string' || !p.name.trim() || typeof p.address !== 'string' || !p.address.trim() || typeof p.location !== 'string') continue;
      if (!/^05\d{4}$/.test(String(p.typecode ?? '')) && !/餐饮|餐飲/.test(String(p.type ?? ''))) continue;
      const [lon, lat] = p.location.split(','), coordinates = validCoordinates(lon, lat);
      if (!coordinates) continue;
      const distance = centre ? metresBetween(centre, coordinates) : undefined, apiDistance = poiNumber(p.distance, 10000000);
      if (centreKind !== 'city' && (distance === undefined || distance > 5000 || (apiDistance !== undefined && apiDistance > 5000))) continue;
      if (centreKind === 'city' && !withinMapRegion(p.adcode, cityCode)) continue;
      const cost = poiNumber(p.biz_ext?.cost, 100000), rating = poiNumber(p.biz_ext?.rating, 5);
      if (input.budgetPerPerson && cost && cost > input.budgetPerPerson) continue;
      const name = p.name.trim().slice(0, 100), id = typeof p.id === 'string' && /^[A-Za-z\d]{1,40}$/.test(p.id) ? p.id : undefined;
      if (restaurants.some(old => (id && old.id === id) || (old.name === name && old.address.endsWith(p.address)))) continue;
      const point = new URL('https://uri.amap.com/marker');
      for (const [key, value] of Object.entries({ position: `${coordinates.longitude},${coordinates.latitude}`, name, coordinate: 'gaode', callnative: '1' })) point.searchParams.set(key, value);
      restaurants.push({ ...(id ? { id } : {}), name, address: [p.pname, p.cityname, p.adname, p.address].filter(v => typeof v === 'string').join(' ').slice(0, 220), category: typeof p.type === 'string' ? p.type.slice(0, 120) : '', ...(distance === undefined ? {} : { distanceMeters: Math.round(distance) }), ...(cost ? { costPerPerson: cost } : {}), ...(rating ? { rating } : {}), source: '高德POI', url: point.href });
    }
    for (const p of restaurants) p.adoptedBefore = !!input.preferredRestaurants?.some(old => old.poiId ? old.poiId === p.id : old.name === p.name);
    restaurants.sort((a, b) => Number(b.adoptedBefore) - Number(a.adoptedBefore) || (b.rating ?? 0) - (a.rating ?? 0) || (a.distanceMeters ?? 0) - (b.distanceMeters ?? 0));
    const scope = centreKind === 'city' ? { city: centreLabel } : { radiusMeters: 5000 };
    if (!restaurants.length) return fail(`在${centreKind === 'city' ? centreLabel + '范围' : centreLabel + '周围5公里'}内暂未找到符合本次口味和已知预算的餐馆。可以换个口味、预算或更具体的地点。`, scope);
    return { status: 'ok', checkedAt, provider: 'amap', ...scope, centreKind, centreLabel, cuisine: input.cuisine, budgetPerPerson: input.budgetPerPerson, restaurants: restaurants.slice(0, 6) };
  } catch { signal.throwIfAborted(); return fail('这次高德请求超时或服务异常，请稍后重试。'); }
}
export function renderRestaurantResult(found?: Record<string, unknown>): string {
  if (!found) return '告诉我想查的城市或地标、预算及口味，例如“临沂市找抓饭”“威海山东大学附近吃什么”。也可以分享QQ位置卡片。';
  const places = Array.isArray(found.restaurants) ? found.restaurants.slice(0, 6) as Array<Record<string, any>> : [];
  if (!places.length) return typeof found.message === 'string' ? found.message : '这次没查到可核实的附近餐馆，请补充位置或换个口味重试。';
  const label = found.centreKind === 'landmark' ? String(found.centreLabel || '你指定的地标') : '你分享的位置';
  const budget = typeof found.budgetPerPerson === 'number' ? `，参考人均上限${found.budgetPerPerson}元（人均未知者需另行确认）` : '';
  const heading = found.centreKind === 'city' ? `在${found.centreLabel}找到这些` : `以${label}为中心，附近5公里可以考虑这些`;
  return heading + (found.cuisine === '美食' ? '餐馆' : String(found.cuisine || '美食') + '相关餐馆') + budget + '\n' + places.map((p, i) => {
    const distance = typeof p.distanceMeters === 'number' ? '直线距离约' + (p.distanceMeters < 1000 ? p.distanceMeters + '米' : (p.distanceMeters / 1000).toFixed(1) + '公里') + '｜' : '';
    return `${i + 1}. ${p.name}${p.adoptedBefore ? '（你之前采纳过，优先推荐）' : ''}\n${distance}${p.rating ? '地图参考评分' + p.rating + '/5' : '评分未提供'}\n${p.costPerPerson ? '地图参考人均 ' + p.costPerPerson + '元' : '人均未提供'}\n地址 ${p.address}`;
  }).join('\n\n');
}

export function restaurantChoices(found?: Record<string, unknown>): DiningChoice[] {
  return Array.isArray(found?.restaurants) ? found.restaurants.slice(0, 6).flatMap((p: any) => typeof p.name === 'string' ? [{ name: p.name.slice(0, 100), ...(typeof p.id === 'string' ? { poiId: p.id } : {}) }] : []) : [];
}
