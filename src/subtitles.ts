// Subtitles and audio tracks. Tracks are only listed when a file opens (from the shared
// FFprobe result); a subtitle is read, extracted and converted when the user picks it.
const { ipcRenderer } = require("electron");
const fs = require("fs").promises;
const { createReadStream } = require("fs");
const path = require("path");
const store = require("./modules/store");
const { escapeHtml } = require("./modules/utils");
const { isSameRelease } = require("./media/release-name");
const { SUBTITLE_EXTENSIONS } = require("./media/extensions");
const { normalizeVtt, shiftVtt } = require("./media/vtt");

const LANGUAGE_NAMES: Record<string, string> = {
  eng: "English",
  en: "English",
  spa: "Spanish",
  es: "Spanish",
  fre: "French",
  fr: "French",
  ger: "German",
  de: "German",
  ita: "Italian",
  it: "Italian",
  jpn: "Japanese",
  ja: "Japanese",
  kor: "Korean",
  ko: "Korean",
  chi: "Chinese",
  zh: "Chinese",
  rus: "Russian",
  ru: "Russian",
  por: "Portuguese",
  pt: "Portuguese",
  ara: "Arabic",
  ar: "Arabic",
  hin: "Hindi",
  hi: "Hindi",
  ben: "Bengali",
  bn: "Bengali",
  vie: "Vietnamese",
  vi: "Vietnamese",
  tha: "Thai",
  th: "Thai",
  nld: "Dutch",
  nl: "Dutch",
  pol: "Polish",
  pl: "Polish",
  tur: "Turkish",
  tr: "Turkish",
  ukr: "Ukrainian",
  uk: "Ukrainian",
  swe: "Swedish",
  sv: "Swedish",
  dan: "Danish",
  da: "Danish",
  fin: "Finnish",
  fi: "Finnish",
  nor: "Norwegian",
  no: "Norwegian",
  heb: "Hebrew",
  he: "Hebrew",
  iw: "Hebrew",
  hun: "Hungarian",
  hu: "Hungarian",
  ces: "Czech",
  cs: "Czech",
  ell: "Greek",
  el: "Greek",
  ron: "Romanian",
  rum: "Romanian",
  ro: "Romanian",
  ind: "Indonesian",
  id: "Indonesian",
  may: "Malay",
  ms: "Malay",
  cat: "Catalan",
  ca: "Catalan",
  bul: "Bulgarian",
  bg: "Bulgarian",
  hrv: "Croatian",
  hr: "Croatian",
  srp: "Serbian",
  sr: "Serbian",
  slk: "Slovak",
  sk: "Slovak",
  slv: "Slovenian",
  sl: "Slovenian",
};

// Pictures of text: there is nothing to convert, so an HTML video cannot show them.
const IMAGE_SUBTITLES = new Set(["hdmv_pgs_subtitle", "dvd_subtitle", "dvb_subtitle", "xsub"]);

interface SubtitleEntry {
  /** File path, or "embedded:<stream index>". */
  key: string;
  label: string;
  language: string;
  filePath?: string;
  streamIndex?: number;
  unsupported?: boolean;
  /** Original WebVTT text without any delay. Every delay is computed from this. */
  vtt?: string;
}

class SubtitlesManager {
  mediaPlayer: HTMLVideoElement;
  entries: SubtitleEntry[] = [];
  active: SubtitleEntry | null = null;
  loadingKey: string | null = null;
  message = "";
  trackElement: HTMLTrackElement | null = null;
  audioStreams: any[] = [];
  subtitleDelay = 0;
  autoLoadEnabled: boolean;
  subtitleHistory: Record<string, string>;
  embeddedSubtitleHistory: Record<string, { streamIndex: number; language: string }>;
  currentVideoPath = "";
  /** Change with every file and every selection, so late results are recognized and dropped. */
  videoRequest = 0;
  request = 0;

  constructor(mediaPlayer) {
    this.mediaPlayer = mediaPlayer;
    this.autoLoadEnabled = store.get("autoLoadSubtitles", true);
    this.subtitleHistory = store.get("subtitleHistory", {});
    this.embeddedSubtitleHistory = store.get("embeddedSubtitleHistory", {});

    const style = document.createElement("style");
    style.textContent = "::cue { white-space: pre-line; }";
    document.head.appendChild(style);

    this.initializeSubtitleMenu();
    (this.mediaPlayer as any).audioTracks?.addEventListener("addtrack", () => this.updateSubtitleMenu());
    (this.mediaPlayer as any).audioTracks?.addEventListener("removetrack", () => this.updateSubtitleMenu());
  }

  // --- Listing ---

  clearSubtitles() {
    this.videoRequest++;
    this.request++;
    this.removeTrack();
    this.entries = [];
    this.active = null;
    this.audioStreams = [];
    this.loadingKey = null;
    this.message = "";
    this.currentVideoPath = "";
    this.updateSubtitleMenu();
  }

  /** @param videoPath the original file, never a prepared copy (copies have no subtitles). */
  async detectSubtitles(videoPath) {
    this.clearSubtitles();
    if (!videoPath) return;
    this.currentVideoPath = videoPath;
    this.subtitleDelay = 0;
    this.updateDelayDisplay();
    const request = this.videoRequest;

    const [info, external] = await Promise.all([
      ipcRenderer.invoke("probe-media-info", videoPath).catch(() => null),
      this.findExternalSubtitles(videoPath),
    ]);
    if (request !== this.videoRequest) return;

    this.audioStreams = info?.audio ?? [];
    const embedded = (info?.subtitles ?? []).map((stream, index) => this.embeddedEntry(stream, index));
    // A file loaded by hand while the probe ran is already listed.
    const listed = new Set(this.entries.map((entry) => entry.key));
    this.entries = [...embedded, ...external.map((file) => this.externalEntry(file)).filter((entry) => !listed.has(entry.key)), ...this.entries];
    this.updateSubtitleMenu();

    if (!this.autoLoadEnabled || this.active || this.loadingKey) return;
    const remembered = this.embeddedSubtitleHistory[videoPath];
    const key = remembered ? `embedded:${remembered.streamIndex}` : this.subtitleHistory[videoPath];
    if (key && this.entries.some((entry) => entry.key === key && !entry.unsupported)) await this.setActiveSubtitle(key);
  }

  async findExternalSubtitles(videoPath): Promise<string[]> {
    const directory = path.dirname(videoPath);
    const stem = path.parse(videoPath).name.toLowerCase();
    try {
      return (await fs.readdir(directory))
        .filter((file) => SUBTITLE_EXTENSIONS.includes(path.extname(file).toLowerCase()))
        .filter((file) => {
          const name = path.parse(file).name.toLowerCase();
          // "movie.en.srt" belongs to "movie.mp4", but "10.srt" does not belong to "1.mp4".
          return name === stem || (name.startsWith(stem) && /^[.\-_ ([]/.test(name.slice(stem.length))) || isSameRelease(videoPath, file);
        })
        .map((file) => path.join(directory, file));
    } catch (error) {
      console.warn("Could not look for subtitle files:", error);
      return [];
    }
  }

  embeddedEntry(stream, index): SubtitleEntry {
    const language = stream.language || "und";
    const unsupported = IMAGE_SUBTITLES.has(stream.codec);
    const name = stream.title || `Subtitle Track ${index + 1}`;
    return {
      key: `embedded:${stream.index}`,
      streamIndex: stream.index,
      language,
      unsupported,
      label: `${name} (${this.languageName(language)}) [Embedded]${unsupported ? " – image-based, cannot be shown" : ""}`,
    };
  }

  externalEntry(filePath): SubtitleEntry {
    return { key: filePath, filePath, language: this.detectLanguage(filePath), label: this.getSubtitleLabel(filePath) };
  }

  languageName(code) {
    return LANGUAGE_NAMES[String(code).toLowerCase()] || (code && code !== "und" ? code : "Unknown");
  }

  getSubtitleLabel(filePath) {
    const cleanName = path.basename(filePath, path.extname(filePath))
      .replace(/\([^)]*\)/g, "") // Remove parentheses
      .replace(/\[[^\]]*\]/g, "") // Remove square brackets
      .replace(/[_.]+/g, " ")
      .trim();
    return `${cleanName || path.basename(filePath)} (${this.languageName(this.detectLanguage(filePath))})`;
  }

  detectLanguage(filePath) {
    const codes = path.basename(filePath).toLowerCase().matchAll(/(?<=[.[(_-])([a-z]{2,3})(?=[.\])_-])/g);
    // The language is written last: "The.Man.in.Red.en.srt".
    const known = [...codes].map((match) => match[1]).filter((code) => LANGUAGE_NAMES[code]);
    return known.at(-1) ?? "und";
  }

  // --- Reading ---

  async readVtt(entry: SubtitleEntry): Promise<string> {
    if (entry.streamIndex !== undefined) {
      return ipcRenderer.invoke("subtitles:extract", this.currentVideoPath, entry.streamIndex);
    }
    switch (path.extname(entry.filePath).toLowerCase()) {
      case ".vtt": return fs.readFile(entry.filePath, "utf8");
      case ".ttml":
      case ".dfxp": return this.ttmlToVTT(await fs.readFile(entry.filePath, "utf8"));
      case ".srt": return this.srtToVtt(entry.filePath);
      default: return ipcRenderer.invoke("subtitles:convert", entry.filePath);
    }
  }

  srtToVtt(filePath): Promise<string> {
    // Loaded on first use: it costs about 50 ms, and most sessions never open an .srt file.
    const srt2vtt = require("srt-to-vtt");
    return new Promise((resolve, reject) => {
      const chunks = [];
      createReadStream(filePath)
        .on("error", reject)
        .pipe(srt2vtt())
        .on("data", (chunk) => chunks.push(Buffer.from(chunk)))
        .on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
        .on("error", reject);
    });
  }

  async loadSubtitleFile() {
    const { filePaths = [] } = (await ipcRenderer.invoke("open-subtitle-file")) ?? {};
    for (const filePath of filePaths) {
      if (!this.entries.some((entry) => entry.key === filePath)) this.entries.push(this.externalEntry(filePath));
    }
    if (filePaths.length) await this.setActiveSubtitle(filePaths[0]);
  }

  // --- Showing ---

  /** @param key an entry key, or null to turn subtitles off. */
  async setActiveSubtitle(key: string | null) {
    const request = ++this.request;
    this.message = "";
    this.loadingKey = null;

    const entry = key ? this.entries.find((candidate) => candidate.key === key) : null;
    if (!entry) {
      this.removeTrack();
      this.active = null;
      this.remember(null);
      this.updateSubtitleMenu();
      return;
    }

    if (entry.vtt === undefined) {
      this.loadingKey = entry.key;
      this.updateSubtitleMenu();
      try {
        const vtt = normalizeVtt(await this.readVtt(entry));
        if (!vtt.includes("-->")) throw new Error("No subtitle lines were found.");
        entry.vtt = vtt;
      } catch (error) {
        if (request !== this.request) return;
        console.error("Error loading subtitle:", error);
        this.loadingKey = null;
        this.message = `Could not load "${entry.label}".`;
        this.updateSubtitleMenu();
        return;
      }
      if (request !== this.request) return;
      this.loadingKey = null;
    }

    this.active = entry;
    this.remember(entry);
    this.showActive();
    this.updateSubtitleMenu();
  }

  removeTrack() {
    if (!this.trackElement) return;
    this.trackElement.track.mode = "disabled";
    URL.revokeObjectURL(this.trackElement.src);
    this.trackElement.remove();
    this.trackElement = null;
  }

  showActive() {
    this.removeTrack();
    if (!this.active) return;
    const track = document.createElement("track");
    track.kind = "subtitles";
    track.label = this.active.label;
    track.srclang = this.active.language;
    track.src = URL.createObjectURL(new Blob([shiftVtt(this.active.vtt, this.subtitleDelay)], { type: "text/vtt" }));
    this.mediaPlayer.appendChild(track);
    track.track.mode = "showing";
    this.trackElement = track;
  }

  remember(entry: SubtitleEntry | null) {
    const video = this.currentVideoPath;
    if (!video) return;
    delete this.subtitleHistory[video];
    delete this.embeddedSubtitleHistory[video];
    if (entry?.streamIndex !== undefined) this.embeddedSubtitleHistory[video] = { streamIndex: entry.streamIndex, language: entry.language };
    else if (entry) this.subtitleHistory[video] = entry.filePath;
    store.set("subtitleHistory", this.subtitleHistory);
    store.set("embeddedSubtitleHistory", this.embeddedSubtitleHistory);
  }

  setSubtitleDelay(seconds) {
    this.subtitleDelay = Math.round(seconds * 10) / 10;
    this.updateDelayDisplay();
    this.showActive();
  }

  adjustSubtitleDelay(amount) { this.setSubtitleDelay(this.subtitleDelay + amount); }

  resetSubtitleDelay() { this.setSubtitleDelay(0); }

  updateDelayDisplay() {
    const display = document.getElementById("subtitle-delay-display");
    if (!display) return;
    display.textContent = `${this.subtitleDelay > 0 ? "+" : ""}${this.subtitleDelay.toFixed(1)}s`;
    display.classList.toggle("active", this.subtitleDelay !== 0);
  }

  // --- TTML ---

  ttmlToVTT(ttmlContent) {
    const parser = new DOMParser();
    const xmlDoc = parser.parseFromString(ttmlContent, "text/xml");
    const paragraphs = xmlDoc.getElementsByTagName("p");

    let vttContent = "WEBVTT\n\n";

    for (let i = 0; i < paragraphs.length; i++) {
      const p = paragraphs[i];
      const begin = this.convertTTMLTime(p.getAttribute("begin"));
      const end = this.convertTTMLTime(p.getAttribute("end"));

      if (begin && end) {
        // Get the text content while preserving line breaks
        let text = this.extractTTMLText(p);
        text = this.addPunctuationBreaks(text);

        if (text) {
          vttContent += `${begin} --> ${end}\n${text}\n\n`;
        }
      }
    }

    return vttContent;
  }

  extractTTMLText(element) {
    let text = "";

    // Process all child nodes
    for (const node of element.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        // Text node - add its content
        text += node.textContent.trim();
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        if (node.tagName.toLowerCase() === "br") {
          // <br> tag - add a line break
          text += "\n";
        } else if (node.tagName.toLowerCase() === "span") {
          // <span> tag - process its content
          text += this.extractTTMLText(node);
        }
      }
    }

    // Clean up multiple consecutive line breaks and spaces
    return text
      .replace(/\n\s+/g, "\n") // Remove spaces after line breaks
      .replace(/\s+\n/g, "\n") // Remove spaces before line breaks
      .replace(/\n+/g, "\n") // Collapse multiple line breaks
      .replace(/\s+/g, " ") // Collapse multiple spaces
      .trim();
  }

  addPunctuationBreaks(text) {
    // Split the text into existing lines
    const lines = text.split("\n");

    // Process each line
    return lines
      .map((line) => {
        return (
          line
            // Break at periods followed by a space and uppercase letter,
            // but not after common abbreviations or within numbers
            .replace(
              /(?<!Mr|Mrs|Dr|Ms|vs|etc|[A-Z]|[0-9])\.(?=\s+[A-Z])/g,
              ".\n",
            )

            // Break at question marks and exclamation marks followed by a space
            .replace(/([?!])(?=\s+)/g, "$1\n")

            // Break at dashes between words (but not hyphenated words)
            .replace(/\s-\s/g, "\n- ")

            // Break at semicolons between independent clauses
            .replace(/;(?=\s+)/g, ";\n")

            // Break at colons introducing lists or explanations
            .replace(/:(?=\s+)/g, ":\n")
        );
      })
      .join("\n");
  }

  convertTTMLTime(ttmlTime) {
    if (!ttmlTime) return null;

    // Handle different TTML time formats
    if (ttmlTime.includes("t")) {
      // Handle tick format
      const ticks = parseInt(ttmlTime.replace("t", ""));
      const seconds = ticks / 10000000;
      return this.formatVTTTime(seconds);
    }

    if (ttmlTime.includes("s")) {
      // Handle seconds format
      const seconds = parseFloat(ttmlTime.replace("s", ""));
      return this.formatVTTTime(seconds);
    }

    // Handle clock format (HH:MM:SS.mmm)
    const parts = ttmlTime.split(":");
    if (parts.length === 3) {
      const hours = parseInt(parts[0]);
      const minutes = parseInt(parts[1]);
      const seconds = parseFloat(parts[2]);
      const totalSeconds = hours * 3600 + minutes * 60 + seconds;
      return this.formatVTTTime(totalSeconds);
    }

    return null;
  }

  formatVTTTime(totalSeconds) {
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = Math.floor(totalSeconds % 60);
    const milliseconds = Math.floor((totalSeconds % 1) * 1000);

    return `${hours.toString().padStart(2, "0")}:${minutes.toString().padStart(2, "0")}:${seconds.toString().padStart(2, "0")}.${milliseconds.toString().padStart(3, "0")}`;
  }

  // --- Menu ---

  initializeSubtitleMenu() {
    const controlsOverlay = document.getElementById("controls-overlay");
    const advancedOptions = controlsOverlay?.querySelector(".advanced-options");
    if (!advancedOptions) return;

    const subtitleButton = document.createElement("button");
    subtitleButton.className = "control-button";
    subtitleButton.id = "subtitles-button";
    subtitleButton.title = "Subtitles and Audio";
    subtitleButton.innerHTML = `
      <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M3 7c0-1.1.9-2 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/>
        <path d="M7 12h3"/>
        <path d="M14 12h3"/>
        <path d="M7 16h10"/>
      </svg>
    `;

    const subtitleMenu = document.createElement("div");
    subtitleMenu.className = "subtitle-menu";
    subtitleMenu.style.display = "none";
    subtitleMenu.innerHTML = `
      <div class="subtitle-options">
        <div class="audio-track-list"></div>
        <div class="subtitle-track-list"></div>
        <div class="subtitle-message" role="status"></div>
        <div class="subtitle-delay-controls">
          <div class="subtitle-delay-header">
            <span>Subtitle Delay: </span>
            <span id="subtitle-delay-display"></span>
          </div>
          <div class="subtitle-delay-buttons">
            <button data-delay="-0.1">-0.1s</button>
            <button id="subtitle-delay-reset">Reset</button>
            <button data-delay="0.1">+0.1s</button>
          </div>
          <div class="subtitle-delay-buttons secondary">
            <button data-delay="-1">-1.0s</button>
            <button data-delay="1">+1.0s</button>
          </div>
        </div>
        <div class="subtitle-controls">
          <button id="load-subtitle">Load Subtitle File</button>
          <label>
            <input type="checkbox" id="auto-load-subtitles" ${this.autoLoadEnabled ? "checked" : ""}>
            Remember subtitles for each video
          </label>
        </div>
      </div>
    `;

    advancedOptions.insertBefore(subtitleButton, advancedOptions.firstChild);
    controlsOverlay.appendChild(subtitleMenu);

    const setOpen = (open) => {
      subtitleMenu.style.display = open ? "block" : "none";
      subtitleButton.classList.toggle("active", open);
    };
    subtitleButton.addEventListener("click", (e) => {
      e.stopPropagation();
      setOpen(subtitleMenu.style.display !== "block");
    });
    document.addEventListener("click", () => setOpen(false));

    subtitleMenu.addEventListener("click", (e) => {
      e.stopPropagation();
      const target = e.target as HTMLElement;
      const subtitle = target.closest<HTMLElement>(".subtitle-item[data-key]");
      const audio = target.closest<HTMLElement>("[data-audio-index]");
      if (target.dataset.delay) this.adjustSubtitleDelay(Number(target.dataset.delay));
      else if (target.id === "subtitle-delay-reset") this.resetSubtitleDelay();
      else if (target.id === "load-subtitle") this.loadSubtitleFile();
      else if (audio) this.setAudioTrack(Number(audio.dataset.audioIndex));
      else if (subtitle && !subtitle.classList.contains("disabled")) this.setActiveSubtitle(subtitle.dataset.key || null);
    });
    document.getElementById("auto-load-subtitles").addEventListener("change", (e) => {
      this.autoLoadEnabled = (e.target as HTMLInputElement).checked;
      store.set("autoLoadSubtitles", this.autoLoadEnabled);
    });

    this.updateDelayDisplay();
    this.updateSubtitleMenu();
  }

  setAudioTrack(index) {
    const tracks = Array.from(((this.mediaPlayer as any).audioTracks ?? []) as any[]);
    tracks.forEach((track, i) => { track.enabled = i === index; });
    this.updateSubtitleMenu();
  }

  updateSubtitleMenu() {
    const subtitleList = document.querySelector(".subtitle-track-list");
    const audioList = document.querySelector<HTMLElement>(".audio-track-list");
    if (!subtitleList || !audioList) return;

    const item = (entry: SubtitleEntry) => {
      const state = entry.unsupported ? "disabled" : entry === this.active ? "active" : "";
      const label = entry.key === this.loadingKey ? `Loading ${entry.label}...` : entry.label;
      return `<div class="subtitle-item ${state}" data-key="${escapeHtml(entry.key)}">${escapeHtml(label)}</div>`;
    };
    subtitleList.innerHTML = `<div class="subtitle-item ${this.active || this.loadingKey ? "" : "active"}" data-key="">Off</div>${this.entries.map(item).join("")}`;
    document.querySelector(".subtitle-message").textContent = this.message;

    // Prepared copies keep every audio track in its original order, so the probe describes them too.
    const audioTracks = Array.from(((this.mediaPlayer as any).audioTracks ?? []) as any[]);
    audioList.style.display = audioTracks.length > 1 ? "block" : "none";
    audioList.innerHTML = audioTracks.length > 1 ? `<div class="subtitle-heading">Audio</div>${audioTracks.map((track, i) => {
      const stream = this.audioStreams[i] ?? {};
      const details = [stream.codec?.toUpperCase(), stream.channelLayout].filter(Boolean).join(" ");
      const label = [stream.title || `Track ${i + 1}`, `(${this.languageName(stream.language || track.language)})`, details].filter(Boolean).join(" ");
      return `<div class="subtitle-item ${track.enabled ? "active" : ""}" data-audio-index="${i}">${escapeHtml(label)}</div>`;
    }).join("")}<div class="subtitle-heading">Subtitles</div>` : "";
  }
}

module.exports = SubtitlesManager;
export {};
