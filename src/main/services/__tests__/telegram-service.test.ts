import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AppStore } from "../app-store";
import { TelegramService, type TelegramClientLike } from "../telegram-service";

class TestEncryptionProvider {
  decryptString(value: Buffer) {
    return value.toString("utf8");
  }

  encryptString(value: string) {
    return Buffer.from(value, "utf8");
  }

  isEncryptionAvailable() {
    return false;
  }
}

class MockTelegramClient implements TelegramClientLike {
  authorized = false;
  requirePassword = false;

  session = {
    save: () => "mocked-session"
  };

  async checkPassword() {
    this.authorized = true;
  }

  async connect() {}

  async disconnect() {}

  async downloadMedia() {
    return undefined;
  }

  async getDialogs() {
    return [];
  }

  async invoke() {
    if (this.requirePassword) {
      throw new Error("SESSION_PASSWORD_NEEDED");
    }

    this.authorized = true;
    return {};
  }

  async isUserAuthorized() {
    return this.authorized;
  }

  async *iterMessages() {
    yield {};
  }

  async sendCode() {
    return { phoneCodeHash: "hash-123" };
  }
}

describe("TelegramService", () => {
  it("authenticates with a login code and persists the session", async () => {
    const directory = await mkdtemp(join(tmpdir(), "teledown-telegram-"));

    try {
      const store = new AppStore(directory, new TestEncryptionProvider());
      await store.init();

      const client = new MockTelegramClient();
      const service = new TelegramService(store, () => client);

      await service.saveTelegramApiCredentials({
        apiHash: "hash-value",
        apiId: 123456
      });
      await service.initialize();

      await service.startTelegramLogin("+15551234567");
      const state = await service.submitLoginCode("12345");

      expect(state.step).toBe("authenticated");
      expect(await store.getSession()).toBe("mocked-session");
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("switches to password mode when Telegram requires two-factor auth", async () => {
    const directory = await mkdtemp(join(tmpdir(), "teledown-telegram-2fa-"));

    try {
      const store = new AppStore(directory, new TestEncryptionProvider());
      await store.init();

      const client = new MockTelegramClient();
      client.requirePassword = true;

      const service = new TelegramService(store, () => client);
      await service.saveTelegramApiCredentials({
        apiHash: "hash-value",
        apiId: 123456
      });
      await service.initialize();

      await service.startTelegramLogin("+15551234567");
      const passwordState = await service.submitLoginCode("12345");

      expect(passwordState.step).toBe("awaiting-password");

      client.requirePassword = false;
      const authenticatedState = await service.submitTwoFactorPassword("secret");
      expect(authenticatedState.step).toBe("authenticated");
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });
});
