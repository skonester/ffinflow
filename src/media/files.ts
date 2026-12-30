import * as fs from "node:fs/promises";

/** Antivirus and search indexers briefly lock new files on Windows, so a failed rename is retried. */
export async function renameWithRetry(from: string, to: string, attempts = 5): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fs.rename(from, to);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (attempt >= attempts || !["EPERM", "EBUSY", "EACCES"].includes(code)) throw error;
      await new Promise(resolve => setTimeout(resolve, attempt * 120));
    }
  }
}
