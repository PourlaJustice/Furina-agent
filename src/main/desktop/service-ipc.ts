import { BrowserWindow, dialog, ipcMain } from 'electron';
import { IPC_CHANNELS } from '../../shared/ipc-channels';
import { clearMemory, getMemoryInfo } from '../memory';
import { clearKnowledge, getKnowledgeStatus, importKnowledgePath } from '../rag';
import { resolvePhonePushConfig, savePhonePushConfig, testPhonePush } from '../phone-push';
import { resolveTtsConfig, saveTtsConfig, speakWithConfig } from '../tts';
import { abortAsr, resolveAsrConfig, saveAsrConfig, sendAsrAudio, startAsr, stopAsr } from '../asr';
import { clearTrustedTools, listTrustedTools } from '../trust-store';

/** 注册 TTS IPC（语音朗读） */
function registerTtsIpc(): void {
  ipcMain.handle(IPC_CHANNELS.TTS_SPEAK, (_event, text: unknown) =>
    speakWithConfig(typeof text === 'string' ? text : '')
  );
  ipcMain.handle(IPC_CHANNELS.TTS_CONFIG_GET, () => {
    const cfg = resolveTtsConfig();
    return {
      enabled: cfg.enabled,
      apiKey: cfg.apiKey,
      voiceId: cfg.voiceId,
      model: cfg.model,
      speed: cfg.speed,
      volume: cfg.volume,
    };
  });
  ipcMain.handle(IPC_CHANNELS.TTS_CONFIG_SET, (_event, patch: unknown) => {
    const obj = patch && typeof patch === 'object' ? (patch as Record<string, unknown>) : {};
    const clean: Record<string, unknown> = {};
    if (typeof obj.enabled === 'boolean') clean.enabled = obj.enabled;
    if (typeof obj.apiKey === 'string') clean.apiKey = obj.apiKey.trim();
    if (typeof obj.voiceId === 'string') clean.voiceId = obj.voiceId.trim();
    if (obj.model === 'speech-2.8-hd' || obj.model === 'speech-2.8-turbo') clean.model = obj.model;
    if (typeof obj.speed === 'number') clean.speed = Math.min(2, Math.max(0.5, obj.speed));
    if (typeof obj.volume === 'number') clean.volume = Math.min(2, Math.max(0, obj.volume));
    return saveTtsConfig(clean);
  });
}

/** 注册记忆 IPC（设置界面查看/清空） */
function registerMemoryIpc(): void {
  ipcMain.handle(IPC_CHANNELS.MEMORY_GET, () => getMemoryInfo());
  ipcMain.handle(IPC_CHANNELS.MEMORY_CLEAR, () => {
    clearMemory();
    return getMemoryInfo();
  });
}

/** 注册知识库 IPC */
function registerKnowledgeIpc(): void {
  ipcMain.handle(IPC_CHANNELS.KNOWLEDGE_GET_STATUS, () => getKnowledgeStatus());
  ipcMain.handle(IPC_CHANNELS.KNOWLEDGE_IMPORT, (_e, target: unknown) =>
    importKnowledgePath(typeof target === 'string' ? target : '')
  );
  ipcMain.handle(IPC_CHANNELS.KNOWLEDGE_CLEAR, () => clearKnowledge());
  ipcMain.handle(IPC_CHANNELS.TOOLS_LIST_TRUSTED, () => listTrustedTools());
  ipcMain.handle(IPC_CHANNELS.TOOLS_CLEAR_TRUSTED, () => clearTrustedTools());
  // 弹出系统文件/文件夹选择对话框
  ipcMain.handle(IPC_CHANNELS.KNOWLEDGE_PICK_PATH, async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const options = {
      title: '选择要导入的文件或文件夹',
      properties: ['openFile', 'openDirectory'] as Array<'openFile' | 'openDirectory'>,
      filters: [{ name: '知识库文件', extensions: ['txt', 'md', 'json', 'csv', 'pdf', 'docx', 'xlsx', 'pptx'] }],
    };
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
}

/** 注册语音输入 IPC（阿里云百炼实时语音识别） */
function registerAsrIpc(): void {

  // 记录每个窗口开启的识别会话，窗口关闭时自动清理
  const ownerSessions = new Map<number, Set<string>>();
  ipcMain.handle(IPC_CHANNELS.ASR_START, (event) => {
    const cfg = resolveAsrConfig();
    if (!cfg.apiKey) {
      throw new Error('未配置阿里云百炼 API Key（请到 ⚙ 设置 → 语音 中填写）');
    }
    const sessionId = startAsr(cfg, {
      onPartial: (text) => event.sender.send(IPC_CHANNELS.ASR_EVENT_PARTIAL, { sessionId, text }),
      onFinal: (text) => event.sender.send(IPC_CHANNELS.ASR_EVENT_FINAL, { sessionId, text }),
      onError: (message) => event.sender.send(IPC_CHANNELS.ASR_EVENT_ERROR, { sessionId, message }),
    });
    const owner = event.sender.id;
    let sessions = ownerSessions.get(owner);
    if (!sessions) {
      sessions = new Set();
      ownerSessions.set(owner, sessions);
      event.sender.once('destroyed', () => {
        for (const id of ownerSessions.get(owner) ?? []) abortAsr(id);
        ownerSessions.delete(owner);
      });
    }
    sessions.add(sessionId);
    return sessionId;
  });
  // 音频块走 send（高频、不需返回值）
  ipcMain.on(IPC_CHANNELS.ASR_AUDIO, (event, sessionId: unknown, data: unknown) => {
    sendAsrAudio(String(sessionId ?? ''), data);
  });
  ipcMain.handle(IPC_CHANNELS.ASR_STOP, (event, sessionId: unknown) => {
    const sid = String(sessionId ?? '');
    ownerSessions.get(event.sender.id)?.delete(sid);
    return stopAsr(sid);
  });
  ipcMain.handle(IPC_CHANNELS.ASR_CANCEL, (event, sessionId: unknown) => {
    const sid = String(sessionId ?? '');
    ownerSessions.get(event.sender.id)?.delete(sid);
    abortAsr(sid);
    return true;
  });
  ipcMain.handle(IPC_CHANNELS.ASR_CONFIG_GET, () => resolveAsrConfig());
  ipcMain.handle(IPC_CHANNELS.ASR_CONFIG_SET, (_event, patch: unknown) => {
    const obj = patch && typeof patch === 'object' ? (patch as Record<string, unknown>) : {};
    const clean: Record<string, unknown> = {};
    if (typeof obj.apiKey === 'string') clean.apiKey = obj.apiKey.trim();
    if (obj.model === 'qwen-audio-3.0-asr-flash-streaming' || obj.model === 'paraformer-realtime-v2') clean.model = obj.model;
    if (typeof obj.hotWords === 'string') clean.hotWords = obj.hotWords.trim();
    return saveAsrConfig(clean);
  });
}

/** 注册手机提醒推送 IPC（Bark） */
function registerPhonePushIpc(): void {
  ipcMain.handle(IPC_CHANNELS.PHONE_PUSH_CONFIG_GET, () => resolvePhonePushConfig());
  ipcMain.handle(IPC_CHANNELS.PHONE_PUSH_CONFIG_SET, (_event, patch: unknown) => savePhonePushConfig(patch));
  ipcMain.handle(IPC_CHANNELS.PHONE_PUSH_TEST, () => testPhonePush());
}

export function registerServiceIpc(): void {
  registerTtsIpc();
  registerAsrIpc();
  registerMemoryIpc();
  registerKnowledgeIpc();
  registerPhonePushIpc();
}
