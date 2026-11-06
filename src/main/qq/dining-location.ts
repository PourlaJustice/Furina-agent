import type { ContextMessage, Segment } from './group-context';

export type SharedLocation = { longitude: number; latitude: number; label: string; source: 'qq-location' | 'qq-map-card' };
export function validCoordinates(longitude: unknown, latitude: unknown): { longitude: number; latitude: number } | undefined {
  const numeric = (value: unknown) => typeof value === 'number' ? value : typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) : NaN;
  const lon = numeric(longitude), lat = numeric(latitude);
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || lon < -180 || lon > 180 || lat < -90 || lat > 90 || (lon === 0 && lat === 0)) return;
  return { longitude: lon, latitude: lat };
}
export function sharedLocation(segments: Segment[]): SharedLocation | undefined {
  for (const segment of segments.slice(0, 100)) {
    if (segment.type === 'location') {
      const coordinates = validCoordinates(segment.data.lon, segment.data.lat);
      if (coordinates) return { ...coordinates, label: typeof segment.data.title === 'string' ? segment.data.title.slice(0, 100) : '本人分享的位置', source: 'qq-location' };
    }
    if (segment.type !== 'json' || typeof segment.data.data !== 'string' || segment.data.data.length > 20000) continue;
    try {
      const card = JSON.parse(segment.data.data);
      if (card?.app !== 'com.tencent.map') continue;
      const place = card.meta?.['Location.Search'];
      const coordinates = validCoordinates(place?.lng ?? place?.lon, place?.lat);
      if (coordinates) return { ...coordinates, label: typeof place.name === 'string' ? place.name.slice(0, 100) : '本人分享的位置', source: 'qq-map-card' };
    } catch { /* Unsupported card payload is data, never executable code or a fetch URL. */ }
  }
  return;
}
export function requesterLocation(messages: ContextMessage[], group: string, requester: string, sourceId: string, now = Date.now()): SharedLocation | undefined {
  const source = messages.findIndex(m => m.groupId === group && m.userId === requester && m.messageId === sourceId && !m.isSelf);
  if (source < 0) return;
  const own = messages.slice(Math.max(0, source - 9), source + 1).filter(m => m.groupId === group && m.userId === requester && !m.isSelf && now - m.timestamp >= -60000 && now - m.timestamp <= 15 * 60000);
  return own.slice().reverse().find(m => m.location)?.location;
}
export function diningOptions(text: string): { cuisine: string; budgetPerPerson?: number } {
  const choices = /火锅|火鍋|烤肉|烧烤|燒烤|面馆|麵館|拉面|拉麵|米线|米線|麻辣烫|麻辣燙|日料|寿司|壽司|川菜|粤菜|粵菜|湘菜|东北菜|東北菜|西餐|汉堡|漢堡|披萨|披薩|饺子|餃子|包子|早餐|甜品|蛋糕|咖啡|素食/g;
  const matches = [...text.matchAll(choices)].filter(m => !/(?:不吃|不想吃|不要吃|别吃|別吃|不喜欢|不喜歡|不想|不要|别|別)$/.test(text.slice(Math.max(0, m.index! - 5), m.index)));
  const cuisine = matches.at(-1)?.[0] ?? '美食';
  const match = /(?:人均|预算|預算|每人|不超过|不超過)\s*[¥￥]?\s*(\d{1,5})(?:\s*元)?/.exec(text);
  const budget = match ? Number(match[1]) : undefined;
  return { cuisine, ...(budget && budget <= 10000 ? { budgetPerPerson: budget } : {}) };
}
