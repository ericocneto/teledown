import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { DownloadManifestEntry } from "@shared/types";

export const MANIFEST_FILE_NAME = ".teledown-manifest.json";

export class ManifestStore {
  private readonly manifestPath: string;

  constructor(private readonly channelDirectory: string) {
    this.manifestPath = join(this.channelDirectory, MANIFEST_FILE_NAME);
  }

  getPath() {
    return this.manifestPath;
  }

  async load(): Promise<DownloadManifestEntry[]> {
    try {
      const raw = await readFile(this.manifestPath, "utf8");
      return JSON.parse(raw) as DownloadManifestEntry[];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return [];
      }

      throw error;
    }
  }

  async save(entries: DownloadManifestEntry[]) {
    await mkdir(this.channelDirectory, { recursive: true });
    const sorted = [...entries].sort((left, right) => left.messageId - right.messageId);
    await writeFile(this.manifestPath, JSON.stringify(sorted, null, 2), "utf8");
  }
}
