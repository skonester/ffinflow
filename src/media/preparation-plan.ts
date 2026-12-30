import { extname } from "node:path";

export interface MediaStream {
  index: number;
  codec_type: string;
  codec_name?: string;
  codec_long_name?: string;
  profile?: string;
  pix_fmt?: string;
  channels?: number;
  channel_layout?: string;
  sample_rate?: string | number;
  bit_rate?: string | number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  width?: number;
  height?: number;
  tags?: Record<string, string>;
  disposition?: { attached_pic?: number; default?: number };
}

export interface MediaProbe {
  streams: MediaStream[];
  format?: {
    duration?: string | number;
    format_name?: string;
    format_long_name?: string;
    bit_rate?: string | number;
    size?: string | number;
    tags?: Record<string, string>;
  };
}

export interface PreparationPlan {
  kind: "direct" | "remux" | "audio" | "convert";
  video: Array<{ stream: MediaStream; codec: "copy" | "libx264" }>;
  audio: Array<{ stream: MediaStream; codec: "copy" | "flac" | "aac" }>;
}

/** How one attempt is run. Later attempts trade fidelity for robustness. */
export interface PreparationStage {
  name: "planned" | "clean-timestamps" | "aac-audio" | "full-encode";
  plan: PreparationPlan;
  /** Leave out chapters and tags, and move negative timestamps to zero. */
  clean?: boolean;
  /** Skip damaged input packets instead of failing on them. */
  tolerant?: boolean;
}

// Codec/container policy, not a promise of hardware decoding support on every PC.
const nativeCodecs: Record<string, { video: string[]; audio: string[] }> = {
  ".mp4": { video: ["h264", "hevc", "av1", "vp9"], audio: ["aac", "mp3", "flac", "opus"] },
  // Chromium opens these itself from disk, so repacking them would only cost time and space.
  ".mkv": { video: ["h264", "hevc", "av1", "vp8", "vp9"], audio: ["aac", "mp3", "flac", "opus", "vorbis"] },
  ".mov": { video: ["h264", "hevc"], audio: ["aac", "mp3"] },
  ".webm": { video: ["vp8", "vp9", "av1"], audio: ["opus", "vorbis"] },
  ".mp3": { video: [], audio: ["mp3"] },
  ".wav": { video: [], audio: ["pcm_s16le", "pcm_u8", "pcm_s24le", "pcm_s32le", "pcm_f32le"] },
  ".ogg": { video: [], audio: ["vorbis", "opus", "flac"] },
  ".aac": { video: [], audio: ["aac"] },
  ".flac": { video: [], audio: ["flac"] },
  ".opus": { video: [], audio: ["opus"] },
};
nativeCodecs[".m4v"] = nativeCodecs[".mp4"]!;
nativeCodecs[".m4a"] = nativeCodecs[".mp4"]!;

const stillImages = new Set(["mjpeg", "png", "bmp", "gif", "webp", "tiff"]);

/** The player shows one picture track, so thumbnails and secondary angles must not decide (or break) anything. */
function primaryVideo(streams: MediaStream[]): MediaStream[] {
  const videos = streams.filter(s => s.codec_type === "video" && !s.disposition?.attached_pic);
  const moving = videos.filter(s => !stillImages.has(s.codec_name ?? ""));
  const candidates = moving.length ? moving : videos;
  const defaults = candidates.filter(s => s.disposition?.default);
  const area = (s: MediaStream) => (s.width ?? 0) * (s.height ?? 0);
  const [best] = [...(defaults.length ? defaults : candidates)].sort((a, b) => area(b) - area(a));
  return best ? [best] : [];
}

// FLAC in MP4 is only safe within the limits of the format and Chromium's decoder.
const flacIsSafe = (s: MediaStream): boolean => (s.channels ?? 2) <= 8 && Number(s.sample_rate ?? 48000) <= 192000;

// The decoded sound of a lossy track has no detail beyond 16 bits; storing 24 doubles its size.
const LOSSLESS_AUDIO = /^(?:truehd|mlp|alac|flac|tta|wavpack|ape|pcm_)/;
const keepsHighBitDepth = (s: MediaStream): boolean =>
  LOSSLESS_AUDIO.test(s.codec_name ?? "") || (s.codec_name === "dts" && /HD MA/.test(s.profile ?? ""));

/**
 * @param repack the player could not open this container, so put the same tracks in an MP4.
 * @param forceVideo the player rejected this file although its codecs are normally supported (for example HEVC without a hardware decoder).
 */
export function createPreparationPlan(filePath: string, probe: MediaProbe, { forceVideo = false, repack = false } = {}): PreparationPlan {
  const video = primaryVideo(probe.streams);
  const audio = probe.streams.filter(s => s.codec_type === "audio");
  if (!video.length && !audio.length) throw new Error("No playable audio or video streams were found.");
  const native = nativeCodecs[extname(filePath).toLowerCase()];
  const direct = !forceVideo && !repack && native !== undefined &&
    video.every(s => native.video.includes(s.codec_name ?? "")) &&
    audio.every(s => native.audio.includes(s.codec_name ?? ""));
  const mp4 = nativeCodecs[".mp4"]!;
  const videos = video.map(stream => ({ stream, codec: (direct || (!forceVideo && mp4.video.includes(stream.codec_name ?? "")) ? "copy" : "libx264") as "copy" | "libx264" }));
  const convertsVideo = videos.some(s => s.codec === "libx264");
  const audios = audio.map(stream => ({
    stream,
    codec: (direct ? "copy" : convertsVideo || forceVideo ? "aac" : mp4.audio.includes(stream.codec_name ?? "") ? "copy" : flacIsSafe(stream) ? "flac" : "aac") as "copy" | "flac" | "aac",
  }));
  return {
    kind: direct ? "direct" : convertsVideo ? "convert" : audios.some(s => s.codec !== "copy") ? "audio" : "remux",
    video: videos,
    audio: audios,
  };
}

/** The attempts to make, in order. Each keeps as much of the original as it can. */
export function preparationStages(plan: PreparationPlan): PreparationStage[] {
  const aac = plan.audio.map(({ stream }) => ({ stream, codec: "aac" as const }));
  const stages: PreparationStage[] = [{ name: "planned", plan }, { name: "clean-timestamps", plan, clean: true }];
  if (plan.kind !== "convert" && plan.video.length && plan.audio.length) {
    stages.push({ name: "aac-audio", plan: { kind: "audio", video: plan.video, audio: aac }, clean: true });
  }
  stages.push({
    name: "full-encode",
    plan: { kind: "convert", video: plan.video.map(({ stream }) => ({ stream, codec: "libx264" as const })), audio: aac },
    clean: true,
    tolerant: true,
  });
  return stages;
}

const aacBitrate = (channels = 2): string => channels > 6 ? "448k" : channels > 2 ? "384k" : "192k";

export function buildPreparationArgs(input: string, output: string, plan: PreparationPlan, { clean = false, tolerant = false } = {}): string[] {
  if (plan.kind === "direct") throw new Error("Direct playback does not require FFmpeg.");
  const args = ["-hide_banner", "-nostdin", "-v", "error", "-n", "-fflags", tolerant ? "+genpts+discardcorrupt" : "+genpts"];
  if (tolerant) args.push("-err_detect", "ignore_err");
  args.push("-i", input);
  for (const { stream } of [...plan.video, ...plan.audio]) args.push("-map", `0:${stream.index}`);
  args.push("-map_metadata", clean ? "-1" : "0", "-map_chapters", clean ? "-1" : "0", "-sn", "-dn");
  plan.video.forEach(({ stream, codec }, index) => {
    args.push(`-c:v:${index}`, codec);
    if (codec === "libx264") args.push(`-preset:v:${index}`, "veryfast", `-crf:v:${index}`, "23", `-pix_fmt:v:${index}`, "yuv420p", `-filter:v:${index}`, "pad=ceil(iw/2)*2:ceil(ih/2)*2");
    if (codec === "copy" && stream.codec_name === "hevc") args.push(`-tag:v:${index}`, "hvc1");
  });
  plan.audio.forEach(({ stream, codec }, index) => {
    args.push(`-c:a:${index}`, codec);
    if (codec === "flac") args.push(`-compression_level:a:${index}`, "0", `-sample_fmt:a:${index}`, keepsHighBitDepth(stream) ? "s32" : "s16");
    if (codec === "aac") args.push(`-b:a:${index}`, aacBitrate(stream.channels));
    // Tags are dropped in a clean pass, but the audio track menu still needs the language.
    const language = stream.tags?.language;
    if (clean && language) args.push(`-metadata:s:a:${index}`, `language=${language}`);
  });
  if (clean) args.push("-avoid_negative_ts", "make_zero");
  // No +faststart: it writes the whole file a second time, and only helps playback over a network.
  // No -ac: preserve channel count instead of forcing stereo/7.1 into 5.1.
  return [...args, "-max_muxing_queue_size", "4096", "-progress", "pipe:1", "-nostats", "-f", "mp4", output];
}
