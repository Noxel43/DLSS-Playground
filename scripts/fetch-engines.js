#!/usr/bin/env node
'use strict';
/**
 * Downloads the open-source AI engines used by the "AI" engine and slims them
 * down to what the app needs, into ./engines:
 *
 *   engines/realesrgan/  realesrgan-ncnn-vulkan (+ models)   BSD-3-Clause, xinntao/Real-ESRGAN
 *   engines/rife/        rife-ncnn-vulkan (+ rife-v4, v4.6)  MIT, nihui/rife-ncnn-vulkan
 *
 * Usage: node scripts/fetch-engines.js [win32|linux|darwin] [--force]
 * Set ENGINE_CACHE=<dir> to reuse already-downloaded zips.
 */
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const AdmZip = require('adm-zip');

const args = process.argv.slice(2);
const platform = args.find((a) => !a.startsWith('--')) || process.platform;
const force = args.includes('--force');
const osName = { win32: 'windows', linux: 'ubuntu', darwin: 'macos' }[platform];
if (!osName) {
  console.error(`Unsupported platform: ${platform}`);
  process.exit(1);
}

const ROOT = path.join(__dirname, '..');
const ENGINES = path.join(ROOT, 'engines');
const CACHE = process.env.ENGINE_CACHE || path.join(ROOT, 'node_modules', '.cache', 'dlss-playground-engines');

const SOURCES = {
  realesrgan: {
    url: `https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesrgan-ncnn-vulkan-20220424-${osName}.zip`,
    // Keep binary, runtime DLLs and models; skip demo media.
    keep: (rel) => !/^(input\d*\.jpg|onepiece_demo\.mp4|README.*\.md)$/i.test(path.basename(rel)),
  },
  rife: {
    url: `https://github.com/nihui/rife-ncnn-vulkan/releases/download/20221029/rife-ncnn-vulkan-20221029-${osName}.zip`,
    // Only the v4 models support arbitrary multipliers (3x, 4x, 5x, 6x).
    keep: (rel) => {
      const parts = rel.split('/');
      if (parts.length === 1) return !/\.(md|txt)$/i.test(rel);
      return parts[0] === 'rife-v4' || parts[0] === 'rife-v4.6';
    },
  },
};

async function download(url, dest) {
  if (fs.existsSync(dest) && fs.statSync(dest).size > 0) {
    console.log(`  cached ${path.basename(dest)}`);
    return;
  }
  console.log(`  downloading ${url}`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const tmp = dest + '.part';
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
  fs.renameSync(tmp, dest);
}

function extract(zipFile, outDir, keep) {
  const zip = new AdmZip(zipFile);
  const entries = zip.getEntries();
  // Zips have a single top-level folder (or none); strip it.
  const names = entries.map((e) => e.entryName);
  const top = names.every((n) => n.split('/')[0] === names[0].split('/')[0]) && names[0].includes('/') ? names[0].split('/')[0] + '/' : '';
  let count = 0;
  for (const e of entries) {
    if (e.isDirectory) continue;
    const rel = e.entryName.slice(top.length);
    if (!rel || !keep(rel)) continue;
    const dest = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, e.getData());
    // Restore the executable bit on Unix.
    if (platform !== 'win32' && !/\.(bin|param|png|jpg|md|txt|dll)$/i.test(rel)) fs.chmodSync(dest, 0o755);
    count++;
  }
  return count;
}

async function main() {
  fs.mkdirSync(CACHE, { recursive: true });
  const marker = path.join(ENGINES, '.platform');
  if (!force && fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === platform) {
    console.log(`Engines for ${platform} already present in ${ENGINES} (use --force to refetch).`);
    return;
  }
  fs.rmSync(ENGINES, { recursive: true, force: true });
  for (const [name, src] of Object.entries(SOURCES)) {
    console.log(`${name}:`);
    const zipFile = path.join(CACHE, path.basename(src.url));
    await download(src.url, zipFile);
    const n = extract(zipFile, path.join(ENGINES, name), src.keep);
    console.log(`  extracted ${n} files`);
  }
  fs.writeFileSync(marker, platform);
  console.log(`Engines ready in ${ENGINES}`);
}

main().catch((e) => {
  console.error('fetch-engines failed:', e.message);
  process.exit(1);
});
