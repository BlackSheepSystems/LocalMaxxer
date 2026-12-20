import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('pcx', {
  state: () => ipcRenderer.invoke('pcx:state'),
  on: (cb: (s: unknown) => void) => {
    ipcRenderer.on('pcx:state', (_e, s) => cb(s));
  },
  onCaption: (cb: (c: unknown) => void) => {
    ipcRenderer.on('pcx:caption', (_e, c) => cb(c));
  },
  stop: () => ipcRenderer.send('pcx:stop'),
  end: () => ipcRenderer.send('pcx:end'),
  newInstruction: () => ipcRenderer.send('pcx:new'),
  hit: (on: boolean) => ipcRenderer.send('pcx:hit', on),
  drag: (dx: number, dy: number) => ipcRenderer.send('pcx:drag', dx, dy),
  speech: () => ipcRenderer.send('pcx:speech'),
  early: (pcm: string, n: number) => ipcRenderer.send('pcx:early', pcm, n),
  commit: (n: number) => ipcRenderer.send('pcx:commit', n),
});
