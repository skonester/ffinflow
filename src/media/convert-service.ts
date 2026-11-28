import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { buildConvertArgs, ConvertFormatId, ConvertOptions, ConvertPlan, ConvertProbe, ConvertSummary, createConvertPlan, describeConvertPlan, usesStreamCopy } from "./convert-plan";
import { parseProbe, runProcess } from "./preparation-service";

export interface ConvertProgress {
  /** 0-99 while running; undefined when the source duration is unknown. */
  percent?: number;
  fps?: number;
  /** Encoding speed relative to real time (2 = twice as fast as playback). */
  speed?: number;
  sizeBytes?: number;
  processedSeconds: number;
  elapsedSeconds: number;
  etaSeconds?: number;
}

export interface ConvertResult {
  output: string;
  /** At least one track was copied without re-encoding. */
  streamCopied: boolean;
  /** Stream copy failed and the file was fully re-encoded instead. */
  fellBack: boolean;
}

export class ConversionCancelledError extends Error {
  constructor() { super("Conversion stopped."); this.name = "ConversionCancelledError"; }
}

const MAX_RUNTIME_MS = 48 * 60 * 60 * 1000;

function samePath(a: string, b: string): boolean {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export function parseProgressBlock(fields: Map<string, string>, duration: number, elapsedSeconds: number): ConvertProgress {
  const outTime = Number(fields.get("out_time_us") ?? fields.get("out_time_ms"));
  const processedSeconds = Number.isFinite(outTime) && outTime > 0 ? outTime / 1e6 : 0;
  const fps = Number(fields.get("fps"));
  const speed = Number.parseFloat(fields.get("speed") ?? "");
  const size = Number(fields.get("total_size"));
  const progress: ConvertProgress = { processedSeconds, elapsedSeconds };
  if (Number.isFinite(fps) && fps > 0) progress.fps = fps;
  if (Number.isFinite(speed) && speed > 0) progress.speed = speed;
  if (Number.isFinite(size) && size > 0) progress.sizeBytes = size;
  if (duration > 0) {
    progress.percent = Math.max(0, Math.min(99, Math.floor((processedSeconds / duration) * 100)));
    const remaining = Math.max(0, duration - processedSeconds);
    if (progress.speed) progress.etaSeconds = Math.round(remaining / progress.speed);
    else if (processedSeconds > 0) progress.etaSeconds = Math.round((elapsedSeconds / processedSeconds) * remaining);
  }
  return progress;
}

export class ConvertService {
  private controller: AbortController | undefined;

  constructor(private readonly paths: { ffmpegPath: string; ffprobePath: string }) {}

  get busy(): boolean { return this.controller !== undefined; }

  /** Stops the running conversion; its partial output is removed. */
  cancel(): void { this.controller?.abort(); }

  dispose(): void { this.cancel(); }

  private async probe(input: string, signal: AbortSignal): Promise<ConvertProbe> {
    return parseProbe(await runProcess(this.paths.ffprobePath, ["-v", "error", "-show_streams", "-show_format", "-of", "json", input], signal, 60000)) as ConvertProbe;
  }

  /** Describes what converting would do (which tracks are copied or re-encoded, and why) without writing anything. */
  async preview(inputPath: string, format: ConvertFormatId, options: Partial<ConvertOptions>): Promise<ConvertSummary> {
    if (!inputPath?.trim()) throw new Error("Choose an input file.");
    const probe = await this.probe(path.resolve(inputPath), AbortSignal.timeout(30000));
    return describeConvertPlan(createConvertPlan(format, probe, options));
  }

  async convert(inputPath: string, outputPath: string, format: ConvertFormatId, options: Partial<ConvertOptions>, onProgress?: (progress: ConvertProgress) => void): Promise<ConvertResult> {
    if (this.controller) throw new Error("A conversion is already running.");
    if (!inputPath?.trim() || !outputPath?.trim()) throw new Error("Choose an input file and an output location.");
    const input = path.resolve(inputPath);
    const output = path.resolve(outputPath);
    if (samePath(input, output)) throw new Error("Choose a different output name; converting a file onto itself would destroy the original.");

    const controller = new AbortController();
    this.controller = controller;
    // Unique hidden name in the destination folder so the final rename is atomic and an
    // existing file at the chosen path is only replaced once the new one is complete.
    const temp = path.join(path.dirname(output), `.ffinflow-convert-${randomUUID()}.part`);
    try {
      const source = await fs.stat(input);
      if (!source.isFile() || !source.size) throw new Error("The input file is empty or is not a regular file.");
      const probe = await this.probe(input, controller.signal);
      const plan = createConvertPlan(format, probe, options);

      let fellBack = false;
      let finalPlan = plan;
      try {
        await this.run(input, temp, plan, controller.signal, onProgress);
      } catch (error) {
        if (controller.signal.aborted || !usesStreamCopy(plan)) throw error;
        // Copied tracks can still be rejected by the target container; re-encode everything instead.
        await fs.unlink(temp).catch(() => {});
        finalPlan = createConvertPlan(format, probe, plan.options, { forceEncode: true });
        fellBack = true;
        await this.run(input, temp, finalPlan, controller.signal, onProgress);
      }

      if (!(await fs.stat(temp)).size) throw new Error("FFmpeg produced an empty file.");
      try {
        await fs.rename(temp, output);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        throw new Error(`Could not save "${path.basename(output)}"${code === "EPERM" || code === "EBUSY" ? " because it is open in another program" : ""}. (${code ?? "unknown error"})`);
      }
      return { output, streamCopied: usesStreamCopy(finalPlan), fellBack };
    } catch (error) {
      if (controller.signal.aborted) throw new ConversionCancelledError();
      throw error;
    } finally {
      await fs.unlink(temp).catch(() => {});
      this.controller = undefined;
    }
  }

  private async run(input: string, temp: string, plan: ConvertPlan, signal: AbortSignal, onProgress?: (progress: ConvertProgress) => void): Promise<void> {
    const started = Date.now();
    let buffer = "";
    let fields = new Map<string, string>();
    await runProcess(this.paths.ffmpegPath, buildConvertArgs(input, temp, plan), signal, MAX_RUNTIME_MS, chunk => {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const separator = line.indexOf("=");
        if (separator < 0) continue;
        const key = line.slice(0, separator).trim();
        fields.set(key, line.slice(separator + 1).trim());
        // FFmpeg ends each -progress block with "progress=continue" (or "end").
        if (key === "progress") {
          onProgress?.(parseProgressBlock(fields, plan.duration, (Date.now() - started) / 1000));
          fields = new Map();
        }
      }
    });
  }
}
