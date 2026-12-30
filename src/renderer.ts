const { ipcRenderer, webUtils } = require("electron");
const path = require("path");
const { randomUUID } = require("crypto");
const { fileURLToPath, pathToFileURL } = require("url");
const store = require("./modules/store");

const { applyTheme, getCurrentTheme } = require("./modules/themes");
const { formatTime, debounce, escapeHtml, isEditableTarget, isModalOpen } = require("./modules/utils");
const {
  INACTIVITY_TIMEOUT,
  MINIMUM_POSITION,
  MIN_WINDOW_WIDTH,
  DOUBLE_CLICK_DELAY,
  supportedFormats,
} = require("./modules/constants");
const { openFiles, openFolder, playNewFiles } = require("./modules/fileSystem");
const {
  volumeSlider,
  playPauseBtn,
  setVolume,
  updateVolume,
  toggleMute,
  playPrevious,
  playNext,
  togglePlayPause,
} = require("./modules/mediaControl");
const {
  adjustForScreenSize,
  updateWindowTitle,
  hideControls,
  showControls,
} = require("./modules/playerUI");
const { toggleFullscreen } = require("./modules/fullscreenManager");
const {
  showResumeDialog,
  dismissResumeDialog,
  removeLastPosition,
  getLastPosition,
  saveLastPosition,
} = require("./modules/playbackPosition");

const SubtitlesManager = require("./subtitles");
const { describeRelease, findNextEpisode } = require("./media/release-name");
const { isAudioFile } = require("./media/extensions");

// Clean "Show - S01E02" style title from a scene/torrent filename, else the raw name.
const fileDisplayTitle = (filePath) =>
  describeRelease(filePath)?.displayTitle || path.basename(filePath);

let playlist = [];
let currentIndex = -1;
let isLooping = false;
let isLoopingCurrent = false; // For single media loop
let isShuffling = false;
let shuffledIndices = [];
let currentShuffleIndex = -1;
let clickTimeout = null;
let controlsTimeout;
let isFullscreen = false;
let isDragging = false;
let animationFrame;
let lastVolume = store.get("lastVolume", 0.5); // 50%
let mediaErrorDialogOpen = false;

// The file the user opened and the file the <video> element plays are different things:
// playback may use a prepared copy, but resume positions, subtitles, titles and media info
// always belong to the original.
let loadedSourcePath = null;
let loadedPlaybackPath = null;
// Goes up with every playFile() call. Work that finishes for an older request is dropped.
let playRequestId = 0;
// Set when this file cannot be helped by preparing it (again).
let preparationExhausted = false;
// The container has been replaced once; if that does not help, the codecs are the problem.
let repackTried = false;
let playlistRenderPending = false;

document.addEventListener("DOMContentLoaded", () => {
  applyTheme(getCurrentTheme());
});


// DOM Elements
const mediaPlayer = document.getElementById("media-player") as HTMLVideoElement;
const timeSlider = document.getElementById("time-slider") as HTMLInputElement;
const timeDisplay = document.getElementById("time-display") as HTMLSpanElement;
const fullscreenBtn = document.getElementById("fullscreen") as HTMLButtonElement;
const shuffleBtn = document.getElementById("shuffle") as HTMLButtonElement;
const loopBtn = document.getElementById("loop") as HTMLButtonElement;
const playlistElement = document.getElementById("playlist") as HTMLElement;
const playerSection = document.querySelector(".player-section") as HTMLElement;
const playlistPanel = document.getElementById("playlist-panel") as HTMLElement;
const appContainer = document.querySelector(".app-container") as HTMLElement;
const clearPlaylistBtn = document.getElementById("clear-playlist") as HTMLButtonElement;
const togglePlaylistButton = document.getElementById("toggle-playlist") as HTMLButtonElement;

// ==============================================================================
// GLOBAL BINDINGS FOR COMMONJS COMPATIBILITY
// ==============================================================================
(window as any).mediaPlayer = mediaPlayer;
(window as any).timeSlider = timeSlider;
(window as any).timeDisplay = timeDisplay;
(window as any).fullscreenBtn = fullscreenBtn;
(window as any).shuffleBtn = shuffleBtn;
(window as any).loopBtn = loopBtn;
(window as any).playlistElement = playlistElement;
(window as any).playerSection = playerSection;
(window as any).playlistPanel = playlistPanel;
(window as any).appContainer = appContainer;
(window as any).clearPlaylistBtn = clearPlaylistBtn;
(window as any).togglePlaylistButton = togglePlaylistButton;
(window as any).ipcRenderer = ipcRenderer;
(window as any).store = store;
(window as any).applyTheme = applyTheme;
(window as any).getCurrentTheme = getCurrentTheme;
(window as any).formatTime = formatTime;
(window as any).debounce = debounce;
(window as any).INACTIVITY_TIMEOUT = INACTIVITY_TIMEOUT;
(window as any).MINIMUM_POSITION = MINIMUM_POSITION;
(window as any).MIN_WINDOW_WIDTH = MIN_WINDOW_WIDTH;
(window as any).DOUBLE_CLICK_DELAY = DOUBLE_CLICK_DELAY;
(window as any).supportedFormats = supportedFormats;
(window as any).openFiles = openFiles;
(window as any).openFolder = openFolder;
(window as any).adjustForScreenSize = adjustForScreenSize;
(window as any).updateWindowTitle = updateWindowTitle;
(window as any).hideControls = hideControls;
(window as any).showControls = showControls;
(window as any).toggleFullscreen = toggleFullscreen;
(window as any).showResumeDialog = showResumeDialog;
(window as any).removeLastPosition = removeLastPosition;
(window as any).getLastPosition = getLastPosition;
(window as any).saveLastPosition = saveLastPosition;

Object.defineProperty(window, 'playlist', { get: () => playlist, set: (val) => { playlist = val; } });
Object.defineProperty(window, 'currentIndex', { get: () => currentIndex, set: (val) => { currentIndex = val; } });
Object.defineProperty(window, 'isLooping', { get: () => isLooping, set: (val) => { isLooping = val; } });
Object.defineProperty(window, 'isLoopingCurrent', { get: () => isLoopingCurrent, set: (val) => { isLoopingCurrent = val; } });
Object.defineProperty(window, 'isShuffling', { get: () => isShuffling, set: (val) => { isShuffling = val; } });
Object.defineProperty(window, 'shuffledIndices', { get: () => shuffledIndices, set: (val) => { shuffledIndices = val; } });
Object.defineProperty(window, 'currentShuffleIndex', { get: () => currentShuffleIndex, set: (val) => { currentShuffleIndex = val; } });
Object.defineProperty(window, 'clickTimeout', { get: () => clickTimeout, set: (val) => { clickTimeout = val; } });
Object.defineProperty(window, 'controlsTimeout', { get: () => controlsTimeout, set: (val) => { controlsTimeout = val; } });
Object.defineProperty(window, 'isFullscreen', { get: () => isFullscreen, set: (val) => { isFullscreen = val; } });
Object.defineProperty(window, 'isDragging', { get: () => isDragging, set: (val) => { isDragging = val; } });
Object.defineProperty(window, 'animationFrame', { get: () => animationFrame, set: (val) => { animationFrame = val; } });
Object.defineProperty(window, 'lastVolume', { get: () => lastVolume, set: (val) => { lastVolume = val; } });

(window as any).playFile = playFile;
(window as any).updatePlayPauseIcon = updatePlayPauseIcon;
(window as any).updatePlaylistUI = updatePlaylistUI;
(window as any).generateShuffledPlaylist = generateShuffledPlaylist;
(window as any).togglePlayPause = togglePlayPause;
(window as any).playPrevious = playPrevious;
(window as any).playNext = playNext;
(window as any).toggleMute = toggleMute;
(window as any).updateVolume = updateVolume;
(window as any).addToPlaylist = addToPlaylist;

function toFileSystemPath(filePath) {
  if (!filePath) return filePath;
  if (filePath.startsWith("file://")) {
    try {
      return fileURLToPath(filePath);
    } catch (_) {
      return filePath;
    }
  }
  return filePath;
}

function toMediaUrl(filePath) {
  if (!filePath) return filePath;
  if (filePath.startsWith("file://") || filePath.startsWith("blob:") || filePath.startsWith("data:")) {
    return filePath;
  }
  return pathToFileURL(filePath).href;
}

let mediaInfoOverlay = null;

function toggleMediaInfoOverlay() {
  mediaInfoOverlay ??= require("./modules/mediaInfoOverlay")
    .createMediaInfoOverlay(() => ({ sourcePath: loadedSourcePath, playbackPath: loadedPlaybackPath }));
  mediaInfoOverlay.toggle();
}

function setPlaybackSpeed(speed) {
  const normalizedSpeed = Number(speed);
  if (!Number.isFinite(normalizedSpeed) || normalizedSpeed <= 0) return;

  mediaPlayer.playbackRate = normalizedSpeed;

  const speedToggle = document.getElementById("speed-toggle");
  if (speedToggle) {
    speedToggle.textContent = `${normalizedSpeed}x`;
  }

  document.querySelectorAll(".speed-option").forEach((option) => {
    option.classList.toggle(
      "active",
      Number((option as HTMLElement).dataset.speed) === normalizedSpeed,
    );
  });
}

const hasDuration = () => Number.isFinite(mediaPlayer.duration) && mediaPlayer.duration > 0;

function seekTo(seconds) {
  if (!hasDuration()) return;
  mediaPlayer.currentTime = Math.max(0, Math.min(mediaPlayer.duration, seconds));
  updateTimeDisplay();
}

function seekRelative(seconds) {
  seekTo(mediaPlayer.currentTime + seconds);
}

function setVolumeRelative(delta) {
  setVolume(mediaPlayer.volume + delta);
}

function stopPlayback() {
  mediaPlayer.pause();
  mediaPlayer.currentTime = 0;
  updateTimeDisplay();
}

function saveCurrentPosition() {
  if (loadedSourcePath && store.get("rememberPlayback", true)) {
    saveLastPosition(loadedSourcePath, mediaPlayer.currentTime, mediaPlayer.duration);
  }
}

/** Empties the player. The position is saved first, while it still belongs to the old file. */
function unloadMedia() {
  saveCurrentPosition();
  clearInterval(savePositionInterval);
  loadedSourcePath = null;
  loadedPlaybackPath = null;
  setCoverArt(null);
  mediaPlayer.removeAttribute("src");
  mediaPlayer.load();
  updatePlayPauseIcon(true);
  timeDisplay.textContent = "00:00 / 00:00";
  timeSlider.value = "0";
  timeSlider.style.setProperty("--progress-percent", "0");
}

function showMediaPlaybackError(error) {
  if (mediaErrorDialogOpen) return;

  mediaErrorDialogOpen = true;
  const message = error?.message || "This file could not be opened or is not supported by the current playback backend.";
  alert(`Error playing media: ${message}`);
  mediaErrorDialogOpen = false;
}

/** Resolves once seeking is possible; a seek before that is silently ignored. */
function waitForMetadata() {
  if (mediaPlayer.readyState >= HTMLMediaElement.HAVE_METADATA) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const events = ["loadedmetadata", "error", "emptied"];
    const done = () => {
      events.forEach((name) => mediaPlayer.removeEventListener(name, done));
      resolve();
    };
    events.forEach((name) => mediaPlayer.addEventListener(name, done));
  });
}

const isCancelled = (error) => /cancelled/i.test(error?.message ?? "");

/**
 * The file could not be played although its codecs looked fine. Asks for a copy with the same
 * tracks repacked, or (`force`) with the video re-encoded for PCs that cannot decode it, such as
 * HEVC without a hardware decoder.
 * @returns whether the problem was dealt with, which includes the user moving on.
 */
async function playCopy(force) {
  const requestId = playRequestId;
  if (!loadedSourcePath || preparationExhausted) return false;
  repackTried = true;
  if (force) preparationExhausted = true;
  const position = mediaPlayer.currentTime;
  mediaPlayer.pause();
  try {
    const prepared = toFileSystemPath(await ipcRenderer.invoke("prepare-media-for-playback", loadedSourcePath, force ? { force: true } : { repack: true }));
    if (requestId !== playRequestId) return true;
    loadedPlaybackPath = prepared;
    mediaPlayer.src = toMediaUrl(prepared);
    await waitForMetadata();
    if (requestId !== playRequestId) return true;
    if (position > 0) mediaPlayer.currentTime = position;
    // While the resume question is open, its answer starts playback.
    if (!document.querySelector(".resume-yes")) await mediaPlayer.play();
    return true;
  } catch (error) {
    if (requestId !== playRequestId) return true;
    if (isCancelled(error)) {
      unloadMedia();
      return true;
    }
    console.warn("Prepared playback fallback failed:", error);
    return false;
  }
}

async function handleMediaPlaybackError() {
  const error = mediaPlayer.error;
  if (!mediaPlayer.hasAttribute("src") || !error) return;
  console.error("Media Player Error:", error.code, error.message);

  const undecodable = [MediaError.MEDIA_ERR_DECODE, MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED].includes(error.code as 3 | 4);
  // Repacking takes seconds and re-encoding much longer, so that comes second. A prepared copy
  // has already been repacked.
  const isOriginal = loadedPlaybackPath === loadedSourcePath;
  if (undecodable && isOriginal && !repackTried && await playCopy(false)) return;
  if (undecodable && await playCopy(true)) return;
  // The copy failed with an error of its own, which reports itself through this handler.
  if (mediaPlayer.error && mediaPlayer.error !== error) return;

  unloadMedia();
  showMediaPlaybackError(error);
}

// When only the picture cannot be decoded, Chromium plays the sound and reports no error at all.
mediaPlayer.addEventListener("loadedmetadata", async () => {
  if (mediaPlayer.videoWidth || preparationExhausted || !loadedSourcePath || isAudioFile(loadedSourcePath)) return;
  const requestId = playRequestId;
  const info = await ipcRenderer.invoke("probe-media-info", loadedSourcePath).catch(() => null);
  if (requestId !== playRequestId || !info?.video.some((stream) => !stream.disposition.attached_pic)) return;
  if (!await playCopy(true) && requestId === playRequestId) mediaPlayer.play().catch(() => {});
});

document.addEventListener("DOMContentLoaded", () => {
  const speedToggle = document.getElementById("speed-toggle");
  const speedOptions = document.querySelector(".speed-options");
  const speedButton = document.querySelector(".speed-button");

  // Toggle dropdown
  speedToggle.addEventListener("click", (e) => {
    e.stopPropagation();
    speedButton.classList.toggle("open");
    speedOptions.classList.toggle("open");
  });

  // Handle speed selection
  document.querySelectorAll(".speed-option").forEach((option) => {
    option.addEventListener("click", (e) => {
      e.stopPropagation();
      const speed = parseFloat((option as HTMLElement).dataset.speed);
      setPlaybackSpeed(speed);

      // Close dropdown
      speedButton.classList.remove("open");
      speedOptions.classList.remove("open");
    });
  });

  // Close dropdown when clicking outside
  document.addEventListener("click", () => {
    speedButton.classList.remove("open");
    speedOptions.classList.remove("open");
  });
});

setVolume(lastVolume, { remember: false });

const timePreview = document.createElement("div");
timePreview.className = "time-preview";
timeSlider.parentElement.appendChild(timePreview);

window.addEventListener("load", adjustForScreenSize);
window.addEventListener("resize", adjustForScreenSize);

function togglePlaylistPanel() {
  playlistPanel.classList.toggle("hidden");
  togglePlaylistButton.classList.toggle("active");
  appContainer.classList.toggle("playlist-hidden");
}
togglePlaylistButton.addEventListener("click", togglePlaylistPanel);

mediaPlayer.addEventListener("click", (e) => {
  // Prevent text selection on double click
  if (e.detail > 1) {
    e.preventDefault();
  }

  // If this is the first click
  if (!clickTimeout) {
    clickTimeout = setTimeout(() => {
      // If the timeout completes without a second click, it's a single click
      if (clickTimeout) {
        togglePlayPause();
      }
      clickTimeout = null;
    }, DOUBLE_CLICK_DELAY);
  } else {
    // This is a double click
    clearTimeout(clickTimeout);
    clickTimeout = null;
    toggleFullscreen();
  }
});

const subtitlesManager = new SubtitlesManager(mediaPlayer);

// Clear the timeout if the user moves away or starts dragging
mediaPlayer.addEventListener("mouseleave", () => {
  if (clickTimeout) {
    clearTimeout(clickTimeout);
    clickTimeout = null;
  }
});

mediaPlayer.addEventListener("mousedown", (e) => {
  if (e.detail > 1) {
    e.preventDefault();
  }
});

// Load saved playlist
const savedPlaylist = store.get("playlist", []);
if (savedPlaylist.length > 0) {
  playlist = savedPlaylist.map((item) => ({
    ...item,
    id: randomUUID(),
    path: toFileSystemPath(item.path),
  }));
  updatePlaylistUI();
}

function updateSliderProgress() {
  if (animationFrame) {
    cancelAnimationFrame(animationFrame);
  }

  animationFrame = requestAnimationFrame(() => {
    if (!hasDuration() || isDragging) return;

    const progress = (mediaPlayer.currentTime / mediaPlayer.duration) * 100;
    timeSlider.style.setProperty("--progress-percent", progress.toString());

  });
}

function sliderTime(e) {
  const rect = timeSlider.getBoundingClientRect();
  if (!hasDuration() || rect.width <= 0) return null;
  return Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * mediaPlayer.duration;
}

let pendingSeek = null;

// At most one seek per frame while dragging; the last position always wins.
function handleSliderInteraction(e) {
  const target = sliderTime(e);
  if (target === null) return;
  timeDisplay.textContent = `${formatTime(target)} / ${formatTime(mediaPlayer.duration)}`;
  timeSlider.style.setProperty("--progress-percent", ((target / mediaPlayer.duration) * 100).toString());

  const scheduled = pendingSeek !== null;
  pendingSeek = target;
  if (scheduled) return;
  requestAnimationFrame(() => {
    if (pendingSeek !== null) mediaPlayer.currentTime = pendingSeek;
    pendingSeek = null;
  });
}

function updateTimeDisplay() {
  if (hasDuration()) {
    timeSlider.max = mediaPlayer.duration.toString();
    timeSlider.value = mediaPlayer.currentTime.toString();
    timeDisplay.textContent = `${formatTime(mediaPlayer.currentTime)} / ${formatTime(mediaPlayer.duration)}`;
    updateSliderProgress();
  }
}

// Event Listeners
shuffleBtn.addEventListener("click", toggleShuffle);
loopBtn.addEventListener("click", toggleLoop);
loopBtn.style.opacity = isLooping ? "1" : "0.5";
shuffleBtn.style.opacity = isShuffling ? "1" : "0.5";

// Media player events
mediaPlayer.addEventListener("timeupdate", () => {
  if (!isDragging) {
    updateTimeDisplay();
  }
});
mediaPlayer.addEventListener("ended", handleMediaEnd);
mediaPlayer.addEventListener("loadedmetadata", updateTimeDisplay);
mediaPlayer.addEventListener("durationchange", updateTimeDisplay);
timeSlider.addEventListener("mousedown", (e) => {
  if (e.button !== 0) return;
  isDragging = true;
  handleSliderInteraction(e);
  document.body.style.cursor = "grabbing";
});
document.addEventListener("mouseup", () => {
  if (!isDragging) return;
  isDragging = false;
  document.body.style.cursor = "";
});
document.addEventListener("mousemove", (e) => {
  if (isDragging) handleSliderInteraction(e);
  if (isDragging || e.target === timeSlider) updateTimePreview(e);
  showControls();
});

timeSlider.addEventListener("mouseleave", () => {
  if (!isDragging) hideTimePreview();
});
document.addEventListener("mouseup", (e) => {
  if (e.target !== timeSlider) hideTimePreview();
});

// Time under the pointer, with a small picture of that moment for videos.
const previewImage = document.createElement("img");
const previewLabel = document.createElement("span");
previewImage.style.display = "none";
timePreview.append(previewImage, previewLabel);
let previewRequest = 0;

const loadPreviewImage = debounce(async (sourcePath, seconds, request) => {
  const image = await ipcRenderer.invoke("media:thumbnail", sourcePath, seconds).catch(() => null);
  if (request !== previewRequest || !image) return;
  previewImage.src = image;
  previewImage.style.display = "block";
}, 120);

function updateTimePreview(e) {
  const time = sliderTime(e);
  if (time === null) return;
  previewLabel.textContent = formatTime(time);
  // The bubble is centered on the pointer; keep it inside the window.
  const half = timePreview.offsetWidth / 2;
  timePreview.style.left = `${Math.max(half, Math.min(window.innerWidth - half, e.clientX))}px`;
  timePreview.style.top = `${timeSlider.getBoundingClientRect().top - 4}px`;
  timePreview.classList.add("visible");
  if (mediaPlayer.videoWidth && loadedSourcePath) loadPreviewImage(loadedSourcePath, time, ++previewRequest);
}

function hideTimePreview() {
  previewRequest++;
  timePreview.classList.remove("visible");
  previewImage.style.display = "none";
}

fullscreenBtn.addEventListener("click", (e) => {
  e.preventDefault();
  e.stopPropagation();

  toggleFullscreen();
});

function generateShuffledPlaylist(currentVideoIndex) {
  // Create array of indices excluding the current video
  const indices = Array.from({ length: playlist.length }, (_, i) => i).filter(
    (i) => i !== currentVideoIndex,
  );

  // Fisher-Yates shuffle algorithm for remaining videos
  for (let i = indices.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [indices[i], indices[j]] = [indices[j], indices[i]];
  }

  // Put current video at the start if it exists
  if (currentVideoIndex !== -1) {
    indices.unshift(currentVideoIndex);
  }

  return indices;
}

function toggleShuffle() {
  isShuffling = !isShuffling;
  shuffleBtn.style.opacity = isShuffling ? "1" : "0.5";

  if (isShuffling) {
    // Generate new shuffled sequence starting with current video
    shuffledIndices = generateShuffledPlaylist(currentIndex);
    currentShuffleIndex = 0;
  } else {
    // Clear shuffle state when turning off
    shuffledIndices = [];
    currentShuffleIndex = -1;
  }
}

function toggleLoop() {
  // Cycle through states: No Loop -> Loop Playlist -> Loop Current
  if (!isLooping && !isLoopingCurrent) {
    // Enable playlist loop
    isLoopingCurrent = false;
    isLooping = true;
    mediaPlayer.loop = false;
    loopBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 2l4 4-4 4"></path><path d="M3 11v-1a4 4 0 014-4h14"></path><path d="M7 22l-4-4 4-4"></path><path d="M21 13v1a4 4 0 01-4 4H3"></path></svg>`;
    loopBtn.style.opacity = "1";
  } else if (isLooping) {
    // Enable single media loop
    isLoopingCurrent = true;
    isLooping = false;
    mediaPlayer.loop = true;
    loopBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-repeat-1"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/><path d="M11 10h1v4"/></svg>`;
    loopBtn.style.opacity = "1";
  } else {
    // Disable all looping
    isLoopingCurrent = false;
    isLooping = false;
    mediaPlayer.loop = false;
    loopBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 2l4 4-4 4"></path><path d="M3 11v-1a4 4 0 014-4h14"></path><path d="M7 22l-4-4 4-4"></path><path d="M21 13v1a4 4 0 01-4 4H3"></path></svg>`;
    loopBtn.style.opacity = "0.5";
  }
}

// Keyboard shortcuts. This is their only owner: the menu shows the same keys but does not
// register them, otherwise every key would act twice and typing in a dialog would control playback.
const shortcuts = {
  Space: togglePlayPause,
  ArrowLeft: () => seekRelative(-10),
  ArrowRight: () => seekRelative(10),
  ArrowUp: () => setVolumeRelative(0.1),
  ArrowDown: () => setVolumeRelative(-0.1),
  KeyM: toggleMute,
  KeyF: toggleFullscreen,
  KeyI: toggleMediaInfoOverlay,
  KeyL: toggleLoop,
  KeyS: toggleShuffle,
  KeyT: togglePlaylistPanel,
  BracketLeft: () => subtitlesManager.adjustSubtitleDelay(-0.1),
  BracketRight: () => subtitlesManager.adjustSubtitleDelay(0.1),
  Backslash: () => subtitlesManager.resetSubtitleDelay(),
};
const REPEATABLE = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "BracketLeft", "BracketRight"]);

document.addEventListener("keydown", (e) => {
  if (isEditableTarget(e.target) || isModalOpen()) return;

  if (e.code === "Escape" && isFullscreen) {
    e.preventDefault();
    toggleFullscreen();
    return;
  }
  if (e.ctrlKey && !e.shiftKey && !e.altKey && (e.code === "ArrowLeft" || e.code === "ArrowRight")) {
    e.preventDefault();
    if (!e.repeat) (e.code === "ArrowLeft" ? playPrevious : playNext)();
    return;
  }
  // Other combinations belong to the menu (Ctrl+O, Ctrl+0...).
  if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;

  // Number keys jump to 0% - 90%.
  const digit = /^(?:Digit|Numpad)(\d)$/.exec(e.code);
  const action = digit ? () => seekTo(mediaPlayer.duration * Number(digit[1]) / 10) : shortcuts[e.code];
  if (!action) return;
  // Also stops Space from pressing a focused button and arrows from moving a focused slider.
  e.preventDefault();
  if (!e.repeat || REPEATABLE.has(e.code)) action();
});

const savePlaylist = debounce(() => store.set("playlist", playlist), 500);

/** Adds one file and returns its playlist entry. Duration and tags are read when its row is visible. */
function addToPlaylist(filePath) {
  filePath = toFileSystemPath(filePath);
  const item = {
    id: randomUUID(),
    path: filePath,
    metadata: { title: fileDisplayTitle(filePath), duration: 0 },
  };
  playlist.push(item);
  if (isShuffling) {
    // Somewhere in the part of the sequence that has not played yet.
    const from = currentShuffleIndex + 1;
    const position = from + Math.floor(Math.random() * (shuffledIndices.length - from + 1));
    shuffledIndices.splice(position, 0, playlist.length - 1);
  }
  updatePlaylistUI();
  savePlaylist();
  return item;
}

/** Runs a change that moves or removes entries, then points the shuffle order at the same files again. */
function changePlaylist(change) {
  const order = shuffledIndices.map((index) => playlist[index]);
  change();
  if (isShuffling) {
    shuffledIndices = order.map((item) => playlist.indexOf(item)).filter((index) => index !== -1);
    currentShuffleIndex = shuffledIndices.indexOf(currentIndex);
  }
  updatePlaylistUI();
  savePlaylist();
}

// --- Playlist metadata: read only for rows on screen, two files at a time ---
const metadataQueue = [];
let metadataWorkers = 0;

const rowObserver = new IntersectionObserver((rows) => {
  for (const row of rows) {
    if (!row.isIntersecting) continue;
    rowObserver.unobserve(row.target);
    const item = playlist.find(({ id }) => id === (row.target as HTMLElement).dataset.id);
    if (item && !item.metadata.duration && !metadataQueue.includes(item)) metadataQueue.push(item);
  }
  while (metadataWorkers < 2 && metadataQueue.length) void readQueuedMetadata();
}, { root: document.getElementById("playlist-panel"), rootMargin: "200px" });

async function readQueuedMetadata() {
  metadataWorkers++;
  try {
    for (let item = metadataQueue.shift(); item; item = metadataQueue.shift()) {
      if (!playlist.includes(item)) continue;
      const info = await ipcRenderer.invoke("probe-media-info", item.path).catch(() => null);
      if (!info) continue;
      item.metadata.duration = Number(info.format.duration) || 0;
      if (isAudioFile(item.path)) {
        item.metadata.title = info.format.title || item.metadata.title;
        item.metadata.artist = info.format.artist || "Unknown Artist";
      }
      updatePlaylistRow(item);
      savePlaylist();
    }
  } finally {
    metadataWorkers--;
  }
}

const findRow = (item) => playlistElement.querySelector<HTMLElement>(`.playlist-item[data-id="${item.id}"]`);

function updatePlaylistRow(item) {
  const row = findRow(item);
  if (!row) return;
  row.querySelector(".title").textContent = item.metadata.title;
  row.querySelector(".duration").textContent = formatTime(item.metadata.duration);
  if (playlist[currentIndex] === item) updateWindowTitle();
}

/** Redraws the list once, however many changes were made in the same turn. */
function updatePlaylistUI() {
  if (playlistRenderPending) return;
  playlistRenderPending = true;
  queueMicrotask(() => {
    playlistRenderPending = false;
    renderPlaylist();
  });
}

function renderPlaylist() {
  rowObserver.disconnect();
  const rows = document.createDocumentFragment();
  playlist.forEach((item, index) => {
    const row = document.createElement("div");
    row.className = `playlist-item ${index === currentIndex ? "active" : ""}`;
    row.draggable = true;
    row.dataset.index = index.toString();
    row.dataset.id = item.id;
    row.innerHTML = `
      <div class="playlist-item-content">
        <span class="title" title="${escapeHtml(path.basename(item.path))}">${escapeHtml(item.metadata.title)}</span>
        <div class="playlist-item-controls">
          <span class="duration">${formatTime(item.metadata.duration)}</span>
          <button class="remove-button">X</button>
        </div>
      </div>`;
    rows.appendChild(row);
  });
  const bottomDropZone = document.createElement("div");
  bottomDropZone.className = "bottom-drop-zone";
  if (playlist.length) rows.appendChild(bottomDropZone);
  playlistElement.replaceChildren(rows);
  document.querySelector<HTMLElement>(".playlist-empty").style.display = playlist.length ? "none" : "";

  playlistElement.querySelectorAll(".playlist-item").forEach((row, index) => {
    if (!playlist[index].metadata.duration) rowObserver.observe(row);
  });
}

playlistElement.addEventListener("click", (e) => {
  const target = e.target as HTMLElement;
  const row = target.closest<HTMLElement>(".playlist-item");
  const index = playlist.findIndex(({ id }) => id === row?.dataset.id);
  if (index === -1) return;
  if (target.closest(".remove-button")) {
    removeFromPlaylist(index);
  } else {
    currentIndex = index;
    if (isShuffling) currentShuffleIndex = shuffledIndices.indexOf(index);
    playFile(playlist[index].path);
  }
});
playlistElement.addEventListener("dragstart", handleDragStart);
playlistElement.addEventListener("dragend", handleDragEnd);
playlistElement.addEventListener("dragover", handleDragOver);
playlistElement.addEventListener("drop", handleDrop);

let draggedElement = null;

function handleDragStart(e) {
  draggedElement = e.target.closest(".playlist-item");
  draggedElement.classList.add("dragging");
  e.dataTransfer.effectAllowed = "move";
}

function handleDragEnd() {
  draggedElement?.classList.remove("dragging");
  draggedElement = null;

  // Remove all drag-over classes
  document.querySelectorAll(".drag-over").forEach((item) => {
    item.classList.remove("drag-over");
  });
}

function handleDragOver(e) {
  // Files dragged in from outside are handled by the document.
  if (!draggedElement) return;
  e.preventDefault();
  e.stopPropagation();

  const container = e.currentTarget;
  const items = [
    ...container.querySelectorAll(".playlist-item:not(.dragging)"),
  ];

  // Get mouse position relative to container
  const mouseY = e.clientY;

  // Find the element we're hovering over
  let closestItem = null;
  let closestOffset = Number.NEGATIVE_INFINITY;

  items.forEach((item) => {
    const box = item.getBoundingClientRect();
    const offset = mouseY - box.top - box.height / 2;

    if (offset < 0 && offset > closestOffset) {
      closestOffset = offset;
      closestItem = item;
    }
  });

  // Remove existing drag-over classes
  items.forEach((item) => item.classList.remove("drag-over"));

  if (closestItem) {
    closestItem.classList.add("drag-over");
  } else if (mouseY > items[items.length - 1]?.getBoundingClientRect().bottom) {
    // If we're below the last item, highlight the bottom drop zone
    container.querySelector(".bottom-drop-zone").classList.add("drag-over");
  }
}

function handleDrop(e) {
  // Files dragged in from outside are handled by the document.
  if (!draggedElement) return;
  e.preventDefault();
  e.stopPropagation();

  const draggedIndex = parseInt(draggedElement.dataset.index);
  const container = e.currentTarget;
  const items = [
    ...container.querySelectorAll(".playlist-item:not(.dragging)"),
  ];
  const mouseY = e.clientY;

  // Find drop position
  let dropIndex;
  const lastItem = items[items.length - 1];

  if (lastItem && mouseY > lastItem.getBoundingClientRect().bottom) {
    // If dropping below last item, set to end of playlist
    dropIndex = playlist.length;
  } else {
    // Find position between items
    for (let i = 0; i < items.length; i++) {
      const box = items[i].getBoundingClientRect();
      if (mouseY < box.top + box.height / 2) {
        dropIndex = parseInt(items[i].dataset.index);
        break;
      }
    }
    // If no position found above items, use last position
    if (dropIndex === undefined) {
      dropIndex = playlist.length;
    }
  }

  const current = playlist[currentIndex];
  changePlaylist(() => {
    const [movedItem] = playlist.splice(draggedIndex, 1);
    playlist.splice(dropIndex > draggedIndex ? dropIndex - 1 : dropIndex, 0, movedItem);
    if (current) currentIndex = playlist.indexOf(current);
  });
}

async function playFile(filePath) {
  const sourcePath = toFileSystemPath(filePath);
  if (!sourcePath) return;

  const requestId = ++playRequestId;
  const isStale = () => requestId !== playRequestId;

  dismissResumeDialog();
  hideUpNext();
  unloadMedia();
  subtitlesManager.clearSubtitles();
  updatePlaylistUI();
  updateWindowTitle();
  loadedSourcePath = sourcePath;
  preparationExhausted = false;
  repackTried = false;

  // Pre-flight check and conversion for unsupported video/audio streams (e.g. E-AC3)
  let playbackPath = sourcePath;
  try {
    playbackPath = toFileSystemPath(await ipcRenderer.invoke("prepare-media-for-playback", sourcePath));
  } catch (err) {
    if (isStale()) return;
    if (isCancelled(err)) {
      unloadMedia();
      return;
    }
    // Try the original as it is; every way of converting it has already failed.
    preparationExhausted = true;
    console.warn("Preparation failed, trying the original file:", err);
  }
  if (isStale()) return;

  loadedPlaybackPath = playbackPath;
  mediaPlayer.src = toMediaUrl(playbackPath);
  if (isAudioFile(sourcePath)) loadCoverArt(sourcePath);
  subtitlesManager.detectSubtitles(sourcePath).catch((err) => console.warn("Error loading subtitles:", err));

  const lastPosition = store.get("rememberPlayback", true) ? getLastPosition(sourcePath) : null;
  if (lastPosition && lastPosition.position > MINIMUM_POSITION) {
    const shouldResume = await showResumeDialog(sourcePath, lastPosition.position);
    if (isStale() || shouldResume === null) return;
    if (shouldResume) {
      await waitForMetadata();
      if (isStale()) return;
      mediaPlayer.currentTime = lastPosition.position;
    } else {
      removeLastPosition(sourcePath);
    }
  }

  try {
    await mediaPlayer.play();
  } catch (error) {
    // Media errors arrive through the "error" event; AbortError means something newer took over.
    if (isStale() || error.name === "AbortError" || error.name === "NotSupportedError" || mediaPlayer.error) return;
    console.error("Error playing file:", error);
    unloadMedia();
    showMediaPlaybackError(error);
  }
}

// --- Album art ---
let coverUrl = null;

function setCoverArt(url) {
  if (coverUrl) URL.revokeObjectURL(coverUrl);
  coverUrl = url;
  if (url) mediaPlayer.poster = url;
  else mediaPlayer.removeAttribute("poster");
}

async function loadCoverArt(sourcePath) {
  try {
    // Loaded on first use: it costs about 65 ms, and only audio files need it.
    const { parseFile, selectCover } = require("music-metadata");
    const cover = selectCover((await parseFile(sourcePath, { duration: false })).common.picture);
    if (cover && loadedSourcePath === sourcePath) setCoverArt(URL.createObjectURL(new Blob([cover.data], { type: cover.format })));
  } catch (error) {
    console.warn("Could not read album art:", error);
  }
}

// --- Up next: offers the following episode when the playlist has ended ---
let upNextPanel = null;

function hideUpNext() {
  upNextPanel?.remove();
  upNextPanel = null;
}

async function offerNextEpisode(sourcePath) {
  const requestId = playRequestId;
  const next = await findNextEpisode(sourcePath).catch(() => null);
  if (!next || requestId !== playRequestId || playlist.some((item) => item.path === next)) return;
  hideUpNext();
  upNextPanel = document.createElement("div");
  upNextPanel.className = "up-next";
  upNextPanel.innerHTML = `<div>Up next</div><strong>${escapeHtml(fileDisplayTitle(next))}</strong><div class="resume-buttons"><button data-play>Play</button><button>Not now</button></div>`;
  upNextPanel.addEventListener("click", (e) => {
    const button = (e.target as HTMLElement).closest("button");
    if (!button) return;
    hideUpNext();
    if (button.hasAttribute("data-play")) playNewFiles([next]);
  });
  document.getElementById("player-container").appendChild(upNextPanel);
}

function updatePlayPauseIcon(isPaused) {
  playPauseBtn.classList.toggle("is-paused", Boolean(isPaused));
  playPauseBtn.classList.toggle("is-playing", !isPaused);
  playPauseBtn.innerHTML = isPaused
    ? `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>`
    : `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg>`;
}

let savePositionInterval;
mediaPlayer.addEventListener("play", () => {
  updatePlayPauseIcon(false);
  hideUpNext();
  showControls();
  // Save position every 5 seconds while playing
  clearInterval(savePositionInterval);
  savePositionInterval = setInterval(saveCurrentPosition, 5000);
});

mediaPlayer.addEventListener("pause", () => {
  updatePlayPauseIcon(true);
  showControls();
  clearInterval(savePositionInterval);
  saveCurrentPosition();
});

// Save before the window closes
window.addEventListener("beforeunload", () => {
  saveCurrentPosition();
  store.set("lastVolume", lastVolume);
  store.set("playlist", playlist);
});

mediaPlayer.addEventListener("wheel", (e) => {
  e.preventDefault();
  setVolumeRelative(e.deltaY > 0 ? -0.05 : 0.05);
});

function removeFromPlaylist(index) {
  if (index === currentIndex) {
    if (playlist.length === 1) {
      clearPlaylist();
      return;
    }
    playNext();
  }

  changePlaylist(() => {
    playlist.splice(index, 1);
    if (currentIndex > index) currentIndex--;
  });
}

function clearPlaylist() {
  playRequestId++;
  ipcRenderer.send("prepare:cancel");
  dismissResumeDialog();
  hideUpNext();
  unloadMedia();
  subtitlesManager.clearSubtitles();

  playlist = [];
  currentIndex = -1;
  shuffledIndices = [];
  currentShuffleIndex = -1;

  updatePlaylistUI();
  updateWindowTitle();
  savePlaylist();
}

// Looping a single file is done by the <video> element itself, which then never ends.
function handleMediaEnd() {
  const finishedPath = loadedSourcePath;
  if (finishedPath) removeLastPosition(finishedPath);

  // Shuffle keeps going: playNext() starts a new sequence when one is finished.
  if (playlist.length > 0 && (isLooping || isShuffling || currentIndex < playlist.length - 1)) {
    playNext();
    return;
  }
  mediaPlayer.currentTime = 0;
  updatePlayPauseIcon(true);
  if (finishedPath) offerNextEpisode(finishedPath);
}

clearPlaylistBtn.addEventListener("click", () => {
  if (playlist.length > 0) {
    clearPlaylist();
  }
});

// IPC Events
ipcRenderer.on("change-theme", (_, themeName) => {
  applyTheme(themeName);
});
ipcRenderer.on("menu-open-files", openFiles);
ipcRenderer.on("menu-open-folder", openFolder);
ipcRenderer.on("menu-clear-playlist", clearPlaylist);
ipcRenderer.on("menu-play-pause", togglePlayPause);
ipcRenderer.on("menu-stop", stopPlayback);
ipcRenderer.on("menu-previous", playPrevious);
ipcRenderer.on("menu-next", playNext);
ipcRenderer.on("menu-seek-relative", (_, seconds) => seekRelative(seconds));
ipcRenderer.on("menu-toggle-shuffle", toggleShuffle);
ipcRenderer.on("menu-toggle-repeat", toggleLoop);
ipcRenderer.on("menu-set-playback-speed", (_, speed) => setPlaybackSpeed(speed));
ipcRenderer.on("menu-toggle-mute", toggleMute);
ipcRenderer.on("menu-volume-relative", (_, delta) => setVolumeRelative(delta));
ipcRenderer.on("menu-fullscreen", toggleFullscreen);
ipcRenderer.on("toggle-media-info", toggleMediaInfoOverlay);

ipcRenderer.on("toggle-remember-playback", (_, enabled) => {
  store.set("rememberPlayback", enabled);
});
// Files from Explorer, the command line or a second launch: play them, whatever is on now.
ipcRenderer.on("files-opened", (_, filePaths) => {
  if (!filePaths?.length) return;
  // Nothing has played since launch, so the restored playlist is replaced.
  if (currentIndex === -1) {
    playlist = [];
    shuffledIndices = [];
  }
  playNewFiles(filePaths);
});

// Drag and drop support
document.addEventListener("dragover", (e) => {
  e.preventDefault();
  e.stopPropagation();
});

document.addEventListener("drop", (e) => {
  e.preventDefault();
  e.stopPropagation();

  const filePaths = Array.from(e.dataTransfer?.files ?? [])
    .map((file) => webUtils.getPathForFile(file))
    .filter((filePath) => filePath && supportedFormats.includes(path.extname(filePath).toLowerCase()));

  if (!filePaths.length) return;
  if (currentIndex === -1) playNewFiles(filePaths);
  else filePaths.forEach((filePath) => addToPlaylist(filePath));
});

// Error handling
mediaPlayer.addEventListener("error", handleMediaPlaybackError);

// --- Start: Transcode Overlay Logic ---

document.addEventListener("DOMContentLoaded", () => {
    // 1. Dynamically create the overlay and its children
    const transcodeOverlay = document.createElement('div');
    transcodeOverlay.id = 'transcode-overlay';
    // Apply styling so it behaves as an overlay without needing external CSS
    Object.assign(transcodeOverlay.style, {
        position: 'absolute',
        top: '0',
        left: '0',
        width: '100%',
        height: '100%',
        backgroundColor: 'rgba(0, 0, 0, 0.85)',
        zIndex: '2000', // Above the controls, below dialogs
        display: 'none', // Hidden by default
        flexDirection: 'column',
        justifyContent: 'center',
        alignItems: 'center',
        color: 'white',
        fontFamily: 'system-ui, -apple-system, sans-serif'
    });

    const transcodeStatusText = document.createElement('h2');
    transcodeStatusText.id = 'transcode-status-text';
    transcodeStatusText.style.marginBottom = '20px';
    transcodeStatusText.innerText = 'Transcoding...';

    const progressBarContainer = document.createElement('div');
    Object.assign(progressBarContainer.style, {
        width: '60%',
        maxWidth: '400px',
        height: '24px',
        backgroundColor: '#333',
        borderRadius: '12px',
        overflow: 'hidden',
        position: 'relative'
    });

    const transcodeProgressBar = document.createElement('div');
    transcodeProgressBar.id = 'transcode-progress-bar';
    Object.assign(transcodeProgressBar.style, {
        width: '0%',
        height: '100%',
        backgroundColor: '#4CAF50',
        transition: 'width 0.2s ease-in-out'
    });

    const transcodePercentage = document.createElement('span');
    transcodePercentage.id = 'transcode-percentage';
    Object.assign(transcodePercentage.style, {
        position: 'absolute',
        top: '50%',
        left: '50%',
        transform: 'translate(-50%, -50%)',
        fontSize: '12px',
        fontWeight: 'bold',
        textShadow: '0 1px 2px rgba(0,0,0,0.5)'
    });
    transcodePercentage.innerText = '0%';

    // Assemble the DOM structure
    progressBarContainer.appendChild(transcodeProgressBar);
    progressBarContainer.appendChild(transcodePercentage);
    
    transcodeOverlay.appendChild(transcodeStatusText);
    transcodeOverlay.appendChild(progressBarContainer);
    
    const cancelButton = document.createElement('button');
    cancelButton.innerText = 'Cancel';
    Object.assign(cancelButton.style, { marginTop: '20px', padding: '8px 20px' });
    cancelButton.addEventListener('click', () => ipcRenderer.send('prepare:cancel'));
    transcodeOverlay.appendChild(cancelButton);

    // Only the player is covered, so another file can still be picked from the playlist
    document.getElementById('player-container').appendChild(transcodeOverlay);

    const showProgress = (percent) => {
        transcodeProgressBar.style.width = `${percent}%`;
        transcodePercentage.innerText = `${percent}%`;
    };

    // 2. Set up the IPC listeners using the newly created elements
    let showTimer = null;
    ipcRenderer.on('transcode-status', (_event, status) => {
        transcodeStatusText.innerText = status;
        showProgress(0);
        // Most files only need a quick check; do not flash the overlay for those.
        if (transcodeOverlay.style.display === 'none' && !showTimer) {
            showTimer = setTimeout(() => { transcodeOverlay.style.display = 'flex'; }, 400);
        }
    });

    ipcRenderer.on('transcode-progress', (_event, percent) => showProgress(percent));

    ipcRenderer.on('transcode-complete', () => {
        clearTimeout(showTimer);
        showTimer = null;
        transcodeOverlay.style.display = 'none';
        showProgress(0);
    });
});

// --- End: Transcode Overlay Logic ---

// --- Start: Update Status Toast ---
// main.ts / menu-template.ts send 'update-message' and 'update-progress' over
// IPC when checking/downloading app updates. Positioned above the control bar
// (which spans the full width at the bottom, ~15px padding, z-index 1000) so
// it can never overlap it, and sized to its content instead of full-width.

document.addEventListener("DOMContentLoaded", () => {
    const updateToast = document.createElement('div');
    updateToast.id = 'update-status-toast';
    Object.assign(updateToast.style, {
        position: 'fixed',
        bottom: '110px',
        right: '20px',
        maxWidth: '320px',
        padding: '10px 14px',
        borderRadius: '6px',
        backgroundColor: 'rgba(0, 0, 0, 0.85)',
        color: 'white',
        fontSize: '13px',
        fontFamily: 'system-ui, -apple-system, sans-serif',
        zIndex: '900',
        display: 'none',
        alignItems: 'center',
        gap: '8px',
        boxShadow: '0 2px 10px rgba(0, 0, 0, 0.4)'
    });

    const updateStatusText = document.createElement('span');
    updateStatusText.id = 'update-status-text';

    const updateStatusProgress = document.createElement('span');
    updateStatusProgress.id = 'update-status-progress';

    updateToast.appendChild(updateStatusText);
    updateToast.appendChild(updateStatusProgress);
    document.body.appendChild(updateToast);

    let hideTimeout = null;

    ipcRenderer.on('update-error', (_event, message) => showUpdateMessage(`Update failed: ${message}`, 8000));
    ipcRenderer.on('update-message', (_event, message) => showUpdateMessage(message));

    function showUpdateMessage(message, duration = 4000) {
        updateStatusText.innerText = message;
        updateStatusProgress.innerText = '';
        updateToast.style.display = 'flex';

        if (hideTimeout) clearTimeout(hideTimeout);
        hideTimeout = setTimeout(() => {
            updateToast.style.display = 'none';
        }, duration);
    }

    ipcRenderer.on('update-progress', (_event, percent) => {
        clearTimeout(hideTimeout);
        if (percent >= 100) hideTimeout = setTimeout(() => { updateToast.style.display = 'none'; }, 4000);
        updateToast.style.display = 'flex';
        updateStatusProgress.innerText = `${Math.round(percent)}%`;
    });
});

// --- End: Update Status Toast ---

// --- Start: Themed App Dialog ---
// Replaces the native OS message box for Help menu popups (About, Release
// Notes, Keyboard Shortcuts, Check for Updates, Hardware Acceleration restart,
// Set as Default Player) with an in-window dialog that matches the app's own
// dark theme. Main process sends 'show-app-dialog' with the same
// {title, message, detail, buttons, defaultId} shape dialog.showMessageBox
// took; we send back 'app-dialog-response' with {response: index}.

document.addEventListener("DOMContentLoaded", () => {
    const overlay = document.createElement('div');
    overlay.id = 'app-dialog-overlay';
    Object.assign(overlay.style, {
        position: 'fixed',
        inset: '0',
        backgroundColor: 'rgba(0, 0, 0, 0.6)',
        zIndex: '10000',
        display: 'none',
        alignItems: 'center',
        justifyContent: 'center'
    });

    const box = document.createElement('div');
    Object.assign(box.style, {
        background: 'var(--bg-dark, #232323)',
        color: 'var(--text-color, #e0e0e0)',
        borderRadius: '10px',
        padding: '24px 28px',
        maxWidth: '420px',
        width: '90%',
        maxHeight: '80vh',
        overflowY: 'auto',
        boxShadow: '0 10px 40px rgba(0, 0, 0, 0.5)',
        border: '1px solid rgba(255, 255, 255, 0.08)',
        fontFamily: 'system-ui, -apple-system, sans-serif',
        textAlign: 'center'
    });

    const titleEl = document.createElement('h2');
    Object.assign(titleEl.style, {
        margin: '0 0 14px',
        color: 'var(--primary-color, #ff6600)',
        fontSize: '17px'
    });

    const messageEl = document.createElement('p');
    Object.assign(messageEl.style, {
        margin: '0 0 8px',
        fontSize: '14px',
        whiteSpace: 'pre-line',
        textAlign: 'left'
    });

    const detailEl = document.createElement('p');
    Object.assign(detailEl.style, {
        margin: '0 0 18px',
        fontSize: '13px',
        color: 'rgba(255, 255, 255, 0.65)',
        whiteSpace: 'pre-line',
        textAlign: 'left'
    });

    const buttonRow = document.createElement('div');
    Object.assign(buttonRow.style, {
        display: 'flex',
        gap: '10px',
        justifyContent: 'center',
        marginTop: '4px'
    });

    box.appendChild(titleEl);
    box.appendChild(messageEl);
    box.appendChild(detailEl);
    box.appendChild(buttonRow);
    overlay.appendChild(box);
    document.body.appendChild(overlay);

    let dialogId = null;

    function closeAppDialog(responseIndex) {
        overlay.style.display = 'none';
        if (dialogId) ipcRenderer.send('app-dialog-response', { id: dialogId, response: responseIndex });
        dialogId = null;
    }

    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) {
            closeAppDialog(-1);
        }
    });

    document.addEventListener('keydown', (e) => {
        if (overlay.style.display === 'flex' && e.key === 'Escape') {
            closeAppDialog(-1);
        }
    });

    ipcRenderer.on('show-app-dialog', (_event, options) => {
        // Answer a dialog this one replaces, so nobody keeps waiting for it.
        if (dialogId) closeAppDialog(-1);
        dialogId = options.id;
        titleEl.innerText = options.title || '';
        titleEl.style.display = options.title ? '' : 'none';
        messageEl.innerText = options.message || '';
        messageEl.style.display = options.message ? '' : 'none';
        detailEl.innerText = options.detail || '';
        detailEl.style.display = options.detail ? '' : 'none';

        const defaultIndex = typeof options.defaultId === 'number' ? options.defaultId : 0;
        const buttons = options.buttons && options.buttons.length ? options.buttons : ['OK'];

        buttonRow.innerHTML = '';
        buttons.forEach((label, index) => {
            const isDefault = index === defaultIndex;
            const btn = document.createElement('button');
            btn.innerText = label;
            Object.assign(btn.style, {
                padding: '8px 16px',
                border: isDefault ? '1px solid var(--primary-color, #ff6600)' : '1px solid rgba(255, 255, 255, 0.1)',
                borderRadius: '5px',
                background: isDefault ? 'var(--primary-color, #ff6600)' : 'rgba(255, 255, 255, 0.05)',
                color: isDefault ? '#fff' : 'var(--text-color, #e0e0e0)',
                cursor: 'pointer',
                fontSize: '13px'
            });
            btn.addEventListener('click', () => closeAppDialog(index));
            buttonRow.appendChild(btn);
        });

        overlay.style.display = 'flex';
    });
});

// --- End: Themed App Dialog ---

// --- Dialogs that are only loaded and built when first opened ---
function lazyDialog(create) {
  let dialog = null;
  return () => (dialog ??= create()).open();
}

const openConvertDialog = lazyDialog(() =>
  require("./modules/convertDialog").createConvertDialog(() => loadedSourcePath, (filePath) => playNewFiles([filePath])));
const openDownloader = lazyDialog(() =>
  require("./modules/downloaderUI").createDownloader({
    play: (filePath) => playNewFiles([filePath]),
    enqueue: (filePath) => addToPlaylist(filePath),
  }));
const openHardwareAcceleration = lazyDialog(() =>
  require("./modules/hardwareAccelerations").createHardwareAccelerationDialog());

ipcRenderer.on("menu-convert-file", openConvertDialog);
ipcRenderer.on("menu-open-downloader", openDownloader);
ipcRenderer.on("menu-open-hw-accel", openHardwareAcceleration);
document.getElementById("download-media").addEventListener("click", openDownloader);

// Every listener above exists now, so the main process can hand over files to open.
document.addEventListener("DOMContentLoaded", () => ipcRenderer.send("renderer-ready"));

export {};
