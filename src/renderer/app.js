'use strict';
/* global dlss */

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k === 'dataset') Object.assign(n.dataset, v);
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'html') n.innerHTML = v;
    else n.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null) n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return n;
};

const STORE_KEY = 'dlss-playground-settings-v1';
const FG_LABELS = { 1: 'Off', 2: '2x', 3: '3x', 4: '4x', 5: '5x', 6: '6x' };

const state = {
  info: null,
  source: null, // probe result
  running: false,
  runStart: 0,
  results: [],
  activeResult: null,
  runDir: null,
  gpuOk: null,
  s: {
    profile: 'dlss4',
    quality: 'performance',
    output: 'source',
    frameGen: 1,
    fgMode: 'boost',
    neuralStrength: 60,
    passes: 1,
    exportMode: 'final',
    exportPasses: '',
    sideBySide: false,
    engine: 'ai',
    tta: null,
    gpu: 'auto',
    encoder: 'h264',
    crf: 16,
    trimStart: 0,
    trimDuration: 0,
    outputDir: '',
  },
};

function save() {
  const { trimStart, trimDuration, ...rest } = state.s; // trim is per-file
  localStorage.setItem(STORE_KEY, JSON.stringify(rest));
}
function load() {
  try {
    Object.assign(state.s, JSON.parse(localStorage.getItem(STORE_KEY) || '{}'));
  } catch (_) {
    /* ignore */
  }
}

function toast(msg, err = false) {
  const t = el('div', { class: 'toast' + (err ? ' err' : '') }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), err ? 6000 : 3000);
}

const fmtTime = (s) => {
  if (!isFinite(s) || s < 0) s = 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
};
const fmtSize = (b) => (b > 1e9 ? (b / 1e9).toFixed(2) + ' GB' : b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : (b / 1e3).toFixed(0) + ' KB');
const even = (n) => Math.max(2, Math.round(n / 2) * 2);

/* ------------------------------------------------------------------ */
/* Settings UI                                                         */
/* ------------------------------------------------------------------ */

function profile() {
  return state.info.profiles[state.s.profile];
}

function buildStatic() {
  const { profiles, qualityModes, outputPresets } = state.info;

  const vers = $('versions');
  for (const p of Object.values(profiles)) {
    vers.append(
      el('button', { class: 'ver', dataset: { id: p.id }, onclick: () => set({ profile: p.id }) },
        el('span', { class: 'yr' }, p.released),
        el('b', {}, p.label),
        el('small', {}, p.tagline))
    );
  }

  const q = $('quality');
  for (const m of Object.values(qualityModes)) {
    q.append(el('button', { dataset: { v: m.id }, title: m.hint, onclick: () => set({ quality: m.id }) }, m.id === 'ultra' ? 'Ultra Perf' : m.label));
  }

  const out = $('output');
  for (const o of Object.values(outputPresets)) out.append(el('option', { value: o.id }, o.label));
  out.addEventListener('change', () => set({ output: out.value }));

  const fg = $('frameGen');
  for (let m = 1; m <= 6; m++) fg.append(el('button', { dataset: { v: m }, onclick: () => set({ frameGen: m }) }, FG_LABELS[m]));
  document.querySelectorAll('input[name="fgMode"]').forEach((r) => r.addEventListener('change', () => set({ fgMode: r.value })));

  $('neural').addEventListener('input', (e) => set({ neuralStrength: +e.target.value }));

  const quickPasses = [1, 2, 3, 5, 10, 25, 50, 100];
  for (const n of quickPasses) $('passQuick').append(el('button', { onclick: () => set({ passes: n }) }, `${n}×`));
  $('passesRange').addEventListener('input', (e) => set({ passes: +e.target.value }));
  $('passes').addEventListener('change', (e) => set({ passes: Math.max(1, Math.min(500, parseInt(e.target.value, 10) || 1)) }));

  segHandler('exportMode', (v) => set({ exportMode: v }));
  $('pickText').addEventListener('input', (e) => set({ exportPasses: e.target.value }, { keepPickText: true }));
  $('pickQuick').addEventListener('click', (e) => {
    const p = e.target.dataset.p;
    if (!p) return;
    const n = state.s.passes;
    let list = [];
    if (p === 'ends') list = n > 1 ? [1, n] : [1];
    if (p === 'odd') for (let i = 1; i <= n; i += 2) list.push(i);
    if (p === 'every5') {
      list.push(1);
      for (let i = 5; i <= n; i += 5) list.push(i);
    }
    if (p === 'pow2') for (let i = 1; i <= n; i *= 2) list.push(i);
    if (p === 'pow2' && list[list.length - 1] !== n) list.push(n);
    set({ exportPasses: compactList(list) });
  });

  $('sideBySide').addEventListener('change', (e) => set({ sideBySide: e.target.checked }));
  segHandler('engine', (v) => set({ engine: v }));
  $('tta').addEventListener('change', (e) => set({ tta: e.target.checked }));
  $('gpu').addEventListener('change', (e) => set({ gpu: e.target.value }));
  $('encoder').addEventListener('change', (e) => set({ encoder: e.target.value }));
  $('crf').addEventListener('input', (e) => set({ crf: +e.target.value }));
  $('trimStart').addEventListener('change', (e) => set({ trimStart: Math.max(0, +e.target.value || 0) }));
  $('trimDuration').addEventListener('change', (e) => set({ trimDuration: Math.max(0, +e.target.value || 0) }));
  $('outDirBtn').addEventListener('click', async () => {
    const d = await dlss.chooseDir(state.s.outputDir || state.info.defaultOutputDir);
    if (d) set({ outputDir: d });
  });
}

function segHandler(id, fn) {
  $(id).addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b && b.dataset.v && !b.disabled) fn(b.dataset.v);
  });
}
function segSet(id, v) {
  $(id).querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === String(v)));
}

function parsePassList(str, max) {
  const out = new Set();
  for (const part of String(str || '').split(/[,\s]+/)) {
    const m = part.match(/^(\d+)-(\d+)$/);
    if (m) for (let i = +m[1]; i <= +m[2]; i++) i >= 1 && i <= max && out.add(i);
    else if (/^\d+$/.test(part) && +part >= 1 && +part <= max) out.add(+part);
  }
  return [...out].sort((a, b) => a - b);
}
function compactList(list) {
  const s = [...new Set(list)].sort((a, b) => a - b);
  const parts = [];
  for (let i = 0; i < s.length; i++) {
    let j = i;
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    parts.push(j - i >= 2 ? `${s[i]}-${s[j]}` : j > i ? `${s[i]}, ${s[j]}` : `${s[i]}`);
    i = j;
  }
  return parts.join(', ');
}
function exportList() {
  const n = state.s.passes;
  if (state.s.exportMode === 'all') return Array.from({ length: n }, (_, i) => i + 1);
  if (state.s.exportMode === 'custom') {
    const l = parsePassList(state.s.exportPasses, n);
    return l.length ? l : [n];
  }
  return [n];
}

function set(patch, opts = {}) {
  Object.assign(state.s, patch);
  const p = profile();
  if (state.s.frameGen > p.fg.max) state.s.frameGen = p.fg.max;
  save();
  render(opts);
}

function computeDims() {
  const src = state.source;
  if (!src) return null;
  const { qualityModes, outputPresets } = state.info;
  const preset = outputPresets[state.s.output] || outputPresets.source;
  const outH = even(preset.height || src.height);
  const outW = even((src.width * outH) / src.height);
  const scale = qualityModes[state.s.quality].scale;
  return { outW, outH, renderW: Math.max(16, even(outW * scale)), renderH: Math.max(16, even(outH * scale)) };
}

function render(opts = {}) {
  const s = state.s;
  const p = profile();
  const isVideo = !state.source || state.source.kind === 'video';

  document.querySelectorAll('.ver').forEach((b) => b.classList.toggle('on', b.dataset.id === s.profile));
  $('versionDetails').textContent = p.details;
  segSet('quality', s.quality);
  $('output').value = s.output;

  // Frame generation
  $('frameGen').querySelectorAll('button').forEach((b) => {
    const m = +b.dataset.v;
    b.disabled = m > p.fg.max;
    b.title = m > p.fg.max ? `${p.label} supports up to ${p.fg.max}x` : '';
  });
  segSet('frameGen', s.frameGen);
  $('fgCard').classList.toggle('disabled', !isVideo);
  $('fgTag').textContent = isVideo ? `up to ${p.fg.max}x on ${p.label}` : 'video only';
  $('fgModeRow').classList.toggle('hidden', s.frameGen <= 1);
  document.querySelectorAll('input[name="fgMode"]').forEach((r) => (r.checked = r.value === s.fgMode));

  // Neural
  $('neuralCard').classList.toggle('hidden', !p.neural);
  $('neural').value = s.neuralStrength;
  $('neuralVal').textContent = s.neuralStrength;

  // Passes / export
  $('passes').value = s.passes;
  $('passesRange').value = Math.min(100, s.passes);
  segSet('exportMode', s.exportMode);
  $('pickWrap').classList.toggle('hidden', s.exportMode !== 'custom');
  if (!opts.keepPickText) $('pickText').value = s.exportPasses;
  const exp = exportList();
  const grid = $('pickGrid');
  grid.replaceChildren();
  if (s.exportMode === 'custom') {
    const chosen = new Set(parsePassList(s.exportPasses, s.passes));
    const max = Math.min(s.passes, 200);
    for (let i = 1; i <= max; i++) {
      grid.append(
        el('button', {
          class: chosen.has(i) ? 'on' : '',
          onclick: () => {
            chosen.has(i) ? chosen.delete(i) : chosen.add(i);
            set({ exportPasses: compactList([...chosen]) });
          },
        }, i)
      );
    }
  }
  const files = exp.length * (s.sideBySide ? 2 : 1);
  $('exportSummary').textContent =
    `Exports pass ${exp.length > 12 ? compactList(exp) : exp.join(', ')}` +
    ` · ${files} file${files === 1 ? '' : 's'}` +
    (s.exportMode === 'custom' && !parsePassList(s.exportPasses, s.passes).length ? ' (nothing picked, so the final pass)' : '');
  $('sideBySide').checked = s.sideBySide;

  // Advanced
  segSet('engine', s.engine);
  $('tta').checked = s.tta == null ? p.sr.tta : s.tta;
  $('tta').disabled = s.engine !== 'ai';
  $('gpu').value = s.gpu;
  if ($('gpu').value !== s.gpu) $('gpu').value = 'auto';
  $('encoder').value = s.encoder;
  $('crf').value = s.crf;
  $('crfVal').textContent = s.crf;
  $('trimStart').value = s.trimStart;
  $('trimDuration').value = s.trimDuration;
  $('outDir').textContent = s.outputDir || state.info.defaultOutputDir;
  $('outDir').title = $('outDir').textContent;
  $('engineHint').textContent =
    s.engine === 'ai'
      ? `Real-ESRGAN (${p.sr.aiModel}) + RIFE (${p.fg.aiModel}) on your GPU through Vulkan. Works on NVIDIA, AMD and Intel GPUs.`
      : 'FFmpeg scaling + CAS sharpening + motion-compensated interpolation. Runs on any PC, lower quality.';

  // Resolution flow
  const d = computeDims();
  const rf = $('resFlow');
  rf.replaceChildren();
  if (d) {
    const big = d.outW * d.outH > 7680 * 4320;
    rf.append(
      el('span', { class: 'box' }, `${state.source.width}×${state.source.height}`),
      el('span', {}, 'source'),
      el('span', { class: 'arrow' }, '→'),
      el('span', { class: 'box' }, `${d.renderW}×${d.renderH}`),
      el('span', {}, 'render'),
      el('span', { class: 'arrow' }, '→'),
      el('span', { class: 'box' }, `${d.outW}×${d.outH}`),
      el('span', {}, 'output')
    );
    if (big) rf.append(el('span', { class: 'warn' }, 'Very large output: expect it to be slow.'));
  } else rf.append(el('span', {}, 'Load a file to preview resolutions.'));

  const ff = $('fpsFlow');
  ff.replaceChildren();
  if (state.source && isVideo) {
    const fps = state.source.fps;
    const M = s.frameGen;
    if (M > 1) {
      const out = s.fgMode === 'boost' ? fps * M : fps;
      const base = s.fgMode === 'boost' ? fps : fps / M;
      ff.append(
        el('span', { class: 'box' }, `${base.toFixed(2).replace(/\.00$/, '')} fps`),
        el('span', {}, 'rendered'),
        el('span', { class: 'arrow' }, '→'),
        el('span', { class: 'box' }, `${out.toFixed(2).replace(/\.00$/, '')} fps`),
        el('span', {}, `(${M - 1} generated per real frame)`)
      );
    }
  }

  renderRunInfo();
}

function renderRunInfo() {
  const s = state.s;
  $('runBtn').disabled = !state.source || state.running;
  $('runBtn').textContent = s.passes > 1 ? `Run ${s.passes} passes` : 'Run';
  if (state.running) return;
  if (!state.source) {
    $('runInfo').textContent = 'Load a file to get started.';
    return;
  }
  const p = profile();
  const q = state.info.qualityModes[s.quality];
  const parts = [`<b>${p.label}</b> ${q.label}`];
  if (state.source.kind === 'video' && s.frameGen > 1) parts.push(`Frame Gen ${s.frameGen}x`);
  if (p.neural) parts.push(`Neural ${s.neuralStrength}%`);
  parts.push(`${s.passes} pass${s.passes > 1 ? 'es' : ''}`);
  parts.push(s.engine === 'ai' ? 'AI engine' : 'Classic engine');
  $('runInfo').innerHTML = parts.join(' · ');
}

/* ------------------------------------------------------------------ */
/* Source loading                                                      */
/* ------------------------------------------------------------------ */

async function loadSource(file) {
  if (state.running) return;
  try {
    const info = await dlss.probe(file);
    state.source = info;
    state.s.trimStart = 0;
    state.s.trimDuration = 0;
    $('dropEmpty').classList.add('hidden');
    $('dropFull').classList.remove('hidden');
    $('srcName').textContent = info.name;
    const meta = $('srcMeta');
    meta.replaceChildren();
    const chips = [`${info.width}×${info.height}`, info.kind === 'video' ? `${(+info.fps.toFixed(3))} fps` : 'image'];
    if (info.kind === 'video') chips.push(fmtTime(info.duration), info.hasAudio ? 'audio' : 'no audio');
    chips.push(fmtSize(info.size));
    for (const c of chips) meta.append(el('span', { class: 'chip' }, c));
    if (info.kind === 'video' && info.duration > 120) {
      toast('Long clip: try "Length" under Advanced to process a short section first.');
    }
    showCompare(null);
    render();
  } catch (e) {
    toast(`Couldn't open that file: ${e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`, true);
  }
}

function setupDrop() {
  const drop = $('drop');
  drop.addEventListener('click', async () => {
    const f = await dlss.openMedia();
    if (f) loadSource(f);
  });
  drop.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && drop.click());
  const over = (on) => (e) => {
    e.preventDefault();
    drop.classList.toggle('over', on);
  };
  ['dragenter', 'dragover'].forEach((t) => document.addEventListener(t, over(true)));
  ['dragleave', 'drop'].forEach((t) => document.addEventListener(t, over(false)));
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    const f = e.dataTransfer.files[0];
    if (f) loadSource(dlss.pathForFile(f));
  });
}

/* ------------------------------------------------------------------ */
/* Compare viewer                                                      */
/* ------------------------------------------------------------------ */

const viewer = { mode: 'wipe', wipe: 0.5, master: null, slave: null, offset: 0, zoom: false };

function mediaEl(kind, url, muted) {
  if (kind === 'image') return el('img', { src: url, draggable: 'false', alt: '' });
  const v = el('video', { src: url, preload: 'auto', playsinline: '' });
  v.muted = muted;
  v.loop = true;
  return v;
}

async function showCompare(result) {
  const src = state.source;
  const paneS = $('paneSource');
  const paneR = $('paneResult');
  paneS.replaceChildren();
  paneR.replaceChildren();
  viewer.master = viewer.slave = null;
  state.activeResult = result;
  document.querySelectorAll('.res').forEach((r) => r.classList.toggle('active', result && r.dataset.file === result.file));

  if (!src) {
    $('placeholder').classList.remove('hidden');
    $('transport').classList.add('hidden');
    $('wipeHandle').classList.add('hidden');
    return;
  }
  $('placeholder').classList.add('hidden');
  const s = mediaEl(src.kind, src.url, true);
  paneS.append(s);
  if (result) {
    const r = mediaEl(result.kind, await dlss.fileUrl(result.file), false);
    paneR.append(r);
    $('resultLabel').textContent = `Pass ${result.pass} · ${result.width}×${result.height}${result.fps ? ` · ${+result.fps.toFixed(2)} fps` : ''}`;
  } else {
    $('resultLabel').textContent = 'Result (run to see it)';
  }
  if (src.kind === 'video') {
    viewer.master = paneR.querySelector('video') || s;
    viewer.slave = paneR.querySelector('video') ? s : null;
    viewer.offset = result ? result.trimStart || 0 : 0;
    $('transport').classList.remove('hidden');
    const m = viewer.master;
    m.muted = $('muteBtn').dataset.muted === '1' || !paneR.querySelector('video');
    m.addEventListener('timeupdate', syncSlave);
    m.addEventListener('seeked', syncSlave);
    m.addEventListener('play', () => {
      $('playBtn').textContent = '❚❚';
      viewer.slave && viewer.slave.play().catch(() => {});
    });
    m.addEventListener('pause', () => {
      $('playBtn').textContent = '▶';
      viewer.slave && viewer.slave.pause();
    });
    m.addEventListener('loadedmetadata', updateTime);
  } else {
    $('transport').classList.add('hidden');
  }
  applyViewMode();
}

function syncSlave() {
  const m = viewer.master;
  const sl = viewer.slave;
  updateTime();
  if (!sl || !m) return;
  const target = m.currentTime + viewer.offset;
  if (Math.abs(sl.currentTime - target) > 0.08) sl.currentTime = target;
}

function updateTime() {
  const m = viewer.master;
  if (!m) return;
  $('timeLbl').textContent = `${fmtTime(m.currentTime)} / ${fmtTime(m.duration)}`;
  if (!viewer.scrubbing && m.duration) $('scrub').value = Math.round((m.currentTime / m.duration) * 1000);
}

function applyViewMode() {
  const screen = $('screen');
  const hasResult = !!$('paneResult').firstChild;
  const mode = hasResult ? viewer.mode : 'source';
  screen.classList.toggle('split', mode === 'split');
  screen.classList.toggle('zoom', viewer.zoom);
  $('paneSource').classList.toggle('hidden', mode === 'result');
  $('paneResult').classList.toggle('hidden', mode === 'source');
  $('wipeHandle').classList.toggle('hidden', mode !== 'wipe');
  $('paneSource').style.clipPath = mode === 'wipe' ? `inset(0 ${(1 - viewer.wipe) * 100}% 0 0)` : '';
  $('wipeHandle').style.left = `${viewer.wipe * 100}%`;
  segSet('viewMode', viewer.mode);
}

function setupViewer() {
  segHandler('viewMode', (v) => {
    viewer.mode = v;
    applyViewMode();
  });
  const screen = $('screen');
  let dragging = false;
  const move = (e) => {
    const r = screen.getBoundingClientRect();
    viewer.wipe = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    applyViewMode();
  };
  screen.addEventListener('pointerdown', (e) => {
    if (viewer.mode !== 'wipe' || !$('paneResult').firstChild) return;
    dragging = true;
    screen.setPointerCapture(e.pointerId);
    move(e);
  });
  screen.addEventListener('pointermove', (e) => dragging && move(e));
  screen.addEventListener('pointerup', () => (dragging = false));

  $('playBtn').addEventListener('click', togglePlay);
  $('scrub').addEventListener('input', (e) => {
    const m = viewer.master;
    viewer.scrubbing = true;
    if (m && m.duration) m.currentTime = (e.target.value / 1000) * m.duration;
  });
  $('scrub').addEventListener('change', () => (viewer.scrubbing = false));
  $('muteBtn').addEventListener('click', () => {
    const b = $('muteBtn');
    const muted = b.dataset.muted !== '1';
    b.dataset.muted = muted ? '1' : '0';
    b.textContent = muted ? '🔇' : '🔊';
    if (viewer.master && viewer.slave) viewer.master.muted = muted;
  });
  $('zoomBtn').addEventListener('click', () => {
    viewer.zoom = !viewer.zoom;
    applyViewMode();
  });
  document.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !/INPUT|SELECT|TEXTAREA|BUTTON/.test(document.activeElement.tagName)) {
      e.preventDefault();
      togglePlay();
    }
  });
}

function togglePlay() {
  const m = viewer.master;
  if (!m) return;
  m.paused ? m.play().catch(() => {}) : m.pause();
}

/* ------------------------------------------------------------------ */
/* Running jobs                                                        */
/* ------------------------------------------------------------------ */

function log(msg, level = 'info') {
  const line = el('span', { class: level }, `[${new Date().toLocaleTimeString()}] ${msg}\n`);
  const pre = $('log');
  pre.append(line);
  pre.scrollTop = pre.scrollHeight;
}

function addResult(item) {
  state.results.push(item);
  const box = $('results');
  box.querySelector('.empty')?.remove();
  const name = item.file.split(/[\\/]/).pop();
  const row = el('div', { class: 'res', dataset: { file: item.file } },
    el('span', { class: 'pn' }, `#${item.pass}`),
    el('div', { class: 'meta' },
      el('div', { title: name }, name),
      el('small', {}, `${item.width}×${item.height}${item.fps ? ` · ${+item.fps.toFixed(2)} fps` : ''}${item.sideBySide ? ' · + side-by-side' : ''}`)),
    el('div', { class: 'acts' },
      el('button', { class: 'btn sm', onclick: () => showCompare(item) }, 'View'),
      el('button', {
        class: 'btn sm',
        onclick: async () => {
          const saved = await dlss.saveAs(item.file);
          if (saved) toast(`Saved to ${saved}`);
        },
      }, 'Save as…'),
      item.sideBySide
        ? el('button', { class: 'btn sm ghost', title: 'Save the side-by-side comparison', onclick: async () => {
            const saved = await dlss.saveAs(item.sideBySide);
            if (saved) toast(`Saved to ${saved}`);
          } }, 'Save SBS')
        : null,
      el('button', { class: 'btn sm ghost', title: 'Show in folder', onclick: () => dlss.showInFolder(item.file) }, '📁'))
  );
  box.prepend(row);
}

function setRunning(on) {
  state.running = on;
  $('runBtn').classList.toggle('hidden', on);
  $('cancelBtn').classList.toggle('hidden', !on);
  $('progress').classList.toggle('hidden', !on && !state.lastProgress);
  $('settings').classList.toggle('locked', on);
  render();
}

function drawPassDots(passes, current, exports) {
  const box = $('passDots');
  if (passes > 200) {
    box.replaceChildren();
    return;
  }
  if (box.childElementCount !== passes) {
    box.replaceChildren(...Array.from({ length: passes }, () => el('i')));
  }
  [...box.children].forEach((d, i) => {
    d.className = (i + 1 < current ? 'done' : i + 1 === current ? 'cur' : '') + (exports.includes(i + 1) ? ' exp' : '');
    d.title = `Pass ${i + 1}${exports.includes(i + 1) ? ' (exported)' : ''}`;
  });
}

async function run() {
  if (!state.source || state.running) return;
  const s = state.s;
  const opts = {
    input: state.source.file,
    profile: s.profile,
    quality: s.quality,
    output: s.output,
    engine: s.engine,
    frameGen: state.source.kind === 'video' ? s.frameGen : 1,
    fgMode: s.fgMode,
    neuralStrength: s.neuralStrength,
    tta: s.tta,
    passes: s.passes,
    exportMode: s.exportMode,
    exportPasses: s.exportPasses,
    sideBySide: s.sideBySide,
    encoder: s.encoder,
    crf: s.crf,
    trimStart: s.trimStart,
    trimDuration: s.trimDuration,
    gpu: s.gpu,
    outputDir: s.outputDir || undefined,
  };
  state.runStart = Date.now();
  state.lastProgress = { overall: 0 };
  state.runExports = exportList();
  $('barFill').style.width = '0%';
  $('progStep').textContent = 'Starting…';
  $('progTime').textContent = '';
  drawPassDots(s.passes, 1, state.runExports);
  setRunning(true);
  $('runInfo').innerHTML = `Running <b>${profile().label}</b>…`;
  log(`Starting ${profile().label} ${state.info.qualityModes[s.quality].label}, ${s.passes} pass(es), ${s.engine} engine`);

  const res = await dlss.start(opts);
  setRunning(false);
  if (res.ok) {
    const secs = (Date.now() - state.runStart) / 1000;
    $('barFill').style.width = '100%';
    $('progStep').textContent = `Done: ${res.exports.length} file(s) exported`;
    $('progTime').textContent = `took ${fmtTime(secs)}`;
    $('runInfo').innerHTML = `<b>Finished</b> in ${fmtTime(secs)}.`;
    toast(`Finished: ${res.exports.length} file(s) exported`);
    const last = res.exports[res.exports.length - 1];
    if (last) showCompare({ ...last, trimStart: s.trimStart });
  } else if (res.cancelled) {
    $('progStep').textContent = 'Cancelled';
    $('runInfo').textContent = 'Cancelled. Passes exported before cancelling are kept.';
    log('Cancelled', 'warn');
  } else {
    $('progStep').textContent = 'Failed';
    $('runInfo').textContent = 'Failed. See the log for details.';
    log(res.error, 'error');
    $('log').closest('details').open = true;
    toast(res.error.split('\n')[0], true);
  }
}

function onJobEvent(ev) {
  switch (ev.type) {
    case 'log':
      log(ev.message, ev.level);
      break;
    case 'start':
      state.runDir = ev.runDir;
      $('openRunDir').classList.remove('hidden');
      break;
    case 'progress': {
      state.lastProgress = ev;
      $('barFill').style.width = `${(ev.overall * 100).toFixed(2)}%`;
      $('progStep').textContent = `Pass ${ev.pass}/${ev.passes} · ${ev.step}`;
      const el2 = (Date.now() - state.runStart) / 1000;
      const eta = ev.overall > 0.02 ? el2 / ev.overall - el2 : NaN;
      $('progTime').textContent = `${(ev.overall * 100).toFixed(1)}% · ${fmtTime(el2)} elapsed${isFinite(eta) ? ` · ~${fmtTime(eta)} left` : ''}`;
      drawPassDots(ev.passes, ev.pass, state.runExports || []);
      break;
    }
    case 'export':
      addResult({ ...ev.item, trimStart: state.s.trimStart });
      if (!state.activeResult) showCompare({ ...ev.item, trimStart: state.s.trimStart });
      break;
    default:
      break;
  }
}

/* ------------------------------------------------------------------ */
/* Engine status                                                       */
/* ------------------------------------------------------------------ */

async function testEngine(manual) {
  const pill = $('engineStatus');
  const txt = pill.querySelector('.txt');
  pill.classList.remove('ok', 'bad');
  if (!state.info.engine.aiAvailable) {
    pill.classList.add('bad');
    txt.textContent = 'Classic engine only';
    pill.title = `AI engines missing (${state.info.engine.enginesDir}).`;
    if (state.s.engine === 'ai') set({ engine: 'classic' });
    return;
  }
  txt.textContent = 'Testing AI engine…';
  const r = await dlss.testEngine();
  state.gpuOk = r.ok;
  pill.classList.add(r.ok ? 'ok' : 'bad');
  txt.textContent = r.ok ? `AI ready${r.gpus[0] ? ' · ' + r.gpus[0].name : ''}` : 'AI engine unavailable';
  pill.title = r.message;
  const sel = $('gpu');
  sel.replaceChildren(el('option', { value: 'auto' }, 'Auto'));
  for (const g of r.gpus) sel.append(el('option', { value: String(g.id) }, `${g.id}: ${g.name}`));
  if (!r.ok && state.s.engine === 'ai') {
    set({ engine: 'classic' });
    toast('No working Vulkan GPU found, so switched to the Classic engine. ' + r.message, true);
  } else if (manual) toast(r.message, !r.ok);
  render();
}

/* ------------------------------------------------------------------ */

async function init() {
  state.info = await dlss.info();
  load();
  if (!state.info.profiles[state.s.profile]) state.s.profile = 'dlss4';
  $('version').textContent = `v${state.info.version}`;
  buildStatic();
  setupDrop();
  setupViewer();
  dlss.onEvent(onJobEvent);
  $('runBtn').addEventListener('click', run);
  $('cancelBtn').addEventListener('click', () => {
    $('progStep').textContent = 'Cancelling…';
    dlss.cancel();
  });
  $('openRunDir').addEventListener('click', () => state.runDir && dlss.openPath(state.runDir));
  $('copyLog').addEventListener('click', (e) => {
    e.preventDefault();
    navigator.clipboard.writeText($('log').textContent);
    toast('Log copied');
  });
  $('engineStatus').addEventListener('click', () => testEngine(true));
  document.querySelectorAll('[data-link]').forEach((a) =>
    a.addEventListener('click', (e) => {
      e.preventDefault();
      dlss.openLink(a.dataset.link);
    })
  );
  render();
  testEngine(false);
}

init();
