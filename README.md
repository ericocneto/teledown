# TeleDown

Desktop app built with Electron, React, Vite, TypeScript, and GramJS to download every video from a Telegram channel the signed-in user can access.

## Features

- Save `api_id` and `api_hash` locally on first run.
- Authenticate once with Telegram and persist the local session.
- List accessible channels with search.
- Choose a destination folder before starting downloads.
- Resume interrupted jobs, skip files that already exist, and keep a per-channel manifest.
- Build unsigned desktop artifacts for macOS, Windows, and Linux with `electron-builder`.

## Development

```bash
pnpm install
pnpm dev
```

## Verification

```bash
pnpm test
pnpm build
```
