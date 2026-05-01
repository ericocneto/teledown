/// <reference types="vite/client" />

import type { TelegramDownloaderApi } from "@shared/types";

declare global {
  interface Window {
    telegramDownloader: TelegramDownloaderApi;
  }
}

export {};
