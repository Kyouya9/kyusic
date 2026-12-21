const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

function createWindow() {
  const win = new BrowserWindow({
    width: 900, height: 650, autoHideMenuBar: true, backgroundColor: '#14141c',
    webPreferences: { preload: path.join(__dirname, 'preload.js') }
  });
  win.loadFile('index.html');
}

ipcMain.handle('pick-files', async () => {
  const r = await dialog.showOpenDialog({
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Audio', extensions: ['mp3', 'wav', 'ogg', 'm4a', 'flac'] }]
  });
  return r.canceled ? [] : r.filePaths;
});

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
