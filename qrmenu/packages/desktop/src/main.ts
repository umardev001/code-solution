/**
 * IronicXsoft QR Menu Server: the Windows tray app of Version B (spec Section 9).
 *
 *  - runs the QR Menu server in its own Node.js process (runtime/qrmenu-node, bundled, so the
 *    native modules better-sqlite3 and sharp use their normal Node builds) and restarts it if it stops
 *  - lives in the tray: closing the window only hides it, the server keeps running
 *  - starts when Windows starts (hidden, straight to the tray)
 *  - one copy only: starting it again just shows the window
 *  - keeps the PC awake while it runs, warns when the WiFi is a "Public" network
 *    (Windows blocks the phones there) and when the firewall rule is missing
 *
 * Data: C:\ProgramData\IronicXsoft\QRMenu (data\, data\backups\, logs\), kept on update and uninstall.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  Menu,
  nativeImage,
  powerSaveBlocker,
  shell,
  Tray,
  type MenuItemConstructorOptions,
} from 'electron';

const APP_NAME = 'IronicXsoft QR Menu';
const FIREWALL_RULE = 'IronicXsoft QR Menu';
const isWin = process.platform === 'win32';
const startHidden = process.argv.includes('--hidden');

// ---------- folders ----------
const home = process.env.QRMENU_HOME
  ? process.env.QRMENU_HOME
  : isWin
    ? join(process.env.ProgramData || 'C:\\ProgramData', 'IronicXsoft', 'QRMenu')
    : join(app.getPath('appData'), 'IronicXsoft-QRMenu');
const dataDir = process.env.QRMENU_DATA_DIR || join(home, 'data');
const backupsDir = join(dataDir, 'backups');
const logsDir = join(home, 'logs');
const logFile = join(logsDir, 'server.log');
const appDir = app.getAppPath();
const res = (...p: string[]) => join(appDir, ...p);

// ---------- log (5 MB, one old copy) ----------
function log(line: string) {
  try {
    mkdirSync(logsDir, { recursive: true });
    if (existsSync(logFile) && statSync(logFile).size > 5 * 1024 * 1024) renameSync(logFile, logFile + '.1');
    appendFileSync(logFile, `${new Date().toISOString()} ${line.trimEnd()}\n`);
  } catch {
    /* logging must never stop the server */
  }
}

// ---------- state ----------
type Status = 'starting' | 'running' | 'error' | 'fatal';
const state = {
  status: 'starting' as Status,
  port: 0,
  ips: [] as string[],
  message: '',
  networkPublic: false,
  firewallMissing: false,
};
let server: ChildProcess | null = null;
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let restartTimer: NodeJS.Timeout | null = null;
let failures: number[] = [];
/** page of the web app to show once the server runs */
let pendingPath = '/';
/** the window shows the local status page (server starting or stopped), not the web app */
let onStatusPage = true;
let shownTrayHint = false;
/** processes we stopped on purpose (restart, quit): their exit is not a crash */
const stoppedOnPurpose = new WeakSet<ChildProcess>();

const baseUrl = (host = '127.0.0.1') => (state.port === 80 ? `http://${host}` : `http://${host}:${state.port}`);
const phoneUrl = () => (state.ips[0] ? baseUrl(state.ips[0]) : '');

// ---------- the server process ----------
function startServer() {
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = null;
  state.status = 'starting';
  state.message = '';
  refresh();
  log(`starting server (app ${app.getVersion()}, data ${dataDir})`);
  const node = res('runtime', isWin ? 'qrmenu-node.exe' : 'qrmenu-node');
  const child = spawn(node, [res('server', 'server.cjs')], {
    cwd: dataDir,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: {
      ...process.env,
      QRMENU_DATA_DIR: dataDir,
      QRMENU_WEB_DIR: res('web'),
      QRMENU_FONTS_DIR: res('fonts'),
      QRMENU_APP_VERSION: app.getVersion(),
      QRMENU_TEST_API: '0',
    },
  });
  child.on('error', (err) => log(`server process error: ${err.message}`));
  server = child;
  child.stdout?.on('data', (d: Buffer) => log(d.toString()));
  child.stderr?.on('data', (d: Buffer) => log('ERR ' + d.toString()));
  child.on('message', (m: { type?: string; port?: number; ips?: string[]; message?: string }) => {
    if (m.type === 'ready') {
      state.status = 'running';
      state.port = m.port ?? 0;
      state.ips = m.ips ?? [];
      failures = [];
      log(`server running on port ${state.port}, ${state.ips.join(', ') || 'no network'}`);
      refresh();
      // after a restart on the same port the open page reconnects by itself; otherwise load it
      if (onStatusPage || !win?.webContents.getURL().startsWith(baseUrl())) navigate(pendingPath);
      void checkWindowsNetwork();
    } else if (m.type === 'ips') {
      const before = state.ips.join();
      state.ips = m.ips ?? [];
      if (before !== state.ips.join()) {
        log(`network changed: ${state.ips.join(', ') || 'none'}`);
        refresh();
        void checkWindowsNetwork();
      }
    } else if (m.type === 'fatal' || m.type === 'error') {
      state.status = m.type;
      state.message = m.message ?? 'unknown error';
      log(`server ${m.type}: ${state.message}`);
      refresh();
    }
  });
  child.on('exit', (code: number | null) => {
    if (server === child) server = null;
    log(`server exited (code ${code})`);
    if (quitting || stoppedOnPurpose.has(child)) return;
    if (state.status === 'fatal') {
      showStatusPage();
      return;
    }
    state.status = 'error';
    if (!state.message) state.message = `The server stopped (code ${code}).`;
    // restart: quickly at first, then slower; after 5 tries in 2 minutes wait for the user
    const now = Date.now();
    failures = [...failures.filter((t) => now - t < 120_000), now];
    const delay = failures.length > 5 ? 0 : [1000, 2000, 5000, 10_000, 30_000][failures.length - 1];
    if (delay) {
      restartTimer = setTimeout(startServer, delay);
      state.message += ` Restarting in ${Math.round(delay / 1000)} s...`;
    }
    refresh();
    showStatusPage();
  });
}

function stopServer(): Promise<void> {
  const child = server;
  if (!child) return Promise.resolve();
  stoppedOnPurpose.add(child);
  server = null;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill();
      resolve();
    }, 8000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    if (child.connected) child.send({ type: 'stop' });
    else child.kill();
  });
}

async function restartServer() {
  failures = [];
  log('restart requested');
  await stopServer();
  startServer();
}

// ---------- window ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: APP_NAME,
    icon: res('icons', 'icon.png'),
    autoHideMenuBar: true,
    backgroundColor: '#f8fafc',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win.removeMenu();
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win?.hide();
    if (!shownTrayHint && tray && isWin) {
      shownTrayHint = true;
      tray.displayBalloon({
        iconType: 'info',
        title: APP_NAME,
        content: 'QR Menu is still running here, so phones can keep ordering. Right-click this icon to quit.',
      });
    }
  });
  // links to other sites open in the normal browser; our own pages stay in the app
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isOurs(url)) return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, icon: res('icons', 'icon.png') } };
    void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    // buttons on the status page (a file:// page without Node access)
    if (url.startsWith('qrmenu://')) {
      e.preventDefault();
      if (url.startsWith('qrmenu://retry')) void restartServer();
      if (url.startsWith('qrmenu://log')) void shell.openPath(logFile);
      if (url.startsWith('qrmenu://data')) void openFolder(home);
      return;
    }
    if (!isOurs(url) && !url.startsWith('file:')) {
      e.preventDefault();
      void shell.openExternal(url);
    }
  });
  win.webContents.on('page-title-updated', (e) => e.preventDefault());
  win.once('ready-to-show', () => {
    if (!startHidden) win?.show();
  });
  showStatusPage();
}

function isOurs(url: string) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || state.ips.includes(u.hostname));
  } catch {
    return false;
  }
}

function showStatusPage() {
  if (!win || state.status === 'running') return;
  onStatusPage = true;
  void win.loadFile(res('static', 'status.html'), {
    query: { status: state.status, message: state.message, log: logFile, version: app.getVersion() },
  });
}

/** Load a page of the web app (/, /admin, /cashier, /kitchen ...) once the server runs. */
function navigate(path: string) {
  pendingPath = path;
  if (!win) createWindow();
  if (state.status !== 'running') return showStatusPage();
  onStatusPage = false;
  void win!.loadURL(baseUrl() + path);
}

function showWindow() {
  if (!win) createWindow();
  if (win!.isMinimized()) win!.restore();
  win!.show();
  win!.focus();
}

function openPath(path: string) {
  navigate(path);
  showWindow();
}

// ---------- tray ----------
function refresh() {
  if (!tray) return;
  const statusLine =
    state.status === 'running'
      ? `● Running${state.networkPublic ? ': WiFi is set to Public!' : ''}`
      : state.status === 'starting'
        ? '○ Starting...'
        : `✕ Stopped: ${state.message.slice(0, 60)}`;
  tray.setToolTip(`${APP_NAME}\n${statusLine}${phoneUrl() ? `\n${phoneUrl()}` : ''}`);
  const items: MenuItemConstructorOptions[] = [
    { label: `${APP_NAME} ${app.getVersion()}`, enabled: false },
    { label: statusLine, enabled: false },
  ];
  if (state.status === 'running') {
    if (state.ips.length === 0) items.push({ label: 'Not connected to WiFi / LAN', enabled: false });
    for (const ip of state.ips.slice(0, 3)) {
      const url = baseUrl(ip);
      items.push({ label: `Address: ${url}   (click to copy)`, click: () => clipboard.writeText(url) });
    }
  }
  items.push(
    { type: 'separator' },
    { label: 'Show window', click: () => showWindow() },
    { label: 'Home', click: () => openPath('/') },
    { label: 'Admin', click: () => openPath('/admin') },
    { label: 'Cashier', click: () => openPath('/cashier') },
    { label: 'Kitchen', click: () => openPath('/kitchen') },
    { label: 'Open in browser', enabled: state.status === 'running', click: () => void shell.openExternal(baseUrl() + '/') },
    { type: 'separator' },
  );
  if (state.networkPublic) items.push({ label: 'Fix: make this WiFi a Private network...', click: () => void askMakePrivate() });
  if (state.firewallMissing) items.push({ label: 'Fix: add the firewall rule...', click: () => void askAddFirewall() });
  if (process.platform === 'win32' || process.platform === 'darwin') {
    items.push({
      label: 'Start when Windows starts',
      type: 'checkbox',
      checked: app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin,
      click: (item) => setAutoStart(item.checked),
    });
  }
  items.push(
    { label: 'Open backups folder', click: () => void openFolder(backupsDir) },
    { label: 'Open data folder', click: () => void openFolder(home) },
    { label: 'Open server log', click: () => void shell.openPath(logFile) },
    { label: 'Restart server', click: () => void restartServer() },
    { type: 'separator' },
    { label: 'Quit QR Menu...', click: () => void confirmQuit() },
  );
  tray.setContextMenu(Menu.buildFromTemplate(items));
}

async function openFolder(dir: string) {
  mkdirSync(dir, { recursive: true });
  await shell.openPath(dir);
}

function createTray() {
  const icon = nativeImage.createFromPath(res('icons', isWin ? 'tray.ico' : 'tray.png'));
  tray = new Tray(icon.isEmpty() ? nativeImage.createFromPath(res('icons', 'tray.png')) : icon);
  tray.on('click', () => showWindow());
  refresh();
}

async function confirmQuit() {
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    title: APP_NAME,
    message: 'Quit QR Menu?',
    detail: 'While it is closed, phones cannot order, and the kitchen, waiters and cashier cannot work.\n\nBand karne ke baad customer order nahi kar sakenge.',
    buttons: ['Keep running', 'Quit'],
    defaultId: 0,
    cancelId: 0,
  });
  if (response === 1) {
    quitting = true;
    app.quit();
  }
}

// ---------- start with Windows ----------
function setAutoStart(on: boolean) {
  app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] });
  log(`start with Windows: ${on ? 'on' : 'off'}`);
  refresh();
}

function firstRunDefaults() {
  const marker = join(app.getPath('userData'), 'first-run-done');
  if (existsSync(marker)) return;
  if (isWin || process.platform === 'darwin') setAutoStart(true); // spec: the server starts when Windows starts
  mkdirSync(app.getPath('userData'), { recursive: true });
  writeFileSync(marker, new Date().toISOString());
}

// ---------- Windows network checks ----------
function powershell(command: string): Promise<string> {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true, timeout: 15_000 }, (err, out) =>
      resolve(err ? '' : String(out)),
    );
  });
}

/** Run a command as administrator (Windows asks the user with the UAC prompt). */
function elevated(command: string): Promise<void> {
  const inner = command.replace(/'/g, "''");
  return powershell(`Start-Process powershell -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-Command','${inner}'`).then(() => undefined);
}

let warnedPublic = false;
async function checkWindowsNetwork() {
  if (!isWin) return;
  const categories = (await powershell('(Get-NetConnectionProfile | Select-Object -ExpandProperty NetworkCategory) -join ","')).trim();
  state.networkPublic = categories.split(',').includes('Public');
  const rule = await powershell(`(Get-NetFirewallRule -DisplayName '${FIREWALL_RULE}' -ErrorAction SilentlyContinue | Measure-Object).Count`);
  state.firewallMissing = rule.trim() === '0';
  refresh();
  if (state.networkPublic && !warnedPublic) {
    warnedPublic = true;
    await askMakePrivate();
  } else if (state.firewallMissing) {
    await askAddFirewall();
  }
}

async function askMakePrivate() {
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    title: APP_NAME,
    message: 'This WiFi is set to "Public" in Windows',
    detail:
      'Windows blocks phones on a Public network, so customers cannot open the menu.\n' +
      'Make it a Private network? (Windows will ask for permission.)\n\n' +
      'Windows is WiFi ko "Public" samajh raha hai. Phones menu nahi khol sakenge. Isay "Private" kar dein?',
    buttons: ['Make it Private', 'Not now'],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) return;
  await elevated('Get-NetConnectionProfile | Where-Object NetworkCategory -eq Public | Set-NetConnectionProfile -NetworkCategory Private');
  await checkWindowsNetwork();
}

async function askAddFirewall() {
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    title: APP_NAME,
    message: 'The firewall rule for QR Menu is missing',
    detail: 'Phones cannot reach this PC until it is added. Add it now? (Windows will ask for permission.)',
    buttons: ['Add rule', 'Not now'],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) return;
  const exe = process.execPath.replace(/'/g, '');
  await elevated(
    `New-NetFirewallRule -DisplayName '${FIREWALL_RULE}' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 80,8080 -Profile Private; ` +
      `New-NetFirewallRule -DisplayName '${FIREWALL_RULE}' -Direction Inbound -Action Allow -Program '${exe}' -Profile Private`,
  );
  await checkWindowsNetwork();
}

// ---------- app lifecycle ----------
// fully offline: no Chromium background downloads (component updates, field trials)
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-background-networking');
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setAppUserModelId('com.ironicxsoft.qrmenu');
  app.on('second-instance', () => showWindow());
  app.on('window-all-closed', () => {
    /* stay in the tray */
  });
  app.on('before-quit', (e) => {
    quitting = true;
    if (restartTimer) clearTimeout(restartTimer);
    if (!server) return;
    e.preventDefault();
    void stopServer().then(() => {
      server = null;
      app.quit();
    });
  });
  app.whenReady().then(() => {
    mkdirSync(dataDir, { recursive: true });
    log(`--- ${APP_NAME} ${app.getVersion()} starting${startHidden ? ' (hidden, Windows start)' : ''}`);
    powerSaveBlocker.start('prevent-app-suspension'); // the PC must not sleep while it serves orders
    firstRunDefaults();
    createTray();
    createWindow();
    startServer();
    // WiFi can change (new router, DHCP): ask the server for its addresses every 30 s
    setInterval(() => {
      if (server?.connected) server.send({ type: 'ips' });
    }, 30_000);
  });
}
