import { MediaPreparationService } from "./media/preparation-service";
import { ConversionCancelledError, ConvertService } from "./media/convert-service";
import { isConvertFormat, normalizeConvertOptions } from "./media/convert-plan";
import { DownloaderStore } from "./downloader/store";
import { DownloadEngine } from "./downloader/engine";
import { registerDownloaderIpc } from "./downloader/ipc";
import { registerWindowIpc } from "./window-ipc";
const { app, BrowserWindow, ipcMain, dialog, Menu } = require("electron");
const fs = require("fs").promises;
const path = require("path");
const { fileURLToPath } = require("url");
const Store = require("electron-store");
const { autoUpdater } = require("electron-updater");
const log = require("electron-log");
const ffmpeg = require("fluent-ffmpeg");
const createMenuTemplate = require("./menu-template");

const store = new Store();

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

const remoteMain = require("@electron/remote/main");
remoteMain.initialize();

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
autoUpdater.logger = log;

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

ffmpeg.setFfmpegPath(FFMPEG_PATH);
ffmpeg.setFfprobePath(FFPROBE_PATH);

// ==============================================================================
// AGENT: DOWNLOADER ENGINE (yt-dlp) CONFIGURATION
// ==============================================================================
const YTDLP_PATH = app.isPackaged
    ? path.join(process.resourcesPath, 'ytdlp-binaries', `yt-dlp${EXE_SUFFIX}`)
    : path.join(__dirname, '..', 'ytdlp-binaries', `yt-dlp${EXE_SUFFIX}`);

const YTDLP_UPDATE_PATH = path.join(app.getPath('userData'), 'ytdlp-binaries', `yt-dlp${EXE_SUFFIX}`);

let downloadEngine: DownloadEngine | undefined;

function initDownloader(window): void {
  const downloaderStore = new DownloaderStore();
  downloadEngine = new DownloadEngine(
    downloaderStore,
    { ytDlpPath: YTDLP_PATH, ytDlpUpdatePath: YTDLP_UPDATE_PATH, ffmpegDir: path.dirname(FFMPEG_PATH), ffprobePath: FFPROBE_PATH },
    (job) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('downloader:job-changed', job); },
    (entry) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('downloader:log', entry); }
  );
  registerDownloaderIpc(window, downloaderStore, downloadEngine);
}

let mainWindow;
registerWindowIpc(ipcMain, () => mainWindow);
let fileToOpen = null;
function toFfprobePath(filePath) {
  if (!filePath) return filePath;
  if (filePath.startsWith("file://")) {
    try {
      return fileURLToPath(filePath);
    } catch (_) {
      return filePath.replace(/^file:\/\/\//, "").replace(/\//g, "\\");
    }
  }
  return filePath;
}

function normalizeMediaPath(filePath) {
  if (!filePath) return filePath;
  const unquotedPath = filePath.replace(/^"(.*)"$/, "$1");
  return toFfprobePath(unquotedPath);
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
let preparationRequest = 0;
let activePreparationPath = "";

async function interceptAndFixAudio(input: unknown): Promise<string> {
  if (typeof input !== "string" || !input.trim()) throw new Error("A media file path is required.");
  const filePath: string = path.resolve(normalizeMediaPath(input));
  const request = ++preparationRequest;
  activePreparationPath = filePath;
  preparationService ??= new MediaPreparationService({
    ffmpegPath: FFMPEG_PATH,
    ffprobePath: FFPROBE_PATH,
    onEvent: (event, sourcePath) => {
      if (!mainWindow || mainWindow.isDestroyed() || activePreparationPath !== sourcePath) return;
      if (event.type === "status") mainWindow.webContents.send("transcode-status", event.message);
      else mainWindow.webContents.send("transcode-progress", event.percent);
    },
  });
  try {
    return await preparationService.prepare(filePath);
  } catch (error) {
    log.error("Media preparation failed:", error);
    throw error;
  } finally {
    if (request === preparationRequest && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("transcode-complete", true);
  }
}

app.on("before-quit", () => { preparationService?.dispose(); convertService?.dispose(); void downloadEngine?.shutdown(); });

// ==============================================================================
// AGENT: OS-LEVEL INTAKE ROUTING
// ==============================================================================
async function handleFileOpen(event, filePath) {
  if (event) event.preventDefault();
  if (!filePath) return;

  filePath = normalizeMediaPath(filePath);

  if (mainWindow) {
    mainWindow.webContents.send("file-opened", filePath);
  } else {
    fileToOpen = filePath;
  }
}

// Windows and Linux both pass the file to open on the command line.
if (process.platform !== "darwin") {
  const gotTheLock = app.requestSingleInstanceLock();

  if (!gotTheLock) {
    app.quit();
  } else {
    app.on("second-instance", (event, commandLine) => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();

        const filePath = commandLine.find((arg) => {
          return /\.(mp4|mkv|avi|webm|mov|flv|m4v|3gp|wmv|ts|mp3|wav|ogg|aac|m4a|flac|wma|opus)$/i.test(arg);
        });

        if (filePath) {
          handleFileOpen(null, filePath);
        }
      }
    });

    const filePath = process.argv.slice(1).find((arg) => {
      return /\.(mp4|mkv|avi|webm|mov|flv|m4v|3gp|wmv|ts|mp3|wav|ogg|aac|m4a|flac|wma|opus)$/i.test(arg);
    });

    if (filePath) {
      // Async initialization for startup file
      fileToOpen = normalizeMediaPath(filePath);
      if (mainWindow) {
        mainWindow.webContents.send("file-opened", fileToOpen);
        fileToOpen = null;
      }
    }
  }
} else {
  app.on("open-file", handleFileOpen);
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
      contentSecurityPolicy: `
          default-src 'self';
          script-src 'self' 'unsafe-inline';
          style-src 'self' 'unsafe-inline';
          media-src 'self' file: blob: data:;
          img-src 'self' data: file:;
          font-src 'self';
          connect-src 'self';
        `,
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
    if (mainWindow === createdWindow) mainWindow = null;
  });

  mainWindow.webContents.on("dom-ready", () => {
    mainWindow.webContents.executeJavaScript(`
      document.addEventListener('selectstart', (e) => e.preventDefault());
    `);
  });

  if (app.isPackaged) {
    mainWindow.webContents.on("devtools-opened", () => {
      mainWindow.webContents.closeDevTools();
    });
  }

  remoteMain.enable(mainWindow.webContents);

  const menuTemplate = createMenuTemplate(mainWindow, updateCheckState);
  const menu = Menu.buildFromTemplate(menuTemplate);
  Menu.setApplicationMenu(menu);

  mainWindow.loadFile("index.html");

  mainWindow.webContents.on("did-finish-load", () => {
    const pendingUpdateVersion = store.get("pendingUpdateVersion");
    if (pendingUpdateVersion) {
      store.delete("pendingUpdateVersion");
      showPostUpdateReleaseNotes(pendingUpdateVersion);
    }

    if (fileToOpen) {
      setTimeout(() => {
        if (mainWindow) mainWindow.webContents.send("file-opened", fileToOpen);
        fileToOpen = null;
      }, 500);
    }
  });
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
  store.set("hardwareAcceleration", mode !== "off");
  BrowserWindow.getAllWindows().forEach((win) => {
    if (!win.isDestroyed()) win.webContents.send("toggle-hardware-acceleration", mode !== "off");
  });
  if (restartNow) {
    app.relaunch();
    app.exit();
  }
  return { mode, activeMode: activeHardwareAccelerationMode };
});

app.whenReady().then(() => {
  createWindow();
  initDownloader(mainWindow);
  setTimeout(() => {
    autoUpdater.checkForUpdatesAndNotify();
  }, 3000);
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

autoUpdater.on("checking-for-update", () => {
  if (updateCheckState.manual && mainWindow) mainWindow.webContents.send("update-message", "Checking for updates...");
});

let downloadedVersion = null;

autoUpdater.on("update-available", (info) => {
  const version = info.version;
  let releaseNotes = "No release notes available";

  if (info.releaseNotes) {
    if (typeof info.releaseNotes === "string") {
      releaseNotes = info.releaseNotes;
    } else if (Array.isArray(info.releaseNotes)) {
      releaseNotes = info.releaseNotes
        .map((note) => `${note.version}\n${note.note}`)
        .join("\n\n");
    }
  }

  store.set(`releaseNotes.${version}`, releaseNotes);

  if (mainWindow) {
    dialog
      .showMessageBox(mainWindow, {
        type: "info",
        title: "Update Available",
        message: `Version ${version} is available.`,
        detail: `Release Notes:\n${releaseNotes}\n\nWould you like to download it now?`,
        buttons: ["Yes", "No"],
        cancelId: 1,
        defaultId: 0,
      })
      .then((result) => {
        if (result.response === 0) {
          autoUpdater.downloadUpdate();
          if (mainWindow) mainWindow.webContents.send("update-message", "Downloading update...");
        }
      });
  }
});

autoUpdater.on("download-progress", (progressObj) => {
  if (mainWindow) mainWindow.webContents.send("update-progress", progressObj.percent);
});

function showPostUpdateReleaseNotes(version) {
  const releaseNotes = store.get(`releaseNotes.${version}`);

  if (releaseNotes && mainWindow) {
    const cleanedNotes = releaseNotes
      .replace(/<[^>]*>/g, "")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");

    dialog.showMessageBox(mainWindow, {
      type: "info",
      title: "What's New",
      message: `Updates in version ${version}`,
      detail: cleanedNotes,
      buttons: ["OK"],
      defaultId: 0,
    });
  }
}

autoUpdater.on("update-downloaded", (info) => {
  downloadedVersion = info.version;
  
  if (mainWindow) {
    dialog
      .showMessageBox(mainWindow, {
        type: "info",
        title: "Update Ready",
        message:
          "Update downloaded. Would you like to install it now? The application will restart.",
        detail:
          'If you choose "No", the update will be installed the next time you restart the application.',
        buttons: ["Yes", "No"],
        cancelId: 1,
        defaultId: 1,
      })
      .then((result) => {
        if (result.response === 0) {
          if (downloadedVersion) {
            store.set("pendingUpdateVersion", downloadedVersion);
          }
          autoUpdater.quitAndInstall(false, true);
        }
      });
  }
});

autoUpdater.on("update-not-available", () => {
  if (updateCheckState.manual && mainWindow) mainWindow.webContents.send("update-message", "You are using the latest version.");
});

autoUpdater.on("error", (err) => {
  log.error("Update error:", err);
  log.error("Error details:", err.stack);

  if (err.message.includes("Could not get code signature")) {
    log.error("This appears to be a macOS code signature issue");
  }

  if (err.message.includes("EACCES")) {
    log.error("This appears to be a permissions issue");
  }

  if (mainWindow) mainWindow.webContents.send("update-error", err.message);
});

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
        extensions: [
          "mp4", "mkv", "avi", "webm", "mov", "flv", "m4v", "3gp", "wmv", "ts",
          "mp3", "wav", "ogg", "aac", "m4a", "flac", "wma", "opus"
        ],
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
        extensions: ["srt", "vtt", "ass", "ssa", "sub"],
      },
    ],
  });
});

ipcMain.handle("check-for-updates", () => {
  updateCheckState.manual = true;
  autoUpdater.checkForUpdatesAndNotify().finally(() => {
    updateCheckState.manual = false;
  });
});

ipcMain.handle("prepare-media-for-playback", async (_, filePath) => {
  return interceptAndFixAudio(filePath);
});

ipcMain.handle("probe-media-info", async (_, filePath) => {
  const probePath = toFfprobePath(filePath);
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(probePath, (err, metadata) => {
      if (err) {
        reject(new Error(`Unable to probe media info: ${err.message}`));
        return;
      }
      resolve(formatProbeInfo(probePath, metadata));
    });
  });
});

// ==============================================================================
// AGENT: USER-INITIATED FORMAT CONVERSION
// ==============================================================================
// Reuses the ffmpeg binary already bundled with the app (FFMPEG_PATH above).
// Track selection, stream copy and encoder settings live in media/convert-plan.ts;
// media/convert-service.ts writes through a temp file so a stopped or failed
// conversion never leaves a partial file (or clobbers an existing one).
function getConvertService(): ConvertService {
  convertService ??= new ConvertService({ ffmpegPath: FFMPEG_PATH, ffprobePath: FFPROBE_PATH });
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
    const result = await getConvertService().convert(normalizeMediaPath(inputPath), outputPath, format, normalizeConvertOptions(options), (progress) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("convert-progress", progress);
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
