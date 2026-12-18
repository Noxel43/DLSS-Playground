'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const T = require('./engine/tools');
const { runJob } = require('./engine/pipeline');
const { PROFILES, QUALITY_MODES, OUTPUT_PRESETS } = require('./engine/profiles');

let win = null;
let currentJob = null; // { controller }

const MEDIA_FILTERS = [
  { name: 'Videos & images', extensions: ['mp4', 'mkv', 'mov', 'webm', 'avi', 'm4v', 'wmv', 'gif', 'ts', 'png', 'jpg', 'jpeg', 'webp', 'bmp', 'tif', 'tiff'] },
  { name: 'All files', extensions: ['*'] },
];

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#0b0d12',
    title: 'DLSS Playground',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  Menu.setApplicationMenu(null);
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // Open external links in the browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools();
  });
}

function defaultOutputDir() {
  try {
    return path.join(app.getPath('videos'), 'DLSS Playground');
  } catch (_) {
    return path.join(os.homedir(), 'Videos', 'DLSS Playground');
  }
}

const send = (channel, payload) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
};

ipcMain.handle('app:info', () => ({
  version: app.getVersion(),
  platform: process.platform,
  profiles: PROFILES,
  qualityModes: QUALITY_MODES,
  outputPresets: OUTPUT_PRESETS,
  engine: T.engineStatus(),
  defaultOutputDir: defaultOutputDir(),
}));

ipcMain.handle('dialog:openMedia', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: MEDIA_FILTERS });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('dialog:chooseDir', async (_e, current) => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: current || undefined });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('media:probe', async (_e, file) => {
  const info = await T.probe(file);
  return { ...info, url: pathToFileURL(file).href, name: path.basename(file), size: fs.statSync(file).size };
});

ipcMain.handle('file:url', (_e, file) => pathToFileURL(file).href);

ipcMain.handle('file:saveAs', async (_e, file) => {
  const ext = path.extname(file).slice(1);
  const r = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath('downloads'), path.basename(file)),
    filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
  });
  if (r.canceled || !r.filePath) return null;
  await fs.promises.copyFile(file, r.filePath);
  return r.filePath;
});

ipcMain.handle('file:showInFolder', (_e, file) => shell.showItemInFolder(file));
ipcMain.handle('file:open', (_e, p) => shell.openPath(p));
ipcMain.handle('link:open', (_e, url) => {
  if (/^https:\/\//.test(url)) shell.openExternal(url);
});

/**
 * Check the AI engine on a tiny image. realesrgan-ncnn-vulkan prints the Vulkan
 * devices it finds ("[0 NVIDIA GeForce RTX 4080]  queueC=..."), which also gives the GPU list.
 */
ipcMain.handle('engine:test', async () => {
  const st = T.engineStatus();
  if (!st.aiAvailable) return { ok: false, gpus: [], message: `AI engines not found in ${st.enginesDir}.` };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dlssp-gpu-'));
  try {
    const inp = path.join(dir, 'in.png');
    const out = path.join(dir, 'out.png');
    await T.run(T.ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=64x64', '-frames:v', '1', inp]);
    const r = await T.run(
      T.realesrganPath(),
      ['-i', inp, '-o', out, '-n', 'realesr-animevideov3', '-s', '2', '-m', T.realesrganModelsDir()],
      { allowFail: true }
    );
    const gpus = [];
    const seen = new Set();
    for (const m of r.stderr.matchAll(/^\[(\d+)\s+([^\]]+)\]/gm)) {
      if (!seen.has(m[1])) {
        seen.add(m[1]);
        gpus.push({ id: +m[1], name: m[2].trim() });
      }
    }
    const ok = r.code === 0 && fs.existsSync(out);
    const tail = r.stderr.trim().split(/\r?\n/).slice(-3).join(' ');
    return {
      ok,
      gpus,
      message: ok
        ? `AI engine working${gpus.length ? ' on ' + gpus.map((g) => g.name).join(', ') : ''}.`
        : `AI engine could not start (${tail || 'no Vulkan GPU found'}). Update your GPU driver or use the Classic engine.`,
    };
  } catch (e) {
    return { ok: false, gpus: [], message: e.message };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

ipcMain.handle('job:start', async (_e, opts) => {
  if (currentJob) throw new Error('A job is already running.');
  const controller = new AbortController();
  currentJob = { controller };
  try {
    const res = await runJob({ ...opts, outputDir: opts.outputDir || defaultOutputDir() }, (ev) => send('job:event', ev), controller.signal);
    return { ok: true, ...res };
  } catch (err) {
    if (err.name === 'AbortError') return { ok: false, cancelled: true };
    return { ok: false, error: err.message };
  } finally {
    currentJob = null;
  }
});

ipcMain.handle('job:cancel', () => {
  if (currentJob) currentJob.controller.abort();
  return true;
});

app.whenReady().then(createWindow);
app.on('window-all-closed', () => {
  if (currentJob) currentJob.controller.abort();
  app.quit();
});
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
