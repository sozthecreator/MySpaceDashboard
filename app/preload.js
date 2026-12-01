const { contextBridge, ipcRenderer } = require('electron');

// The page never sees the API key. It can only ask the main process for status,
// save or clear the key, and send a chat request.
contextBridge.exposeInMainWorld('myspace', {
  ai: {
    status: () => ipcRenderer.invoke('ai:status'),
    saveKey: key => ipcRenderer.invoke('ai:saveKey', key),
    clearKey: () => ipcRenderer.invoke('ai:clearKey'),
    chat: payload => ipcRenderer.invoke('ai:chat', payload),
  },
});
