import * as fs from "node:fs/promises";
import { runProcess } from "./probe-service";

// Embedded subtitles are spread over the whole file, so a large movie on a slow disk takes a while.
const TIMEOUT_MS = 15 * 60 * 1000;
const MAX_CACHED = 20;

/** Turns subtitles into WebVTT, one track at a time and only when asked. */
export class SubtitleService {
  private controller: AbortController | undefined;
  private readonly cache = new Map<string, string>();

  constructor(private readonly ffmpegPath: string) {}

  cancel(): void { this.controller?.abort(); }

  async extract(filePath: string, streamIndex: unknown): Promise<string> {
    if (!Number.isInteger(streamIndex) || (streamIndex as number) < 0) throw new Error("Invalid subtitle track.");
    return this.toVtt(filePath, ["-i", filePath, "-map", `0:${streamIndex}`], String(streamIndex));
  }

  /** ASS, SSA and text-based SUB files. */
  async convertFile(filePath: string): Promise<string> {
    const bytes = await fs.readFile(filePath);
    // FFmpeg expects UTF-8 (it detects UTF-16 by itself); older subtitle files are usually Windows-1252.
    const utf16 = bytes.length > 1 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff));
    const legacy = !utf16 && !isUtf8(bytes);
    return this.toVtt(filePath, [...(legacy ? ["-sub_charenc", "WINDOWS-1252"] : []), "-i", filePath, "-map", "0:s:0"], "file");
  }

  private async toVtt(filePath: string, input: string[], track: string): Promise<string> {
    const { size, mtimeMs } = await fs.stat(filePath);
    const key = JSON.stringify([filePath, size, mtimeMs, track]);
    const cached = this.cache.get(key);
    if (cached !== undefined) return cached;

    this.cancel();
    const controller = new AbortController();
    this.controller = controller;
    const vtt = await runProcess(this.ffmpegPath, ["-hide_banner", "-nostdin", "-v", "error", ...input, "-c:s", "webvtt", "-f", "webvtt", "pipe:1"], controller.signal, TIMEOUT_MS);
    this.cache.set(key, vtt);
    if (this.cache.size > MAX_CACHED) this.cache.delete(this.cache.keys().next().value!);
    return vtt;
  }
}

function isUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}
