import { join } from "node:path";

import { app, BrowserWindow } from "electron";

import { registerIpcHandlers } from "./ipc";
import { AppStore } from "./services/app-store";
import { DownloadService } from "./services/download-service";
import { TelegramService } from "./services/telegram-service";

let appStore: AppStore | null = null;
let downloadService: DownloadService | null = null;
let ipcRegistered = false;
let mainWindow: BrowserWindow | null = null;
let telegramService: TelegramService | null = null;

async function createMainWindow() {
  const window = new BrowserWindow({
    backgroundColor: "#0b1116",
    height: 920,
    minHeight: 780,
    minWidth: 1140,
    show: false,
    title: "TeleDown",
    webPreferences: {
      contextIsolation: true,
      preload: join(__dirname, "../preload/index.js"),
      sandbox: false
    },
    width: 1400
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    await window.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    await window.loadFile(join(__dirname, "../renderer/index.html"));
  }

  window.once("ready-to-show", () => {
    window.show();
  });

  return window;
}

async function initializeServices() {
  if (appStore && telegramService && downloadService) {
    return;
  }

  app.setName("TeleDown");

  appStore = new AppStore(join(app.getPath("userData"), "state"));
  await appStore.init();

  telegramService = new TelegramService(appStore);
  await telegramService.initialize();

  downloadService = new DownloadService(appStore, telegramService);
  await downloadService.initialize();
}

async function bootstrap() {
  await initializeServices();

  mainWindow = await createMainWindow();

  if (!ipcRegistered && appStore && telegramService && downloadService) {
    registerIpcHandlers({
      downloadService,
      getWindow: () => mainWindow,
      store: appStore,
      telegramService
    });
    ipcRegistered = true;
  }
}

app.whenReady().then(async () => {
  await bootstrap();

  app.on("activate", async () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      await bootstrap();
    }
  });
});

app.on("before-quit", () => {
  void telegramService?.shutdown();
});

app.on("window-all-closed", () => {
  mainWindow = null;
  if (process.platform !== "darwin") {
    app.quit();
  }
});
