import { MediaPreparationService } from "./media/preparation-service";
import { MediaProbeService } from "./media/probe-service";
import { MediaInfoService } from "./media/media-info-service";
import { SubtitleService } from "./media/subtitle-service";
import { ThumbnailService } from "./media/thumbnail-service";
import { ConversionCancelledError, ConvertService } from "./media/convert-service";
import { isConvertFormat, normalizeConvertOptions } from "./media/convert-plan";
import { dialogExtensions, isMediaFile, MEDIA_EXTENSIONS, SUBTITLE_EXTENSIONS } from "./media/extensions";
import { DownloaderStore } from "./downloader/store";
import { DownloadEngine } from "./downloader/engine";
import { registerDownloaderIpc } from "./downloader/ipc";
import { registerWindowIpc } from "./window-ipc";
const { app, BrowserWindow, ipcMain, dialog, Menu } = require("electron");
const { existsSync } = require("fs");
const path = require("path");
const { fileURLToPath } = require("url");
const log = require("electron-log");
const store = require("./modules/store");
const createMenuTemplate = require("./menu-template");

// Tracks whether the current update check was user-initiated (Help menu
// click) vs. the silent background check on every launch, so routine
// "checking..." / "up to date" noise only shows up for the manual one.
const updateCheckState = { manual: false };

// ==============================================================================
// AGENT: MEMORY PURGE PROTOCOL
// ==============================================================================
if (process.env.DEBUG_PURGE === 'true') {
  store.delete('lastFile');
  console.log("Agent: Debug Purge active. Memory cleared.");
}

type HardwareAccelerationMode = "auto" | "high-performance" | "off";

function resolveHardwareAccelerationMode(): HardwareAccelerationMode {
  const saved = store.get("hardwareAccelerationMode");
  if (saved === "auto" || saved === "high-performance" || saved === "off") return saved;
  return store.get("hardwareAcceleration", true) === false ? "off" : "auto";
}

const activeHardwareAccelerationMode: HardwareAccelerationMode = resolveHardwareAccelerationMode();

if (activeHardwareAccelerationMode === "off") {
  app.disableHardwareAcceleration();
} else {
  const enableFeatures = ["PlatformHEVCDecoderSupport"];
  if (process.platform === "linux") enableFeatures.push("VaapiVideoDecoder");
  app.commandLine.appendSwitch("enable-features", enableFeatures.join(","));

  if (activeHardwareAccelerationMode === "high-performance") {
    app.commandLine.appendSwitch("force_high_performance_gpu");
    app.commandLine.appendSwitch("enable-gpu-rasterization");
    app.commandLine.appendSwitch("enable-accelerated-video-decode");
  }
}

log.transports.file.level = "debug";

// ==============================================================================
// AGENT: FFMPEG & FFPROBE DIRECT TARGET CONFIGURATION
// ==============================================================================
// Windows ships .exe binaries; Linux (flatpak) ships extensionless ones.
const EXE_SUFFIX = process.platform === 'win32' ? '.exe' : '';

const FFMPEG_DIR = app.isPackaged
    ? path.join(process.resourcesPath, 'ffmpeg-binaries')
    : path.join(__dirname, '..', 'ffmpeg-binaries');

const FFMPEG_PATH = path.join(FFMPEG_DIR, `ffmpeg${EXE_SUFFIX}`);
const FFPROBE_PATH = path.join(FFMPEG_DIR, `ffprobe${EXE_SUFFIX}`);

// Every feature that inspects a file shares these results.
const probes = new MediaProbeService(FFPROBE_PATH);

// ==============================================================================
// AGENT: DOWNLOADER ENGINE (yt-dlp) CONFIGURATION
// ==============================================================================
const YTDLP_PATH = app.isPackaged
    ? path.join(process.resourcesPath, 'ytdlp-binaries', `yt-dlp${EXE_SUFFIX}`)
    : path.join(__dirname, '..', 'ytdlp-binaries', `yt-dlp${EXE_SUFFIX}`);

const YTDLP_UPDATE_PATH = path.join(app.getPath('userData'), 'ytdlp-binaries', `yt-dlp${EXE_SUFFIX}`);

let downloadEngine: DownloadEngine | undefined;

function initDownloader(): void {
  const downloaderStore = new DownloaderStore();
  downloadEngine = new DownloadEngine(
    downloaderStore,
    { ytDlpPath: YTDLP_PATH, ytDlpUpdatePath: YTDLP_UPDATE_PATH, ffmpegDir: path.dirname(FFMPEG_PATH), ffprobePath: FFPROBE_PATH },
    (job) => sendToWindow('downloader:job-changed', job),
    (entry) => sendToWindow('downloader:log', entry)
  );
  registerDownloaderIpc(() => mainWindow, downloaderStore, downloadEngine);
}

let mainWindow;
registerWindowIpc(ipcMain, () => mainWindow);

/** Sends to the page if it still exists; background work can finish after the window has closed. */
function sendToWindow(channel, ...args) {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
  mainWindow.webContents.send(channel, ...args);
}

/** Accepts plain, quoted and file:// paths. */
function normalizeMediaPath(filePath) {
  if (typeof filePath !== "string") return "";
  const unquoted = filePath.replace(/^"(.*)"$/, "$1");
  if (!unquoted.startsWith("file:")) return unquoted;
  try {
    return fileURLToPath(unquoted);
  } catch (_) {
    return unquoted;
  }
}

function cleanDisposition(disposition) {
  if (!disposition) return {};
  return Object.fromEntries(
    Object.entries(disposition).filter(([, value]) => Boolean(value)),
  );
}

function mapStreamForDisplay(stream) {
  return {
    index: stream.index,
    type: stream.codec_type,
    codec: stream.codec_name || "unknown",
    codecLongName: stream.codec_long_name || "",
    profile: stream.profile || "",
    width: stream.width,
    height: stream.height,
    pixFmt: stream.pix_fmt,
    sampleRate: stream.sample_rate,
    channels: stream.channels,
    channelLayout: stream.channel_layout,
    language: stream.tags?.language,
    title: stream.tags?.title,
    bitRate: stream.bit_rate,
    frameRate: stream.avg_frame_rate || stream.r_frame_rate,
    disposition: cleanDisposition(stream.disposition),
  };
}

function formatProbeInfo(filePath, metadata) {
  const streams = metadata.streams || [];
  return {
    filePath,
    format: {
      title: metadata.format?.tags?.title || metadata.format?.tags?.TITLE || "",
      artist: metadata.format?.tags?.artist || metadata.format?.tags?.ARTIST || "",
      name: metadata.format?.format_name || "",
      longName: metadata.format?.format_long_name || "",
      duration: metadata.format?.duration,
      bitRate: metadata.format?.bit_rate,
      size: metadata.format?.size,
    },
    video: streams.filter((stream) => stream.codec_type === "video").map(mapStreamForDisplay),
    audio: streams.filter((stream) => stream.codec_type === "audio").map(mapStreamForDisplay),
    subtitles: streams.filter((stream) => stream.codec_type === "subtitle").map(mapStreamForDisplay),
  };
}

// ==============================================================================
// AGENT: MEDIA COMPATIBILITY PRE-FLIGHT
// ==============================================================================

let preparationService: MediaPreparationService | undefined;
// Declared up here (and created on first use) because "before-quit" can fire while this
// module is still loading: a second instance calls app.quit() during startup.
let convertService: ConvertService | undefined;
const subtitleService = new SubtitleService(FFMPEG_PATH);
const mediaInfoService = new MediaInfoService();
const thumbnailService = new ThumbnailService(FFMPEG_PATH);
let preparationRequest = 0;
let activePreparationPath = "";

function getPreparationService(): MediaPreparationService {
  preparationService ??= new MediaPreparationService({
    ffmpegPath: FFMPEG_PATH,
    ffprobePath: FFPROBE_PATH,
    probes,
    cacheDir: path.join(app.getPath("userData"), "media-cache"),
    onRetry: (message) => log.warn(message),
    onEvent: (event, sourcePath) => {
      if (activePreparationPath !== sourcePath) return;
      if (event.type === "status") sendToWindow("transcode-status", event.message);
      else sendToWindow("transcode-progress", event.percent);
    },
  });
  return preparationService;
}

async function prepareForPlayback(input: unknown, mode: { force: boolean; repack: boolean }): Promise<string> {
  if (typeof input !== "string" || !input.trim()) throw new Error("A media file path is required.");
  const filePath: string = path.resolve(normalizeMediaPath(input));
  const request = ++preparationRequest;
  activePreparationPath = filePath;
  const service = getPreparationService();
  // The user moved on to this file, so stop converting the previous one.
  service.cancel(filePath);
  subtitleService.cancel();
  try {
    return await service.prepare(filePath, mode);
  } catch (error) {
    if (!/cancelled/.test(error instanceof Error ? error.message : "")) log.error("Media preparation failed:", error);
    throw error;
  } finally {
    if (request === preparationRequest) sendToWindow("transcode-complete", true);
  }
}

app.on("before-quit", () => { probes.dispose(); subtitleService.cancel(); thumbnailService.dispose(); preparationService?.dispose(); convertService?.dispose(); void downloadEngine?.shutdown(); });

// ==============================================================================
// AGENT: OS-LEVEL INTAKE ROUTING
// ==============================================================================
// Files wait here until the page says its listeners exist.
let filesToOpen: string[] = [];
let rendererReady = false;

function openMediaFiles(filePaths: string[]) {
  filesToOpen.push(...filePaths);
  if (!rendererReady || !filesToOpen.length) return;
  sendToWindow("files-opened", filesToOpen);
  filesToOpen = [];
}

ipcMain.on("renderer-ready", (event) => {
  if (event.sender !== mainWindow?.webContents) return;
  rendererReady = true;
  openMediaFiles([]);
});

/** @param directory relative names on a command line belong to the folder it was started from. */
function mediaFilesFromArguments(args: string[], directory: string): string[] {
  return args
    .filter((arg) => !arg.startsWith("--"))
    .map((arg) => path.resolve(directory, normalizeMediaPath(arg)))
    .filter((filePath) => isMediaFile(filePath) && existsSync(filePath));
}

// Windows and Linux both pass the file to open on the command line.
if (process.platform !== "darwin") {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
  } else {
    app.on("second-instance", (_event, commandLine, workingDirectory) => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      }
      openMediaFiles(mediaFilesFromArguments(commandLine.slice(1), workingDirectory));
    });
    openMediaFiles(mediaFilesFromArguments(process.argv.slice(1), process.cwd()));
  }
} else {
  app.on("open-file", (event, filePath) => {
    event.preventDefault();
    openMediaFiles([normalizeMediaPath(filePath)]);
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    show: false,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      devTools: !app.isPackaged,
      webSecurity: false, // <-- Added to allow local file loading via file:///
      enableBlinkFeatures: "AudioVideoTracks", // Lets the page switch between audio tracks
    },
    autoHideMenuBar: false,
    frame: true,
  });

  const createdWindow = mainWindow;
  let shown = false;
  const showWindowOnce = () => {
    if (shown || createdWindow.isDestroyed()) return;
    shown = true;
    createdWindow.show();
  };
  createdWindow.once("ready-to-show", showWindowOnce);
  setTimeout(showWindowOnce, 2000);
  createdWindow.on("closed", () => {
    if (mainWindow === createdWindow) {
      mainWindow = null;
      rendererReady = false;
    }
  });

  createdWindow.on("enter-full-screen", () => onFullscreenChanged(createdWindow, true));
  createdWindow.on("leave-full-screen", () => onFullscreenChanged(createdWindow, false));

  if (app.isPackaged) {
    mainWindow.webContents.on("devtools-opened", () => {
      mainWindow.webContents.closeDevTools();
    });
  }

  const menuTemplate = createMenuTemplate(mainWindow, () => checkForUpdates(true));
  const menu = Menu.buildFromTemplate(menuTemplate);
  Menu.setApplicationMenu(menu);

  // A reloaded page has to say again that it is listening.
  createdWindow.webContents.on("did-start-loading", () => { rendererReady = false; });
  mainWindow.loadFile("index.html");

  mainWindow.webContents.on("did-finish-load", () => {
    const pendingUpdateVersion = store.get("pendingUpdateVersion");
    if (pendingUpdateVersion) {
      store.delete("pendingUpdateVersion");
      showPostUpdateReleaseNotes(pendingUpdateVersion);
    }
  });
}

function onFullscreenChanged(window, fullscreen: boolean) {
  window.setMenuBarVisibility(!fullscreen);
  window.setAutoHideMenuBar(fullscreen);
  sendToWindow("window:fullscreen-changed", fullscreen);
}

ipcMain.handle("hw-accel:get-settings", () => ({
  mode: resolveHardwareAccelerationMode(),
  activeMode: activeHardwareAccelerationMode,
  platform: process.platform,
}));

ipcMain.handle("hw-accel:set-mode", (_event, mode: unknown, restartNow = false) => {
  if (mode !== "auto" && mode !== "high-performance" && mode !== "off") {
    throw new Error("Invalid hardware acceleration mode.");
  }
  store.set("hardwareAccelerationMode", mode);
  // From here on the mode decides; the setting of older versions is no longer read.
  store.delete("hardwareAcceleration");
  if (restartNow) {
    app.relaunch();
    app.exit();
  }
  return { mode, activeMode: activeHardwareAccelerationMode };
});

app.whenReady().then(() => {
  // Handlers first: the page can ask for them as soon as it loads.
  initDownloader();
  createWindow();
  // The updater takes about 70 ms to load, so that waits until the window has been up for a while.
  if (app.isPackaged) setTimeout(() => { checkForUpdates(false).catch(() => { /* logged by its error event */ }); }, 3000);
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

let updater;
let downloadingUpdate = false;

/** Loads electron-updater on first use and attaches its listeners exactly once. */
function getUpdater() {
  if (updater) return updater;
  const { autoUpdater } = require("electron-updater");
  autoUpdater.logger = log;
  // Without this the download starts before the user has answered "download it now?".
  autoUpdater.autoDownload = false;

  autoUpdater.on("checking-for-update", () => {
    if (updateCheckState.manual) sendToWindow("update-message", "Checking for updates...");
  });
  autoUpdater.on("update-not-available", () => {
    if (updateCheckState.manual) sendToWindow("update-message", "You are using the latest version.");
  });
  autoUpdater.on("update-available", offerUpdate);
  autoUpdater.on("download-progress", (progress) => sendToWindow("update-progress", progress.percent));
  autoUpdater.on("update-downloaded", offerInstall);
  autoUpdater.on("error", (err) => {
    log.error("Update error:", err);
    // Failed checks are quiet, or shown by the menu when the user asked for one.
    if (downloadingUpdate) sendToWindow("update-error", err.message);
    downloadingUpdate = false;
  });
  updater = autoUpdater;
  return updater;
}

async function checkForUpdates(manual: boolean): Promise<void> {
  if (manual) updateCheckState.manual = true;
  try {
    if (!app.isPackaged) {
      if (manual) sendToWindow("update-message", "Updates are only available in the installed app.");
      return;
    }
    await getUpdater().checkForUpdates();
  } finally {
    if (manual) updateCheckState.manual = false;
  }
}

async function offerUpdate({ version, releaseNotes: notes }) {
  let releaseNotes = "No release notes available";
  if (typeof notes === "string") releaseNotes = notes;
  else if (Array.isArray(notes)) releaseNotes = notes.map((note) => `${note.version}\n${note.note}`).join("\n\n");
  // The dots in a version would otherwise nest: releaseNotes -> 1 -> 6 -> 0.
  store.set("releaseNotes", { [version]: releaseNotes });

  if (!mainWindow) return;
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: "info",
    title: "Update Available",
    message: `Version ${version} is available.`,
    detail: `Release Notes:\n${plainText(releaseNotes)}\n\nWould you like to download it now?`,
    buttons: ["Yes", "No"],
    cancelId: 1,
    defaultId: 0,
  });
  if (response !== 0) return;
  downloadingUpdate = true;
  sendToWindow("update-message", "Downloading update...");
  getUpdater().downloadUpdate().catch(() => { /* reported by the error event */ });
}

async function offerInstall({ version }) {
  downloadingUpdate = false;
  if (!mainWindow) return;
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: "info",
    title: "Update Ready",
    message: "Update downloaded. Would you like to install it now? The application will restart.",
    detail: 'If you choose "No", the update will be installed the next time you restart the application.',
    buttons: ["Yes", "No"],
    cancelId: 1,
    defaultId: 1,
  });
  if (response !== 0) return;
  store.set("pendingUpdateVersion", version);
  getUpdater().quitAndInstall(false, true);
}

/** GitHub sends release notes as HTML. */
function plainText(html: string): string {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

function showPostUpdateReleaseNotes(version) {
  const saved = store.get("releaseNotes");
  // Versions up to 1.5.8 stored the notes nested by the parts of the version number.
  const releaseNotes = saved?.[version] ?? store.get(`releaseNotes.${version}`);
  if (typeof releaseNotes !== "string" || !mainWindow) return;
  dialog.showMessageBox(mainWindow, {
    type: "info",
    title: "What's New",
    message: `Updates in version ${version}`,
    detail: plainText(releaseNotes),
    buttons: ["OK"],
    defaultId: 0,
  });
}

// ==============================================================================
// AGENT: FILE DIALOG INTERCEPTOR
// ==============================================================================
ipcMain.handle("open-files", async () => {
  if (!mainWindow) return [];
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ["openFile", "multiSelections"],
    filters: [
      {
        name: "Media Files",
        extensions: dialogExtensions(MEDIA_EXTENSIONS),
      },
    ],
  });
  
  if (result.filePaths.length > 0) {
    return result.filePaths.map(normalizeMediaPath);
  }
  
  return result.filePaths;
});

ipcMain.handle("open-folder", async () => {
  if (!mainWindow) return { canceled: true, filePaths: [] };
  return dialog.showOpenDialog(mainWindow, {
    properties: ["openDirectory"],
  });
});

ipcMain.handle("open-subtitle-file", async () => {
  if (!mainWindow) return { canceled: true, filePaths: [] };
  return dialog.showOpenDialog(mainWindow, {
    properties: ["openFile", "multiSelections"],
    filters: [
      {
        name: "Subtitle Files",
        extensions: dialogExtensions(SUBTITLE_EXTENSIONS),
      },
    ],
  });
});

ipcMain.handle("prepare-media-for-playback", (_, filePath, options) => prepareForPlayback(filePath, { force: options?.force === true, repack: options?.repack === true }));
ipcMain.on("prepare:cancel", () => preparationService?.cancel());

ipcMain.handle("probe-media-info", async (_, input) => {
  const filePath = normalizeMediaPath(input);
  if (!filePath) throw new Error("A media file path is required.");
  return formatProbeInfo(filePath, await probes.probe(path.resolve(filePath)));
});

ipcMain.handle("media-info:read", (_, filePath) => mediaInfoService.read(normalizeMediaPath(filePath)));
ipcMain.handle("subtitles:extract", (_, filePath, streamIndex) => subtitleService.extract(normalizeMediaPath(filePath), streamIndex));
ipcMain.handle("subtitles:convert", (_, filePath) => subtitleService.convertFile(normalizeMediaPath(filePath)));
ipcMain.handle("media:thumbnail", (_, filePath, seconds) => thumbnailService.capture(normalizeMediaPath(filePath), Number(seconds)));

// ==============================================================================
// AGENT: USER-INITIATED FORMAT CONVERSION
// ==============================================================================
// Reuses the ffmpeg binary already bundled with the app (FFMPEG_PATH above).
// Track selection, stream copy and encoder settings live in media/convert-plan.ts;
// media/convert-service.ts writes through a temp file so a stopped or failed
// conversion never leaves a partial file (or clobbers an existing one).
function getConvertService(): ConvertService {
  convertService ??= new ConvertService({ ffmpegPath: FFMPEG_PATH, ffprobePath: FFPROBE_PATH, probes });
  return convertService;
}

ipcMain.handle("convert-select-output", async (_, defaultName) => {
  if (!mainWindow) return null;
  const extension = path.extname(String(defaultName || "")).slice(1);
  const result = await dialog.showSaveDialog(mainWindow, {
    defaultPath: defaultName,
    filters: extension ? [{ name: extension.toUpperCase(), extensions: [extension] }] : [],
  });
  return result.canceled ? null : result.filePath;
});

ipcMain.handle("convert-media", async (_, inputPath, outputPath, format, options) => {
  try {
    if (!isConvertFormat(format)) throw new Error(`Unsupported output format: ${format}`);
    if (typeof outputPath !== "string" || !outputPath.trim()) throw new Error("Choose where to save the converted file.");
    const result = await getConvertService().convert(normalizeMediaPath(inputPath), outputPath, format, normalizeConvertOptions(options), (progress) => {
      sendToWindow("convert-progress", progress);
    });
    return { success: true, ...result };
  } catch (error) {
    if (error instanceof ConversionCancelledError) return { success: false, cancelled: true };
    log.error("Conversion failed:", error);
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
});

ipcMain.handle("convert-preview", async (_, inputPath, format, options) => {
  try {
    if (!isConvertFormat(format)) throw new Error(`Unsupported output format: ${format}`);
    return { success: true, summary: await getConvertService().preview(normalizeMediaPath(inputPath), format, normalizeConvertOptions(options)) };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
});

ipcMain.on("convert-cancel", () => convertService?.cancel());

export {};
