// 桌宠专属设置：开机自启 / 置顶 / 鼠标穿透 / 透明度 / 模型大小 / 空闲动作频率 / 点击音效
// - 设置页签在桌宠模式（prefix=""）下由 chat.ts 注入，本模块负责加载、保存与即时应用
import type { PetSettings } from "../../shared/chat-types";

export const DEFAULT_PET_SETTINGS: PetSettings = {
  autoLaunch: false,
  alwaysOnTop: true,
  mousePassThrough: true,
  opacity: 1,
  modelZoom: 1,
  idleFrequency: 35,
  soundEnabled: true,
};

let cached: PetSettings = { ...DEFAULT_PET_SETTINGS };

type SettingsListener = () => void;
const listeners: SettingsListener[] = [];

export function currentPetSettings(): PetSettings {
  return cached;
}

export function isSoundEnabled(): boolean {
  return cached.soundEnabled;
}

export function isMousePassThroughEnabled(): boolean {
  return cached.mousePassThrough;
}

/** 监听设置变化（如鼠标穿透开关变化后重新计算穿透状态） */
export function onPetSettingsChanged(cb: SettingsListener): void {
  listeners.push(cb);
}

export async function loadPetSettings(): Promise<PetSettings> {
  try {
    const s = await window.electronAPI.petSettings.get();
    cached = { ...DEFAULT_PET_SETTINGS, ...s };
  } catch {
    cached = { ...DEFAULT_PET_SETTINGS };
  }
  return cached;
}

export async function savePetSettings(patch: Partial<PetSettings>): Promise<PetSettings> {
  const merged = { ...cached, ...patch };
  cached = merged;
  try {
    const s = await window.electronAPI.petSettings.set(patch);
    cached = { ...DEFAULT_PET_SETTINGS, ...s };
  } catch {
    // 保存失败时保留本地值，界面不弹错（下次启动仍以配置文件为准）
  }
  listeners.forEach((cb) => cb());
  return cached;
}

/** 绑定桌宠设置页签（仅桌宠模式 prefix="" 存在该页） */
export async function initPetSettingsTab(prefix: string): Promise<void> {
  const el = <T extends HTMLElement>(id: string): T | null =>
    document.getElementById(prefix + id) as T | null;

  const autoLaunch = el<HTMLInputElement>("config-pet-autolaunch");
  const alwaysOnTop = el<HTMLInputElement>("config-pet-alwaysontop");
  const passThrough = el<HTMLInputElement>("config-pet-passthrough");
  const sound = el<HTMLInputElement>("config-pet-sound");
  const opacity = el<HTMLInputElement>("config-pet-opacity");
  const opacityVal = el<HTMLSpanElement>("config-pet-opacity-val");
  const zoom = el<HTMLInputElement>("config-pet-zoom");
  const zoomVal = el<HTMLSpanElement>("config-pet-zoom-val");
  const idle = el<HTMLInputElement>("config-pet-idle");
  const idleVal = el<HTMLSpanElement>("config-pet-idle-val");
  if (!autoLaunch || !opacity || !zoom || !idle) return; // 全屏模式无该页

  const s = await loadPetSettings();
  autoLaunch.checked = s.autoLaunch;
  alwaysOnTop.checked = s.alwaysOnTop;
  passThrough.checked = s.mousePassThrough;
  sound.checked = s.soundEnabled;
  opacity.value = String(Math.round(s.opacity * 100));
  opacityVal.textContent = opacity.value;
  zoom.value = String(Math.round(s.modelZoom * 100));
  zoomVal.textContent = zoom.value;
  idle.value = String(s.idleFrequency);
  idleVal.textContent = idle.value;

  const applyZoom = (): void => {
    const z = Number(zoom.value) / 100;
    zoomVal.textContent = zoom.value;
    window.furinaLive2d?.setPetScale(z);
    void savePetSettings({ modelZoom: z });
  };
  const applyIdle = (): void => {
    const sec = Number(idle.value);
    idleVal.textContent = String(sec);
    window.furinaLive2d?.setIdleFrequency(sec);
    void savePetSettings({ idleFrequency: sec });
  };
  const applyOpacity = (): void => {
    const o = Number(opacity.value) / 100;
    opacityVal.textContent = opacity.value;
    void savePetSettings({ opacity: o });
  };

  autoLaunch.addEventListener("change", () => void savePetSettings({ autoLaunch: autoLaunch.checked }));
  alwaysOnTop.addEventListener("change", () => void savePetSettings({ alwaysOnTop: alwaysOnTop.checked }));
  passThrough.addEventListener("change", () => void savePetSettings({ mousePassThrough: passThrough.checked }));
  sound.addEventListener("change", () => void savePetSettings({ soundEnabled: sound.checked }));
  opacity.addEventListener("input", applyOpacity);
  zoom.addEventListener("input", applyZoom);
  idle.addEventListener("input", applyIdle);
}
