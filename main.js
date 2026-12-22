const { app, BrowserWindow, shell } = require('electron');
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const REMOTE_HTML_URL = 'https://kyouya9.github.io/kyusic/index.html';
const PREFERRED_PORT = 47821;

function getConfigPath() {
  return path.join(app.getPath('userData'), 'desktop-config.json');
}

function readDesktopConfig() {
  try {
    const raw = fs.readFileSync(getConfigPath(), 'utf8');
    const parsed = JSON.parse(raw);
    const op = typeof parsed.opacity === 'number' && isFinite(parsed.opacity)
      ? Math.max(0.35, Math.min(1, parsed.opacity))
      : 1;
    return {
      hardwareAcceleration: !!parsed.hardwareAcceleration,
      opacity: op,
      alwaysOnTop: !!parsed.alwaysOnTop,
      acrylicBlur: parsed.acrylicBlur !== undefined ? !!parsed.acrylicBlur : true
    };
  } catch (_) {
    // Default OFF (0% GPU usage), 100% opacity, Always on Top OFF, Acrylic Blur ON
    return { hardwareAcceleration: false, opacity: 1, alwaysOnTop: false, acrylicBlur: true };
  }
}

function writeDesktopConfig(cfg) {
  try {
    const cur = readDesktopConfig();
    const next = {
      hardwareAcceleration: cfg.hardwareAcceleration !== undefined ? !!cfg.hardwareAcceleration : cur.hardwareAcceleration,
      opacity: typeof cfg.opacity === 'number' && isFinite(cfg.opacity) ? Math.max(0.35, Math.min(1, cfg.opacity)) : cur.opacity,
      alwaysOnTop: cfg.alwaysOnTop !== undefined ? !!cfg.alwaysOnTop : cur.alwaysOnTop,
      acrylicBlur: cfg.acrylicBlur !== undefined ? !!cfg.acrylicBlur : cur.acrylicBlur
    };
    fs.writeFileSync(getConfigPath(), JSON.stringify(next), 'utf8');
  } catch (_) {}
}

const desktopConfig = readDesktopConfig();
if (!desktopConfig.hardwareAcceleration) {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('disable-gpu-compositing');
}

let mainWindow = null;
let server = null;
let awaitingSpotifyExternal = false;
let pendingSpotifyAuth = null;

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

let latestHtmlMem = null;

async function syncRemoteUI() {
  try {
    const html = await fetchUrl(REMOTE_HTML_URL, 3, 8000);
    if (html && html.includes('<!DOCTYPE html>') && html.includes('</html>')) {
      latestHtmlMem = html;
      const cachePath = getCachePath();
      const tmpPath = cachePath + '.tmp';
      try {
        fs.writeFileSync(tmpPath, html, 'utf8');
        fs.renameSync(tmpPath, cachePath);
      } catch (_) {
        try { fs.writeFileSync(cachePath, html, 'utf8'); } catch (__) {}
      }
      return true;
    }
  } catch (_) {}
  return false;
}

const ytCaptionsCache = new Map();

function httpsGetText(url, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9,ar;q=0.8'
      }
    }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Timeout')));
    req.on('error', reject);
  });
}

async function fetchYoutubeCaptions(videoId) {
  if (ytCaptionsCache.has(videoId)) return ytCaptionsCache.get(videoId);
  const html = await httpsGetText(`https://www.youtube.com/watch?v=${videoId}&hl=en`, 6500);
  const marker = '"captionTracks":';
  const idx = html.indexOf(marker);
  if (idx < 0) return [];

  const start = html.indexOf('[', idx);
  if (start < 0) return [];
  let depth = 0, end = -1, inStr = false, esc = false;
  for (let i = start; i < html.length && i < start + 60000; i++) {
    const ch = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
    } else {
      if (ch === '"') inStr = true;
      else if (ch === '[') depth++;
      else if (ch === ']') { depth--; if (depth === 0) { end = i + 1; break; } }
    }
  }
  if (end < 0) return [];

  const tracks = JSON.parse(html.slice(start, end));
  if (!Array.isArray(tracks) || tracks.length === 0) return [];

  // Prefer manual captions over auto-generated (asr)
  const chosen = tracks.find(t => t && t.baseUrl && t.kind !== 'asr') || tracks.find(t => t && t.baseUrl);
  if (!chosen) return [];

  const jsonUrl = chosen.baseUrl + (chosen.baseUrl.includes('?') ? '&' : '?') + 'fmt=json3';
  const rawJson = await httpsGetText(jsonUrl, 6000);
  const data = JSON.parse(rawJson);
  const lines = [];
  for (const ev of (data.events || [])) {
    if (!ev || !Array.isArray(ev.segs)) continue;
    const text = ev.segs.map(s => s.utf8 || '').join('').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    lines.push({ time: (ev.tStartMs || 0) / 1000, text });
  }

  if (ytCaptionsCache.size >= 30) {
    const firstKey = ytCaptionsCache.keys().next().value;
    ytCaptionsCache.delete(firstKey);
  }
  ytCaptionsCache.set(videoId, lines);
  return lines;
}

function startLocalServer() {
  return new Promise((resolve, reject) => {
    server = http.createServer((req, res) => {
      const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const urlPath = parsedUrl.pathname;

      // Desktop configuration endpoint (Hardware Acceleration + External Spotify OAuth + Opacity)
      if (urlPath === '/__desktop-config') {
        if (req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({
            desktop: true,
            hardwareAcceleration: desktopConfig.hardwareAcceleration,
            opacity: desktopConfig.opacity,
            alwaysOnTop: desktopConfig.alwaysOnTop,
            acrylicBlur: desktopConfig.acrylicBlur,
            spotifyExternalAuth: true
          }));
          return;
        }
        if (req.method === 'POST') {
          let body = '';
          req.on('data', (chunk) => { body += chunk; });
          req.on('end', () => {
            try {
              const data = JSON.parse(body || '{}');
              const nextVal = !!data.hardwareAcceleration;
              writeDesktopConfig({ hardwareAcceleration: nextVal });
              res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
              res.end(JSON.stringify({ ok: true, restarting: true, hardwareAcceleration: nextVal }));
              setTimeout(() => {
                app.relaunch();
                app.exit(0);
              }, 250);
            } catch (_) {
              res.writeHead(400);
              res.end('Bad Request');
            }
          });
          return;
        }
      }

      // Live window opacity control (0% GPU / 0% extra RAM, no restart needed)
      if (urlPath === '/__desktop-opacity' && req.method === 'POST') {
        let body = '';
        req.on('data', (chunk) => { body += chunk; });
        req.on('end', () => {
          try {
            const data = JSON.parse(body || '{}');
            const raw = parseFloat(data.opacity);
            if (!isFinite(raw)) throw new Error('Invalid');
            const clamped = Math.max(0.35, Math.min(1, raw));
            desktopConfig.opacity = clamped;
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.setOpacity(clamped);
            }
            if (data.save !== false) writeDesktopConfig({ opacity: clamped });
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify({ ok: true, opacity: clamped }));
          } catch (_) {
            res.writeHead(400);
            res.end('Bad Request');
          }
        });
        return;
      }

      // Live Always-on-Top pin control (no restart needed)
      if (urlPath === '/__desktop-ontop' && req.method === 'POST') {
        let body = '';
        req.on('data', (chunk) => { body += chunk; });
        req.on('end', () => {
          try {
            const data = JSON.parse(body || '{}');
            const nextVal = !!data.alwaysOnTop;
            desktopConfig.alwaysOnTop = nextVal;
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.setAlwaysOnTop(nextVal);
            }
            writeDesktopConfig({ alwaysOnTop: nextVal });
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify({ ok: true, alwaysOnTop: nextVal }));
          } catch (_) {
            res.writeHead(400);
            res.end('Bad Request');
          }
        });
        return;
      }

      // Live Windows 11 Acrylic Frosted-Glass Blur toggle (shows desktop behind with blur, keeps UI crisp)
      if (urlPath === '/__desktop-blur' && req.method === 'POST') {
        let body = '';
        req.on('data', (chunk) => { body += chunk; });
        req.on('end', () => {
          try {
            const data = JSON.parse(body || '{}');
            const nextVal = !!data.acrylicBlur;
            desktopConfig.acrylicBlur = nextVal;
            if (mainWindow && !mainWindow.isDestroyed()) {
              try {
                if (nextVal) {
                  mainWindow.setBackgroundColor('#00000000');
                  if (process.platform === 'win32' && typeof mainWindow.setBackgroundMaterial === 'function') {
                    mainWindow.setBackgroundMaterial('acrylic');
                  }
                } else {
                  if (process.platform === 'win32' && typeof mainWindow.setBackgroundMaterial === 'function') {
                    mainWindow.setBackgroundMaterial('none');
                  }
                  mainWindow.setBackgroundColor('#0f1115');
                }
              } catch (_) {}
            }
            writeDesktopConfig({ acrylicBlur: nextVal });
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify({ ok: true, acrylicBlur: nextVal }));
          } catch (_) {
            res.writeHead(400);
            res.end('Bad Request');
          }
        });
        return;
      }

      // External-browser Spotify OAuth bridge (allows Gmail/Google sign-in in real browser)
      if (urlPath === '/__spotify-auth-start' && req.method === 'POST') {
        let body = '';
        req.on('data', (chunk) => { body += chunk; });
        req.on('end', () => {
          awaitingSpotifyExternal = true;
          pendingSpotifyAuth = null;
          try {
            const data = JSON.parse(body || '{}');
            if (typeof data.url === 'string' && data.url.startsWith('https://accounts.spotify.com/')) {
              shell.openExternal(data.url).catch(() => {});
            }
          } catch (_) {}
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ ok: true }));
        });
        return;
      }

      if (urlPath === '/__spotify-auth-poll' && req.method === 'GET') {
        const result = pendingSpotifyAuth;
        if (result) {
          pendingSpotifyAuth = null;
          awaitingSpotifyExternal = false;
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ result }));
        return;
      }

      // YouTube video captions extractor (zero extra RAM, on-demand)
      if (urlPath === '/__yt-captions' && req.method === 'GET') {
        const vid = parsedUrl.searchParams.get('v') || '';
        if (!/^[A-Za-z0-9_-]{11}$/.test(vid)) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, lines: [] }));
          return;
        }
        fetchYoutubeCaptions(vid)
          .then((lines) => {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify({ ok: lines.length > 0, lines }));
          })
          .catch(() => {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify({ ok: false, lines: [] }));
          });
        return;
      }

      if (urlPath === '/' || urlPath === '/index.html') {
        const spCode = parsedUrl.searchParams.get('code');
        const spError = parsedUrl.searchParams.get('error');
        if (awaitingSpotifyExternal && (spCode || spError)) {
          pendingSpotifyAuth = { code: spCode || null, error: spError || null, ts: Date.now() };
          if (mainWindow) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.focus();
          }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Kyusic</title>
            <style>body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#0c0e12;color:#f3f5f8;font-family:system-ui,-apple-system,sans-serif;text-align:center;}
            .box{padding:28px 34px;border-radius:18px;background:#161a22;border:1px solid #28303e;max-width:380px;}
            h2{margin:0 0 8px;color:#1db954;}p{margin:0;color:#9aa3b2;font-size:14px;}</style></head>
            <body><div class="box"><h2>${spCode ? '✓ Connected to Kyusic' : 'Spotify Sign-in Cancelled'}</h2>
            <p>${spCode ? 'You can close this tab and return to Kyusic.<br>تم الربط بنجاح — يمكنك إغلاق هذه الصفحة.' : 'Return to Kyusic to try again.'}</p></div>
            <script>setTimeout(() => { try { window.close(); } catch (_) {} }, 1400);</script></body></html>`);
          return;
        }

        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store'
        });
        if (latestHtmlMem) {
          res.end(latestHtmlMem);
          return;
        }
        const cachePath = getCachePath();
        const target = fs.existsSync(cachePath) ? cachePath : path.join(__dirname, 'index.html');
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
  await syncRemoteUI();
  const port = await startLocalServer();

  const winOpts = {
    width: 1180,
    height: 760,
    minWidth: 420,
    minHeight: 560,
    title: 'Kyusic',
    backgroundColor: desktopConfig.acrylicBlur ? '#00000000' : '#0f1115',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false
    }
  };
  if (desktopConfig.acrylicBlur && process.platform === 'win32') {
    winOpts.backgroundMaterial = 'acrylic';
  }
  mainWindow = new BrowserWindow(winOpts);

  mainWindow.setMenuBarVisibility(false);
  if (desktopConfig.acrylicBlur && process.platform === 'win32' && typeof mainWindow.setBackgroundMaterial === 'function') {
    try { mainWindow.setBackgroundMaterial('acrylic'); } catch (_) {}
  }
  if (desktopConfig.opacity < 1) {
    try { mainWindow.setOpacity(desktopConfig.opacity); } catch (_) {}
  }
  if (desktopConfig.alwaysOnTop) {
    try { mainWindow.setAlwaysOnTop(true); } catch (_) {}
  }
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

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
