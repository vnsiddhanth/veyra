/**
 * Veyra for the desktop: the built website in its own window, served from inside the app. Nothing is
 * loaded from the internet to start or edit. The page gets no Node.js access and no extra powers; it
 * runs in the same sandbox as in a browser.
 */
import { app, BrowserWindow, dialog, Menu, protocol, session, shell } from 'electron';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSiteHeaders, respond } from './site-files.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SITE = join(HERE, 'site');
const ORIGIN = 'veyra://app';
const REPO = 'https://github.com/vnsiddhanth/veyra';

// A real, secure origin of its own: required for workers, WebCodecs, on-device storage and isolation.
// It must never change, because projects are stored under it.
protocol.registerSchemesAsPrivileged([
  { scheme: 'veyra', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true } },
]);

const isApp = (url) => url === ORIGIN || url.startsWith(`${ORIGIN}/`);
const openOutside = (url) => {
  if (/^(https:|mailto:)/i.test(url)) void shell.openExternal(url);
};

function createWindow(path = '/editor') {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 480,
    minHeight: 480,
    show: false,
    backgroundColor: '#0d0c0a',
    icon: join(HERE, 'build', 'icon.png'),
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // Exports keep full speed while the window is minimised or covered.
      backgroundThrottling: false,
    },
  });
  win.once('ready-to-show', () => win.show());
  void win.loadURL(ORIGIN + path);
  return win;
}

app.on('web-contents-created', (_e, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    if (isApp(url)) createWindow(url.slice(ORIGIN.length) || '/');
    else openOutside(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (e) => {
    if (isApp(e.url)) return;
    e.preventDefault();
    openOutside(e.url);
  });
  contents.on('will-attach-webview', (e) => e.preventDefault());
  // The page asks to stay open while changes are being saved. Browsers show a dialog; Electron would just refuse to close.
  contents.on('will-prevent-unload', (e) => {
    const choice = dialog.showMessageBoxSync(BrowserWindow.fromWebContents(contents), {
      type: 'question',
      buttons: ['Keep open', 'Close anyway'],
      defaultId: 0,
      cancelId: 0,
      message: 'Your latest changes are still being saved.',
      detail: 'If you close now, they may be lost.',
    });
    if (choice === 1) e.preventDefault();
  });
  contents.on('context-menu', (_ev, p) => {
    if (!p.isEditable && !p.selectionText) return;
    Menu.buildFromTemplate(p.isEditable ? [{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] : [{ role: 'copy' }]).popup();
  });
});

function buildMenu() {
  const go = (path) => () => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    if (win) void win.loadURL(ORIGIN + path);
    else createWindow(path);
  };
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
      {
        label: 'File',
        submenu: [
          { label: 'New Window', click: () => createWindow() },
          { label: 'Projects', click: go('/editor') },
          { label: 'All Tools', click: go('/tools') },
          { type: 'separator' },
          { role: process.platform === 'darwin' ? 'close' : 'quit' },
        ],
      },
      // On macOS the Edit menu is what makes Cmd+C/V work in text fields. Elsewhere the page handles its own
      // shortcuts, and menu accelerators would take Ctrl+Z away from the editor's undo.
      ...(process.platform === 'darwin' ? [{ label: 'Edit', submenu: [{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] }] : []),
      { label: 'View', submenu: [{ role: 'togglefullscreen' }, { role: 'toggleDevTools' }] },
      {
        label: 'Help',
        submenu: [
          { label: 'Guide', click: go('/guide') },
          { label: 'Report a Problem', click: go('/feedback') },
          { label: 'Check for Updates', click: () => openOutside(`${REPO}/releases/latest`) },
          { type: 'separator' },
          { label: `Version ${app.getVersion()}`, enabled: false },
        ],
      },
    ]),
  );
}

// Two copies would compete for the same project storage.
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) return void createWindow();
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.on('window-all-closed', () => process.platform !== 'darwin' && app.quit());
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());

  void app.whenReady().then(() => {
    const headers = parseSiteHeaders(readFileSync(join(SITE, '_headers'), 'utf8'));
    protocol.handle('veyra', (req) => {
      const url = new URL(req.url);
      return url.host === 'app' ? respond(SITE, headers, url.pathname) : new Response('Not found', { status: 404 });
    });

    // Only what the app uses: opening and saving files the user picks, keeping storage, copying a report.
    const allowed = new Set(['fileSystem', 'persistent-storage', 'clipboard-sanitized-write', 'fullscreen']);
    const ok = (permission, url) => allowed.has(permission) && isApp(url ?? '');
    session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(ok(permission, wc.getURL())));
    session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) => ok(permission, origin));

    // Chromium keeps pages out of system and app-data folders. Without this, choosing one would silently do nothing.
    session.defaultSession.on('file-system-access-restricted', async (_e, details, callback) => {
      const options = {
        type: 'info',
        buttons: ['Choose another folder', 'Cancel'],
        defaultId: 0,
        cancelId: 1,
        message: 'Veyra can’t use this folder.',
        detail: `${details.path}\n\nIt belongs to your system or to other apps. Choose another one, such as Videos or Documents.`,
      };
      const win = BrowserWindow.getFocusedWindow();
      const { response } = await (win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options));
      callback(response === 0 ? 'tryAgain' : 'deny');
    });

    buildMenu();
    createWindow();
  });
}
