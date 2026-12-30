// User-initiated "Convert Media" planning: which tracks to keep, whether each
// one can be stream-copied, and the exact FFmpeg arguments. Pure functions so
// the policy is unit-testable without spawning FFmpeg (see convert-service.ts).

export interface ConvertStream {
  index: number;
  codec_type: string;
  codec_name?: string;
  pix_fmt?: string;
  channels?: number;
  width?: number;
  height?: number;
  disposition?: { attached_pic?: number; default?: number };
}

export interface ConvertProbe {
  streams: ConvertStream[];
  format?: { duration?: string | number };
}

type VideoEncoder = "libx264" | "libsvtav1";
/** H.264 encoders built into graphics hardware, in the order they are tried. */
export const HARDWARE_ENCODERS = ["h264_nvenc", "h264_qsv", "h264_amf"] as const;
export type HardwareEncoder = typeof HARDWARE_ENCODERS[number];
type AudioEncoder = "aac" | "libopus" | "libmp3lame" | "pcm_s16le" | "libvorbis" | "flac";
type SubtitleCodec = "copy" | "mov_text" | "srt";

interface FormatSpec {
  kind: "video" | "audio";
  muxer: string;
  extension: string;
  /** Encoder used when a track has to be re-encoded. */
  video?: VideoEncoder;
  audio: AudioEncoder;
  /**
   * "Keep original codecs" formats: tracks in these codecs ("*" = any) are always
   * copied, whatever the Fast copy checkbox says. Other tracks use the encoders above.
   */
  keep?: { video: readonly string[] | "*"; audio: readonly string[] | "*" };
}

export const CONVERT_FORMATS = {
  mp4: { kind: "video", muxer: "mp4", extension: "mp4", video: "libx264", audio: "aac" },
  mkv: { kind: "video", muxer: "matroska", extension: "mkv", video: "libx264", audio: "aac" },
  "mkv-av1": { kind: "video", muxer: "matroska", extension: "mkv", video: "libsvtav1", audio: "libopus" },
  mov: { kind: "video", muxer: "mov", extension: "mov", video: "libx264", audio: "aac" },
  "mp4-copy": {
    kind: "video", muxer: "mp4", extension: "mp4", video: "libx264", audio: "aac",
    keep: { video: ["h264", "hevc", "av1", "vp9", "mpeg4"], audio: ["aac", "mp3", "ac3", "eac3", "opus", "flac", "alac"] },
  },
  "mkv-copy": { kind: "video", muxer: "matroska", extension: "mkv", video: "libx264", audio: "aac", keep: { video: "*", audio: "*" } },
  mp3: { kind: "audio", muxer: "mp3", extension: "mp3", audio: "libmp3lame" },
  wav: { kind: "audio", muxer: "wav", extension: "wav", audio: "pcm_s16le" },
  ogg: { kind: "audio", muxer: "ogg", extension: "ogg", audio: "libvorbis" },
  flac: { kind: "audio", muxer: "flac", extension: "flac", audio: "flac" },
  m4a: { kind: "audio", muxer: "ipod", extension: "m4a", audio: "aac" },
  aac: { kind: "audio", muxer: "adts", extension: "aac", audio: "aac" },
} as const satisfies Record<string, FormatSpec>;

export type ConvertFormatId = keyof typeof CONVERT_FORMATS;

export function isConvertFormat(value: unknown): value is ConvertFormatId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(CONVERT_FORMATS, value);
}

export interface ConvertOptions {
  resolution: "original" | "1080" | "720" | "480";
  quality: "high" | "standard" | "small";
  speed: "fast" | "balanced" | "slow";
  removeAudio: boolean;
  audioBitrate: "auto" | "128k" | "192k" | "256k" | "320k";
  channels: "original" | "stereo" | "mono";
  sampleRate: "original" | "44100" | "48000";
  volumeDb: number;
  /** Encode H.264 on the graphics card when it can: much faster, slightly larger files. */
  hardware: boolean;
  /** Copy tracks that are already in the target codec instead of re-encoding them. */
  streamCopy: boolean;
}

// Defaults reproduce the converter's previous output quality (x264 medium/CRF 23,
// encoder-default audio bitrate, untouched channels and sample rate).
export const DEFAULT_CONVERT_OPTIONS: Readonly<ConvertOptions> = Object.freeze({
  resolution: "original",
  quality: "standard",
  speed: "balanced",
  removeAudio: false,
  audioBitrate: "auto",
  channels: "original",
  sampleRate: "original",
  volumeDb: 0,
  hardware: false,
  streamCopy: true,
});

const CHOICES = {
  resolution: ["original", "1080", "720", "480"],
  quality: ["high", "standard", "small"],
  speed: ["fast", "balanced", "slow"],
  audioBitrate: ["auto", "128k", "192k", "256k", "320k"],
  channels: ["original", "stereo", "mono"],
  sampleRate: ["original", "44100", "48000"],
} as const;

/** Validates options arriving over IPC; anything missing or unknown falls back to its default. */
export function normalizeConvertOptions(input: unknown): ConvertOptions {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const pick = <K extends keyof typeof CHOICES>(key: K): ConvertOptions[K] => {
    const value = raw[key];
    return ((CHOICES[key] as readonly unknown[]).includes(value) ? value : DEFAULT_CONVERT_OPTIONS[key]) as ConvertOptions[K];
  };
  const volume = Number(raw.volumeDb);
  return {
    resolution: pick("resolution"),
    quality: pick("quality"),
    speed: pick("speed"),
    audioBitrate: pick("audioBitrate"),
    channels: pick("channels"),
    sampleRate: pick("sampleRate"),
    removeAudio: raw.removeAudio === true,
    volumeDb: Number.isFinite(volume) ? Math.max(-20, Math.min(20, Math.round(volume))) : 0,
    hardware: raw.hardware === true,
    streamCopy: raw.streamCopy === undefined ? DEFAULT_CONVERT_OPTIONS.streamCopy : raw.streamCopy === true,
  };
}

/** Why a track is re-encoded instead of copied. */
export type EncodeReason = "copy-off" | "resolution" | "smaller" | "audio-settings" | "codec" | "pixel-format" | "forced";

export interface ConvertPlan {
  format: ConvertFormatId;
  options: ConvertOptions;
  duration: number;
  video: Array<{ stream: ConvertStream; codec: "copy" | VideoEncoder; reason?: EncodeReason }>;
  audio: Array<{ stream: ConvertStream; codec: "copy" | AudioEncoder; reason?: EncodeReason }>;
  subtitles: Array<{ stream: ConvertStream; codec: SubtitleCodec }>;
  attachments: boolean;
}

const ENCODED_CODEC: Record<VideoEncoder | AudioEncoder, string> = {
  libx264: "h264", libsvtav1: "av1",
  aac: "aac", libopus: "opus", libmp3lame: "mp3", pcm_s16le: "pcm_s16le", libvorbis: "vorbis", flac: "flac",
};
const PORTABLE_H264_PIXEL_FORMATS = new Set(["yuv420p", "yuvj420p"]);
const MATROSKA_SUBTITLE_COPY = new Set(["subrip", "ass", "ssa", "webvtt", "hdmv_pgs_subtitle", "dvd_subtitle", "dvb_subtitle"]);
const TEXT_SUBTITLES = new Set(["subrip", "srt", "ass", "ssa", "webvtt", "mov_text", "text"]);
const LOSSY_AUDIO = new Set<AudioEncoder>(["aac", "libopus", "libmp3lame", "libvorbis"]);
const OPUS_CHANNEL_LAYOUTS = "mono|stereo|3.0|quad|5.0|5.1|6.1|7.1";

const X264_CRF = { high: 18, standard: 23, small: 28 };
const X264_PRESET = { fast: "veryfast", balanced: "medium", slow: "slow" };
const SVTAV1_CRF = { high: 28, standard: 35, small: 45 };
const SVTAV1_PRESET = { fast: 12, balanced: 10, slow: 6 };

function audioIsTransformed(options: ConvertOptions): boolean {
  return options.audioBitrate !== "auto" || options.channels !== "original" || options.sampleRate !== "original" || options.volumeDb !== 0;
}

function subtitleCodec(muxer: string, codec: string | undefined): SubtitleCodec | undefined {
  if (!codec) return undefined;
  if (muxer === "matroska") return MATROSKA_SUBTITLE_COPY.has(codec) ? "copy" : TEXT_SUBTITLES.has(codec) ? "srt" : undefined;
  if (muxer === "mp4" || muxer === "mov") return codec === "mov_text" ? "copy" : TEXT_SUBTITLES.has(codec) ? "mov_text" : undefined;
  return undefined;
}

function keeps(list: readonly string[] | "*" | undefined, codec: string | undefined): boolean {
  return list === "*" || (!!codec && !!list?.includes(codec));
}

/** Returns undefined when the video track can be copied, otherwise why it must be re-encoded. */
function videoEncodeReason(spec: FormatSpec, options: ConvertOptions, s: ConvertStream): EncodeReason | undefined {
  if (!spec.keep && !options.streamCopy) return "copy-off";
  if (options.resolution !== "original") return "resolution";
  if (options.quality === "small") return "smaller";
  if (spec.keep) return keeps(spec.keep.video, s.codec_name) ? undefined : "codec";
  if (s.codec_name !== ENCODED_CODEC[spec.video!]) return "codec";
  // "MP4 (H.264)" promises a file that plays everywhere, so only 8-bit 4:2:0 H.264 is copied as-is.
  if (spec.video === "libx264" && !PORTABLE_H264_PIXEL_FORMATS.has(s.pix_fmt ?? "")) return "pixel-format";
  return undefined;
}

function audioEncodeReason(spec: FormatSpec, options: ConvertOptions, s: ConvertStream): EncodeReason | undefined {
  if (!spec.keep && !options.streamCopy) return "copy-off";
  if (audioIsTransformed(options)) return "audio-settings";
  if (spec.keep) return keeps(spec.keep.audio, s.codec_name) ? undefined : "codec";
  return s.codec_name === ENCODED_CODEC[spec.audio] ? undefined : "codec";
}

export function createConvertPlan(format: ConvertFormatId, probe: ConvertProbe, input: Partial<ConvertOptions> = {}, { forceEncode = false, forceAudio = false } = {}): ConvertPlan {
  const spec: FormatSpec = CONVERT_FORMATS[format];
  const options = normalizeConvertOptions({ ...DEFAULT_CONVERT_OPTIONS, ...input });
  const videoStreams = probe.streams.filter(s => s.codec_type === "video" && !s.disposition?.attached_pic);
  const audioStreams = probe.streams.filter(s => s.codec_type === "audio");
  const audioTrack = (stream: ConvertStream) => {
    const reason = forceEncode || forceAudio ? "forced" : audioEncodeReason(spec, options, stream);
    return reason ? { stream, codec: spec.audio, reason } : { stream, codec: "copy" as const };
  };
  const videoTrack = (stream: ConvertStream) => {
    const reason = forceEncode ? "forced" : videoEncodeReason(spec, options, stream);
    return reason ? { stream, codec: spec.video!, reason } : { stream, codec: "copy" as const };
  };
  const duration = Number(probe.format?.duration);
  const base = { format, options, duration: Number.isFinite(duration) && duration > 0 ? duration : 0 };

  if (spec.kind === "audio") {
    // Audio files hold one track: prefer the one the source marks as default.
    const stream = audioStreams.find(s => s.disposition?.default) ?? audioStreams[0];
    if (!stream) throw new Error("This file has no audio track to convert.");
    return { ...base, video: [], audio: [audioTrack(stream)], subtitles: [], attachments: false };
  }

  const audio = options.removeAudio ? [] : audioStreams.map(audioTrack);
  if (!videoStreams.length && !audio.length) throw new Error(audioStreams.length ? "There is nothing left to convert with audio removed." : "No audio or video tracks were found in this file.");
  const subtitles = probe.streams.flatMap(stream => {
    if (stream.codec_type !== "subtitle") return [];
    const codec = subtitleCodec(spec.muxer, stream.codec_name);
    return codec ? [{ stream, codec }] : [];
  });
  return {
    ...base,
    video: videoStreams.map(videoTrack),
    audio,
    subtitles,
    attachments: spec.muxer === "matroska",
  };
}

export function usesStreamCopy(plan: ConvertPlan): boolean {
  return plan.video.some(s => s.codec === "copy") || plan.audio.some(s => s.codec === "copy");
}

/** How one conversion attempt is run; see convertStages(). */
export interface ConvertStage {
  plan: ConvertPlan;
  /** Leave out chapters and tags, and move negative timestamps to zero. */
  clean?: boolean;
  /** Shown to the user when this attempt is the one that worked. */
  warning?: string;
  /** Everything had to be re-encoded although some tracks could have been copied. */
  fellBack?: boolean;
}

/**
 * The attempts to make, in order. Containers can still reject a copied track, chapter or
 * subtitle that looked compatible; each step gives up one more thing, so a bad subtitle
 * no longer costs a full re-encode of the video.
 */
export function convertStages(format: ConvertFormatId, probe: ConvertProbe, input: Partial<ConvertOptions>): ConvertStage[] {
  const plan = createConvertPlan(format, probe, input);
  const withoutSubtitles = { ...plan, subtitles: [], attachments: false };
  const noSubtitles = "The subtitles could not be stored in this format and were left out.";
  if (!usesStreamCopy(plan)) {
    return plan.subtitles.length ? [{ plan }, { plan: withoutSubtitles, clean: true, warning: noSubtitles }] : [{ plan }];
  }
  const stages: ConvertStage[] = [{ plan }, { plan, clean: true, warning: "Chapters and tags could not be stored and were left out." }];
  if (plan.subtitles.length) stages.push({ plan: withoutSubtitles, clean: true, warning: noSubtitles });
  if (plan.video.some(t => t.codec === "copy") && plan.audio.some(t => t.codec === "copy")) {
    stages.push({ plan: createConvertPlan(format, probe, input, { forceAudio: true }), clean: true, warning: "The audio could not be copied and was re-encoded. The video was copied." });
  }
  stages.push({ plan: createConvertPlan(format, probe, input, { forceEncode: true }), clean: true, fellBack: true });
  return stages;
}

const HARDWARE_QUALITY = { high: 19, standard: 24, small: 30 };

function hardwareArgs(encoder: HardwareEncoder, i: number, options: ConvertOptions): string[] {
  const q = String(HARDWARE_QUALITY[options.quality]);
  if (encoder === "h264_nvenc") return [`-preset:v:${i}`, { fast: "p2", balanced: "p4", slow: "p6" }[options.speed], `-rc:v:${i}`, "vbr", `-cq:v:${i}`, q, `-b:v:${i}`, "0", `-pix_fmt:v:${i}`, "yuv420p"];
  if (encoder === "h264_qsv") return [`-preset:v:${i}`, { fast: "veryfast", balanced: "medium", slow: "slow" }[options.speed], `-global_quality:v:${i}`, q, `-pix_fmt:v:${i}`, "nv12"];
  return [`-quality:v:${i}`, { fast: "speed", balanced: "balanced", slow: "quality" }[options.speed], `-rc:v:${i}`, "cqp", `-qp_i:v:${i}`, q, `-qp_p:v:${i}`, q, `-pix_fmt:v:${i}`, "yuv420p"];
}

function scaleFilter(resolution: ConvertOptions["resolution"]): string | undefined {
  if (resolution === "original") return undefined;
  // Caps the short side (portrait-safe, evaluated after autorotation) and never upscales.
  return `scale=w='if(gt(iw,ih),-2,min(${resolution},iw))':h='if(gt(iw,ih),min(${resolution},ih),-2)'`;
}

export function buildConvertArgs(input: string, output: string, plan: ConvertPlan, { clean = false, hardware }: { clean?: boolean; hardware?: HardwareEncoder } = {}): string[] {
  const spec: FormatSpec = CONVERT_FORMATS[plan.format];
  const { options } = plan;
  const args = ["-hide_banner", "-nostdin", "-v", "error", "-n", "-fflags", "+genpts", "-i", input];
  for (const { stream } of [...plan.video, ...plan.audio, ...plan.subtitles]) args.push("-map", `0:${stream.index}`);
  if (plan.attachments) args.push("-map", "0:t?");

  if (clean) args.push("-map_metadata", "-1", "-map_chapters", "-1", "-avoid_negative_ts", "make_zero");

  plan.video.forEach(({ codec, stream }, i) => {
    const encoder = codec === "libx264" && hardware ? hardware : codec;
    args.push(`-c:v:${i}`, encoder);
    if (codec === "copy") {
      if (stream.codec_name === "hevc" && (spec.muxer === "mp4" || spec.muxer === "mov")) args.push(`-tag:v:${i}`, "hvc1");
      return;
    }
    const filters = [scaleFilter(options.resolution), "pad=ceil(iw/2)*2:ceil(ih/2)*2"].filter(Boolean).join(",");
    if (encoder !== codec) {
      args.push(...hardwareArgs(encoder as HardwareEncoder, i, options));
    } else if (codec === "libx264") {
      args.push(`-preset:v:${i}`, X264_PRESET[options.speed], `-crf:v:${i}`, String(X264_CRF[options.quality]), `-pix_fmt:v:${i}`, "yuv420p");
    } else {
      args.push(`-preset:v:${i}`, String(SVTAV1_PRESET[options.speed]), `-crf:v:${i}`, String(SVTAV1_CRF[options.quality]));
    }
    args.push(`-filter:v:${i}`, filters);
  });

  plan.audio.forEach(({ codec }, i) => {
    args.push(`-c:a:${i}`, codec);
    if (codec === "copy") return;
    if (options.audioBitrate !== "auto" && LOSSY_AUDIO.has(codec)) args.push(`-b:a:${i}`, options.audioBitrate);
    if (options.channels !== "original") args.push(`-ac:a:${i}`, options.channels === "mono" ? "1" : "2");
    // libopus only accepts 48 kHz-family rates; FFmpeg picks a valid one when left alone.
    if (options.sampleRate !== "original" && codec !== "libopus") args.push(`-ar:a:${i}`, options.sampleRate);
    const filters: string[] = [];
    if (options.volumeDb !== 0) filters.push(`volume=${options.volumeDb}dB`);
    // libopus rejects non-Vorbis layouts such as 5.1(side) (most AC3/E-AC3 5.1 tracks);
    // remap to the nearest accepted layout (side -> back, no downmix) instead of failing.
    if (codec === "libopus") filters.push(`aformat=channel_layouts=${OPUS_CHANNEL_LAYOUTS}`);
    if (filters.length) args.push(`-filter:a:${i}`, filters.join(","));
  });

  plan.subtitles.forEach(({ codec }, i) => args.push(`-c:s:${i}`, codec));
  if (spec.muxer === "mp4" || spec.muxer === "mov" || spec.muxer === "ipod") args.push("-movflags", "+faststart");
  return [...args, "-max_muxing_queue_size", "4096", "-progress", "pipe:1", "-nostats", "-f", spec.muxer, output];
}

// --- Human-readable summary for the dialog ("what will happen and why") ---

const CODEC_NAMES: Record<string, string> = {
  h264: "H.264", hevc: "HEVC (H.265)", av1: "AV1", vp9: "VP9", vp8: "VP8", mpeg4: "MPEG-4", mpeg2video: "MPEG-2", mpeg1video: "MPEG-1",
  vc1: "VC-1", wmv3: "WMV", prores: "ProRes", mjpeg: "MJPEG", theora: "Theora",
  aac: "AAC", ac3: "AC3", eac3: "E-AC3", dts: "DTS", truehd: "TrueHD", opus: "Opus", vorbis: "Vorbis", mp3: "MP3", mp2: "MP2",
  flac: "FLAC", alac: "ALAC", wmav2: "WMA", wmapro: "WMA Pro",
  libx264: "H.264", libsvtav1: "AV1", libopus: "Opus", libmp3lame: "MP3", libvorbis: "Vorbis", pcm_s16le: "PCM",
};

function codecName(codec: string | undefined): string {
  if (!codec) return "unknown";
  if (codec.startsWith("pcm_")) return "PCM";
  return CODEC_NAMES[codec] ?? codec.toUpperCase();
}

const REASON_TEXT: Record<EncodeReason, string> = {
  "copy-off": "Fast copy is turned off",
  resolution: "the resolution is being changed",
  smaller: "\"Smaller file\" quality needs a re-encode",
  "audio-settings": "audio settings are being changed",
  codec: "",
  "pixel-format": "10-bit / non-4:2:0 H.264 is re-encoded so the file plays everywhere",
  forced: "fast copy failed",
};

export interface ConvertTrackSummary {
  kind: "Video" | "Audio";
  from: string;
  copied: boolean;
  to?: string;
  reason?: string;
}

export interface ConvertSummary {
  /** Whether the file has a picture; decides between video and audio output formats. */
  hasVideo?: boolean;
  /** "copy": nothing re-encoded (fast); "partial": some tracks re-encoded; "encode": everything re-encoded. */
  speed: "copy" | "partial" | "encode";
  tracks: ConvertTrackSummary[];
  /** Suggestion shown when a "keep original codecs" format would copy what this one re-encodes. */
  hint?: string;
}

export function describeConvertPlan(plan: ConvertPlan): ConvertSummary {
  const spec: FormatSpec = CONVERT_FORMATS[plan.format];
  const container = spec.muxer === "matroska" ? "MKV" : spec.extension.toUpperCase();
  const track = (kind: "Video" | "Audio", stream: ConvertStream, codec: string, reason?: EncodeReason): ConvertTrackSummary => {
    const from = codecName(stream.codec_name);
    if (codec === "copy") return { kind, from, copied: true };
    const text = reason === "codec"
      ? (spec.keep ? `${from} can't be stored in ${container}` : `this format always produces ${codecName(codec)}`)
      : reason ? REASON_TEXT[reason] : undefined;
    return { kind, from, copied: false, to: codecName(codec), ...(text ? { reason: text } : {}) };
  };
  const tracks = [
    ...plan.video.map(t => track("Video", t.stream, t.codec, t.reason)),
    ...plan.audio.map(t => track("Audio", t.stream, t.codec, t.reason)),
  ];
  const copied = tracks.filter(t => t.copied).length;
  const speed = copied === tracks.length ? "copy" : copied === 0 ? "encode" : "partial";
  const blockedByFormat = [...plan.video, ...plan.audio].some(t => t.reason === "codec" || t.reason === "pixel-format");
  const hint = !spec.keep && spec.kind === "video" && blockedByFormat
    ? "To copy these tracks instead, choose \"MP4 – keep original codecs\" or \"MKV – keep original codecs\"."
    : undefined;
  return { speed, tracks, ...(hint ? { hint } : {}) };
}
