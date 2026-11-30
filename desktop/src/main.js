const { app, BrowserWindow, Menu, dialog, net, protocol, screen, session, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { menuTemplate } = require('./menu');
const {
  APP_SCHEME,
  DESKTOP_PARTITION,
  START_URL,
  classifyShellPath,
  isAppNavigation,
} = require('./shell-path');
const { parseWindowState, sanitizeWindowState } = require('./window-state');

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

let mainWindow = null;

function distDir() {
  if (app.isPackaged) return path.join(process.resourcesPath, 'dist');
  return path.resolve(__dirname, '..', '..', 'dist');
}

function stateFile() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function loadState() {
  try {
    return parseWindowState(fs.readFileSync(stateFile(), 'utf8'));
  } catch {
    return null;
  }
}

function saveState(win) {
  if (!win || win.isDestroyed()) return;
  const bounds = win.getNormalBounds();
  const payload = {
    ...bounds,
    isMaximized: win.isMaximized(),
    isFullScreen: win.isFullScreen(),
  };
  try {
    fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
    fs.writeFileSync(stateFile(), JSON.stringify(payload));
  } catch (error) {
    console.warn('Fenêtre non mémorisée', error);
  }
}

function serveFile(file) {
  return net.fetch(pathToFileURL(file).href, { bypassCustomProtocolHandlers: true });
}

function handleRequest(request) {
  try {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Méthode refusée', { status: 405 });
    }
    let url;
    try {
      url = new URL(request.url);
    } catch {
      return new Response('Requête invalide', { status: 400 });
    }
    const dist = distDir();
    const classified = classifyShellPath(dist, url.pathname);
    if (classified.status !== 200) {
      return new Response('Introuvable', { status: classified.status });
    }
    let file = classified.file;
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      if (!classified.spa) return new Response('Introuvable', { status: 404 });
      file = path.join(dist, 'index.html');
    }
    const root = path.resolve(dist);
    const resolved = path.resolve(file);
    const relativePath = path.relative(root, resolved);
    if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
      return new Response('Interdit', { status: 403 });
    }
    if (!fs.existsSync(resolved)) return new Response('Export web absent', { status: 404 });
    return serveFile(resolved).catch((error) => {
      console.error('Lecture impossible', error);
      return new Response('Lecture impossible', { status: 500 });
    });
  } catch (error) {
    console.warn(error);
    return new Response('Lecture impossible', { status: 500 });
  }
}

function handoffExternal(url) {
  if (/^(https?:|mailto:|file:)/i.test(url)) {
    shell.openExternal(url).catch(() => {});
    return true;
  }
  return false;
}

function createWindow() {
  const dist = distDir();
  if (!fs.existsSync(path.join(dist, 'index.html'))) {
    dialog.showErrorBox(
      'Export web absent',
      'dist/index.html est introuvable. Depuis la racine du dépôt : npm run build:web',
    );
    app.quit();
    return;
  }
  const area = screen.getPrimaryDisplay().workArea;
  const state = sanitizeWindowState(loadState(), area);
  const win = new BrowserWindow({
    width: state.width,
    height: state.height,
    minWidth: state.minWidth,
    minHeight: state.minHeight,
    x: state.x,
    y: state.y,
    show: false,
    title: 'Bissabi CRM Pro',
    backgroundColor: '#F7F6F2',
    autoHideMenuBar: false,
    webPreferences: {
      partition: DESKTOP_PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      // Le bac à sable du renderer refuse localStorage sur un protocole privé,
      // ce qui ouvrirait un CRM vide. nodeIntegration reste faux.
      sandbox: false,
      webSecurity: true,
    },
  });
  mainWindow = win;
  const persist = () => saveState(win);
  win.on('resize', persist);
  win.on('move', persist);
  win.on('close', persist);
  win.once('ready-to-show', () => {
    if (state.isFullScreen) win.setFullScreen(true);
    else if (state.isMaximized) win.maximize();
    win.show();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url === 'about:blank' || url === '') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 900,
          height: 1100,
          title: 'Document — Bissabi CRM Pro',
          autoHideMenuBar: false,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false,
          },
        },
      };
    }
    handoffExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (isAppNavigation(url)) return;
    event.preventDefault();
    handoffExternal(url);
  });
  win.webContents.on('did-fail-load', (_event, code, description, url) => {
    console.error('Chargement impossible', code, description, url);
  });
  win.loadURL(START_URL).catch((error) => {
    console.error('Ouverture impossible', error);
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.whenReady().then(() => {
    app.setAboutPanelOptions({
      applicationName: 'Bissabi CRM Pro',
      applicationVersion: app.getVersion(),
      copyright: 'Bissabi Drinks - BA',
      website: 'https://www.bissabi.ch',
    });
    // La fenêtre utilise une partition dédiée : le handler doit y être enregistré,
    // pas seulement sur la session par défaut.
    session.fromPartition(DESKTOP_PARTITION).protocol.handle(APP_SCHEME, handleRequest);
    Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate()));
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
