// The tc desktop app (UI-10): one window around tc's local page. Started by `tc app`.
import { app, BrowserWindow, Menu, session, shell } from 'electron';
import { isExternalLink, isOwnUrl } from './guard.mjs';

const url = process.argv.find((a) => a.startsWith('--tc-url='))?.slice('--tc-url='.length);
if (!url || !isOwnUrl(url, url)) {
  console.error('tc app: start it with `tc app`, which passes the local address');
  app.exit(2);
}

app.setName('tc');
// no menu: Ctrl+W, Ctrl+T, Ctrl+R and the rest reach the focused terminal
Menu.setApplicationMenu(null);

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, done) => done(permission === 'notifications'));
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    title: 'tc',
    backgroundColor: '#0f1115',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (isExternalLink(target)) void shell.openExternal(target);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, target) => {
    if (isOwnUrl(url, target)) return;
    e.preventDefault();
    if (isExternalLink(target)) void shell.openExternal(target);
  });
  void win.loadURL(url);
});

app.on('window-all-closed', () => app.quit());
