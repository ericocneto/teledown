export interface TelegramApiCredentials {
  apiId: number;
  apiHash: string;
}

export type AuthStep =
  | "missing-credentials"
  | "awaiting-phone"
  | "awaiting-code"
  | "awaiting-password"
  | "authenticated"
  | "error";

export interface AuthState {
  step: AuthStep;
  phoneNumber?: string;
  error?: string;
  hasCredentials: boolean;
  hasSession: boolean;
}

export interface ChannelSummary {
  id: string;
  accessHash: string;
  title: string;
  username?: string;
}

export interface DownloadRequest {
  jobId?: string;
  channel: ChannelSummary;
  destinationDir: string;
}

export type DownloadEntryStatus =
  | "pending"
  | "downloading"
  | "completed"
  | "failed"
  | "cancelled";

export interface DownloadManifestEntry {
  messageId: number;
  fileName: string;
  status: DownloadEntryStatus;
  size?: number;
  mimeType?: string;
  error?: string;
  updatedAt: string;
  completedAt?: string;
}

export type DownloadJobStatus =
  | "idle"
  | "running"
  | "paused"
  | "cancelling"
  | "cancelled"
  | "completed"
  | "error";

export interface DownloadProgress {
  jobId: string;
  status: DownloadJobStatus;
  channelTitle: string;
  destinationDir: string;
  currentFile?: string;
  totalVideos: number;
  processedVideos: number;
  completedVideos: number;
  skippedVideos: number;
  failedVideos: number;
  downloadedBytes: number;
  totalBytes: number;
  message?: string;
  errors: string[];
  updatedAt: string;
}

export interface AppSettings {
  apiId?: number;
  downloadDirectory?: string;
  secureStorageAvailable: boolean;
  usingSecureStorage: boolean;
  securityWarning?: string;
}

export interface BootstrapState {
  settings: AppSettings;
  authState: AuthState;
  currentJob: DownloadProgress | null;
}

export interface TelegramDownloaderApi {
  getBootstrap(): Promise<BootstrapState>;
  saveTelegramApiCredentials(input: TelegramApiCredentials): Promise<BootstrapState>;
  startTelegramLogin(phoneNumber: string): Promise<AuthState>;
  submitLoginCode(code: string): Promise<AuthState>;
  submitTwoFactorPassword(password: string): Promise<AuthState>;
  listChannels(query?: string): Promise<ChannelSummary[]>;
  pickDownloadDirectory(): Promise<string | null>;
  startChannelDownload(request: DownloadRequest): Promise<DownloadProgress>;
  pauseDownload(jobId: string): Promise<DownloadProgress | null>;
  resumeDownload(jobId: string): Promise<DownloadProgress | null>;
  cancelDownload(jobId: string): Promise<DownloadProgress | null>;
  getCurrentJob(): Promise<DownloadProgress | null>;
  onDownloadProgress(listener: (progress: DownloadProgress) => void): () => void;
}
