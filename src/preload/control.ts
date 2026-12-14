import { contextBridge, ipcRenderer } from 'electron';
contextBridge.exposeInMainWorld('furinaControl', {
  state: () => ipcRenderer.invoke('control:state'),
  action: (action: string, data: unknown) => ipcRenderer.invoke('control:action', action, data),
});
