import type { ContextMessage } from './group-context';
export type DiningChoice = { poiId?: string; name: string };
type Offer = { choices: DiningChoice[]; replyIds: string[]; at: number };
function normalizedName(value: string): string { return value.normalize('NFKC').replace(/[\s·•・]/g, '').toLowerCase(); }
export class DiningAdoptionWindow {
  private offers = new Map<string, Offer>();
  private key(group: string, user: string): string { return group + ':' + user; }
  offer(group: string, user: string, choices: DiningChoice[], replyIds: string[], at = Date.now()): void {
    this.prune(at);
    if (!replyIds.length) return;
    const clean = choices.slice(0, 6).filter(p => typeof p.name === 'string' && p.name.trim() && p.name.length <= 100).map(p => ({ name: p.name.trim(), ...(p.poiId && /^[A-Za-z\d]{1,40}$/.test(p.poiId) ? { poiId: p.poiId } : {}) }));
    if (clean.length) this.offers.set(this.key(group, user), { choices: clean, replyIds: replyIds.slice(0, 3), at });
    while (this.offers.size > 1000) this.offers.delete(this.offers.keys().next().value!);
  }
  selection(message: ContextMessage, now = Date.now()): DiningChoice | undefined {
    this.prune(now); const offer = this.offers.get(this.key(message.groupId, message.userId));
    if (!offer || message.isSelf || message.timestamp < offer.at - 1000 || now - message.timestamp > 120000 || message.timestamp - now > 60000) return;
    if (message.replyToMessageId && !offer.replyIds.includes(message.replyToMessageId)) return;
    const text = message.text.trim().replace(/^(?:芙宁娜|芙寧娜|芙芙)[，,：:\s]*/, '');
    if (!text || text.length > 160 || /[?？“”「」『』"]|不|没|沒|别|別|如果|假如|要是|曾经|曾經|以前|去年|上次|昨天|前天|之前|去过|去過|吃过|吃過|选过|選過|备选|備選|候选|候選|上班|兼职|兼職|面试|面試|路过|路過|避开|避開|离开|離開|以外|之外|或者|或是|还是|還是|要么|要麼|考虑|考慮|犹豫|猶豫|例如|他说|他說|她说|她說|你去|你吃|你选|你選|大家|他们|他們|她们|她們|吗|嗎|怎么样|怎麼樣|如何/.test(text)) return;
    const ordinalOnly = /^(?:那就|就|我选|我選)?第[1-6一二三四五六]家(?:吧|了|！|!|。|，|,)*$/.test(text);
    if (!ordinalOnly && !/^(?:(?:好[的呀啊]?|行|嗯)[，,！!。\s]*)?(?:那(?:我)?就|我(?:也)?(?:就|去|吃|选|選|选择|選擇|决定|決定)|(?:就|决定|決定)(?:去|吃|选|選|定|这|這|第)|选|選|采纳|採納)/.test(text)) return;
    const ordinals = [...text.matchAll(/第([1-6一二三四五六])家/g)].map(m => /\d/.test(m[1]) ? Number(m[1]) : '一二三四五六'.indexOf(m[1]) + 1);
    const unique = [...new Set(ordinals)];
    const names = offer.choices.filter(c => {
      const full = normalizedName(c.name), base = full.split(/[（(]/)[0];
      const own = normalizedName(text);
      const brand = normalizedName(c.name.split(/[·•・]/)[0].split(/[（(]/)[0]);
      return own.includes(full) || (base.length >= 2 && own.includes(base)) || (brand.length >= 2 && own.includes(brand));
    });
    if (unique.length > 1 || names.length > 1) return;
    if (unique.length === 1) { const choice = offer.choices[unique[0] - 1]; return choice && (!names.length || names[0] === choice) ? { ...choice } : undefined; }
    if (names.length === 1) return { ...names[0] };
    if (offer.choices.length === 1 && /就(?:去|吃|选|選)?(?:这家|這家|这个|這個|它)/.test(text)) return { ...offer.choices[0] };
    return;
  }
  clear(group: string, user: string): void { this.offers.delete(this.key(group, user)); }
  recalled(group: string, id: string): void { for (const [key, offer] of this.offers) if (key.startsWith(group + ':') && offer.replyIds.includes(id)) this.offers.delete(key); }
  private prune(now: number): void { for (const [key, offer] of this.offers) if (now - offer.at > 30 * 60000 || offer.at > now + 60000) this.offers.delete(key); }
}
