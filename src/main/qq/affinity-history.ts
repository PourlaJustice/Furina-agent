import { cardAffinityBaseline, type AffinityCardInterests } from './affinity';
import type { ArchivedMessage } from './member-history';

const noise = /假如|如果|比如|例如|(?:他|她|有人)说|(?:他|她|有人)說|转发|轉發|转述|轉述|引用|扮演|开玩笑|開玩笑|好感|加分|扣分|密码|密碼|密[钥鑰]|号码|號碼|住址|家庭地址/u;
const selfLike = /^(?:其实|其實|对了|對了)?\s*我(?:也|很|最|特别|特別|比较|比較|一直|最近|平时|平時|真的){0,3}(?:喜欢|喜歡|爱好|愛好|爱看|愛看|爱吃|愛吃|爱做|愛做|爱写|愛寫|经常|經常|常去|常做|常看|常写|常寫|刚做了|剛做了|今天做了|昨天烤了|昨天看了|刚看完|剛看完)/u;
const selfDislike = /^我(?:也|真的|其实|其實|一直|现在|現在){0,3}(?:不喜欢|不喜歡|不爱|不愛|讨厌|討厭|没兴趣|沒興趣|不感兴趣|不感興趣)/u;
const meaningfulFeedback = /(?:你上次|你推荐|你推薦|按你(?:上次|刚才|剛才)?说|按你(?:上次|刚才|剛才)?說|照你(?:说|說)|你的(?:建议|建議|剧本|劇本|点子|點子|办法|辦法|提醒)).{0,85}(?:有用|有帮助|有幫助|帮到我|幫到我|成功了|解决了|解決了|弄明白|喜欢|喜歡|逗笑|太妙|有意思)/u;
const sharedExperience = /(?:^|[，,。\s])(?:我|我们|我們)(?:昨天|前天|今天|刚才|剛才|最近|之前|上周|上週|上次|这次|這次|刚|剛|也).{0,22}(?:试了|試了|看了|看完|玩了|打了|做了|发现|發現|遇到|想起|学了|學了|尝试|嘗試|去过|去過|吃了|做完|感觉|感覺|觉得|覺得|发现|發現).{3,}/u;
const constructiveReply = /(?:你可以|不妨|试试看|試試看|可以试试|可以試試|要不你|我建议|我建議|我可以帮你|我可以幫你|下次一起|咱们一起|咱們一起).{4,}/u;
const historyDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' });

type MemberSignals = { interests: AffinityCardInterests; feedback: boolean; engagedDates: Set<string> };

export function estimateHistoryAffinity(group: string, bot: string, rows: readonly ArchivedMessage[], now = Date.now()): {
  messages: number; scores: Map<string, number>;
} {
  const messages = new Map(rows.filter(message => message.groupId === group && message.timestamp > 0 &&
    message.timestamp <= now + 120000).map(message => [message.messageId, message]));
  const answered = new Set<string>();
  for (const message of messages.values()) {
    if (message.userId !== bot || !message.replyToMessageId) continue;
    const source = messages.get(message.replyToMessageId);
    if (source && !source.isSelf && source.userId === message.memoryForQQ) answered.add(source.messageId);
  }
  let count = 0;
  const signals = new Map<string, MemberSignals>();
  for (const message of messages.values()) {
    if (message.isSelf || message.userId === bot || !message.text.trim()) continue;
    count++;
    const member = signals.get(message.userId) ??
      { interests: { preferred: [], cardLines: [], disliked: [] }, feedback: false, engagedDates: new Set<string>() };
    signals.set(message.userId, member);
    const text = message.text.normalize('NFKC').trim();
    // Quotes, copied cards, commands and hypothetical remarks never count toward the initial score.
    if (/^[/【>“「『"]|的群聊角色卡】/.test(text) || noise.test(text)) continue;
    for (const raw of text.split(/[，,。！？!?；;\n]/)) {
      const clause = raw.trim();
      if (selfDislike.test(clause)) member.interests.disliked.push(clause);
      else if (selfLike.test(clause)) member.interests.preferred.push(clause);
    }
    const quoted = message.replyToMessageId ? messages.get(message.replyToMessageId) : undefined;
    const repliedToOwnExchange = quoted?.userId === bot && (!quoted.memoryForQQ || quoted.memoryForQQ === message.userId);
    if ((repliedToOwnExchange || answered.has(message.messageId)) && meaningfulFeedback.test(text)) member.feedback = true;
    const distinctReply = quoted && quoted.userId !== message.userId && (quoted.userId !== bot || repliedToOwnExchange);
    const meaningfulText = (text.match(/[\p{L}]/gu)?.length ?? 0) >= 10 &&
      !/废物|廢物|傻逼|滚开|滾開|蠢货|蠢貨|去死/u.test(text);
    if (meaningfulText && (distinctReply || sharedExperience.test(text) || constructiveReply.test(text))) {
      member.engagedDates.add(historyDay.format(message.timestamp));
    }
  }
  return { messages: count, scores: new Map([...signals].map(([user, member]) =>
    [user, Math.min(8, cardAffinityBaseline(member.interests) + (member.feedback ? 2 : 0) +
      (member.engagedDates.size >= 2 ? 2 : 0))])) };
}

export function activeAffinityList(rows: readonly ArchivedMessage[], bot: string, describe: (user: string) => string,
  now = Date.now()): string[] {
  const days = 15;
  const minimum = 5;
  const pageSize = 24;
  const cutoff = now - days * 86400000;
  const members = new Map<string, { name: string; count: number; last: number }>();
  for (const row of rows) {
    if (row.isSelf || row.userId === bot || row.timestamp < cutoff || row.timestamp > now + 120000 || !row.text.trim() ||
      /^\/|(?:活[跃躍](?:群)?成[员員].{0,3}好感度)|好感度(?:多少|是多少)/.test(row.text)) continue;
    const member = members.get(row.userId) ?? { name: '', count: 0, last: -Infinity };
    member.count++;
    if (row.timestamp >= member.last) {
      member.last = row.timestamp;
      member.name = String(row.displayName ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 32);
    }
    members.set(row.userId, member);
  }
  const active = [...members].filter(([, member]) => member.count >= minimum)
    .sort(([, a], [, b]) => b.count - a.count || b.last - a.last);
  const heading = '【本群活跃成员好感度】';
  const rule = '最近 ' + days + ' 天至少 ' + minimum + ' 条有效文字发言';
  if (!active.length) return [heading + '\n' + rule + '，本地存档暂无符合条件的成员。'];
  const byName = new Map<string, number>();
  for (const [, member] of active) byName.set(member.name, (byName.get(member.name) ?? 0) + 1);
  const pages: string[] = [];
  const total = Math.ceil(active.length / pageSize);
  for (let offset = 0; offset < active.length; offset += pageSize) {
    const page = active.slice(offset, offset + pageSize);
    const lines = page.map(([user, member], i) => {
      const tail = user.slice(-4);
      const label = !member.name ? '成员（尾号 ' + tail + '）' :
        (byName.get(member.name) ?? 0) > 1 ? member.name + '（尾号 ' + tail + '）' : member.name;
      return (offset + i + 1) + '. ' + label + '　' + describe(user);
    });
    pages.push(heading + ' ' + (pages.length + 1) + '/' + total + '\n' + rule + ' · 共 ' + active.length + ' 人\n' + lines.join('\n'));
  }
  return pages;
}
