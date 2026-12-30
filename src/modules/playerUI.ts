const { isModalOpen } = require("./utils");
const controlsOverlay = document.getElementById("controls-overlay");

function showControls() {
  if (controlsOverlay.style.opacity !== "1") {
    controlsOverlay.style.opacity = "1";
    document.body.classList.remove("hide-cursor");
  }

  clearTimeout(controlsTimeout);
  controlsTimeout = setTimeout(hideControls, INACTIVITY_TIMEOUT);
}

function controlsInUse() {
  const subtitleMenu = document.querySelector(".subtitle-menu") as HTMLElement;
  return mediaPlayer.paused || isDragging || controlsOverlay.matches(":hover") || isModalOpen() ||
    subtitleMenu?.style.display === "block" ||
    !!document.querySelector(".speed-options.open");
}

function hideControls() {
  if (controlsInUse()) {
    // Check again later instead of hiding something the user is working with.
    clearTimeout(controlsTimeout);
    controlsTimeout = setTimeout(hideControls, INACTIVITY_TIMEOUT);
    return;
  }
  controlsOverlay.style.opacity = "0";
  document.body.classList.add("hide-cursor");
}

function updateWindowTitle() {
  document.title =
    currentIndex === -1
      ? "ffinflow"
      : `${playlist[currentIndex].metadata.title} - ffinflow`;
}

function adjustForScreenSize() {
  const width = Math.max(window.innerWidth, MIN_WINDOW_WIDTH);

  if (width < 900) {
    // Adjust playlist panel
    playlistPanel.style.width = "280px";
    playerSection.style.minWidth = `${MIN_WINDOW_WIDTH - 280}px`; // Account for smaller playlist panel

    // Ensure controls stay visible
    document.querySelectorAll(".control-button").forEach((button) => {
      (button as HTMLElement).style.padding = "6px";
    });

    // Adjust volume slider
    const volumeControl = document.querySelector(".volume-control") as HTMLElement;
    if (volumeControl) {
      if (width < 800) {
        volumeControl.classList.add("vertical");

        // Make sure we have a tooltip for the volume
        if (!volumeControl.querySelector(".volume-tooltip")) {
          const tooltip = document.createElement("div");
          tooltip.className = "volume-tooltip";
          tooltip.textContent = Math.round(parseFloat(volumeSlider.value)) + "%";
          volumeControl.appendChild(tooltip);
        }
      } else {
        volumeControl.classList.remove("vertical");
        volumeControl.style.minWidth = "80px";
        volumeControl.style.width = "80px";
      }
    }
  } else {
    // Reset styles for larger screens
    playlistPanel.style.width = "320px";
    playerSection.style.minWidth = `${MIN_WINDOW_WIDTH - 320}px`;

    document.querySelectorAll(".control-button").forEach((button) => {
      (button as HTMLElement).style.padding = "8px";
    });

    const volumeControl = document.querySelector(".volume-control") as HTMLElement;
    if (volumeControl) {
      volumeControl.classList.remove("vertical");
      volumeControl.style.minWidth = "100px";
      volumeControl.style.width = "120px";
    }
  }
}

module.exports = {
  adjustForScreenSize,
  updateWindowTitle,
  hideControls,
  showControls,
};

export {};
