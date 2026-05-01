import { startTransition, useDeferredValue, useEffect, useState } from "react";

import type {
  AppSettings,
  AuthState,
  BootstrapState,
  ChannelSummary,
  DownloadProgress
} from "@shared/types";

const EMPTY_AUTH_STATE: AuthState = {
  hasCredentials: false,
  hasSession: false,
  step: "missing-credentials"
};

const EMPTY_SETTINGS: AppSettings = {
  secureStorageAvailable: false,
  usingSecureStorage: false
};

export function App() {
  const [authState, setAuthState] = useState<AuthState>(EMPTY_AUTH_STATE);
  const [settings, setSettings] = useState<AppSettings>(EMPTY_SETTINGS);
  const [job, setJob] = useState<DownloadProgress | null>(null);
  const [bootstrapped, setBootstrapped] = useState(false);
  const [uiError, setUiError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [apiId, setApiId] = useState("");
  const [apiHash, setApiHash] = useState("");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");

  const [searchQuery, setSearchQuery] = useState("");
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [channels, setChannels] = useState<ChannelSummary[]>([]);
  const [channelsLoading, setChannelsLoading] = useState(false);
  const [selectedChannelId, setSelectedChannelId] = useState("");
  const [downloadDirectory, setDownloadDirectory] = useState("");

  useEffect(() => {
    let active = true;

    const loadBootstrap = async () => {
      try {
        const bootstrap = await window.telegramDownloader.getBootstrap();
        if (!active) {
          return;
        }

        hydrateFromBootstrap(bootstrap);
      } catch (error) {
        if (active) {
          setUiError(getErrorMessage(error));
        }
      } finally {
        if (active) {
          setBootstrapped(true);
        }
      }
    };

    const unsubscribe = window.telegramDownloader.onDownloadProgress((progress) => {
      if (!active) {
        return;
      }

      setJob(progress);
    });

    void loadBootstrap();

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (authState.step !== "authenticated") {
      startTransition(() => {
        setChannels([]);
        setSelectedChannelId("");
      });
      return;
    }

    let active = true;
    setChannelsLoading(true);

    const timeoutId = window.setTimeout(() => {
      void window.telegramDownloader
        .listChannels(deferredSearchQuery)
        .then((nextChannels) => {
          if (!active) {
            return;
          }

          startTransition(() => {
            setChannels(nextChannels);
            setSelectedChannelId((current) =>
              nextChannels.some((channel) => channel.id === current)
                ? current
                : (nextChannels[0]?.id ?? "")
            );
          });
        })
        .catch((error) => {
          if (active) {
            setUiError(getErrorMessage(error));
          }
        })
        .finally(() => {
          if (active) {
            setChannelsLoading(false);
          }
        });
    }, 150);

    return () => {
      active = false;
      window.clearTimeout(timeoutId);
    };
  }, [authState.step, deferredSearchQuery]);

  const selectedChannel = channels.find((channel) => channel.id === selectedChannelId) ?? null;

  const statusAccent = getStatusAccent(job?.status);
  const progressRatio =
    job && job.totalVideos > 0 ? Math.min(job.processedVideos / job.totalVideos, 1) : 0;

  async function handlePickDirectory() {
    await withBusyAction("pick-directory", async () => {
      const selected = await window.telegramDownloader.pickDownloadDirectory();
      if (selected) {
        setDownloadDirectory(selected);
      }
    });
  }

  async function handleSaveCredentials() {
    const numericApiId = Number(apiId);
    if (!Number.isInteger(numericApiId) || numericApiId <= 0 || !apiHash.trim()) {
      setUiError("Enter a valid API ID and API hash before continuing.");
      return;
    }

    await withBusyAction("save-credentials", async () => {
      const bootstrap = await window.telegramDownloader.saveTelegramApiCredentials({
        apiHash: apiHash.trim(),
        apiId: numericApiId
      });
      hydrateFromBootstrap(bootstrap);
      setPhoneNumber("");
      setCode("");
      setPassword("");
    });
  }

  async function handleStartDownload() {
    if (!selectedChannel) {
      setUiError("Choose a Telegram channel before starting the download.");
      return;
    }

    if (!downloadDirectory) {
      setUiError("Select a destination folder before downloading.");
      return;
    }

    await withBusyAction("start-download", async () => {
      const nextJob = await window.telegramDownloader.startChannelDownload({
        channel: selectedChannel,
        destinationDir: downloadDirectory
      });
      setJob(nextJob);
    });
  }

  async function handleStartLogin() {
    if (!phoneNumber.trim()) {
      setUiError("Enter the phone number for the Telegram account.");
      return;
    }

    await withBusyAction("start-login", async () => {
      const nextAuthState = await window.telegramDownloader.startTelegramLogin(phoneNumber.trim());
      setAuthState(nextAuthState);
    });
  }

  async function handleSubmitCode() {
    if (!code.trim()) {
      setUiError("Enter the code sent by Telegram.");
      return;
    }

    await withBusyAction("submit-code", async () => {
      const nextAuthState = await window.telegramDownloader.submitLoginCode(code.trim());
      setAuthState(nextAuthState);
    });
  }

  async function handleSubmitPassword() {
    if (!password.trim()) {
      setUiError("Enter your Telegram two-factor password.");
      return;
    }

    await withBusyAction("submit-password", async () => {
      const nextAuthState = await window.telegramDownloader.submitTwoFactorPassword(password);
      setAuthState(nextAuthState);
    });
  }

  async function handlePauseDownload() {
    if (!job) {
      return;
    }

    await withBusyAction("pause-download", async () => {
      const nextJob = await window.telegramDownloader.pauseDownload(job.jobId);
      if (nextJob) {
        setJob(nextJob);
      }
    });
  }

  async function handleResumeDownload() {
    if (!job) {
      return;
    }

    await withBusyAction("resume-download", async () => {
      const nextJob = await window.telegramDownloader.resumeDownload(job.jobId);
      if (nextJob) {
        setJob(nextJob);
      }
    });
  }

  async function handleCancelDownload() {
    if (!job) {
      return;
    }

    await withBusyAction("cancel-download", async () => {
      const nextJob = await window.telegramDownloader.cancelDownload(job.jobId);
      if (nextJob) {
        setJob(nextJob);
      }
    });
  }

  async function withBusyAction(action: string, task: () => Promise<void>) {
    setUiError(null);
    setBusyAction(action);

    try {
      await task();
    } catch (error) {
      setUiError(getErrorMessage(error));
    } finally {
      setBusyAction(null);
    }
  }

  function hydrateFromBootstrap(bootstrap: BootstrapState) {
    setAuthState(bootstrap.authState);
    setJob(bootstrap.currentJob);
    setSettings(bootstrap.settings);
    setApiId(bootstrap.settings.apiId ? String(bootstrap.settings.apiId) : "");
    setDownloadDirectory(bootstrap.settings.downloadDirectory ?? "");
  }

  return (
    <main className="app-shell">
      <section className="hero-panel">
        <p className="eyebrow">TeleDown</p>
        <h1>Turn a Telegram channel into a local video archive.</h1>
        <p className="lede">
          Authenticate once, choose any channel you can access, and download every video with
          resume support, skipped-file detection, and progress tracking built in.
        </p>

        <div className="hero-grid">
          <div className="hero-card">
            <span className="hero-label">Security</span>
            <strong>{settings.usingSecureStorage ? "Encrypted local secrets" : "Fallback local storage"}</strong>
            <p>
              {settings.securityWarning ??
                "API hash and session data are encrypted locally through Electron safe storage."}
            </p>
          </div>

          <div className="hero-card">
            <span className="hero-label">Current state</span>
            <strong>{describeAuthStep(authState.step)}</strong>
            <p>
              {authState.step === "authenticated"
                ? "Telegram is connected and ready to scan channels."
                : "Finish the onboarding flow to unlock channel listing and downloads."}
            </p>
          </div>
        </div>
      </section>

      <section className="workspace">
        <div className="panel-stack">
          <section className="panel">
            <div className="panel-heading">
              <div>
                <p className="panel-kicker">Step 1</p>
                <h2>Telegram setup</h2>
              </div>
              <span className={`status-pill ${authState.step === "authenticated" ? "ok" : "muted"}`}>
                {describeAuthStep(authState.step)}
              </span>
            </div>

            {!bootstrapped ? (
              <div className="empty-state">
                <span className="loader" />
                <p>Loading local app state…</p>
              </div>
            ) : (
              <div className="flow-stack">
                {settings.securityWarning ? (
                  <div className="notice warning">
                    <strong>Security warning</strong>
                    <p>{settings.securityWarning}</p>
                  </div>
                ) : null}

                {uiError || authState.error ? (
                  <div className="notice danger">
                    <strong>Action needed</strong>
                    <p>{uiError ?? authState.error}</p>
                  </div>
                ) : null}

                <div className="card-surface">
                  <label className="field">
                    <span>Telegram API ID</span>
                    <input
                      disabled={busyAction === "save-credentials"}
                      inputMode="numeric"
                      onChange={(event) => setApiId(event.target.value)}
                      placeholder="123456"
                      value={apiId}
                    />
                  </label>

                  <label className="field">
                    <span>Telegram API hash</span>
                    <input
                      disabled={busyAction === "save-credentials"}
                      onChange={(event) => setApiHash(event.target.value)}
                      placeholder="Your Telegram API hash"
                      type="password"
                      value={apiHash}
                    />
                  </label>

                  <button
                    className="primary-button"
                    disabled={
                      busyAction === "save-credentials" ||
                      !apiId.trim() ||
                      !apiHash.trim()
                    }
                    onClick={() => void handleSaveCredentials()}
                    type="button"
                  >
                    {busyAction === "save-credentials" ? "Saving…" : "Save Telegram credentials"}
                  </button>

                  <p className="helper-copy">
                    Create your Telegram API credentials in <code>my.telegram.org</code>.
                  </p>
                </div>

                {authState.step === "awaiting-phone" || authState.step === "awaiting-code" || authState.step === "awaiting-password" ? (
                  <div className="card-surface">
                    <div className="step-strip">
                      <span className={authState.step === "awaiting-phone" ? "active" : ""}>Phone</span>
                      <span className={authState.step === "awaiting-code" ? "active" : ""}>Code</span>
                      <span className={authState.step === "awaiting-password" ? "active" : ""}>2FA</span>
                    </div>

                    {authState.step === "awaiting-phone" ? (
                      <>
                        <label className="field">
                          <span>Phone number</span>
                          <input
                            autoComplete="tel"
                            disabled={busyAction === "start-login"}
                            onChange={(event) => setPhoneNumber(event.target.value)}
                            placeholder="+1 555 123 4567"
                            value={phoneNumber}
                          />
                        </label>

                        <button
                          className="primary-button"
                          disabled={busyAction === "start-login" || !phoneNumber.trim()}
                          onClick={() => void handleStartLogin()}
                          type="button"
                        >
                          {busyAction === "start-login" ? "Sending code…" : "Send Telegram code"}
                        </button>
                      </>
                    ) : null}

                    {authState.step === "awaiting-code" ? (
                      <>
                        <label className="field">
                          <span>Login code</span>
                          <input
                            autoComplete="one-time-code"
                            disabled={busyAction === "submit-code"}
                            onChange={(event) => setCode(event.target.value)}
                            placeholder="12345"
                            value={code}
                          />
                        </label>

                        <button
                          className="primary-button"
                          disabled={busyAction === "submit-code" || !code.trim()}
                          onClick={() => void handleSubmitCode()}
                          type="button"
                        >
                          {busyAction === "submit-code" ? "Verifying…" : "Confirm login code"}
                        </button>
                      </>
                    ) : null}

                    {authState.step === "awaiting-password" ? (
                      <>
                        <label className="field">
                          <span>Two-factor password</span>
                          <input
                            autoComplete="current-password"
                            disabled={busyAction === "submit-password"}
                            onChange={(event) => setPassword(event.target.value)}
                            placeholder="Telegram password"
                            type="password"
                            value={password}
                          />
                        </label>

                        <button
                          className="primary-button"
                          disabled={busyAction === "submit-password" || !password.trim()}
                          onClick={() => void handleSubmitPassword()}
                          type="button"
                        >
                          {busyAction === "submit-password" ? "Unlocking…" : "Confirm two-factor password"}
                        </button>
                      </>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )}
          </section>

          <section className="panel">
            <div className="panel-heading">
              <div>
                <p className="panel-kicker">Step 2</p>
                <h2>Channel selection</h2>
              </div>
              <span className={`status-pill ${authState.step === "authenticated" ? "ok" : "muted"}`}>
                {channelsLoading ? "Refreshing" : `${channels.length} channels`}
              </span>
            </div>

            {authState.step !== "authenticated" ? (
              <div className="empty-state">
                <p>Channel discovery unlocks as soon as Telegram authentication is complete.</p>
              </div>
            ) : (
              <div className="split-panel">
                <div className="card-surface">
                  <label className="field">
                    <span>Search channels</span>
                    <input
                      onChange={(event) => setSearchQuery(event.target.value)}
                      placeholder="Filter by title or username"
                      value={searchQuery}
                    />
                  </label>

                  <div className="channel-list">
                    {channelsLoading ? (
                      <div className="empty-state compact">
                        <span className="loader" />
                        <p>Loading channels…</p>
                      </div>
                    ) : channels.length === 0 ? (
                      <div className="empty-state compact">
                        <p>No accessible Telegram channels matched this query.</p>
                      </div>
                    ) : (
                      channels.map((channel) => (
                        <button
                          className={`channel-item ${channel.id === selectedChannelId ? "selected" : ""}`}
                          key={channel.id}
                          onClick={() => setSelectedChannelId(channel.id)}
                          type="button"
                        >
                          <strong>{channel.title}</strong>
                          <span>{channel.username ? `@${channel.username}` : `Channel #${channel.id}`}</span>
                        </button>
                      ))
                    )}
                  </div>
                </div>

                <div className="card-surface focus-card">
                  <p className="focus-label">Selected channel</p>
                  <h3>{selectedChannel?.title ?? "Choose a channel"}</h3>
                  <p className="focus-copy">
                    {selectedChannel
                      ? selectedChannel.username
                        ? `Username: @${selectedChannel.username}`
                        : `Telegram channel ID: ${selectedChannel.id}`
                      : "Pick a channel from the list to prepare the destination folder and start the scan."}
                  </p>

                  <label className="field">
                    <span>Destination folder</span>
                    <div className="inline-action">
                      <input
                        onChange={(event) => setDownloadDirectory(event.target.value)}
                        placeholder="Choose where the videos will be saved"
                        value={downloadDirectory}
                      />
                      <button
                        className="ghost-button"
                        disabled={busyAction === "pick-directory"}
                        onClick={() => void handlePickDirectory()}
                        type="button"
                      >
                        {busyAction === "pick-directory" ? "Opening…" : "Browse"}
                      </button>
                    </div>
                  </label>

                  <button
                    className="primary-button wide"
                    disabled={
                      busyAction === "start-download" ||
                      !selectedChannel ||
                      !downloadDirectory ||
                      job?.status === "running" ||
                      job?.status === "cancelling"
                    }
                    onClick={() => void handleStartDownload()}
                    type="button"
                  >
                    {busyAction === "start-download" ? "Starting download…" : "Download every video"}
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>

        <aside className="progress-panel">
          <div className="panel-heading">
            <div>
              <p className="panel-kicker">Step 3</p>
              <h2>Download status</h2>
            </div>
            <span className={`status-pill ${statusAccent}`}>{job ? humanizeStatus(job.status) : "Idle"}</span>
          </div>

          {!job ? (
            <div className="empty-state tall">
              <p>The active download will appear here with live progress and resume controls.</p>
            </div>
          ) : (
            <div className="progress-body">
              <div className="progress-hero">
                <h3>{job.channelTitle}</h3>
                <p>{job.message ?? "Waiting for the next action."}</p>
              </div>

              <div className="meter">
                <div
                  className={`meter-fill ${statusAccent}`}
                  style={{ width: `${progressRatio * 100}%` }}
                />
              </div>

              <div className="stats-grid">
                <StatCard
                  label="Processed"
                  value={`${job.processedVideos}/${job.totalVideos || 0}`}
                />
                <StatCard label="Completed" value={String(job.completedVideos)} />
                <StatCard label="Skipped" value={String(job.skippedVideos)} />
                <StatCard label="Failed" value={String(job.failedVideos)} />
                <StatCard label="Downloaded" value={formatBytes(job.downloadedBytes)} />
                <StatCard label="Total size" value={formatBytes(job.totalBytes)} />
              </div>

              <div className="detail-list">
                <div>
                  <span>Current file</span>
                  <strong>{job.currentFile ?? "Waiting"}</strong>
                </div>
                <div>
                  <span>Destination</span>
                  <strong>{job.destinationDir}</strong>
                </div>
                <div>
                  <span>Updated</span>
                  <strong>{formatDate(job.updatedAt)}</strong>
                </div>
              </div>

              <div className="action-row">
                <button
                  className="ghost-button"
                  disabled={job.status !== "running" || busyAction === "pause-download"}
                  onClick={() => void handlePauseDownload()}
                  type="button"
                >
                  Pause
                </button>
                <button
                  className="ghost-button"
                  disabled={!["paused", "error", "cancelled"].includes(job.status) || busyAction === "resume-download"}
                  onClick={() => void handleResumeDownload()}
                  type="button"
                >
                  Resume
                </button>
                <button
                  className="ghost-button danger"
                  disabled={["completed", "cancelled"].includes(job.status) || busyAction === "cancel-download"}
                  onClick={() => void handleCancelDownload()}
                  type="button"
                >
                  Cancel
                </button>
              </div>

              {job.errors.length > 0 ? (
                <div className="error-log">
                  <strong>Recent issues</strong>
                  <ul>
                    {job.errors.map((errorLine) => (
                      <li key={errorLine}>{errorLine}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          )}
        </aside>
      </section>
    </main>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat-card">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function describeAuthStep(step: AuthState["step"]) {
  switch (step) {
    case "authenticated":
      return "Connected";
    case "awaiting-code":
      return "Waiting for Telegram code";
    case "awaiting-password":
      return "Waiting for 2FA password";
    case "awaiting-phone":
      return "Waiting for phone number";
    case "missing-credentials":
      return "Credentials required";
    case "error":
      return "Attention needed";
    default:
      return step;
  }
}

function formatBytes(value: number) {
  if (!Number.isFinite(value) || value <= 0) {
    return "0 B";
  }

  const units = ["B", "KB", "MB", "GB", "TB"];
  const exponent = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  const amount = value / 1024 ** exponent;
  return `${amount.toFixed(amount >= 10 || exponent === 0 ? 0 : 1)} ${units[exponent]}`;
}

function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(date);
}

function getErrorMessage(error: unknown) {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

function getStatusAccent(status: DownloadProgress["status"] | undefined) {
  switch (status) {
    case "completed":
      return "ok";
    case "error":
      return "danger";
    case "cancelled":
      return "muted";
    case "paused":
      return "warning";
    case "cancelling":
      return "warning";
    case "running":
      return "active";
    default:
      return "muted";
  }
}

function humanizeStatus(status: DownloadProgress["status"]) {
  switch (status) {
    case "cancelling":
      return "Cancelling";
    case "cancelled":
      return "Cancelled";
    case "completed":
      return "Completed";
    case "error":
      return "Needs attention";
    case "paused":
      return "Paused";
    case "running":
      return "Running";
    default:
      return status;
  }
}
