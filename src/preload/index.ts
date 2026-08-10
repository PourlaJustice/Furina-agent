import { contextBridge, ipcRenderer } from 'electron';
import { IPC_CHANNELS } from '../shared/ipc-channels';
import type { AsrConfig, ChatConfig, KnowledgeStatus, MemoryInfo, PetSettings, PhonePushConfig, TtsConfig, TtsSpeakResult } from '../shared/chat-types';

// 通过 contextBridge 安全暴露 API 给渲染进程
contextBridge.exposeInMainWorld('electronAPI', {
  // 获取应用版本
  getVersion: () => ipcRenderer.invoke(IPC_CHANNELS.APP_VERSION),

  // 监听主进程事件
  onEvent: (channel: string, callback: (...args: unknown[]) => void) => {
    const validChannels = ['live2d:action', 'chat:chunk', 'chat:done'];
    if (validChannels.includes(channel)) {
      ipcRenderer.on(channel, (_event, ...args) => callback(...args));
    }
  },

  // 窗口控制
  window: {
    minimize: () => ipcRenderer.send('window:minimize'),
    hide: () => ipcRenderer.send('window:hide'),
    quit: () => ipcRenderer.send('window:quit'),
    // 拖拽窗口（桌面宠物核心交互）
    moveBy: (dx: number, dy: number) => ipcRenderer.send(IPC_CHANNELS.WINDOW_MOVE_BY, dx, dy),
    // 鼠标穿透：true = 透明区不接收鼠标（可点到桌面/其他窗口）
    setIgnoreMouse: (ignore: boolean) => ipcRenderer.send(IPC_CHANNELS.WINDOW_SET_IGNORE_MOUSE, ignore),
    openExternal: (url: string) => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_OPEN_EXTERNAL, url),
    // 独立全屏聊天窗口
    openFullChat: () => ipcRenderer.invoke(IPC_CHANNELS.FULL_CHAT_OPEN),
    closeFullChat: () => ipcRenderer.invoke(IPC_CHANNELS.FULL_CHAT_CLOSE),
  },

  // DeepSeek 聊天
  chat: {
    send: (text: string) => ipcRenderer.invoke(IPC_CHANNELS.CHAT_SEND, text),
    stop: () => ipcRenderer.invoke(IPC_CHANNELS.CHAT_STOP),
    clear: () => ipcRenderer.invoke(IPC_CHANNELS.CHAT_CLEAR),
    getConfig: () => ipcRenderer.invoke(IPC_CHANNELS.CHAT_CONFIG_GET),
    setConfig: (patch: ChatConfig) => ipcRenderer.invoke(IPC_CHANNELS.CHAT_CONFIG_SET, patch),
    onStarted: (cb: () => void) => subscribe(IPC_CHANNELS.CHAT_EVENT_STARTED, cb),
    onChunk: (cb: (payload: { text: string }) => void) => subscribe(IPC_CHANNELS.CHAT_EVENT_CHUNK, cb),
    onDone: (cb: (payload: { text: string }) => void) => subscribe(IPC_CHANNELS.CHAT_EVENT_DONE, cb),
    onError: (cb: (payload: { message: string }) => void) => subscribe(IPC_CHANNELS.CHAT_EVENT_ERROR, cb),
    onTool: (cb: (payload: { name: string; status: string; summary: string }) => void) => subscribe(IPC_CHANNELS.CHAT_EVENT_TOOL, cb),
  },

  // MiniMax 语音朗读
  tts: {
    speak: (text: string) => ipcRenderer.invoke(IPC_CHANNELS.TTS_SPEAK, text) as Promise<TtsSpeakResult>,
    getConfig: () => ipcRenderer.invoke(IPC_CHANNELS.TTS_CONFIG_GET) as Promise<TtsConfig>,
    setConfig: (patch: TtsConfig) => ipcRenderer.invoke(IPC_CHANNELS.TTS_CONFIG_SET, patch) as Promise<TtsConfig>,
  },

  // 语音输入（阿里云百炼实时语音识别）
  asr: {
    start: () => ipcRenderer.invoke(IPC_CHANNELS.ASR_START) as Promise<string>,
    sendAudio: (sessionId: string, data: ArrayBuffer) => ipcRenderer.send(IPC_CHANNELS.ASR_AUDIO, sessionId, data),
    stop: (sessionId: string) => ipcRenderer.invoke(IPC_CHANNELS.ASR_STOP, sessionId) as Promise<string>,
    cancel: (sessionId: string) => ipcRenderer.invoke(IPC_CHANNELS.ASR_CANCEL, sessionId),
    getConfig: () => ipcRenderer.invoke(IPC_CHANNELS.ASR_CONFIG_GET) as Promise<AsrConfig>,
    setConfig: (patch: AsrConfig) => ipcRenderer.invoke(IPC_CHANNELS.ASR_CONFIG_SET, patch) as Promise<AsrConfig>,
    onPartial: (cb: (payload: { sessionId: string; text: string }) => void) => subscribe(IPC_CHANNELS.ASR_EVENT_PARTIAL, cb),
    onFinal: (cb: (payload: { sessionId: string; text: string }) => void) => subscribe(IPC_CHANNELS.ASR_EVENT_FINAL, cb),
    onError: (cb: (payload: { sessionId: string; message: string }) => void) => subscribe(IPC_CHANNELS.ASR_EVENT_ERROR, cb),
  },

  // 三层记忆系统
  memory: {
    get: () => ipcRenderer.invoke(IPC_CHANNELS.MEMORY_GET) as Promise<MemoryInfo>,
    clear: () => ipcRenderer.invoke(IPC_CHANNELS.MEMORY_CLEAR),
  },

  // RAG 知识库
  knowledge: {
    getStatus: () => ipcRenderer.invoke(IPC_CHANNELS.KNOWLEDGE_GET_STATUS) as Promise<KnowledgeStatus>,
    importPath: (target: string) => ipcRenderer.invoke(IPC_CHANNELS.KNOWLEDGE_IMPORT, target) as Promise<{ imported: number; chunks: number; skipped: string[] }>,
    pickPath: () => ipcRenderer.invoke(IPC_CHANNELS.KNOWLEDGE_PICK_PATH) as Promise<string | null>,
    clear: () => ipcRenderer.invoke(IPC_CHANNELS.KNOWLEDGE_CLEAR) as Promise<KnowledgeStatus>,
  },

  // 独立聊天窗口顶栏控制（仅全屏窗口使用）
  // 危险操作信任管理
  tools: {
    listTrusted: () => ipcRenderer.invoke(IPC_CHANNELS.TOOLS_LIST_TRUSTED),
    clearTrusted: () => ipcRenderer.invoke(IPC_CHANNELS.TOOLS_CLEAR_TRUSTED),
  },
  // 高危操作确认（主题弹窗）
  danger: {
    onConfirm: (cb: (payload: { id: string; toolName: string; detail: string }) => void) =>
      subscribe('danger:confirm', cb),
    respond: (id: string, choice: 'once' | 'always' | 'deny') =>
      ipcRenderer.invoke('danger:confirm:respond', { id, choice }),
  },
  // 待办 / 提醒（提醒触发时聊天窗显示）
  tasks: {
    onReminder: (cb: (payload: { text: string; dueAt: number }) => void) => subscribe(IPC_CHANNELS.TASKS_REMINDER_EVENT, cb),
  },
  // 桌宠右键互动菜单（独立悬浮窗）
  petmenu: {
    open: (x: number, y: number) => ipcRenderer.invoke(IPC_CHANNELS.PET_MENU_OPEN, { x, y }),
    close: () => ipcRenderer.send(IPC_CHANNELS.PET_MENU_CLOSE),
    command: (payload: string) => ipcRenderer.send(IPC_CHANNELS.PET_MENU_COMMAND, payload),
    onCommand: (cb: (payload: string) => void) => subscribe(IPC_CHANNELS.PET_MENU_EVENT, cb),
  },
  // 迷你点歌台
  music: {
    openMini: () => ipcRenderer.invoke(IPC_CHANNELS.MUSIC_MINI_OPEN),
    closeMini: () => ipcRenderer.invoke(IPC_CHANNELS.MUSIC_MINI_CLOSE),
  },
  // 闹钟提醒弹窗
  alarm: {
    open: (text: string, dueAt: number) => ipcRenderer.invoke(IPC_CHANNELS.ALARM_OPEN, text, dueAt),
    close: () => ipcRenderer.invoke(IPC_CHANNELS.ALARM_CLOSE),
    snooze: (text: string) => ipcRenderer.invoke(IPC_CHANNELS.ALARM_SNOOZE, text),
    getBgm: () => ipcRenderer.invoke(IPC_CHANNELS.ALARM_GET_BGM) as Promise<{ base64: string; format: string } | null>,
  },
  // 桌宠专属设置（开机自启/置顶/穿透/透明度/模型大小/动作频率/音效）
  petSettings: {
    get: () => ipcRenderer.invoke(IPC_CHANNELS.PET_SETTINGS_GET) as Promise<PetSettings>,
    set: (patch: Partial<PetSettings>) => ipcRenderer.invoke(IPC_CHANNELS.PET_SETTINGS_SET, patch) as Promise<PetSettings>,
  },
  // 手机提醒推送（Bark）
  phonePush: {
    getConfig: () => ipcRenderer.invoke(IPC_CHANNELS.PHONE_PUSH_CONFIG_GET) as Promise<PhonePushConfig>,
    setConfig: (patch: PhonePushConfig) => ipcRenderer.invoke(IPC_CHANNELS.PHONE_PUSH_CONFIG_SET, patch) as Promise<PhonePushConfig>,
    test: () => ipcRenderer.invoke(IPC_CHANNELS.PHONE_PUSH_TEST) as Promise<{ ok: boolean; reason?: string }>,
  },
  fullwin: {
    min: () => ipcRenderer.invoke(IPC_CHANNELS.FULL_WIN_MIN),
    max: () => ipcRenderer.invoke(IPC_CHANNELS.FULL_WIN_MAX),
    close: () => ipcRenderer.invoke(IPC_CHANNELS.FULL_WIN_CLOSE),
  },
});

// 订阅主进程事件，返回取消订阅函数（渲染进程可用它清理监听器）
function subscribe<T extends unknown[]>(channel: string, callback: (...args: T) => void): () => void {
  const listener = (_event: unknown, ...args: T) => callback(...args);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}