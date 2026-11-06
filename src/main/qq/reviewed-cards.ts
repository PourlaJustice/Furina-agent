import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
const qq = z.string().regex(/^\d{5,15}$/);
const messageId = z.string().regex(/^-?\d+$/);
export const reviewedCardSchema = z.object({
  id: z.string().regex(/^rc[0-9a-f]{12}$/), groupId: qq, qq,
  name: z.string().min(1).max(80), intro: z.string().min(1).max(400),
  tags: z.array(z.string().min(1).max(40)).min(1).max(12),
  portrait: z.array(z.string().min(1).max(300)).min(1).max(6),
  behaviors: z.array(z.string().min(1).max(200)).max(6),
  scenes: z.array(z.object({ quote: z.string().min(1).max(240), messageId, time: z.number().int().positive() })).min(1).max(5),
  sourceMessageIds: z.array(messageId).min(1).max(5000),
  throughAt: z.number().int().positive(),
});
export type ReviewedCard = z.infer<typeof reviewedCardSchema>;
const fileSchema = z.object({
  version: z.literal(1), groupId: qq,
  coverage: z.object({ startAt: z.number().int().positive(), endAt: z.number().int().positive(), complete15Days: z.boolean(), totalMessages: z.number().int().nonnegative() }),
  cards: z.array(reviewedCardSchema).max(1000),
});
export function loadReviewedCards(root: string, groups: string[], now = Date.now()): ReviewedCard[] {
  const directory = path.join(root, '.qq-member-cards');
  try { const stat = fs.lstatSync(directory); if (!stat.isDirectory() || stat.isSymbolicLink()) return []; } catch { return []; }
  const result: ReviewedCard[] = [];
  for (const group of [...new Set(groups)].filter(g => /^\d{5,15}$/.test(g))) {
    const file = path.join(directory, group + '.json');
    if (!fs.existsSync(file)) continue;
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) throw new Error('FILE_INVALID');
      const data = fileSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')));
      if (data.groupId !== group || data.coverage.startAt > data.coverage.endAt || data.coverage.endAt > now + 60000) throw new Error('SCOPE_INVALID');
      const seen = new Set<string>();
      for (const card of data.cards) {
        if (card.groupId !== group || card.throughAt !== data.coverage.endAt || card.throughAt < now - 30 * 86400000 || seen.has(card.qq)
          || card.scenes.some(s => s.time < data.coverage.startAt || s.time > data.coverage.endAt || !card.sourceMessageIds.includes(s.messageId))) throw new Error('CARD_INVALID');
        seen.add(card.qq);
      }
      result.push(...data.cards);
    } catch { console.warn(`[QQ] reviewed_cards status=file_invalid group=${group}`); }
  }
  return result;
}
function plain(text: string): string { return text.replace(/[\r\n]+/g, ' ').trim(); }
export function renderReviewedCard(card: ReviewedCard, displayName: string, additions: string[] = []): string {
  const lines = ['【' + plain(displayName).slice(0, 80) + '的群聊角色卡】', '', plain(card.intro), '', '核心标签：', card.tags.map(plain).join(' / '), '', '群内画像：', ...card.portrait.map(plain)];
  if (card.behaviors.length) lines.push('', '典型互动：', ...card.behaviors.map(plain));
  lines.push('', '聊天名场面：', ...card.scenes.map(s => '“' + plain(s.quote) + '”'));
  if (additions.length) lines.push('', '近期补充：', ...additions.slice(0, 3).map(plain));
  return lines.join('\n');
}