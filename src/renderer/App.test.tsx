import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { App } from "./App";

describe("App", () => {
  it("moves from credentials to phone login after saving Telegram credentials", async () => {
    const api = createApiMock({
      bootstrap: {
        authState: {
          hasCredentials: false,
          hasSession: false,
          step: "missing-credentials"
        },
        currentJob: null,
        settings: {
          secureStorageAvailable: true,
          usingSecureStorage: true
        }
      },
      saveTelegramApiCredentials: {
        authState: {
          hasCredentials: true,
          hasSession: false,
          step: "awaiting-phone"
        },
        currentJob: null,
        settings: {
          apiId: 123456,
          secureStorageAvailable: true,
          usingSecureStorage: true
        }
      }
    });

    render(<App />);

    const user = userEvent.setup();
    await user.type(await screen.findByPlaceholderText("123456"), "123456");
    await user.type(screen.getByPlaceholderText("Your Telegram API hash"), "hash-value");
    await user.click(screen.getByRole("button", { name: /save telegram credentials/i }));

    await waitFor(() => {
      expect(api.saveTelegramApiCredentials).toHaveBeenCalledWith({
        apiHash: "hash-value",
        apiId: 123456
      });
    });

    expect(await screen.findByPlaceholderText("+1 555 123 4567")).toBeInTheDocument();
  });

  it("loads channels for authenticated users and starts a channel download", async () => {
    const api = createApiMock({
      bootstrap: {
        authState: {
          hasCredentials: true,
          hasSession: true,
          step: "authenticated"
        },
        currentJob: null,
        settings: {
          apiId: 123456,
          downloadDirectory: "/downloads",
          secureStorageAvailable: true,
          usingSecureStorage: true
        }
      },
      channels: [
        {
          accessHash: "222",
          id: "111",
          title: "Cinema Channel",
          username: "cinema_channel"
        }
      ]
    });

    render(<App />);

    await waitFor(() => {
      expect(api.listChannels).toHaveBeenCalled();
    });

    await userEvent.click(screen.getByRole("button", { name: /download every video/i }));

    await waitFor(() => {
      expect(api.startChannelDownload).toHaveBeenCalledWith({
        channel: {
          accessHash: "222",
          id: "111",
          title: "Cinema Channel",
          username: "cinema_channel"
        },
        destinationDir: "/downloads"
      });
    });
  });
});

function createApiMock(overrides: {
  bootstrap: any;
  channels?: any[];
  saveTelegramApiCredentials?: any;
}) {
  const api = {
    cancelDownload: vi.fn(),
    getBootstrap: vi.fn().mockResolvedValue(overrides.bootstrap),
    getCurrentJob: vi.fn().mockResolvedValue(overrides.bootstrap.currentJob),
    listChannels: vi.fn().mockResolvedValue(overrides.channels ?? []),
    onDownloadProgress: vi.fn().mockImplementation(() => () => undefined),
    pauseDownload: vi.fn(),
    pickDownloadDirectory: vi.fn(),
    resumeDownload: vi.fn(),
    saveTelegramApiCredentials: vi
      .fn()
      .mockResolvedValue(overrides.saveTelegramApiCredentials ?? overrides.bootstrap),
    startChannelDownload: vi.fn().mockResolvedValue({
      channelTitle: "Cinema Channel",
      completedVideos: 0,
      destinationDir: "/downloads",
      downloadedBytes: 0,
      errors: [],
      failedVideos: 0,
      jobId: "job-1",
      processedVideos: 0,
      skippedVideos: 0,
      status: "running",
      totalBytes: 0,
      totalVideos: 0,
      updatedAt: "2026-04-22T00:00:00.000Z"
    }),
    startTelegramLogin: vi.fn(),
    submitLoginCode: vi.fn(),
    submitTwoFactorPassword: vi.fn()
  };

  Object.assign(window, {
    telegramDownloader: api
  });

  return api;
}
