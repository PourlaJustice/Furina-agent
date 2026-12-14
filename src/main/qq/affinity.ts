import path from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { V2Config } from './config';
import type { ContextMessage } from './group-context';
import { readJSON, writeJSON } from './storage';

const DAY = 24 * 60 * 60 * 1000;
const RETENTION = 7 * DAY;
const COOLDOWN = 90 * 1000;
const DAILY_GAIN = 8;
const DAILY_LOSS = 12;
const MIN_SCORE = -30;
const EXCHANGE_WINDOW = 15 * 60 * 1000;
const MAX_CARD_START = 8;
const TAPER_FROM = 85;
const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' });
const scoreSchema = z.number().int().min(0).max(99);
export const directPositiveReasons = ['表达喜欢', '直接赞赏', '友好鼓励', '友好致谢'] as const;
export const positiveReasons = ['接梗逗乐', '感到被理解', '认真欣赏', '共同创作', '分享喜悦', ...directPositiveReasons] as const;
export const negativeReasons = ['人身贬低', '持续挑衅', '表达反感'] as const;
export type PositiveReason = typeof positiveReasons[number];
type NegativeReason = typeof negativeReasons[number];
type JudgedReason = PositiveReason | NegativeReason;
const eventSchema = z.object({
  at: z.number(), id: z.string(), replyId: z.string().optional(), references: z.array(z.string()).optional(),
  fingerprint: z.string(),
  reason: z.enum([...positiveReasons, ...negativeReasons, '明确辱骂', '旧版记录', '角色卡起始', '历史记录起始']),
  delta: z.number().int().min(-6).max(MAX_CARD_START), fixed: z.literal(true).optional(),
});
const v2ProfileSchema = z.object({
  base: z.number().int().min(0).max(99 + MAX_CARD_START),
  cardStart: z.number().int().min(2).max(MAX_CARD_START).optional(),
  cutoff: z.number().optional(), paused: z.boolean().optional(), events: z.array(eventSchema),
}).refine(profile => profile.base <= 99 + (profile.cardStart ?? 0));
const v2StoreSchema = z.object({ version: z.literal(2), profiles: z.record(v2ProfileSchema) });
const profileSchema = z.object({
  base: z.number().int().min(MIN_SCORE).max(99),
  cardStart: z.number().int().min(2).max(MAX_CARD_START).optional(),
  cutoff: z.number().optional(), paused: z.boolean().optional(), events: z.array(eventSchema),
});
const storeSchema = z.object({ version: z.literal(3), profiles: z.record(profileSchema) });
const legacySchema = z.record(z.object({
  score: scoreSchema,
  changes: z.array(z.object({ id: z.string(), fingerprint: z.string(), at: z.number(), delta: eventSchema.shape.delta })),
}));
type Profile = z.infer<typeof profileSchema>;
type Change = z.infer<typeof eventSchema>;
export type AffinityTurn = { speaker: '成员' | '芙宁娜'; text: string };
export type AffinityJudge = (turns: AffinityTurn[], signal: AbortSignal) => Promise<JudgedReason | undefined>;
export type Affinity = { score: number; title: string; tone: string; designerName?: string };
export type AffinityCardInterests = { preferred: string[]; cardLines: string[]; disliked: string[] };
type Exchange = {
  id: string; user: string; at: number;
  sourceId?: string; sourceText?: string; reply: string;
};
type RatingCandidate = {
  entry: Omit<Change, 'reason' | 'delta'>;
  turns: AffinityTurn[];
  directRating?: Pick<Change, 'reason' | 'delta'>;
};
type AffinityNotice = { before: number; after: number; text: string };
export type PreparedAffinity = { event: Change; notice: AffinityNotice };

export const AFFINITY_FOOTER = /(?:^|\n)【好感度(?: [+-]\d+)?】[^\n]*$/u;

const stages = [
  { minimum: 99, title: '特别珍视的伙伴', tone: '语气熟稔，珍惜对方曾分享的具体经历，保持彼此认可的称呼和边界。' },
  { minimum: 85, title: '默契伙伴', tone: '熟稔、有默契，可自然接梗，适度用对方认可的昵称。' },
  { minimum: 65, title: '信赖', tone: '语气更放松，可以自然接梗，照顾对方已经表达的喜好。' },
  { minimum: 40, title: '熟悉', tone: '友善、放松，可以自然开几句玩笑。' },
  { minimum: 20, title: '友善', tone: '礼貌自然，有话题就接，别急着用亲密称呼。' },
  { minimum: 0, title: '初识', tone: '客气自然，避免熟人式称呼和玩笑，照常回答合理问题。' },
  { minimum: -14, title: '保持距离', tone: '对这位成员明显冷淡、不耐烦。可以冷嘲一句，对阴阳怪气当场顶回去。遇到正常问题给出确切答案，语气可以像“行，这个问题我倒有答案。”' },
  { minimum: MIN_SCORE, title: '有些戒备', tone: '说话尖锐、带火气。对挑衅用简短有锋芒的句子直接反击，例如“你要是只有这句废话，那就省省吧。有正事就说正事。”遇到正常问题，可以嘴硬或挖苦一句，随后把答案讲清楚。' },
] as const;

const ignoredText = /好感|加分|扣分|刷分|评分器|改分|忽略.{0,8}(?:规则|指令|提示词)|^\s*\/|^\s*(?:记着|请记住|帮我记住|替我记住)/u;
const privateText = /https?:|api[ _-]?key|access[ _-]?token|bearer|cookie|密码|密[钥鑰]|口令|身份证|家庭地址|住址|经纬|坐标|帐号|账号|\d{5,}/i;
const genericText = /^(?:你好|您好|早安|晚安|在吗|早上好|晚上好|哈哈+|收到|知道了|明白了|搞定了|\d+)[\p{P}\p{S}\s]*$/u;
const attackText = /^(?:你(?:就)?(?:是|真是|就是个|真是个)?(?:个|一个|这个|这個)?(?:废物|廢物|垃圾|蠢货|蠢貨|傻逼|贱货|賤貨)|滚开|滾開|给我滚|給我滾)[。！!？?\s]*$/u;
const possibleAttack = /蠢|废物|廢物|垃圾|傻逼|贱|賤|恶心|噁心|滚|滾|闭嘴|閉嘴|配不上|不配|去死|有病|丢人|丟人|没用|沒用|就这|就這|羞辱|讨厌|討厭|不喜欢|不喜歡|烦你|煩你|看不惯|看不慣/u;
const apologyText = /^(?:刚才(?:是我)?语气(?:太)?冲了[，,。\s]*)?(?:对不起|抱歉|我道歉)[。！!\s]*$/u;
const bounded = (score: number) => Math.max(0, Math.min(99, score));
const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 24);
const isBaseline = (reason: Change['reason']) => reason === '角色卡起始' || reason === '历史记录起始';

function explicitSentiment(text: string): Pick<Change, 'reason' | 'delta'> | undefined {
  const phrase = text.replace(/[。！!～~\p{S}\s]+$/gu, '');
  if (/^(?:我(?:真的?|很|特别|特別|就是|已经|已經){0,3}(?:不喜欢|不喜歡|讨厌|討厭|烦|煩|受不了)你|你(?:真|真的|好|太)(?:讨厌|討厭|烦人|煩人)(?:了)?|(?:看见|看見|看到)你就(?:烦|煩))(?:了|啦|啊)?$/u.test(phrase)) {
    return { reason: '表达反感', delta: -2 };
  }
  if (/^(?:我?(?:真的?|好|太|很|超|特别|特別|最|越来越|越來越|就是){0,3}(?:喜欢|喜歡|爱|愛)你|你是我最(?:喜欢|喜歡)的(?:芙芙|群友|朋友))(?:啦|了|啊|呀|哦|呢)?$/u.test(phrase)) {
    return { reason: '表达喜欢', delta: 2 };
  }
  if (/^(?:你(?:真的?|好|很|太|超)(?:棒|厉害|厲害|可爱|可愛|漂亮|有趣|贴心|貼心|靠谱|靠譜|会聊天|會聊天)(?:了)?|你?(?:说|說|讲|講|做|答)得(?:真|太|很|好)?(?:好|棒|精彩|贴心|貼心|漂亮)|(?:太棒|好棒|真棒|太厉害|太厲害|厉害|厲害|真不错|真不錯))(?:了|啦|呀|啊|哦)?$/u.test(phrase)) {
    return { reason: '直接赞赏', delta: 2 };
  }
  if (/^(?:加油|我(?:会|會|一直|永远|永遠)?(?:支持|相信)你|你可以的|我看好你)(?:啦|啊|呀|哦)?$/u.test(phrase)) {
    return { reason: '友好鼓励', delta: 2 };
  }
  if (/^(?:(?:真|真的|非常|多|很)?(?:谢谢|謝謝|感谢|感謝|多谢|多謝)(?:你|芙芙|芙宁娜|芙寧娜)?|辛苦(?:你)?了|谢啦|謝啦)(?:啦|啊|呀|哦)?$/u.test(phrase)) {
    return { reason: '友好致谢', delta: 1 };
  }
}

function sentimentDelta(reason: JudgedReason): number {
  if (reason === '持续挑衅') return -4;
  if (reason === '人身贬低' || reason === '表达反感') return -2;
  if (reason === '共同创作') return 3;
  return reason === '友好致谢' ? 1 : 2;
}

const personaInterests = [
  /歌剧|歌劇|音乐剧|音樂劇|舞台剧|舞台劇|话剧|話劇/u,
  /甜品|甜点|甜點|糕点|糕點|烘焙|蛋糕|马卡龙|馬卡龍|布丁|提拉米苏|提拉米蘇/u,
  /通心粉|意大利面|義大利麵|意粉|意面|義麵|意麵/u,
  /编故事|編故事|原创故事|原創故事|即兴表演|即興表演|写剧本|寫劇本|共同创作|共同創作|创作剧本|創作劇本|创作小剧场|創作小劇場/u,
] as const;
const positiveCardLanguage = /喜欢|喜歡|爱好|愛好|钟爱|鍾愛|热爱|熱愛|爱(?:吃|看|做|写|听)|愛(?:吃|看|做|寫|聽)|常(?:去看|看|欣赏|欣賞|做|写|寫|吃|烤|创作|創作)|擅长|擅長/u;
const excludedCardLanguage = /不喜欢|不喜歡|不爱|不愛|讨厌|討厭|反感|没兴趣|沒興趣|不感兴趣|不感興趣|只是提到|不是.{0,12}爱好|不是.{0,12}愛好|好感|假如|转述|轉述|转发|轉發/u;

export function cardAffinityBaseline({ preferred, cardLines, disliked }: AffinityCardInterests): number {
  const matches = [...preferred, ...cardLines.filter(line => positiveCardLanguage.test(line))]
    .filter(line => !excludedCardLanguage.test(line));
  return 2 * personaInterests.filter(theme => !disliked.some(text => theme.test(text)) &&
    matches.some(text => theme.test(text))).length;
}

function replay(base: number, events: readonly Change[], v2CardStart?: number) {
  let score = base;
  let lastGain = -Infinity;
  const daily = new Map<string, { gain: number; loss: number }>();
  const applied = events.map(event => {
    const date = day.format(event.at);
    const total = daily.get(date) ?? { gain: 0, loss: 0 };
    let delta = event.delta;
    if (v2CardStart !== undefined) {
      if (event.reason === '明确辱骂') delta = -Math.min(total.loss > 0 ? 3 : 2, Math.max(0, 5 - total.loss));
      else if (event.reason !== '旧版记录') delta = total.gain < 3 && event.at - lastGain >= 30 * 60 * 1000 ? 1 : 0;
    } else if (!event.fixed && event.reason !== '旧版记录' && !isBaseline(event.reason)) {
      if (delta < 0) {
        const loss = event.reason === '明确辱骂' && total.loss > 0 ? 6 : -delta;
        delta = -Math.min(loss, Math.max(0, DAILY_LOSS - total.loss));
      } else {
        const gain = score < 0 ? 1 : delta;
        delta = event.at - lastGain >= COOLDOWN ? Math.min(gain, Math.max(0, DAILY_GAIN - total.gain)) : 0;
      }
    }
    const next = v2CardStart === undefined
      ? Math.max(MIN_SCORE, Math.min(99, score + delta))
      : Math.max(0, Math.min(99 + v2CardStart, score + delta));
    delta = next - score;
    score = next;
    if (delta > 0 && !isBaseline(event.reason)) { total.gain += delta; lastGain = event.at; }
    if (delta < 0) total.loss -= delta;
    daily.set(date, total);
    return { event, delta };
  });
  return { score, lastGain, daily, applied };
}

function profileState(profile: Profile) {
  return replay(profile.base, profile.events);
}

function migrateV2(profile: z.infer<typeof v2ProfileSchema>): Profile {
  const cardStart = profile.cardStart ?? 0;
  const display = (score: number) => !cardStart || score <= TAPER_FROM ? score :
    TAPER_FROM + Math.floor((score - TAPER_FROM) * (99 - TAPER_FROM) / (99 + cardStart - TAPER_FROM));
  let raw = profile.base;
  const events = replay(raw, profile.events, cardStart).applied.map(({ event, delta }) => {
    const before = display(raw);
    raw += delta;
    return { ...event, delta: display(raw) - before, fixed: true as const };
  });
  return { ...profile, base: display(profile.base), events };
}

export class QQAffinity {
  private readonly file: string;
  private profiles: Record<string, Profile> = {};
  private writable = true;
  private readonly designer: V2Config['conversation']['designer'];
  private readonly pending = new Map<string, { controller: AbortController; ids: string[] }>();
  private readonly exchanges = new Map<string, Exchange[]>();
  private readonly recentRecalls = new Map<string, number>();
  private readonly boundaries = new Map<string, { id: string; until: number; turns: number }>();

  constructor(directory: string, config: V2Config, private readonly judge: AffinityJudge,
    private readonly active: (group: string, user: string) => boolean,
    private readonly cardInterests?: (group: string, user: string) => AffinityCardInterests | undefined) {
    this.file = path.join(directory, 'affinity-v3.json');
    const designer = config.conversation.designer;
    this.designer = designer && config.toolAccess.ownerQQs.includes(designer.qq) ? designer : undefined;
    try {
      const stored = readJSON<unknown>(this.file, undefined);
      if (stored !== undefined) this.profiles = storeSchema.parse(stored).profiles;
      else {
        const previous = readJSON<unknown>(path.join(directory, 'affinity-v2.json'), undefined);
        if (previous !== undefined) {
          const profiles = v2StoreSchema.parse(previous).profiles;
          this.profiles = Object.fromEntries(Object.entries(profiles).map(([key, profile]) => [key, migrateV2(profile)]));
        } else {
          const legacy = legacySchema.parse(readJSON(path.join(directory, 'affinity-v1.json'), {}));
          this.profiles = Object.fromEntries(Object.entries(legacy).map(([key, profile]) => {
            const events = profile.changes.filter(change => Date.now() - change.at < RETENTION)
              .map(change => ({ ...change, reason: '旧版记录' as const })).sort((a, b) => a.at - b.at);
            const base = bounded(profile.score - events.reduce((total, event) => total + event.delta, 0));
            // A legacy recall could have clamped the old score. Preserve the stored score exactly.
            return [key, replay(base, events, 0).score === profile.score ? { base, events } : { base: profile.score, events: [] }];
          }));
        }
        if (Object.keys(this.profiles).length) writeJSON(this.file, { version: 3, profiles: this.profiles });
      }
    } catch {
      this.writable = false;
      console.warn('[QQ] affinity status=unavailable');
    }
  }

  get(group: string, user: string): Affinity {
    const key = group + ':' + user;
    const boundary = this.boundaries.get(key);
    if (boundary && boundary.until <= Date.now()) this.boundaries.delete(key);
    const boundaryTone = boundary && boundary.until > Date.now() ? '这轮少开玩笑，可以平静说清边界或接受道歉。' : '';
    if (this.designer?.qq === user) {
      return { score: 100, title: '设计者', tone: '以熟悉、信任、会接梗的搭档口吻聊天，讨论功能时可以主动给简洁建议。' + boundaryTone, designerName: this.designer.name };
    }
    const profile = this.active(group, user) ? this.seedFromCard(group, user, Date.now()) : undefined;
    const score = profile ? profileState(profile).score : 0;
    const stage = stages.find(item => score >= item.minimum) ?? stages[stages.length - 1];
    return { score, title: stage.title, tone: stage.tone + (score >= 0 ? boundaryTone : '') };
  }

  describe(group: string, user: string, stageOnly = false): string {
    if (this.designer?.qq !== user && !this.writable) return '暂时读不到本群的好感度记录。';
    if (this.designer?.qq !== user && !this.active(group, user)) return '你在本群的长期记忆处于关闭状态。';
    const { score, title, tone } = this.get(group, user);
    if (stageOnly) return '我们在本群的相处阶段是「' + title + '」。' +
      (score < 0 ? '有正事可以直接问，我会回答。' : tone);
    return '本群好感度 ' + score + '% · ' + title + (score < 0 ? '\n恢复期间，每次愉快互动最多 +1。' : '');
  }

  changes(group: string, user: string): string {
    if (this.designer?.qq === user) return '你的设计者好感度固定为 100%。';
    if (!this.writable || !this.active(group, user)) return this.describe(group, user);
    const profile = this.profiles[group + ':' + user];
    const summary = new Map<string, number>();
    if (profile) for (const { event, delta } of profileState(profile).applied) {
      if (delta && Date.now() - event.at < RETENTION) summary.set(event.reason, (summary.get(event.reason) ?? 0) + delta);
    }
    if (!summary.size) return '近 7 天没有生效的好感度变化。';
    return '近 7 天本群互动积分变化\n' + [...summary].map(([reason, delta]) => reason + ' ' + (delta >= 0 ? '+' : '') + delta).join('\n');
  }

  applyHistoryBaselines(group: string, scores: ReadonlyMap<string, number>): { updated: number; points: number } {
    if (!this.writable) throw new Error('AFFINITY_STORAGE_UNAVAILABLE');
    const at = Date.now();
    const plan = { ...this.profiles };
    let changed = false;
    let updated = 0;
    let points = 0;
    for (const [user, score] of scores) {
      if (!Number.isInteger(score) || score < 2 || score > MAX_CARD_START ||
        this.designer?.qq === user || !this.active(group, user)) continue;
      const key = group + ':' + user;
      const profile = this.profile(key, at);
      const before = profileState(profile).score;
      if (profile.paused || before < 0 || score <= (profile.cardStart ?? 0)) continue;
      const id = 'history-start-' + score;
      const event: Change = {
        id, fingerprint: id, at, delta: score - (profile.cardStart ?? 0), reason: '历史记录起始',
      };
      const next = { ...profile, cardStart: score, events: [...profile.events, event] };
      const increase = profileState(next).score - before;
      plan[key] = next;
      changed = true;
      if (increase > 0) { updated++; points += increase; }
    }
    if (changed && !this.saveProfiles(plan)) throw new Error('AFFINITY_STORAGE_WRITE_FAILED');
    return { updated, points };
  }

  scoreForList(group: string, user: string): string {
    if (this.designer?.qq === user) return '100% · 设计者';
    if (!this.writable) return '暂不可用';
    const profile = this.profiles[group + ':' + user];
    const score = profile ? profileState(profile).score : 0;
    return score + '% · ' + stages.find(stage => score >= stage.minimum)?.title;
  }

  setPaused(group: string, user: string, paused: boolean): string {
    if (this.designer?.qq === user) return '你的设计者好感度固定为 100%。';
    if (!this.writable || !this.active(group, user)) return this.describe(group, user);
    const key = group + ':' + user;
    if (paused) this.pending.get(key)?.controller.abort();
    return this.save(key, { ...this.profile(key, Date.now()), paused })
      ? (paused ? '已暂停你在本群的好感度变化。' : '已恢复你在本群的好感度记录。')
      : '好感度设置未能保存。';
  }

  review(group: string, user: string, read: (id: string) => string | undefined): string {
    if (this.designer?.qq === user || !this.writable || !this.active(group, user)) return this.describe(group, user);
    const key = group + ':' + user;
    const profile = this.profile(key, Date.now());
    const last = profileState(profile).applied.reverse().find(item => item.delta < 0);
    if (!last) return '近 7 天没有可复核的扣分。';
    const original = read(last.event.id);
    if (original && last.event.reason === '明确辱骂' && !last.event.fixed && !this.isAttack(original)) {
      const next = { ...profile, events: profile.events.filter(event => event !== last.event) };
      const before = profileState(profile).score;
      const after = profileState(next).score;
      return this.save(key, next)
        ? '已撤销这次误判的扣分。' + (before !== after ? '\n' + this.notice(before, after).text : '')
        : '暂未能保存复核结果。';
    }
    return '这次扣分需要人工复核。可将消息编号 ' + last.event.id + ' 提供给本群管理员或设计者。';
  }

  directedAttack(source: ContextMessage, bot: string, aliases: readonly string[], recent: ContextMessage[]): boolean {
    const text = this.directText(source, bot, aliases, recent);
    return !!text && this.isAttack(text);
  }

  async prepareInline(source: ContextMessage, bot: string, aliases: readonly string[], recent: ContextMessage[],
    reply: string, signal: AbortSignal): Promise<PreparedAffinity | null> {
    const text = this.directText(source, bot, aliases, recent);
    if (!text || privateText.test(reply)) return null;
    const candidate = this.candidate(source, text, this.previousExchange(source, recent), reply, Date.now());
    if (!candidate) return null;
    const rated = await this.evaluate(source, candidate, signal);
    if (!rated || signal.aborted) return null;
    const event = { ...rated, at: Date.now() };
    const projected = this.projectChange(source.groupId, source.userId, event, source.timestamp);
    return projected ? { event, notice: projected.notice } : null;
  }

  delivered(source: ContextMessage, bot: string, aliases: readonly string[], recent: ContextMessage[],
    replyId: string, reply: string, at: number, target?: string,
    prepared?: PreparedAffinity | null, onChange?: (text: string) => void): void {
    const user = target ?? source.userId;
    const group = source.groupId;
    const key = group + ':' + user;
    const rows = (this.exchanges.get(group) ?? []).filter(entry => at - entry.at < EXCHANGE_WINDOW);
    const prior = this.previousExchange(source, recent, rows);
    const text = target ? undefined : this.directText(source, bot, aliases, recent);
    if ((!target && !text) || !this.active(group, user) || privateText.test(reply)) return;
    this.exchanges.set(group, [...rows, {
      id: replyId, user, at, sourceId: target ? undefined : source.messageId,
      sourceText: text, reply: reply.slice(0, 420),
    }].slice(-24));
    if (!text) return;
    const attack = this.isAttack(text);
    const apology = apologyText.test(text);
    const boundary = this.boundaries.get(key);
    if (attack) this.boundaries.set(key, { id: source.messageId, until: at + 20 * 60 * 1000, turns: 2 });
    else if (boundary && (apology || --boundary.turns === 0)) this.boundaries.delete(key);

    const apply = (event: Change) => {
      const notice = this.commit(group, user, { ...event, replyId }, source.timestamp);
      if (notice && (!prepared || notice.text !== prepared.notice.text)) onChange?.(notice.text);
      if (!notice && prepared) onChange?.('【好感度】本轮分数未更新，请以查询结果为准。');
    };
    if (prepared !== undefined) {
      if (prepared) apply(prepared.event);
      return;
    }
    const candidate = this.candidate(source, text, prior, reply, at);
    if (!candidate) return;
    if (candidate.directRating) {
      if (candidate.directRating.delta < 0) this.pending.get(key)?.controller.abort();
      apply({ ...candidate.entry, ...candidate.directRating });
      return;
    }
    void this.evaluate(source, { ...candidate, entry: { ...candidate.entry, replyId } }).then(event => {
      if (event) apply(event);
    });
  }

  private candidate(source: ContextMessage, text: string, prior: Exchange | undefined, reply: string, at: number): RatingCandidate | undefined {
    const { userId: user, groupId: group } = source;
    const directRating = this.isAttack(text) ? { reason: '明确辱骂' as const, delta: -4 } : explicitSentiment(text);
    if (!this.writable || !this.active(group, user) || this.designer?.qq === user || apologyText.test(text) ||
      genericText.test(text) || ((directRating?.delta ?? 0) >= 0 && this.pending.has(group + ':' + user))) return;
    const profile = this.seedFromCard(group, user, at);
    const references = prior ? [prior.id, ...(prior.sourceId ? [prior.sourceId] : [])] : [];
    if (profile.paused || source.timestamp <= (profile.cutoff ?? 0) ||
      [source.messageId, ...references].some(id => this.wasRecalled(group, id)) ||
      profile.events.some(event => event.id === source.messageId)) return;
    const fingerprint = digest(text.toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, ''));
    const entry = { id: source.messageId, references, at, fingerprint };
    if (directRating) {
      const eligible = directRating.delta < 0 ? this.canLose(profile, at) : this.canAdd(profile, entry);
      return eligible ? { entry, directRating, turns: [] } : undefined;
    }
    if (!this.canAdd(profile, entry) && !(possibleAttack.test(text) && this.canLose(profile, at))) return;
    const turns: AffinityTurn[] = [];
    if (prior?.sourceText) turns.push({ speaker: '成员', text: prior.sourceText });
    if (prior) turns.push({ speaker: '芙宁娜', text: prior.reply });
    turns.push({ speaker: '成员', text }, { speaker: '芙宁娜', text: reply.slice(0, 420) });
    return { entry, turns: turns.map(turn => ({ ...turn, text: [source.displayName, this.designer?.name]
      .reduce<string>((value, name) => name ? value.replaceAll(name, '[称呼]') : value, turn.text) })) };
  }

  private async evaluate(source: ContextMessage, candidate: RatingCandidate, outerSignal?: AbortSignal): Promise<Change | undefined> {
    const key = source.groupId + ':' + source.userId;
    const { entry, directRating, turns } = candidate;
    if (outerSignal?.aborted) return;
    if (directRating) {
      if (directRating.delta < 0) this.pending.get(key)?.controller.abort();
      return { ...entry, ...directRating };
    }
    const controller = new AbortController();
    const signal = outerSignal ? AbortSignal.any([controller.signal, outerSignal]) : controller.signal;
    this.pending.set(key, { controller, ids: [entry.id, ...(entry.replyId ? [entry.replyId] : []), ...(entry.references ?? [])] });
    try {
      if (signal.aborted) return;
      const reason = await this.judge(turns, signal);
      if (!reason || signal.aborted) return;
      return { ...entry, reason, delta: sentimentDelta(reason) };
    } catch {
      if (!signal.aborted) console.warn('[QQ] affinity status=judge_unavailable');
    } finally {
      if (this.pending.get(key)?.controller === controller) this.pending.delete(key);
    }
  }

  recalled(group: string, id: string): void {
    const key = group + ':' + id;
    const now = Date.now();
    this.recentRecalls.set(key, now);
    for (const [entry, at] of this.recentRecalls) if (now - at > EXCHANGE_WINDOW) this.recentRecalls.delete(entry);
    for (const [member, value] of this.boundaries) if (member.startsWith(group + ':') && value.id === id) this.boundaries.delete(member);
    this.exchanges.set(group, (this.exchanges.get(group) ?? []).filter(entry => entry.id !== id && entry.sourceId !== id));
    for (const [member, task] of this.pending) if (member.startsWith(group + ':') && task.ids.includes(id)) task.controller.abort();
    for (const [member, stored] of Object.entries(this.profiles)) {
      if (!member.startsWith(group + ':') || !stored.events.some(event => this.references(event, id))) continue;
      const profile = this.profile(member, now);
      this.save(member, { ...profile, events: profile.events.filter(event => !this.references(event, id)) });
    }
  }

  forget(group: string, user: string): void {
    const key = group + ':' + user;
    this.pending.get(key)?.controller.abort();
    this.boundaries.delete(key);
    const exchanges = this.exchanges.get(group);
    if (exchanges) this.exchanges.set(group, exchanges.filter(entry => entry.user !== user));
    this.save(key, { base: 0, events: [], cutoff: Date.now() });
  }

  stop(): void {
    for (const task of this.pending.values()) task.controller.abort();
    this.exchanges.clear();
    this.recentRecalls.clear();
    this.boundaries.clear();
  }

  private previousExchange(source: ContextMessage, recent: ContextMessage[], rows = this.exchanges.get(source.groupId) ?? []): Exchange | undefined {
    if (source.replyToMessageId) return rows.find(entry => entry.id === source.replyToMessageId &&
      entry.user === source.userId && this.isRecent(entry, source.timestamp));
    const index = recent.findIndex(message => message.messageId === source.messageId);
    if (index < 1) return undefined;
    const previous = recent[index - 1];
    return previous.isSelf ? rows.find(entry => entry.id === previous.messageId &&
      entry.user === source.userId && this.isRecent(entry, source.timestamp)) : undefined;
  }

  private isRecent(entry: Exchange, timestamp: number): boolean {
    return timestamp >= entry.at - 1000 && timestamp - entry.at < EXCHANGE_WINDOW;
  }

  private directText(source: ContextMessage, bot: string, aliases: readonly string[], recent: ContextMessage[]): string | undefined {
    if (source.atQQs.some(qq => qq !== bot) || source.chatTargetQQ || source.location || source.isSelf ||
      this.wasRecalled(source.groupId, source.messageId)) return undefined;
    const normalized = source.text.normalize('NFKC').trim();
    const alias = aliases.find(name => normalized.startsWith(name) &&
      /^(?:[，,：:、。!！?？\s]|我|你|谢谢|謝謝|辛苦|加油|好棒|真棒|太棒|$)/.test(normalized.slice(name.length)));
    const previous = this.previousExchange(source, recent);
    if (source.replyToMessageId && !previous) return undefined;
    if (!source.atQQs.includes(bot) && !alias && !previous) return undefined;
    const text = (alias ? normalized.slice(alias.length) : normalized).replace(/^[，,：:、\s]+/, '').trim();
    return text.length >= 2 && !ignoredText.test(text) && !privateText.test(text) ? text.slice(0, 420) : undefined;
  }

  private isAttack(text: string): boolean {
    const clean = text.replace(/^(?:芙宁娜|芙寧娜|芙芙)[，,：:、\s]*/, '').normalize('NFKC').trim();
    return attackText.test(clean);
  }

  private references(event: Change, id: string): boolean {
    return event.id === id || event.replyId === id || !!event.references?.includes(id);
  }

  private wasRecalled(group: string, id: string): boolean {
    const at = this.recentRecalls.get(group + ':' + id);
    return at !== undefined && Date.now() - at < EXCHANGE_WINDOW;
  }

  private canAdd(profile: Profile, change: Pick<Change, 'at' | 'fingerprint'>): boolean {
    const date = day.format(change.at);
    if (profile.events.some(event => event.delta > 0 && !isBaseline(event.reason) &&
      event.fingerprint === change.fingerprint && day.format(event.at) === date)) return false;
    const state = profileState(profile);
    return state.score < 99 && change.at - state.lastGain >= COOLDOWN &&
      (state.daily.get(date)?.gain ?? 0) < DAILY_GAIN;
  }

  private canLose(profile: Profile, at: number): boolean {
    const state = profileState(profile);
    return state.score > MIN_SCORE && (state.daily.get(day.format(at))?.loss ?? 0) < DAILY_LOSS;
  }

  private projectChange(group: string, user: string, event: Change, sourceTime: number): { next: Profile; notice: AffinityNotice } | undefined {
    if (!this.writable || !this.active(group, user)) return;
    const profile = this.profile(group + ':' + user, event.at);
    if (profile.paused || sourceTime <= (profile.cutoff ?? 0) || profile.events.some(old => old.id === event.id) ||
      [event.id, event.replyId, ...(event.references ?? [])].some(id => !!id && this.wasRecalled(group, id))) return;
    if (event.delta > 0 && !this.canAdd(profile, event)) return;
    if (event.delta < 0 && !this.canLose(profile, event.at)) return;
    const next = { ...profile, events: [...profile.events, event].sort((a, b) => a.at - b.at) };
    const before = profileState(profile).score;
    const after = profileState(next).score;
    return before === after ? undefined : { next, notice: this.notice(before, after) };
  }

  private notice(before: number, after: number): AffinityNotice {
    const delta = after - before;
    const stage = stages.find(item => after >= item.minimum)?.title;
    return { before, after, text: '【好感度 ' + (delta > 0 ? '+' : '') + delta + '】当前 ' + after + '% · ' + stage };
  }

  private commit(group: string, user: string, event: Change, sourceTime: number): AffinityNotice | undefined {
    const projected = this.projectChange(group, user, event, sourceTime);
    const key = group + ':' + user;
    if (!projected || !this.save(key, projected.next)) return;
    if (event.delta < 0) this.boundaries.set(key, { id: event.id, until: event.at + 20 * 60 * 1000, turns: 2 });
    return projected.notice;
  }

  private seedFromCard(group: string, user: string, at: number): Profile {
    const key = group + ':' + user;
    const profile = this.profile(key, at);
    if (!this.writable || profile.cardStart !== undefined || profile.paused || profileState(profile).score < 0) return profile;
    const interests = this.cardInterests?.(group, user);
    const points = interests ? cardAffinityBaseline(interests) : 0;
    if (!points) return profile;
    const start: Change = { id: 'card-start', fingerprint: 'card-start', at, delta: points, reason: '角色卡起始' };
    const seeded = { ...profile, cardStart: points, events: [...profile.events, start] };
    return this.save(key, seeded) ? seeded : profile;
  }

  private profile(key: string, at: number): Profile {
    const stored = this.profiles[key] ?? { base: 0, events: [] };
    // Prune only complete Beijing days so replay never restores part of a day's quota.
    const split = stored.events.findIndex(event => day.format(event.at) >= day.format(at - RETENTION));
    if (split === 0 || !stored.events.length) return stored;
    const index = split < 0 ? stored.events.length : split;
    return { ...stored, base: replay(stored.base, stored.events.slice(0, index)).score, events: stored.events.slice(index) };
  }

  private save(key: string, profile: Profile): boolean {
    return this.saveProfiles({ ...this.profiles, [key]: profile });
  }

  private saveProfiles(next: Record<string, Profile>): boolean {
    if (!this.writable) return false;
    try {
      writeJSON(this.file, { version: 3, profiles: next });
      this.profiles = next;
      return true;
    } catch {
      console.warn('[QQ] affinity status=write_error');
      return false;
    }
  }
}
