import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

import type {
  AppSettings,
  DownloadProgress,
  DownloadRequest,
  TelegramApiCredentials
} from "@shared/types";

const require = createRequire(import.meta.url);

interface EncryptionProvider {
  decryptString(value: Buffer): string;
  encryptString(value: string): Buffer;
  isEncryptionAvailable(): boolean;
}

interface PersistedSettings {
  apiId?: number;
  downloadDirectory?: string;
}

interface PersistedSecrets {
  encrypted: boolean;
  payload: string;
}

interface SecretState {
  apiHash?: string;
  stringSession?: string;
}

export interface StoredJobSnapshot {
  progress: DownloadProgress;
  request: DownloadRequest;
}

class DefaultEncryptionProvider implements EncryptionProvider {
  private getSafeStorage() {
    if (!process.versions.electron) {
      return null;
    }

    try {
      const electron = require("electron") as typeof import("electron");
      return electron.safeStorage;
    } catch {
      return null;
    }
  }

  decryptString(value: Buffer) {
    const safeStorage = this.getSafeStorage();
    return safeStorage ? safeStorage.decryptString(value) : value.toString("utf8");
  }

  encryptString(value: string) {
    const safeStorage = this.getSafeStorage();
    return safeStorage ? safeStorage.encryptString(value) : Buffer.from(value, "utf8");
  }

  isEncryptionAvailable() {
    return this.getSafeStorage()?.isEncryptionAvailable() ?? false;
  }
}

export class AppStore {
  private readonly currentJobPath: string;
  private readonly secretsPath: string;
  private readonly settingsPath: string;

  constructor(
    private readonly baseDir: string,
    private readonly encryption: EncryptionProvider = new DefaultEncryptionProvider()
  ) {
    this.currentJobPath = join(this.baseDir, "current-job.json");
    this.secretsPath = join(this.baseDir, "secrets.json");
    this.settingsPath = join(this.baseDir, "settings.json");
  }

  async init() {
    await mkdir(this.baseDir, { recursive: true });
  }

  async clearCurrentJob() {
    await rm(this.currentJobPath, { force: true });
  }

  async clearSession() {
    const secrets = await this.readSecretState();
    delete secrets.stringSession;
    await this.writeSecretState(secrets);
  }

  async getCredentials(): Promise<TelegramApiCredentials | null> {
    const settings = await this.readSettingsState();
    const secrets = await this.readSecretState();

    if (!settings.apiId || !secrets.apiHash) {
      return null;
    }

    return {
      apiHash: secrets.apiHash,
      apiId: settings.apiId
    };
  }

  async getCurrentJobSnapshot(): Promise<StoredJobSnapshot | null> {
    return this.readJson<StoredJobSnapshot | null>(this.currentJobPath, null);
  }

  async getSession() {
    return (await this.readSecretState()).stringSession ?? null;
  }

  async getSettings(): Promise<AppSettings> {
    const persistedSettings = await this.readSettingsState();
    const secureStorageAvailable = this.encryption.isEncryptionAvailable();

    return {
      apiId: persistedSettings.apiId,
      downloadDirectory: persistedSettings.downloadDirectory,
      secureStorageAvailable,
      securityWarning: secureStorageAvailable
        ? undefined
        : "Safe storage is unavailable on this machine. Telegram secrets will be saved locally without encryption.",
      usingSecureStorage: secureStorageAvailable
    };
  }

  async saveCredentials(credentials: TelegramApiCredentials) {
    const settings = await this.readSettingsState();
    settings.apiId = credentials.apiId;
    await this.writeJson(this.settingsPath, settings);

    const secrets = await this.readSecretState();
    secrets.apiHash = credentials.apiHash;
    delete secrets.stringSession;
    await this.writeSecretState(secrets);
  }

  async saveCurrentJob(snapshot: StoredJobSnapshot | null) {
    if (!snapshot) {
      await this.clearCurrentJob();
      return;
    }

    await this.writeJson(this.currentJobPath, snapshot);
  }

  async saveDownloadDirectory(downloadDirectory: string) {
    const settings = await this.readSettingsState();
    settings.downloadDirectory = downloadDirectory;
    await this.writeJson(this.settingsPath, settings);
  }

  async saveSession(stringSession: string) {
    const secrets = await this.readSecretState();
    secrets.stringSession = stringSession;
    await this.writeSecretState(secrets);
  }

  private async readJson<T>(filePath: string, fallback: T): Promise<T> {
    try {
      const raw = await readFile(filePath, "utf8");
      return JSON.parse(raw) as T;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return fallback;
      }

      throw error;
    }
  }

  private async readSecretState(): Promise<SecretState> {
    const persisted = await this.readJson<PersistedSecrets | null>(this.secretsPath, null);
    if (!persisted) {
      return {};
    }

    const payload = Buffer.from(persisted.payload, "base64");
    const text = persisted.encrypted
      ? this.encryption.decryptString(payload)
      : payload.toString("utf8");

    return JSON.parse(text) as SecretState;
  }

  private readSettingsState() {
    return this.readJson<PersistedSettings>(this.settingsPath, {});
  }

  private async writeJson(filePath: string, value: unknown) {
    await mkdir(this.baseDir, { recursive: true });
    await writeFile(filePath, JSON.stringify(value, null, 2), "utf8");
  }

  private async writeSecretState(state: SecretState) {
    const serialized = JSON.stringify(state);
    const encrypted = this.encryption.isEncryptionAvailable();
    const payload = encrypted
      ? this.encryption.encryptString(serialized)
      : Buffer.from(serialized, "utf8");

    await this.writeJson(this.secretsPath, {
      encrypted,
      payload: payload.toString("base64")
    } satisfies PersistedSecrets);
  }
}
