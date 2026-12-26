const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nambmix', {
  platform: process.platform,
  minimize: () => ipcRenderer.send('win:minimize'),
  close: () => ipcRenderer.send('win:close'),
  openHelp: () => ipcRenderer.send('win:open-help'),
  setMode: (mode) => ipcRenderer.send('win:set-mode', mode),
  miniMenu: (open, size) => ipcRenderer.invoke('win:mini-menu', open, size),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  tapAvailable: () => ipcRenderer.invoke('tap:available'),
  startTap: () => ipcRenderer.send('tap:start'),
  stopTap: () => ipcRenderer.send('tap:stop'),
  routeAvailable: () => ipcRenderer.invoke('win:route-available'),
  routeStart: () => ipcRenderer.invoke('win:route-start'),
  routeStop: () => ipcRenderer.invoke('win:route-stop'),
  onTapData: (cb) => ipcRenderer.on('tap:data', (_e, data) => cb(data)),
  onTapStatus: (cb) => ipcRenderer.on('tap:status', (_e, status) => cb(status)),
  onVisibility: (cb) => ipcRenderer.on('win:visibility', (_e, visible) => cb(visible)),
});
