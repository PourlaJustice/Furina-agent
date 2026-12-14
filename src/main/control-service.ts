import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { parseV2Config } from './qq/config';

type Dependencies = { qqRunning: () => boolean; startQQ: () => void; stopQQ: () => void;
  mcpStatus: () => { servers: string[]; tools: number }; reloadMcp: () => Promise<void>;
  knowledgeStatus: () => unknown; taskAction: (action: string, data: any) => unknown;
  openFolder: (folder: string) => Promise<string>; openQQGateway?: () => Promise<void> };
const text = z.string().trim().max(200), secret = z.string().max(500).optional();
const id = z.string().regex(/^\d{5,15}$/);
const qqForm = z.object({ enabled: z.boolean(), mode: z.enum(['echo','chat','agent']), wsUrl: z.string().max(200), token: secret,
  allowedGroups: z.array(id).min(1).max(200), allowUnmentioned: z.boolean(), participationScoreThreshold: z.number().min(0).max(1),
  proactiveCooldownSeconds: z.number().int().min(5).max(3600), proactiveMaxPerFiveMinutes: z.number().int().min(1).max(20),
  peakOnly: z.boolean(), memoryEnabled: z.boolean(), stickersEnabled: z.boolean(), autoCollect: z.boolean(), dailyCollect: z.boolean().optional(),
  voiceEnabled: z.boolean(), voiceMode: z.enum(['auto','requested','off']) }).strict();
export class ControlService {
  private busy = false;
  private events: { at: number; message: string; ok: boolean }[] = [];
  constructor(private root: string, private userData: string, private deps: Dependencies) {}
  private file(name: string): string { return path.join(this.root, name); }
  private read(file: string, fallback: any = {}): any {
    if (!fs.existsSync(file)) return fallback;
    if (fs.statSync(file).size > 4 * 1024 * 1024) throw Error('配置文件过大，已停止读取。');
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  }
  private revision(file: string): string { return fs.existsSync(file) ? createHash('sha256').update(fs.readFileSync(file)).digest('hex') : ''; }
  private check(file: string, revision: unknown): void { if (revision !== this.revision(file)) throw Error('配置已被其他窗口或程序修改，请刷新后再保存。'); }
  private write(file: string, value: unknown, plain = false): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.' + randomUUID() + '.tmp';
    try { fs.writeFileSync(tmp, plain ? String(value) : JSON.stringify(value, null, 2) + '\n', 'utf8'); fs.renameSync(tmp, file); }
    finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
  }
  private publicFiles(): { name: string; bytes: number }[] {
    const dir = this.file('knowledge-qq');
    if (!fs.existsSync(dir) || fs.lstatSync(dir).isSymbolicLink()) return [];
    return fs.readdirSync(dir).filter(n => /\.(md|txt)$/i.test(n)).flatMap(name => {
      const stat = fs.lstatSync(path.join(dir, name));
      return stat.isFile() && !stat.isSymbolicLink() ? [{ name, bytes: stat.size }] : [];
    }).slice(0, 30);
  }
  state() {
    const errors: string[] = [];
    const safe = (name: string, fallback: any = {}) => { try { return this.read(this.file(name), fallback); } catch { errors.push(name + ' 无法读取，请检查JSON格式。'); return fallback; } };
    const q = safe('qq-bot.json'), n = safe('qq-network.json'), image = safe('qq-imagegen.json');
    const m = safe('mcp-servers.json', { servers: [] });
    const c = this.read(path.join(this.userData, 'chat-config.json')), t = this.read(path.join(this.userData, 'tts-config.json'));
    let runtime: any = {}; try { runtime = this.read(path.join(this.userData, 'qq-bot/runtime.json')); } catch { /* not started */ }
    const running = this.deps.qqRunning(), fresh = runtime.pid === process.pid && Date.now() - runtime.updatedAt < 45000 && Date.now() >= runtime.updatedAt;
    const status = this.deps.mcpStatus();
    const revisions = Object.fromEntries(['qq-bot.json','qq-network.json','qq-imagegen.json','mcp-servers.json','qq-persona.md'].map(f => [f, this.revision(this.file(f))]));
    const cFile = path.join(this.userData, 'chat-config.json'), tFile = path.join(this.userData, 'tts-config.json');
    return { appVersion: 1, errors, revisions: { ...revisions, chat: this.revision(cFile), tts: this.revision(tFile) },
      qq: { running, connected: running && fresh && runtime.connected === true, wsConnected: running && fresh && runtime.wsConnected === true,
        lastUpdate: fresh ? runtime.updatedAt : null, enabled: q.enabled === true, mode: q.mode ?? 'agent', wsUrl: q.wsUrl ?? 'ws://127.0.0.1:3001/',
        tokenConfigured: !!q.token, allowedGroups: q.allowedGroups ?? [], allowUnmentioned: q.conversation?.allowUnmentioned === true,
        participationScoreThreshold: q.conversation?.participationScoreThreshold ?? 0.8,
        proactiveCooldownSeconds: q.conversation?.proactiveCooldownSeconds ?? 60, proactiveMaxPerFiveMinutes: q.conversation?.proactiveMaxPerFiveMinutes ?? 2,
        peakOnly: q.conversation?.peakHoursMentionOnly?.enabled === true, peakWindows: q.conversation?.peakHoursMentionOnly?.windows ?? [],
        memoryEnabled: q.conversation?.memberMemory?.enabled === true, stickersEnabled: q.media?.stickers?.enabled === true,
        autoCollect: q.media?.stickers?.autoCollect === true, dailyCollect: q.media?.stickers?.dailyCollect === true, dailyStickers: fresh ? runtime.capabilities?.dailyStickers : undefined, voiceEnabled: q.media?.voice?.enabled === true, voiceMode: q.media?.voice?.mode ?? 'auto' },
      chat: { provider: c.provider ?? 'deepseek', model: c.model ?? 'deepseek-chat', baseUrl: c.baseUrl ?? 'https://api.deepseek.com', keyConfigured: !!c.apiKey },
      image: { enabled: image.enabled !== false, model: image.model ?? 'qwen-image-2.0', region: image.region ?? 'beijing', size: image.size ?? '1024*1024',
        userCooldownSeconds: image.userCooldownSeconds ?? 60, groupCooldownSeconds: image.groupCooldownSeconds ?? 20, keyConfigured: !!image.apiKey || !!process.env.DASHSCOPE_API_KEY || (m.servers ?? []).some((s: any) => s.name === 'qwen-vision' && !!s.env?.DASHSCOPE_API_KEY) },
      network: { enabled: n.enabled !== false, searchKeyConfigured: !!n.tavilyApiKey || !!process.env.TAVILY_API_KEY, mapKeyConfigured: !!n.amapApiKey || !!process.env.AMAP_API_KEY },
      tts: { enabled: !!t.enabled, model: t.model ?? 'speech-2.8-hd', voiceId: t.voiceId ?? '', speed: t.speed ?? 1, volume: t.volume ?? 1, keyConfigured: !!t.apiKey || !!process.env.MINIMAX_API_KEY },
      tools: { count: status.tools, servers: (m.servers ?? []).map((s: any) => ({ name: s.name, enabled: s.enabled !== false, connected: status.servers.includes(s.name), transport: s.transport, model: s.env?.QWEN_MODEL ?? '' })) },
      persona: fs.existsSync(this.file('qq-persona.md')) ? fs.readFileSync(this.file('qq-persona.md'), 'utf8').slice(0, 12000) : '',
      knowledge: { desktop: this.deps.knowledgeStatus(), files: this.publicFiles() },
      tasks: this.read(path.join(this.userData, 'tasks.json'), { todos: [], reminders: [] }),
      qqTasks: this.read(path.join(this.userData, 'qq-bot/reminders.json'), { reminders: [] }),
      events: this.events.slice(-60).reverse() };
  }
  async action(action: string, raw: unknown): Promise<any> {
    if (this.busy) throw Error('正在应用上一次操作，请稍候。');
    this.busy = true;
    try {
      const data = z.object({ revision: z.string().optional(), values: z.unknown().optional() }).strict().parse(raw);
      const result = await this.perform(action, data);
      this.events.push({ at: Date.now(), message: labels[action] ?? '操作完成', ok: true });
      this.events = this.events.slice(-100); return result ?? { message: '已保存并应用。' };
    } catch (e) { this.events.push({ at: Date.now(), message: (labels[action] ?? '操作') + '失败', ok: false }); throw e; }
    finally { this.busy = false; }
  }
  private async perform(action: string, data: { revision?: string; values?: unknown }): Promise<any> {
    if (action === 'qq-gateway-open') { if (!this.deps.openQQGateway) throw Error('尚未配置SnowLuma管理入口。'); await this.deps.openQQGateway(); return { message: '已在浏览器打开SnowLuma管理页。' }; }
    if (action === 'qq-stop') { this.deps.stopQQ(); return { message: 'QQ Agent 已停止；SnowLuma登录状态保留。' }; }
    if (action === 'qq-start' || action === 'qq-restart') {
      const q = this.read(this.file('qq-bot.json')); if (!q.enabled) throw Error('请先在QQ设置中启用接入并保存。');
      parseV2Config(q); if (action === 'qq-restart') this.deps.stopQQ(); this.deps.startQQ(); return { message: 'QQ Agent 已启动，正在连接；请观察连接状态。' };
    }
    if (action === 'qq-save') {
      const file = this.file('qq-bot.json'); this.check(file, data.revision); const v = qqForm.parse(data.values), q = this.read(file);
      const defaults = parseV2Config({ ...q, enabled: true });
      const next = structuredClone(q);
      next.conversation = { ...defaults.conversation, ...q.conversation,
        peakHoursMentionOnly: { ...defaults.conversation.peakHoursMentionOnly, ...q.conversation?.peakHoursMentionOnly },
        memberMemory: { ...defaults.conversation.memberMemory, ...q.conversation?.memberMemory } };
      next.media = { ...defaults.media, ...q.media, stickers: { ...defaults.media.stickers, ...q.media?.stickers }, voice: { ...defaults.media.voice, ...q.media?.voice } };
      Object.assign(next, { enabled: v.enabled, mode: v.mode, wsUrl: v.wsUrl, allowedGroups: [...new Set(v.allowedGroups)] });
      if (v.token?.trim()) next.token = v.token.trim();
      Object.assign(next.conversation, { allowUnmentioned: v.allowUnmentioned, participationScoreThreshold: v.participationScoreThreshold,
        proactiveCooldownSeconds: v.proactiveCooldownSeconds, proactiveMaxPerFiveMinutes: v.proactiveMaxPerFiveMinutes });
      next.conversation.peakHoursMentionOnly.enabled = v.peakOnly; next.conversation.memberMemory.enabled = v.memoryEnabled;
      Object.assign(next.media.stickers, { enabled: v.stickersEnabled, autoCollect: v.autoCollect });
      if (v.dailyCollect !== undefined) next.media.stickers.dailyCollect = v.dailyCollect;
      if (next.media.stickers.dailyCollect && next.media.stickers.source === 'local') next.media.stickers.source = 'both';
      Object.assign(next.media.voice, { enabled: v.voiceEnabled, mode: v.voiceMode });
      parseV2Config({ ...next, enabled: true });
      const wasRunning = this.deps.qqRunning(); if (wasRunning) this.deps.stopQQ();
      try { this.write(file, next); if (wasRunning && next.enabled) this.deps.startQQ(); }
      catch { this.write(file, q); if (wasRunning) { try { this.deps.startQQ(); } catch {} } throw Error('QQ配置未能应用，已恢复原配置。'); }
      return { message: wasRunning ? 'QQ配置已保存并重新加载。' : 'QQ配置已保存；点击“启动接入”开始运行。' };
    }
    if (action === 'chat-save') {
      const file = path.join(this.userData, 'chat-config.json'); this.check(file, data.revision);
      const v = z.object({ provider: z.enum(['deepseek','qwen','kimi','glm','openrouter','custom']), model: text.min(1), baseUrl: z.string().url().max(300), apiKey: secret }).strict().parse(data.values);
      const url = new URL(v.baseUrl); if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1','localhost'].includes(url.hostname)))) throw Error('模型地址须为HTTPS，或本机HTTP服务，不可包含凭据和查询参数。');
      const old = this.read(file);
      const defaults: Record<string, string> = { deepseek: 'https://api.deepseek.com', qwen: 'https://dashscope.aliyuncs.com', kimi: 'https://api.moonshot.cn', glm: 'https://open.bigmodel.cn', openrouter: 'https://openrouter.ai' };
      const changedHost = new URL(old.baseUrl || defaults[old.provider ?? 'deepseek'] || 'https://api.deepseek.com').origin !== url.origin;
      if (changedHost && !v.apiKey?.trim()) throw Error('更换模型服务地址时，请填写新服务的Key，防止旧Key被发送给其他服务。');
      this.write(file, { ...old, provider: v.provider, model: v.model, baseUrl: v.baseUrl.replace(/\/+$/, ''), apiKey: v.apiKey?.trim() || old.apiKey || '' }); return;
    }
    if (action === 'image-save') {
      const file = this.file('qq-imagegen.json'); this.check(file, data.revision);
      const v = z.object({ enabled: z.boolean(), model: z.string().regex(/^qwen-image-[\w.-]+$/), region: z.enum(['beijing','singapore']),
        size: z.enum(['1024*1024','1536*1024','1024*1536']), userCooldownSeconds: z.number().int().min(10).max(3600), groupCooldownSeconds: z.number().int().min(5).max(3600), apiKey: secret }).strict().parse(data.values);
      const old = this.read(file); this.write(file, { ...old, ...v, apiKey: v.apiKey?.trim() || old.apiKey || '' }); return;
    }
    if (action === 'network-save') {
      const file = this.file('qq-network.json'); this.check(file, data.revision);
      const v = z.object({ enabled: z.boolean(), tavilyApiKey: secret, amapApiKey: secret }).strict().parse(data.values), old = this.read(file);
      this.write(file, { ...old, enabled: v.enabled, tavilyApiKey: v.tavilyApiKey?.trim() || old.tavilyApiKey || '', amapApiKey: v.amapApiKey?.trim() || old.amapApiKey || '' }); return;
    }
    if (action === 'tts-save') {
      const file = path.join(this.userData, 'tts-config.json'); this.check(file, data.revision);
      const v = z.object({ enabled: z.boolean(), model: z.enum(['speech-2.8-hd','speech-2.8-turbo']), voiceId: text, speed: z.number().min(0.5).max(2), volume: z.number().min(0).max(2), apiKey: secret }).strict().parse(data.values), old = this.read(file);
      this.write(file, { ...old, ...v, apiKey: v.apiKey?.trim() || old.apiKey || '' }); return;
    }
    if (action === 'mcp-save') {
      const file = this.file('mcp-servers.json'); this.check(file, data.revision);
      const v = z.object({ name: text.min(1), enabled: z.boolean(), model: z.string().regex(/^[\w.-]*$/).max(100).optional() }).strict().parse(data.values), old = this.read(file);
      const server = old.servers?.find((s: any) => s.name === v.name); if (!server) throw Error('未找到该工具服务。');
      server.enabled = v.enabled; if (v.name === 'qwen-vision' && v.model) server.env = { ...server.env, QWEN_MODEL: v.model };
      this.write(file, old); const wasRunning = this.deps.qqRunning(); if (wasRunning) this.deps.stopQQ();
      try { await this.deps.reloadMcp(); } finally { if (wasRunning) this.deps.startQQ(); }
      return { message: '工具配置已应用；连接失败的服务会显示为未连接。' };
    }
    if (action === 'persona-save') {
      const file = this.file('qq-persona.md'); this.check(file, data.revision); this.write(file, z.string().min(1).max(12000).parse(data.values), true); return;
    }
    if (action === 'knowledge-read' || action === 'knowledge-save') {
      const v = z.object({ name: z.string().min(1).max(160), content: z.string().max(100000).optional() }).strict().parse(data.values);
      if (!this.publicFiles().some(f => f.name === v.name)) throw Error('只能编辑公开知识库中已有的普通md/txt文件。');
      const file = path.join(this.file('knowledge-qq'), v.name);
      if (fs.statSync(file).size > 100000) throw Error('该文件超过100000字节，请从本地编辑。');
      if (action === 'knowledge-read') return { content: fs.readFileSync(file, 'utf8'), revision: this.revision(file) };
      this.check(file, data.revision); if (Buffer.byteLength(v.content ?? '') > 100000) throw Error('内容超过100000字节。');
      this.write(file, v.content ?? '', true); return;
    }
    if (action === 'open-folder') {
      const name = z.enum(['project','knowledge','memory','covers']).parse(data.values);
      const folders = { project: this.root, knowledge: this.file('knowledge-qq'), memory: path.join(this.userData, 'qq-bot'), covers: this.file('qq-media/covers') };
      fs.mkdirSync(folders[name], { recursive: true }); const error = await this.deps.openFolder(folders[name]); if (error) throw Error('无法打开该目录。'); return { message: '已打开本地文件夹。' };
    }
    if (action === 'task-add' || action === 'task-done' || action === 'reminder-add' || action === 'reminder-cancel') {
      const v = z.object({ text: z.string().min(1).max(500).optional(), time: text.optional(), id: text.optional() }).strict().parse(data.values);
      if ((action === 'task-add' || action === 'reminder-add') && !v.text) throw Error('请输入内容。');
      if ((action === 'task-done' || action === 'reminder-cancel') && !v.id) throw Error('缺少条目ID。');
      return { message: String(this.deps.taskAction(action, v)) };
    }
    throw Error('不支持的控制操作。');
  }
}
const labels: Record<string, string> = { 'qq-start': '启动QQ接入', 'qq-stop': '停止QQ接入', 'qq-restart': '重连QQ接入', 'qq-save': '保存QQ配置', 'chat-save': '保存模型设置',
  'tts-save': '保存语音设置', 'image-save': '保存生图设置', 'network-save': '保存联网设置', 'mcp-save': '应用工具配置', 'persona-save': '保存QQ群人设', 'knowledge-read': '读取公开资料', 'knowledge-save': '保存公开资料', 'open-folder': '打开本地目录', 'task-add': '添加待办', 'task-done': '完成待办', 'reminder-add': '添加提醒', 'reminder-cancel': '取消提醒' };
