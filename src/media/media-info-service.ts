import * as fs from "node:fs/promises";
import type { MediaInfo } from "mediainfo.js";
import { describeMediaInfo, type MediaInfoReport, type MediaInfoTrack } from "./media-info";

/** Reads detailed track information with MediaInfo. It only reads the parts of a file it needs. */
export class MediaInfoService {
  private library: Promise<MediaInfo<"object">> | undefined;
  /** MediaInfo handles one file at a time. */
  private queue: Promise<unknown> = Promise.resolve();
  private last: { key: string; report: MediaInfoReport } | undefined;

  read(filePath: string): Promise<MediaInfoReport> {
    const result = this.queue.then(() => this.analyze(filePath));
    this.queue = result.catch(() => {});
    return result;
  }

  private async analyze(filePath: string): Promise<MediaInfoReport> {
    const file = await fs.open(filePath, "r");
    try {
      const { size, mtimeMs } = await file.stat();
      const key = JSON.stringify([filePath, size, mtimeMs]);
      if (this.last?.key === key) return this.last.report;
      // About 2.6 MB of WebAssembly, so it is loaded when the overlay is first opened.
      this.library ??= (require("mediainfo.js") as typeof import("mediainfo.js")).mediaInfoFactory({ format: "object", full: false });
      const library = await this.library.catch(error => { this.library = undefined; throw error; });
      const result = await library.analyzeData(size, async (length, offset) => {
        const buffer = new Uint8Array(length);
        const { bytesRead } = await file.read(buffer, 0, length, offset);
        return buffer.subarray(0, bytesRead);
      });
      const report = describeMediaInfo((result.media?.track ?? []) as unknown as MediaInfoTrack[]);
      this.last = { key, report };
      return report;
    } finally {
      await file.close();
    }
  }
}
