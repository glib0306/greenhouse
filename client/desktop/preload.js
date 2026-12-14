'use strict';
// Narrow bridge for the startup window only (the main UI window gets no preload and no Node access).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ghn', {
  onStatus: function (cb) { ipcRenderer.on('status', function (e, s) { cb(s); }); },
  onFailed: function (cb) { ipcRenderer.on('failed', function (e, f) { cb(f); }); },
  retry: function () { return ipcRenderer.invoke('retry'); },
  openConfig: function () { return ipcRenderer.invoke('open-config'); },
  openLog: function () { return ipcRenderer.invoke('open-log'); },
  initDb: function (withDemo) { return ipcRenderer.invoke('init-db', !!withDemo); },
  quit: function () { return ipcRenderer.invoke('quit'); }
});
