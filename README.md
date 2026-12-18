# DLSS Playground

Drop in a video or image, run it through **DLSS 3, 4, 4.5 or 5-style** upscaling, frame generation and neural rendering, **once or hundreds of times over**, and export the passes you want.

![DLSS Playground](docs/screenshot.png)

## Download

Get the Windows installer (`DLSS-Playground-Setup-x.y.z-x64.exe`) from the [**Releases** page](https://github.com/Noxel43/DLSS-Playground/releases/latest). A Linux AppImage is there too.

> The installer isn't code-signed, so Windows SmartScreen may show "Windows protected your PC". Click **More info → Run anyway**.

## What it does

| | DLSS 3 | DLSS 4 | DLSS 4.5 | DLSS 5 |
|---|---|---|---|---|
| Super Resolution | CNN-class (`realesr-animevideov3`) | Transformer-class (`realesrgan-x4plus`) | Heavier 2nd-gen (`x4plus` + TTA) | same as 4.5 |
| Frame Generation | 2x | up to 4x (Multi Frame Gen) | up to 6x | up to 6x |
| Neural Rendering | – | – | – | ✔ AI relighting / tone / materials, strength slider |

* **Quality modes:** DLAA (100%), Quality (66.7%), Balanced (58%), Performance (50%), Ultra Performance (33.3%). Each pass renders the frame at that internal resolution, then the AI reconstructs it at the output resolution (same as source, 720p, 1080p, 1440p, 4K or 8K).
* **Passes:** run it 1–500 times. Each pass feeds the previous pass's output back in, so you can watch the AI "hallucinate" over generations.
* **Pick what to export:** *Final only*, *Every pass*, or *Pick passes* (click numbers or type `1, 3, 5-10`). There are quick presets for first + last, odd, every 5th and powers of two.
* **Frame generation over many passes:**
  * **Boost:** pass 1 multiplies the frame rate (for example 30 → 120 fps with 4x); later passes drop back to the rendered frames and regenerate the in-between ones.
  * **Round-trip:** every pass drops frames and regenerates them, so the frame rate stays the same as the source.
* **Compare:** wipe slider, side-by-side, 1:1 pixel zoom, and synced playback against the source. You can also export a side-by-side (source | result) file.
* **Save:** each export has **Save as…** and **Show in folder**. Files also go to `Videos\DLSS Playground\<clip>_<version>_<time>\` (you can change the folder).
* **Other options:** H.264/H.265, or NVENC on RTX cards, CRF quality, trim start/length, GPU picker, and a Classic (FFmpeg-only) engine for PCs without a Vulkan GPU.

## Important: this isn't NVIDIA's actual DLSS

Real DLSS can't be run on a video file. It's built into games through NVIDIA's SDK and needs data only the game engine has: per-pixel **motion vectors, depth buffers and camera jitter**. There's no NVIDIA tool that takes a finished MP4 through DLSS.

So each preset copies that DLSS generation's **feature set** using the best open-source equivalents, all running locally on your GPU:

* **Super Resolution:** [Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN) (ncnn / Vulkan)
* **Frame Generation:** [RIFE](https://github.com/nihui/rife-ncnn-vulkan) v4 / v4.6 (ncnn / Vulkan, supports any multiplier)
* **Neural Rendering (DLSS 5):** an FFmpeg relight chain (soft bloom, tone, vibrance, contrast-adaptive sharpening). DLSS 5's real model is guided by the game's 3D scene data, which a video doesn't have.

Vulkan means the AI engine works on NVIDIA, AMD and Intel GPUs. An RTX card is fastest.

If you want NVIDIA's own video AI: **RTX Video Super Resolution** (NVIDIA app → Video settings) upscales video during playback in Chrome, Edge, Firefox and VLC, but it can't export a file.

## Performance tips

* AI upscaling is heavy. A 1080p output with the `x4plus` model can run below real time even on an RTX 4080 or 5080, and **TTA (DLSS 4.5/5 default) is about 8x slower**. Turn it off under *Advanced* for long clips.
* Use **Advanced → Length** to test a few seconds before committing to a 100-pass run.
* Frames are processed in chunks, so temp disk use stays bounded. You still need a few GB free in `%TEMP%` for 4K.
* Use **NVENC** encoders on RTX cards for faster encoding.

## Build from source

Requires Node.js 22.

```bash
git clone https://github.com/Noxel43/DLSS-Playground.git
cd DLSS-Playground
npm install
npm run fetch-engines   # downloads Real-ESRGAN + RIFE for your OS into ./engines
npm start               # run the app
npm test                # smoke tests (use mock engines, no GPU needed)
npm run dist:win        # build the Windows installer into ./dist
```

### Command line

```bash
node src/cli.js clip.mp4 --profile dlss5 --quality performance --fg 4 --passes 10 --export 1,5,10 --sbs
```

Options: `--profile dlss3|dlss4|dlss45|dlss5`, `--quality dlaa|quality|balanced|performance|ultra`, `--output source|720|1080|1440|2160|4320`, `--engine ai|classic`, `--fg 1-6`, `--fg-mode boost|roundtrip`, `--neural 0-100`, `--tta on|off`, `--passes N`, `--export final|all|1,3,5-7`, `--sbs`, `--encoder h264|h265|h264_nvenc|hevc_nvenc`, `--crf N`, `--start S`, `--duration S`, `--gpu ID`, `--out DIR`.

## Releasing

Push a tag like `v1.0.1`. GitHub Actions builds the Windows installer and Linux AppImage and attaches them to a GitHub Release. Pushes to `main` build test installers, available as workflow artifacts.

## Licence

MIT. Bundled third-party software is listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Not affiliated with NVIDIA. DLSS is an NVIDIA trademark.
