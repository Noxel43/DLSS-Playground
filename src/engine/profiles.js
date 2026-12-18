'use strict';

/**
 * DLSS-style presets.
 *
 * Real DLSS needs a game engine to feed it motion vectors, depth and camera
 * jitter, and it isn't available as a tool for video files. These presets
 * copy each DLSS generation's feature set (super resolution model class,
 * frame generation multiplier, neural rendering pass) using the closest
 * open-source equivalents:
 *
 *   Super Resolution  -> Real-ESRGAN (ncnn/Vulkan)   | Classic: lanczos + CAS
 *   Frame Generation  -> RIFE (ncnn/Vulkan)          | Classic: FFmpeg minterpolate
 *   Neural Rendering  -> FFmpeg relight/tone chain   | (same in both engines)
 */

const PROFILES = {
  dlss3: {
    id: 'dlss3',
    label: 'DLSS 3',
    released: '2022',
    tagline: 'CNN Super Resolution + Frame Generation (2x)',
    details:
      'The CNN-era upscaler with single frame generation (one generated frame per rendered frame), as on RTX 40 Series.',
    sr: { aiModel: 'realesr-animevideov3', aiScales: [2, 3, 4], tta: false, classicFlags: 'bicubic', classicSharpen: 0.35 },
    fg: { aiModel: 'rife-v4', max: 2, options: [1, 2], classicMode: 'mci' },
    neural: false,
  },
  dlss4: {
    id: 'dlss4',
    label: 'DLSS 4',
    released: '2025',
    tagline: 'Transformer Super Resolution + Multi Frame Generation (up to 4x)',
    details:
      'The first transformer upscaler plus Multi Frame Generation: up to three generated frames per rendered frame, as on RTX 50 Series.',
    sr: { aiModel: 'realesrgan-x4plus', aiScales: [4], tta: false, classicFlags: 'lanczos', classicSharpen: 0.5 },
    fg: { aiModel: 'rife-v4.6', max: 4, options: [1, 2, 3, 4], classicMode: 'mci' },
    neural: false,
  },
  dlss45: {
    id: 'dlss45',
    label: 'DLSS 4.5',
    released: '2026',
    tagline: '2nd-gen Transformer SR + 6x Multi Frame Generation',
    details:
      'The heavier second-generation transformer (more compute per pixel, here test-time augmentation) and up to five generated frames per rendered frame.',
    sr: { aiModel: 'realesrgan-x4plus', aiScales: [4], tta: true, classicFlags: 'lanczos', classicSharpen: 0.6 },
    fg: { aiModel: 'rife-v4.6', max: 6, options: [1, 2, 3, 4, 5, 6], classicMode: 'mci' },
    neural: false,
  },
  dlss5: {
    id: 'dlss5',
    label: 'DLSS 5',
    released: '2026',
    tagline: '3D-guided Neural Rendering: AI lighting and materials',
    details:
      'Adds a final neural rendering pass that reworks lighting, tone and material detail on top of 4.5 upscaling and frame generation. You control how strong it is.',
    sr: { aiModel: 'realesrgan-x4plus', aiScales: [4], tta: true, classicFlags: 'lanczos', classicSharpen: 0.6 },
    fg: { aiModel: 'rife-v4.6', max: 6, options: [1, 2, 3, 4, 5, 6], classicMode: 'mci' },
    neural: true,
  },
};

/** Render-resolution scale per axis, matching DLSS's published quality modes. */
const QUALITY_MODES = {
  dlaa: { id: 'dlaa', label: 'DLAA', scale: 1.0, hint: 'Native res, AI anti-aliasing only' },
  quality: { id: 'quality', label: 'Quality', scale: 2 / 3, hint: '66.7% render scale' },
  balanced: { id: 'balanced', label: 'Balanced', scale: 0.58, hint: '58% render scale' },
  performance: { id: 'performance', label: 'Performance', scale: 0.5, hint: '50% render scale' },
  ultra: { id: 'ultra', label: 'Ultra Performance', scale: 1 / 3, hint: '33.3% render scale' },
};

/** Output-resolution presets (by height; width follows the source aspect ratio). */
const OUTPUT_PRESETS = {
  source: { id: 'source', label: 'Same as source', height: null },
  '720': { id: '720', label: '720p', height: 720 },
  '1080': { id: '1080', label: '1080p', height: 1080 },
  '1440': { id: '1440', label: '1440p', height: 1440 },
  '2160': { id: '2160', label: '4K (2160p)', height: 2160 },
  '4320': { id: '4320', label: '8K (4320p)', height: 4320 },
};

function getProfile(id) {
  const p = PROFILES[id];
  if (!p) throw new Error(`Unknown DLSS profile: ${id}`);
  return p;
}

function getQuality(id) {
  const q = QUALITY_MODES[id];
  if (!q) throw new Error(`Unknown quality mode: ${id}`);
  return q;
}

module.exports = { PROFILES, QUALITY_MODES, OUTPUT_PRESETS, getProfile, getQuality };
