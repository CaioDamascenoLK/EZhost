// EZhost - processo principal do Electron.

const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const { SiteManager } = require('./sites');
const { Runtimes } = require('./runtimes');
const { EzMysqlLink } = require('./ezmysql');

let win;
let sites;
let runtimes;
let ezmysql;
let quitting = false;

function send(channel, data) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, data);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#0d1220',
    title: 'EZhost',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  // links externos abrem no navegador, nunca dentro do app
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

const api = {
  getState: async () => ({ sites: sites.list(), runtimes: runtimes.state(), platform: process.platform }),
  ezmysqlStatus: () => ezmysql.status(),
  pickAndAdd: async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Escolhe a pasta do site', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    return sites.add(r.filePaths[0]);
  },
  updateSite: (id, ch) => sites.update(id, ch),
  redetect: (id) => sites.redetect(id),
  removeSite: (id) => sites.remove(id),
  start: (id) => sites.start(id),
  stop: (id) => sites.stop(id),
  publish: (id) => sites.publish(id),
  unpublish: (id) => sites.unpublish(id),
  logs: (id) => sites.logs(id),
  connectDb: (id, db) => sites.connectDb(id, db),
  disconnectDb: (id) => sites.disconnectDb(id),
  dbSecrets: (id) => sites.dbSecrets(id),
  installPhp: () => runtimes.installPhp((p) => send('progress', p)),
  installCloudflared: () => runtimes.installCloudflared((p) => send('progress', p)),
  openUrl: (url) => {
    if (!/^https?:\/\//.test(url)) throw new Error('Link inválido.');
    return shell.openExternal(url);
  },
  openFolder: (id) => shell.openPath(sites.get(id).folder)
};

ipcMain.handle('ez', async (_e, method, args) => {
  const fn = api[method];
  if (!fn) return { ok: false, error: `Método desconhecido: ${method}` };
  try {
    return { ok: true, data: await fn(...(args || [])) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

app.whenReady().then(() => {
  const base = process.env.EZ_DATA_DIR || path.join(app.getPath('userData'), 'ezhost');
  runtimes = new Runtimes(path.join(base, 'bin'));
  ezmysql = new EzMysqlLink(process.env.EZMYSQL_DIR || path.join(app.getPath('appData'), 'EZmysql', 'ezmysql'));
  sites = new SiteManager({ dataDir: base, runtimes, ezmysql });
  sites.on('site', (s) => send('site', s));
  sites.on('log', (l) => send('log', l));
  createWindow();
  // liga os sites marcados pra ligar sozinhos
  for (const s of sites.sites) if (s.autoStart) sites.start(s.id).catch(() => {});
});

// desliga sites e túneis antes de fechar
app.on('before-quit', async (e) => {
  if (quitting || !sites) return;
  e.preventDefault();
  quitting = true;
  try {
    await sites.stopAll();
  } finally {
    app.quit();
  }
});

app.on('window-all-closed', () => app.quit());
