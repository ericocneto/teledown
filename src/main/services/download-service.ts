import { access, mkdir, rename, rm } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { join } from "node:path";
import { EventEmitter } from "node:events";

import type { DownloadManifestEntry, DownloadProgress, DownloadRequest } from "@shared/types";

import { AppStore, type StoredJobSnapshot } from "./app-store";
import { buildChannelSlug, describeVideoMessage } from "./download-utils";
import { ManifestStore } from "./manifest-store";
import { TelegramService } from "./telegram-service";

interface ActiveRuntime {
  cancelRequested: boolean;
  pauseRequested: boolean;
  request: DownloadRequest & { jobId: string };
  snapshot: DownloadProgress;
}

interface ScanResult {
  channelDirectory: string;
  manifestEntries: DownloadManifestEntry[];
  manifestStore: ManifestStore;
  messageMap: Map<number, unknown>;
  skippedVideos: number;
  totalBytes: number;
}

export class DownloadService {
  private readonly events = new EventEmitter();
  private currentSnapshot: StoredJobSnapshot | null = null;
  private runtime: ActiveRuntime | null = null;

  constructor(
    private readonly store: AppStore,
    private readonly telegramService: TelegramService,
    private readonly now = () => new Date().toISOString()
  ) {}

  async cancelDownload(jobId: string) {
    if (this.runtime?.request.jobId === jobId) {
      this.runtime.cancelRequested = true;
      return this.publish(
        this.runtime,
        {
          message: "Cancellation requested. The current file will finish before stopping.",
          status: "cancelling"
        },
        { persist: true }
      );
    }

    const persisted = await this.store.getCurrentJobSnapshot();
    if (!persisted || persisted.progress.jobId !== jobId) {
      return null;
    }

    const nextProgress: DownloadProgress = {
      ...persisted.progress,
      currentFile: undefined,
      message: "Download cancelled.",
      status: "cancelled",
      updatedAt: this.now()
    };

    this.currentSnapshot = { progress: nextProgress, request: persisted.request };
    await this.store.saveCurrentJob(this.currentSnapshot);
    this.events.emit("progress", nextProgress);
    return nextProgress;
  }

  async getCurrentJob() {
    if (this.runtime) {
      return this.runtime.snapshot;
    }

    if (this.currentSnapshot) {
      return this.currentSnapshot.progress;
    }

    this.currentSnapshot = await this.store.getCurrentJobSnapshot();
    return this.currentSnapshot?.progress ?? null;
  }

  async initialize() {
    const persisted = await this.store.getCurrentJobSnapshot();
    if (!persisted) {
      return null;
    }

    if (persisted.progress.status === "running" || persisted.progress.status === "cancelling") {
      const pausedProgress: DownloadProgress = {
        ...persisted.progress,
        currentFile: undefined,
        message: "The app was restarted. Resume the download to continue.",
        status: "paused",
        updatedAt: this.now()
      };

      this.currentSnapshot = {
        progress: pausedProgress,
        request: persisted.request
      };

      await this.store.saveCurrentJob(this.currentSnapshot);
      return pausedProgress;
    }

    this.currentSnapshot = persisted;
    return persisted.progress;
  }

  onProgress(listener: (progress: DownloadProgress) => void) {
    this.events.on("progress", listener);
    return () => {
      this.events.off("progress", listener);
    };
  }

  async pauseDownload(jobId: string) {
    if (this.runtime?.request.jobId === jobId) {
      this.runtime.pauseRequested = true;
      return this.publish(
        this.runtime,
        {
          message: "Pause requested. The current file will finish before pausing."
        },
        { persist: true }
      );
    }

    const persisted = await this.store.getCurrentJobSnapshot();
    return persisted?.progress.jobId === jobId ? persisted.progress : null;
  }

  async resumeDownload(jobId: string) {
    if (this.runtime?.request.jobId === jobId) {
      return this.runtime.snapshot;
    }

    const persisted = await this.store.getCurrentJobSnapshot();
    if (!persisted || persisted.progress.jobId !== jobId) {
      return null;
    }

    if (!["paused", "error", "cancelled"].includes(persisted.progress.status)) {
      return persisted.progress;
    }

    const runtime: ActiveRuntime = {
      cancelRequested: false,
      pauseRequested: false,
      request: {
        ...persisted.request,
        jobId: persisted.progress.jobId
      },
      snapshot: {
        ...persisted.progress,
        currentFile: undefined,
        message: "Resuming download...",
        status: "running",
        updatedAt: this.now()
      }
    };

    this.runtime = runtime;
    this.currentSnapshot = {
      progress: runtime.snapshot,
      request: runtime.request
    };

    await this.store.saveCurrentJob(this.currentSnapshot);
    this.events.emit("progress", runtime.snapshot);
    void this.run(runtime);
    return runtime.snapshot;
  }

  async startChannelDownload(request: DownloadRequest) {
    if (this.runtime && ["running", "cancelling"].includes(this.runtime.snapshot.status)) {
      throw new Error("A channel download is already in progress.");
    }

    const jobId = request.jobId ?? crypto.randomUUID();
    const runtime: ActiveRuntime = {
      cancelRequested: false,
      pauseRequested: false,
      request: {
        ...request,
        jobId
      },
      snapshot: {
        channelTitle: request.channel.title,
        completedVideos: 0,
        currentFile: undefined,
        destinationDir: request.destinationDir,
        downloadedBytes: 0,
        errors: [],
        failedVideos: 0,
        jobId,
        message: "Preparing download...",
        processedVideos: 0,
        skippedVideos: 0,
        status: "running",
        totalBytes: 0,
        totalVideos: 0,
        updatedAt: this.now()
      }
    };

    this.runtime = runtime;
    this.currentSnapshot = {
      progress: runtime.snapshot,
      request: runtime.request
    };

    await this.store.saveCurrentJob(this.currentSnapshot);
    this.events.emit("progress", runtime.snapshot);
    void this.run(runtime);
    return runtime.snapshot;
  }

  private async finalize(runtime: ActiveRuntime, patch: Partial<DownloadProgress>) {
    const finalProgress = await this.publish(
      runtime,
      {
        currentFile: undefined,
        ...patch
      },
      { persist: true }
    );

    this.runtime = null;
    this.currentSnapshot = {
      progress: finalProgress,
      request: runtime.request
    };
    return finalProgress;
  }

  private async handleStop(runtime: ActiveRuntime, manifestEntries: DownloadManifestEntry[], totalBytes: number) {
    if (runtime.cancelRequested) {
      return this.finalize(runtime, {
        completedVideos: countByStatus(manifestEntries, "completed"),
        downloadedBytes: sumCompletedBytes(manifestEntries),
        failedVideos: countByStatus(manifestEntries, "failed"),
        message: "Download cancelled.",
        processedVideos: countProcessedEntries(manifestEntries),
        status: "cancelled",
        totalBytes,
        totalVideos: manifestEntries.length
      });
    }

    if (runtime.pauseRequested) {
      return this.finalize(runtime, {
        completedVideos: countByStatus(manifestEntries, "completed"),
        downloadedBytes: sumCompletedBytes(manifestEntries),
        failedVideos: countByStatus(manifestEntries, "failed"),
        message: "Download paused. Resume to continue.",
        processedVideos: countProcessedEntries(manifestEntries),
        status: "paused",
        totalBytes,
        totalVideos: manifestEntries.length
      });
    }

    return null;
  }

  private async persistCurrentSnapshot(snapshot: StoredJobSnapshot | null) {
    this.currentSnapshot = snapshot;
    await this.store.saveCurrentJob(snapshot);
  }

  private async processEntry(
    runtime: ActiveRuntime,
    channelDirectory: string,
    entry: DownloadManifestEntry,
    manifestEntries: DownloadManifestEntry[],
    manifestStore: ManifestStore,
    message: unknown,
    skippedVideos: number,
    totalBytes: number
  ) {
    const finalPath = join(channelDirectory, entry.fileName);
    const partialPath = `${finalPath}.part`;
    const maxAttempts = 3;

    entry.error = undefined;
    entry.status = "downloading";
    entry.updatedAt = this.now();
    await manifestStore.save(manifestEntries);

    await this.publish(
      runtime,
      {
        completedVideos: countByStatus(manifestEntries, "completed"),
        currentFile: entry.fileName,
        downloadedBytes: sumCompletedBytes(manifestEntries),
        failedVideos: countByStatus(manifestEntries, "failed"),
        message: `Downloading ${entry.fileName}...`,
        processedVideos: countProcessedEntries(manifestEntries),
        skippedVideos,
        totalBytes,
        totalVideos: manifestEntries.length
      },
      { persist: true }
    );

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        await rm(partialPath, { force: true });
        const baseCompletedBytes = sumCompletedBytes(manifestEntries);

        await this.telegramService.downloadMessageVideo(message, partialPath, (downloaded) => {
          void this.publish(
            runtime,
            {
              completedVideos: countByStatus(manifestEntries, "completed"),
              currentFile: entry.fileName,
              downloadedBytes: baseCompletedBytes + downloaded,
              failedVideos: countByStatus(manifestEntries, "failed"),
              message: `Downloading ${entry.fileName}...`,
              processedVideos: countProcessedEntries(manifestEntries),
              skippedVideos,
              totalBytes,
              totalVideos: manifestEntries.length
            },
            { persist: false }
          );
        });

        await rename(partialPath, finalPath);
        entry.completedAt = this.now();
        entry.error = undefined;
        entry.status = "completed";
        entry.updatedAt = this.now();
        await manifestStore.save(manifestEntries);

        await this.publish(
          runtime,
          {
            completedVideos: countByStatus(manifestEntries, "completed"),
            currentFile: entry.fileName,
            downloadedBytes: sumCompletedBytes(manifestEntries),
            failedVideos: countByStatus(manifestEntries, "failed"),
            message: `Saved ${entry.fileName}.`,
            processedVideos: countProcessedEntries(manifestEntries),
            skippedVideos,
            totalBytes,
            totalVideos: manifestEntries.length
          },
          { persist: true }
        );

        return;
      } catch (error) {
        await rm(partialPath, { force: true });
        const errorMessage = getErrorMessage(error);

        if (attempt < maxAttempts && !runtime.cancelRequested && !runtime.pauseRequested) {
          await this.publish(
            runtime,
            {
              currentFile: entry.fileName,
              message: `Retrying ${entry.fileName} (${attempt + 1}/${maxAttempts})...`
            },
            { persist: false }
          );
          continue;
        }

        entry.completedAt = undefined;
        entry.error = errorMessage;
        entry.status = runtime.cancelRequested ? "cancelled" : "failed";
        entry.updatedAt = this.now();
        await manifestStore.save(manifestEntries);

        await this.publish(
          runtime,
          {
            completedVideos: countByStatus(manifestEntries, "completed"),
            currentFile: entry.fileName,
            downloadedBytes: sumCompletedBytes(manifestEntries),
            errors: appendError(runtime.snapshot.errors, `${entry.fileName}: ${errorMessage}`),
            failedVideos: countByStatus(manifestEntries, "failed"),
            message: runtime.cancelRequested
              ? "Cancellation requested."
              : `Failed to download ${entry.fileName}.`,
            processedVideos: countProcessedEntries(manifestEntries),
            skippedVideos,
            totalBytes,
            totalVideos: manifestEntries.length
          },
          { persist: true }
        );

        return;
      }
    }
  }

  private async publish(
    runtime: ActiveRuntime,
    patch: Partial<DownloadProgress>,
    options: { persist: boolean }
  ) {
    runtime.snapshot = {
      ...runtime.snapshot,
      ...patch,
      updatedAt: this.now()
    };

    const nextSnapshot = {
      progress: runtime.snapshot,
      request: runtime.request
    };

    this.currentSnapshot = nextSnapshot;
    if (options.persist) {
      await this.persistCurrentSnapshot(nextSnapshot);
    }

    this.events.emit("progress", runtime.snapshot);
    return runtime.snapshot;
  }

  private async run(runtime: ActiveRuntime) {
    try {
      const scan = await this.scanChannel(runtime);
      const stopAfterScan = await this.handleStop(runtime, scan.manifestEntries, scan.totalBytes);
      if (stopAfterScan) {
        return;
      }

      for (const entry of scan.manifestEntries) {
        if (entry.status === "completed") {
          continue;
        }

        const stopSignal = await this.handleStop(runtime, scan.manifestEntries, scan.totalBytes);
        if (stopSignal) {
          return;
        }

        const message = scan.messageMap.get(entry.messageId);
        if (!message) {
          entry.completedAt = undefined;
          entry.error = "The message could not be resolved during this session.";
          entry.status = "failed";
          entry.updatedAt = this.now();
          await scan.manifestStore.save(scan.manifestEntries);
          await this.publish(
            runtime,
            {
              completedVideos: countByStatus(scan.manifestEntries, "completed"),
              downloadedBytes: sumCompletedBytes(scan.manifestEntries),
              errors: appendError(
                runtime.snapshot.errors,
                `${entry.fileName}: The Telegram message is unavailable.`
              ),
              failedVideos: countByStatus(scan.manifestEntries, "failed"),
              message: `Skipping ${entry.fileName} because the Telegram message is unavailable.`,
              processedVideos: countProcessedEntries(scan.manifestEntries),
              skippedVideos: scan.skippedVideos,
              totalBytes: scan.totalBytes,
              totalVideos: scan.manifestEntries.length
            },
            { persist: true }
          );
          continue;
        }

        await this.processEntry(
          runtime,
          scan.channelDirectory,
          entry,
          scan.manifestEntries,
          scan.manifestStore,
          message,
          scan.skippedVideos,
          scan.totalBytes
        );
      }

      const stopAfterProcessing = await this.handleStop(runtime, scan.manifestEntries, scan.totalBytes);
      if (stopAfterProcessing) {
        return;
      }

      await this.finalize(runtime, {
        completedVideos: countByStatus(scan.manifestEntries, "completed"),
        downloadedBytes: sumCompletedBytes(scan.manifestEntries),
        failedVideos: countByStatus(scan.manifestEntries, "failed"),
        message: "Download complete.",
        processedVideos: countProcessedEntries(scan.manifestEntries),
        skippedVideos: scan.skippedVideos,
        status: countByStatus(scan.manifestEntries, "failed") > 0 ? "error" : "completed",
        totalBytes: scan.totalBytes,
        totalVideos: scan.manifestEntries.length
      });
    } catch (error) {
      await this.finalize(runtime, {
        errors: appendError(runtime.snapshot.errors, getErrorMessage(error)),
        message: getErrorMessage(error),
        status: "error"
      });
    }
  }

  private async scanChannel(runtime: ActiveRuntime): Promise<ScanResult> {
    const channelDirectory = join(
      runtime.request.destinationDir,
      buildChannelSlug(runtime.request.channel)
    );
    await mkdir(channelDirectory, { recursive: true });

    const manifestStore = new ManifestStore(channelDirectory);
    const previousEntries = await manifestStore.load();
    const previousByMessageId = new Map(previousEntries.map((entry) => [entry.messageId, entry]));
    const nextEntries = new Map<number, DownloadManifestEntry>();
    const messageMap = new Map<number, unknown>();

    let skippedVideos = 0;
    let totalBytes = 0;

    await this.publish(
      runtime,
      {
        message: `Scanning ${runtime.request.channel.title} for videos...`,
        status: "running"
      },
      { persist: true }
    );

    for await (const message of this.telegramService.iterChannelMessages(runtime.request.channel)) {
      const descriptor = describeVideoMessage(message);
      if (!descriptor) {
        continue;
      }

      const previous = previousByMessageId.get(descriptor.messageId);
      const fileName = previous?.fileName ?? descriptor.fileName;
      const filePath = join(channelDirectory, fileName);
      const existsOnDisk = await fileExists(filePath);
      const status = existsOnDisk ? "completed" : "pending";

      if (existsOnDisk) {
        skippedVideos += 1;
      }

      nextEntries.set(descriptor.messageId, {
        completedAt: existsOnDisk ? previous?.completedAt ?? this.now() : undefined,
        error: undefined,
        fileName,
        messageId: descriptor.messageId,
        mimeType: descriptor.mimeType,
        size: descriptor.size,
        status,
        updatedAt: this.now()
      });
      messageMap.set(descriptor.messageId, message);
      totalBytes += descriptor.size ?? 0;

      await this.publish(
        runtime,
        {
          completedVideos: countByStatus([...nextEntries.values()], "completed"),
          downloadedBytes: sumCompletedBytes([...nextEntries.values()]),
          failedVideos: countByStatus([...nextEntries.values()], "failed"),
          message: `Scanning ${runtime.request.channel.title} for videos...`,
          processedVideos: countProcessedEntries([...nextEntries.values()]),
          skippedVideos,
          totalBytes,
          totalVideos: nextEntries.size
        },
        { persist: false }
      );
    }

    const manifestEntries = [...nextEntries.values()].sort((left, right) => left.messageId - right.messageId);
    await manifestStore.save(manifestEntries);

    await this.publish(
      runtime,
      {
        completedVideos: countByStatus(manifestEntries, "completed"),
        downloadedBytes: sumCompletedBytes(manifestEntries),
        failedVideos: countByStatus(manifestEntries, "failed"),
        message:
          manifestEntries.length === 0
            ? "No videos were found in the selected channel."
            : `Found ${manifestEntries.length} video${manifestEntries.length === 1 ? "" : "s"}.`,
        processedVideos: countProcessedEntries(manifestEntries),
        skippedVideos,
        totalBytes,
        totalVideos: manifestEntries.length
      },
      { persist: true }
    );

    return {
      channelDirectory,
      manifestEntries,
      manifestStore,
      messageMap,
      skippedVideos,
      totalBytes
    };
  }
}

function appendError(existing: string[], next: string) {
  return [...existing, next].slice(-10);
}

function countByStatus(entries: DownloadManifestEntry[], status: DownloadManifestEntry["status"]) {
  return entries.filter((entry) => entry.status === status).length;
}

function countProcessedEntries(entries: DownloadManifestEntry[]) {
  return countByStatus(entries, "completed") + countByStatus(entries, "failed");
}

async function fileExists(filePath: string) {
  try {
    await access(filePath, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function getErrorMessage(error: unknown) {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

function sumCompletedBytes(entries: DownloadManifestEntry[]) {
  return entries
    .filter((entry) => entry.status === "completed")
    .reduce((total, entry) => total + (entry.size ?? 0), 0);
}
