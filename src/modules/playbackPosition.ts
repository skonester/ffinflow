const store = require('./store');

const LAST_POSITIONS_KEY = 'lastPositions';
const MAX_STORED_POSITIONS = 1000; // Limit number of stored positions to prevent excessive storage
const MINIMUM_DURATION = 60; // Only store position for media longer than 1 minute

const FINISHED = 0.95; // From here on the file counts as watched

let dismissActiveDialog = null;

// Function to save last position
function saveLastPosition(filePath, position, duration) {
    if (!filePath || !Number.isFinite(duration) || !Number.isFinite(position) || duration < MINIMUM_DURATION || position < MINIMUM_POSITION) return;
    if (position / duration > FINISHED) {
        removeLastPosition(filePath);
        return;
    }
    
    const positions = getStoredPositions();
    
    // Add new position
    positions[filePath] = {
        position: position,
        timestamp: Date.now(),
        duration: duration
    };
    
    // Remove oldest entries if we exceed MAX_STORED_POSITIONS
    const paths = Object.keys(positions);
    if (paths.length > MAX_STORED_POSITIONS) {
        const sortedPaths = paths.sort((a, b) => positions[b].timestamp - positions[a].timestamp);
        const pathsToRemove = sortedPaths.slice(MAX_STORED_POSITIONS);
        pathsToRemove.forEach(path => delete positions[path]);
    }
    
    store.set(LAST_POSITIONS_KEY, positions);
}

// Function to get stored positions
function getStoredPositions() {
    return store.get(LAST_POSITIONS_KEY, {});
}

// Function to get last position
function getLastPosition(filePath) {
    const positions = getStoredPositions();
    return positions[filePath] || null;
}

// Function to remove last position
function removeLastPosition(filePath) {
    const positions = getStoredPositions();
    if (!(filePath in positions)) return;
    delete positions[filePath];
    store.set(LAST_POSITIONS_KEY, positions);
}

/** Closes an open resume dialog as if "No" was not chosen: its promise resolves to null. */
function dismissResumeDialog() {
    if (dismissActiveDialog) dismissActiveDialog(null);
}

/** Resolves to true (resume), false (start over), or null when another file replaced this one. */
function showResumeDialog(filePath, position) {
    dismissResumeDialog();
    return new Promise(resolve => {
        const template = document.getElementById('resume-dialog-template') as HTMLTemplateElement;
        const dialog = (template.content.cloneNode(true) as DocumentFragment).firstElementChild as HTMLElement;
        dialog.dataset.filePath = filePath;
        dialog.querySelector('.resume-time').textContent = formatTime(position);

        const countdownElement = dialog.querySelector('.countdown');
        let timeLeft = 10;
        const showCountdown = () => { countdownElement.textContent = `Auto-starting from beginning in ${timeLeft}s`; };
        showCountdown();
        const countdown = setInterval(() => {
            timeLeft--;
            if (timeLeft <= 0) finish(false);
            else showCountdown();
        }, 1000);

        const finish = (answer) => {
            clearInterval(countdown);
            dialog.remove();
            dismissActiveDialog = null;
            resolve(answer);
        };
        dismissActiveDialog = finish;

        (dialog.querySelector('.resume-yes') as HTMLElement).onclick = () => finish(true);
        (dialog.querySelector('.resume-no') as HTMLElement).onclick = () => finish(false);
        document.getElementById('player-container').appendChild(dialog);
    });
}

module.exports = { showResumeDialog, dismissResumeDialog, removeLastPosition, getLastPosition, saveLastPosition }

export {};
