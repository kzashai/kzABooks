const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('planner', {
  pickBackground: () => ipcRenderer.invoke('schedule:background:pick'),
  selectBackground: (id) => ipcRenderer.invoke('schedule:background:select', id),
  ready: () => ipcRenderer.send('schedule:renderer-ready'),
  load: () => ipcRenderer.invoke('schedule:state:load'),
  save: (payload) => ipcRenderer.invoke('schedule:state:save', payload),
  openDataDir: () => ipcRenderer.invoke('schedule:app:open-data'),
  onTheme: (callback) => {
    ipcRenderer.on('schedule:theme', (_event, theme) => callback(theme));
  },
  onOpenDay: (callback) => {
    ipcRenderer.on('ui:open-day', (_event, date) => callback(date));
  }
});
