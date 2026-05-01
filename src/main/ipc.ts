import { dialog, ipcMain, type BrowserWindow, type OpenDialogOptions } from "electron";

import { DOWNLOAD_PROGRESS_EVENT } from "@shared/constants";
import type { BootstrapState, DownloadRequest } from "@shared/types";

import { AppStore } from "./services/app-store";
import { DownloadService } from "./services/download-service";
import { TelegramService } from "./services/telegram-service";

interface RegisterIpcHandlersOptions {
  downloadService: DownloadService;
  getWindow: () => BrowserWindow | null;
  store: AppStore;
  telegramService: TelegramService;
}

export function registerIpcHandlers({
  downloadService,
  getWindow,
  store,
  telegramService
}: RegisterIpcHandlersOptions) {
  const getBootstrap = async (): Promise<BootstrapState> => ({
    authState: await telegramService.getAuthState(),
    currentJob: await downloadService.getCurrentJob(),
    settings: await store.getSettings()
  });

  downloadService.onProgress((progress) => {
    const window = getWindow();
    if (window && !window.isDestroyed()) {
      window.webContents.send(DOWNLOAD_PROGRESS_EVENT, progress);
    }
  });

  ipcMain.handle("app:get-bootstrap", async () => getBootstrap());

  ipcMain.handle("settings:save-telegram-credentials", async (_event, input) => {
    await telegramService.saveTelegramApiCredentials(input);
    return getBootstrap();
  });

  ipcMain.handle("auth:start-login", async (_event, phoneNumber: string) =>
    telegramService.startTelegramLogin(phoneNumber)
  );

  ipcMain.handle("auth:submit-code", async (_event, code: string) =>
    telegramService.submitLoginCode(code)
  );

  ipcMain.handle("auth:submit-password", async (_event, password: string) =>
    telegramService.submitTwoFactorPassword(password)
  );

  ipcMain.handle("channels:list", async (_event, query?: string) =>
    telegramService.listChannels(query)
  );

  ipcMain.handle("dialog:pick-download-directory", async () => {
    const window = getWindow();
    const dialogOptions: OpenDialogOptions = {
      buttonLabel: "Select folder",
      properties: ["createDirectory", "openDirectory"]
    };
    const result = window
      ? await dialog.showOpenDialog(window, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);

    const selectedDirectory = result.canceled ? null : result.filePaths[0] ?? null;
    if (selectedDirectory) {
      await store.saveDownloadDirectory(selectedDirectory);
    }

    return selectedDirectory;
  });

  ipcMain.handle("download:start", async (_event, request: DownloadRequest) =>
    downloadService.startChannelDownload(request)
  );

  ipcMain.handle("download:pause", async (_event, jobId: string) =>
    downloadService.pauseDownload(jobId)
  );

  ipcMain.handle("download:resume", async (_event, jobId: string) =>
    downloadService.resumeDownload(jobId)
  );

  ipcMain.handle("download:cancel", async (_event, jobId: string) =>
    downloadService.cancelDownload(jobId)
  );

  ipcMain.handle("download:get-current", async () => downloadService.getCurrentJob());
}
