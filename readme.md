<div align="center">
  <img src="images/main.png" alt="ffinflow main interface" width="220" />
  <br/>
  <img src="images/player.png" alt="ffinflow player interface" width="560" />

  <br/><br/>

  <a href="https://github.com/skonester/ffinflow/releases/latest"><img src="https://img.shields.io/github/v/release/skonester/ffinflow?label=Latest%20Release&style=flat-square" alt="Latest Release" /></a>
  <a href="https://github.com/skonester/ffinflow/releases/latest"><img src="https://img.shields.io/github/downloads/skonester/ffinflow/total?label=Downloads&style=flat-square" alt="Total Downloads" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPL--3.0-red?style=flat-square" alt="GPLv3 License" /></a>
  <a href="https://github.com/skonester/ffinflow/releases"><img src="https://img.shields.io/badge/Platforms-Windows%20%7C%20Linux-blue?style=flat-square" alt="Windows and Linux" /></a>

  <br/><br/>

  <img src="GPL3.png" alt="GPLv3" />
  <a href="https://github.com/skonester/ffinflow/releases">
    <img src="https://img.shields.io/badge/Download-ffinflow%20for%20Windows-0078d4?style=for-the-badge&logo=windows&logoColor=white" alt="Download ffinflow for Windows" />
  </a>
  <a href="https://github.com/skonester/ffinflow/releases">
    <img src="https://img.shields.io/badge/Download-Linux%20Flatpak-4a86cf?style=for-the-badge&logo=flatpak&logoColor=white" alt="Download ffinflow for Linux as a Flatpak" />
  </a>

</div>

# ffinflow

A desktop media player and downloader for **Windows and Linux**, built with Electron and FFmpeg. Familiar menus and bottom playback controls keep the interface simple, while the bundled media tools prepare incompatible files for playback.

> Independent open-source project. Not affiliated with Microsoft or Windows Media Player — just inspired by that simple, no-gestures-required layout.

---

### 🚀 Features

- Windows installer and Linux x86_64 Flatpak releases
- Traditional menus and bottom playback controls that auto-hide when inactive, including in fullscreen
- Automatic media preparation: remux compatible streams, convert unsupported audio, or re-encode video when needed
- Compatible video is kept without re-encoding wherever possible, and audio channel counts are preserved
- Drag-and-drop playlist with shuffle, repeat, and reordering
- External and embedded subtitles with adjustable delay, and switching between audio tracks
- Seek-bar thumbnails, album art, and an **Up next** prompt for the following episode
- Detailed media info overlay (press **I**): codec profiles, bit depth, color space, HDR, encoder and its settings, audio and subtitle tracks, chapters, and live playback statistics
- 18 built-in visual themes, with **Tokyo Night** as the default
- Remembers playback position, volume, and playlist between sessions
- **Convert Media** for video and audio exports (H.264, AV1, MP3, FLAC and more), including **keep-original-codecs MP4/MKV** that change the container in seconds, presets and quality settings, and a preview of which tracks will be copied or re-encoded. See [Convert Media](#-convert-media)
- Built-in yt-dlp downloader: open the download icon in the bottom controls or **File → Download Media...**, choose video/audio options, track progress, pause or resume jobs, and browse downloaded files
- Optional video/audio file associations in the Windows installer

### 📥 Installation

Download the asset for your platform from [GitHub Releases](https://github.com/skonester/ffinflow/releases):

| Platform | Package |
| :--- | :--- |
| Windows, 64-bit | `ffinflow Setup VERSION.exe` |
| Linux, x86_64 | `ffinflow-VERSION-x86_64.flatpak` |

The release packages include FFmpeg, FFprobe, and yt-dlp. You do not need a separate Node.js or FFmpeg installation to use the player.

#### Windows

Run the `.exe` installer. You can choose the installation directory and which video/audio file types ffinflow offers to open. Use Windows **Default apps** to choose it as your default player.

#### Linux (Flatpak)

Install Flatpak using the [setup instructions for your distribution](https://flatpak.org/setup/), then download the `.flatpak` bundle from GitHub Releases. Flathub supplies the shared runtime used by the app.

From the directory containing the downloaded bundle, replace `VERSION` with the downloaded release's version:

```bash
flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
flatpak install --user --or-update --bundle "./ffinflow-VERSION-x86_64.flatpak"
flatpak run com.ffinflow.mediaplayer
```

After installation, ffinflow is also available from your desktop's application launcher. The first install may download the required shared runtime. To update a GitHub bundle installation, download the newer `.flatpak` and run the install command again with its filename. See the [Flatpak command reference](https://docs.flatpak.org/en/latest/flatpak-command-reference.html) for installation options.

The Flatpak package supports Wayland and X11 and has access to your home directory and the common removable-drive mount locations `/media`, `/run/media`, and `/mnt`.

### 🎞 Supported Formats

| Type | Extensions |
| :--- | :--- |
| Video | `.mp4` `.mkv` `.avi` `.webm` `.mov` `.flv` `.m4v` `.3gp` `.wmv` `.ts` `.mpg` `.mpeg` `.ogv` `.vob` |
| Audio | `.mp3` `.wav` `.ogg` `.aac` `.m4a` `.flac` `.wma` `.opus` |
| Subtitles | `.srt` `.vtt` `.ass` `.ssa` `.sub` |

MP4, MKV, MOV and WebM files play directly when their codecs are supported, without making a copy. Playback depends on the file's container, codecs, and the system's decoding capabilities. The bundled FFmpeg engine prepares incompatible files before playback. For example, E-AC3 or DTS audio can be converted while compatible HEVC video is retained.

Prepared files are saved **beside the original** as `<name>_FIXED.mp4`. If that name is occupied, a number is added. The original file is preserved, and validated conversions are reused when reopening it. A small `.ffinflow.json` sidecar records the conversion. If the folder is read-only, the copy goes to ffinflow's own cache folder instead (up to 20 GB, oldest copies removed first).

### 🔄 Convert Media

Open **File → Convert Media...** (Ctrl+Shift+V), pick a file and an output format, then press **Convert**. The file playing now is selected automatically.

#### New in 1.6.0

- **MKV and MOV play directly** when their codecs are supported (such as HEVC, AV1 or VP9 with AAC or Opus), so they start at once and no copy is made.
- **Faster E-AC3, AC3 and DTS conversion**: the file is written once instead of twice, and sound from lossy tracks is stored as 16-bit FLAC. A 2 h 18 min film went from 3 min 19 s to 26 s on our test PC.
- **Playback that recovers**: if preparing a file fails, ffinflow retries with safer settings, and re-encodes the video only as a last resort. Video your PC cannot decode (such as HEVC without hardware support) is converted automatically. Preparation can be cancelled, and stops when you switch files.
- **Audio tracks**: choose between a file's audio tracks in the subtitle menu.
- **Subtitles**: embedded tracks load when you pick one, so files open faster. ASS, SSA and text-based SUB files work, and changing the delay no longer drifts or loses cue positions.
- **Seek-bar thumbnails, album art and Up next**: preview a position before you jump, see cover art for music, and continue with the next episode in the folder.
- **Full Media Info overlay**: press **I** for codec profile and level, bit depth, color space, HDR details, encoder settings, every audio and subtitle track, clickable chapters, and whether the original or a converted copy is playing.
- **Keyboard shortcuts act once**, and typing in a text field no longer controls playback.
- **Graphics card encoding**: optional in Convert Media for H.264 (NVIDIA, Intel, AMD). A subtitle or audio track that cannot be copied no longer causes the whole video to be re-encoded.
- **Faster downloads**: MP4 downloads keep the original quality without re-encoding. Pick **H.264 MP4** if you need it for older devices. Finished files can be played or added to the playlist, and there is a **Settings & Log** tab.
- **Updates ask first**: nothing is downloaded before you agree.
- **Set as Default Player** no longer alters protected Windows settings; you make the final choice in Windows Settings.
- **Faster start and large folders**: the window appears sooner, and folders with hundreds of files open without a freeze.

#### New in 1.5.8

- **Faster, freeze-free first launch**: removed aggressive Chromium GPU flags (`ignore-gpu-blacklist`, `enable-zero-copy`, `enable-native-gpu-memory-buffers`, `enable-hardware-overlays`, unconditional `force_high_performance_gpu`) that could stall multi-GPU and DisplayLink USB setups on startup. Also merged `enable-features` into a single switch (with `VaapiVideoDecoder` scoped to Linux only), removed the invalid `powerPreferences` option, and waited for `ready-to-show` before displaying the main window.
- **Hardware Acceleration options screen**: **Help → Hardware Acceleration...** now opens a settings dialog displaying your detected GPU and letting you choose between **Safe / Automatic (Recommended)**, **High Performance (Discrete GPU)**, and **Software Only (Off)**, with **Save & Restart** or **Save (Restart Later)**.
- **Unified release workflow**: consolidated Windows and Linux CI releases into `.github/workflows/release.yml` so both builds run in parallel and publish together under a single release.

#### New in 1.5.7

- **Built-in `yt-dlp` updater**: the Download Media modal now shows the active `yt-dlp` version and includes an **Update yt-dlp** button that checks GitHub releases, verifies the SHA-256 checksum, and installs updates into a writable user folder so updates work even on read-only installs.
- **Updated `yt-dlp`**: bumped the bundled `yt-dlp` engine from `2026.11.23` to `2026.12.12`.
- **Maintenance & dependency updates**: updated patch/minor dependencies (`electron`, `electron-log`, `electron-updater`, `mediainfo.js`, `@types/node`) and cleaned up minor TypeScript issues in the downloader modules.

#### New in 1.5.6

- **Keep original codecs (fast)**: two new output formats, MP4 and MKV, that change only the container and copy the video and audio untouched. A 2-hour 1080p HEVC movie takes seconds instead of the better part of an hour.
- **"What will happen" box**: before you convert, the dialog lists every track and says whether it will be **copied** (fast) or **re-encoded** (slow), and why.
- **Settings**: optional presets and controls for resolution, quality, encoding speed, audio bitrate, channels, sample rate, volume, and removing audio.
- **Detailed progress**: speed, frames per second, current file size, time elapsed, and time remaining.
- **Stop keeps your work**: stopping keeps the dialog open with your file and settings, and leaves no half-written file. An existing file is replaced only once the new one is complete.
- **More reliable output**: every audio track and compatible subtitles are kept. 10-bit or odd-sized video becomes a standard 8-bit H.264 that plays everywhere, and MKV (AV1) no longer fails on 5.1 surround audio.

#### Fast copy: how to get a quick conversion

Re-encoding (compressing the video again) is what makes a conversion slow. **Fast copy** skips it by copying a track as it is, which takes seconds and loses no quality. Whether that can happen depends on the **output format you choose**:

| Output format | Video is copied when the source is… | Audio is copied when the source is… |
| :--- | :--- | :--- |
| **MP4 – keep original codecs (fast)** | H.264, HEVC (H.265), AV1, VP9, MPEG-4 | AAC, MP3, AC3, E-AC3 (DDP), Opus, FLAC, ALAC |
| **MKV – keep original codecs (fast)** | anything | anything |
| MP4 / MKV / MOV Video | 8-bit H.264 only | AAC only |
| MKV Video (AV1) | AV1 only | Opus only |
| Audio formats (MP3, FLAC…) | — | already in that format |

The standard **MP4 / MKV / MOV Video** formats always produce H.264 + AAC so the result plays on any device. A file that is already HEVC, AV1, VP9, or 10-bit is therefore re-encoded, **even with Fast copy turned on**. For example, a typical `1080p x265 10bit DDP5.1` movie converted to **MP4 Video** is fully re-encoded (about 40 minutes for a 2-hour film on a mid-range PC). Converted to **MP4 – keep original codecs**, it finishes in seconds.

**To get a fast copy:**

1. Choose **MP4 – keep original codecs (fast)** or **MKV – keep original codecs (fast)**. Pick MKV if the source has tracks MP4 can't hold (for example DTS or TrueHD audio, or image-based subtitles).
2. Leave **Settings → Resolution** on *Original* and **Quality** on anything other than *Smaller file*. Shrinking a video always requires a re-encode.
3. Leave the audio settings (bitrate, channels, sample rate, volume) on *Automatic / Original / Unchanged*.
4. For the standard formats, keep **Settings → Fast copy when possible** ticked. It is on by default. The keep-original formats always copy and don't show this option.

Check the box under the format list before pressing Convert. **⚡ Fast copy: nothing is re-encoded** means it will finish quickly. Otherwise each re-encoded track shows the reason, and the box suggests a keep-original format when that would avoid it.

> A copied file keeps its original codecs, so the device that plays it must support them. HEVC needs HEVC support, and E-AC3 or DTS audio isn't supported by every player. ffinflow itself plays these files; it converts unsupported audio automatically when the file is opened.

#### Settings

Click **▸ Settings** in the dialog. Every setting is optional; with the defaults the quality is the same as earlier versions.

| Setting | What it does |
| :--- | :--- |
| Preset | One-click combinations: *Standard*, *Web (1080p)*, *Smaller file (720p)*, *High quality*; for audio formats *Standard*, *Speech / podcast*, *Hi-Fi* |
| Resolution | Original, 1080p, 720p, or 480p. Limits the shorter side, so portrait videos work too, and never upscales |
| Quality | High (larger file), Standard, or Smaller file |
| Encoding speed | Faster, Balanced, or Slower (smaller file at the same quality) |
| Remove audio | Saves the video with no sound |
| Audio bitrate / Channels / Sample rate / Volume | Bitrate 128–320 kbps, stereo or mono downmix, 44.1 or 48 kHz, volume −6 to +6 dB |
| Fast copy when possible | Copies tracks that are already in the target format (see above) |

### ⌨️ Keyboard Shortcuts

| Key | Action | Key | Action |
| :--- | :--- | :--- | :--- |
| Space | Play / Pause | M | Mute / unmute |
| F | Toggle fullscreen | S | Toggle shuffle |
| Escape | Exit fullscreen | L | Toggle repeat |
| ←  / → | Seek ±10s | I | Toggle media info |
| Ctrl+← / Ctrl+→ | Previous / Next track | T | Toggle playlist |
| ↑ / ↓ | Volume up / down | 0-9 | Seek to 0%-90% |
| Ctrl+O | Open files | Ctrl+Shift+O | Open folder |
| Ctrl+Shift+D | Download media | Ctrl+Shift+V | Convert media |

### 🔧 Build from source

Use Node.js **26.13.1 LTS**, pinned in [.nvmrc](.nvmrc), for development and builds. Both release workflows use this file. With nvm, run `nvm install` and `nvm use` after cloning; with nvm-windows, pass `26.13.1` to both commands.

The current app uses **Electron 45.3.2**, which bundles **Node.js 24.22.2** for the shipped runtime. Development Node.js and Electron's embedded runtime are managed separately.

#### Windows build

Install Git with Git LFS and the Node.js version above. Git LFS retrieves the full Windows FFmpeg/FFprobe binaries tracked by this repository.

```powershell
git lfs install
git clone https://github.com/skonester/ffinflow.git
cd ffinflow
git lfs pull
npm ci
npm test
npm run build -- --publish never
```

The Windows installer is written to `dist/`. If the full binaries need to be fetched again, run `powershell -ExecutionPolicy Bypass -File .\fetch-ffmpeg.ps1` before building; the full build supplies encoders such as `libsvtav1` used by AV1 conversion.

#### Linux Flatpak build

Install Git, Node.js, `flatpak`, `flatpak-builder`, `curl`, `tar`, and `xz` using your distribution's packages. Install the runtime, SDK, and Electron BaseApp used by the current build configuration:

```bash
flatpak remote-add --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
flatpak install flathub org.freedesktop.Platform//24.08 org.freedesktop.Sdk//24.08 org.electronjs.Electron2.BaseApp//24.08

GIT_LFS_SKIP_SMUDGE=1 git clone https://github.com/skonester/ffinflow.git
cd ffinflow
npm ci
bash fetch-linux-binaries.sh
npm run build -- --linux flatpak --x64 --publish never
```

The fetch script installs the Linux GPL FFmpeg/FFprobe binaries and a pinned yt-dlp binary, verifies their checksums, and removes Windows executables from the binary directories. The resulting `.flatpak` bundle is written to `dist/`.

To run the media tests on Linux after fetching the binaries:

```bash
FFINFLOW_FFMPEG="$PWD/ffmpeg-binaries/ffmpeg" \
FFINFLOW_FFPROBE="$PWD/ffmpeg-binaries/ffprobe" \
npm test
```

Run `npm start` to launch the development player after preparing the binaries for your platform.

The unified [release workflow](.github/workflows/release.yml) builds the Windows installer and Linux Flatpak in parallel (including the container-specific setup used in CI), then attaches both artifacts and publishes the GitHub release once both builds succeed.

### 📄 License

GNU General Public License v3.0 (or later). See [LICENSE](LICENSE).

Portions of the codebase include MIT-licensed code. See
[NOTICE](docs/NOTICE) for the contributor and source attributions and
[LICENSE-MIT](docs/LICENSE-MIT) for the MIT copyright and permission notices.
The built-in downloader also bundles
[yt-dlp](https://github.com/yt-dlp/yt-dlp) (Unlicense).
