const store = require('./store');
const { debounce } = require('./utils');

const volumeSlider = document.getElementById("volume-slider") as HTMLInputElement;
const previousBtn = document.getElementById("previous") as HTMLButtonElement;
const nextBtn = document.getElementById("next") as HTMLButtonElement;
const playPauseBtn = document.getElementById("play-pause") as HTMLButtonElement;
const muteBtn = document.getElementById("mute") as HTMLButtonElement;

playPauseBtn.addEventListener("click", togglePlayPause);
previousBtn.addEventListener("click", playPrevious);
nextBtn.addEventListener("click", playNext);
muteBtn.addEventListener("click", toggleMute);
volumeSlider.addEventListener("input", updateVolume);

const ICON = (paths) => `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>${paths}</svg>`;
const MUTED_ICON = ICON('<line x1="23" y1="9" x2="17" y2="15"></line><line x1="17" y1="9" x2="23" y2="15"></line>');
const VOLUME_ICON = ICON('<path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path>');
const DEFAULT_VOLUME = 0.5;

// Holding a volume key or scrolling fires many times a second; write once it settles.
const saveVolume = debounce(() => store.set("lastVolume", lastVolume), 300);

/** The one place that changes the volume, so slider, icon and tooltip always agree. */
function setVolume(volume, { remember = true } = {}) {
  const next = Math.max(0, Math.min(1, Number(volume) || 0));
  mediaPlayer.volume = next;
  const percent = (next * 100).toString();
  volumeSlider.value = percent;
  volumeSlider.style.setProperty("--volume-percent", percent);
  muteBtn.innerHTML = next === 0 ? MUTED_ICON : VOLUME_ICON;
  const tooltip = document.querySelector(".volume-tooltip");
  if (tooltip) tooltip.textContent = `${Math.round(next * 100)}%`;
  if (remember) {
    lastVolume = next;
    saveVolume();
  }
}

function togglePlayPause() {
  if (!mediaPlayer.hasAttribute("src")) {
    // Nothing loaded yet: start the restored playlist instead of failing silently.
    if (!playlist.length) return;
    if (currentIndex === -1) currentIndex = 0;
    playFile(playlist[currentIndex].path);
  } else if (mediaPlayer.paused) {
    mediaPlayer.play().catch((error) => {
      if (error.name !== "AbortError") console.error("Error playing media:", error);
    });
  } else {
    mediaPlayer.pause();
  }
}

function playNext() {
  if (playlist.length === 0) return;

  if (isShuffling) {
    if (currentShuffleIndex >= 0 && currentShuffleIndex < shuffledIndices.length - 1) {
      currentShuffleIndex++;
    } else {
      // Sequence finished: start a new one that does not open with the file that just played.
      const previous = currentIndex;
      shuffledIndices = generateShuffledPlaylist(-1);
      if (shuffledIndices.length > 1 && shuffledIndices[0] === previous) shuffledIndices.push(shuffledIndices.shift());
      currentShuffleIndex = 0;
    }
    currentIndex = shuffledIndices[currentShuffleIndex];
  } else {
    currentIndex = (currentIndex + 1) % playlist.length;
  }

  playFile(playlist[currentIndex].path);
}

function playPrevious() {
  if (playlist.length === 0) return;
  if (isShuffling && currentShuffleIndex > 0) {
    currentIndex = shuffledIndices[--currentShuffleIndex];
  } else {
    currentIndex = (currentIndex - 1 + playlist.length) % playlist.length;
  }
  playFile(playlist[currentIndex].path);
}

function toggleMute() {
  // The volume before muting stays in lastVolume; it can be 0 if the slider was dragged down.
  if (mediaPlayer.volume > 0) {
    lastVolume = mediaPlayer.volume;
    setVolume(0, { remember: false });
  } else {
    setVolume(lastVolume > 0 ? lastVolume : DEFAULT_VOLUME);
  }
}

function updateVolume() {
  setVolume(parseFloat(volumeSlider.value) / 100);
}

module.exports = {
  volumeSlider,
  previousBtn,
  nextBtn,
  playPauseBtn,
  muteBtn,
  setVolume,
  updateVolume,
  toggleMute,
  playPrevious,
  playNext,
  togglePlayPause,
};

export {};
