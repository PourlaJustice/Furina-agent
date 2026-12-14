import { app, BrowserWindow, ipcMain, shell } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { z } from 'zod';
import { ControlService } from './control-service';
import { isQQBotRunning, startQQBot, stopQQBot } from './qq';
import { mcpManager } from './ai/mcp';
import { getKnowledgeStatus } from './rag';
import { addTodo, completeTodo, addReminder, cancelReminder } from './tasks';

let window: BrowserWindow | undefined;
let service: ControlService;
let dist = '';
export function registerControlCenter(distRoot: string): void {
  dist = distRoot;
  service = new ControlService(app.getAppPath(), app.getPath('userData'), {
    qqRunning: isQQBotRunning, startQQ: startQQBot, stopQQ: stopQQBot, mcpStatus: () => mcpManager.status(),
    reloadMcp: () => mcpManager.reload(), knowledgeStatus: getKnowledgeStatus, openFolder: folder => shell.openPath(folder),
    openQQGateway: async () => {
      const launcher = JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'qq-launcher.json'), 'utf8').replace(/^\uFEFF/, ''));
      const port = launcher.snowlumaWebUiPort;
      if (launcher.provider !== 'snowluma' || !Number.isInteger(port) || port < 1024 || port > 65535) {
        throw Error('请检查 qq-launcher.json 中的 SnowLuma 管理端口。');
      }
      await shell.openExternal(`http://127.0.0.1:${port}/`);
    },
    taskAction: (action, data) => action === 'task-add' ? addTodo(data.text) : action === 'task-done' ? completeTodo(data.id)
      : action === 'reminder-add' ? addReminder(data.text, data.time ?? '') : cancelReminder(data.id),
  });
  const authorized = (event: Electron.IpcMainInvokeEvent) => {
    if (!window || window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) throw Error('控制台权限校验失败。');
  };
  ipcMain.handle('control:state', event => { authorized(event); try { return { ok: true, data: service.state() }; } catch { return { ok: false, error: '读取配置失败，请检查本地JSON文件格式与目录权限。' }; } });
  ipcMain.handle('control:action', async (event, action: unknown, data: unknown) => {
    authorized(event);
    try { return { ok: true, data: await service.action(z.string().max(40).parse(action), data) }; }
    catch (e) { const message = e instanceof z.ZodError ? '输入格式不正确，请检查必填项、群号和数值范围。'
      : e instanceof Error && /[\u4e00-\u9fff]/.test(e.message) && e.message.length < 180 ? e.message : '操作未完成，请检查配置和运行状态。';
      return { ok: false, error: message }; }
  });
}
export function openControlCenter(): void {
  if (!service) return;
  if (window && !window.isDestroyed()) { if (window.isMinimized()) window.restore(); window.show(); window.focus(); return; }
  window = new BrowserWindow({ title: '芙宁娜 · 控制台', width: 1320, height: 900, minWidth: 850, minHeight: 620,
    backgroundColor: '#101319', autoHideMenuBar: true, webPreferences: { preload: path.join(dist, 'preload/preload/control.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.on('closed', () => { window = undefined; });
  if (process.env.VITE_DEV) void window.loadURL('http://localhost:5173/control.html');
  else void window.loadFile(path.join(dist, 'renderer/control.html'));
}
