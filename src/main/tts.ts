// MiniMax TTS 语音合成（主进程）
//
// 使用原生fetch进行HTTP语音合成；桌面与QQ共用配置和鉴权。
// 配置保存于 userData/tts-config.json；apiKey 可回退到环境变量 MINIMAX_API_KEY。
// API 参考：https://platform.minimaxi.com/document

import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { TtsConfig, TtsSpeakResult } from '../shared/chat-types';

const DEFAULT_MODEL = 'speech-2.8-hd';

// ---- 配置读写 ----

function configPath(): string {
  return path.join(app.getPath('userData'), 'tts-config.json');
}

export function loadTtsConfig(): TtsConfig {
  try {
    const raw = fs.readFileSync(configPath(), 'utf-8');
    return JSON.parse(raw) as TtsConfig;
  } catch {
    return { enabled: false };
  }
}

export function saveTtsConfig(patch: Partial<TtsConfig>): TtsConfig {
  const merged: TtsConfig = { ...loadTtsConfig(), ...patch };
  try {
    fs.mkdirSync(path.dirname(configPath()), { recursive: true });
    fs.writeFileSync(configPath(), JSON.stringify(merged, null, 2), 'utf-8');
  } catch (err) {
    console.error('[TTS] failed to save config:', err);
  }
  return merged;
}

/** 归一化配置：填入默认值，apiKey 优先取环境变量 */
export function resolveTtsConfig(): Required<TtsConfig> {
  const cfg = loadTtsConfig();
  return {
    enabled: Boolean(cfg.enabled),
    apiKey: cfg.apiKey || process.env.MINIMAX_API_KEY || '',
    voiceId: cfg.voiceId || '',
    model: cfg.model === 'speech-2.8-turbo' ? 'speech-2.8-turbo' : DEFAULT_MODEL,
    speed: typeof cfg.speed === 'number' ? Math.min(2, Math.max(0.5, cfg.speed)) : 1,
    volume: typeof cfg.volume === 'number' ? Math.min(2, Math.max(0, cfg.volume)) : 1,
  };
}

// ---- Shared MiniMax HTTP synthesis ----

interface SynthesizeOptions {
  apiKey: string;
  voiceId: string;
  text: string;
  model?: 'speech-2.8-hd' | 'speech-2.8-turbo';
  speed?: number;
  volume?: number;
  /** 超时毫秒，默认 30000 */
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** Shared HTTP transport: works with native fetch, with explicit auth and cancellation. */
export async function synthesizeMiniMaxHttp(opts: SynthesizeOptions): Promise<{ audio: Buffer; durationMs: number }> {
  if (!opts.apiKey || !opts.voiceId || !opts.text.trim()) throw new Error('TTS_CONFIG_OR_TEXT_EMPTY');
  const signal = opts.signal ? AbortSignal.any([opts.signal, AbortSignal.timeout(opts.timeoutMs ?? 30000)])
    : AbortSignal.timeout(opts.timeoutMs ?? 30000);
  const response = await fetch('https://api.minimax.cn/v1/t2a_v2', {
    method: 'POST', signal,
    headers: { Authorization: `Bearer ${opts.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: opts.model ?? DEFAULT_MODEL, text: opts.text, stream: false, output_format: 'hex',
      voice_setting: { voice_id: opts.voiceId, speed: opts.speed ?? 1, vol: opts.volume ?? 1, pitch: 0 },
      audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1 } }),
  });
  if (!response.ok) throw new Error(`TTS_HTTP_${response.status}`);
  const result = await response.json() as { base_resp?: { status_code?: number }; data?: { audio?: string }; extra_info?: { audio_length?: number } };
  const hex = result.data?.audio;
  if (result.base_resp?.status_code !== 0 || typeof hex !== 'string' || !hex.length || hex.length % 2 || hex.length > 20 * 1024 * 1024 || !/^[\da-f]+$/i.test(hex)) throw new Error('TTS_AUDIO_INVALID');
  return { audio: Buffer.from(hex, 'hex'), durationMs: Number(result.extra_info?.audio_length ?? 0) };
}

/** 朗读前清理文本：去掉括号内的动作/舞台说明（如（眨眨眼）），避免被语音读出 */
export function cleanTtsText(raw: string): string {
  let text = String(raw ?? '');
  // 反复去除全角/半角括号与方括号内容（支持嵌套），直到没有可去除的内容
  for (let i = 0; i < 5; i++) {
    const cleaned = text
      .replace(/（[^（）]*）/g, '')
      .replace(/\([^()]*\)/g, '')
      .replace(/【[^【】]*】/g, '')
      .replace(/\[[^\[\]]*\]/g, '');
    if (cleaned === text) break;
    text = cleaned;
  }
  // 合并多余空白，避免出现连续空格/换行
  return text.replace(/\s+/g, ' ').trim();
}

/** Both desktop playback and QQ voice share the same verified HTTP transport. */
export async function synthesizeMiniMax(opts: SynthesizeOptions): Promise<Buffer> {
  return (await synthesizeMiniMaxHttp(opts)).audio;
}

/** 供 IPC 调用：合成一句，返回渲染进程可直接播放的结果；失败时返回空音频而不是抛错（不阻塞聊天） */
export async function speakWithConfig(text: string): Promise<TtsSpeakResult> {
  const cfg = resolveTtsConfig();
  if (!cfg.enabled) return { audioBase64: '', format: 'mp3' };
  if (!cfg.apiKey || !cfg.voiceId) {
    return { audioBase64: '', format: 'mp3', error: '未配置 MiniMax API Key / 音色 ID' };
  }
  const cleanText = cleanTtsText(text);
  if (!cleanText) return { audioBase64: '', format: 'mp3', error: '文本为空' };
  try {
    const audio = await synthesizeMiniMax({
      apiKey: cfg.apiKey,
      voiceId: cfg.voiceId,
      text: cleanText,
      model: cfg.model,
      speed: cfg.speed,
      volume: cfg.volume,
    });
    return { audioBase64: audio.toString('base64'), format: 'mp3' };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[TTS] 合成失败:', message);
    return { audioBase64: '', format: 'mp3', error: message };
  }
}
