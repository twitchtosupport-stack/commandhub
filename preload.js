const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('hub', (action, data) => ipcRenderer.invoke('hub', action, data));
