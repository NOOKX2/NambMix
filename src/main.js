const { app, BrowserWindow, ipcMain, shell, systemPreferences, session, Menu, screen } = require('electron');
const { spawn, execFile, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// Audio must start without a click, and keep running while the window is hidden.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// Low-RAM tuning for 4 GB Windows machines (keeps visuals identical).
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=96 --optimize-for-size');
app.commandLine.appendSwitch('disable-http-cache');
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-features', 'AutofillServerCommunication,Translate,OptimizationHints,MediaRouter');

const MEDIA_PERMISSIONS = new Set(['media', 'audioCapture', 'speaker-selection']);
let win;

function createWindow() {
  win = new BrowserWindow({
    width: 880,
    height: 650,
    useContentSize: true,
    resizable: false,
    maximizable: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    title: 'NambMix Audio Enhancer',
    icon: app.isPackaged ? undefined : path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      spellcheck: false,
      v8CacheOptions: 'none',
    },
  });
  win.on('minimize', () => win?.webContents.send('win:visibility', false));
  win.on('hide', () => win?.webContents.send('win:visibility', false));
  win.on('restore', () => win?.webContents.send('win:visibility', true));
  win.on('show', () => win?.webContents.send('win:visibility', true));
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

// ---------------- System-audio tap helper (macOS & Windows) ----------------

const tap = { proc: null, wanted: false, restartTimer: null };

function tapBinary() {
  const name = process.platform === 'win32' ? 'nambmix-tap.exe' : 'nambmix-tap';
  const p = app.isPackaged
    ? path.join(process.resourcesPath, name)
    : path.join(__dirname, '..', 'build', 'native', name);
  return fs.existsSync(p) ? p : null;
}

function sendTap(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function startTap() {
  tap.wanted = true;
  if (tap.proc) return;
  const bin = tapBinary();
  if (!bin) {
    sendTap('tap:status', { event: 'error', message: 'ไม่พบตัวดักเสียง (nambmix-tap) ให้รัน build native ใหม่' });
    return;
  }
  // Exclude NambMix processes so our own playback is neither captured nor muted.
  // On Windows, PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE excludes the root PID and all children.
  const args = process.platform === 'win32'
    ? ['--exclude-pid', String(process.pid)]
    : app.getAppMetrics().map((m) => m.pid).flatMap((pid) => ['--exclude-pid', String(pid)]);
  const proc = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  tap.proc = proc;

  let remainder = Buffer.alloc(0);
  proc.stdout.on('data', (chunk) => {
    const buf = remainder.length ? Buffer.concat([remainder, chunk]) : chunk;
    const usable = buf.length - (buf.length % 8);
    remainder = buf.subarray(usable);
    if (usable > 0) sendTap('tap:data', new Uint8Array(buf.buffer, buf.byteOffset, usable).slice());
  });

  let errLine = '';
  proc.stderr.on('data', (d) => {
    errLine += d.toString();
    let idx;
    while ((idx = errLine.indexOf('\n')) >= 0) {
      const line = errLine.slice(0, idx).trim();
      errLine = errLine.slice(idx + 1);
      if (!line) continue;
      if (!app.isPackaged) console.log('[tap]', line);
      try {
        sendTap('tap:status', JSON.parse(line));
      } catch {
        // ignore non-JSON diagnostics
      }
    }
  });

  proc.on('exit', (code) => {
    tap.proc = null;
    sendTap('tap:status', { event: 'stopped', code });
    // Exit code 2 = default output device changed; respawn on the new device.
    if (tap.wanted && code === 2) {
      clearTimeout(tap.restartTimer);
      tap.restartTimer = setTimeout(startTap, 300);
    }
  });
}

function stopTap() {
  tap.wanted = false;
  clearTimeout(tap.restartTimer);
  if (tap.proc) {
    tap.proc.stdin.end();
    tap.proc.kill('SIGTERM');
    tap.proc = null;
  }
}

// ---------------- Windows: route system audio through VB-CABLE ----------------
// Windows cannot mute another app's audio with loopback capture, so we switch the
// default playback device to "CABLE Input" while NambMix runs, capture "CABLE Output",
// and send the processed audio to the real speakers. The original default is restored
// on quit, and on the next launch if the app crashed while routed.

const routing = { active: false, originalId: '', originalName: '' };

function routeStatePath() {
  return path.join(app.getPath('userData'), 'routing-state.json');
}

function runHelper(args) {
  return new Promise((resolve, reject) => {
    const bin = tapBinary();
    if (!bin) return reject(new Error('ไม่พบตัวช่วย nambmix-tap.exe ให้รัน build native ใหม่'));
    execFile(bin, args, { windowsHide: true, timeout: 8000 }, (err, stdout, stderr) => {
      if (err) {
        let msg = err.message;
        try {
          msg = JSON.parse(String(stderr).trim().split('\n').pop()).message || msg;
        } catch {
          // stderr was not JSON; keep the generic message
        }
        return reject(new Error(msg));
      }
      resolve(String(stdout));
    });
  });
}

function runHelperSync(args) {
  const bin = tapBinary();
  if (!bin) throw new Error('missing nambmix-tap.exe');
  return execFileSync(bin, args, { windowsHide: true, timeout: 8000, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
}

// Put the original default playback device back. Synchronous so it finishes before quit.
function restoreDefaultSync() {
  if (routing.originalId) {
    try {
      runHelperSync(['--set-default', routing.originalId]);
    } catch (err) {
      console.warn('[route] restore failed:', err.message);
    }
  }
  routing.active = false;
  try { fs.unlinkSync(routeStatePath()); } catch {}
}

async function winRouteStart() {
  if (routing.active) return { ok: true, originalName: routing.originalName };

  const list = JSON.parse(await runHelper(['--list-render']));
  const cable = list.find((d) => /CABLE Input/i.test(d.name));
  if (!cable) return { ok: false, reason: 'no-cable' };
  let original = list.find((d) => d.default);
  // Windows often makes CABLE the default right after the driver is installed.
  // Then the real speakers are the first non-virtual device.
  if (!original || original.id === cable.id) {
    original = list.find((d) => !/CABLE|VB-Audio|Voicemeeter/i.test(d.name));
  }
  if (!original) return { ok: false, reason: 'no-real-output' };

  // Save the original before changing anything, so a crash can always be undone.
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  fs.writeFileSync(routeStatePath(), JSON.stringify({ originalId: original.id, originalName: original.name }));
  routing.originalId = original.id;
  routing.originalName = original.name;

  try {
    await runHelper(['--set-default', cable.id]);
  } catch (err) {
    restoreDefaultSync();
    return { ok: false, reason: 'set-failed', message: err.message };
  }
  routing.active = true;
  return { ok: true, originalName: original.name };
}

async function winRouteStop() {
  if (routing.active) restoreDefaultSync();
  return { ok: true };
}

// If the app crashed or was killed while routed, the saved state tells us the original device.
function recoverRouting() {
  let st;
  try {
    st = JSON.parse(fs.readFileSync(routeStatePath(), 'utf8'));
  } catch {
    return; // no state file, nothing to recover
  }
  if (st && st.originalId) {
    routing.originalId = st.originalId;
    try {
      runHelperSync(['--set-default', st.originalId]);
    } catch (err) {
      console.warn('[route] crash recovery failed:', err.message);
    }
  }
  routing.originalId = '';
  try { fs.unlinkSync(routeStatePath()); } catch {}
}

// ---------------- Dev hot reload ----------------

function setupDevHotReload() {
  const watchers = [];
  let reloadTimer = null;
  let relaunchTimer = null;

  try {
    const rendererDir = path.join(__dirname, 'renderer');
    watchers.push(fs.watch(rendererDir, (_ev, filename) => {
      if (!filename || !/\.(html|css|js)$/i.test(filename)) return;
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        if (win && !win.isDestroyed()) {
          console.log('[hot-reload] reloading renderer:', filename);
          win.webContents.reloadIgnoringCache();
        }
      }, 150);
    }));

    watchers.push(fs.watch(__dirname, (_ev, filename) => {
      if (filename !== 'main.js' && filename !== 'preload.js') return;
      clearTimeout(relaunchTimer);
      relaunchTimer = setTimeout(() => {
        console.log('[hot-reload] relaunching app:', filename);
        stopTap();
        if (routing.active) restoreDefaultSync();
        app.relaunch();
        app.exit(0);
      }, 200);
    }));
  } catch (err) {
    console.warn('[hot-reload] watch failed:', err.message);
  }

  app.on('before-quit', () => {
    watchers.forEach((w) => { try { w.close(); } catch {} });
  });
}

// ---------------- App lifecycle ----------------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(MEDIA_PERMISSIONS.has(permission));
    });
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => MEDIA_PERMISSIONS.has(permission));

    if (process.platform === 'darwin') {
      Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
      try {
        await systemPreferences.askForMediaAccess('microphone');
      } catch {
        // The renderer shows a hint if input access is denied.
      }
    } else {
      Menu.setApplicationMenu(null);
    }

    if (process.platform === 'win32') recoverRouting();
    createWindow();
    if (!app.isPackaged) setupDevHotReload();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => {
  stopTap();
  if (routing.active) restoreDefaultSync();
});

let helpWin = null;
function openHelpWindow() {
  if (helpWin && !helpWin.isDestroyed()) {
    helpWin.show();
    helpWin.focus();
    return;
  }
  const opts = {
    width: 680,
    height: 760,
    minWidth: 460,
    minHeight: 420,
    title: 'NambMix — คู่มือการใช้งาน',
    backgroundColor: '#0b1628',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  };
  if (win && !win.isDestroyed()) {
    const [wx, wy] = win.getPosition();
    const [ww] = win.getSize();
    opts.x = wx + ww + 12;
    opts.y = wy;
  }
  helpWin = new BrowserWindow(opts);
  helpWin.setMenuBarVisibility(false);
  helpWin.loadFile(path.join(__dirname, 'renderer', 'help.html'));
  helpWin.on('closed', () => { helpWin = null; });
}

ipcMain.on('win:minimize', () => win?.minimize());
ipcMain.on('win:close', () => {
  if (helpWin && !helpWin.isDestroyed()) helpWin.close();
  win?.close();
});
ipcMain.on('win:open-help', openHelpWindow);
const MINI_SIZE = { width: 206, height: 114 };
const MENU_GAP = 8;
let miniMode = false;
let miniAnchor = null;

function restoreMiniBounds() {
  if (!win || win.isDestroyed() || !miniAnchor) return;
  win.setResizable(true);
  win.setPosition(miniAnchor.x, miniAnchor.y);
  win.setContentSize(MINI_SIZE.width, MINI_SIZE.height);
  win.setResizable(false);
}

ipcMain.on('win:set-mode', (_e, mode) => {
  if (!win) return;
  miniMode = mode === 'mini';
  const [w, h] = miniMode ? [MINI_SIZE.width, MINI_SIZE.height] : [880, 650];
  win.setResizable(true);
  win.setContentSize(w, h);
  win.setResizable(false);
  if (miniMode) {
    const [x, y] = win.getPosition();
    miniAnchor = { x, y };
  } else {
    miniAnchor = null;
  }
});

ipcMain.handle('win:mini-menu', (_e, open, size) => {
  if (!win || win.isDestroyed() || !miniMode) return null;
  if (!open) {
    restoreMiniBounds();
    return null;
  }
  const current = win.getContentBounds();
  if (current.width <= MINI_SIZE.width + 2) miniAnchor = { x: current.x, y: current.y };
  if (!miniAnchor) miniAnchor = { x: current.x, y: current.y };

  const menuW = Math.max(220, Math.min(340, Math.round(size?.width || 240)));
  const menuH = Math.max(MINI_SIZE.height, Math.min(400, Math.round(size?.height || MINI_SIZE.height)));
  const area = screen.getDisplayMatching({
    x: miniAnchor.x, y: miniAnchor.y, width: MINI_SIZE.width, height: MINI_SIZE.height,
  }).workArea;
  const width = MINI_SIZE.width + MENU_GAP + menuW;
  const height = Math.max(MINI_SIZE.height, menuH + 8);
  const spaceRight = area.x + area.width - (miniAnchor.x + MINI_SIZE.width);
  const side = spaceRight >= menuW + MENU_GAP + 4 ? 'right' : 'left';
  let x = side === 'right' ? miniAnchor.x : miniAnchor.x - (menuW + MENU_GAP);
  let y = miniAnchor.y;
  if (x < area.x) x = area.x;
  if (x + width > area.x + area.width) x = area.x + area.width - width;
  if (y + height > area.y + area.height) y = Math.max(area.y, area.y + area.height - height);

  win.setResizable(true);
  win.setPosition(Math.round(x), Math.round(y));
  win.setContentSize(width, height);
  win.setResizable(false);
  return { side, width, height };
});
ipcMain.handle('open-external', (_e, url) => {
  if (typeof url === 'string' && url.startsWith('https://')) return shell.openExternal(url);
  return undefined;
});
ipcMain.handle('tap:available', () => process.platform === 'darwin' && !!tapBinary());
ipcMain.on('tap:start', startTap);
ipcMain.on('tap:stop', stopTap);
ipcMain.handle('win:route-available', () => process.platform === 'win32' && !!tapBinary());
ipcMain.handle('win:route-start', () => (process.platform === 'win32' ? winRouteStart() : { ok: false, reason: 'unsupported' }));
ipcMain.handle('win:route-stop', () => winRouteStop());
