import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { buildConvertArgs, ConvertFormatId, ConvertOptions, ConvertPlan, ConvertProbe, ConvertStage, convertStages, ConvertSummary, createConvertPlan, describeConvertPlan, HARDWARE_ENCODERS, HardwareEncoder, usesStreamCopy } from "./convert-plan";
import { renameWithRetry } from "./files";
import { MediaProbeService, runProcess } from "./probe-service";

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
  /** The graphics card encoded the video. */
  hardware: boolean;
  /** What had to be left out or changed for the file to be written. */
  warnings: string[];
}

export class ConversionCancelledError extends Error {
  constructor() { super("Conversion stopped."); this.name = "ConversionCancelledError"; }
}

// Another attempt cannot fix these.
const FATAL_ERROR = /timed out|ENOENT|ENOSPC|No space left|Permission denied/i;
const MAX_RUNTIME_MS = 48 * 60 * 60 * 1000;

function samePath(a: string, b: string): boolean {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** FFmpeg writes "N/A" until it has a timestamp, so take the first field that is a real number. */
function processedMicroseconds(fields: Map<string, string>): number {
  // Despite its name, out_time_ms is in microseconds too.
  for (const key of ["out_time_us", "out_time_ms"]) {
    const value = Number(fields.get(key) || NaN);
    if (Number.isFinite(value)) return value;
  }
  const clock = /^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(fields.get("out_time") ?? "");
  return clock ? (Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3])) * 1e6 : 0;
}

export function parseProgressBlock(fields: Map<string, string>, duration: number, elapsedSeconds: number): ConvertProgress {
  const processedSeconds = Math.max(0, processedMicroseconds(fields) / 1e6);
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

  private readonly probes: MediaProbeService;
  private hardwareEncoder: Promise<HardwareEncoder | undefined> | undefined;

  constructor(private readonly paths: { ffmpegPath: string; ffprobePath: string; probes?: MediaProbeService }) {
    this.probes = paths.probes ?? new MediaProbeService(paths.ffprobePath);
  }

  /** Encodes one blank frame with each encoder: being listed by FFmpeg does not mean the hardware is there. */
  detectHardwareEncoder(): Promise<HardwareEncoder | undefined> {
    this.hardwareEncoder ??= (async () => {
      for (const encoder of HARDWARE_ENCODERS) {
        try {
          await runProcess(this.paths.ffmpegPath, ["-hide_banner", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=size=640x360:rate=25", "-frames:v", "1", "-pix_fmt", encoder === "h264_qsv" ? "nv12" : "yuv420p", "-c:v", encoder, "-f", "null", "-"], AbortSignal.timeout(15000), 15000);
          return encoder;
        } catch { /* not available on this PC */ }
      }
      return undefined;
    })();
    return this.hardwareEncoder;
  }

  get busy(): boolean { return this.controller !== undefined; }

  /** Stops the running conversion; its partial output is removed. */
  cancel(): void { this.controller?.abort(); }

  dispose(): void { this.cancel(); }

  /** Describes what converting would do (which tracks are copied or re-encoded, and why) without writing anything. */
  async preview(inputPath: string, format: ConvertFormatId, options: Partial<ConvertOptions>): Promise<ConvertSummary> {
    if (!inputPath?.trim()) throw new Error("Choose an input file.");
    const probe = await this.probes.probe(path.resolve(inputPath)) as ConvertProbe;
    const hasVideo = probe.streams.some(s => s.codec_type === "video" && !s.disposition?.attached_pic);
    return { ...describeConvertPlan(createConvertPlan(format, probe, options)), hasVideo };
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
      const probe = await this.probes.probe(input) as ConvertProbe;
      if (controller.signal.aborted) throw new ConversionCancelledError();
      const stages = convertStages(format, probe, options);
      const encodesH264 = stages.some(s => s.plan.video.some(t => t.codec === "libx264"));
      let hardware = options.hardware && encodesH264 ? await this.detectHardwareEncoder() : undefined;
      const done = await this.runStages(input, temp, stages, controller.signal, hardware, () => { hardware = undefined; }, onProgress);

      if (!(await fs.stat(temp)).size) throw new Error("FFmpeg produced an empty file.");
      try {
        await renameWithRetry(temp, output);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        throw new Error(`Could not save "${path.basename(output)}"${code === "EPERM" || code === "EBUSY" ? " because it is open in another program" : ""}. (${code ?? "unknown error"})`);
      }
      return {
        output,
        streamCopied: usesStreamCopy(done.plan),
        fellBack: done.fellBack === true,
        hardware: hardware !== undefined && done.plan.video.some(t => t.codec === "libx264"),
        warnings: done.warning ? [done.warning] : [],
      };
    } catch (error) {
      if (controller.signal.aborted) throw new ConversionCancelledError();
      throw error;
    } finally {
      await fs.unlink(temp).catch(() => {});
      this.controller = undefined;
    }
  }

  private async runStages(input: string, temp: string, stages: ConvertStage[], signal: AbortSignal, hardware: HardwareEncoder | undefined, onHardwareFailed: () => void, onProgress?: (progress: ConvertProgress) => void): Promise<ConvertStage> {
    let firstError: unknown;
    let encoder = hardware;
    for (const stage of stages) {
      const attempts = encoder && stage.plan.video.some(t => t.codec === "libx264") ? [encoder, undefined] : [undefined];
      for (const attempt of attempts) {
        try {
          await this.run(input, temp, stage, attempt, signal, onProgress);
          return stage;
        } catch (error) {
          firstError ??= error;
          await fs.unlink(temp).catch(() => {});
          if (signal.aborted || FATAL_ERROR.test(error instanceof Error ? error.message : String(error))) throw error;
          if (attempt) { encoder = undefined; onHardwareFailed(); }
        }
      }
    }
    throw firstError;
  }

  private async run(input: string, temp: string, { plan, clean }: { plan: ConvertPlan; clean?: boolean }, hardware: HardwareEncoder | undefined, signal: AbortSignal, onProgress?: (progress: ConvertProgress) => void): Promise<void> {
    const started = Date.now();
    let buffer = "";
    let fields = new Map<string, string>();
    await runProcess(this.paths.ffmpegPath, buildConvertArgs(input, temp, plan, { clean, hardware }), signal, MAX_RUNTIME_MS, chunk => {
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
