import { type ChildProcess, execFile } from "node:child_process";

const STEP_SECONDS = 10;
const MAX_CACHED = 200;

/** Small pictures for the seek bar. Only the newest request matters, so it replaces the one before. */
export class ThumbnailService {
  private running: ChildProcess | undefined;
  private readonly cache = new Map<string, string>();

  constructor(private readonly ffmpegPath: string) {}

  dispose(): void { this.running?.kill(); }

  /** Returns a data: URL, or null when there is no picture (or a newer request took over). */
  capture(filePath: string, seconds: number): Promise<string | null> {
    if (!filePath || !Number.isFinite(seconds) || seconds < 0) return Promise.resolve(null);
    const time = Math.floor(seconds / STEP_SECONDS) * STEP_SECONDS;
    const key = `${time}|${filePath}`;
    const cached = this.cache.get(key);
    if (cached) return Promise.resolve(cached);

    this.running?.kill();
    return new Promise(resolve => {
      // Seeking before -i jumps to the nearest keyframe instead of decoding up to that point.
      const args = ["-hide_banner", "-nostdin", "-v", "error", "-ss", String(time), "-noaccurate_seek", "-i", filePath, "-map", "0:v:0", "-frames:v", "1", "-an", "-sn", "-vf", "scale=200:-2", "-c:v", "mjpeg", "-q:v", "6", "-pix_fmt", "yuvj420p", "-f", "image2pipe", "pipe:1"];
      const child = execFile(this.ffmpegPath, args, { encoding: "buffer", windowsHide: true, timeout: 10000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
        if (this.running === child) this.running = undefined;
        if (error || !stdout.length) { resolve(null); return; }
        const url = `data:image/jpeg;base64,${stdout.toString("base64")}`;
        this.cache.set(key, url);
        if (this.cache.size > MAX_CACHED) this.cache.delete(this.cache.keys().next().value!);
        resolve(url);
      });
      this.running = child;
    });
  }
}
