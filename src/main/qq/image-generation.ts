import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { z } from 'zod';
import { publicAddress } from '../sports-research';
import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import type { LookupFunction } from 'node:net';

const schema = z.object({ enabled: z.boolean().default(true), model: z.string().regex(/^[a-z0-9._-]+$/).default('qwen-image-2.0'),
  apiKey: z.string().max(400).default(''), region: z.enum(['beijing','singapore']).default('beijing'),
  size: z.enum(['1024*1024','1536*1024','1024*1536']).default('1024*1024'),
  userCooldownSeconds: z.number().int().min(10).max(3600).default(60),
  groupCooldownSeconds: z.number().int().min(5).max(3600).default(20) });
export type GeneratedImage = { base64: string; mime: string };
export function imageSettings() {
  const root = app.getAppPath(), file = path.join(root, 'qq-imagegen.json');
  const conf = schema.parse(fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : {});
  let apiKey = conf.apiKey || process.env.DASHSCOPE_API_KEY || '';
  if (!apiKey) {
    try {
      const mcp = JSON.parse(fs.readFileSync(path.join(root, 'mcp-servers.json'), 'utf8').replace(/^\uFEFF/, ''));
      const vision = mcp.servers?.find((s: any) => s.name === 'qwen-vision' && s.enabled !== false);
      if (typeof vision?.env?.DASHSCOPE_API_KEY === 'string') apiKey = vision.env.DASHSCOPE_API_KEY;
    } catch { /* Key remains missing; never use the chat provider's unrelated key. */ }
  }
  return { ...conf, apiKey };
}

export function imagePrompt(text: string): string | undefined {
  const cleaned = text.trim().replace(/^(?:芙宁娜|芙寧娜|芙芙)[，,：:\s]*/, '');
  const lead = cleaned.replace(/^(?:请你|請你|请|請|帮我|幫我|给我|給我|麻烦你|麻煩你)\s*/, '');
  if (/^(?:生图|生圖|画图|畫圖|绘图|繪圖|生成图片|生成圖片).{0,10}(?:功能|接口|教程|怎么用|怎麼用|如何|是什么|是什麼)/.test(lead) || /^画(?:家|饼|质)/.test(lead)) return;
  const subjectFirst = /^(?:生成|制作|製作)(?:一[张張幅个個])?(.+?)(?:的)?(?:图片|圖片|图像|圖像|插画|插畫)[。！!]*$/.exec(lead);
  if (subjectFirst?.[1]) return subjectFirst[1].replace(/的$/, '').trim();
  const match = /^(?:(?:请你|請你|请|請|帮我|幫我|给我|給我|麻烦你|麻煩你)\s*)?(?:生图|生圖|画图|畫圖|绘图|繪圖|(?:生成|制作|製作)(?:一[张張幅]|个|個)?(?:图片|圖片|图像|圖像|插画|插畫)|(?:画|畫)(?:一[张張幅个個])?)(?:\s*[：:,，]\s*)?([\s\S]*)$/.exec(cleaned);
  return match ? match[1].trim() : undefined;
}
export function imageMime(bytes: Buffer): string {
  if (bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  throw Error('IMAGEGEN_INVALID_IMAGE');
}
async function readJSON(response: Response): Promise<any> {
  if (!response.body) throw Error('IMAGEGEN_SERVICE_ERROR');
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  try { for (;;) { const item = await reader.read(); if (item.done) break; size += item.value.length;
    if (size > 1024 * 1024) throw Error('IMAGEGEN_RESPONSE_TOO_LARGE'); chunks.push(item.value); } }
  finally { await reader.cancel().catch(() => {}); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// Only provider OSS result hosts are accepted; redirects are deliberately disabled.
export async function downloadGeneratedImage(raw: string, signal: AbortSignal): Promise<GeneratedImage> {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !/^[a-z0-9.-]+\.oss(?:-[a-z0-9-]+)?\.aliyuncs\.com$/i.test(url.hostname)) throw Error('IMAGEGEN_IMAGE_HOST_DENIED');
  signal.throwIfAborted();
  const addresses = await lookup(url.hostname, { all: true });
  signal.throwIfAborted();
  if (!addresses.length || addresses.some(a => !publicAddress(a.address))) throw Error('IMAGEGEN_IMAGE_HOST_DENIED');
  const address = addresses[0];
  return new Promise((resolve, reject) => {
    const req = request(url, { signal, headers: { Accept: 'image/png,image/jpeg,image/webp' },
      lookup: ((_host, options, cb) => options.all ? cb(null, [address]) : cb(null, address.address, address.family)) as LookupFunction,
    }, res => {
      if (res.statusCode !== 200 || !/^image\//i.test(res.headers['content-type'] ?? '')) {
        res.destroy(); reject(Error('IMAGEGEN_DOWNLOAD_FAILED')); return;
      }
      const chunks: Buffer[] = []; let size = 0;
      res.on('data', (bytes: Buffer) => { size += bytes.length;
        if (size > 10 * 1024 * 1024) { req.destroy(Error('IMAGEGEN_IMAGE_TOO_LARGE')); return; } chunks.push(bytes); });
      res.on('error', reject);
      res.on('end', () => { try { const bytes = Buffer.concat(chunks); const mime = imageMime(bytes);
        resolve({ base64: bytes.toString('base64'), mime }); } catch (e) { reject(e); } });
    });
    req.setTimeout(15000, () => req.destroy(Error('IMAGEGEN_DOWNLOAD_TIMEOUT'))); req.on('error', reject); req.end();
  });
}

export async function generateImage(prompt: string, signal: AbortSignal): Promise<GeneratedImage> {
  if (!prompt || prompt.length > 2000) throw Error('IMAGEGEN_PROMPT_LENGTH');
  const conf = imageSettings();
  if (!conf.enabled) throw Error('IMAGEGEN_DISABLED');
  if (!conf.apiKey) throw Error('IMAGEGEN_KEY_MISSING');
  const host = conf.region === 'singapore' ? 'dashscope-intl.aliyuncs.com' : 'dashscope.aliyuncs.com';
  const response = await fetch(`https://${host}/api/v1/services/aigc/multimodal-generation/generation`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + conf.apiKey },
    body: JSON.stringify({ model: conf.model, input: { messages: [{ role: 'user', content: [{ text: prompt }] }] },
      parameters: { n: 1, size: conf.size, watermark: true, prompt_extend: true } }),
  });
  if (response.status === 401 || response.status === 403) throw Error('IMAGEGEN_AUTH');
  if (response.status === 429) throw Error('IMAGEGEN_RATE_LIMIT');
  if (!response.ok) throw Error('IMAGEGEN_SERVICE_ERROR');
  const data = await readJSON(response);
  if (data.code) {
    if (/inappropriate|sensitive|content.*risk/i.test(String(data.code))) throw Error('IMAGEGEN_REJECTED');
    throw Error('IMAGEGEN_SERVICE_ERROR');
  }
  const image = data.output?.choices?.[0]?.message?.content?.find((c: any) => typeof c.image === 'string')?.image;
  if (typeof image !== 'string') throw Error('IMAGEGEN_NO_RESULT');
  return downloadGeneratedImage(image, AbortSignal.any([signal, AbortSignal.timeout(20000)]));
}

let active = false;
const users = new Map<string, number>(), groups = new Map<string, number>();
export async function imageReply(text: string, group: string, user: string, signal: AbortSignal): Promise<{ text: string; generatedImage?: GeneratedImage } | undefined> {
  const prompt = imagePrompt(text); if (prompt === undefined) return;
  if (!prompt) return { text: '想画什么？告诉我主体、风格和场景，例如：帮我画一张水彩风格的枫丹海边日落。' };
  if (prompt.length > 2000) return { text: '绘图描述请控制在2000字以内。' };
  let conf: ReturnType<typeof imageSettings>;
  try { conf = imageSettings(); } catch { return { text: '生图配置格式不正确，请检查qq-imagegen.json。' }; }
  if (!conf.enabled) return { text: '当前生图功能已关闭。' };
  if (!conf.apiKey) return { text: '还没有配置生图服务Key，请在qq-imagegen.json或百炼环境配置中设置。' };
  const now = Date.now(), id = group + ':' + user;
  if (active) return { text: '画笔正忙着呢，当前有一张图片在生成，请稍后再试。' };
  if (now - (users.get(id) ?? 0) < conf.userCooldownSeconds * 1000 || now - (groups.get(group) ?? 0) < conf.groupCooldownSeconds * 1000)
    return { text: '刚刚提交过绘图请求，稍等一会儿再画下一张吧。' };
  // Reserve before calling the billable API. No automatic retries.
  active = true; users.set(id, now); groups.set(group, now);
  for (const [key, time] of users) if (now - time > 3600000) users.delete(key);
  try {
    const generatedImage = await generateImage(prompt, signal);
    console.log('[QQ] imagegen=success');
    return { text: '画好啦，这是一张AI生成的图片。', generatedImage };
  } catch (error) {
    signal.throwIfAborted();
    const code = error instanceof Error && /^IMAGEGEN_[A-Z_]+$/.test(error.message) ? error.message : 'IMAGEGEN_FAILED';
    console.warn('[QQ] imagegen=' + code);
    const messages: Record<string, string> = {
      IMAGEGEN_AUTH: '生图服务鉴权未通过，请检查百炼Key、地域及模型权限。',
      IMAGEGEN_RATE_LIMIT: '生图服务暂时限流，请稍后再试。',
      IMAGEGEN_REJECTED: '这次描述未通过生图服务审核，请换一种描述。',
    };
    return { text: messages[code] ?? '这次图片没有生成完成，请稍后再试；不会用搜索图片或表情包冒充生成结果。' };
  } finally { active = false; }
}
