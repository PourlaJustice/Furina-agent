import { registerChatIpc } from './desktop/chat-ipc';
import { registerServiceIpc } from './desktop/service-ipc';
import { sendPhonePush } from './phone-push';
import { initKnowledgeBase } from './rag';
import { openControlCenter, registerControlCenter } from './control-center';
import { app, BrowserWindow, ipcMain, Menu, nativeImage, screen, session, shell, Tray } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { IPC_CHANNELS } from '../shared/ipc-channels';
import type { PetSettings } from '../shared/chat-types';
import { initLangChainEmbeddings } from './ai/retriever';
import { addReminder, initTasks, onReminderFired } from './tasks';
import { initMcp, mcpManager } from './ai/mcp';
import { screenshotHelper } from './screenshot';
import { QQStartupError, startQQBot, stopQQBot } from './qq';

// Windows 透明窗口开关
// ★ Windows 系统通知（toast）必需：不设置 AppUserModelId 时通知会静默失败
if (process.platform === 'win32') {
  app.setAppUserModelId('com.furina.agent');
}
app.commandLine.appendSwitch('enable-transparent-visuals');
app.commandLine.appendSwitch('disable-gpu-sandbox');
// 禁用叠加式滚动条，让 ::-webkit-scrollbar 自定义样式生效
app.commandLine.appendSwitch('disable-features', 'OverlayScrollbar');
// ★ 允许无用户手势自动播放音频（闹钟 BGM / 自动语音必须，否则 Windows 会静默拦截）
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// ---- 外部链接处理：聊天里的链接一律在系统浏览器打开，避免窗口被带走 ----
function isAppUrl(url: string): boolean {
  return url.startsWith('http://localhost:5173') || url.startsWith('file://');
}
app.on('browser-window-created', (_event, win) => {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAppUrl(url)) return { action: 'allow' };
    void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (isAppUrl(url)) return;
    event.preventDefault();
    void shell.openExternal(url);
  });
});

// ---- 诊断信息 ----
console.log('[Furina] Platform:', process.platform);
console.log('[Furina] Electron:', process.versions.electron);
console.log('[Furina] Chromium:', process.versions.chrome);

let mainWindow: BrowserWindow | null = null;
// 固定窗口尺寸（防 Windows 透明窗口移动时 DWM 尺寸漂移）
const FIXED_WIDTH = 305;
const FIXED_HEIGHT = 505;
let correctingSize = false;

// 编译后 __dirname = dist/main/main/ → ../.. = dist/
const ROOT = path.join(__dirname, '../..');

// ---- 托盘与桌宠窗口位置记忆（阶段 A：桌宠体验优化） ----
let petTray: Tray | null = null;

function petWindowConfigPath(): string {
  return path.join(app.getPath('userData'), 'pet-window.json');
}

function loadPetWindowPos(): { x: number; y: number } | null {
  try {
    const raw = fs.readFileSync(petWindowConfigPath(), 'utf-8');
    const data = JSON.parse(raw) as { x?: unknown; y?: unknown };
    if (typeof data.x === 'number' && typeof data.y === 'number') return { x: data.x, y: data.y };
  } catch {
    // 首次启动或配置损坏时忽略
  }
  return null;
}

function savePetWindowPos(x: number, y: number): void {
  try {
    fs.mkdirSync(path.dirname(petWindowConfigPath()), { recursive: true });
    fs.writeFileSync(petWindowConfigPath(), JSON.stringify({ x, y }, null, 2), 'utf-8');
  } catch (err) {
    console.error('[Furina] failed to save pet window pos:', err);
  }
}

/** 位置是否落在任一显示器工作区内（避免恢复到屏幕外） */
function isPositionVisible(x: number, y: number, w: number, h: number): boolean {
  return screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return x + w > a.x && x < a.x + a.width && y + h > a.y && y < a.y + a.height;
  });
}

/** 无图标素材时的兜底圆形图标 */
function fallbackTrayImage(): Electron.NativeImage {
  const size = 32;
  const buf = Buffer.alloc(size * size * 4);
  const cx = size / 2;
  const cy = size / 2;
  const r = size / 2 - 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - cx + 0.5, y - cy + 0.5);
      const idx = (y * size + x) * 4;
      if (d <= r) {
        const t = Math.max(0, Math.min(1, (r - d) / r));
        buf[idx] = 150 + Math.round(80 * t); // B
        buf[idx + 1] = 90 + Math.round(80 * t); // G
        buf[idx + 2] = 255; // R
        buf[idx + 3] = 255; // A
      }
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

function togglePetWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isVisible()) mainWindow.hide();
  else {
    mainWindow.show();
    mainWindow.focus();
  }
}

function setupPetTray(): void {
  if (petTray) return;
  const shotPath = path.join(__dirname, '../../../furina-window.png');
  let icon = nativeImage.createFromPath(shotPath);
  if (icon.isEmpty()) icon = fallbackTrayImage();
  petTray = new Tray(icon.resize({ width: 24, height: 24 }));
  petTray.setToolTip('芙宁娜桌宠');
  petTray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '显示 / 隐藏桌宠', click: () => togglePetWindow() },
      { label: '打开控制台', click: () => openControlCenter() },
      { label: '打开全屏聊天', click: () => createFullWindow() },
      { type: 'separator' },
      { label: '退出', click: () => app.quit() },
    ])
  );
  petTray.on('click', () => togglePetWindow());
}

// ---- 桌宠专属设置（userData/pet-settings.json） ----
const DEFAULT_PET_SETTINGS: PetSettings = {
  autoLaunch: false,
  alwaysOnTop: true,
  mousePassThrough: true,
  opacity: 1,
  modelZoom: 1,
  idleFrequency: 35,
  soundEnabled: true,
};

function petSettingsPath(): string {
  return path.join(app.getPath('userData'), 'pet-settings.json');
}

function loadPetSettings(): PetSettings {
  try {
    const raw = fs.readFileSync(petSettingsPath(), 'utf-8');
    const data = JSON.parse(raw) as Partial<PetSettings>;
    return { ...DEFAULT_PET_SETTINGS, ...data };
  } catch {
    return { ...DEFAULT_PET_SETTINGS };
  }
}

function savePetSettingsFile(patch: Partial<PetSettings>): PetSettings {
  const merged = { ...loadPetSettings(), ...patch };
  try {
    fs.mkdirSync(path.dirname(petSettingsPath()), { recursive: true });
    fs.writeFileSync(petSettingsPath(), JSON.stringify(merged, null, 2), 'utf-8');
  } catch (err) {
    console.error('[Furina] failed to save pet settings:', err);
  }
  return merged;
}

/** 把桌宠设置应用到主窗口（开机自启/置顶/透明度） */
function applyPetSettingsToWindow(win: BrowserWindow | null): void {
  if (!win || win.isDestroyed()) return;
  const s = loadPetSettings();
  win.setAlwaysOnTop(!!s.alwaysOnTop);
  const o = typeof s.opacity === 'number' ? Math.min(1, Math.max(0.3, s.opacity)) : 1;
  win.setOpacity(o);
  try {
    app.setLoginItemSettings({ openAtLogin: !!s.autoLaunch });
  } catch (err) {
    console.error('[Furina] failed to set login item:', err);
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 300,
    height: 500,
    x: 50,
    y: 50,
    frame: false,
    transparent: true,
    hasShadow: false, // ★ 透明窗口必须有：否则 Windows DWM 移动时尺寸漂移
    alwaysOnTop: true,
    resizable: false,
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(ROOT, 'preload/preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  // 必须在窗口创建后调用
  mainWindow.setBackgroundColor('#00000000');

  // ★ 位置记忆：启动恢复到上次位置（屏幕外则回退默认）
  const savedPos = loadPetWindowPos();
  if (savedPos && isPositionVisible(savedPos.x, savedPos.y, FIXED_WIDTH, FIXED_HEIGHT)) {
    mainWindow.setPosition(savedPos.x, savedPos.y);
  }
  let posSaveTimer: ReturnType<typeof setTimeout> | null = null;
  mainWindow.on('move', () => {
    if (!mainWindow) return;
    const [px, py] = mainWindow.getPosition();
    if (posSaveTimer) clearTimeout(posSaveTimer);
    posSaveTimer = setTimeout(() => savePetWindowPos(px, py), 400);
  });
  mainWindow.on('close', () => {
    if (!mainWindow) return;
    const [px, py] = mainWindow.getPosition();
    savePetWindowPos(px, py);
  });

  // 应用桌宠设置（开机自启/置顶/透明度）
  applyPetSettingsToWindow(mainWindow);

  // 诊断：监控窗口尺寸变化
  mainWindow.on('resize', () => {
    if (!mainWindow || correctingSize) return;
    const [w, h] = mainWindow.getSize();
    if (w !== FIXED_WIDTH || h !== FIXED_HEIGHT) {
      console.log(`[Furina] drift detected ${w}x${h}, correcting to ${FIXED_WIDTH}x${FIXED_HEIGHT}`);
      correctingSize = true;
      mainWindow.setSize(FIXED_WIDTH, FIXED_HEIGHT);
      correctingSize = false;
    }
  });
  mainWindow.on('move', () => {
    // 只在移动时打印一次初始位置
  });

  // 调试：把渲染进程 console 输出写入日志，便于验证 Live2D 加载
  const logPath = path.join(__dirname, '../../../renderer-log.txt');
  if (process.env.VITE_DEV) mainWindow.webContents.on('console-message', (_e, _level, message) => {
    try {
      fs.appendFileSync(logPath, `[renderer] ${new Date().toISOString()} ${message}\n`);
    } catch {
      // 忽略日志写入失败
    }
  });

  // 诊断：打印窗口当前的背景色设置
  console.log('[Furina] Window transparent:', mainWindow.isVisible());

  if (process.env.VITE_DEV) {
    mainWindow.loadURL('http://localhost:5173');
  } else {
    mainWindow.loadFile(path.join(ROOT, 'renderer/index.html'));
  }

  // 加载完成后打印窗口信息
  mainWindow.webContents.on('did-finish-load', () => {
    console.log('[Furina] Window loaded, bounds:', mainWindow?.getBounds());

    // 模型加载后截图保存，用于确认渲染结果
    setTimeout(async () => {
      try {
        const image = await mainWindow?.webContents.capturePage();
        if (image) {
          const shotPath = path.join(__dirname, '../../../furina-window.png');
          fs.writeFileSync(shotPath, image.toPNG());
          console.log('[Furina] Screenshot saved:', shotPath);
          // 用最新截图刷新托盘图标（截取面部区域）
          if (petTray && !petTray.isDestroyed()) {
            const trayImg = nativeImage.createFromPath(shotPath);
            const sz = trayImg.getSize();
            if (sz.width > 0 && sz.height > 0) {
              const side = Math.min(sz.width, sz.height);
              const face = trayImg.crop({
                x: Math.round((sz.width - side) / 2),
                y: Math.round(sz.height * 0.04),
                width: side,
                height: side,
              });
              petTray.setImage(face.resize({ width: 24, height: 24 }));
            }
          }
        }
      } catch (err) {
        console.error('[Furina] Screenshot failed:', err);
      }
    }, 15000);

    // 诊断：检查 CSS 背景是否正确应用
    mainWindow?.webContents.executeJavaScript(
      `JSON.stringify({
        htmlBg: getComputedStyle(document.documentElement).background,
        bodyBg: getComputedStyle(document.body).background,
      })`
    ).then((result: string) => {
      console.log('[Furina] CSS check:', result);
    });
  });
}

ipcMain.handle(IPC_CHANNELS.APP_VERSION, () => '0.1.0');
  ipcMain.handle(IPC_CHANNELS.WINDOW_OPEN_EXTERNAL, (_event, url: unknown) => {
    const u = typeof url === 'string' ? url : '';
    if (/^https?:\/\//i.test(u)) void shell.openExternal(u);
    return true;
  });

// 拖拽窗口：渲染进程按住角色拖动时，主进程按位移移动窗口
ipcMain.on(IPC_CHANNELS.WINDOW_MOVE_BY, (event, dx: number, dy: number) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return;
  const [x, y] = win.getPosition();
  // ★ 始终使用固定宽高，防止 Windows 移动透明窗口时尺寸漂移
  win.setBounds({ x: x + Math.round(dx), y: y + Math.round(dy), width: FIXED_WIDTH, height: FIXED_HEIGHT });
});

// 鼠标穿透：渲染进程根据“是否在模型上”动态切换，透明区不挡鼠标
ipcMain.on(IPC_CHANNELS.WINDOW_SET_IGNORE_MOUSE, (event, ignore: unknown) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return;
  win.setIgnoreMouseEvents(Boolean(ignore), { forward: true });
});

// ===== 独立全屏聊天窗口 =====
let fullWindow: BrowserWindow | null = null;

function createFullWindow(): void {
  if (fullWindow && !fullWindow.isDestroyed()) {
    fullWindow.show();
    return;
  }
  mainWindow?.hide(); // 先隐藏桌宠窗口，打开独立聊天窗口
  fullWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 900,
    minHeight: 620,
    frame: false, // 自定义顶栏（参考图风格）
    backgroundColor: '#0b1026',
    show: false,
    webPreferences: {
      preload: path.join(ROOT, 'preload/preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  fullWindow.setMenuBarVisibility(false);
  // 全屏窗口的渲染日志也写入 renderer-log.txt（此前未记录，导致排查不到）
  const fullLogPath = path.join(__dirname, '../../../renderer-log.txt');
  if (process.env.VITE_DEV) fullWindow.webContents.on('console-message', (_e, _level, message) => {
    try {
      fs.appendFileSync(fullLogPath, `[full-renderer] ${new Date().toISOString()} ${message}\n`);
    } catch {
      // ignore
    }
  });
  if (process.env.VITE_DEV) {
    fullWindow.loadURL('http://localhost:5173/?mode=full');
  } else {
    fullWindow.loadFile(path.join(ROOT, 'renderer/index.html'), { query: { mode: 'full' } });
  }
  fullWindow.once('ready-to-show', () => fullWindow?.show());
  fullWindow.on('closed', () => {
    fullWindow = null;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
  });
}

// 桌宠 → 打开独立聊天窗口
ipcMain.handle(IPC_CHANNELS.FULL_CHAT_OPEN, () => {
  createFullWindow();
  return true;
});
// 聊天窗口 → 关闭并回到桌宠
ipcMain.handle(IPC_CHANNELS.FULL_CHAT_CLOSE, () => {
  fullWindow?.close();
  return true;
});
// 聊天窗口自绘顶栏控制
ipcMain.handle(IPC_CHANNELS.FULL_WIN_MIN, (event) => {
  BrowserWindow.fromWebContents(event.sender)?.minimize();
});
ipcMain.handle(IPC_CHANNELS.FULL_WIN_MAX, (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return;
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
});
ipcMain.handle(IPC_CHANNELS.FULL_WIN_CLOSE, (event) => {
  BrowserWindow.fromWebContents(event.sender)?.close();
});

// ---- 迷你点歌台悬浮窗 ----
let musicMiniWindow: BrowserWindow | null = null;

function registerMusicMiniIpc(): void {
  ipcMain.handle(IPC_CHANNELS.MUSIC_MINI_OPEN, () => {
    if (musicMiniWindow && !musicMiniWindow.isDestroyed()) {
      musicMiniWindow.show();
      musicMiniWindow.focus();
      return true;
    }
    const area = screen.getPrimaryDisplay().workArea;
    const win = new BrowserWindow({
      width: 280,
      height: 400,
      x: area.x + area.width - 300,
      y: area.y + area.height - 440,
      frame: false,
      transparent: true,
      resizable: false,
      alwaysOnTop: true,
      webPreferences: {
        preload: path.join(__dirname, '../../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    musicMiniWindow = win;
    let retries = 0;
    const loadMini = (): void => { win.loadURL('http://127.0.0.1:8765/mini'); };
    win.webContents.on('did-fail-load', () => {
      if (retries < 5) {
        retries += 1;
        setTimeout(loadMini, 1000);
      }
    });
    win.on('closed', () => {
      if (musicMiniWindow === win) musicMiniWindow = null;
    });
    loadMini();
    return true;
  });
  ipcMain.handle(IPC_CHANNELS.MUSIC_MINI_CLOSE, (event) => {
    if (musicMiniWindow && !musicMiniWindow.isDestroyed() && musicMiniWindow.webContents.id === event.sender.id) {
      musicMiniWindow.close();
    }
    return true;
  });
}

// ---- 桌宠右键互动菜单（独立悬浮窗：可在桌面任意位置打开/拖动，失焦自动收起） ----
let petMenuWindow: BrowserWindow | null = null;

function openPetMenuWindow(x: number, y: number): void {
  if (petMenuWindow && !petMenuWindow.isDestroyed()) {
    petMenuWindow.setPosition(x, y);
    petMenuWindow.show();
    petMenuWindow.focus();
    return;
  }
  const width = 252;
  const height = 410; // 16 个表情 + 4 个动作 + 功能入口
  const area = screen.getDisplayNearestPoint({ x, y }).workArea;
  const win = new BrowserWindow({
    width,
    height,
    x: Math.max(area.x, Math.min(x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(y, area.y + area.height - height)),
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    webPreferences: {
      // ★ 与桌宠窗口一致：编译产物在 dist/preload/preload/index.js
      preload: path.join(ROOT, 'preload/preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  petMenuWindow = win;
  win.setAlwaysOnTop(true, 'screen-saver'); // 保持在桌宠之上
  if (process.env.VITE_DEV) {
    win.loadURL('http://localhost:5173/pet-menu.html');
  } else {
    win.loadFile(path.join(ROOT, 'renderer/pet-menu.html'));
  }
  // 失焦即关闭：点击菜单外任意位置自动收起
  win.on('blur', () => {
    if (petMenuWindow === win) win.close();
  });
  win.on('closed', () => {
    if (petMenuWindow === win) petMenuWindow = null;
  });
}

function registerPetSettingsIpc(): void {
  ipcMain.handle(IPC_CHANNELS.PET_SETTINGS_GET, () => loadPetSettings());
  ipcMain.handle(IPC_CHANNELS.PET_SETTINGS_SET, (_event, patch: unknown) => {
    const safe = (patch ?? {}) as Record<string, unknown>;
    const clean: Partial<PetSettings> = {};
    if (typeof safe.autoLaunch === 'boolean') clean.autoLaunch = safe.autoLaunch;
    if (typeof safe.alwaysOnTop === 'boolean') clean.alwaysOnTop = safe.alwaysOnTop;
    if (typeof safe.mousePassThrough === 'boolean') clean.mousePassThrough = safe.mousePassThrough;
    if (typeof safe.soundEnabled === 'boolean') clean.soundEnabled = safe.soundEnabled;
    if (typeof safe.opacity === 'number' && Number.isFinite(safe.opacity)) clean.opacity = Math.min(1, Math.max(0.3, safe.opacity));
    if (typeof safe.modelZoom === 'number' && Number.isFinite(safe.modelZoom)) clean.modelZoom = Math.min(2, Math.max(0.5, safe.modelZoom));
    if (typeof safe.idleFrequency === 'number' && Number.isFinite(safe.idleFrequency)) clean.idleFrequency = Math.min(240, Math.max(8, safe.idleFrequency));
    const s = savePetSettingsFile(clean);
    applyPetSettingsToWindow(mainWindow);
    return s;
  });
}

function registerPetMenuIpc(): void {
  ipcMain.handle(IPC_CHANNELS.PET_MENU_OPEN, (_event, payload: { x?: unknown; y?: unknown }) => {
    const x = typeof payload?.x === 'number' ? Math.round(payload.x) : 0;
    const y = typeof payload?.y === 'number' ? Math.round(payload.y) : 0;
    openPetMenuWindow(x, y);
    return true;
  });
  ipcMain.on(IPC_CHANNELS.PET_MENU_CLOSE, () => {
    petMenuWindow?.close();
  });
  ipcMain.on(IPC_CHANNELS.PET_MENU_COMMAND, (_event, payload: unknown) => {
    const cmd = typeof payload === 'string' ? payload : '';
    // 退出直接在主进程处理
    if (cmd === 'quit') {
      app.quit();
      return;
    }
    // 隐藏到托盘 / 全屏聊天 直接在主进程处理
    if (cmd === 'hide') {
      mainWindow?.hide();
      return;
    }
    if (cmd === 'control') { openControlCenter(); return; }
    if (cmd === 'full') {
      createFullWindow();
      return;
    }
    // 其余命令（expr:/motion:/chat/settings/music/zoom-in/zoom-out）转发给桌宠窗口渲染进程执行
    mainWindow?.webContents.send(IPC_CHANNELS.PET_MENU_EVENT, cmd);
  });
  // 兼容旧入口：window:quit
  ipcMain.on('window:quit', () => app.quit());
}

registerPetMenuIpc();
registerPetSettingsIpc();
registerMusicMiniIpc();


// ---- 闹钟提醒弹窗（闹钟样式：BGM + 自动语音 + 桌面弹窗） ----
let alarmWindow: BrowserWindow | null = null;

function openAlarmWindow(text: string, dueAt: number): void {
  const safeText = (typeof text === 'string' ? text : '时间到啦！').slice(0, 200);
  const due = typeof dueAt === 'number' && Number.isFinite(dueAt) ? dueAt : Date.now();
  if (alarmWindow && !alarmWindow.isDestroyed()) {
    // 已存在：直接刷新内容并置顶
    if (process.env.VITE_DEV) {
      void alarmWindow.loadURL(`http://localhost:5173/alarm.html?text=${encodeURIComponent(safeText)}&dueAt=${due}`);
    } else {
      void alarmWindow.loadFile(path.join(ROOT, 'renderer/alarm.html'), { query: { text: safeText, dueAt: String(due) } });
    }
    alarmWindow.show();
    alarmWindow.focus();
    return;
  }
  const area = screen.getPrimaryDisplay().workArea;
  const width = 360;
  const height = 260;
  const win = new BrowserWindow({
    width,
    height,
    x: area.x + area.width - width - 40,
    y: area.y + 40,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(ROOT, 'preload/preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  alarmWindow = win;
  win.setBackgroundColor('#00000000');
  win.setAlwaysOnTop(true, 'screen-saver');
  if (process.env.VITE_DEV) {
    void win.loadURL(`http://localhost:5173/alarm.html?text=${encodeURIComponent(safeText)}&dueAt=${due}`);
  } else {
    void win.loadFile(path.join(ROOT, 'renderer/alarm.html'), { query: { text: safeText, dueAt: String(due) } });
  }
  win.on('closed', () => {
    if (alarmWindow === win) alarmWindow = null;
  });
  // 闹钟渲染进程日志（与主窗口一致，便于排查）
  if (process.env.VITE_DEV) win.webContents.on('console-message', (_e, _level, message) => {
    try {
      fs.appendFileSync(path.join(__dirname, '../../../renderer-log.txt'), `[alarm-renderer] ${new Date().toISOString()} ${message}\n`);
    } catch {
      // ignore
    }
  });
  win.webContents.on('did-finish-load', () => {
    void win.webContents.executeJavaScript(
      `JSON.stringify({ title: document.title, text: document.getElementById('alarm-text')?.textContent ?? null })`
    ).then((r: string) => console.log('[Alarm] renderer state:', r)).catch(() => { /* ignore */ });
  });
  console.log(`[Alarm] 闹钟窗口已打开: ${safeText} (${new Date(due).toLocaleString('zh-CN')})`);
}

function registerAlarmIpc(): void {
  ipcMain.handle(IPC_CHANNELS.ALARM_OPEN, (_event, text: unknown, dueAt: unknown) => {
    openAlarmWindow(typeof text === 'string' ? text : '时间到啦！', typeof dueAt === 'number' ? dueAt : Date.now());
    return true;
  });
  ipcMain.handle(IPC_CHANNELS.ALARM_CLOSE, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && alarmWindow && win.id === alarmWindow.id) win.close();
    else alarmWindow?.close();
    return true;
  });
  ipcMain.handle(IPC_CHANNELS.ALARM_SNOOZE, (_event, text: unknown) => {
    alarmWindow?.close();
    const t = typeof text === 'string' && text.trim() ? text.trim() : '时间到啦！';
    addReminder(t, '5分钟后'); // 复用提醒调度：5 分钟后再次触发
    return true;
  });
  ipcMain.handle(IPC_CHANNELS.ALARM_GET_BGM, () => {
    const dir = path.join(app.getAppPath(), 'resources', 'audio');
    const candidates = ['reminder-bgm.mp3', 'reminder-bgm.wav', 'reminder-bgm.m4a', 'reminder-bgm.ogg'];
    for (const name of candidates) {
      const p = path.join(dir, name);
      if (fs.existsSync(p)) {
        try {
          const data = fs.readFileSync(p);
          const format = name.endsWith('.wav') ? 'audio/wav' : name.endsWith('.m4a') ? 'audio/mp4' : name.endsWith('.ogg') ? 'audio/ogg' : 'audio/mpeg';
          return { base64: data.toString('base64'), format };
        } catch {
          return null;
        }
      }
    }
    return null;
  });
}

registerAlarmIpc();

// 单实例锁：托盘常驻后台时防止重复启动多个桌宠
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    if (argv.includes('--control-center')) { openControlCenter(); return; }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

app.whenReady().then(() => {
  // 允许渲染进程使用麦克风（语音输入）
  if (!gotSingleInstanceLock) {
    app.quit();
    return;
  }
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(permission === 'media');
  });
  session.defaultSession.setPermissionCheckHandler((_webContents, permission) => permission === 'media');
  registerChatIpc();
  registerServiceIpc();
  registerControlCenter(ROOT);
  initTasks();
  // 提醒触发时同时推送到所有聊天窗口（双保险：系统通知 + 聊天窗提示）
  onReminderFired((text, dueAt) => {
    const payload = { text, dueAt };
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send(IPC_CHANNELS.TASKS_REMINDER_EVENT, payload);
    }
    // ★ 闹钟弹窗：桌面弹窗 + BGM + 自动语音（与聊天窗推送、系统通知互为保险）
    openAlarmWindow(text, dueAt);
    // ★ 手机提醒：电脑与桌宠都在运行时，同步推送到手机（Bark）；失败不影响本地闹钟
    void sendPhonePush(text, dueAt).catch((err) =>
      console.error('[PhonePush] 推送异常:', err instanceof Error ? err.message : String(err))
    );
  });
  void initMcp(); // MCP 外部工具服务器（阶段 8） // 恢复待办与提醒
  createWindow();
  if (process.argv.includes('--control-center')) openControlCenter();
  setupPetTray(); // 托盘图标：显示/隐藏、全屏聊天、退出
  try {
    startQQBot();
  } catch (error) {
    // 只输出已知配置提示或错误类别，不打印可能包含Token的原始异常。
    const code = (error as NodeJS.ErrnoException | null)?.code;
    const hint = error instanceof QQStartupError ? error.message
      : error instanceof SyntaxError ? 'qq-bot.json或QQ状态文件的JSON格式错误'
      : error instanceof Error && error.message === '此 Electron 未提供全局 WebSocket'
        ? '此Electron未提供全局WebSocket，请使用支持该API的运行时或ws适配'
      : code === 'EACCES' || code === 'EPERM' ? '无法读取配置或写入QQ状态目录，请检查文件权限'
      : '未预期的初始化错误，请检查配置和QQ状态目录；未输出原始异常以保护凭据';
    console.error('[QQ] 启动失败：' + hint);
  }
  void initKnowledgeBase(); // 启动时后台建立知识库索引
  void initLangChainEmbeddings(); // 路线 B：LangChain 原生本地嵌入
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  stopQQBot();
  void mcpManager.disconnectAll();
  screenshotHelper.stop();
});

app.on('window-all-closed', () => {
  // 托盘常驻后台：窗口全关时保持运行，退出走托盘菜单
  if (!petTray && process.platform !== 'darwin') app.quit();
});
