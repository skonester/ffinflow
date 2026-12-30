// Turns a MediaInfo report into the rows of the Media Info overlay. Pure, so it is unit-testable.

/** MediaInfo has hundreds of fields; every one is optional. */
export type MediaInfoTrack = { "@type": string; extra?: Record<string, unknown> } & Record<string, unknown>;

export interface InfoSection {
  title: string;
  rows: Array<[label: string, value: string]>;
  /** Long text that starts folded, such as the encoder settings. */
  settings?: string;
}
export interface InfoChapter { seconds: number; title: string }
export interface MediaInfoReport { sections: InfoSection[]; chapters: InfoChapter[] }

const text = (value: unknown): string => (value === undefined || value === null ? "" : String(value).trim());
const number = (value: unknown): number => (text(value) ? Number(value) : NaN);
const join = (parts: unknown[], separator = "  |  "): string => parts.map(text).filter(Boolean).join(separator);

export function formatBitrate(value: unknown): string {
  const bits = number(value);
  if (!(bits > 0)) return "";
  return bits >= 1e6 ? `${(bits / 1e6).toFixed(bits >= 1e7 ? 1 : 2)} Mbps` : `${Math.round(bits / 1000)} kbps`;
}

export function formatSize(value: unknown): string {
  const bytes = number(value);
  if (!(bytes > 0)) return "";
  const units = ["bytes", "KB", "MB", "GB", "TB"];
  const unit = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** unit).toFixed(unit > 1 ? 2 : 0)} ${units[unit]}`;
}

function formatDuration(value: unknown): string {
  const seconds = Math.round(number(value));
  if (!(seconds >= 0)) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
}

function language(code: unknown): string {
  const value = text(code);
  if (!value || value === "und") return "";
  try { return new Intl.DisplayNames(["en"], { type: "language" }).of(value) ?? value; } catch { return value; }
}

const flag = (value: unknown, label: string): string => (value === "Yes" ? label : "");

/** Adds the brand name where it says more than the format, such as "Dolby Digital Plus". */
function codecName(track: MediaInfoTrack): string {
  const format = text(track["Format"]);
  const commercial = text(track["Format_Commercial_IfAny"]);
  const profile = text(track["Format_Profile"]).replace(/^(?=\d+$)/, "Profile ");
  const level = text(track["Format_Level"]);
  const features = text(track["Format_AdditionalFeatures"]);
  return join([
    `${format}${features ? ` ${features}` : ""}`,
    profile && `${profile}${level ? ` @ L${level}` : ""}`,
    commercial && commercial !== format ? commercial : "",
  ]);
}

function resolutionName(width: number, height: number): string {
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  if (long >= 7000) return "8K";
  if (long >= 3800) return "4K";
  if (long >= 2500) return "1440p";
  if (long >= 1900) return "1080p";
  if (long >= 1200) return "720p";
  return short ? `${short}p` : "";
}

function bitRate(track: MediaInfoTrack, overall: number): string {
  const own = number(track["BitRate"]);
  // Files made from another file often keep that file's figures in their tags.
  if (own > 0 && !(overall > 0 && own > overall * 1.02)) {
    return join([formatBitrate(own), track["BitRate_Mode"], number(track["BitRate_Maximum"]) > own ? `max ${formatBitrate(track["BitRate_Maximum"])}` : ""], " ");
  }
  return formatBitrate(track["BitRate_Nominal"]);
}

function videoSection(track: MediaInfoTrack, title: string, overall: number, others: number): InfoSection {
  const width = number(track["Width"]);
  const height = number(track["Height"]);
  const aspect = number(track["DisplayAspectRatio"]);
  const rotation = number(track["Rotation"]);
  const variable = track["FrameRate_Mode"] === "VFR" ? `variable, ${text(track["FrameRate_Minimum"])}-${text(track["FrameRate_Maximum"])}` : "";
  const estimate = overall - others;
  const rate = bitRate(track, overall) || (estimate > 0 ? `about ${formatBitrate(estimate)}` : "");
  const color = [track["colour_primaries"], track["transfer_characteristics"], track["matrix_coefficients"]].map(text);
  const light = join([track["MaxCLL"] && `MaxCLL ${text(track["MaxCLL"])}`, track["MaxFALL"] && `MaxFALL ${text(track["MaxFALL"])}`], ", ");
  return {
    title,
    rows: rows([
      ["Codec", codecName(track)],
      ["Resolution", width && height ? join([`${width} x ${height}`, resolutionName(width, height), aspect ? `${aspect.toFixed(2)}:1` : "", rotation ? `rotated ${rotation}°` : "", track["ScanType"] !== "Progressive" ? track["ScanType"] : ""]) : ""],
      ["Frame rate", number(track["FrameRate"]) > 0 ? join([`${text(track["FrameRate"])} fps`, variable]) : ""],
      ["Bitrate", rate],
      ["Color", join([number(track["BitDepth"]) ? `${text(track["BitDepth"])}-bit` : "", join([track["ColorSpace"], track["ChromaSubsampling"]], " "), text(track["colour_range"]) && `${text(track["colour_range"])} range`])],
      // Usually all three are the same standard, so name it once.
      ["Color space", new Set(color).size === 1 ? color[0]! : join([color[0] && `primaries ${color[0]}`, color[1] && `transfer ${color[1]}`, color[2] && `matrix ${color[2]}`], ", ")],
      ["HDR", join([track["HDR_Format"], track["HDR_Format_Profile"], track["HDR_Format_Compatibility"]]) || ({ PQ: "HDR (PQ)", HLG: "HLG" }[color[1] ?? ""] ?? "")],
      ["Mastering", join([track["MasteringDisplay_ColorPrimaries"], track["MasteringDisplay_Luminance"], light])],
      ["Encoder", encoder(track)],
      ["Track", join([trackTitle(track), language(track["Language"])])],
    ]),
    settings: text(track["Encoded_Library_Settings"]) || undefined,
  };
}

function audioSection(track: MediaInfoTrack, title: string, overall: number): InfoSection {
  const channels = number(track["Channels"]);
  const layout = text(track["ChannelLayout"]);
  const delay = number(track["Delay"]);
  const name = { 1: "mono", 2: "stereo", 6: "5.1", 8: "7.1" }[channels] ?? "";
  return {
    title,
    rows: rows([
      ["Codec", codecName(track)],
      ["Channels", channels ? join([`${channels}${name ? ` (${name})` : ""}`, layout]) : ""],
      ["Sound", join([number(track["SamplingRate"]) ? `${number(track["SamplingRate"]) / 1000} kHz` : "", number(track["BitDepth"]) && track["Compression_Mode"] !== "Lossy" ? `${text(track["BitDepth"])}-bit` : "", text(track["Compression_Mode"]).toLowerCase()])],
      ["Bitrate", bitRate(track, overall)],
      ["Delay", Math.abs(delay) >= 0.001 ? `${Math.round(delay * 1000)} ms` : ""],
      ["Track", join([trackTitle(track), language(track["Language"]), flag(track["Default"], "default"), flag(track["Forced"], "forced")])],
    ]),
  };
}

// Many releases put their file name in every track title; the overlay already shows it.
const trackTitle = (track: MediaInfoTrack): string => { const title = text(track["Title"]); return title.length > 60 ? "" : title; };
const encoder = (track: MediaInfoTrack): string => join([track["Encoded_Library_Name"], track["Encoded_Library_Version"]], " ") || (track["Encoded_Library"] === track["Format"] ? "" : text(track["Encoded_Library"]));
const rows = (all: Array<[string, unknown]>): Array<[string, string]> => all.map(([label, value]): [string, string] => [label, text(value)]).filter(([, value]) => value);

/** Chapters are stored as { "_00_12_30_500": "en:Name" }. */
function chapters(tracks: MediaInfoTrack[]): InfoChapter[] {
  return tracks.filter(track => track["@type"] === "Menu").flatMap(track => Object.entries({ ...track, ...track.extra }))
    .flatMap(([key, value]) => {
      const time = /^_(\d+)_(\d{2})_(\d{2})_(\d{3})$/.exec(key);
      if (!time) return [];
      const seconds = Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]) + Number(time[4]) / 1000;
      return [{ seconds, title: text(value).replace(/^[a-z]{2,3}:/, "") }];
    })
    .sort((a, b) => a.seconds - b.seconds)
    .map((chapter, index) => ({ ...chapter, title: chapter.title || `Chapter ${index + 1}` }));
}

export function describeMediaInfo(tracks: MediaInfoTrack[]): MediaInfoReport {
  const ofType = (type: string) => tracks.filter(track => track["@type"] === type);
  const general = ofType("General")[0] ?? { "@type": "General" };
  const videos = ofType("Video");
  const audios = ofType("Audio");
  const texts = ofType("Text");
  const overall = number(general["OverallBitRate"]);
  const audioRate = audios.reduce((sum, track) => sum + (number(track["BitRate"]) || 0), 0);
  const numbered = (name: string, list: unknown[], index: number) => (list.length > 1 ? `${name} ${index + 1}` : name);
  const title = text(general["Title"]);
  const device = join([general["Encoded_Hardware_CompanyName"], general["Encoded_Hardware_Name"]], " ");
  const system = join([general["Encoded_OperatingSystem_Name"], general["Encoded_OperatingSystem_Version"]], " ");

  // The place a phone recorded a video is left out on purpose: people share their screen.
  const sections: InfoSection[] = [{
    title: "File",
    rows: rows([
      ["Title", title.length > 60 ? "" : title],
      ["Artist", join([general["Performer"], general["Album"], text(general["Recorded_Date"]).slice(0, general["Album"] ? 4 : 0)])],
      ["Container", join([general["Format"], general["Format_Profile"], general["Format_Version"] && `version ${text(general["Format_Version"])}`])],
      ["Size", join([formatSize(general["FileSize"]), formatDuration(general["Duration"]), formatBitrate(overall) && `${formatBitrate(overall)} overall`])],
      ["Written by", general["Encoded_Application"] || general["Encoded_Library"]],
      ["Recorded", device || system ? join([device, system, text(general["Recorded_Date"]).slice(0, 19)]) : ""],
    ]),
  }];
  videos.forEach((track, i) => sections.push(videoSection(track, numbered("Video", videos, i), overall, audioRate)));
  audios.forEach((track, i) => sections.push(audioSection(track, numbered("Audio", audios, i), overall)));
  if (texts.length) {
    sections.push({
      title: "Subtitles",
      rows: texts.map((track, i): [string, string] => [String(i + 1), join([language(track["Language"]) || "Unknown language", track["Format"], trackTitle(track), number(track["ElementCount"]) ? `${text(track["ElementCount"])} lines` : "", flag(track["Default"], "default"), flag(track["Forced"], "forced")])]),
    });
  }
  return { sections, chapters: chapters(tracks) };
}
