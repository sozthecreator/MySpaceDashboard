const { contextBridge, ipcRenderer } = require('electron');

// The page never sees any API key. It can only ask the main process for key status,
// save or clear a key for one provider, and send a chat request.
contextBridge.exposeInMainWorld('myspace', {
  ai: {
    status: () => ipcRenderer.invoke('ai:status'),
    saveKey: (provider, key) => ipcRenderer.invoke('ai:saveKey', provider, key),
    clearKey: provider => ipcRenderer.invoke('ai:clearKey', provider),
    chat: payload => ipcRenderer.invoke('ai:chat', payload),
  },
});
