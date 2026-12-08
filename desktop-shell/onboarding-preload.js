const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('aqaraWizard', {
  save: (cfg) => ipcRenderer.invoke('aqara:onboard-save', cfg),
  skip: () => ipcRenderer.invoke('aqara:onboard-skip'),
});
