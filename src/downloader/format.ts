import type { DownloadOptions } from './types';

export function buildFormatArguments(options: DownloadOptions): string[] {
  if (options.kind === 'audio') {
    const args = ['--format', options.exactFormatId || 'bestaudio/best', '--extract-audio', '--audio-format', options.audioContainer];
    if (options.audioQuality !== 'best') args.push('--audio-quality', `${options.audioQuality}K`);
    return args;
  }
  const cap = options.quality === 'best' ? '' : `[height<=${options.quality}]`;
  const format = (selector: string) => ['--format', options.exactFormatId || selector];
  const best = `bestvideo*${cap}+bestaudio/best${cap}/best`;
  // At equal resolution and frame rate, take the codecs that play on every device.
  const compatible = ['--format-sort', 'res,fps,vcodec:h264,acodec:aac'];

  switch (options.videoContainer) {
    case 'mp4':
      // Remuxing copies the tracks: same quality, done in seconds.
      return [...format(best), ...compatible, '--merge-output-format', 'mp4', '--remux-video', 'mp4'];
    case 'mp4-h264':
      // yt-dlp only re-encodes when the container changes, so tracks are joined as MKV first and
      // a ready-made MP4 is taken only when it already is H.264.
      return [
        ...format(`bestvideo${cap}+bestaudio/best${cap}[vcodec^=avc]/best${cap}[vcodec^=h264]/best${cap}[ext!=mp4]/best${cap}/best`), ...compatible,
        '--merge-output-format', 'mkv', '--recode-video', 'mp4',
        '--postprocessor-args', 'VideoConvertor+ffmpeg_o:-c:v libx264 -crf 20 -preset medium -pix_fmt yuv420p -c:a aac -movflags +faststart',
      ];
    case 'mkv':
      return [...format(best), '--merge-output-format', 'mkv', '--remux-video', 'mkv'];
    case 'webm':
      // WebM cannot hold H.264 or AAC. Prefer tracks that fit and re-encode only when there are none.
      return [...format(`bestvideo*${cap}[ext=webm]+bestaudio[ext=webm]/best${cap}[ext=webm]/${best}`), '--merge-output-format', 'webm/mkv', '--recode-video', 'webm'];
    default:
      return format(best);
  }
}
