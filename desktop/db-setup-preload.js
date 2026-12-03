// جسر آمن بين شاشة اختيار قاعدة البيانات والبرنامج الرئيسي
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('adamasDb', {
  current: () => ipcRenderer.invoke('db:current'),
  test: (d) => ipcRenderer.invoke('db:test', d),
  save: (d) => ipcRenderer.invoke('db:save', d),
  cancel: () => ipcRenderer.invoke('db:cancel'),
  onProgress: (cb) => ipcRenderer.on('db:progress', (_e, p) => cb(p)),
});
