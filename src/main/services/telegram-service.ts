import { Api, TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions";

import type {
  AuthState,
  ChannelSummary,
  TelegramApiCredentials
} from "@shared/types";

import { AppStore } from "./app-store";

interface PendingLoginState {
  phoneCodeHash: string;
  phoneNumber: string;
}

export interface TelegramClientLike {
  checkPassword(password: string): Promise<unknown>;
  connect(): Promise<boolean | void>;
  disconnect(): Promise<void>;
  downloadMedia(
    message: unknown,
    options: {
      outputFile: string;
      progressCallback?: (downloaded: number, total: number) => void;
      workers?: number;
    }
  ): Promise<unknown>;
  getDialogs(options: { limit: number }): Promise<unknown[]>;
  invoke(request: unknown): Promise<unknown>;
  isUserAuthorized(): Promise<boolean>;
  iterMessages(entity: unknown, options: { reverse: boolean }): AsyncIterable<unknown>;
  sendCode(
    credentials: TelegramApiCredentials,
    phoneNumber: string
  ): Promise<{ phoneCodeHash: string }>;
  session: {
    save(): Buffer | string;
  };
}

export type TelegramClientFactory = (
  credentials: TelegramApiCredentials,
  session: string
) => TelegramClientLike;

export class TelegramService {
  private authState: AuthState = {
    hasCredentials: false,
    hasSession: false,
    step: "missing-credentials"
  };
  private client: TelegramClientLike | null = null;
  private clientCacheKey: string | null = null;
  private pendingLogin: PendingLoginState | null = null;

  constructor(
    private readonly store: AppStore,
    private readonly createClient: TelegramClientFactory = createTelegramClient
  ) {}

  async downloadMessageVideo(
    message: unknown,
    outputFile: string,
    onProgress?: (downloaded: number, total: number) => void
  ) {
    const client = await this.ensureAuthorizedClient();
    await client.downloadMedia(message, {
      outputFile,
      progressCallback: onProgress,
      workers: 1
    });
  }

  async getAuthState() {
    return this.authState;
  }

  async initialize() {
    const credentials = await this.store.getCredentials();
    if (!credentials) {
      return this.updateAuthState({
        error: undefined,
        phoneNumber: undefined,
        step: "missing-credentials"
      });
    }

    const session = await this.store.getSession();
    if (!session) {
      return this.updateAuthState({
        error: undefined,
        phoneNumber: undefined,
        step: "awaiting-phone"
      });
    }

    try {
      const client = await this.ensureClient();
      const authorized = await client.isUserAuthorized();
      if (!authorized) {
        await this.store.clearSession();
        await this.disposeClient();
        return this.updateAuthState({
          error: undefined,
          phoneNumber: undefined,
          step: "awaiting-phone"
        });
      }

      return this.updateAuthState({
        error: undefined,
        phoneNumber: undefined,
        step: "authenticated"
      });
    } catch (error) {
      await this.store.clearSession();
      await this.disposeClient();
      return this.updateAuthState({
        error: getErrorMessage(error),
        phoneNumber: undefined,
        step: "awaiting-phone"
      });
    }
  }

  async listChannels(query = "") {
    const client = await this.ensureAuthorizedClient();
    const normalizedQuery = query.trim().toLowerCase();
    const dialogs = await client.getDialogs({ limit: 500 });

    const channels = dialogs
      .map((dialog) => {
        const candidate = dialog as Record<string, any>;
        return candidate.entity ?? candidate;
      })
      .filter((entity) => isChannelEntity(entity))
      .map((entity) => ({
        accessHash: coerceBigInteger(entity.accessHash),
        id: coerceBigInteger(entity.id),
        title: String(entity.title ?? "Untitled channel"),
        username: typeof entity.username === "string" ? entity.username : undefined
      }))
      .filter((channel) => channel.id && channel.accessHash)
      .filter((channel) => {
        if (!normalizedQuery) {
          return true;
        }

        const haystack = `${channel.title} ${channel.username ?? ""}`.toLowerCase();
        return haystack.includes(normalizedQuery);
      })
      .sort((left, right) => left.title.localeCompare(right.title));

    return channels satisfies ChannelSummary[];
  }

  async saveTelegramApiCredentials(input: TelegramApiCredentials) {
    await this.store.saveCredentials(input);
    this.pendingLogin = null;
    await this.disposeClient();

    return this.updateAuthState({
      error: undefined,
      phoneNumber: undefined,
      step: "awaiting-phone"
    });
  }

  async shutdown() {
    await this.disposeClient();
  }

  async startTelegramLogin(phoneNumber: string) {
    const client = await this.ensureClient({ useStoredSession: false });
    const credentials = await this.requireCredentials();
    const sentCode = await client.sendCode(credentials, phoneNumber);

    this.pendingLogin = {
      phoneCodeHash: sentCode.phoneCodeHash,
      phoneNumber
    };

    return this.updateAuthState({
      error: undefined,
      phoneNumber,
      step: "awaiting-code"
    });
  }

  async submitLoginCode(code: string) {
    const client = await this.ensureClient({ useStoredSession: false });
    if (!this.pendingLogin) {
      throw new Error("Start the login flow before submitting a code.");
    }

    try {
      await client.invoke(
        new Api.auth.SignIn({
          phoneCode: code,
          phoneCodeHash: this.pendingLogin.phoneCodeHash,
          phoneNumber: this.pendingLogin.phoneNumber
        })
      );

      return this.finalizeAuthorizedSession();
    } catch (error) {
      if (isTwoFactorRequired(error)) {
        return this.updateAuthState({
          error: undefined,
          phoneNumber: this.pendingLogin.phoneNumber,
          step: "awaiting-password"
        });
      }

      return this.updateAuthState({
        error: getErrorMessage(error),
        phoneNumber: this.pendingLogin.phoneNumber,
        step: "awaiting-code"
      });
    }
  }

  async submitTwoFactorPassword(password: string) {
    const client = await this.ensureClient({ useStoredSession: false });

    try {
      await client.checkPassword(password);
      return this.finalizeAuthorizedSession();
    } catch (error) {
      return this.updateAuthState({
        error: getErrorMessage(error),
        phoneNumber: this.pendingLogin?.phoneNumber,
        step: "awaiting-password"
      });
    }
  }

  async *iterChannelMessages(channel: ChannelSummary): AsyncGenerator<unknown> {
    const client = await this.ensureAuthorizedClient();
    const entity = new Api.InputPeerChannel({
      accessHash: BigInt(channel.accessHash) as any,
      channelId: BigInt(channel.id) as any
    });

    for await (const message of client.iterMessages(entity, { reverse: true })) {
      yield message;
    }
  }

  private async disposeClient() {
    if (this.client) {
      await this.client.disconnect();
    }

    this.client = null;
    this.clientCacheKey = null;
  }

  private async ensureAuthorizedClient() {
    const client = await this.ensureClient();
    const authorized = await client.isUserAuthorized();
    if (!authorized) {
      throw new Error("Telegram authentication is required before listing channels or downloading media.");
    }

    return client;
  }

  private async ensureClient(options?: { useStoredSession?: boolean }) {
    const credentials = await this.requireCredentials();
    const session = options?.useStoredSession === false ? "" : (await this.store.getSession()) ?? "";
    const cacheKey = `${credentials.apiId}:${session}`;

    if (!this.client || this.clientCacheKey !== cacheKey) {
      if (this.client) {
        await this.client.disconnect();
      }

      this.client = this.createClient(credentials, session);
      this.clientCacheKey = cacheKey;
      await this.client.connect();
    }

    return this.client;
  }

  private async finalizeAuthorizedSession() {
    if (!this.client) {
      throw new Error("Telegram client is not ready.");
    }

    const savedSession = this.client.session.save();
    await this.store.saveSession(
      typeof savedSession === "string" ? savedSession : savedSession.toString("utf8")
    );

    this.pendingLogin = null;
    this.clientCacheKey = null;
    await this.disposeClient();

    return this.updateAuthState({
      error: undefined,
      phoneNumber: undefined,
      step: "authenticated"
    });
  }

  private async requireCredentials() {
    const credentials = await this.store.getCredentials();
    if (!credentials) {
      throw new Error("Telegram API credentials are missing.");
    }

    return credentials;
  }

  private async updateAuthState(
    next: Pick<AuthState, "step"> & Partial<Omit<AuthState, "step" | "hasCredentials" | "hasSession">>
  ) {
    const [credentials, session] = await Promise.all([
      this.store.getCredentials(),
      this.store.getSession()
    ]);

    this.authState = {
      ...this.authState,
      ...next,
      error: next.error,
      hasCredentials: Boolean(credentials),
      hasSession: Boolean(session)
    };

    return this.authState;
  }
}

function coerceBigInteger(value: unknown) {
  if (typeof value === "bigint") {
    return value.toString();
  }

  if (typeof value === "number" || typeof value === "string") {
    return String(value);
  }

  if (value && typeof (value as { toString?: () => string }).toString === "function") {
    return (value as { toString: () => string }).toString();
  }

  return "";
}

function createTelegramClient(credentials: TelegramApiCredentials, session: string) {
  const client = new TelegramClient(new StringSession(session), credentials.apiId, credentials.apiHash, {
    connectionRetries: 5
  });

  const clientWithPassword = client as TelegramClient & {
    checkPassword(password: string): Promise<unknown>;
  };

  return {
    checkPassword: (password: string) => clientWithPassword.checkPassword(password),
    connect: () => client.connect(),
    disconnect: () => client.disconnect(),
    downloadMedia: (
      message: unknown,
      options: {
        outputFile: string;
        progressCallback?: (downloaded: number, total: number) => void;
        workers?: number;
      }
    ) => (client as any).downloadMedia(message, options),
    getDialogs: (options: { limit: number }) => (client as any).getDialogs(options) as Promise<unknown[]>,
    invoke: (request: unknown) => client.invoke(request as any),
    isUserAuthorized: () => client.isUserAuthorized(),
    iterMessages: (entity: unknown, options: { reverse: boolean }) =>
      (client as any).iterMessages(entity, options),
    sendCode: (nextCredentials: TelegramApiCredentials, phoneNumber: string) =>
      (client as any).sendCode(nextCredentials, phoneNumber) as Promise<{ phoneCodeHash: string }>,
    session: {
      save: (): Buffer | string => client.session.save() as unknown as Buffer | string
    }
  };
}

function getErrorMessage(error: unknown) {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

function isChannelEntity(entity: unknown) {
  const candidate = entity as Record<string, any>;
  const className = String(candidate?.className ?? candidate?.constructor?.name ?? candidate?._ ?? "");
  return className.toLowerCase() === "channel";
}

function isTwoFactorRequired(error: unknown) {
  const message = getErrorMessage(error);
  return message.includes("SESSION_PASSWORD_NEEDED");
}
