// Desktop shell for Djsheer. The built web app is served from a fixed loopback address so its
// storage persists between launches and Spotify accepts it as a redirect URI.
const { app, BrowserWindow, Menu, dialog, ipcMain, session, shell } = require('electron');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const PORT = 43117;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const ROOT = path.join(__dirname, '..', 'dist');
// Requests from the app window carry this marker; the user's own browser doesn't.
const UA_MARK = 'DjsheerDesktop';
const IS_MAC = process.platform === 'darwin';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
};

/** @type {BrowserWindow | null} */
let win = null;
/** @type {BrowserWindow | null} */
let ytWin = null;
/** The stock Chrome user agent, without Electron's or the app's tokens, for YouTube's own pages. */
let chromeUA = '';

function signedInPage(ok) {
  const msg = ok ? 'Spotify is connected. You can close this tab and go back to Djsheer.' : 'Spotify sign-in didn’t finish. Go back to Djsheer to try again.';
  return `<!doctype html><meta charset="utf-8"><title>Djsheer</title>
<body style="margin:0;height:100vh;display:grid;place-items:center;background:#1b1722;color:#ede6f2;font:16px system-ui,sans-serif">
<p style="max-width:32ch;text-align:center;line-height:1.5">${msg}</p></body>`;
}

function serve() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || '/', ORIGIN);
      const fromApp = (req.headers['user-agent'] || '').includes(UA_MARK);

      // Spotify sends the browser back here after sign-in; hand the result to the app window.
      if (!fromApp && url.pathname === '/' && (url.searchParams.has('code') || url.searchParams.has('error'))) {
        res.writeHead(200, { 'Content-Type': TYPES['.html'] });
        res.end(signedInPage(url.searchParams.has('code')));
        if (win) {
          void win.loadURL(ORIGIN + url.pathname + url.search);
          if (win.isMinimized()) win.restore();
          win.focus();
        }
        return;
      }

      let rel;
      try {
        rel = decodeURIComponent(url.pathname);
      } catch {
        rel = '/';
      }
      let file = path.normalize(path.join(ROOT, rel));
      if (!file.startsWith(ROOT)) {
        res.writeHead(403);
        res.end();
        return;
      }
      fs.stat(file, (err, st) => {
        if (err || !st.isFile()) file = path.join(ROOT, 'index.html');
        res.writeHead(200, {
          'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
          'Cache-Control': 'no-cache',
        });
        fs.createReadStream(file)
          .on('error', () => res.end())
          .pipe(res);
      });
    });
    server.once('error', reject);
    server.listen(PORT, '127.0.0.1', () => resolve(server));
  });
}

function isHttp(url) {
  return /^https?:\/\//i.test(url);
}

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

const isYouTube = (url) => /(^|\.)youtube\.com$|^youtu\.be$/.test(hostOf(url));
// YouTube's window may also visit Google's sign-in and cookie-consent pages.
const isGoogle = (url) => isYouTube(url) || /(^|\.)google\.com$/.test(hostOf(url));

let ytPlaying = false;

/** Tell the app page whether the YouTube window is open and playing. */
function sendYtState() {
  const open = !!ytWin && !ytWin.isDestroyed();
  if (win && !win.isDestroyed()) win.webContents.send('yt:state', { open, playing: open && ytPlaying });
}

/** The few browser buttons the YouTube window needs, as menu items. */
function ytMenuItems() {
  const act = (fn) => () => {
    if (ytWin && !ytWin.isDestroyed()) fn(ytWin.webContents);
  };
  return [
    { label: '← Back', accelerator: IS_MAC ? 'Cmd+[' : 'Alt+Left', click: act((wc) => wc.navigationHistory.canGoBack() && wc.navigationHistory.goBack()) },
    { label: 'Forward →', accelerator: IS_MAC ? 'Cmd+]' : 'Alt+Right', click: act((wc) => wc.navigationHistory.canGoForward() && wc.navigationHistory.goForward()) },
    { label: 'Reload', accelerator: IS_MAC ? 'Cmd+R' : 'F5', click: act((wc) => wc.reload()) },
    { label: 'Open in your browser', accelerator: 'CmdOrCtrl+Shift+O', click: act((wc) => void shell.openExternal(wc.getURL())) },
  ];
}

/**
 * Windows gets no app menu. A Mac has one menu bar for every window, and copy, paste and quit
 * shortcuts only work when they're in it, so it carries those and the YouTube buttons.
 */
function setAppMenu() {
  if (!IS_MAC) return Menu.setApplicationMenu(null);
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { role: 'appMenu' },
      { role: 'editMenu' },
      { label: 'YouTube', submenu: ytMenuItems() },
      { label: 'Window', role: 'window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'togglefullscreen' }, { type: 'separator' }, { role: 'front' }] },
    ]),
  );
}

/** Spotify-only tracks play on YouTube's own site, in a window of Djsheer's. */
function openYouTube(url) {
  if (ytWin && !ytWin.isDestroyed()) {
    void ytWin.loadURL(url);
    if (ytWin.isMinimized()) ytWin.restore();
    ytWin.focus();
    return;
  }
  ytWin = new BrowserWindow({
    width: 1180,
    height: 800,
    minWidth: 480,
    minHeight: 360,
    backgroundColor: '#0f0f0f',
    title: 'YouTube',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  const wc = ytWin.webContents;
  if (chromeUA) wc.setUserAgent(chromeUA);
  // No browser chrome here, so the window gets the few browser buttons it needs. A video that
  // won't play in Djsheer (some are DRM-protected) can still be opened in the user's browser.
  // On a Mac they're in the menu bar instead: windows there have no menus of their own.
  if (!IS_MAC) ytWin.setMenu(Menu.buildFromTemplate(ytMenuItems()));
  wc.setWindowOpenHandler(({ url }) => {
    if (isYouTube(url)) void wc.loadURL(url);
    else if (isHttp(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => {
    if (isGoogle(url)) return;
    e.preventDefault();
    if (isHttp(url)) void shell.openExternal(url);
  });
  wc.on('media-started-playing', () => {
    ytPlaying = true;
    sendYtState();
  });
  wc.on('media-paused', () => {
    ytPlaying = false;
    sendYtState();
  });
  ytWin.on('closed', () => {
    ytWin = null;
    ytPlaying = false;
    sendYtState();
  });
  void ytWin.loadURL(url);
  sendYtState();
}

// Pause or resume the video on the page, the same as pressing its play button.
const VIDEO_PAUSE = `(() => { const v = document.querySelector('video'); if (v && !v.paused) { v.pause(); return true; } return false; })()`;
const VIDEO_PLAY = `(() => { const v = document.querySelector('video'); if (!v) return false; v.play(); return true; })()`;

function fromApp(e) {
  return !!win && e.sender === win.webContents;
}

ipcMain.handle('yt:open', (e, url) => {
  if (!fromApp(e) || typeof url !== 'string' || !isYouTube(url) || !/^https:\/\//i.test(url)) return false;
  openYouTube(url);
  return true;
});
ipcMain.handle('yt:pause', async (e) => {
  if (!fromApp(e) || !ytWin || ytWin.isDestroyed()) return false;
  return ytWin.webContents.executeJavaScript(VIDEO_PAUSE).catch(() => false);
});
ipcMain.handle('yt:resume', async (e) => {
  if (!fromApp(e) || !ytWin || ytWin.isDestroyed()) return false;
  return ytWin.webContents.executeJavaScript(VIDEO_PLAY, true).catch(() => false);
});

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 620,
    show: false,
    backgroundColor: '#1b1722',
    title: 'Djsheer',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      autoplayPolicy: 'no-user-gesture-required',
      backgroundThrottling: false,
    },
  });
  win.once('ready-to-show', () => {
    win.maximize();
    win.show();
  });
  win.on('closed', () => {
    win = null;
    if (ytWin && !ytWin.isDestroyed()) ytWin.close();
  });

  // YouTube links open in Djsheer's YouTube window; anything else (the Spotify dashboard,
  // say) goes to the user's browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isYouTube(url)) openYouTube(url);
    else if (isHttp(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  // The app never leaves its own origin. Spotify sign-in happens in the user's browser,
  // where they're already logged in; the redirect comes back through the local server.
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith(ORIGIN + '/')) return;
    e.preventDefault();
    if (isHttp(url)) void shell.openExternal(url);
  });

  void win.loadURL(ORIGIN + '/');
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  app.whenReady().then(async () => {
    setAppMenu();
    const baseUA = session.defaultSession.getUserAgent();
    chromeUA = baseUA.replace(/\s(Electron|djsheer|Djsheer)\/\S+/g, '');
    session.defaultSession.setUserAgent(`${baseUA} ${UA_MARK}`);
    try {
      await serve();
    } catch (err) {
      dialog.showErrorBox(
        'Djsheer can’t start',
        `Port ${PORT} on this computer is already in use, so Djsheer can’t open its local page. Close the program using it and try again.\n\n${err && err.message ? err.message : err}`,
      );
      app.quit();
      return;
    }
    createWindow();
  });

  app.on('window-all-closed', () => app.quit());
}
