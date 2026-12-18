'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const IS_WIN = process.platform === 'win32';
const EXE = IS_WIN ? '.exe' : '';

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff']);

/** Folder holding the AI engines (bundled into the installer by scripts/fetch-engines.js). */
function enginesDir() {
  if (process.env.DLSS_PLAYGROUND_ENGINES) return process.env.DLSS_PLAYGROUND_ENGINES;
  // Packaged Electron app: resources/engines
  if (process.resourcesPath) {
    const packaged = path.join(process.resourcesPath, 'engines');
    if (fs.existsSync(packaged)) return packaged;
  }
  return path.join(__dirname, '..', '..', 'engines');
}

function ffmpegPath() {
  if (process.env.DLSS_PLAYGROUND_FFMPEG) return process.env.DLSS_PLAYGROUND_FFMPEG;
  let p = null;
  try {
    p = require('ffmpeg-static');
  } catch (_) {
    /* fall through to PATH */
  }
  if (p) {
    // Binaries can't run from inside app.asar; electron-builder unpacks them next to it.
    p = p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
    if (fs.existsSync(p)) return p;
  }
  return 'ffmpeg' + EXE;
}

function realesrganPath() {
  return path.join(enginesDir(), 'realesrgan', 'realesrgan-ncnn-vulkan' + EXE);
}
function realesrganModelsDir() {
  return path.join(enginesDir(), 'realesrgan', 'models');
}
function rifePath() {
  return path.join(enginesDir(), 'rife', 'rife-ncnn-vulkan' + EXE);
}
function rifeModelDir(model) {
  return path.join(enginesDir(), 'rife', model);
}

function engineStatus() {
  const re = realesrganPath();
  const rife = rifePath();
  return {
    ffmpeg: ffmpegPath(),
    enginesDir: enginesDir(),
    realesrgan: fs.existsSync(re) ? re : null,
    rife: fs.existsSync(rife) ? rife : null,
    aiAvailable: fs.existsSync(re) && fs.existsSync(rife),
  };
}

/**
 * Spawn a process. Resolves with { code, stdout, stderr }; rejects on non-zero exit
 * (unless opts.allowFail). Honours an AbortSignal by killing the child.
 */
function run(cmd, args, opts = {}) {
  const { signal, onStderr, onStdout, cwd, allowFail = false } = opts;
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(abortError());
    const child = spawn(cmd, args, { cwd, windowsHide: true });
    let stdout = '';
    let stderr = '';
    const keep = (buf, chunk) => (buf + chunk).slice(-64 * 1024);
    child.stdout.on('data', (d) => {
      const s = d.toString();
      stdout = keep(stdout, s);
      if (onStdout) onStdout(s);
    });
    child.stderr.on('data', (d) => {
      const s = d.toString();
      stderr = keep(stderr, s);
      if (onStderr) onStderr(s);
    });
    const onAbort = () => {
      try {
        child.kill('SIGKILL');
      } catch (_) {
        /* already gone */
      }
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    child.on('error', (err) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      err.message = `Could not start ${path.basename(cmd)}: ${err.message}`;
      reject(err);
    });
    child.on('close', (code) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      if (signal && signal.aborted) return reject(abortError());
      if (code !== 0 && !allowFail) {
        const tail = stderr.trim().split(/\r?\n/).slice(-12).join('\n');
        const err = new Error(`${path.basename(cmd)} exited with code ${code}\n${tail}`);
        err.code = code;
        err.stderr = stderr;
        return reject(err);
      }
      resolve({ code, stdout, stderr });
    });
  });
}

function abortError() {
  const e = new Error('Cancelled');
  e.name = 'AbortError';
  return e;
}

/** Parse "30000/1001" or "29.97" into { num, den }. */
function parseRate(str) {
  if (!str) return null;
  if (str.includes('/')) {
    const [n, d] = str.split('/').map(Number);
    if (n > 0 && d > 0) return { num: n, den: d };
    return null;
  }
  const f = parseFloat(str);
  if (!(f > 0)) return null;
  // Snap common NTSC rates to their exact rationals.
  for (const base of [24, 30, 60, 120]) {
    if (Math.abs(f - (base * 1000) / 1001) < 0.01) return { num: base * 1000, den: 1001 };
  }
  if (Number.isInteger(f)) return { num: f, den: 1 };
  return { num: Math.round(f * 1000), den: 1000 };
}

function rateToString(r) {
  return r.den === 1 ? String(r.num) : `${r.num}/${r.den}`;
}
function rateToFloat(r) {
  return r.num / r.den;
}

/**
 * Probe a media file using `ffmpeg -i` (no ffprobe dependency).
 * Returns { kind: 'image'|'video', width, height, fps, fpsStr, duration, hasAudio }.
 */
async function probe(file) {
  if (!fs.existsSync(file)) throw new Error(`File not found: ${file}`);
  const { stderr } = await run(ffmpegPath(), ['-hide_banner', '-i', file], { allowFail: true });
  const vLine = stderr.split(/\r?\n/).find((l) => /Stream #.*Video:/.test(l));
  if (!vLine) throw new Error('No video or image stream found in this file.');
  // e.g. "Video: h264 (High), yuv420p(tv, bt709), 1920x1080 [SAR 1:1 DAR 16:9], 30 fps, ..."
  const dims = vLine.match(/,\s*(\d{2,6})x(\d{2,6})[\s,]/);
  if (!dims) throw new Error('Could not read the resolution of this file.');
  let width = parseInt(dims[1], 10);
  let height = parseInt(dims[2], 10);
  // Phone videos carry a rotation (display matrix); ffmpeg auto-rotates frames on decode.
  const rot = stderr.match(/rotation of (-?[\d.]+) degrees/) || stderr.match(/rotate\s*:\s*(-?\d+)/);
  if (rot && Math.abs(Math.round(parseFloat(rot[1]) / 90)) % 2 === 1) [width, height] = [height, width];
  const fpsMatch = vLine.match(/([\d.]+(?:k)?)\s*fps/) || vLine.match(/([\d.]+)\s*tbr/);
  const durMatch = stderr.match(/Duration:\s*(\d+):(\d+):([\d.]+)/);
  const duration = durMatch ? +durMatch[1] * 3600 + +durMatch[2] * 60 + parseFloat(durMatch[3]) : 0;
  const hasAudio = /Stream #.*Audio:/.test(stderr);
  const ext = path.extname(file).toLowerCase();
  const codec = (vLine.match(/Video:\s*([a-z0-9_]+)/i) || [])[1] || '';
  const imageCodec = /^(png|mjpeg|webp|bmp|tiff)$/i.test(codec);
  const videoExt = /^\.(gif|mp4|m4v|mkv|mov|webm|avi|wmv|flv|ts|mts)$/i.test(ext);
  const isImage = IMAGE_EXTS.has(ext) || (imageCodec && !videoExt && duration <= 0.05);

  let fps = null;
  if (!isImage && fpsMatch) {
    let v = fpsMatch[1];
    if (v.endsWith('k')) v = String(parseFloat(v) * 1000);
    fps = parseRate(v);
  }
  if (!isImage && !fps) fps = { num: 30, den: 1 };

  return {
    file,
    kind: isImage ? 'image' : 'video',
    width,
    height,
    fps: fps ? rateToFloat(fps) : null,
    fpsStr: fps ? rateToString(fps) : null,
    duration: isImage ? 0 : duration,
    hasAudio: !isImage && hasAudio,
    codec,
  };
}

/** Count files with an extension in a directory (used for progress polling). */
function countFiles(dir, ext = '.png') {
  try {
    return fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith(ext)).length;
  } catch (_) {
    return 0;
  }
}

module.exports = {
  IS_WIN,
  IMAGE_EXTS,
  enginesDir,
  ffmpegPath,
  realesrganPath,
  realesrganModelsDir,
  rifePath,
  rifeModelDir,
  engineStatus,
  run,
  abortError,
  parseRate,
  rateToString,
  rateToFloat,
  probe,
  countFiles,
};
