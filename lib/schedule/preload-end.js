const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('endReminder', {
  close: () => ipcRenderer.send('schedule:end:close')
});
