const store = require('./store');
const fs = require('fs').promises;
const path = require('path');
const { ipcRenderer } = require('electron');

const MAX_FILES = 10000;

async function getMediaFilesFromFolder(folderPath) {
    const mediaFiles = [];
    const visited = new Set();

    async function scan(dir) {
        let entries;
        try {
            // Links can point back up the tree; visiting each real folder once ends the loop.
            const real = await fs.realpath(dir);
            if (visited.has(real)) return;
            visited.add(real);
            entries = await fs.readdir(dir, { withFileTypes: true });
        } catch (error) {
            if (dir === folderPath) throw error;
            console.warn('Skipped unreadable folder:', dir, error);
            return;
        }
        entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

        for (const entry of entries) {
            if (mediaFiles.length >= MAX_FILES) return;
            const filePath = path.join(dir, entry.name);
            const isFolder = entry.isSymbolicLink()
                ? await fs.stat(filePath).then((s) => s.isDirectory(), () => false)
                : entry.isDirectory();
            if (isFolder) await scan(filePath);
            else if (supportedFormats.includes(path.extname(entry.name).toLowerCase())) mediaFiles.push(filePath);
        }
    }

    await scan(folderPath);
    return mediaFiles;
}

/** Adds files after the current playlist and plays the first of them. */
function playNewFiles(filePaths) {
    const firstNewIndex = playlist.length;
    filePaths.forEach((filePath) => addToPlaylist(filePath));
    currentIndex = firstNewIndex;
    playFile(filePaths[0]);
    store.set('playlist', playlist);
}

async function openFolder() {
    const result = await ipcRenderer.invoke('open-folder');
    if (!result || !result.filePaths || result.filePaths.length === 0) return;

    try {
        const mediaFiles = await getMediaFilesFromFolder(result.filePaths[0]);
        if (mediaFiles.length === 0) {
            alert('No supported media files found in the selected folder.');
            return;
        }
        playNewFiles(mediaFiles);
    } catch (error) {
        console.error('Error scanning folder:', error);
        alert('Error scanning folder for media files.');
    }
}

async function openFiles() {
    const filePaths = await ipcRenderer.invoke('open-files');
    if (!filePaths || filePaths.length === 0) return;
    playNewFiles(filePaths);
}

module.exports = { getMediaFilesFromFolder, openFiles, openFolder, playNewFiles };
export {};
