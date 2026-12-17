const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ez', {
  call: async (method, ...args) => {
    const r = await ipcRenderer.invoke('ez', method, args);
    if (!r.ok) throw new Error(r.error);
    return r.data;
  },
  on: (channel, fn) => {
    if (['site', 'log', 'progress'].includes(channel)) ipcRenderer.on(channel, (_e, d) => fn(d));
  }
});
