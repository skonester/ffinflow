// "Convert Media" dialog: transcodes a file with the ffmpeg binary already
// bundled with the app (see media/convert-service.ts in the main process).
// Built like ffinflow's other bolt-on dialogs -- plain DOM created at runtime
// and styled with the app's CSS variables -- so index.html/styles.css are
// untouched. Settings are optional: with them left alone the converter
// produces the same quality it always has.
const { ipcRenderer, shell } = require('electron');
const path = require('path');

const VIDEO_FORMATS = [
    { value: 'mp4', label: 'MP4 Video', extension: 'mp4', description: 'H.264 + AAC — plays everywhere, the safest choice for sharing.' },
    { value: 'mp4-copy', label: 'MP4 – keep original codecs (fast)', extension: 'mp4', description: 'Changes only the container: video and audio are copied untouched (HEVC, AV1, VP9, H.264, AAC, AC3, Opus…), so it finishes in seconds with no quality loss. Only tracks MP4 can’t hold are re-encoded.' },
    { value: 'mkv', label: 'MKV Video', extension: 'mkv', description: 'H.264 + AAC — same codecs as MP4, a more flexible container (multiple audio/subtitle tracks).' },
    { value: 'mkv-copy', label: 'MKV – keep original codecs (fast)', extension: 'mkv', description: 'Changes only the container: every video, audio and subtitle track is copied untouched. Finishes in seconds with no quality loss.' },
    { value: 'mkv-av1', label: 'MKV Video (AV1)', extension: 'mkv', description: 'AV1 + Opus — modern, royalty-free, noticeably smaller files. Needs a fairly recent player/device.' },
    { value: 'mov', label: 'MOV Video', extension: 'mov', description: 'H.264 + AAC — QuickTime container, what iPhones and mobile editors (CapCut, etc.) export natively.' },
];
const AUDIO_FORMATS = [
    { value: 'mp3', label: 'MP3 Audio', extension: 'mp3', description: 'The universal standard — plays on literally everything, small files.' },
    { value: 'wav', label: 'WAV Audio', extension: 'wav', description: 'Uncompressed — largest files, exact quality, best for editing.' },
    { value: 'ogg', label: 'OGG Audio', extension: 'ogg', description: 'Vorbis — open-source alternative to MP3, similar quality and size.' },
    { value: 'flac', label: 'FLAC Audio', extension: 'flac', description: 'Lossless compression — smaller than WAV with no quality loss.' },
    { value: 'm4a', label: 'M4A Audio', extension: 'm4a', description: 'AAC in an MP4 wrapper — what Apple devices use by default.' },
    { value: 'aac', label: 'AAC Audio', extension: 'aac', description: 'Better quality than MP3 at the same file size.' },
];
const AUDIO_EXTENSIONS = new Set(require('../media/extensions').AUDIO_EXTENSIONS);
const LOSSLESS_AUDIO_FORMATS = new Set(['wav', 'flac']);
const OPUS_FORMATS = new Set(['mkv-av1']);
// These always copy what they can, so the Fast copy checkbox doesn't apply to them.
const KEEP_CODEC_FORMATS = new Set(['mp4-copy', 'mkv-copy']);

// Mirrors DEFAULT_CONVERT_OPTIONS in media/convert-plan.ts.
const DEFAULT_SETTINGS = {
    resolution: 'original', quality: 'standard', speed: 'balanced', removeAudio: false,
    audioBitrate: 'auto', channels: 'original', sampleRate: 'original', volumeDb: 0, hardware: false, streamCopy: true,
};

const PRESETS = {
    video: [
        { id: 'standard', label: 'Standard', values: { resolution: 'original', quality: 'standard', speed: 'balanced' } },
        { id: 'web', label: 'Web (1080p)', values: { resolution: '1080', quality: 'standard', speed: 'balanced' } },
        { id: 'small', label: 'Smaller file (720p)', values: { resolution: '720', quality: 'small', speed: 'fast' } },
        { id: 'high', label: 'High quality', values: { resolution: 'original', quality: 'high', speed: 'slow' } },
    ],
    audio: [
        { id: 'standard', label: 'Standard', values: { audioBitrate: 'auto', channels: 'original', sampleRate: 'original', volumeDb: 0 } },
        { id: 'speech', label: 'Speech / podcast', values: { audioBitrate: '128k', channels: 'mono', sampleRate: '44100', volumeDb: 0 } },
        { id: 'hifi', label: 'Hi-Fi', values: { audioBitrate: '320k', channels: 'original', sampleRate: '48000', volumeDb: 0 } },
    ],
};

const FIELD_CHOICES = {
    resolution: [['original', 'Original'], ['1080', '1080p'], ['720', '720p'], ['480', '480p']],
    quality: [['high', 'High (larger file)'], ['standard', 'Standard'], ['small', 'Smaller file']],
    speed: [['fast', 'Faster'], ['balanced', 'Balanced'], ['slow', 'Slower (better compression)']],
    audioBitrate: [['auto', 'Automatic'], ['128k', '128 kbps'], ['192k', '192 kbps'], ['256k', '256 kbps'], ['320k', '320 kbps']],
    channels: [['original', 'Original'], ['stereo', 'Stereo'], ['mono', 'Mono']],
    sampleRate: [['original', 'Original'], ['44100', '44.1 kHz'], ['48000', '48 kHz']],
    volumeDb: [-6, -3, 0, 3, 6].map((db) => [String(db), db === 0 ? 'Unchanged' : `${db > 0 ? '+' : ''}${db} dB`]),
};

const MUTED = 'rgba(255, 255, 255, 0.65)';
const CONTROL_STYLE = {
    width: '100%', padding: '6px 8px', borderRadius: '5px', fontSize: '13px', boxSizing: 'border-box',
    background: '#1a1a1a', border: '1px solid rgba(255, 255, 255, 0.1)', color: 'var(--text-color, #e0e0e0)', colorScheme: 'dark',
};
const SECONDARY_BUTTON_STYLE = {
    padding: '8px 16px', border: '1px solid rgba(255, 255, 255, 0.1)', borderRadius: '5px',
    background: 'rgba(255, 255, 255, 0.05)', color: 'var(--text-color, #e0e0e0)', cursor: 'pointer', fontSize: '13px',
};

function formatClock(totalSeconds) {
    const s = Math.max(0, Math.round(totalSeconds));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

function formatBytes(bytes) {
    if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
    if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function fillSelect(select, choices) {
    select.innerHTML = '';
    for (const [value, label] of choices) {
        const option = document.createElement('option');
        option.value = value;
        option.innerText = label;
        // Native <option> popups don't inherit page CSS on Windows/Chromium
        // unless colored explicitly -- left default they render as a white list.
        Object.assign(option.style, { background: '#1a1a1a', color: '#e0e0e0' });
        select.appendChild(option);
    }
}

function fieldLabel(text) {
    const label = document.createElement('label');
    label.innerText = text;
    Object.assign(label.style, { display: 'block', fontSize: '12px', color: MUTED, margin: '0 0 6px' });
    return label;
}

/**
 * Builds the dialog and returns the function that opens it.
 * @param getCurrentFile returns the path of the file now playing, or null.
 * @param playFile plays a finished file in ffinflow.
 */
function createConvertDialog(getCurrentFile, playFile) {
    const overlay = document.createElement('div');
    overlay.id = 'convert-dialog-overlay';
    Object.assign(overlay.style, {
        position: 'fixed', inset: '0', backgroundColor: 'rgba(0, 0, 0, 0.6)', zIndex: '10000',
        display: 'none', alignItems: 'center', justifyContent: 'center',
    });

    const box = document.createElement('div');
    Object.assign(box.style, {
        background: 'var(--bg-dark, #232323)', color: 'var(--text-color, #e0e0e0)', borderRadius: '10px',
        padding: '24px 28px', maxWidth: '460px', width: '90%', maxHeight: '90vh', overflowY: 'auto', boxSizing: 'border-box', colorScheme: 'dark',
        boxShadow: '0 10px 40px rgba(0, 0, 0, 0.5)', border: '1px solid rgba(255, 255, 255, 0.08)',
        fontFamily: 'system-ui, -apple-system, sans-serif', textAlign: 'left',
    });

    const titleEl = document.createElement('h2');
    titleEl.innerText = 'Convert Media';
    Object.assign(titleEl.style, { margin: '0 0 16px', color: 'var(--primary-color, #ff6600)', fontSize: '17px' });

    const messageEl = document.createElement('p');
    Object.assign(messageEl.style, { margin: '0 0 14px', fontSize: '13px', display: 'none', whiteSpace: 'pre-line' });

    // --- Input file ---
    const inputRow = document.createElement('div');
    Object.assign(inputRow.style, { display: 'flex', gap: '8px', marginBottom: '14px' });
    const inputPathEl = document.createElement('div');
    Object.assign(inputPathEl.style, {
        flex: '1', padding: '7px 10px', borderRadius: '5px', fontSize: '13px',
        background: 'rgba(255, 255, 255, 0.05)', border: '1px solid rgba(255, 255, 255, 0.1)',
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: '0',
    });
    inputPathEl.innerText = 'No file selected';
    const browseBtn = document.createElement('button');
    browseBtn.innerText = 'Browse';
    Object.assign(browseBtn.style, SECONDARY_BUTTON_STYLE, { padding: '7px 14px' });
    inputRow.append(inputPathEl, browseBtn);

    // --- Output format ---
    const formatSelect = document.createElement('select');
    Object.assign(formatSelect.style, CONTROL_STYLE, { padding: '7px 10px', marginBottom: '8px' });
    const formatDescriptionEl = document.createElement('div');
    Object.assign(formatDescriptionEl.style, { fontSize: '12px', color: 'rgba(255, 255, 255, 0.55)', marginBottom: '14px', lineHeight: '1.4' });

    // --- What will happen (copy vs re-encode, per track) ---
    const planEl = document.createElement('div');
    Object.assign(planEl.style, {
        display: 'none', fontSize: '12px', lineHeight: '1.45', marginBottom: '14px', padding: '8px 10px', borderRadius: '6px',
        background: 'rgba(255, 255, 255, 0.03)', border: '1px solid rgba(255, 255, 255, 0.08)', whiteSpace: 'pre-line',
    });

    // --- Settings (collapsed by default) ---
    const settingsToggle = document.createElement('button');
    Object.assign(settingsToggle.style, {
        background: 'none', border: 'none', padding: '0', marginBottom: '12px', cursor: 'pointer',
        color: 'var(--primary-color, #ff6600)', fontSize: '12px',
    });
    const settingsPanel = document.createElement('div');
    Object.assign(settingsPanel.style, {
        display: 'none', marginBottom: '16px', padding: '12px', borderRadius: '6px',
        background: 'rgba(255, 255, 255, 0.03)', border: '1px solid rgba(255, 255, 255, 0.08)',
    });

    const settings = { ...DEFAULT_SETTINGS };
    const controls: Record<string, any> = {};
    const rows: Record<string, HTMLElement> = {};

    function settingRow(key, text) {
        const row = document.createElement('div');
        const select = document.createElement('select');
        Object.assign(select.style, CONTROL_STYLE);
        fillSelect(select, FIELD_CHOICES[key]);
        select.addEventListener('change', () => {
            settings[key] = key === 'volumeDb' ? Number(select.value) : select.value;
            syncSettingsUi();
        });
        row.append(fieldLabel(text), select);
        controls[key] = select;
        rows[key] = row;
        return row;
    }

    function grid(...children) {
        const el = document.createElement('div');
        Object.assign(el.style, { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px 12px', marginBottom: '12px' });
        el.append(...children);
        return el;
    }

    function checkboxRow(key, text, hint) {
        const row = document.createElement('label');
        Object.assign(row.style, { display: 'flex', gap: '8px', alignItems: 'flex-start', fontSize: '12px', cursor: 'pointer', marginBottom: '10px' });
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.style.marginTop = '2px';
        box.addEventListener('change', () => { settings[key] = box.checked; syncSettingsUi(); });
        const textWrap = document.createElement('span');
        textWrap.innerText = text;
        if (hint) {
            const hintEl = document.createElement('span');
            hintEl.innerText = hint;
            Object.assign(hintEl.style, { display: 'block', color: 'rgba(255, 255, 255, 0.5)', marginTop: '2px', lineHeight: '1.35' });
            textWrap.appendChild(hintEl);
        }
        row.append(box, textWrap);
        controls[key] = box;
        rows[key] = row;
        return row;
    }

    const presetSelect = document.createElement('select');
    Object.assign(presetSelect.style, CONTROL_STYLE, { marginBottom: '12px' });
    presetSelect.addEventListener('change', () => {
        const preset = PRESETS[currentKind()].find((p) => p.id === presetSelect.value);
        if (preset) Object.assign(settings, preset.values);
        syncSettingsUi();
    });

    const videoSection = grid(settingRow('resolution', 'Resolution'), settingRow('quality', 'Quality'), settingRow('speed', 'Encoding speed'));
    const removeAudioRow = checkboxRow('removeAudio', 'Remove audio', '');
    const audioSection = grid(settingRow('audioBitrate', 'Audio bitrate'), settingRow('channels', 'Channels'), settingRow('sampleRate', 'Sample rate'), settingRow('volumeDb', 'Volume'));
    const streamCopyRow = checkboxRow('streamCopy', 'Fast copy when possible',
        'Tracks already in the target format are copied as-is: much faster, no quality loss. Skipped for tracks you resize, adjust or shrink.');
    const hardwareRow = checkboxRow('hardware', 'Encode with the graphics card',
        'Much faster for H.264 video, with slightly larger files. If your graphics card cannot do it, the processor is used instead.');
    const resetBtn = document.createElement('button');
    resetBtn.innerText = 'Reset to defaults';
    Object.assign(resetBtn.style, { background: 'none', border: 'none', padding: '0', cursor: 'pointer', color: MUTED, fontSize: '12px', textDecoration: 'underline' });
    resetBtn.addEventListener('click', () => { Object.assign(settings, DEFAULT_SETTINGS); syncSettingsUi(); });

    settingsPanel.append(fieldLabel('Preset'), presetSelect, videoSection, removeAudioRow, audioSection, streamCopyRow, hardwareRow, resetBtn);

    let settingsOpen = false;
    function setSettingsOpen(open) {
        settingsOpen = open;
        settingsPanel.style.display = open ? 'block' : 'none';
        settingsToggle.innerText = `${open ? '▾' : '▸'} Settings`;
    }
    settingsToggle.addEventListener('click', () => setSettingsOpen(!settingsOpen));
    setSettingsOpen(false);

    // --- Progress ---
    const progressWrap = document.createElement('div');
    Object.assign(progressWrap.style, { display: 'none', marginBottom: '14px' });
    const progressLabel = document.createElement('div');
    Object.assign(progressLabel.style, { fontSize: '12px', marginBottom: '6px', color: MUTED });
    const progressTrack = document.createElement('div');
    Object.assign(progressTrack.style, { height: '6px', borderRadius: '3px', background: 'rgba(255, 255, 255, 0.1)', overflow: 'hidden' });
    const progressBar = document.createElement('div');
    Object.assign(progressBar.style, { height: '100%', width: '0%', background: 'var(--primary-color, #ff6600)', transition: 'width 0.2s ease' });
    const progressStats = document.createElement('div');
    Object.assign(progressStats.style, { fontSize: '11px', marginTop: '6px', color: 'rgba(255, 255, 255, 0.5)', fontVariantNumeric: 'tabular-nums' });
    progressTrack.appendChild(progressBar);
    progressWrap.append(progressLabel, progressTrack, progressStats);

    // --- Buttons ---
    const buttonRow = document.createElement('div');
    Object.assign(buttonRow.style, { display: 'flex', gap: '10px', justifyContent: 'flex-end' });
    const cancelBtn = document.createElement('button');
    Object.assign(cancelBtn.style, SECONDARY_BUTTON_STYLE);
    const convertBtn = document.createElement('button');
    convertBtn.innerText = 'Convert';
    Object.assign(convertBtn.style, {
        padding: '8px 16px', border: '1px solid var(--primary-color, #ff6600)', borderRadius: '5px',
        background: 'var(--primary-color, #ff6600)', color: '#fff', cursor: 'pointer', fontSize: '13px',
    });
    const playBtn = document.createElement('button');
    playBtn.innerText = 'Play in ffinflow';
    Object.assign(playBtn.style, SECONDARY_BUTTON_STYLE, { display: 'none' });
    buttonRow.append(cancelBtn, playBtn, convertBtn);

    box.append(titleEl, messageEl, fieldLabel('Input File'), inputRow, fieldLabel('Output Format'), formatSelect,
        formatDescriptionEl, planEl, settingsToggle, settingsPanel, progressWrap, buttonRow);
    overlay.appendChild(box);
    document.body.appendChild(overlay);

    let inputPath = null;
    let inputHasVideo = null; // Known once the file has been probed
    let convertedPath = null;
    let converting = false;
    let stopping = false;

    function showMessage(text, tone = 'success') {
        messageEl.innerText = text || '';
        messageEl.style.display = text ? 'block' : 'none';
        messageEl.style.color = tone === 'error' ? '#ff6666' : tone === 'info' ? MUTED : '#7ee787';
    }

    function currentFormats() {
        // An .mp4 or .mkv can hold only audio, so the contents decide once they are known.
        const audioOnly = inputHasVideo === null
            ? AUDIO_EXTENSIONS.has(inputPath ? path.extname(inputPath).toLowerCase() : '')
            : !inputHasVideo;
        return audioOnly ? AUDIO_FORMATS : VIDEO_FORMATS;
    }

    function currentKind() {
        return VIDEO_FORMATS.some((f) => f.value === formatSelect.value) ? 'video' : 'audio';
    }

    function syncSettingsUi() {
        const kind = currentKind();
        const format = formatSelect.value;
        for (const key of Object.keys(FIELD_CHOICES)) controls[key].value = String(settings[key]);
        controls.removeAudio.checked = settings.removeAudio;
        controls.streamCopy.checked = settings.streamCopy;
        controls.hardware.checked = settings.hardware;
        hardwareRow.style.display = kind === 'video' && format !== 'mkv-av1' ? 'flex' : 'none';

        videoSection.style.display = kind === 'video' ? 'grid' : 'none';
        removeAudioRow.style.display = kind === 'video' ? 'flex' : 'none';
        audioSection.style.display = kind === 'video' && settings.removeAudio ? 'none' : 'grid';
        rows.audioBitrate.style.display = LOSSLESS_AUDIO_FORMATS.has(format) ? 'none' : 'block';
        rows.sampleRate.style.display = OPUS_FORMATS.has(format) ? 'none' : 'block';
        streamCopyRow.style.display = KEEP_CODEC_FORMATS.has(format) ? 'none' : 'flex';

        const presets = PRESETS[kind];
        const match = presets.find((p) => Object.entries(p.values).every(([k, v]) => settings[k] === v));
        fillSelect(presetSelect, [...presets.map((p) => [p.id, p.label]), ...(match ? [] : [['custom', 'Custom']])]);
        presetSelect.value = match ? match.id : 'custom';
        schedulePreview();
    }

    // Asks the main process what converting would do with the current choices.
    let previewTimer = null;
    let previewRequest = 0;
    function schedulePreview() {
        clearTimeout(previewTimer);
        previewTimer = setTimeout(updatePreview, 150);
    }

    async function updatePreview() {
        const request = ++previewRequest;
        if (!inputPath) { planEl.style.display = 'none'; return; }
        let result;
        try {
            result = await ipcRenderer.invoke('convert-preview', inputPath, formatSelect.value, { ...settings });
        } catch (e) {
            result = { success: false, error: e instanceof Error ? e.message : String(e) };
        }
        if (request !== previewRequest) return;
        if (result.success && inputHasVideo !== result.summary.hasVideo) {
            const before = currentFormats();
            inputHasVideo = result.summary.hasVideo;
            // The list changes to the right kind, which asks for a new preview.
            if (currentFormats() !== before) { populateFormats(); return; }
        }
        planEl.style.display = 'block';
        planEl.innerHTML = '';
        const heading = document.createElement('div');
        Object.assign(heading.style, { fontWeight: '600', marginBottom: '4px' });
        if (!result.success) {
            heading.innerText = 'Can’t convert this file';
            heading.style.color = '#ff6666';
            const detail = document.createElement('div');
            detail.innerText = result.error || '';
            planEl.append(heading, detail);
            return;
        }
        const { summary } = result;
        const headings = {
            copy: ['⚡ Fast copy: nothing is re-encoded', '#7ee787'],
            partial: ['⚡ Partly fast: some tracks are re-encoded', '#e3b341'],
            encode: ['Full re-encode (slower)', 'rgba(255, 255, 255, 0.85)'],
        };
        [heading.innerText, heading.style.color] = headings[summary.speed];
        planEl.appendChild(heading);
        for (const track of summary.tracks) {
            const line = document.createElement('div');
            line.style.color = MUTED;
            line.innerText = track.copied
                ? `• ${track.kind}: ${track.from} → copied`
                : `• ${track.kind}: ${track.from} → ${track.to}${track.reason ? ` (${track.reason})` : ''}`;
            planEl.appendChild(line);
        }
        if (summary.hint) {
            const hint = document.createElement('div');
            Object.assign(hint.style, { marginTop: '6px', color: 'var(--primary-color, #ff6600)' });
            hint.innerText = summary.hint;
            planEl.appendChild(hint);
        }
    }

    function populateFormats() {
        const previous = formatSelect.value;
        const formats = currentFormats();
        fillSelect(formatSelect, formats.map((f) => [f.value, f.label]));
        if (formats.some((f) => f.value === previous)) formatSelect.value = previous;
        onFormatChange();
    }

    function onFormatChange() {
        const match = currentFormats().find((f) => f.value === formatSelect.value);
        formatDescriptionEl.innerText = match ? match.description : '';
        syncSettingsUi();
    }

    function updateButtons() {
        const disabled = converting || !inputPath;
        convertBtn.disabled = disabled;
        convertBtn.style.opacity = disabled ? '0.5' : '1';
        convertBtn.style.cursor = disabled ? 'not-allowed' : 'pointer';
        cancelBtn.innerText = converting ? (stopping ? 'Stopping...' : 'Stop') : 'Close';
        cancelBtn.disabled = stopping;
    }

    function setInputPath(newPath) {
        inputPath = newPath;
        inputHasVideo = null;
        convertedPath = null;
        playBtn.style.display = 'none';
        planEl.style.display = 'none';
        inputPathEl.innerText = newPath ? path.basename(newPath) : 'No file selected';
        inputPathEl.title = newPath || '';
        populateFormats();
        updateButtons();
    }

    function setConverting(active) {
        converting = active;
        stopping = false;
        browseBtn.disabled = active;
        formatSelect.disabled = active;
        settingsPanel.querySelectorAll<HTMLInputElement>("select, input, button").forEach((el) => { el.disabled = active; });
        progressWrap.style.display = active ? 'block' : 'none';
        if (active) {
            progressBar.style.width = '0%';
            progressBar.style.opacity = '1';
            progressLabel.innerText = 'Starting...';
            progressStats.innerText = '';
        }
        updateButtons();
    }

    function stopConversion() {
        if (!converting || stopping) return;
        stopping = true;
        updateButtons();
        ipcRenderer.send('convert-cancel');
    }

    function closeDialog() {
        if (converting) return;
        overlay.style.display = 'none';
    }

    formatSelect.addEventListener('change', onFormatChange);

    browseBtn.addEventListener('click', async () => {
        const paths = await ipcRenderer.invoke('open-files');
        if (paths && paths.length > 0) {
            setInputPath(paths[0]);
            showMessage('');
        }
    });

    convertBtn.addEventListener('click', async () => {
        if (!inputPath || converting) return;
        const format = formatSelect.value;
        const extension = currentFormats().find((f) => f.value === format)?.extension || format;
        const baseName = path.basename(inputPath).replace(/\.[^.]+$/, '');
        const outputPath = await ipcRenderer.invoke('convert-select-output', path.join(path.dirname(inputPath), `${baseName}_converted.${extension}`));
        if (!outputPath) return;

        showMessage('');
        playBtn.style.display = 'none';
        setConverting(true);
        try {
            const result = await ipcRenderer.invoke('convert-media', inputPath, outputPath, format, { ...settings });
            if (result.success) {
                const notes = [...(result.warnings || [])];
                if (result.fellBack) notes.push('Fast copy was not possible for this file, so it was fully re-encoded.');
                else if (result.streamCopied) notes.push('Matching tracks were copied without re-encoding.');
                if (settings.hardware) notes.push(result.hardware ? 'Encoded with the graphics card.' : result.streamCopied && !result.fellBack ? '' : 'The graphics card was not used for this file.');
                showMessage([`Converted successfully to ${path.basename(outputPath)}`, ...notes.filter(Boolean)].join('\n'));
                convertedPath = outputPath;
                playBtn.style.display = '';
                shell.showItemInFolder(outputPath);
            } else if (result.cancelled) {
                showMessage('Conversion stopped. Your file and settings are kept, so you can adjust them and convert again.', 'info');
            } else {
                showMessage(result.error || 'Conversion failed', 'error');
            }
        } catch (e) {
            showMessage(e instanceof Error ? e.message : 'Conversion failed', 'error');
        } finally {
            setConverting(false);
        }
    });

    playBtn.addEventListener('click', () => { closeDialog(); playFile(convertedPath); });
    cancelBtn.addEventListener('click', () => (converting ? stopConversion() : closeDialog()));
    overlay.addEventListener('click', (e) => { if (e.target === overlay) closeDialog(); });
    document.addEventListener('keydown', (e) => {
        if (overlay.style.display === 'flex' && e.key === 'Escape') closeDialog();
    });

    ipcRenderer.on('convert-progress', (_event, progress) => {
        if (!converting || stopping || !progress) return;
        const known = typeof progress.percent === 'number';
        progressBar.style.width = known ? `${progress.percent}%` : '100%';
        progressBar.style.opacity = known ? '1' : '0.35';
        progressLabel.innerText = known ? `Converting... ${progress.percent}%` : `Converting... ${formatClock(progress.processedSeconds)} processed`;
        const stats = [];
        if (progress.speed) stats.push(`${progress.speed.toFixed(progress.speed >= 10 ? 0 : 1)}× speed`);
        if (progress.fps) stats.push(`${Math.round(progress.fps)} fps`);
        if (progress.sizeBytes) stats.push(formatBytes(progress.sizeBytes));
        stats.push(`${formatClock(progress.elapsedSeconds)} elapsed`);
        if (typeof progress.etaSeconds === 'number' && progress.elapsedSeconds >= 2) stats.push(`~${formatClock(progress.etaSeconds)} left`);
        progressStats.innerText = stats.join('  ·  ');
    });

    function open() {
        if (!converting) {
            showMessage('');
            setInputPath(getCurrentFile());
        }
        overlay.style.display = 'flex';
    }

    syncSettingsUi();
    updateButtons();
    return { open };
}

module.exports = { createConvertDialog };
export {};
