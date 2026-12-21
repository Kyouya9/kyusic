const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('api', {
  pickFiles: () => ipcRenderer.invoke('pick-files'),
  fileUrl: (p) => 'file://' + encodeURI(p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '/$1:')).replace(/#/g, '%23')
});
