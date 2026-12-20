const electronApi = require('electron') as typeof import('electron');

electronApi.contextBridge.exposeInMainWorld('lmxv', {
  job: (): Promise<unknown> => electronApi.ipcRenderer.invoke('lmxv:job'),
  read: (name: string): Promise<unknown> => electronApi.ipcRenderer.invoke('lmxv:read', name),
  speak: (lines: string[]): Promise<unknown> => electronApi.ipcRenderer.invoke('lmxv:speak', { lines }),
  frame: (i: number): Promise<unknown> => electronApi.ipcRenderer.invoke('lmxv:frame', i),
  progress: (p: number): void => electronApi.ipcRenderer.send('lmxv:progress', p),
  done: (r: unknown): Promise<void> => electronApi.ipcRenderer.invoke('lmxv:done', r),
});
