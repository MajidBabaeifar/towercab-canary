// The wf desktop app (UI-10): one window around wf's local page. Started by `wf app`.
import { app, BrowserWindow, Menu, session, shell } from 'electron';
import { isExternalLink, isOwnUrl } from './guard.mjs';

const url = process.argv.find((a) => a.startsWith('--wf-url='))?.slice('--wf-url='.length);
if (!url || !isOwnUrl(url, url)) {
  console.error('wf app: start it with `wf app`, which passes the local address');
  app.exit(2);
}

app.setName('wf');
// no menu: Ctrl+W, Ctrl+T, Ctrl+R and the rest reach the focused terminal
Menu.setApplicationMenu(null);

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, done) => done(permission === 'notifications'));
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    title: 'wf',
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
