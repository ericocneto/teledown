import { contextBridge, ipcRenderer } from "electron";

import { DOWNLOAD_PROGRESS_EVENT } from "@shared/constants";
import type { TelegramDownloaderApi } from "@shared/types";

const api: TelegramDownloaderApi = {
  getBootstrap: () => ipcRenderer.invoke("app:get-bootstrap"),
  getCurrentJob: () => ipcRenderer.invoke("download:get-current"),
  listChannels: (query) => ipcRenderer.invoke("channels:list", query),
  onDownloadProgress: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: Parameters<typeof listener>[0]) => {
      listener(progress);
    };

    ipcRenderer.on(DOWNLOAD_PROGRESS_EVENT, handler);
    return () => {
      ipcRenderer.removeListener(DOWNLOAD_PROGRESS_EVENT, handler);
    };
  },
  pauseDownload: (jobId) => ipcRenderer.invoke("download:pause", jobId),
  pickDownloadDirectory: () => ipcRenderer.invoke("dialog:pick-download-directory"),
  resumeDownload: (jobId) => ipcRenderer.invoke("download:resume", jobId),
  saveTelegramApiCredentials: (input) =>
    ipcRenderer.invoke("settings:save-telegram-credentials", input),
  startChannelDownload: (request) => ipcRenderer.invoke("download:start", request),
  startTelegramLogin: (phoneNumber) => ipcRenderer.invoke("auth:start-login", phoneNumber),
  submitLoginCode: (code) => ipcRenderer.invoke("auth:submit-code", code),
  submitTwoFactorPassword: (password) => ipcRenderer.invoke("auth:submit-password", password),
  cancelDownload: (jobId) => ipcRenderer.invoke("download:cancel", jobId)
};

contextBridge.exposeInMainWorld("telegramDownloader", api);
