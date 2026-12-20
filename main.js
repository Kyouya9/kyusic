const { app, BrowserWindow, shell } = require('electron');
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

// Disable GPU Hardware Acceleration completely (0% GPU usage)
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-gpu-compositing');

const REMOTE_HTML_URL = 'https://kyouya9.github.io/kyusic/index.html';
const PREFERRED_PORT = 47821;

let mainWindow = null;
let server = null;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8'
};

function getCachePath() {
  return path.join(app.getPath('userData'), 'latest-index.html');
}

function fetchUrl(url, redirectsLeft = 3, timeoutMs = 4500) {
  return new Promise((resolve, reject) => {
    const sep = url.includes('?') ? '&' : '?';
    const req = https.get(`${url}${sep}t=${Date.now()}`, {
      headers: {
        'Cache-Control': 'no-cache',
        'Pragma': 'no-cache',
        'User-Agent': 'Kyusic-Desktop'
      }
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirectsLeft > 0) {
        res.resume();
        return resolve(fetchUrl(res.headers.location, redirectsLeft - 1, timeoutMs));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error('Timeout'));
    });
    req.on('error', reject);
  });
}

async function syncRemoteUI() {
  try {
    const html = await fetchUrl(REMOTE_HTML_URL);
    if (html && html.includes('<!DOCTYPE html>') && html.includes('</html>')) {
      const cachePath = getCachePath();
      const tmpPath = cachePath + '.tmp';
      fs.writeFileSync(tmpPath, html, 'utf8');
      fs.renameSync(tmpPath, cachePath);
      return true;
    }
  } catch (_) {
    // Offline or timeout — keep using cached/bundled version
  }
  return false;
}

function startLocalServer() {
  return new Promise((resolve, reject) => {
    server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      if (urlPath === '/' || urlPath === '/index.html') {
        const cachePath = getCachePath();
        const target = fs.existsSync(cachePath) ? cachePath : path.join(__dirname, 'index.html');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store'
        });
        fs.createReadStream(target).pipe(res);
        return;
      }

      const rel = urlPath.replace(/^\/+/, '');
      const safePath = path.normalize(path.join(__dirname, rel));
      if (!safePath.startsWith(__dirname) || !fs.existsSync(safePath) || fs.statSync(safePath).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(safePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(safePath).pipe(res);
    });

    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        server.listen(0, '127.0.0.1', () => resolve(server.address().port));
      } else {
        reject(err);
      }
    });

    server.listen(PREFERRED_PORT, '127.0.0.1', () => {
      resolve(server.address().port);
    });
  });
}

async function createWindow() {
  // Pull latest UI from GitHub Pages before showing window (with offline fallback)
  await syncRemoteUI();
  const port = await startLocalServer();

  mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 420,
    minHeight: 560,
    title: 'Kyusic',
    backgroundColor: '#0f1115',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  // Allow F5 or Ctrl+R to fetch the latest UI update from GitHub and reload
  mainWindow.webContents.on('before-input-event', async (event, input) => {
    if (input.type === 'keyDown' && (input.key === 'F5' || ((input.control || input.meta) && input.key.toLowerCase() === 'r'))) {
      event.preventDefault();
      await syncRemoteUI();
      if (mainWindow) mainWindow.webContents.reloadIgnoringCache();
    }
  });

  mainWindow.loadURL(`http://127.0.0.1:${port}/`);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (server) {
    try { server.close(); } catch (_) {}
  }
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
