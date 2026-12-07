const { app, BrowserWindow } = require('electron');
const path = require('path');

// Packaged: the web folder is copied next to the app (extraResources). Dev: use the repo's web folder.
const webDir = app.isPackaged ? path.join(process.resourcesPath, 'web') : path.join(__dirname, '..', 'web');

function createWindow() {
  const win = new BrowserWindow({ width: 1180, height: 820, webPreferences: { nodeIntegration: false, contextIsolation: true } });
  win.loadFile(path.join(webDir, 'index.html'));
}
app.whenReady().then(createWindow);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
