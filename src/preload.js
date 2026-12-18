'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('dlss', {
  info: () => ipcRenderer.invoke('app:info'),
  openMedia: () => ipcRenderer.invoke('dialog:openMedia'),
  chooseDir: (current) => ipcRenderer.invoke('dialog:chooseDir', current),
  probe: (file) => ipcRenderer.invoke('media:probe', file),
  fileUrl: (file) => ipcRenderer.invoke('file:url', file),
  saveAs: (file) => ipcRenderer.invoke('file:saveAs', file),
  showInFolder: (file) => ipcRenderer.invoke('file:showInFolder', file),
  openPath: (p) => ipcRenderer.invoke('file:open', p),
  openLink: (url) => ipcRenderer.invoke('link:open', url),
  testEngine: () => ipcRenderer.invoke('engine:test'),
  start: (opts) => ipcRenderer.invoke('job:start', opts),
  cancel: () => ipcRenderer.invoke('job:cancel'),
  onEvent: (cb) => {
    const handler = (_e, ev) => cb(ev);
    ipcRenderer.on('job:event', handler);
    return () => ipcRenderer.removeListener('job:event', handler);
  },
  pathForFile: (file) => webUtils.getPathForFile(file),
});
