#!/usr/bin/env node
'use strict';
/**
 * End-to-end smoke test. Generates a short clip + still, then runs the Classic
 * engine and the AI pipeline (with mock engines, so no GPU is needed).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const ff = require('ffmpeg-static');
const { execFileSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dlssp-test-'));
const clip = path.join(tmp, 'clip.mp4');
const still = path.join(tmp, 'still.png');
execFileSync(ff, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24', '-f', 'lavfi', '-i', 'sine', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clip]);
execFileSync(ff, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180', '-frames:v', '1', still]);

process.env.DLSS_PLAYGROUND_ENGINES = path.join(__dirname, 'mock-engines');
const { runJob, parsePassList } = require('../src/engine/pipeline');
const { probe } = require('../src/engine/tools');

const cases = [
  { name: 'classic video, FG boost, custom exports', input: clip, engine: 'classic', profile: 'dlss4', frameGen: 2, passes: 3, exportMode: 'custom', exportPasses: '1,3', expect: { count: 2, fps: 48, w: 320 } },
  { name: 'AI video, 4.5 6x FG, chunked', input: clip, engine: 'ai', profile: 'dlss45', frameGen: 6, passes: 2, exportMode: 'all', chunkFrames: 10, expect: { count: 2, fps: 144, w: 320 } },
  { name: 'AI video, DLSS 5 roundtrip to 720p', input: clip, engine: 'ai', profile: 'dlss5', output: '720', frameGen: 2, fgMode: 'roundtrip', passes: 1, sideBySide: true, expect: { count: 1, fps: 24, w: 1280 } },
  { name: 'AI image, DLSS 3 ultra', input: still, engine: 'ai', profile: 'dlss3', quality: 'ultra', passes: 2, expect: { count: 1, w: 320 } },
  { name: 'classic image, DLSS 5', input: still, engine: 'classic', profile: 'dlss5', output: '1080', passes: 1, expect: { count: 1, w: 1920 } },
];

(async () => {
  assert.deepStrictEqual(parsePassList('1, 3-5,9,99', 10), [1, 3, 4, 5, 9]);
  let failed = 0;
  for (const c of cases) {
    const t0 = Date.now();
    try {
      const res = await runJob({ ...c, outputDir: path.join(tmp, 'out') }, () => {});
      assert.strictEqual(res.exports.length, c.expect.count, 'export count');
      const p = await probe(res.exports[res.exports.length - 1].file);
      assert.strictEqual(p.width, c.expect.w, 'width');
      if (c.expect.fps) assert.ok(Math.abs(p.fps - c.expect.fps) < 0.5, `fps ${p.fps} != ${c.expect.fps}`);
      if (c.sideBySide) assert.ok(fs.existsSync(res.exports[0].sideBySide), 'side-by-side file');
      console.log(`PASS  ${c.name} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
    } catch (e) {
      failed++;
      console.log(`FAIL  ${c.name}\n      ${e.message}`);
    }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})();
