import type { ContextMessage } from './group-context';

export const explicitRecall = /还记得|還記得|记不记得|記不記得|记得.{0,12}(?:说|說|聊|提|叫|喜欢|喜歡)|(?:上次|以前|之前|早些时候|昨天|前天|上周|刚才|往常).{0,14}(?:说|說|聊|提|问|問|答|告诉|告訴|约|約)/;
const stopWords = new Set('什么 哪个 怎么 之前 以前 上次 记得 刚才 问过 聊过 说过 提过 我们 帮我 一下 芙宁 宁娜 还是 关于 的事 告诉'.split(' '));

function terms(text: string): Set<string> {
  const segments = text.normalize('NFKC').toLowerCase().match(/[\p{Script=Han}]+|[a-z0-9][a-z0-9_-]+/gu) ?? [];
  const words = segments.flatMap(segment => /^[a-z0-9]/.test(segment)
    ? [segment] : Array.from({ length: Math.max(0, segment.length - 1) }, (_, i) => segment.slice(i, i + 2)));
  return new Set(words.filter(word => !stopWords.has(word)).slice(0, 80));
}

export function relevanceFor(query: string): (text: string) => number {
  const searchTerms = terms(query);
  return text => {
    const words = terms(text);
    let score = 0;
    for (const word of searchTerms) if (words.has(word)) score += /^[a-z0-9]/.test(word) ? 2 : 1;
    return score;
  };
}

export function memoryExcerpt(text: string, relevance: (text: string) => number, limit: number): string {
  if (text.length <= limit) return text;
  let best = 0, bestScore = -1;
  for (let start = 0; start < text.length; start += Math.floor(limit / 2)) {
    const score = relevance(text.slice(start, start + limit));
    if (score > bestScore) { best = start; bestScore = score; }
  }
  return (best ? '…' : '') + text.slice(best, best + limit) + (best + limit < text.length ? '…' : '');
}

export function recallDialogue(
  messages: Iterable<ContextMessage>, current: readonly ContextMessage[], source: ContextMessage,
): string | undefined {
  const recentIds = new Set(current.map(message => message.messageId));
  const relevance = relevanceFor(source.text);
  const directRecall = explicitRecall.test(source.text);
  const eligible = Array.from(messages).filter(message =>
    message.messageId !== source.messageId && !recentIds.has(message.messageId) && message.timestamp <= source.timestamp);
  const byId = new Map(eligible.map(message => [message.messageId, message]));
  const candidates = eligible.flatMap(message => {
    const question = message.isSelf && message.replyToMessageId ? byId.get(message.replyToMessageId) : undefined;
    const score = Math.max(relevance(message.text), question ? relevance(question.text) : 0);
    return score >= 2 || directRecall ? [{ message, score }] : [];
  });
  candidates.sort((a, b) => b.score - a.score || b.message.timestamp - a.message.timestamp);
  const entries: string[] = [];
  let size = 0;
  for (const { message, score } of candidates) {
    if (entries.length >= 6 || (score < 2 && entries.length >= 2)) break;
    const line = JSON.stringify([message.isSelf ? '芙宁娜' : '本人', memoryExcerpt(message.text, relevance, 110)]);
    if (size + line.length > 720) break;
    entries.push(line);
    size += line.length + 1;
  }
  return entries.length ? entries.join('\n') : undefined;
}
