import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { app } from 'electron';
import { z } from 'zod';
import type { ContextMessage } from './group-context';

const entrySchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,60}$/), title: z.string().min(1).max(100),
  aliases: z.array(z.string().min(1).max(100)).min(1).max(15),
  file: z.string().regex(/^[a-z0-9-]+\.mp3$/), sha256: z.string().regex(/^[a-f0-9]{64}$/),
  seconds: z.number().positive().max(300), engine: z.literal('seed-vc'),
});
const manifestSchema = z.object({ version: z.literal(1), items: z.array(entrySchema).max(50) });
export type SingingEntry = z.infer<typeof entrySchema>;
function directory(): string { return path.join(app.getAppPath(), 'qq-media', 'covers'); }
export function singingCatalog(): SingingEntry[] {
  try {
    const file = path.join(directory(), 'manifest.json');
    if (fs.lstatSync(file).size > 100000) return [];
    return manifestSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8'))).items;
  } catch { return []; }
}
export function isOwnSingingRequest(text: string): boolean {
  if (/(?:不要|别|別|不许|不許|不用|不想|不需要)(?:再|给我|給我|继续|繼續|你)?(?:唱|翻唱)/.test(text)) return false;
  if (/谁唱|誰唱|谁演唱|誰演唱|谁翻唱|誰翻唱|(?:怎么|怎麼|如何).{0,4}唱|会唱歌吗|會唱歌嗎|唱歌.{0,8}(?:技巧|教学|教學|原理|好处|好處)|歌词.{0,8}(?:意思|含义|含義)/.test(text)) return false;
  return /(?:唱一|唱首|唱段|唱句|唱个|唱個|唱歌|你倒是.{0,4}唱|(?:给我|給我|帮我|幫我|请|請|能不能|快|你来|你來).{0,5}唱)|(?:^|[，,。！!：:\s])唱.{1,60}|^唱[啊呀吧呗唄！!。]*$|(?:用|以).{0,12}(?:自己的|你的|芙芙|芙宁娜|芙寧娜).{0,6}(?:声音|聲音|音色).{0,8}(?:唱|播放)|(?:翻唱|演唱).{1,60}|(?:来一段|來一段|来一首|來一首).{0,8}(?:轻涟|輕漣|轻链|輕鏈|La vaguelette)/i.test(text);
}
export function singingReply(source: ContextMessage, messages: ContextMessage[]): { text: string; coverId?: string } | undefined {
  if (!isOwnSingingRequest(source.text)) return undefined;
  const entries = singingCatalog();
  const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s/g, '');
  const match = (s: string) => entries.filter(e => [e.title, ...e.aliases].some(a => normalize(s).includes(normalize(a))));
  let found = match(source.text);
  // Only an unspecified follow-up may reuse this requester's own same-group context.
  if (!found.length && /^(?:你倒是唱[啊呀吧！!。]*|唱[啊呀吧！!。]*|(?:给我|給我|请|請|芙芙)?(?:唱一首歌|唱首歌|唱一首|唱歌)[吧呀啊！!。]*)$/.test(source.text.replace(/[\s，,]/g, ''))) {
    const previous = messages.slice(-10).filter(m => m.groupId === source.groupId && m.userId === source.userId && m.messageId !== source.messageId && m.timestamp <= source.timestamp);
    for (const message of previous.reverse()) { const selected = match(message.text); if (selected.length) { found = selected; break; } }
    if (!found.length && entries.length === 1) found = entries;
  }
  if (found.length === 1) return { text: `《${found[0].title}》芙芙音色 AI 翻唱。`, coverId: found[0].id };
  if (found.length > 1) return { text: '一次唱一首吧，你想先听哪首？' };
  return { text: entries.length ? `这首还没有制作芙芙音色版本，目前可以唱：${entries.map(e => `《${e.title}》`).join('、')}。` : '本地翻唱模型或歌曲还在准备，暂时没有可以发送的芙芙音色演唱。' };
}
export function readSingingAudio(id: string): { entry: SingingEntry; bytes: Buffer } {
  const entry = singingCatalog().find(e => e.id === id);
  if (!entry) throw new Error('QQ_COVER_NOT_READY');
  const base = fs.realpathSync(directory()), file = path.join(base, entry.file);
  const stat = fs.lstatSync(file), actual = fs.realpathSync(file), rel = path.relative(base, actual);
  if (!stat.isFile() || stat.isSymbolicLink() || rel.startsWith('..') || path.isAbsolute(rel) || stat.size < 512 || stat.size > 5 * 1024 * 1024) throw new Error('QQ_COVER_INVALID');
  const bytes = fs.readFileSync(actual);
  if (createHash('sha256').update(bytes).digest('hex') !== entry.sha256) throw new Error('QQ_COVER_CHANGED');
  if (bytes.subarray(0, 3).toString('ascii') !== 'ID3' && !(bytes[0] === 255 && (bytes[1] & 224) === 224)) throw new Error('QQ_COVER_FORMAT');
  return { entry, bytes };
}
