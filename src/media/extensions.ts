// The one list of file types ffinflow opens. Everything else (dialogs, command
// line, playlist, Windows associations) derives from it so the lists cannot drift.
export const VIDEO_EXTENSIONS: readonly string[] = [
  ".mp4", ".mkv", ".avi", ".webm", ".mov", ".flv", ".m4v", ".3gp", ".wmv", ".ts",
  ".mpg", ".mpeg", ".ogv", ".vob",
];
export const AUDIO_EXTENSIONS: readonly string[] = [".mp3", ".wav", ".ogg", ".aac", ".m4a", ".flac", ".wma", ".opus"];
export const MEDIA_EXTENSIONS: readonly string[] = [...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS];
export const SUBTITLE_EXTENSIONS: readonly string[] = [".srt", ".vtt", ".ass", ".ssa", ".sub", ".ttml", ".dfxp"];

const extensionOf = (filePath: string): string => /\.[^.\\/]+$/.exec(filePath)?.[0].toLowerCase() ?? "";
export const isMediaFile = (filePath: string): boolean => MEDIA_EXTENSIONS.includes(extensionOf(filePath));
export const isAudioFile = (filePath: string): boolean => AUDIO_EXTENSIONS.includes(extensionOf(filePath));
/** Extensions without the dot, as Electron's file dialogs want them. */
export const dialogExtensions = (extensions: readonly string[]): string[] => extensions.map(e => e.slice(1));
