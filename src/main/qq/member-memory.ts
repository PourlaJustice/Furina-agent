import path from 'node:path';
import { app } from 'electron';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { V2Config } from './config';
import type { ContextMessage } from './group-context';
import type { HistoryCoverage } from './member-history';
import { readJSON, writeJSON } from './storage';
import { explicitRecall, relevanceFor, memoryExcerpt } from './memory-recall';
import { formatMemberCard } from './role-card';
import { DiningAdoptionWindow, type DiningChoice } from './dining-adoption';
import { reviewedCardSchema, loadReviewedCards, renderReviewedCard } from './reviewed-cards';
import type { AffinityCardInterests } from './affinity';

const kinds = ['preferred_name', 'like', 'dislike', 'current_topic', 'reply_preference'] as const;
const habits = {
  music: { text: '经常聊音乐或点歌', pattern: /音乐|音樂|歌曲|歌单|歌單|点歌|點歌|轻涟|輕漣|听歌|聽歌/ },
  food: { text: '经常聊美食和吃饭', pattern: /美食|吃饭|吃飯|火锅|火鍋|烤肉|甜点|甜點|蛋糕|餐厅|餐廳/ },
  humor: { text: '常用轻松玩笑活跃话题', pattern: /哈哈|笑死|绷不住|繃不住|好笑|乐子|樂子/ },
  tech: { text: '经常交流技术或制作话题', pattern: /代码|代碼|编程|程式|程序|程序|开发|開發|调试|調試|建模|绘画|繪畫/ },
  games: { text: '经常聊游戏', pattern: /游戏|遊戲|开黑|開黑|原神|英雄联盟|英雄聯盟|王者|上分/ },
  curious: { text: '习惯提问、追问原因', pattern: /为什么|為什麼|怎么|怎麼|如何|原理|解释|解釋|请问|請問/ },
  encouraging: { text: '多次用话语鼓励群友', pattern: /加油|辛苦了|做得好|别灰心|別灰心|慢慢来|慢慢來|你可以的/ },
  concise: { text: '表达过偏好简短回复', pattern: /简短|簡短|短一点|短一點|少说|少說|一句话|一句話/ },
  detailed: { text: '表达过偏好详细解释', pattern: /详细|詳細|展开|展開|一步步|具体步骤|具體步驟/ },
} as const;
type Habit = keyof typeof habits;
const evidenceSchema = z.object({ messageId: z.string().max(30), quote: z.string().min(1).max(240), at: z.number().finite() });
const factSchema = z.object({ id: z.string().max(40), kind: z.enum(kinds), text: z.string().min(1).max(240), evidence: z.array(evidenceSchema).min(1).max(3), updatedAt: z.number() });
const impressionSchema = z.object({ id: z.string().max(40), habit: z.enum(Object.keys(habits) as [Habit, ...Habit[]]), evidence: z.array(evidenceSchema).min(3).max(6), updatedAt: z.number() });
const sampleSchema = z.object({ messageId: z.string().max(30), text: z.string().min(1).max(500), at: z.number() });
const diningPreferenceSchema = z.object({ id: z.string().max(40), poiId: z.string().regex(/^[A-Za-z\d]{1,40}$/).optional(), name: z.string().min(1).max(100), evidence: z.array(evidenceSchema).min(1).max(3), updatedAt: z.number() });
const pinnedSchema = z.object({ id: z.string().max(40), text: z.string().min(1).max(1000), messageId: z.string().max(30), at: z.number() });
const profileSchema = z.object({
  generatedCard: z.object({text:z.string().min(1).max(8000),sourceMessageIds:z.array(z.string().max(30)).min(1).max(2000),updatedAt:z.number()}).optional(),
  pinned: z.array(pinnedSchema).default([]),
  reviewedCard: reviewedCardSchema.optional(), diningPreferences: z.array(diningPreferenceSchema).max(12).default([]),
  name: z.string().max(60), updatedAt: z.number(), interactions: z.number().int().nonnegative(),
  facts: z.array(factSchema).max(12), impressions: z.array(impressionSchema).max(9),
  pending: z.array(sampleSchema).max(20), seen: z.array(z.string().max(30)).max(64), lastSummaryAt: z.number(),
});
const storeSchema = z.object({ pinMigrationDone: z.boolean().default(false), version: z.literal(1), profiles: z.record(profileSchema), paused: z.record(z.literal(true)), summaryCalls: z.array(z.number()).max(60), cardSeeds: z.record(z.literal(true)).default({}) });
const extractionSchema = z.object({
  facts: z.array(z.object({ kind: z.enum(kinds), messageId: z.string(), quote: z.string().min(1).max(240) })).max(8).default([]),
  impressions: z.array(z.object({ habit: z.enum(Object.keys(habits) as [Habit, ...Habit[]]), evidence: z.array(z.object({ messageId: z.string(), quote: z.string().min(1).max(240) })).min(3).max(6) })).max(9).default([]),
});
type Profile = z.infer<typeof profileSchema>;
type Evidence = z.infer<typeof evidenceSchema>;
type Kind = typeof kinds[number];
export type MemorySummary = (messages: { messageId: string; text: string }[], signal: AbortSignal) => Promise<unknown>;

// Do not collect credentials, contact details, sensitive personal attributes, or quoted third-party claims.
function eligible(text: string): boolean {
  return text.length >= 2 && !/(?:https?:\/\/|api[ _-]?key|access[ _-]?token|bearer\s|cookie|密码|密碼|口令|密钥|密鑰|私钥|私鑰|身份证|身份證|手机号|手機號|定位|经纬度|經緯度|坐标|座標|当前位置|當前位置|我现在在|我目前在|住址|家庭地址|银行卡|銀行卡|我住在|我家在|诊断|診斷|患有|抑郁|抑鬱|宗教|信仰|政治立场|政治立場|性取向|性生活|\b1[3-9]\d{9}\b|\b\d{17}[\dXx]\b)/i.test(text)
    && !/(?:如果|假如|举例|舉例|例如|他说|他說|她说|她說|转述|轉述|转发|轉發|引用|设定|設定|假装|假裝|扮演|不要记|不要記|别记|別記|不是我)/.test(text);
}
function selfStatement(text: string): string {
  return text.replace(/^(?:(?:芙宁娜|芙寧娜|芙芙)[，,：:\s]*)?(?:(?:请|請)?(?:记住|記住)[，,：:\s]*|(?:其实|其實|对了|對了)[，,：:\s]*)?/, '').trim();
}
function validFact(kind: Kind, text: string): boolean {
  if (!eligible(text)) return false;
  const t = selfStatement(text);
  if (/^(?:我|我的|叫我)/.test(t) === false || /[“”「」『』"]/.test(t)) return false;
  if (kind === 'preferred_name') return /^(?:我叫|我的(?:名字|昵称|暱稱|称呼|稱呼)是|叫我|我希望你叫我|我现在叫|我現在叫)\S.{0,35}$/.test(t);
  if (kind === 'like') return /^我(?:很|最|特别|特別|比较|比較|也)?(?:喜欢|喜歡|爱好|愛好)\S/.test(t);
  if (kind === 'dislike') return /^我(?:不喜欢|不喜歡|讨厌|討厭|不爱|不愛)\S/.test(t);
  if (kind === 'current_topic') return /^我(?:最近|这几天|這幾天|正在|目前|今天|明天|这周|這周).{0,100}(?:学习|學習|考试|考試|备考|備考|复习|複習|项目|專案|练习|練習|比赛|比賽|工作|看书|看書|玩)/.test(t);
  return /^我(?:希望|想要|更喜欢|更喜歡|偏好|不想|不希望).{0,80}(?:回复|回覆|称呼|稱呼|叫我|语音|語音|文字|详细|詳細|简短|簡短)/.test(t);
}
function localFacts(text: string): { kind: Kind; quote: string }[] {
  const t = selfStatement(text).split(/[。！？!?\n]/)[0].trim().slice(0, 240);
  // A single sentence about the speaker only. Do not turn a hypothetical or someone else's quotation into a fact.
  if (!eligible(text) || /[“”「」『』"]/.test(text)) return [];
  return kinds.filter(kind => validFact(kind, t)).map(kind => ({ kind, quote: t }));
}
function itemId(kind: string, value: string): string { return 'm' + createHash('sha256').update(kind + ':' + value).digest('hex').slice(0, 10); }
function normalized(value: string): string { return value.replace(/[\s，,。.!！?？]/g, '').toLowerCase(); }
function preferenceObject(value: string): string { return normalized(selfStatement(value).replace(/^我(?:很|最|特别|特別|比较|比較|也)?(?:不喜欢|不喜歡|讨厌|討厭|不爱|不愛|喜欢|喜歡|爱好|愛好)/, '')); }

export function memoryCommand(text: string): string | undefined {
  const t = text.trim().replace(/^(?:芙宁娜|芙寧娜|芙芙)[，,：:\s]*/, '').replace(/[。！!？?]+$/, '');
  const pin = /^(?:(?:请|請|帮我|幫我)[，,：:\s]*)?(?:(?:永远|永遠|一直|永久|牢牢)地?)?(?:记住|記住)[，,：:\s]*([\s\S]+)$/.exec(t);
  if (pin && !/[?？]$/.test(text.trim()) && !/^(?:了|吗|嗎|了吗|了嗎|什么|什麼|了没|了沒)$/.test(pin[1])) return '/remember ' + pin[1];
  if (/^(?:请|請)?(?:忘记|忘記|删除|刪除|清除)(?:关于我|關於我|我的|我)(?:的)?(?:全部)?(?:记忆|記憶|信息|资料|資料)$/.test(t)) return '/forget-me';
  if (/^(?:你)?(?:还|還)?记得我(?:什么|什麼)$/.test(t) || t === '查看我的记忆' || t === '查看我的記憶') return '/my-memory';
  if (/^(?:请|請)?(?:不要(?:再)?|别再|別再|停止)(?:记录|記錄|记住|記住)(?:我的信息|我的消息|我)$/.test(t)) return '/memory off';
  if (/^(?:恢复|恢復|开启|開啟)(?:我的)?(?:记忆|記憶)$/.test(t)) return '/memory on';
  return undefined;
}

export class QQMemberMemory {
  private store: z.infer<typeof storeSchema> = { pinMigrationDone: true, version: 1, profiles: {}, paused: {}, summaryCalls: [], cardSeeds: {} };
  private file: string;
  private diningOffers = new DiningAdoptionWindow();
  private writable = true;
  private stopped = false;
  private dirty = false;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private flight?: { key: string; controller: AbortController };
  private epochs = new Map<string, number>();
  private readonly options: V2Config['conversation']['memberMemory'];
  constructor(directory: string, private config: V2Config, private maySummarize: () => boolean, private summarize: MemorySummary) {
    this.file = path.join(directory, 'member-memory-v1.json'); this.options = config.conversation.memberMemory;
    if (!this.options.enabled) return;
    try { this.store = storeSchema.parse(readJSON(this.file, this.store)); if(!this.store.pinMigrationDone){
      for(const p of Object.values(this.store.profiles)) for(const f of p.facts){const e=f.evidence.at(-1);if(e&&eligible(f.text)&&!p.pinned.some(n=>n.text===f.text))p.pinned.push({id:'p'+createHash('sha256').update(f.text).digest('hex').slice(0,12),text:f.text,messageId:e.messageId,at:e.at});}
      this.store.pinMigrationDone=true;this.dirty=true;
    } this.importReviewedCards(); this.prune(); this.flush(); }
    catch { this.writable = false; console.warn('[QQ] memory status=unavailable'); }
  }
  private importReviewedCards(): void {
    const cards = loadReviewedCards(app.getAppPath(), this.config.allowedGroups);
    let imported = 0;
    for (const card of cards) {
      const key = this.key(card.groupId, card.qq);
      // A durable marker prevents any cleared or corrected card from reappearing on restart.
      if (this.store.cardSeeds[key]) continue;
      this.store.cardSeeds[key] = true; this.dirty = true;
      if (this.store.paused[key]) continue;
      const p = this.profile(key, card.name);
      p.reviewedCard = card; p.updatedAt = Math.max(p.updatedAt, card.throughAt); imported++;
    }
    if (imported) console.log('[QQ] reviewed_cards imported=' + imported);
  }
  private key(group: string, user: string): string {
    if (!this.config.allowedGroups.includes(group) || !/^\d{5,15}$/.test(user)) throw new Error('QQ_MEMORY_SCOPE_INVALID');
    return `${group}:${user}`;
  }
  private active(key: string): boolean { return this.options.enabled && this.writable && !this.stopped && !this.store.paused[key]; }
  private touch(): void {
    this.dirty = true;
    if (!this.saveTimer) { this.saveTimer = setTimeout(() => { this.saveTimer = undefined; this.flush(); }, 1500); this.saveTimer.unref(); }
  }
  private invalidate(key: string): void {
    this.epochs.set(key, (this.epochs.get(key) ?? 0) + 1);
    if (this.flight?.key === key) this.flight.controller.abort();
  }
  private prune(): void {
    const cutoff = Date.now() - this.options.retentionDays * 86400000;
    for (const [key, p] of Object.entries(this.store.profiles)) {
      if (!this.config.allowedGroups.includes(key.split(':')[0]) || (p.updatedAt < cutoff && !p.pinned.length)) { delete this.store.profiles[key]; this.dirty = true; continue; }
      if(p.generatedCard&&p.generatedCard.updatedAt<cutoff){delete p.generatedCard;this.dirty=true;}
      if (p.reviewedCard && p.reviewedCard.throughAt < Math.max(cutoff, Date.now() - 30 * 86400000)) { delete p.reviewedCard; this.dirty = true; }
      const before = JSON.stringify([p.facts, p.impressions, p.pending, p.diningPreferences]);
      p.diningPreferences = p.diningPreferences.flatMap(f => { const evidence = f.evidence.filter(e => e.at >= cutoff); return f.updatedAt >= cutoff && evidence.length ? [{ ...f, evidence }] : []; });
      p.facts = p.facts.flatMap(f => {
        const expires = f.kind === 'current_topic' ? Math.max(cutoff, Date.now() - 30 * 86400000) : cutoff;
        const evidence = f.evidence.filter(e => e.at >= expires);
        return f.updatedAt >= expires && evidence.length ? [{ ...f, evidence }] : [];
      });
      p.impressions = p.impressions.flatMap(i => {
        const evidence = i.evidence.filter(e => e.at >= cutoff);
        return i.updatedAt >= cutoff && evidence.length >= 3 ? [{ ...i, evidence }] : [];
      });
      p.pending = p.pending.filter(s => s.at >= cutoff);
      if (before !== JSON.stringify([p.facts, p.impressions, p.pending, p.diningPreferences])) this.dirty = true;
    }
    const entries = Object.entries(this.store.profiles).sort((a, b) => b[1].updatedAt - a[1].updatedAt);
    for (const [key,p] of entries.slice(this.options.maxMembers)) { if (p.pinned.length) continue; delete this.store.profiles[key]; this.dirty = true; }
    const calls = this.store.summaryCalls.filter(at => Date.now() - at < 3600000).slice(-60);
    if (calls.length !== this.store.summaryCalls.length) this.dirty = true;
    this.store.summaryCalls = calls;
  }
  flush(): void {
    if (!this.options.enabled || !this.writable || !this.dirty) return;
    try { this.prune(); writeJSON(this.file, this.store); this.dirty = false; }
    catch { console.warn('[QQ] memory status=write_error'); }
  }
  private profile(key: string, name: string): Profile {
    return this.store.profiles[key] ??= { name, updatedAt: Date.now(), interactions: 0, pinned: [], facts: [], impressions: [], diningPreferences: [], pending: [], seen: [], lastSummaryAt: 0 };
  }
  private putFact(p: Profile, kind: Kind, evidence: Evidence): void {
    if (kind === 'preferred_name' || kind === 'reply_preference') {
      if (p.facts.some(f => f.kind === kind && f.updatedAt > evidence.at)) return;
      p.facts = p.facts.filter(f => f.kind !== kind);
    }
    if ((kind === 'like' || kind === 'dislike') && p.facts.some(f => ['like', 'dislike'].includes(f.kind) && f.kind !== kind && preferenceObject(f.text) === preferenceObject(evidence.quote) && f.updatedAt > evidence.at)) return;
    if (kind === 'like' || kind === 'dislike') p.facts = p.facts.filter(f => !(['like', 'dislike'].includes(f.kind) && f.kind !== kind && preferenceObject(f.text) === preferenceObject(evidence.quote) && f.updatedAt <= evidence.at));
    const id = itemId(kind, evidence.quote), old = p.facts.find(f => f.id === id);
    if (old) {
      if (!old.evidence.some(e => e.messageId === evidence.messageId)) old.evidence = [...old.evidence, evidence].slice(-3);
      old.updatedAt = Math.max(old.updatedAt, evidence.at);
    } else p.facts.push({ id, kind, text: evidence.quote, evidence: [evidence], updatedAt: evidence.at });
    p.facts.sort((a, b) => b.updatedAt - a.updatedAt); p.facts = p.facts.slice(0, 12);
  }
  offerDining(group: string, user: string, choices: DiningChoice[], replyIds: string[]): void {
    const key = this.key(group, user); if (this.active(key)) this.diningOffers.offer(group, user, choices, replyIds);
  }
  preferredDining(group: string, user: string): DiningChoice[] {
    const key = this.key(group, user); if (!this.active(key)) return []; this.prune();
    return (this.store.profiles[key]?.diningPreferences ?? []).map(p => ({ name: p.name, ...(p.poiId ? { poiId: p.poiId } : {}) }));
  }
  private diningCard(p: Profile): string {
    return p.diningPreferences.length ? '\n\n用餐选择：\n' + p.diningPreferences.slice(0, 6).map(f => '曾明确采纳：' + f.name).join('\n') : '';
  }
  observe(message: ContextMessage): void {
    const key = this.key(message.groupId, message.userId);
    if (!this.active(key) || message.isSelf || message.location || !message.text || message.text.startsWith('/') || memoryCommand(message.text) || !eligible(message.text)) return;
    const p = this.profile(key, message.displayName);
    if (p.seen.includes(message.messageId)) return;
    p.name = message.displayName; p.updatedAt = Date.now(); p.seen = [...p.seen, message.messageId].slice(-64);
    const selected = this.diningOffers.selection(message);
    if (selected) {
      this.invalidate(key);
      const id = 'd' + createHash('sha256').update(selected.poiId || selected.name).digest('hex').slice(0, 10);
      const old = p.diningPreferences.find(f => f.id === id);
      const evidence = { messageId: message.messageId, quote: message.text.slice(0, 160), at: message.timestamp };
      const item = { id, ...selected, evidence: [...(old?.evidence ?? []), evidence].slice(-3), updatedAt: message.timestamp };
      p.diningPreferences = [item, ...p.diningPreferences.filter(f => f.id !== id)].slice(0, 12);
    }
    const text = message.text.slice(0, 500);
    p.pending = [...p.pending, { messageId: message.messageId, text, at: message.timestamp }].slice(-20);
    // Local evidence-based habits update every member without a model request per message.
    for (const habit of Object.keys(habits) as Habit[]) {
      const previous = p.impressions.find(i => i.habit === habit);
      const candidates = [...(previous?.evidence ?? []), ...p.pending.filter(s => eligible(s.text) && habits[habit].pattern.test(s.text.slice(0, 240))).map(s => ({ messageId: s.messageId, quote: s.text.slice(0, 240), at: s.at }))];
      const unique = candidates.filter((e, n, all) => all.findIndex(other => other.messageId === e.messageId || normalized(other.quote) === normalized(e.quote)) === n).slice(-6);
      if (unique.length >= 3) {
        p.impressions = p.impressions.filter(i => i.habit !== habit);
        p.impressions.push({ id: itemId('habit', habit), habit, evidence: unique, updatedAt: Math.max(...unique.map(e => e.at)) });
      }
    }
    const facts = localFacts(text);
    if (facts.length) this.invalidate(key);
    if (p.reviewedCard && message.timestamp > p.reviewedCard.throughAt && facts.some(f => f.kind === 'dislike' || f.kind === 'reply_preference')) delete p.reviewedCard;
    for (const f of facts) this.putFact(p, f.kind, { messageId: message.messageId, quote: f.quote, at: message.timestamp });
    this.touch(); if (selected) this.flush();
  }
  interacted(group: string, user: string): void {
    const key = this.key(group, user); if (!this.active(key)) return;
    const p = this.store.profiles[key]; if (p) { p.interactions++; p.updatedAt = Date.now(); this.touch(); }
  }
  private view(group: string, user: string, query: string, primary: boolean) {
    const key = this.key(group, user);
    const profile = this.store.profiles[key];
    if (!this.active(key) || !profile) return;
    const relevance = relevanceFor(query);
    const notes = profile.pinned.map(note => ({ note, score: relevance(note.text) }))
      .filter(entry => entry.score >= 2 || (primary && explicitRecall.test(query)))
      .sort((a, b) => b.score - a.score || b.note.at - a.note.at);
    const facts = profile.facts.map(fact => ({ fact, score: relevance(fact.text) }))
      .filter(entry => entry.score >= 2 || ['preferred_name', 'reply_preference'].includes(entry.fact.kind))
      .sort((a, b) => b.score - a.score || b.fact.updatedAt - a.fact.updatedAt);
    const card = profile.generatedCard?.text ?? profile.reviewedCard?.intro;
    const includeCard = card && relevance(card) >= 2;
    return {
      qq: user,
      nickname: profile.name,
      pinnedNotes: notes.length ? notes.slice(0, primary ? 3 : 1).map(({ note }) => ({ text: memoryExcerpt(note.text, relevance, 420) })) : undefined,
      facts: facts.length ? facts.slice(0, 5).map(({ fact }) => ({ kind: fact.kind, ownWords: fact.text.slice(0, 120) })) : undefined,
      historyOverview: includeCard ? memoryExcerpt(card, relevance, 320) : undefined,
      impressions: profile.impressions.length ? profile.impressions.slice(0, 2).map(item => habits[item.habit].text) : undefined,
    };
  }

  context(group: string, requester: string, messages: ContextMessage[], preferredQQs: string[] = []): string {
    if (!this.options.enabled || !this.writable) return '长期记忆未启用或暂不可用。';
    const key = this.key(group, requester);
    if (this.store.paused[key]) return '本轮发起者已暂停长期记忆。';
    this.prune();
    const query = [...messages].reverse().find(message => !message.isSelf && message.userId === requester)?.text ?? '';
    const users = [...new Set([requester, ...preferredQQs])].slice(0, 2);
    const profiles = users.flatMap(user => {
      const profile = this.view(group, user, query, user === requester);
      return profile ? [profile] : [];
    });
    const payload = { profiles };
    while (JSON.stringify(payload).length > 1450) {
      if (profiles.length > 1) { profiles.pop(); continue; }
      const profile = profiles[0];
      if (profile.historyOverview) delete profile.historyOverview;
      else if (profile.facts?.length) profile.facts.pop();
      else if (profile.pinnedNotes?.length) profile.pinnedNotes.pop();
      else { profiles.pop(); break; }
    }
    return profiles.length ? JSON.stringify(payload) : '未找到相关长期记忆。';
  }
  canRemember(group: string, user: string): boolean { return this.active(this.key(group,user)); }
  affinityCardInterests(group: string, user: string): AffinityCardInterests | undefined {
    const key = this.key(group, user);
    const profile = this.store.profiles[key];
    if (!this.active(key) || !profile) return;
    const cutoff = Date.now() - this.options.retentionDays * 86400000;
    const generated = profile.generatedCard;
    const reviewed = profile.reviewedCard;
    const lines = generated && generated.updatedAt >= cutoff
      ? generated.text.split(/\r?\n/).map(line => line.trim()).filter(line => !/^[【“「『"]/.test(line))
      : reviewed && reviewed.throughAt >= Math.max(cutoff, Date.now() - 30 * 86400000)
        ? [reviewed.intro, ...reviewed.tags, ...reviewed.portrait, ...reviewed.behaviors]
        : [];
    const facts = profile.facts.filter(fact => fact.updatedAt >= cutoff && fact.evidence.some(entry => entry.at >= cutoff));
    return {
      preferred: facts.filter(fact => fact.kind === 'like').map(fact => fact.text),
      disliked: facts.filter(fact => fact.kind === 'dislike').map(fact => fact.text),
      cardLines: lines.filter(eligible),
    };
  }

  historicalEvidence(group:string,user:string,rows:ContextMessage[]):ContextMessage[] {
    if(!this.canRemember(group,user))return [];const own=rows.filter(m=>m.groupId===group&&m.userId===user&&!m.isSelf&&eligible(m.text));const p=this.store.profiles[this.key(group,user)];
    for(const note of p?.pinned??[])if(!own.some(m=>m.messageId===note.messageId)&&eligible(note.text))own.push({groupId:group,userId:user,messageId:note.messageId,displayName:p.name,timestamp:note.at,isSelf:false,text:note.text,atQQs:[],media:[]});
    return own.sort((a,b)=>a.timestamp-b.timestamp);
  }

  hasCardData(group:string,user:string):boolean {const key=this.key(group,user),p=this.store.profiles[key];return this.active(key)&&!!p&&!!(p.generatedCard||p.reviewedCard||p.facts.length||p.impressions.length||p.diningPreferences.length||p.pinned.length);}
  saveHistoricalCard(group:string,user:string,name:string,text:string,sourceMessageIds:string[]):boolean {
    const key=this.key(group,user);if(!this.active(key)||!text.trim()||text.length>8000)return false;
    const ids=[...new Set(sourceMessageIds)].filter(id=>/^-?\d+$/.test(id)).slice(0,2000);if(!ids.length)return false;
    const p=this.profile(key,name);this.invalidate(key);p.name=name.slice(0,60);p.updatedAt=Date.now();p.generatedCard={text,sourceMessageIds:ids,updatedAt:Date.now()};this.touch();this.flush();return !this.dirty;
  }
  cardExtras(group:string,user:string):string {const key=this.key(group,user);if(!this.active(key))return '';const p=this.store.profiles[key];if(!p)return '';return (p.pinned.length?'\n\n本人明确要求长期记住：\n'+p.pinned.slice(-8).map(n=>n.text).join('\n'):'')+this.diningCard(p);}
  historicalCard(group: string, user: string, rows: ContextMessage[], coverage: HistoryCoverage): string {
    const key = this.key(group,user); if (!this.active(key)) return this.card(group,user);
    const own = rows.filter(m=>m.groupId===group&&m.userId===user&&!m.isSelf&&eligible(m.text));
    if (!own.length) return this.card(group,user) + '\n本次未取得这位成员可用于总结的历史发言。';
    const p = this.store.profiles[key]; const facts: Profile['facts'] = [];
    for (const m of own) for (const f of localFacts(m.text)) { const id=itemId(f.kind,f.quote); const old=facts.findIndex(x=>x.id===id); if(old>=0)facts.splice(old,1); facts.push({id,kind:f.kind,text:f.quote,evidence:[{messageId:m.messageId,quote:f.quote,at:m.timestamp}],updatedAt:m.timestamp}); }
    const impressions: Profile['impressions'] = [];
    for (const habit of Object.keys(habits) as Habit[]) {
      const matched=own.filter(m=>habits[habit].pattern.test(m.text)); const unique=matched.filter((m,i,all)=>all.findIndex(other=>normalized(other.text)===normalized(m.text))===i).slice(-6);
      if(unique.length>=3)impressions.push({id:itemId('habit',habit),habit,evidence:unique.map(m=>({messageId:m.messageId,quote:m.text.slice(0,240),at:m.timestamp})),updatedAt:unique.at(-1)!.timestamp});
    }
    const result=formatMemberCard({name:p?.name || own.at(-1)!.displayName,facts:[...facts.slice(-12),...(p?.facts??[])],impressions});
    const notes=p?.pinned.length?'\n\n本人明确要求长期记住：\n'+p.pinned.slice(-8).map(n=>n.text).join('\n'):'';
    if(!facts.length&&!impressions.length&&!p?.facts.length)return this.hasCardData(group,user)?this.card(group,user):'这次还没整理出可核实的角色卡内容。';
    return result+notes+(p?this.diningCard(p):'');
  }
  card(group: string, user: string): string {
    const key = this.key(group, user);
    if (!this.options.enabled || !this.writable) return '成员角色卡依赖本群长期记忆，目前未启用或暂不可用。';
    if (this.store.paused[key]) return '这位成员已暂停本群记忆，暂不展示其角色卡。';
    this.prune(); const p = this.store.profiles[key];
    if(p?.generatedCard)return p.generatedCard.text.replace(/^【[^\n]*的群聊角色卡】/,'【'+p.name+'的群聊角色卡】')+this.cardExtras(group,user);
    if (p?.reviewedCard) {
      const card = p.reviewedCard;
      return renderReviewedCard(card, p.name, p.facts.filter(f => f.updatedAt > card.throughAt && f.kind !== 'preferred_name').slice(0,3).map(f => f.text)) + this.diningCard(p);
    }
    if (!p || (!p.facts.length && !p.impressions.length && !p.diningPreferences.length && !p.pinned.length)) return '还没有聊到足够多的内容，等熟悉一些，再慢慢补上这位群友的角色卡。';
    return formatMemberCard(p) + this.diningCard(p) + (p.pinned.length?'\n\n本人明确要求长期记住：\n'+p.pinned.slice(-8).map(n=>n.text).join('\n'):'');
  }
  describe(group: string, user: string): string {
    const key = this.key(group, user);
    if (!this.options.enabled || !this.writable) return '群成员长期记忆未启用或暂不可用。';
    if (this.store.paused[key]) return '你在本群的长期记忆已暂停，旧档案已清除。发送 /memory on 可以恢复。';
    this.prune(); const p = this.store.profiles[key];
    if (!p || (!p.generatedCard && !p.reviewedCard && !p.facts.length && !p.impressions.length && !p.diningPreferences.length && !p.pinned.length)) return '暂时没有形成关于你的长期记忆或相处印象；不会凭空评价你。可以说“我喜欢……”或“记住，我叫……”。';
    return ['我在本群记得这些（根据你本人发言，可能需要你纠正）：', ...(p.reviewedCard ? [p.reviewedCard.id + '：已接入的群聊角色卡初稿，可按此ID删除。'] : []), ...(p.generatedCard?['已保存根据本人历史发言生成的角色卡。']:[]), ...p.pinned.map(n=>`${n.id}：${n.text}（长期保存）`), ...p.diningPreferences.map(f => `${f.id}：曾明确采纳餐馆 ${f.name}`), ...p.facts.map(f => `${f.id}：${f.text}`), ...p.impressions.map(i => `${i.id}：${habits[i.habit].text}（至少${i.evidence.length}条不同发言支持，暂时印象）`), '纠正：/remember 我叫…… 或 /memory-delete 条目ID；清除并暂停：/forget-me。此回复会显示在当前群。'].join('\n');
  }
  remember(group: string, user: string, name: string, messageId: string, text: string): string {
    const key = this.key(group, user);
    if (!this.active(key)) return '记忆未启用或已暂停；若是你自行暂停，请先发送 /memory on。';
    if (text.length > 1000 || !eligible(text)) return '请提供1至1000字的本人备忘内容；凭据、联系方式或敏感信息不收录。内容未保存。';
    const facts = localFacts(text);
    this.invalidate(key); const p = this.profile(key, name);
    p.name = name; p.updatedAt = Date.now(); p.pending = []; delete p.reviewedCard; if(facts.length)delete p.generatedCard;
    const id='p'+createHash('sha256').update(text).digest('hex').slice(0,12);
    p.pinned=p.pinned.filter(n=>n.id!==id); p.pinned.push({id,text,messageId,at:Date.now()});
    for (const f of facts) this.putFact(p, f.kind, { messageId, quote: f.quote, at: Date.now() });
    this.touch(); this.flush();
    return this.dirty ? '本次记忆未能保存到磁盘，请稍后重试。' : '已长期保存这条信息，不会因时间或普通聊天变多而自动删除；可用 /my-memory 查看，或 /memory-delete 条目ID 删除。';
  }
  forget(group: string, user: string): string {
    const key = this.key(group, user);
    if (!this.options.enabled || !this.writable) return '长期记忆未启用或暂不可用。';
    this.invalidate(key); this.diningOffers.clear(group, user); delete this.store.profiles[key]; this.store.paused[key] = true; this.touch(); this.flush();
    return this.dirty ? '已暂停本次进程中的记忆，但磁盘清除未完成，请联系机器人主人检查存储。' : '已清除你在本群的长期档案并暂停继续记忆；发送 /memory on 可恢复。';
  }
  resume(group: string, user: string): string {
    const key = this.key(group, user); if (!this.options.enabled || !this.writable) return '长期记忆未启用或暂不可用。';
    delete this.store.paused[key]; this.touch(); this.flush(); return this.dirty ? '恢复设置未能保存，请稍后重试。' : '已恢复你在本群的长期记忆，从之后的新消息开始，不回填旧聊天。';
  }
  itemSources(group: string,user: string,id: string): string[] {
    const p=this.store.profiles[this.key(group,user)]; if(!p)return [];
    return p.reviewedCard?.id===id ? p.reviewedCard.sourceMessageIds : [...p.pinned.filter(n=>n.id===id).map(n=>n.messageId),...p.facts.filter(f=>f.id===id).flatMap(f=>f.evidence.map(e=>e.messageId)),...p.impressions.filter(f=>f.id===id).flatMap(f=>f.evidence.map(e=>e.messageId))];
  }
  deleteItem(group: string, user: string, id: string): string {
    const key = this.key(group, user); if (!this.active(key)) return '长期记忆未启用或已暂停。';
    const p = this.store.profiles[key]; if (!p) return '没有找到你的这条记忆。';
    const sourceIds=this.itemSources(group,user,id);if(p.generatedCard?.sourceMessageIds.some(s=>sourceIds.includes(s)))delete p.generatedCard;
    if (p.pinned.some(n=>n.id===id)) { this.invalidate(key); const source=p.pinned.find(n=>n.id===id)!.messageId; p.pinned=p.pinned.filter(n=>n.id!==id); p.facts=p.facts.flatMap(f=>{const evidence=f.evidence.filter(e=>e.messageId!==source);return evidence.length?[{...f,evidence}]:[];}); p.pending=[]; this.touch(); this.flush(); return this.dirty?'当前进程已删除，磁盘保存未完成。':'已删除这条明确保存的长期记忆。'; }
    if (p.reviewedCard?.id === id) {
      this.invalidate(key); delete p.reviewedCard; delete p.generatedCard; p.pending = []; this.touch(); this.flush();
      return this.dirty ? '本进程已移除初始角色卡，磁盘保存未完成。' : '已删除这张初始角色卡，重启不会重新导入；之后的新聊天仍可形成新印象。';
    }
    if (p.diningPreferences.some(f => f.id === id)) {
      this.invalidate(key); this.diningOffers.clear(group, user);
      p.diningPreferences = p.diningPreferences.filter(f => f.id !== id); p.pending = []; this.touch(); this.flush();
      return this.dirty ? '当前进程已删除用餐选择，磁盘保存未完成。' : '已删除这条用餐选择，之后不会优先推荐；旧推荐不会自动把它补回。';
    }
    const count = p.facts.length + p.impressions.length;
    p.facts = p.facts.filter(f => f.id !== id); p.impressions = p.impressions.filter(i => i.id !== id);
    if (p.facts.length + p.impressions.length === count) return '没有找到你的这条记忆；只能修改你自己在本群的档案。';
    // Pending old messages must not reconstruct a deliberately deleted/corrected item.
    this.invalidate(key); delete p.reviewedCard; p.pending = []; this.touch(); this.flush();
    return this.dirty ? '当前进程已删除，但磁盘保存未完成。' : '已删除这条记忆，并清除尚未整理的旧片段；之后的新发言仍可形成新记忆。';
  }
  recalled(group: string, messageId: string): void {
    this.diningOffers.recalled(group, messageId);
    for (const [key, p] of Object.entries(this.store.profiles)) {
      if (!key.startsWith(group + ':')) continue;
      const affected = p.generatedCard?.sourceMessageIds.includes(messageId) || p.pinned.some(n=>n.messageId===messageId) || p.diningPreferences.some(f => f.evidence.some(e => e.messageId === messageId)) || p.reviewedCard?.sourceMessageIds.includes(messageId) || p.pending.some(s => s.messageId === messageId) || p.facts.some(f => f.evidence.some(e => e.messageId === messageId)) || p.impressions.some(i => i.evidence.some(e => e.messageId === messageId));
      if (!affected) continue;
      this.invalidate(key); if(p.generatedCard?.sourceMessageIds.includes(messageId))delete p.generatedCard; p.pinned=p.pinned.filter(n=>n.messageId!==messageId);
      if (p.reviewedCard?.sourceMessageIds.includes(messageId)) delete p.reviewedCard;
      p.diningPreferences = p.diningPreferences.flatMap(f => { const evidence = f.evidence.filter(e => e.messageId !== messageId); return evidence.length ? [{ ...f, evidence, updatedAt: Math.max(...evidence.map(e => e.at)) }] : []; });
      p.pending = p.pending.filter(s => s.messageId !== messageId);
      p.facts = p.facts.flatMap(f => { const evidence = f.evidence.filter(e => e.messageId !== messageId); return evidence.length ? [{ ...f, evidence }] : []; });
      p.impressions = p.impressions.flatMap(i => { const evidence = i.evidence.filter(e => e.messageId !== messageId); return evidence.length >= 3 ? [{ ...i, evidence }] : []; }); this.touch();
    }
  }
  pauseSummary(): void { this.flight?.controller.abort(); }
  async tick(): Promise<void> {
    if (!this.options.enabled || !this.writable || this.stopped) return;
    this.prune(); this.flush();
    if (this.flight || !this.maySummarize()) return;
    if (this.store.summaryCalls.length >= this.options.maxSummariesPerHour) return;
    const found = Object.entries(this.store.profiles).filter(([key, p]) => this.active(key) && p.pending.length >= this.options.minMessagesForSummary && Date.now() - p.lastSummaryAt >= this.options.summaryCooldownMinutes * 60000).sort((a, b) => a[1].lastSummaryAt - b[1].lastSummaryAt)[0];
    if (!found) return;
    const [key, p] = found, samples = p.pending.map(s => ({ ...s })), epoch = this.epochs.get(key) ?? 0;
    const controller = new AbortController(); this.flight = { key, controller };
    const timer = setTimeout(() => controller.abort(), 25000); timer.unref();
    p.lastSummaryAt = Date.now(); this.store.summaryCalls.push(Date.now()); this.touch(); this.flush();
    try {
      const parsed = extractionSchema.parse(await this.summarize(samples.map(s => ({ messageId: s.messageId, text: s.text })), controller.signal));
      if (controller.signal.aborted || !this.maySummarize() || !this.active(key) || (this.epochs.get(key) ?? 0) !== epoch || this.store.profiles[key] !== p) return;
      function evidence(messageId: string, quote: string): Evidence | undefined {
        const s = samples.find(s => s.messageId === messageId);
        return s && eligible(s.text) && s.text.includes(quote) ? { messageId, quote, at: s.at } : undefined;
      }
      for (const f of parsed.facts) {
        const e = evidence(f.messageId, f.quote), source = samples.find(s => s.messageId === f.messageId);
        // A first-person quote buried inside a forwarded story is not the speaker's self-report.
        if (e && source && validFact(f.kind, e.quote) && selfStatement(source.text).startsWith(selfStatement(e.quote))) this.putFact(p, f.kind, e);
      }
      for (const i of parsed.impressions) {
        const selected = i.evidence.map(e => evidence(e.messageId, e.quote)).filter((e): e is Evidence => !!e && habits[i.habit].pattern.test(e.quote));
        const previous = p.impressions.find(old => old.habit === i.habit);
        const unique = [...(previous?.evidence ?? []), ...selected].filter((e, n, all) => all.findIndex(other => other.messageId === e.messageId || normalized(other.quote) === normalized(e.quote)) === n).slice(-6);
        if (unique.length < 3) continue;
        p.impressions = p.impressions.filter(old => old.habit !== i.habit);
        p.impressions.push({ id: itemId('habit', i.habit), habit: i.habit, evidence: unique, updatedAt: Math.max(...unique.map(e => e.at)) });
      }
      p.pending = p.pending.filter(s => !samples.some(old => old.messageId === s.messageId)); this.touch(); this.flush();
      console.log('[QQ] memory summary=updated');
    } catch { if (!controller.signal.aborted) console.warn('[QQ] memory summary=deferred'); }
    finally { clearTimeout(timer); if (this.flight?.controller === controller) this.flight = undefined; }
  }
  status(): { enabled: boolean; members: number; summarizing: boolean } { return { enabled: this.options.enabled && this.writable, members: Object.keys(this.store.profiles).length, summarizing: !!this.flight }; }
  stop(): void { this.stopped = true; this.pauseSummary(); if (this.saveTimer) clearTimeout(this.saveTimer); this.saveTimer = undefined; this.flush(); }
}
