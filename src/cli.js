#!/usr/bin/env node
'use strict';
/**
 * Headless CLI for DLSS Playground.
 *   node src/cli.js <input> [--profile dlss4] [--quality performance] [--output source|720|1080|1440|2160|4320]
 *     [--engine ai|classic] [--fg 1-6] [--fg-mode boost|roundtrip] [--neural 0-100] [--tta on|off]
 *     [--passes N] [--export final|all|1,3,5] [--sbs] [--encoder h264|h265|h264_nvenc|hevc_nvenc]
 *     [--crf 16] [--start S] [--duration S] [--gpu ID] [--out DIR]
 */
const path = require('path');
const { runJob } = require('./engine/pipeline');
const { PROFILES, QUALITY_MODES } = require('./engine/profiles');
const { engineStatus } = require('./engine/tools');

function parse(argv) {
  const o = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      rest.push(a);
      continue;
    }
    const key = a.slice(2);
    const flag = ['sbs', 'keep-temp', 'help', 'status'].includes(key);
    o[key] = flag ? true : argv[++i];
  }
  return { o, rest };
}

async function main() {
  const { o, rest } = parse(process.argv.slice(2));
  if (o.status) {
    console.log(JSON.stringify(engineStatus(), null, 2));
    return;
  }
  if (o.help || !rest[0]) {
    console.log(require('fs').readFileSync(__filename, 'utf8').split('\n').slice(2, 9).join('\n').replace(/^ \*\/?/gm, ''));
    console.log('Profiles:', Object.keys(PROFILES).join(', '), '| Quality:', Object.keys(QUALITY_MODES).join(', '));
    return;
  }
  let exportMode = 'final';
  let exportPasses = [];
  if (o.export === 'all') exportMode = 'all';
  else if (o.export && o.export !== 'final') {
    exportMode = 'custom';
    exportPasses = o.export;
  }
  const opts = {
    input: path.resolve(rest[0]),
    profile: o.profile || 'dlss4',
    quality: o.quality || 'performance',
    output: o.output || 'source',
    engine: o.engine || 'ai',
    frameGen: o.fg ? +o.fg : 1,
    fgMode: o['fg-mode'] || 'boost',
    neuralStrength: o.neural != null ? +o.neural : 60,
    tta: o.tta == null ? null : o.tta === 'on',
    passes: o.passes ? +o.passes : 1,
    exportMode,
    exportPasses,
    sideBySide: !!o.sbs,
    encoder: o.encoder || 'h264',
    crf: o.crf ? +o.crf : 16,
    trimStart: o.start ? +o.start : 0,
    trimDuration: o.duration ? +o.duration : 0,
    gpu: o.gpu || 'auto',
    outputDir: o.out ? path.resolve(o.out) : undefined,
    chunkFrames: o.chunk ? +o.chunk : undefined,
    keepTemp: !!o['keep-temp'],
  };
  const ac = new AbortController();
  process.on('SIGINT', () => ac.abort());
  let lastStep = '';
  const res = await runJob(
    opts,
    (e) => {
      if (e.type === 'log') console.log(`[${e.level}] ${e.message}`);
      else if (e.type === 'progress') {
        const line = `  ${(e.overall * 100).toFixed(1).padStart(5)}%  pass ${e.pass}/${e.passes}  ${e.step}`;
        if (e.step !== lastStep || process.stdout.isTTY) {
          if (process.stdout.isTTY) process.stdout.write('\r' + line.padEnd(90));
          else console.log(line);
          lastStep = e.step;
        }
      }
    },
    ac.signal
  );
  if (process.stdout.isTTY) process.stdout.write('\n');
  console.log('Done. Files:');
  for (const x of res.exports) console.log('  ' + x.file + (x.sideBySide ? `\n  ${x.sideBySide}` : ''));
}

main().catch((e) => {
  console.error('\nError:', e.message);
  process.exit(1);
});
