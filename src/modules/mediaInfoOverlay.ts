// The Media Info overlay (I key): what MediaInfo knows about the original file, and how it is
// being played right now. Loaded when it is first opened.
const { ipcRenderer } = require('electron');
const path = require('path');
const { escapeHtml, formatTime } = require('./utils');
const { describeRelease } = require('../media/release-name');

/** @param getPlayback returns { sourcePath, playbackPath } of the current file. */
function createMediaInfoOverlay(getPlayback) {
    let visible = false;
    let refreshTimer = null;
    let shownPath = null;
    let shownPlaybackPath = null;
    let copyLine = '';

    const overlay = document.createElement('div');
    overlay.id = 'media-info-osd';
    overlay.classList.add('hidden');
    document.getElementById('player-container').appendChild(overlay);

    overlay.addEventListener('click', (event) => {
        const chapter = (event.target as HTMLElement).closest<HTMLElement>('[data-seek]');
        if (chapter) mediaPlayer.currentTime = Number(chapter.dataset.seek);
    });

    const grid = (rows) => `<div class="media-info-grid">${rows.filter(([, value]) => value)
        .map(([label, value]) => `<span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong>`).join('')}</div>`;
    const heading = (title) => `<div class="media-info-title">${escapeHtml(title)}</div>`;

    function renderFile(body) {
        const release = shownPath && describeRelease(shownPath);
        const releaseLine = release ? [release.displayTitle, ...release.details].join('  |  ') : '';
        overlay.innerHTML = `
            <div class="media-info-name">${escapeHtml(shownPath ? path.basename(shownPath) : 'Nothing is playing')}</div>
            ${releaseLine ? grid([['Release', releaseLine]]) : ''}
            <div class="media-info-live"></div>
            ${body}`;
        renderPlayback();
    }

    /** Only this part changes while playing, so scrolling and unfolded settings are left alone. */
    function renderPlayback() {
        const live = overlay.querySelector('.media-info-live');
        if (!live) return;
        const { sourcePath, playbackPath } = getPlayback();
        if (!sourcePath) {
            live.innerHTML = '';
            return;
        }
        const { totalVideoFrames, droppedVideoFrames } = mediaPlayer.getVideoPlaybackQuality();
        let buffered = 0;
        for (let i = 0; i < mediaPlayer.buffered.length; i++) {
            if (mediaPlayer.buffered.start(i) <= mediaPlayer.currentTime) buffered = Math.max(0, mediaPlayer.buffered.end(i) - mediaPlayer.currentTime);
        }
        const state = playbackPath ? (mediaPlayer.paused ? 'Paused' : 'Playing') : 'Preparing';
        live.innerHTML = heading('Playback') + grid([
            ['State', `${state}  |  ${formatTime(mediaPlayer.currentTime)} / ${formatTime(mediaPlayer.duration)}  |  ${mediaPlayer.playbackRate}x`],
            ['Source', !playbackPath ? '' : playbackPath === sourcePath ? 'Original file, played directly' : `Converted copy${copyLine ? ` (${copyLine})` : ''}`],
            ['Frames', totalVideoFrames ? `${totalVideoFrames} decoded, ${droppedVideoFrames} dropped` : ''],
            ['Buffered', playbackPath ? `${buffered.toFixed(0)} s ahead` : ''],
        ]);
    }

    function renderReport(report) {
        const sections = report.sections.map(({ title, rows, settings }) => heading(title) + grid(rows)
            + (settings ? `<details class="media-info-settings"><summary>Encoder settings</summary>${escapeHtml(settings)}</details>` : ''));
        const chapters = report.chapters.length ? heading('Chapters') + `<div class="media-info-subtitles">${report.chapters
            .map(({ seconds, title }) => `<button class="media-info-chip" data-seek="${seconds}">${formatTime(seconds)} ${escapeHtml(title)}</button>`).join('')}</div>` : '';
        renderFile(sections.join('') + chapters);
    }

    async function describeCopy(sourcePath, playbackPath) {
        shownPlaybackPath = playbackPath;
        copyLine = '';
        if (!playbackPath || playbackPath === sourcePath) return;
        const [from, to] = await Promise.all([sourcePath, playbackPath].map((file) => ipcRenderer.invoke('probe-media-info', file).catch(() => null)));
        if (shownPlaybackPath !== playbackPath || !from || !to) return;
        const change = (name, before, after) => (!before || !after ? '' : before.codec === after.codec ? `${name} unchanged` : `${name} ${before.codec} to ${after.codec}`);
        const pictureOf = (info) => info.video.find((stream) => !stream.disposition.attached_pic);
        copyLine = [change('video', pictureOf(from), pictureOf(to)), change('audio', from.audio[0], to.audio[0])].filter(Boolean).join(', ');
        renderPlayback();
    }

    async function refresh() {
        const { sourcePath, playbackPath } = getPlayback();
        if (playbackPath !== shownPlaybackPath) void describeCopy(sourcePath, playbackPath);
        if (sourcePath === shownPath && overlay.childElementCount) {
            renderPlayback();
            return;
        }
        shownPath = sourcePath;
        renderFile(sourcePath ? '<div class="media-info-row">Reading the file...</div>' : '');
        if (!sourcePath) return;
        let report = null;
        try {
            report = await ipcRenderer.invoke('media-info:read', sourcePath);
        } catch (error) {
            console.warn('Unable to read media info:', error);
        }
        if (shownPath !== sourcePath) return;
        if (report) renderReport(report);
        else renderFile('<div class="media-info-row">The file could not be read.</div>');
    }

    function toggle() {
        visible = !visible;
        overlay.classList.toggle('hidden', !visible);
        clearInterval(refreshTimer);
        if (!visible) return;
        void refresh();
        // Also notices when another file has been opened.
        refreshTimer = setInterval(refresh, 500);
    }

    return { toggle };
}

module.exports = { createMediaInfoOverlay };
export {};
