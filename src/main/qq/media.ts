import type { GeneratedImage } from './image-generation';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { isOwnSingingRequest, readSingingAudio } from './singing';
import type { DiningChoice } from './dining-adoption';
import { app } from 'electron';
import { cleanTtsText, resolveTtsConfig, synthesizeMiniMaxHttp } from '../tts';
import type { V2Config } from './config';
import type { Segment } from './group-context';
import type { QQFavoriteStickers } from './favorite-stickers';
import { isSongRequest, prepareSongClip, type QQSongAudio } from './song-audio';
export type ReplyPlan = { action: 'reply' | 'wait' | 'ignore'; text: string; stickerId?: string; selectedFavorite?: boolean; voice: boolean; replyToMessageId?: string; collectSticker?: { attachmentId: string; description: string; tags: string[] }; song?: QQSongAudio; coverId?: string; singingHandled?: boolean; generatedImage?: GeneratedImage; diningRecommendations?: DiningChoice[]; diningFollowup?: import('./dining-location').DiningOptions | null; keepDialogue?: boolean };
export function voiceText(raw: string): string { return cleanTtsText(raw).replace(/```[\s\S]*?```/g, '').replace(/https?:\/\/\S+/g, '').replace(/[*#_`]/g, '').trim(); }
const planSchema = z.object({ action: z.enum(['reply', 'wait', 'ignore']).default('reply'), text: z.string().max(6000).default(''), stickerId: z.string().max(80).nullable().optional(), voice: z.boolean().default(false), replyToMessageId: z.string().max(30).nullable().optional(), collectSticker: z.object({ attachmentId: z.string().max(80), description: z.string().min(1).max(300), tags: z.array(z.string().max(30)).max(8).default([]) }).nullable().optional() });
export function parseReplyPlan(text: string): ReplyPlan {
  const stripped = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let raw: unknown;
  try { raw = JSON.parse(stripped); } catch { return { action: 'reply', text: text.trim().slice(0, 1200), voice: false }; }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { action: 'reply', text: text.trim().slice(0, 1200), voice: false };
  const plan = planSchema.parse(raw);
  return { ...plan, text: Array.from(plan.text.trim()).slice(0, 1200).join(''), stickerId: plan.stickerId ?? undefined, replyToMessageId: plan.replyToMessageId ?? undefined, collectSticker: plan.collectSticker ?? undefined };
}
const manifestSchema = z.object({ version: z.literal(1), items: z.array(z.object({ id: z.string().regex(/^[\w-]{1,80}$/), file: z.string(), tags: z.array(z.string()).default([]), description: z.string().max(300), enabled: z.boolean().default(true) })).max(60) });
type Sticker = z.infer<typeof manifestSchema>['items'][number] & { absolutePath: string };
export class QQMedia {
  private stickers: Sticker[] = [];
  private lastSticker = new Map<string, { id: string; at: number }>();
  private voiceAt = new Map<string, number[]>();
  private autoVoiceAt = new Map<string, number[]>();
  private songAt = new Map<string, number[]>();
  voiceState = 'configured_unverified';
  constructor(private config: V2Config, private favorites?: QQFavoriteStickers) {
    const root = app.getAppPath();
    const directory = path.resolve(root, config.media.stickers.directory);
    const relative = path.relative(root, directory);
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('STICKER_DIRECTORY_OUTSIDE_PROJECT');
    if (config.media.stickers.enabled && config.media.stickers.source !== 'qq-favorites' && fs.existsSync(path.join(directory, 'manifest.json'))) {
      const realDirectory = fs.realpathSync(directory);
      const manifest = manifestSchema.parse(JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8')));
      const ids = new Set<string>();
      for (const item of manifest.items.filter(i => i.enabled)) {
        const file = path.resolve(directory, item.file);
        const rel = path.relative(realDirectory, fs.realpathSync(file));
        const stat = fs.lstatSync(file);
        if (rel.startsWith('..') || path.isAbsolute(rel) || !stat.isFile() || stat.isSymbolicLink() || stat.size > 4 * 1024 * 1024
          || !/\.(png|jpe?g|gif|webp)$/i.test(file) || ids.has(item.id)) throw new Error('STICKER_INDEX_INVALID');
        ids.add(item.id); this.stickers.push({ ...item, absolutePath: file });
      }
    }
  }
  catalog(): string { return JSON.stringify([...(this.favorites?.list() ?? []), ...this.stickers.map(({ id, tags, description }) => ({ id, tags, description }))]); }
  status(): Record<string, unknown> {
    const tts = resolveTtsConfig();
    return { stickers: this.stickers.length + (this.favorites?.count() ?? 0), stickerSource: this.config.media.stickers.source, voice: tts.apiKey && tts.voiceId ? this.voiceState : 'not_configured' };
  }
  async prepare(group: string, plan: ReplyPlan, source: string, voiceMode: 'auto' | 'requested' | 'off', signal: AbortSignal): Promise<Segment[][]> {
    const batches: Segment[][] = [];
    let text = plan.text;
    if (plan.generatedImage) {
      signal.throwIfAborted();
      return [[{ type: 'image', data: { file: 'base64://' + plan.generatedImage.base64 } },
        { type: 'text', data: { text: plan.text } }]];
    }
    if (plan.selectedFavorite && plan.stickerId) {
      signal.throwIfAborted();
      try {
        const file = this.favorites?.file(plan.stickerId, true);
        if (file) {
          const bytes = fs.readFileSync(file);
          return [[{ type: 'image', data: { file: 'base64://' + bytes.toString('base64'), sub_type: 1 } },
            { type: 'text', data: { text: plan.text } }]];
        }
      } catch { /* The collection may have changed after opening its preview. */ }
      return [[{ type: 'text', data: { text: '这张收藏表情已无法读取，请重新查看相册再选。' } }]];
    }
    const forbidVoice = /(?:不要|别|別|不用|不想|不需要|关闭|關閉|不方便).{0,8}(?:语音|語音)|(?:语音|語音).{0,4}(?:不要|关掉|關掉|关闭|關閉)|只(?:发|發|用)文字|用文字(?:回复|回覆)|文字就好/.test(source);
    if (plan.coverId) {
      const at = Date.now(), history = (this.songAt.get(group) ?? []).filter(t => at - t < 3600000);
      if (forbidVoice || voiceMode === 'off' || !this.config.media.voice.enabled) return [[{ type: 'text', data: { text: '当前只使用文字，翻唱语音未发送。' } }]];
      if (history.length >= 12 || at - (history.at(-1) ?? 0) < 30000) return [[{ type: 'text', data: { text: '歌曲语音发得有些频繁了，请稍后再点。' } }]];
      try {
        signal.throwIfAborted();
        const { entry, bytes } = readSingingAudio(plan.coverId);
        this.songAt.set(group, [...history, at]);
        return [[{ type: 'record', data: { file: 'base64://' + bytes.toString('base64') } }], [{ type: 'text', data: { text: '《' + entry.title + '》芙芙音色 AI 翻唱。' } }]];
      } catch { signal.throwIfAborted(); console.warn('[QQ] cover status=prepare_failed'); return [[{ type: 'text', data: { text: '这次芙芙音色翻唱未能读取，请检查本地生成文件。' } }]]; }
    }
    // Never substitute the original singer or TTS when the member asks Furina to sing.
    if (isOwnSingingRequest(source)) return [[{ type: 'text', data: { text: plan.singingHandled && !plan.song && text ? text : '这首还没有可发送的芙芙音色翻唱。' } }]];
    if (plan.song) {
      const at = Date.now(), history = (this.songAt.get(group) ?? []).filter(t => at - t < 3600000);
      if (forbidVoice || voiceMode === 'off' || !this.config.media.voice.enabled) return [[{ type: 'text', data: { text: '当前只使用文字，歌曲语音未发送。' } }]];
      if (history.length >= 12 || at - (history.at(-1) ?? 0) < 30000) return [[{ type: 'text', data: { text: '歌曲语音发得有些频繁了，请稍后再点。' } }]];
      this.songAt.set(group, [...history, at]);
      try {
        const clip = await prepareSongClip(plan.song, signal);
        return [[{ type: 'record', data: { file: `base64://${clip.toString('base64')}` } }], [{ type: 'text', data: { text: `《${plan.song.title}》${plan.song.artist ? ' — ' + plan.song.artist : ''}\n原曲片段，约${plan.song.seconds}秒。` } }]];
      } catch { signal.throwIfAborted(); console.warn('[QQ] song status=prepare_failed'); return [[{ type: 'text', data: { text: '这次歌曲音频没能处理成功，暂时发不了歌曲语音。不会用朗读来代替演唱。' } }]]; }
    }
    if (isSongRequest(source)) return [[{ type: 'text', data: { text: /歌名|哪首|哪一首|什么歌|什麼歌|歌手/.test(text)
      ? text : '这次还没取得可发送的歌曲音频，不能把朗读当作唱歌。告诉我准确的歌名和歌手，我再试着找音源。' } }]];
    const requestedVoice = !forbidVoice && /(?:用|发|發|来|來|换成|換成|说|說|读|讀).{0,8}(?:语音|語音)|(?:语音|語音).{0,8}(?:说|說|读|讀|回复|回覆)|说出来|說出來|读给我|讀給我/.test(source);
    const requestedSticker = /表情包|发张图|發張圖/.test(source);
    const sticker = this.stickers.find(i => i.id === plan.stickerId);
    const stickerFile = plan.stickerId ? this.favorites?.file(plan.stickerId) ?? sticker?.absolutePath : undefined;
    const last = this.lastSticker.get(group);
    const useSticker = stickerFile && (requestedSticker || (!last || (last.id !== plan.stickerId && Date.now() - last.at >= this.config.media.stickers.cooldownSeconds * 1000)));
    const cfg = this.config.media.voice;
    const now = Date.now();
    const all = (this.voiceAt.get(group) ?? []).filter(t => now - t < 3600000);
    const autos = (this.autoVoiceAt.get(group) ?? []).filter(t => now - t < 3600000);
    const autoAllowed = voiceMode === 'auto' && autos.length < cfg.autoMaxPerHour && now - (autos.at(-1) ?? 0) >= cfg.autoCooldownSeconds * 1000;
    const wantVoice = !forbidVoice && cfg.enabled && voiceMode !== 'off' && all.length < cfg.totalMaxPerHour && (requestedVoice || (plan.voice && autoAllowed));
    if (wantVoice && text) {
      const spoken = voiceText(text);
      if (spoken && Array.from(spoken).length <= cfg.maxCharacters) {
        all.push(now); this.voiceAt.set(group, all);
        if (!requestedVoice) { autos.push(now); this.autoVoiceAt.set(group, autos); }
        try {
          const tts = resolveTtsConfig();
          const audio = await synthesizeMiniMaxHttp({ ...tts, text: spoken, signal, timeoutMs: 30000 });
          if (audio.durationMs <= 0 || audio.durationMs > cfg.maxSeconds * 1000 || audio.audio.length > 5 * 1024 * 1024) throw new Error('VOICE_DURATION_LIMIT');
          signal.throwIfAborted();
          this.voiceState = 'synthesis_verified';
          return [[{ type: 'record', data: { file: `base64://${audio.audio.toString('base64')}` } }]];
        } catch {
          signal.throwIfAborted();
          console.warn('[QQ] voice status=failed fallback=text');
          if (requestedVoice) text += '\n（这次语音没能生成，先把文字发给你。）';
        }
      } else if (requestedVoice) text += '\n（内容较长，先用文字发给你；可以让我分成短句念。）';
    } else if (requestedVoice) text += '\n（当前语音已关闭或达到频率上限，先用文字回复。）';
    const parts: Segment[] = [];
    if (text) parts.push({ type: 'text', data: { text } });
    if (useSticker) parts.push({ type: 'image', data: { file: `base64://${fs.readFileSync(stickerFile).toString('base64')}`, sub_type: 1 } });
    if (parts.length) batches.push(parts);
    return batches;
  }
  sent(group: string, plan: ReplyPlan, parts: Segment[]): void {
    if (parts.some(p => p.type === 'image') && plan.stickerId) this.lastSticker.set(group, { id: plan.stickerId, at: Date.now() });
    if (parts.some(p => p.type === 'record')) this.voiceState = 'qq_send_acknowledged';
  }
}
