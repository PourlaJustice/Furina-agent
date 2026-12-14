import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { OneBotClient } from './onebot-client';
import { replyWithQQAgent } from './qq-agent';
import { startQQV2 } from './social';
import type { ChatMessage } from '../../shared/chat-types';

type Mode = 'echo' | 'chat' | 'agent';
type Segment = { type: string; data: Record<string, unknown> };
type GroupEvent = {
  post_type: 'message'; message_type: 'group'; self_id: string | number;
  group_id: string | number; user_id: string | number; message_id: string | number;
  message: Segment[];
};
type Receipt = { at: number; status: 'accepted' | 'sent' | 'failed_or_unknown' };
type Session = { at: number; history: ChatMessage[] };
type State = { version: 1; receipts: Record<string, Receipt>; sessions: Record<string, Session> };
type Job = { event: GroupEvent; key: string; receipt: string; text: string; at: number };

let shutdown: (() => void) | undefined;

export class QQStartupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QQStartupError';
  }
}

export function isQQBotRunning(): boolean { return !!shutdown; }

export function startQQBot(): void {
  if (shutdown) return;
  const configFile = path.join(app.getAppPath(), 'qq-bot.json');
  if (!fs.existsSync(configFile)) { console.log('[QQ] 未发现qq-bot.json，QQ接入未启动'); return; }
  const raw = JSON.parse(fs.readFileSync(configFile, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
  if (raw.enabled !== true) { console.log('[QQ] enabled=false，QQ接入未启动'); return; }
  if (typeof raw.conversation === 'object' && raw.conversation !== null
    && (raw.conversation as { version?: unknown }).version === 2) {
    try { shutdown = startQQV2(raw, fs.statSync(__filename).mtimeMs); }
    catch { throw new QQStartupError('V2初始化失败：请检查新增配置、最近10条限制、主人QQ号、表情索引与QQ状态JSON文件；原始异常已隐藏以保护凭据'); }
    return;
  }
  const mode = raw.mode as Mode;
  if (!['echo', 'chat', 'agent'].includes(mode)) throw new QQStartupError('mode必须为echo/chat/agent');
  if (typeof raw.wsUrl !== 'string' || typeof raw.token !== 'string' || !raw.token.trim()) {
    throw new QQStartupError('请配置有效的wsUrl与非空OneBot Token，Token须与 OneBot 网关的 WS 服务端一致');
  }
  let url: URL;
  try { url = new URL(raw.wsUrl); } catch {
    throw new QQStartupError('wsUrl格式错误，应类似ws://127.0.0.1:3001/');
  }
  if (url.protocol !== 'ws:' || !['127.0.0.1', 'localhost'].includes(url.hostname)
      || url.pathname !== '/' || url.search || url.username || url.password) {
    throw new QQStartupError('本手册版本只允许ws://127.0.0.1:端口/形式的本机根路径');
  }
  if (!Array.isArray(raw.allowedGroups) || !raw.allowedGroups.length
      || !raw.allowedGroups.every((id) => typeof id === 'string' && /^\d+$/.test(id))) {
    throw new QQStartupError('allowedGroups必须为非空的群号字符串数组');
  }
  const expectedBotQQ = raw.expectedBotQQ;
  if (expectedBotQQ !== undefined && (typeof expectedBotQQ !== 'string' || !/^\d{5,15}$/.test(expectedBotQQ))) {
    throw new QQStartupError('expectedBotQQ 必须为机器人 QQ 号字符串');
  }
  const allowed = new Set(raw.allowedGroups as string[]);
  const dir = path.join(app.getPath('userData'), 'qq-bot');
  const stateFile = path.join(dir, 'state.json');
  fs.mkdirSync(dir, { recursive: true });
  let state: State = { version: 1, receipts: {}, sessions: {} };
  if (fs.existsSync(stateFile)) {
    const loaded = JSON.parse(fs.readFileSync(stateFile, 'utf8').replace(/^\uFEFF/, '')) as State;
    if (loaded.version !== 1 || !loaded.receipts || !loaded.sessions) {
      throw new QQStartupError('QQ状态文件版本或结构错误，请按手册备份并重置');
    }
    state = loaded;
  }
  function save(): void {
    const now = Date.now();
    state.receipts = Object.fromEntries(Object.entries(state.receipts)
      .filter(([, value]) => now - value.at < 6 * 3600_000).slice(-5000));
    state.sessions = Object.fromEntries(Object.entries(state.sessions)
      .filter(([, value]) => now - value.at < 7 * 86400_000).slice(-500));
    const temp = `${stateFile}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(temp, stateFile);
  }
  save();
  let stopped = false;
  let running = 0;
  const queue: Job[] = [];
  const active = new Set<string>();
  const controllers = new Set<AbortController>();
  const lastAccepted = new Map<string, number>();
  const runtimeFile = path.join(dir, 'runtime.json');
  const moduleStamp = fs.statSync(__filename).mtimeMs;
  let connected = false;
  let connectionVersion = 0;
  function writeRuntime(): void {
    try {
      const temp = runtimeFile + '.tmp';
      fs.writeFileSync(temp, JSON.stringify({
        version: 1, pid: process.pid, updatedAt: Date.now(), mode, connected, moduleStamp,
      }), 'utf8');
      fs.renameSync(temp, runtimeFile);
    } catch { console.warn('[QQ] 运行状态文件无法写入，一键启动器可能无法确认就绪'); }
  }
  const client = new OneBotClient(raw.wsUrl, raw.token, receive, (value) => {
    const version = ++connectionVersion;
    connected = value && expectedBotQQ === undefined && raw.gateway !== 'snowluma';
    writeRuntime();
    if (!value || connected) return;
    void Promise.all([
      client.call('get_login_info', {}) as Promise<{ user_id?: unknown }>,
      raw.gateway === 'snowluma' ? client.call('get_version_info', {}) as Promise<{ app_name?: unknown }> : undefined,
    ]).then(([identity, gateway]) => {
      if (version !== connectionVersion || stopped) return;
      connected = (expectedBotQQ === undefined || String(identity.user_id) === expectedBotQQ)
        && (raw.gateway !== 'snowluma' || gateway?.app_name === 'SnowLuma');
      writeRuntime();
    }).catch(() => console.warn('[QQ] 网关身份校验失败'));
  });
  writeRuntime();
  const runtimeTimer = setInterval(writeRuntime, 15_000);

  async function send(event: GroupEvent, text: string): Promise<void> {
    // 作为text段发送；模型输出里的CQ字符串不会被当成指令解析。
    await client.call('send_group_msg', {
      group_id: event.group_id,
      message: [
        { type: 'reply', data: { id: String(event.message_id) } },
        { type: 'at', data: { qq: String(event.user_id) } },
        { type: 'text', data: { text: ` ${text}` } },
      ],
    });
  }
  function receive(value: Record<string, unknown>): void {
    if (stopped || !connected || value.post_type !== 'message' || value.message_type !== 'group') return;
    const event = value as unknown as GroupEvent;
    if (![event.self_id, event.group_id, event.user_id].every((id) => /^\d+$/.test(String(id)))) return;
    if (expectedBotQQ !== undefined && String(event.self_id) !== expectedBotQQ) return;
    if (!/^-?\d+$/.test(String(event.message_id))) return;
    if (!allowed.has(String(event.group_id)) || String(event.user_id) === String(event.self_id)) return;
    if (!Array.isArray(event.message)) return;
    const mentioned = event.message.some((part) => part?.type === 'at'
      && String(part.data?.qq) === String(event.self_id));
    if (!mentioned) return;
    const receipt = `${event.group_id}:${event.message_id}`;
    if (state.receipts[receipt]) return;
    const text = event.message.filter((part) => part?.type === 'text')
      .map((part) => String(part.data?.text ?? '')).join('').trim().slice(0, 3000);
    const key = `qq:${event.group_id}:${event.user_id}`;
    const now = Date.now();
    // 每会话至少间隔3秒；队列满或冷却中只记日志，避免被刷屏触发反复提示。
    const queued = queue.filter((job) => job.key === key).length;
    if (now - (lastAccepted.get(key) ?? 0) < 3000 || queued >= 3 || queue.length >= 40) {
      console.warn(`[QQ] busy group=${event.group_id} user=${event.user_id}`); return;
    }
    state.receipts[receipt] = { at: now, status: 'accepted' };
    try { save(); } catch { delete state.receipts[receipt]; throw new Error('无法保存QQ接收状态'); }
    lastAccepted.set(key, now);
    queue.push({ event, key, receipt, text, at: now });
    console.log(`[QQ] accepted group=${event.group_id} user=${event.user_id} msg=${event.message_id}`);
    pump();
  }
  function pump(): void {
    while (!stopped && running < 2) {
      const index = queue.findIndex((job) => !active.has(job.key));
      if (index < 0) return;
      const [job] = queue.splice(index, 1);
      running++;
      active.add(job.key);
      void execute(job).finally(() => {
        running--; active.delete(job.key); pump();
      });
    }
  }
  async function execute(job: Job): Promise<void> {
    const controller = new AbortController();
    controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), 60_000);
    let sending = false;
    try {
      if (Date.now() - job.at > 120_000) throw new Error('排队超时');
      const prior = state.sessions[job.key]?.history ?? [];
      let answer: string;
      let history: ChatMessage[] = prior;
      if (job.text === '/reset') {
        history = [];
        answer = '这次对话已经重新开幕啦！我已清空你在本群的上下文。';
      } else if (!job.text) {
        answer = '我在！请在@我之后输入文字。此版本暂不读取图片、语音或引用消息正文。';
      } else if (mode === 'echo') {
        answer = '我在！QQ收发测试成功。';
      } else {
        answer = await replyWithQQAgent(mode, prior, job.text, controller.signal);
        controller.signal.throwIfAborted();
        const shortened = Array.from(answer.trim());
        answer = shortened.length > 1200
          ? `${shortened.slice(0, 1170).join('')}\n（回复已截短，可缩小问题后重新提问。）` : answer.trim();
        if (!answer) throw new Error('空回复');
        history = [...prior,
          { role: 'user', content: job.text } as ChatMessage,
          { role: 'assistant', content: answer } as ChatMessage,
        ].slice(-20);
      }
      if (stopped) throw new Error('正在退出');
      // 模型阶段完成后停止生成计时；发送有独立15秒超时。
      clearTimeout(timer);
      sending = true;
      await send(job.event, answer);
      // 历史只提交实际确认发送成功的回答。
      state.sessions[job.key] = { at: Date.now(), history };
      state.receipts[job.receipt] = { at: Date.now(), status: 'sent' };
      save();
      console.log(`[QQ] sent group=${job.event.group_id} msg=${job.event.message_id}`);
    } catch (error) {
      // 一旦开始发送，失败或超时均不自动重发，避免重复消息。
      state.receipts[job.receipt] = { at: Date.now(), status: 'failed_or_unknown' };
      try { save(); } catch { console.error('[QQ] 状态写入失败'); }
      const detail = error instanceof Error ? error.message : '';
      const code = detail.match(/(?:HTTP\s+|retcode=)(-?\d+)/)?.[1];
      const reason = code ?? (controller.signal.aborted ? 'timeout' : 'other');
      console.warn(`[QQ] ${sending ? 'send_failed_or_unknown' : 'generation_failed'} code=${reason} group=${job.event.group_id} msg=${job.event.message_id}`);
      if (!sending && !stopped) {
        try { await send(job.event, '这次没能完成回答，请稍后重新@我。'); } catch { /* 不自动重发 */ }
      }
    } finally {
      clearTimeout(timer);
      controller.abort();
      controllers.delete(controller);
    }
  }
  shutdown = () => {
    clearInterval(runtimeTimer);
    stopped = true;
    queue.length = 0;
    for (const controller of controllers) controller.abort();
    client.stop();
  };
  console.log(`[QQ] runtime Electron=${process.versions.electron ?? '-'} Node=${process.versions.node} WebSocket=${typeof WebSocket}`);
  console.log(`[QQ] 启动 mode=${mode} groups=${allowed.size}`);
  console.log(`[QQ] 状态目录=${dir}`);
  client.start();
}

export function stopQQBot(): void {
  shutdown?.();
  shutdown = undefined;
}
