# Build, Run & Deployment Guide

This guide covers system prerequisites, environment variables, building every target (Server, Web UI, Linux Tauri desktop app, Android APK, Firefox WebExtension, Discord App, Python Copilot daemon, and signed OTA release bundles), hosting in production with `systemd --user`, exposing the server safely over **Cloudflare Tunnel** (including public shares and OTA feeds), deploying/rolling back OTA updates, and running the test suites.

---

## Table of Contents

1. [Prerequisites](#prerequisites)
2. [Environment Variables](#environment-variables)
3. [Build Instructions](#build-instructions)
4. [Running the Server, Daemons & Extensions](#running-the-server-daemons--extensions)
5. [Production Hosting (`systemd --user`) & OTA Operations](#production-hosting-systemd---user--ota-operations)
6. [First-Time Setup & Security (Cloudflare Tunnel)](#first-time-setup--security-cloudflare-tunnel)
7. [Running Tests](#running-tests)

---

## Prerequisites

### Core (Server & Web UI)
- **Node.js** `>= 22.12` (uses built-in `node:sqlite`; tested on Node 22–26)
- **pnpm** `12.x` (`packageManager: pnpm@12.21.0`, enable via `corepack enable`)

### Optional Host Features (Mind Space & Copilot Engines)
- **Sandboxed Code Execution & TeX Isolation:** `bubblewrap` (`/usr/bin/bwrap`) plus any desired language runtimes (`python3`, `node`, `bash`, `ruby`, `lua`, `gcc`, `g++`).
- **Full TeX Live Rendering:** TeX Live (`pdflatex`, `xelatex`, `lualatex`, `dvisvgm`).
- **Manim CE Sandboxed Rendering:** `python3-venv`, `bubblewrap`, `ffmpeg`, `pdflatex`, `dvisvgm` (optional, for `Tex`/`MathTex`), `cairo`, and `pangocairo`. Install into an isolated venv with `./scripts/setup-manim-venv.sh` (verify host deps with `--check-only`).
- **Print / PDF Export:** Chromium (`/usr/bin/chromium`) and Poppler utilities (`pdftotext`, `pdffonts` for verification).
- **Copilot Batch Audio Uploads:** `ffmpeg` and `ffprobe` on `PATH` (or `/usr/bin/ffmpeg`, `/usr/bin/ffprobe`) for decoding/validating MP3, WAV, M4A, AAC, OGG, OPUS, FLAC, and WebM uploads.

### Optional Targets
- **Linux Desktop App (`apps/desktop`):** Rust toolchain (`rustc`, `cargo`) and Tauri v2 Linux system libraries (WebKitGTK, GTK3, `libayatana-appindicator`, `librsvg`).
- **Android App (`apps/mobile`):** OpenJDK 21 (`/usr/lib/jvm/java-21-openjdk`) and Android SDK (`ANDROID_HOME`, platform tools + build tools).
- **Firefox WebExtension (`apps/firefox-extension`):** Firefox supporting Manifest V3 extensions (for local debugging via `about:debugging` or self-hosted `.xpi` installs via `updates.json`).
- **Local Live Audio Copilot (`services/copilot`):**
  - Python `>= 3.11` (stdlib only — no `pip` dependencies required)
  - PipeWire + WirePlumber (`pw-record`, `pw-dump`, `pw-link`) for Linux host mic + Discord/app audio capture
  - `whisper-cpp` (`whisper-server`, Vulkan GPU accelerated) + GGML model (default `~/.local/share/ttrpg-copilot/models/ggml-large-v3-turbo-q5_0.bin`)
  - Antigravity CLI (`~/.local/bin/agy`) for Gemini LLM calls (no separate Gemini API key required)
  - Optional `ffmpeg` for mixing standalone CLI `--record-audio` sessions into `.mp3`

---

## Environment Variables

### Adstratica Server (`apps/server`)

| Variable | Default | Description |
|---|---|---|
| `HOST` | `127.0.0.1` | Bind address for Fastify. Keep `127.0.0.1` when fronting with Cloudflare Tunnel. |
| `PORT` | `3000` | HTTP/WebSocket listen port. |
| `ADSTRATICA_VERSION` | `0.1.0` | Reported server version used in `/api/v1/health` and OTA downgrade checks. |
| `ADSTRATICA_PUBLIC_URL` | *(auto from Host/X-Forwarded-Proto)* | Canonical public origin (e.g., `https://adstratica.example.com`) embedded in OTA feed URLs. |
| `ADSTRATICA_DATA_DIR` | `~/Adstratica/data` | Base directory for SQLite data, backups, Discord key, and default releases/deployments. |
| `ADSTRATICA_DB_PATH` | `<ADSTRATICA_DATA_DIR>/adstratica.db` | Explicit SQLite database path (supports `:memory:` for tests). |
| `ADSTRATICA_VAULT_DIR` | `~/Adstratica/vault` | Portable Markdown (`.md`), JSON Canvas (`.canvas`), and diagram (`.diagram.json`) root directory. |
| `ADSTRATICA_TTRPG_DIR` | `~/TTRPG` | Source directory imported by `POST /api/v1/vault/import-ttrpg` and startup sync. |
| `ADSTRATICA_WEB_DIST` | `apps/web/dist` | Path to compiled web SPA assets served by Fastify. |
| `ADSTRATICA_CORS_ORIGINS` | *(empty)* | Comma-separated extra allowed CORS origins (e.g., `https://adstratica.example.com`). Localhost, Tauri, and Capacitor origins are allowed by default (plus `moz-extension://` for Discord SSE). |
| `ADSTRATICA_SECRET_KEY` | *(persisted `<dataDir>/.discord-secret.key`)* | Secret passphrase hashed to AES-256-GCM key for encrypting Discord bot tokens at rest. |
| `ADSTRATICA_TEX_USE_BWRAP` | `1` | Set to `0` to disable `bwrap` sandboxing around TeX Live (not recommended in production). |
| `ADSTRATICA_MANIM_VENV` | `~/.local/share/adstratica/manim-venv` | Path to the isolated Manim CE Python virtual environment. |
| `ADSTRATICA_MANIM_MAX_CONCURRENCY` | `2` | Maximum concurrent Manim CE render jobs. |
| `ADSTRATICA_MANIM_MIN_TIMEOUT_MS` | *(built-in)* | Minimum render timeout override in milliseconds. |
| `ADSTRATICA_MANIM_CACHE_MAX_ENTRIES` | `100` | Maximum cached Manim media entries on disk. |
| `ADSTRATICA_MANIM_CACHE_MAX_BYTES` | `536870912` (512 MiB) | Maximum Manim media cache size on disk. |
| `ADSTRATICA_COPILOT_URL` | `http://127.0.0.1:8765` | Local Python Copilot companion daemon URL. |
| `ADSTRATICA_COPILOT_TOKEN_PATH` | `~/.config/ttrpg-copilot/token` | Path to the `0600` bearer token file used to authenticate to the Copilot daemon. |
| `ADSTRATICA_WHISPER_URL` / `WHISPER_SERVER_URL` | *(auto)* | External `whisper-server` base URL if not managed by the daemon. |
| `ADSTRATICA_AGY_BIN` | `~/.local/bin/agy` | Path to the `agy` CLI executable. |
| `ADSTRATICA_LLM_FALLBACK` | `claude` | When `agy` fails (quota/`RESOURCE_EXHAUSTED`, crash, timeout, invalid or empty output), retry the same prompt with the `claude` CLI in locked-down print mode (no tools/MCP/settings, prompt on stdin). Set `none` to disable. |
| `ADSTRATICA_CLAUDE_BIN` | `~/.local/bin/claude` → `PATH` | Path to the fallback `claude` CLI (empty disables the fallback). |
| `ADSTRATICA_CLAUDE_MODEL` | *(claude default)* | Optional model for the fallback (agy's Gemini model ids are never passed to claude). |
| `ADSTRATICA_AGY_QUOTA_COOLDOWN_S` | `900` | After a quota/rate-limit style `agy` error, skip `agy` for this many seconds (all sessions) and use the fallback directly. |
| `ADSTRATICA_RELEASES_DIR` | `<ADSTRATICA_DATA_DIR>/releases` | Local directory backing `local://releases` OTA checks and artifact downloads. |
| `ADSTRATICA_UPDATE_UPSTREAM_URL` | `https://github.com/stellarica/adstratica/releases/latest/download/release-manifest.json` | Default upstream release source stored on first run (editable in **Settings → Updates**). Use `local://releases` to serve releases staged under `ADSTRATICA_RELEASES_DIR`. |
| `ADSTRATICA_UPDATE_PUBLIC_KEY` | *(built-in key)* | Default base64 Ed25519 public key used to verify OTA manifests and archives. |
| `ADSTRATICA_SIGNING_PRIVATE_KEY` | *(unset)* | Used by `scripts/release-build.sh` and `releaseSignerCli.js manifest` to sign releases. |
| `ADSTRATICA_OTA_APPLY_SCRIPT` | `scripts/ota-apply.sh` | Path to the server self-update/rollback script invoked by `POST /api/v1/updates/server/apply`. |
| `ADSTRATICA_INSTALL_DIR` | `<ADSTRATICA_DATA_DIR>/deployments` | Root directory containing `releases/` and the atomic `current` symlink for `ota-apply.sh`. |

### Local Python Copilot Daemon (`services/copilot`)

| Variable | Default | Description |
|---|---|---|
| `ADSTRATICA_COPILOT_HOST` | `127.0.0.1` | Daemon listen host (keep loopback-only). |
| `ADSTRATICA_COPILOT_PORT` | `8765` | Daemon listen port. |
| `ADSTRATICA_COPILOT_TOKEN_PATH` | `~/.config/ttrpg-copilot/token` | `0600` bearer token file (auto-generated on first run). |
| `ADSTRATICA_WHISPER_URL` / `WHISPER_SERVER_URL` | *(managed)* | External `whisper-server` URL; when omitted, the daemon spawns local `whisper-server`. |

### Optional Discord App (`services/discord-app`)

| Variable | Default | Description |
|---|---|---|
| `DISCORD_BOT_TOKEN` | *(required)* | Discord application bot token. |
| `DISCORD_APPLICATION_ID` | *(required)* | Discord application ID (used for slash command deployment). |
| `ADSTRATICA_API_URL` | `http://127.0.0.1:3000` | Base URL of your Adstratica server. |
| `ADSTRATICA_BEARER_TOKEN` | *(required)* | Pairing token minted via `POST /api/v1/discord/pairing-token`. |
| `DISCORD_GUILD_ID` | *(unset)* | Optional guild ID for instant dev slash-command registration. |
| `DISCORD_BATCH_SIZE` | `100` | Messages per ingestion batch (clamped 10–500). |
| `DISCORD_FETCH_DELAY_MS` | `350` | Delay between Discord API pages (clamped 100–5000 ms). |
| `DISCORD_MAX_MESSAGES` | `500` | Hard cap per scan job (clamped 10–5000). |

### Firefox WebExtension Build (`apps/firefox-extension`)

| Variable | Default | Description |
|---|---|---|
| `ADSTRATICA_RELEASE_VERSION` | *(from `public/manifest.json`)* | Overrides `manifest.json` `version` during build. |
| `ADSTRATICA_EXTENSION_UPDATE_URL` | *(unset)* | Sets `browser_specific_settings.gecko.update_url` (e.g., `https://adstratica.example.com/api/v1/updates/feeds/firefox/updates.json`). |

---

## Build Instructions

### 1. Install Dependencies

```bash
pnpm install
```

### 2. Build Shared Types, Backend Server & Web UI

```bash
pnpm build
```

Or build individual packages and type-check the whole workspace:

```bash
pnpm build:shared    # compiles packages/shared -> packages/shared/dist
pnpm build:server    # compiles apps/server -> apps/server/dist
pnpm build:web       # typechecks + bundles apps/web -> apps/web/dist
pnpm typecheck       # runs tsc --noEmit across all workspace packages
```

### 3. Set Up Isolated Manim CE Virtual Environment (Optional)

```bash
./scripts/setup-manim-venv.sh --check-only   # verify system libs (bwrap, ffmpeg, pdflatex, cairo, pango)
./scripts/setup-manim-venv.sh                # creates ~/.local/share/adstratica/manim-venv
```

### 4. Build Native Linux Desktop App (Tauri v2 with OTA Updater)

`tauri.conf.json` runs `pnpm --filter @adstratica/web build` as its `beforeBuildCommand`, embeds `apps/web/dist`, and enables the Tauri v2 updater plugin (`plugins.updater`):

```bash
# Build native release binary (apps/desktop/src-tauri/target/release/adstratica)
pnpm --filter @adstratica/desktop build

# Or build full distributable bundles (AppImage / deb / rpm)
pnpm --filter @adstratica/desktop build:bundle
```

> Before cutting a production desktop release, replace the placeholder `plugins.updater.pubkey` and `plugins.updater.endpoints` in `apps/desktop/src-tauri/tauri.conf.json` with your release signing public key (`tauri.pubkey.b64` from `releaseSignerCli.js keygen`) and your public HTTPS server URL.

### 5. Build Android App (Capacitor 7 with Live Bundle + APK OTA)

```bash
# 1. Build apps/web/dist and sync into Android assets
pnpm android:sync

# 2. Build debug APK
pnpm android:build

# Portable Gradle equivalent for custom JDK / Android SDK paths:
# (cd apps/mobile/android && JAVA_HOME=/path/to/jdk21 ANDROID_HOME=/path/to/Android/Sdk ./gradlew assembleDebug)
```

Output APK: `apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk`

### 6. Build Firefox WebExtension & Discord App (Optional)

```bash
# Firefox MV3 extension -> apps/firefox-extension/dist
ADSTRATICA_RELEASE_VERSION="0.1.0" \
ADSTRATICA_EXTENSION_UPDATE_URL="https://adstratica.example.com/api/v1/updates/feeds/firefox/updates.json" \
  pnpm --filter @adstratica/firefox-extension build

# Discord bot / user-install ingestion service -> services/discord-app/dist
pnpm --filter @adstratica/discord-app build
```

### 7. Build & Sign Cross-Platform OTA Release Bundle

`scripts/release-build.sh` builds all enabled targets (`server + copilot` tarball, Android `web-dist.zip` + `.apk`, Linux Tauri desktop AppImage (+ `.deb`), and Firefox `.xpi`), writes `SHA256SUMS`, and signs Ed25519 manifests into `releases/<channel>/`. Each run starts from empty `releases/<channel>/artifacts/*` folders so no stale artifact from an older version can be signed:

```bash
# 1. Generate a long-lived Ed25519 release signing keypair (keep ed25519.key offline/private!)
node apps/server/dist/modules/updates/releaseSignerCli.js keygen --out-dir "$HOME/.config/adstratica-release-keys"

# 2. Build and sign a production release bundle
./scripts/release-build.sh \
  --channel stable \
  --base-url "https://adstratica.example.com" \
  --signing-key "$HOME/.config/adstratica-release-keys/ed25519.key"

# For local testing without production keys, generate an ephemeral keypair:
./scripts/release-build.sh --channel stable --ephemeral-key
```

To distribute through GitHub Releases, add `--artifact-base-url "https://github.com/<owner>/<repo>/releases/download/v<version>"` (or `ADSTRATICA_ARTIFACT_BASE_URL`): artifact URLs in the signed manifests then point at the release assets, and every server/client feed hands those URLs to updaters unchanged. Upload all files under `releases/<channel>/` (artifacts, their `.sig`/`.sha256`/`.tauri.sig`, `release-manifest.json`, `SHA256SUMS`, `SHA256SUMS.sig`) as flat release assets.

Useful flags: `--version <semver>`, `--out-dir <dir>`, `--release-notes <text>`, `--android-version-code <n>`, `--artifact-base-url <https-url>`, `--skip-desktop`, `--skip-android`, `--skip-firefox`, `--no-bundle-desktop`.

Linux desktop: the AppImage is the signed desktop artifact (the only Linux package `tauri-plugin-updater` can replace in place; the Tauri feed advertises it under `linux-x86_64` and `linux-x86_64-appimage`). The `.deb` goes to `artifacts/extras/`: it is covered by `SHA256SUMS` but never offered by an update feed. `--no-bundle-desktop` ships only a raw binary tarball, which the updater cannot install (testing only).

Verify staged checksums and signatures at any time:

```bash
(cd releases/stable && sha256sum -c SHA256SUMS)
node apps/server/dist/modules/updates/releaseSignerCli.js verify-archive \
  --archive releases/stable/artifacts/server/adstratica-server-0.1.0.tar.gz \
  --signature releases/stable/artifacts/server/adstratica-server-0.1.0.tar.gz.sig \
  --sha256 releases/stable/artifacts/server/adstratica-server-0.1.0.tar.gz.sha256 \
  --public-key "$HOME/.config/adstratica-release-keys/ed25519.pub"
```

---

## Running the Server, Daemons & Extensions

### Development Mode (Hot Reload)

```bash
# Terminal 1: Fastify API server (http://127.0.0.1:3000)
pnpm dev:server

# Terminal 2: Vite dev server (http://localhost:5173, proxies /api and /ws to :3000)
pnpm dev:web
```

Launch the Linux desktop shell against the Vite dev server:

```bash
pnpm --filter @adstratica/desktop dev
```

### Production Mode (Single Node Process)

After running `pnpm build`, Fastify serves **both** `/api/v1/*` and the compiled web SPA from `apps/web/dist`:

```bash
HOST=127.0.0.1 \
PORT=3000 \
ADSTRATICA_PUBLIC_URL="https://adstratica.example.com" \
ADSTRATICA_DATA_DIR="$HOME/Adstratica/data" \
ADSTRATICA_VAULT_DIR="$HOME/Adstratica/vault" \
ADSTRATICA_CORS_ORIGINS="https://adstratica.example.com" \
node apps/server/dist/index.js
```

Verify liveness:

```bash
curl http://127.0.0.1:3000/api/v1/health
```

### Running & Syncing the Local Python Copilot Daemon

```bash
# Verify local PipeWire, whisper-server, model & agy CLI dependencies
PYTHONPATH=services/copilot python3 -m adstratica_copilot --check

# List active PipeWire output streams (e.g., Discord WEBRTC VoiceEngine)
PYTHONPATH=services/copilot python3 -m adstratica_copilot --list-apps

# Start the authenticated loopback HTTP/SSE daemon on 127.0.0.1:8765
PYTHONPATH=services/copilot python3 -m adstratica_copilot --daemon
```

To sync the repo package into a standalone `~/.local/share/ttrpg-copilot` installation used by `~/.local/bin/ttrpg-copilot`:

```bash
cp -a services/copilot/adstratica_copilot/. "$HOME/.local/share/ttrpg-copilot/adstratica_copilot/"
"$HOME/.local/bin/ttrpg-copilot" --check
```

### Running the Optional Discord App & Firefox WebExtension

- **Firefox WebExtension:** Load `apps/firefox-extension/dist/manifest.json` via `about:debugging#/runtime/this-firefox` (or host the signed `.xpi` through `/api/v1/updates/feeds/firefox/updates.json`). In Adstratica, open **Discord → Settings** (or call `POST /api/v1/discord/pairing-token`) to generate a pairing token and enter your server URL + token in the extension popup.
- **Discord App (`services/discord-app`):**
  ```bash
  DISCORD_BOT_TOKEN=... DISCORD_APPLICATION_ID=... DISCORD_GUILD_ID=... \
    pnpm --filter @adstratica/discord-app deploy-commands
  DISCORD_BOT_TOKEN=... DISCORD_APPLICATION_ID=... ADSTRATICA_API_URL=http://127.0.0.1:3000 \
    ADSTRATICA_BEARER_TOKEN=ads_... pnpm --filter @adstratica/discord-app start
  ```

---

## Production Hosting (`systemd --user`) & OTA Operations

### 1. Server Unit (`~/.config/systemd/user/adstratica-server.service`)

```ini
[Unit]
Description=Adstratica Personal Hub Server
After=network-online.target

[Service]
Type=simple
WorkingDirectory=%h/Adstratica/deployments/current
Environment=HOST=127.0.0.1
Environment=PORT=3000
Environment=ADSTRATICA_PUBLIC_URL=https://adstratica.example.com
Environment=ADSTRATICA_DATA_DIR=%h/Adstratica/data
Environment=ADSTRATICA_VAULT_DIR=%h/Adstratica/vault
Environment=ADSTRATICA_RELEASES_DIR=%h/Adstratica/data/releases
Environment=ADSTRATICA_CORS_ORIGINS=https://adstratica.example.com
Environment=ADSTRATICA_UPDATE_PUBLIC_KEY=<your-base64-ed25519-public-key>
# Optional: explicit secret key for encrypting Discord bot tokens at rest
# Environment=ADSTRATICA_SECRET_KEY=<long-random-secret>
ExecStart=/usr/bin/node %h/Adstratica/deployments/current/apps/server/dist/index.js
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
```

> If you run directly from the git checkout instead of symlinked OTA deployments, point `WorkingDirectory` and `ExecStart` to `/path/to/adstratica` and `/path/to/adstratica/apps/server/dist/index.js`.

### 2. Optional Copilot Daemon Unit (`~/.config/systemd/user/adstratica-copilot.service`)

```ini
[Unit]
Description=Adstratica Local Python Copilot Daemon
After=pipewire.service

[Service]
Type=simple
Environment=ADSTRATICA_COPILOT_HOST=127.0.0.1
Environment=ADSTRATICA_COPILOT_PORT=8765
Environment=ADSTRATICA_COPILOT_TOKEN_PATH=%h/.config/ttrpg-copilot/token
ExecStart=%h/.local/bin/ttrpg-copilot --daemon
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
```

### 3. Enable & Monitor Services

```bash
systemctl --user daemon-reload
systemctl --user enable --now adstratica-server.service
systemctl --user enable --now adstratica-copilot.service   # optional
journalctl --user -u adstratica-server.service -f
```

### 4. Staging & Applying Signed OTA Updates

1. By default the server checks the latest GitHub release (`ADSTRATICA_UPDATE_UPSTREAM_URL`). To serve a release yourself instead, set the upstream to `local://releases` and copy `releases/stable/` so it lands at `~/Adstratica/data/releases/stable/` (the server looks for `<ADSTRATICA_RELEASES_DIR>/<channel>/release-manifest.json` and `<channel>/artifacts/<platform>/<file>`).
2. Check for updates via **Settings → Updates** (or `POST /api/v1/updates/check`).
3. Apply a server + Copilot update via **Settings → Updates** (or `POST /api/v1/updates/server/apply` with `{ "confirm": true }`), or run `scripts/ota-apply.sh` directly:
   ```bash
   ./scripts/ota-apply.sh \
     --archive ~/Adstratica/data/releases/stable/artifacts/server/adstratica-server-0.2.0.tar.gz \
     --public-key "$HOME/.config/adstratica-release-keys/ed25519.pub" \
     --copilot-sync-dir "$HOME/.local/share/ttrpg-copilot"
   ```
   `ota-apply.sh` exits with:
   - `0` — signature/SHA-256 verified, SQLite backed up via `VACUUM INTO`, deployed atomically, and health checks passed.
   - `22` — rejected **before** modifying disk (bad signature, SHA-256 mismatch, missing key, or unsafe tar path/symlink).
   - `75` — restart or health check failed; previous release, Copilot directory, and SQLite snapshot were automatically restored.
4. Linux Tauri, Android Capacitor, and Firefox clients poll the public `/api/v1/updates/feeds/*` endpoints; no credentials are needed, and every downloaded artifact is signature-verified before install.

---

## First-Time Setup & Security (Cloudflare Tunnel)

1. **Create the Owner Account:** On first launch (`GET /api/v1/auth/status` returns `initialized: false`), open `http://127.0.0.1:3000` and complete initial owner setup (username, display name, strong password hashed with Argon2id). Once initialized, `/api/v1/auth/setup` permanently locks (`409`).
2. **Enable TOTP 2FA:** Open **Settings → Security**, enroll an authenticator app via QR code, save single-use backup codes safely, and confirm your 6-digit TOTP code before exposing the instance publicly.
3. **Configure Cloudflare Tunnel (`cloudflared`):**
   - Keep Adstratica bound strictly to `HOST=127.0.0.1` (and the Python Copilot daemon strictly on `127.0.0.1:8765` — **never** expose port `8765` through `cloudflared`).
   - Point your `cloudflared` ingress rule to `http://127.0.0.1:3000`:
     ```yaml
     ingress:
       - hostname: adstratica.example.com
         service: http://127.0.0.1:3000
       - service: http_status:404
     ```
   - Set `ADSTRATICA_PUBLIC_URL=https://adstratica.example.com` and `ADSTRATICA_CORS_ORIGINS=https://adstratica.example.com`.
   - Because `cloudflared` connects from loopback (`127.0.0.1`), Adstratica reads `CF-Connecting-IP` for per-client rate limiting and auth lockouts.
4. **Public Share Isolation:**
   - Mind Space public links are served exclusively under `/api/v1/public/shares/:slug` (and the SPA hash route `#/share/:slug`).
   - They use an isolated `RateLimiter` for burst limits and passphrase lockouts, and strip any private layers, unshared notes, or disabled card types (Calendar Cards, IT Diagrams, Manim snapshots, floating Z-notes) server-side.
   - Do **not** grant unauthenticated Cloudflare Access bypasses to `/api/v1/*` generally; if using Cloudflare Access in front of Adstratica, only bypass `/api/v1/public/shares/*` and `/api/v1/updates/feeds/*` + `/api/v1/updates/artifacts/*`, which are public by design: they only serve signed release metadata and artifacts, and the Firefox `update_url` baked into AMO-signed builds cannot carry a token.
5. **Client Connections:** Native Linux (Tauri), Android (Capacitor), and the Firefox WebExtension can point directly to `https://adstratica.example.com` using your owner credentials + TOTP code (or a scoped pairing/feed token).

---

## Running Tests

### TypeScript Unit & Integration Tests (Server + Web)

```bash
# Run everything (builds shared + server, then runs all Node server tests + Vitest web tests)
pnpm test

# Server unit & API tests only (141 tests across m1–m6 & m8)
pnpm build:shared && pnpm build:server && pnpm test:server

# Web React UI tests only (53 tests across 12 files, Vitest + jsdom)
pnpm test:web
```

> **Note:** `tests/unit/m5/mindspace-engines.test.ts`, Manim tests in `tests/unit/m8/manim.test.ts`, and PDF binary tests invoke `/usr/bin/bwrap` and headless `/usr/bin/chromium`, which require user namespaces on the host kernel.

### Python Copilot Daemon & Batch Audio Tests

```bash
# 14 unittest tests covering daemon auth, VAD, Whisper/agy, SSE & batch audio cleanup
python3 -m unittest discover -s services/copilot/tests -v
```

### 4-Tier Opaque-Box E2E Tests

See [`tests/e2e/README.md`](../tests/e2e/README.md) for the **268-test** Playwright + HTTP + CLI E2E harness (covering F1–F22, Tier 3 cross-feature, and Tier 4 end-to-end/security scenarios):

```bash
# Inspect full 268-test catalog
python3 tests/e2e/run_e2e.py --list

# Validate catalog & pytest collection without starting a live server
python3 tests/e2e/run_e2e.py --dry-run

# Run full E2E suite on host with Chromium/bwrap/live LLM enabled
ADSTRATICA_RUN_HOST_SANDBOX=1 ADSTRATICA_RUN_LIVE_LLM=1 python3 tests/e2e/run_e2e.py
```
