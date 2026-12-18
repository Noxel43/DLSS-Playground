'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const T = require('./tools');
const { getProfile, getQuality, OUTPUT_PRESETS } = require('./profiles');

const DEFAULTS = {
  engine: 'ai', // 'ai' (Real-ESRGAN + RIFE, Vulkan GPU) | 'classic' (FFmpeg only, any PC)
  profile: 'dlss4',
  quality: 'performance',
  output: 'source',
  frameGen: 1, // 1 = off, 2..6 = generated-frame multiplier
  fgMode: 'boost', // 'boost': first pass multiplies fps | 'roundtrip': every pass drops + regenerates frames
  neuralStrength: 60, // DLSS 5 only, 0..100
  tta: null, // null = profile default
  passes: 1,
  exportMode: 'final', // 'final' | 'all' | 'custom'
  exportPasses: [],
  sideBySide: false,
  encoder: 'h264', // 'h264' | 'h265' | 'h264_nvenc' | 'hevc_nvenc'
  crf: 16,
  trimStart: 0,
  trimDuration: 0, // 0 = whole clip
  gpu: 'auto',
  chunkFrames: 120,
  outputDir: null,
  keepTemp: false,
};

const even = (n) => Math.max(2, Math.round(n / 2) * 2);

/** Parse "1,3,5-7" into a sorted list of pass numbers within 1..max. */
function parsePassList(input, max) {
  const out = new Set();
  const parts = Array.isArray(input) ? input.map(String) : String(input || '').split(/[,\s]+/);
  for (const part of parts) {
    if (!part) continue;
    const m = part.match(/^(\d+)\s*-\s*(\d+)$/);
    if (m) {
      for (let i = +m[1]; i <= +m[2]; i++) if (i >= 1 && i <= max) out.add(i);
    } else if (/^\d+$/.test(part)) {
      const n = +part;
      if (n >= 1 && n <= max) out.add(n);
    }
  }
  return [...out].sort((a, b) => a - b);
}

function resolveExports(opts) {
  const n = opts.passes;
  if (opts.exportMode === 'all') return Array.from({ length: n }, (_, i) => i + 1);
  if (opts.exportMode === 'custom') {
    const list = parsePassList(opts.exportPasses, n);
    return list.length ? list : [n];
  }
  return [n];
}

/** DLSS 5-style "neural rendering": relight (soft bloom), tone, vibrance and material sharpening. */
function neuralFilter(strength) {
  const s = Math.max(0, Math.min(1, strength / 100));
  if (s <= 0) return null;
  const f = (x) => x.toFixed(3);
  return [
    'format=gbrp,split[nrA][nrB]',
    `[nrB]gblur=sigma=${f(6 + 12 * s)},eq=brightness=-0.04:contrast=1.1[nrG]`,
    `[nrA][nrG]blend=all_mode=screen:all_opacity=${f(0.28 * s)},` +
      `eq=contrast=${f(1 + 0.12 * s)}:saturation=${f(1 + 0.14 * s)}:gamma=${f(1 - 0.05 * s)},` +
      `vibrance=intensity=${f(0.3 * s)},cas=strength=${f(0.25 + 0.5 * s)}`,
  ].join(';');
}

function videoEncoderArgs(encoder, crf) {
  switch (encoder) {
    case 'h265':
      return ['-c:v', 'libx265', '-preset', 'medium', '-crf', String(crf + 2), '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p'];
    case 'h264_nvenc':
      return ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', String(crf + 3), '-b:v', '0', '-pix_fmt', 'yuv420p'];
    case 'hevc_nvenc':
      return ['-c:v', 'hevc_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', String(crf + 4), '-b:v', '0', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p'];
    default:
      return ['-c:v', 'libx264', '-preset', 'medium', '-crf', String(crf), '-pix_fmt', 'yuv420p'];
  }
}

const rateMul = (r, m) => simplify({ num: r.num * m, den: r.den });
const rateDiv = (r, m) => simplify({ num: r.num, den: r.den * m });
function simplify(r) {
  const g = (a, b) => (b ? g(b, a % b) : a);
  const d = g(r.num, r.den);
  return { num: r.num / d, den: r.den / d };
}

function rmrf(p) {
  try {
    fs.rmSync(p, { recursive: true, force: true });
  } catch (_) {
    /* ignore */
  }
}

function listPngs(dir) {
  return fs
    .readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith('.png'))
    .sort();
}

const frameName = (i) => String(i).padStart(8, '0') + '.png';

class Job {
  constructor(options, emit, signal) {
    this.o = { ...DEFAULTS, ...options };
    this.emit = emit || (() => {});
    this.signal = signal;
    this.ff = T.ffmpegPath();
    this.encoder = this.o.encoder;
  }

  log(msg, level = 'info') {
    this.emit({ type: 'log', level, message: msg });
  }

  checkAbort() {
    if (this.signal && this.signal.aborted) throw T.abortError();
  }

  progress(passFraction, step) {
    const overall = Math.min(1, (this.passIndex - 1 + Math.max(0, Math.min(1, passFraction))) / this.o.passes);
    this.emit({ type: 'progress', overall, pass: this.passIndex, passes: this.o.passes, step, passFraction });
  }

  ffmpeg(args, { expectFrames = 0, onFrac, allowFail } = {}) {
    const full = ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', '-progress', 'pipe:1', ...args];
    let buf = '';
    return T.run(this.ff, full, {
      signal: this.signal,
      allowFail,
      onStdout: (s) => {
        if (!onFrac || !expectFrames) return;
        buf += s;
        const matches = buf.match(/frame=(\d+)/g);
        if (matches) {
          const frame = parseInt(matches[matches.length - 1].slice(6), 10);
          onFrac(Math.min(1, frame / expectFrames));
          buf = buf.slice(-200);
        }
      },
    });
  }

  /** Run an ffmpeg encode; if an NVENC encoder fails (no NVIDIA GPU), fall back to x264/x265. */
  async encode(buildArgs, extra) {
    try {
      return await this.ffmpeg(buildArgs(videoEncoderArgs(this.encoder, this.o.crf)), extra);
    } catch (err) {
      if (err.name === 'AbortError' || !/nvenc/.test(this.encoder)) throw err;
      const fallback = this.encoder === 'hevc_nvenc' ? 'h265' : 'h264';
      this.log(`NVENC encoder unavailable (${err.message.split('\n')[1] || 'error'}); falling back to ${fallback}.`, 'warn');
      this.encoder = fallback;
      return this.ffmpeg(buildArgs(videoEncoderArgs(this.encoder, this.o.crf)), extra);
    }
  }

  /** Poll a directory's PNG count while a long-running tool works. */
  async watchDir(dir, expected, onFrac, promise) {
    const timer = setInterval(() => {
      if (expected > 0) onFrac(Math.min(1, T.countFiles(dir) / expected));
    }, 400);
    try {
      return await promise;
    } finally {
      clearInterval(timer);
    }
  }

  gpuArgs() {
    return this.o.gpu !== 'auto' && this.o.gpu !== '' && this.o.gpu != null ? ['-g', String(this.o.gpu)] : [];
  }

  async superResolve(inDir, outDir, srScale, onFrac) {
    const expected = T.countFiles(inDir);
    fs.mkdirSync(outDir, { recursive: true });
    const args = [
      '-i', inDir,
      '-o', outDir,
      '-n', this.profile.sr.aiModel,
      '-s', String(srScale),
      '-m', T.realesrganModelsDir(),
      '-f', 'png',
      ...this.gpuArgs(),
    ];
    if (this.tta) args.push('-x');
    const p = T.run(T.realesrganPath(), args, { signal: this.signal });
    await this.watchDir(outDir, expected, onFrac, p);
    const got = T.countFiles(outDir);
    if (got < expected) {
      throw new Error(
        `Real-ESRGAN produced ${got}/${expected} frames. Your GPU may not support Vulkan, or ran out of VRAM. ` +
          'Try the Classic engine, a lower output resolution, or turn off Max quality (TTA).'
      );
    }
  }

  async frameGenerate(inDir, outDir, targetCount, onFrac) {
    fs.mkdirSync(outDir, { recursive: true });
    const files = listPngs(inDir);
    if (files.length < 2) {
      // RIFE needs at least two frames: just hold the single frame.
      for (let i = 1; i <= targetCount; i++) fs.copyFileSync(path.join(inDir, files[0]), path.join(outDir, frameName(i)));
      return;
    }
    const args = [
      '-i', inDir,
      '-o', outDir,
      '-m', T.rifeModelDir(this.profile.fg.aiModel),
      '-n', String(targetCount),
      '-f', '%08d.png',
      ...this.gpuArgs(),
    ];
    const p = T.run(T.rifePath(), args, { signal: this.signal });
    await this.watchDir(outDir, targetCount, onFrac, p);
    const got = T.countFiles(outDir);
    if (got < targetCount) {
      throw new Error(`RIFE frame generation produced ${got}/${targetCount} frames. Try the Classic engine or a lower resolution.`);
    }
  }

  plan() {
    const o = this.o;
    this.profile = getProfile(o.profile);
    this.quality = getQuality(o.quality);
    this.tta = o.tta == null ? this.profile.sr.tta : !!o.tta;
    o.passes = Math.max(1, Math.min(500, parseInt(o.passes, 10) || 1));
    o.frameGen = Math.max(1, Math.min(this.profile.fg.max, parseInt(o.frameGen, 10) || 1));
    o.crf = Math.max(0, Math.min(40, parseInt(o.crf, 10) || 16));

    const src = this.src;
    const preset = OUTPUT_PRESETS[o.output] || OUTPUT_PRESETS.source;
    let outH = preset.height || src.height;
    let outW = (src.width * outH) / src.height;
    if (src.kind === 'video') {
      outW = even(outW);
      outH = even(outH);
    } else {
      outW = Math.max(1, Math.round(outW));
    }
    const scale = this.quality.scale;
    const renderW = Math.max(16, even(outW * scale));
    const renderH = Math.max(16, even(outH * scale));

    const ratio = Math.max(outW / renderW, outH / renderH);
    const scales = this.profile.sr.aiScales;
    const srScale = scales.find((s) => s >= ratio - 0.01 && s >= 2) || scales[scales.length - 1];

    this.dims = { outW, outH, renderW, renderH, srScale };
    this.exports = resolveExports(o);

    if (o.engine === 'ai') {
      const st = T.engineStatus();
      if (!st.aiAvailable) {
        throw new Error(
          `AI engines not found in ${st.enginesDir}. Run "npm run fetch-engines" (dev) or reinstall, or switch to the Classic engine.`
        );
      }
    }
  }

  async run() {
    const o = this.o;
    this.src = await T.probe(o.input);
    this.plan();

    const base = path.basename(o.input, path.extname(o.input)).replace(/[^\w.-]+/g, '_').slice(0, 60);
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const outRoot = o.outputDir || path.join(os.homedir(), 'Videos', 'DLSS Playground');
    this.runDir = path.join(outRoot, `${base}_${this.profile.id}_${stamp}`);
    fs.mkdirSync(this.runDir, { recursive: true });
    this.tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dlss-playground-'));

    const isVideo = this.src.kind === 'video';
    const tag = [
      this.profile.label.replace(/\s+/g, ''),
      this.quality.label.replace(/\s+/g, ''),
      isVideo && o.frameGen > 1 ? `FG${o.frameGen}x` : null,
      this.profile.neural ? `NR${o.neuralStrength}` : null,
      o.engine === 'classic' ? 'classic' : null,
    ]
      .filter(Boolean)
      .join('_');

    const { outW, outH, renderW, renderH, srScale } = this.dims;
    this.log(
      `${this.src.kind === 'video' ? 'Video' : 'Image'} ${this.src.width}x${this.src.height}` +
        (isVideo ? ` @ ${this.src.fps.toFixed(3)} fps, ${this.src.duration.toFixed(2)}s` : '') +
        ` -> ${this.profile.label} ${this.quality.label}: render ${renderW}x${renderH}, output ${outW}x${outH}` +
        (o.engine === 'ai' ? `, AI x${srScale} (${this.profile.sr.aiModel}${this.tta ? ', TTA' : ''})` : ', Classic engine')
    );
    this.log(`Passes: ${o.passes}. Exporting pass ${this.exports.join(', ')} to ${this.runDir}`);

    this.emit({
      type: 'start',
      runDir: this.runDir,
      source: this.src,
      dims: this.dims,
      exports: this.exports,
      passes: o.passes,
    });

    const results = [];
    let current = o.input;
    let rate = isVideo ? T.parseRate(this.src.fpsStr) : null;
    let prevTmp = null;

    try {
      for (let i = 1; i <= o.passes; i++) {
        this.checkAbort();
        this.passIndex = i;
        const passDir = path.join(this.tmpRoot, `pass${i}`);
        fs.mkdirSync(passDir, { recursive: true });
        const ext = isVideo ? '.mp4' : '.png';
        const passOut = path.join(passDir, `out${ext}`);
        const t0 = Date.now();

        let info;
        if (isVideo) info = await this.videoPass(current, passOut, passDir, rate, i === 1);
        else info = await this.imagePass(current, passOut, passDir);

        if (isVideo) rate = info.outRate;
        this.log(`Pass ${i}/${o.passes} done in ${((Date.now() - t0) / 1000).toFixed(1)}s` + (isVideo ? ` (${T.rateToFloat(rate).toFixed(2)} fps)` : ''));

        if (this.exports.includes(i)) {
          const name = `${base}_${tag}_pass${String(i).padStart(3, '0')}${ext}`;
          const dest = path.join(this.runDir, name);
          fs.copyFileSync(passOut, dest);
          const item = {
            pass: i,
            file: dest,
            kind: this.src.kind,
            width: outW,
            height: outH,
            fps: isVideo ? T.rateToFloat(rate) : null,
          };
          if (o.sideBySide) {
            this.progress(0.99, 'Building side-by-side comparison');
            item.sideBySide = await this.sideBySide(dest, rate);
          }
          results.push(item);
          this.emit({ type: 'export', item });
          this.log(`Exported ${name}`);
        }

        // Drop the previous pass's temp output; this pass becomes the next input.
        if (prevTmp && !o.keepTemp) rmrf(prevTmp);
        prevTmp = passDir;
        current = passOut;
        this.progress(1, `Pass ${i} complete`);
      }
    } finally {
      if (!o.keepTemp) rmrf(this.tmpRoot);
    }

    const summary = { runDir: this.runDir, exports: results };
    this.emit({ type: 'done', ...summary });
    return summary;
  }

  /** One DLSS pass over an image: drop to render res, reconstruct to output res, optional neural pass. */
  async imagePass(input, output, dir) {
    const { outW, outH, renderW, renderH, srScale } = this.dims;
    const neural = this.profile.neural ? neuralFilter(this.o.neuralStrength) : null;

    if (this.o.engine === 'classic') {
      this.progress(0.1, 'Upscaling (classic)');
      const sr = this.profile.sr;
      const vf = [
        `scale=${renderW}:${renderH}:flags=area`,
        `scale=${outW}:${outH}:flags=${sr.classicFlags}`,
        `cas=strength=${sr.classicSharpen}`,
        neural,
      ]
        .filter(Boolean)
        .join(',');
      await this.ffmpeg(['-i', input, '-vf', vf, '-frames:v', '1', output]);
      return {};
    }

    const renderDir = path.join(dir, 'render');
    const srDir = path.join(dir, 'sr');
    fs.mkdirSync(renderDir, { recursive: true });
    this.progress(0.05, 'Rendering at internal resolution');
    await this.ffmpeg(['-i', input, '-vf', `scale=${renderW}:${renderH}:flags=area`, '-frames:v', '1', path.join(renderDir, frameName(1))]);
    this.progress(0.15, 'Super Resolution (AI)');
    await this.superResolve(renderDir, srDir, srScale, (f) => this.progress(0.15 + 0.7 * f, 'Super Resolution (AI)'));
    this.progress(0.9, this.profile.neural ? 'Neural rendering' : 'Finalising');
    const vf = [`scale=${outW}:${outH}:flags=lanczos`, neural].filter(Boolean).join(',');
    await this.ffmpeg(['-i', path.join(srDir, frameName(1)), '-vf', vf, '-frames:v', '1', output]);
    return {};
  }

  /** One DLSS pass over a video. Returns { outRate }. */
  async videoPass(input, output, dir, inRate, isFirst) {
    const o = this.o;
    const M = o.frameGen;
    let baseRate = inRate;
    let outRate = inRate;
    if (M > 1) {
      if (o.fgMode === 'boost' && isFirst) {
        outRate = rateMul(inRate, M);
      } else {
        baseRate = rateDiv(inRate, M);
      }
    }

    const trim = [];
    if (isFirst) {
      if (o.trimStart > 0) trim.push('-ss', String(o.trimStart));
      if (o.trimDuration > 0) trim.push('-t', String(o.trimDuration));
    }
    let duration = this.src.duration;
    if (isFirst) {
      duration = Math.max(0, duration - (o.trimStart || 0));
      if (o.trimDuration > 0) duration = Math.min(duration, o.trimDuration);
    } else if (this.passDuration) {
      duration = this.passDuration;
    }
    this.passDuration = duration;
    const baseFrames = Math.max(1, Math.round(duration * T.rateToFloat(baseRate)));
    const outFrames = baseFrames * M;
    const neural = this.profile.neural ? neuralFilter(o.neuralStrength) : null;
    const { outW, outH, renderW, renderH, srScale } = this.dims;

    if (o.engine === 'classic') {
      const sr = this.profile.sr;
      const vf = [
        `fps=${T.rateToString(baseRate)}`,
        `scale=${renderW}:${renderH}:flags=area`,
        `scale=${outW}:${outH}:flags=${sr.classicFlags}`,
        `cas=strength=${sr.classicSharpen}`,
        M > 1
          ? `minterpolate=fps=${T.rateToString(outRate)}:mi_mode=${this.profile.fg.classicMode}:mc_mode=aobmc:me_mode=bidir:vsbmc=1`
          : null,
        neural,
        'format=yuv420p',
      ]
        .filter(Boolean)
        .join(',');
      const step = M > 1 ? 'Upscaling + frame generation (classic)' : 'Upscaling (classic)';
      this.progress(0, step);
      await this.encode(
        (enc) => [...trim, '-i', input, '-map', '0:v:0', '-map', '0:a?', '-vf', vf, ...enc, '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', output],
        { expectFrames: outFrames, onFrac: (f) => this.progress(f, step) }
      );
      return { outRate };
    }

    // ---- AI engine: extract render-res frames, then SR -> FG -> encode in chunks to bound disk use.
    const renderDir = path.join(dir, 'render');
    fs.mkdirSync(renderDir, { recursive: true });
    const W = { extract: 0.08, chunks: 0.88, mux: 0.04 };
    this.progress(0, 'Rendering frames at internal resolution');
    await this.ffmpeg(
      [
        ...trim,
        '-i', input,
        '-map', '0:v:0',
        '-vf', `fps=${T.rateToString(baseRate)},scale=${renderW}:${renderH}:flags=area`,
        '-compression_level', '1',
        path.join(renderDir, '%08d.png'),
      ],
      { expectFrames: baseFrames, onFrac: (f) => this.progress(W.extract * f, 'Rendering frames at internal resolution') }
    );
    const frames = listPngs(renderDir);
    if (!frames.length) throw new Error('No frames were decoded from the input video.');
    this.log(`Pass ${this.passIndex}: ${frames.length} rendered frames -> ${frames.length * M} output frames`);

    const C = Math.max(8, parseInt(o.chunkFrames, 10) || 120);
    const segments = [];
    const chunkCount = Math.ceil(frames.length / C);
    for (let c = 0; c < chunkCount; c++) {
      this.checkAbort();
      const start = c * C;
      const end = Math.min(start + C, frames.length); // exclusive
      const len = end - start;
      const lookahead = M > 1 && end < frames.length; // one extra frame so generated frames cross the chunk seam
      const chunkBase = W.extract + (W.chunks * c) / chunkCount;
      const chunkSpan = W.chunks / chunkCount;
      const label = chunkCount > 1 ? ` [chunk ${c + 1}/${chunkCount}]` : '';
      const sub = (a, b, f) => chunkBase + chunkSpan * (a + (b - a) * f);
      const split = M > 1 ? [0, 0.6, 0.88, 1] : [0, 0.85, 0.85, 1];

      const inDir = path.join(dir, `c${c}_in`);
      const srDir = path.join(dir, `c${c}_sr`);
      const fgDir = path.join(dir, `c${c}_fg`);
      fs.mkdirSync(inDir, { recursive: true });
      const take = lookahead ? len + 1 : len;
      for (let k = 0; k < take; k++) {
        const srcFile = path.join(renderDir, frames[start + k]);
        const dst = path.join(inDir, frameName(k + 1));
        if (k === len) fs.copyFileSync(srcFile, dst); // lookahead frame is reused by next chunk
        else fs.renameSync(srcFile, dst);
      }

      await this.superResolve(inDir, srDir, srScale, (f) => this.progress(sub(split[0], split[1], f), `Super Resolution (AI)${label}`));
      rmrf(inDir);

      let finalDir = srDir;
      if (M > 1) {
        await this.frameGenerate(srDir, fgDir, take * M, (f) => this.progress(sub(split[1], split[2], f), `Frame Generation ${M}x (AI)${label}`));
        rmrf(srDir);
        if (lookahead) {
          // Keep only frames between this chunk's first frame and the lookahead frame.
          for (let k = len * M + 1; k <= take * M; k++) rmrf(path.join(fgDir, frameName(k)));
        }
        finalDir = fgDir;
      }

      const seg = path.join(dir, `seg${String(c).padStart(5, '0')}.mp4`);
      const segFrames = T.countFiles(finalDir);
      const vf = [`scale=${outW}:${outH}:flags=lanczos`, neural, 'format=yuv420p'].filter(Boolean).join(',');
      const step = `${this.profile.neural ? 'Neural rendering + encoding' : 'Encoding'}${label}`;
      await this.encode(
        (enc) => ['-framerate', T.rateToString(outRate), '-i', path.join(finalDir, '%08d.png'), '-vf', vf, ...enc, '-an', seg],
        { expectFrames: segFrames, onFrac: (f) => this.progress(sub(split[2], split[3], f), step) }
      );
      rmrf(finalDir);
      segments.push(seg);
    }
    rmrf(renderDir);

    // Stitch segments (stream copy) and carry the audio across.
    this.progress(W.extract + W.chunks, 'Muxing audio');
    const list = path.join(dir, 'segments.txt');
    fs.writeFileSync(list, segments.map((s) => `file '${s.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'));
    await this.ffmpeg([
      '-f', 'concat', '-safe', '0', '-i', list,
      ...trim, '-i', input,
      '-map', '0:v:0', '-map', '1:a?',
      '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k',
      '-shortest', '-movflags', '+faststart',
      output,
    ]);
    for (const s of segments) rmrf(s);
    return { outRate };
  }

  /** Source (left) vs result (right) comparison file. */
  async sideBySide(resultFile, rate) {
    const o = this.o;
    const { outW, outH } = this.dims;
    // Keep each panel <= 3840 wide so the combined frame stays encodable.
    const k = Math.min(1, 3840 / outW);
    const pw = this.src.kind === 'video' ? even(outW * k) : Math.round(outW * k);
    const ph = this.src.kind === 'video' ? even(outH * k) : Math.round(outH * k);
    const out = resultFile.replace(/(\.[^.]+)$/, '_side-by-side$1');
    if (this.src.kind === 'image') {
      await this.ffmpeg([
        '-i', o.input, '-i', resultFile,
        '-filter_complex', `[0:v]scale=${pw}:${ph}:flags=bicubic,setsar=1[a];[1:v]scale=${pw}:${ph}:flags=lanczos,setsar=1[b];[a][b]hstack=inputs=2[v]`,
        '-map', '[v]', '-frames:v', '1', out,
      ]);
      return out;
    }
    const trim = [];
    if (o.trimStart > 0) trim.push('-ss', String(o.trimStart));
    if (o.trimDuration > 0) trim.push('-t', String(o.trimDuration));
    const r = T.rateToString(rate);
    await this.encode((enc) => [
      ...trim, '-i', o.input, '-i', resultFile,
      '-filter_complex',
      `[0:v]fps=${r},scale=${pw}:${ph}:flags=bicubic,setsar=1[a];[1:v]fps=${r},scale=${pw}:${ph}:flags=lanczos,setsar=1[b];[a][b]hstack=inputs=2,format=yuv420p[v]`,
      '-map', '[v]', '-map', '1:a?', ...enc, '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', out,
    ]);
    return out;
  }
}

async function runJob(options, emit, signal) {
  if (!options || !options.input) throw new Error('No input file given.');
  const job = new Job(options, emit, signal);
  return job.run();
}

module.exports = { runJob, parsePassList, resolveExports, neuralFilter, DEFAULTS };
