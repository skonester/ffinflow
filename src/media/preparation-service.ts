import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { renameWithRetry } from "./files";
import { buildPreparationArgs, createPreparationPlan, MediaProbe, MediaStream, PreparationPlan, PreparationStage, preparationStages } from "./preparation-plan";
import { MediaProbeService, runProcess } from "./probe-service";

export { parseProbe, runProcess } from "./probe-service";

export type PreparationEvent = { type: "status"; message: string } | { type: "progress"; percent: number };
export interface PreparationOptions {
  ffmpegPath: string;
  ffprobePath: string;
  onEvent?: (event: PreparationEvent, sourcePath: string) => void;
  /** Told when a planned attempt failed and a more tolerant one is tried. */
  onRetry?: (message: string) => void;
  timeoutMs?: number;
  probes?: MediaProbeService;
  /** Used when the folder of the original cannot be written to. */
  cacheDir?: string;
  cacheLimitBytes?: number;
}

interface Manifest { sourceKey: string; stage: number; size: number; mtimeMs: number }
interface Reservation { output: string; reused: boolean }

const DEFAULT_CACHE_LIMIT = 20 * 1024 ** 3;
const READ_ONLY_CODES = new Set(["EROFS", "EACCES", "EPERM"]);
// Another attempt cannot fix these.
const FATAL_ERROR = /cancelled|timed out|ENOENT|ENOSPC|No space left|Permission denied/i;
const NORMALIZED_CHANNELS = new Set([1, 2, 3, 4, 5, 6, 8]);

export function outputMatchesPlan(probe: MediaProbe, plan: PreparationPlan): boolean {
  const video = probe.streams.filter(s => s.codec_type === "video" && !s.disposition?.attached_pic);
  const audio = probe.streams.filter(s => s.codec_type === "audio");
  const matches = (actual: MediaStream | undefined, expected: MediaStream, codec: string) => actual?.codec_name === (codec === "copy" ? expected.codec_name : codec === "libx264" ? "h264" : codec);
  // AAC has no 7-channel (6.1) layout, so the encoder may change that count on purpose.
  const channelsMatch = (actual: MediaStream | undefined, expected: MediaStream, codec: string) =>
    !expected.channels || actual?.channels === expected.channels || (codec === "aac" && !NORMALIZED_CHANNELS.has(expected.channels) && !!actual?.channels);
  return video.length === plan.video.length && audio.length === plan.audio.length &&
    plan.video.every((s, i) => matches(video[i], s.stream, s.codec) && (s.codec !== "copy" || (video[i]?.width === s.stream.width && video[i]?.height === s.stream.height))) &&
    plan.audio.every((s, i) => matches(audio[i], s.stream, s.codec) && channelsMatch(audio[i], s.stream, s.codec));
}

export class MediaPreparationService {
  private readonly jobs = new Map<string, { promise: Promise<string>; controller: AbortController; filePath: string }>();
  private readonly reserved = new Set<string>();
  private readonly controller = new AbortController();
  private readonly probes: MediaProbeService;

  constructor(private readonly options: PreparationOptions) {
    this.probes = options.probes ?? new MediaProbeService(options.ffprobePath);
  }

  dispose(): void { this.controller.abort(); }

  /** Stops running work, except for one file when `keep` is given (the file the user just switched to). */
  cancel(keep?: string): void {
    const kept = keep === undefined ? undefined : path.resolve(keep);
    for (const job of this.jobs.values()) if (job.filePath !== kept) job.controller.abort();
  }

  /**
   * @param repack the player could not open the container, so repack the tracks.
   * @param force the player could not decode the file, so re-encode the video whatever its codec is.
   */
  prepare(input: string, { force = false, repack = false } = {}): Promise<string> {
    if (typeof input !== "string" || !input.trim()) return Promise.reject(new Error("A media file path is required."));
    if (this.controller.signal.aborted) return Promise.reject(new Error("Media preparation is shutting down."));
    const filePath = path.resolve(input.startsWith("file:") ? fileURLToPath(input) : input);
    const id = `${force ? "force" : repack ? "repack" : "normal"}:${filePath}`;
    const existing = this.jobs.get(id);
    if (existing && !existing.controller.signal.aborted) return existing.promise;
    const controller = new AbortController();
    const promise = this.prepareFile(filePath, { forceVideo: force, repack }, AbortSignal.any([this.controller.signal, controller.signal]))
      .finally(() => { if (this.jobs.get(id)?.controller === controller) this.jobs.delete(id); });
    this.jobs.set(id, { promise, controller, filePath });
    return promise;
  }

  private async isReusable(output: string, sourceKeys: string[], stages: PreparationStage[]): Promise<boolean> {
    try {
      const cached = await fs.stat(output);
      const manifest = JSON.parse(await fs.readFile(`${output}.ffinflow.json`, "utf8")) as Partial<Manifest> | null;
      if (!cached.size || !manifest || typeof manifest !== "object" || !sourceKeys.includes(manifest.sourceKey ?? "") ||
          manifest.size !== cached.size || manifest.mtimeMs !== cached.mtimeMs) return false;
      const stage = stages[manifest.stage ?? 0];
      return !!stage && outputMatchesPlan(await this.probes.probe(output), stage.plan);
    } catch { return false; /* Existing, modified, or unrelated files are preserved. */ }
  }

  /** An empty file without a sidecar that no job here owns was left behind by a crash. */
  private async removeAbandoned(output: string): Promise<boolean> {
    if (this.reserved.has(output)) return false;
    const file = await fs.lstat(output).catch(() => undefined);
    if (!file?.isFile() || file.size !== 0 || Date.now() - file.mtimeMs < 60 * 60 * 1000) return false;
    return fs.unlink(output).then(() => true, () => false);
  }

  private async reserveIn(directory: string, stem: string, sourceKeys: string[], stages: PreparationStage[]): Promise<Reservation> {
    for (let number = 1; ; number++) {
      const output = path.join(directory, `${stem}_FIXED${number === 1 ? "" : ` (${number})`}.mp4`);
      if (await this.isReusable(output, sourceKeys, stages)) return { output, reused: true };
      try { await fs.lstat(`${output}.ffinflow.json`); continue; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          // Reserve the final name exclusively so concurrent jobs cannot overwrite each other.
          await (await fs.open(output, "wx")).close();
          this.reserved.add(output);
          return { output, reused: false };
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          if (!await this.removeAbandoned(output)) break;
        }
      }
    }
  }

  private async reserveOutput(filePath: string, sourceKeys: string[], stages: PreparationStage[]): Promise<Reservation> {
    const directory = path.dirname(filePath);
    const stem = path.basename(filePath, path.extname(filePath));
    try {
      return await this.reserveIn(directory, stem, sourceKeys, stages);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "unknown error";
      if (this.options.cacheDir && READ_ONLY_CODES.has(code)) {
        await fs.mkdir(this.options.cacheDir, { recursive: true });
        return this.reserveIn(this.options.cacheDir, `${stem.slice(0, 80)}-${sourceKeys[0]!.slice(0, 12)}`, sourceKeys, stages);
      }
      throw new Error(`Cannot save the converted media beside the original in "${directory}". Make sure that folder is writable. (${code})`);
    }
  }

  /** Keeps the fallback folder below its limit by removing the copies that were used longest ago. */
  private async pruneCache(keep: string): Promise<void> {
    const { cacheDir } = this.options;
    if (!cacheDir || path.dirname(keep) !== path.resolve(cacheDir)) return;
    const entries = (await Promise.all((await fs.readdir(cacheDir)).filter(name => name.endsWith(".mp4")).map(async name => {
      const file = path.join(cacheDir, name);
      const [media, manifest] = await Promise.all([fs.stat(file).catch(() => undefined), fs.stat(`${file}.ffinflow.json`).catch(() => undefined)]);
      return media && manifest ? { file, size: media.size, used: manifest.mtimeMs } : undefined;
    }))).filter(entry => entry !== undefined).sort((a, b) => b.used - a.used);
    let total = 0;
    for (const { file, size } of entries) {
      total += size;
      if (total <= (this.options.cacheLimitBytes ?? DEFAULT_CACHE_LIMIT) || file === keep) continue;
      // A copy that is playing stays locked on Windows; it is retried next time.
      await fs.unlink(file).then(() => fs.unlink(`${file}.ffinflow.json`)).catch(() => {});
    }
  }

  private async prepareFile(filePath: string, mode: { forceVideo: boolean; repack: boolean }, signal: AbortSignal): Promise<string> {
    const emit = (event: PreparationEvent) => { if (!signal.aborted) this.options.onEvent?.(event, filePath); };
    emit({ type: "status", message: "Probing media file..." });
    const source = await fs.stat(filePath);
    if (!source.isFile() || !source.size) throw new Error("The media file is empty or is not a regular file.");
    const probe = await this.probes.probe(filePath);
    if (signal.aborted) throw new Error("Media preparation cancelled.");
    const plan = createPreparationPlan(filePath, probe, mode);
    if (plan.kind === "direct") return pathToFileURL(filePath).href;

    // Validate reusable outputs against their source, policy, and generated file metadata.
    const stages = preparationStages(plan);
    const policy = [...plan.video, ...plan.audio].map(t => [t.stream.index, t.codec]);
    const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
    const key = hash([2, filePath, source.size, source.mtimeMs, plan.kind, policy]);
    // Copies made by 1.5.8 and earlier stay valid.
    const legacyKey = hash([1, filePath, source.size, source.mtimeMs, this.options.ffmpegPath, plan]);
    const { output, reused } = await this.reserveOutput(filePath, [key, legacyKey], stages);
    if (reused) {
      const now = new Date();
      if (this.options.cacheDir && path.dirname(output) === path.resolve(this.options.cacheDir)) await fs.utimes(`${output}.ffinflow.json`, now, now).catch(() => {});
      return pathToFileURL(output).href;
    }

    const temp = path.join(path.dirname(output), `.ffinflow-${randomUUID()}.tmp`);
    const manifestPath = `${output}.ffinflow.json`;
    const manifestTemp = `${temp}.json`;
    let published = false;
    try {
      const stage = await this.runStages(filePath, temp, stages, Number(probe.format?.duration), signal, emit);
      const latest = await fs.stat(filePath);
      if (latest.size !== source.size || latest.mtimeMs !== source.mtimeMs) throw new Error("The source file changed during preparation. Please reopen it.");
      if ((await fs.stat(output)).size !== 0) throw new Error("The output file changed during preparation. Please reopen the original file.");
      await renameWithRetry(temp, output);
      published = true;
      const generated = await fs.stat(output);
      const manifest: Manifest = { sourceKey: key, stage, size: generated.size, mtimeMs: generated.mtimeMs };
      await fs.writeFile(manifestTemp, JSON.stringify(manifest));
      await renameWithRetry(manifestTemp, manifestPath);
      await this.pruneCache(output).catch(() => {});
      emit({ type: "progress", percent: 100 });
      return pathToFileURL(output).href;
    } finally {
      this.reserved.delete(output);
      await fs.unlink(temp).catch(() => {});
      await fs.unlink(manifestTemp).catch(() => {});
      if (!published) {
        try { if ((await fs.stat(output)).size === 0) await fs.unlink(output); } catch { /* Preserve nonempty files and ignore an already removed reservation. */ }
      }
    }
  }

  /** Runs the attempts until one gives a valid file. Returns the index of the one that did. */
  private async runStages(filePath: string, temp: string, stages: PreparationStage[], duration: number, signal: AbortSignal, emit: (event: PreparationEvent) => void): Promise<number> {
    const messages = { direct: "", audio: "Optimizing audio format for player...", remux: "Remuxing media for player...", convert: "Converting media format..." };
    let firstError: unknown;
    for (const [index, stage] of stages.entries()) {
      emit({ type: "status", message: messages[stage.plan.kind] });
      let progressText = "";
      try {
        await runProcess(this.options.ffmpegPath, buildPreparationArgs(filePath, temp, stage.plan, stage), signal, this.options.timeoutMs ?? 6 * 60 * 60 * 1000, chunk => {
          progressText += chunk;
          const lines = progressText.split(/\r?\n/);
          progressText = lines.pop() ?? "";
          for (const line of lines) {
            if (line.startsWith("out_time_us=") && duration > 0) {
              const percent = Number(line.slice(12)) / (duration * 10000);
              if (Number.isFinite(percent)) emit({ type: "progress", percent: Math.max(0, Math.min(99, Math.floor(percent))) });
            }
          }
        });
        if (!(await fs.stat(temp)).size || !outputMatchesPlan(await this.probes.probe(temp), stage.plan)) throw new Error("Prepared media did not retain the expected streams, codecs, dimensions, or channels.");
        return index;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        firstError ??= error;
        if (signal.aborted) throw new Error("Media preparation cancelled.");
        if (FATAL_ERROR.test(message)) throw error;
        this.options.onRetry?.(`Preparation attempt "${stage.name}" failed: ${message}`);
        await fs.unlink(temp).catch(() => {});
      }
    }
    throw firstError;
  }
}
