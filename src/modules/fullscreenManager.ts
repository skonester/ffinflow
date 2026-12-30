const { ipcRenderer } = require("electron");

const ICON = (paths) => `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
const EXIT_ICON = ICON('<path d="M8 3v3a2 2 0 0 1-2 2H3"></path><path d="M21 8h-3a2 2 0 0 1-2-2V3"></path><path d="M3 16h3a2 2 0 0 1 2 2v3"></path><path d="M16 21v-3a2 2 0 0 1 2-2h3"></path>');
const ENTER_ICON = ICON('<path d="M8 3H5a2 2 0 0 0-2 2v3"></path><path d="M21 8V5a2 2 0 0 0-2-2h-3"></path><path d="M3 16v3a2 2 0 0 0 2 2h3"></path><path d="M16 21h3a2 2 0 0 0 2-2v-3"></path>');

// The main process owns the window, so it reports every change (button, key, F11 or window manager).
ipcRenderer.on("window:fullscreen-changed", (_event, fullscreen) => {
  isFullscreen = fullscreen;
  const button = document.getElementById("fullscreen");
  if (button) button.innerHTML = fullscreen ? EXIT_ICON : ENTER_ICON;
  showControls();
});

function toggleFullscreen() {
  ipcRenderer.send("window:toggle-fullscreen");
}

module.exports = { toggleFullscreen };

export {};
