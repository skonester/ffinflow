import type { JobProgress } from './types';

export function parseProgress(line: string): JobProgress {
  const [, status = '', downloaded = '', total = '', speed = '', eta = '', percentText = ''] = line.split('|');
  const percent = Math.max(0, Math.min(100, Number(percentText.replace('%', '').trim()) || (status === 'finished' ? 100 : 0)));
  return {
    percent,
    downloadedBytes: numberOrUndefined(downloaded),
    totalBytes: numberOrUndefined(total),
    speed: numberOrUndefined(speed),
    eta: numberOrUndefined(eta),
    phase: status === 'finished' ? 'Post-processing' : 'Downloading'
  };
}

const postProcessors: Record<string, string> = {
  Merger: 'Joining video and audio',
  VideoRemuxer: 'Changing container',
  VideoConvertor: 'Re-encoding video',
  ExtractAudio: 'Converting audio',
  FixupM3u8: 'Repairing stream',
  MoveFiles: 'Saving file'
};

/** Names the step yt-dlp just started, or undefined for steps too small to mention. */
export function parsePostProcessing(line: string): string | undefined {
  const [, status, name = ''] = line.split('|');
  return status === 'started' ? postProcessors[name.trim()] : undefined;
}

function numberOrUndefined(value: unknown): number | undefined {
  const number = Number(value);
  return value !== '' && Number.isFinite(number) ? number : undefined;
}
