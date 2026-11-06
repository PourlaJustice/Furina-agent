import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { app } from 'electron';
import { tool, type StructuredToolInterface } from '@langchain/core/tools';
import { z } from 'zod';
import { mcpManager } from '../ai/mcp';
import type { ToolDef } from '../agent';
import { buildQQBasicTools } from './qq-agent';
import type { V2Config } from './config';
import type { ContextMessage } from './group-context';
import type { Trigger } from './reply-policy';
import { QQTasks } from './reminder-tools';
import { nativeQQVisionEnabled } from './vision';
import { trustedSongURL, type QQSongAudio } from './song-audio';
import { searchPublicWeb, searchRestaurants, type SearchResult } from './public-search';
import { requesterLocation } from './dining-location';
import type { DiningChoice } from './dining-adoption';
import { getWorldsSnapshot, compactWorldsSnapshot, type WorldsSnapshot } from './worlds-data';

export type QQInvocation = { groupId: string; requesterQQ: string; sourceMessageId: string; trigger: Trigger; signal: AbortSignal; messages: ContextMessage[]; forceReply?: boolean; chatTarget?: { qq: string; name: string }; memberMemory?: string; diningPreferences?: DiningChoice[] };
export function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('QQ_ABORTED'));
  return new Promise((resolve, reject) => {
    const abort = () => reject(new Error('QQ_ABORTED'));
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
function isQQImage(url: URL): boolean {
  return url.protocol === 'https:' && ['qpic.cn', 'qq.com', 'gtimg.cn'].some(domain => url.hostname === domain || url.hostname.endsWith('.' + domain));
}
export function desktopIntentAllows(name: string, text: string): boolean {
  if (name === 'get_time' || name === 'calc' || name === 'get_weather' || name.startsWith('qweather__')) return true;
  if (/全部.{0,4}(?:工具|MCP)|所有.{0,4}(?:工具|MCP)/i.test(text) || text.includes(name)) return true;
  if (name.startsWith('filesystem__') || ['list_dir', 'read_file', 'write_file', 'delete_file', 'move_file'].includes(name)) return /文件|檔案|目录|目錄|桌面|路径|路徑|读取|讀取|保存|存储|儲存|文档|文檔|表格|删除|刪除|复制|複製|移动|移動/.test(text);
  if (name.startsWith('playwright__') || name === 'web_search') return /网页|網頁|网站|網站|浏览|瀏覽|搜索|搜尋|查资料|查資料|网址|網址|https?:|百度|维基|維基|打开|打開|查一下|查询|查詢/.test(text);
  if (name.startsWith('netease-music__')) return /音乐|音樂|歌曲|歌单|歌單|点歌|點歌|听|聽|放|唱|播放|暂停|暫停|音量|切歌|歌词|歌詞/.test(text);
  if (name.startsWith('sqlite__')) return /数据库|資料庫|SQL|统计|統計|聊天记录|聊天記錄|记住|記住|记录|記錄|数据|資料/i.test(text);
  if (name.startsWith('qwen-vision__') || name === 'screen_shot') return /图片|圖片|截图|截圖|屏幕|螢幕|桌面|识别|識別|看看/.test(text);
  if (name === 'open_path') return /打开|打開|启动|啟動/.test(text);
  return text.includes(name.split('__')[0]);
}
async function downloadGroupImage(url: string, signal: AbortSignal): Promise<string> {
  if (!isQQImage(new URL(url))) throw new Error('GROUP_IMAGE_URL_INVALID');
  const response = await fetch(url, { signal, redirect: 'error' });
  if (!response.ok || !/^image\//i.test(response.headers.get('content-type') ?? '') || !response.body) throw new Error('GROUP_IMAGE_INVALID');
  const chunks: Buffer[] = []; let size = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      const item = await reader.read(); if (item.done) break;
      size += item.value.length;
      if (size > 8 * 1024 * 1024) throw new Error('GROUP_IMAGE_TOO_LARGE');
      chunks.push(Buffer.from(item.value));
    }
  } finally { await reader.cancel().catch(() => {}); }
  const directory = path.join(app.getPath('userData'), 'qq-bot', 'image-cache');
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, randomUUID() + '.image');
  fs.writeFileSync(file, Buffer.concat(chunks)); return file;
}
export async function buildQQV2Tools(config: V2Config, context: QQInvocation, tasks: QQTasks): Promise<{ tools: StructuredToolInterface[]; used: () => number; song: () => QQSongAudio | undefined; network: () => { searches: SearchResult[]; restaurants: Record<string, unknown>[]; worlds: WorldsSnapshot[] } }> {
  await withAbort(mcpManager.init(), context.signal);
  const owner = config.toolAccess.ownerQQs.includes(context.requesterQQ);
  const explicit = context.trigger !== 'proactive';
  let used = 0;
  const networkEvidence: { searches: SearchResult[]; restaurants: Record<string, unknown>[]; worlds: WorldsSnapshot[] } = { searches: [], restaurants: [], worlds: [] };
  let song: QQSongAudio | undefined;
  const cache = new Map<string, Promise<string>>();
  function run(name: string, args: unknown, execute: () => Promise<unknown>): Promise<string> {
    context.signal.throwIfAborted();
    const key = name + ':' + JSON.stringify(args);
    if (cache.has(key)) return cache.get(key)!;
    if (++used > config.toolAccess.maxCallsPerTurn) return Promise.resolve('本轮工具调用次数已达上限，请用已有结果回答。');
    const request = (async () => {
      console.log(`[QQ] tool=${name} status=start group=${context.groupId}`);
      try {
        const result = await withAbort(execute(), context.signal);
        context.signal.throwIfAborted();
        console.log(`[QQ] tool=${name} status=done group=${context.groupId}`);
        return String(result ?? '').slice(0, 6000);
      } catch {
        console.warn(`[QQ] tool=${name} status=error group=${context.groupId}`);
        return '该工具本次未返回确定的成功结果。操作结果可能未知，不要重复执行或声称已经完成。';
      }
    })();
    cache.set(key, request); return request;
  }
  const tools: StructuredToolInterface[] = buildQQBasicTools().map(base => tool(
    async (args: Record<string, unknown>) => run(base.name, args, async () => (base as StructuredToolInterface).invoke(args)),
    { name: base.name, description: base.description, schema: base.schema },
  ));
  function add(def: ToolDef, checkConfirmation = false): void {
    if (tools.some(t => t.name === def.name)) return;
    // LangChain accepts native JSON Schema: preserve enum, arrays, nested objects and server constraints.
    tools.push(tool(async (args: Record<string, unknown>) => run(def.name, args, async () => {
      context.signal.throwIfAborted();
      if (checkConfirmation && def.dangerous) {
        const { confirmGate } = await import('../agent.js');
        const allowed = await withAbort(confirmGate('qq:' + def.name, { ...args, _QQ来源: `${context.groupId}/${context.requesterQQ}` }), context.signal);
        if (!allowed) return '主人拒绝或未确认本次桌面操作。';
      }
      context.signal.throwIfAborted();
      return await def.execute(args);
    }), { name: def.name, description: def.description, schema: def.parameters as any }));
  }
  tools.push(tool(async ({year}) => run('lol_worlds_snapshot',{year},async()=>{
    const snapshot=await getWorldsSnapshot(year,context.signal);networkEvidence.worlds.push(snapshot);return compactWorldsSnapshot(snapshot);
  }), {name:'lol_worlds_snapshot',description:'直接读取英雄联盟赛事官网本届Worlds赛程和GPR，核实瑞士轮战绩、已交手记录、各战绩池及已赛/待赛状态，按常规不重赛规则计算对阵。名单不完整时只给明确条件分支，不能当作已确定结果。不需要搜索Key，不在电脑上打开浏览器。',schema:z.object({year:z.number().int().min(2020).max(2100)})}));
  tools.push(tool(async ({ query, topic }) => run('web_search', { query, topic }, async () => { const result = await searchPublicWeb(query, context.signal, topic); networkEvidence.searches.push(result); return JSON.stringify(result); }), {
    name: 'web_search', description: '只读联网搜索，所有群成员均可查询公开新闻、游戏赛事、赛程、比分、官网等。返回来源链接、摘要、检索时间和可用的发布日期；不打开本机浏览器。不要发送群友档案、凭据或整段聊天。',
    schema: z.object({ query: z.string().trim().min(1).max(200), topic: z.enum(['general','news']).default('general') }),
  }));
  tools.push(tool(async ({ city, area, cuisine, budgetPerPerson }) => run('restaurant_search', { city, area, cuisine, budgetPerPerson }, async () => {
    const location = requesterLocation(context.messages, context.groupId, context.requesterQQ, context.sourceMessageId);
    const sourceIndex = context.messages.findIndex(m => m.groupId === context.groupId && m.userId === context.requesterQQ && m.messageId === context.sourceMessageId && !m.isSelf);
    const ownText = sourceIndex < 0 ? '' : context.messages.slice(Math.max(0, sourceIndex - 9), sourceIndex + 1).filter(m => m.groupId === context.groupId && m.userId === context.requesterQQ && !m.isSelf && Date.now() - m.timestamp <= 15 * 60000 && Date.now() - m.timestamp >= -60000).map(m => m.text).join('\n');
    const cityName = city.replace(/市$/, '').trim();
    if (!location && (!cityName || !area || !ownText.includes(cityName) || !ownText.includes(area))) {
      const result = { status: 'unavailable', needsLocation: true, message: '请先询问提问者本人所在的城市和具体地标，或请本人分享QQ位置卡片。只能使用当前群最近10条、15分钟内本人提供的位置，不能使用其他群友位置、QQ资料地区或主人电脑IP。' };
      networkEvidence.restaurants.push(result); return JSON.stringify(result);
    }
    const result = await searchRestaurants({ city: location ? '' : city, area: location ? '' : area, cuisine, budgetPerPerson, preferredRestaurants: context.diningPreferences, ...(location ? { location } : {}) }, context.signal);
    networkEvidence.restaurants.push(result); return JSON.stringify(result);
  }), { name: 'restaurant_search', description: '查提问者本人QQ位置卡片或本人明确提供地标周围5公里的实际餐馆。程序自动绑定当前群和发起者的有效位置，模型不传坐标；有位置卡片时city/area留空。没有卡片必须提供本人说过的city和具体地标area。返回直线距离、真实评分/人均（可能缺失）与地图链接。不能通过QQ号自动获取手机GPS，不使用别人的位置。', schema: z.object({ city: z.string().trim().max(40).default(''), area: z.string().trim().max(60).default(''), cuisine: z.string().trim().min(1).max(40).default('美食'), budgetPerPerson: z.number().positive().max(10000).optional() }) }));
  for (const def of mcpManager.toToolDefs().filter(t => t.name.startsWith('qweather__'))) add(def);
  {
    const search = mcpManager.toToolDefs().find(t => t.name === 'netease-music__search_song');
    const audio = mcpManager.toToolDefs().find(t => t.name === 'netease-music__get_song_audio');
    const candidates = new Map<string, { name: string; artist: string }>();
    if (search && audio) {
      tools.push(tool(async ({ keyword }) => run('qq_song_search', { keyword }, async () => {
        const result = JSON.parse(await search.execute({ keyword, limit: 5 }));
        if (result.success !== true || !Array.isArray(result.tracks)) return '没有搜索到可用歌曲，请换个歌名或歌手。';
        for (const track of result.tracks.slice(0, 5)) if (/^\d{1,20}$/.test(String(track.id))) candidates.set(String(track.id), { name: String(track.name).slice(0, 150), artist: String(track.artist ?? '').slice(0, 150) });
        return JSON.stringify([...candidates].map(([id, info]) => ({ id, ...info })));
      }), { name: 'qq_song_search', description: 'QQ群点歌/唱歌时先搜索歌名和歌手，仅查询歌曲，不在电脑上播放。轻涟可搜索“轻涟 La vaguelette HOYO-MiX”。', schema: z.object({ keyword: z.string().min(1).max(150) }) }));
      tools.push(tool(async ({ id, startSeconds }) => run('qq_song_voice', { id, startSeconds }, async () => {
        if (!candidates.has(id)) return '请先用qq_song_search搜索并从结果选择歌曲ID。';
        const result = JSON.parse(await audio.execute({ id }));
        if (result.success !== true || typeof result.audioUrl !== 'string') return '没有拿到这首歌的可播放音源，可能需要登录或当前账户没有播放权限；不能把朗读当唱歌。';
        const url = trustedSongURL(result.audioUrl);
        const available = typeof result.track?.durationMs === 'number' ? result.track.durationMs / 1000 - startSeconds : 30;
        if (available <= 0) return '起始时间已超过歌曲长度，请换个时间。';
        song = { id, title: String(result.track?.name ?? candidates.get(id)!.name).slice(0, 150), artist: String(result.track?.artist ?? candidates.get(id)!.artist).slice(0, 150), url, startSeconds, seconds: Math.min(30, available) };
        return JSON.stringify({ status: 'audio_prepared', title: song.title, artist: song.artist, startSeconds, clipSeconds: song.seconds, note: '将由程序编码并发送QQ群歌曲语音，尚未发送成功。使用的是原曲音源，不是TTS演唱。不要再编歌词或念白。' });
      }), { name: 'qq_song_voice', description: '将搜索结果中的一首歌曲安排为当前QQ群可播放语音，默认发30秒原曲片段。先搜索，成功取得音源后由程序实际发送；失败不能冒充演唱。', schema: z.object({ id: z.string().regex(/^\d{1,20}$/), startSeconds: z.number().min(0).max(600).default(0) }) }));
    }
  }
  if (explicit) {
    tools.push(tool(async ({ text, time }) => run('add_reminder', { text, time }, async () => tasks.create(context.groupId, context.requesterQQ, text, time)), {
      name: 'add_reminder', description: '给当前发起者创建当前QQ群的提醒；到点在本群@发起者。只在对方明确提出设置要求时使用。time使用北京时间或如10分钟后。',
      schema: z.object({ text: z.string().min(1).max(500), time: z.string().min(1).max(60) }),
    }));
    tools.push(tool(async () => run('list_reminders', {}, async () => tasks.list(context.groupId, context.requesterQQ)), {
      name: 'list_reminders', description: '查询自己在当前群的提醒记录', schema: z.object({}),
    }));
    tools.push(tool(async ({ id }) => run('cancel_reminder', { id }, async () => tasks.cancel(context.groupId, context.requesterQQ, id, owner)), {
      name: 'cancel_reminder', description: '取消自己在当前群的待发提醒；主人可管理本群提醒。', schema: z.object({ id: z.string().uuid() }),
    }));
    tools.push(tool(async ({ action, text, id }) => run('qq_todo', { action, text, id }, async () => tasks.todo(context.groupId, context.requesterQQ, action, text, id)), {
      name: 'qq_todo', description: '当前用户在当前群的待办：add/list/complete/delete；不读取桌面待办。',
      schema: z.object({ action: z.enum(['add', 'list', 'complete', 'delete']), text: z.string().max(500).optional(), id: z.string().optional() }),
    }));
    const vision = mcpManager.toToolDefs().find(t => t.name.startsWith('qwen-vision__') && t.name.endsWith('qwen_vision_understand'));
    if (vision && !nativeQQVisionEnabled()) tools.push(tool(async ({ attachmentId, prompt }) => run('understand_group_image', { attachmentId, prompt }, async () => {
      const attachment = context.messages.flatMap(m => m.media).find(a => a.id === attachmentId && a.kind === 'image');
      if (!attachment?.url) return '这张图片没有可用的当前群附件地址，请重新发送图片。';
      const file = await downloadGroupImage(attachment.url, context.signal);
      try { return await vision.execute({ image: file, prompt }); }
      finally { try { fs.unlinkSync(file); } catch { /* 仅清理本次生成的缓存文件 */ } }
    }), { name: 'understand_group_image', description: '识别最近10条群消息中已登记的图片附件；attachmentId取自上下文，不能传本机文件路径。', schema: z.object({ attachmentId: z.string().max(80), prompt: z.string().min(1).max(500) }) }));
  }
  if (owner && explicit) {
    const { AGENT_TOOLS } = await import('../agent.js');
    const privateTasks = new Set(['add_reminder', 'list_reminders', 'cancel_reminder', 'add_todo', 'list_todos', 'complete_todo', 'delete_todo']);
    const sourceText = context.messages.find(m => m.messageId === context.sourceMessageId && m.userId === context.requesterQQ)?.text ?? '';
    for (const def of [...mcpManager.toToolDefs(), ...AGENT_TOOLS]) {
      if (def.name.startsWith('netease-music__') && !/电脑|電腦|桌面|本机|本機|播放器/.test(sourceText)) continue;
      if (nativeQQVisionEnabled() && def.name.startsWith('qwen-vision__')) continue;
      if (!privateTasks.has(def.name) && desktopIntentAllows(def.name, sourceText)) add(def, true);
    }
  }
  return { tools, used: () => used, song: () => song, network: () => networkEvidence };
}
