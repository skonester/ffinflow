import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { MediaProbe } from "./preparation-plan";

export async function runProcess(binary: string, args: string[], signal: AbortSignal, timeoutMs: number, onOutput?: (chunk: string) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let errors = "";
    let failure: Error | undefined;
    const abort = () => { failure = new Error("Media preparation cancelled."); child.kill(); };
    const timer = setTimeout(() => { failure = new Error("Media preparation timed out."); child.kill(); }, timeoutMs);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (onOutput) onOutput(chunk);
      else if (output.length + chunk.length <= 8 * 1024 * 1024) output += chunk;
      else { failure = new Error("Media probe output exceeded its size limit."); child.kill(); }
    });
    child.stderr.on("data", (chunk: string) => { errors = (errors + chunk).slice(-16384); });
    const cleanup = () => { clearTimeout(timer); signal.removeEventListener("abort", abort); };
    child.on("error", error => { cleanup(); reject(error); });
    child.on("close", code => {
      cleanup();
      if (failure) reject(failure);
      else if (code !== 0) reject(new Error(`${path.basename(binary)} failed (${code}): ${errors.trim()}`));
      else resolve(output);
    });
  });
}

export function parseProbe(text: string): MediaProbe {
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== "object" || !("streams" in value) || !Array.isArray(value.streams)) throw new Error("Invalid FFprobe response.");
  for (const stream of value.streams as unknown[]) {
    if (!stream || typeof stream !== "object" || !("index" in stream) || !Number.isInteger(stream.index) || !("codec_type" in stream) || typeof stream.codec_type !== "string") throw new Error("Invalid FFprobe stream.");
  }
  return value as MediaProbe;
}

/**
 * One FFprobe result per file, shared by preparation, media info, subtitles and Convert Media.
 * The key includes size and modification time, so an edited file is probed again.
 */
export class MediaProbeService {
  private readonly cache = new Map<string, Promise<MediaProbe>>();
  private readonly controller = new AbortController();

  constructor(private readonly ffprobePath: string, private readonly maxEntries = 200) {}

  dispose(): void { this.controller.abort(); }

  async probe(filePath: string): Promise<MediaProbe> {
    const file = await fs.stat(filePath);
    const key = JSON.stringify([filePath, file.size, file.mtimeMs]);
    const cached = this.cache.get(key);
    if (cached) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      return cached;
    }
    const pending = runProcess(this.ffprobePath, ["-v", "error", "-show_streams", "-show_format", "-of", "json", filePath], this.controller.signal, 60000).then(parseProbe);
    this.cache.set(key, pending);
    pending.catch(() => this.cache.delete(key));
    if (this.cache.size > this.maxEntries) this.cache.delete(this.cache.keys().next().value!);
    return pending;
  }
}
