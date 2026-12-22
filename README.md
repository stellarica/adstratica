# Adstratica

**Adstratica** is a self-hosted, cross-platform personal operating system and knowledge hub designed to run on your own machine (and optionally expose securely over a **Cloudflare Tunnel**) with a single Fastify backend and unified **Web**, **Linux (Tauri v2)**, **Android (Capacitor)**, and **Firefox WebExtension** clients.

All notes, canvases, and diagrams remain human-readable on disk as portable **Markdown (`.md`)**, **JSON Canvas 1.0 (`.canvas`)**, and **Diagram (`.diagram.json`)** files synced live with SQLite (`node:sqlite` + FTS5).

---

## Core Modules

- **Mind Space:** Infinite-dimensional nested canvas with folders, invisible/shared cross-layer links, translucent ghost previews of deeper layers, freehand vector drawing, sticky/inline/full-file modes, stacked floating Z-notes, KaTeX & sandboxed TeX Live math, networkless `bwrap` multi-language code execution (`python`, `node`, `bash`, `ruby`, `lua`, `c`, `cpp`), sandboxed **Manim CE** animations (explicit per-block approval + poster frames embedded in PDF export), IT-standard SVG diagrams, bidirectional Calendar Event Cards, and offline headless-Chromium PDF export.
- **Publishing & Sharing:** Read-only public links for selected Mind Space layers (`/api/v1/public/shares/:slug`) with optional passphrase protection, expiration, rate-limiting/lockout, and toggles for Calendar Event Cards, IT Diagrams, Manim CE snapshots, and floating Z-notes—strictly isolating private vault/layer objects.
- **Unified Calendar & MiHogar-Core Two-Way Sync:** Bidirectional sync with MiHogar-Core Server (activities, weekly schedule blocks, lunch breaks, days off, tasks, recurring chores, 3D home layout sectors/locations, inventory with `PUBLIC`/`CAMOUFLAGED`/`HIDDEN` privacy masking, receipts, and purchase requests), plus Finance deadline and DID front-history overlays and 1-click Mind Space linking.
- **DID System Manager:** Simply Plural–compatible alter & subsystem management, co-fronting bar with interval preservation, switch timeline & analytics, vault-synced Markdown journals, internal system polls, and idempotent Simply Plural JSON import/export.
- **Relationships:** System/person network and ring graph modeling with DID self-sync, polycule/group memberships, centrality analytics, enclosed Mind Space layers, and JSON import/export (Adstratica & `polycul.es` formats).
- **Personal Finance:** Multi-currency ledger (CLP base with custom FX rates), atomic account balances, payment deadlines (`mark-done` auto-deduction), recurring rules, monthly category budgets, MiHogar receipt & barcode price import, and deterministic cash-flow forecasting.
- **Live Audio & AI Copilot:** Profile-driven real-time transcription (`whisper-server` GPU/Vulkan) + LLM notes, cues, entity extraction, Q&A, and session recaps (`agy` CLI — no separate Gemini API key required). Supports browser/mobile WebSocket PCM streaming, Linux PipeWire host capture (Mic + Discord), and **batch audio file uploads** (MP3/WAV/M4A/AAC/OGG/OPUS/FLAC/WebM up to 500 MiB) with automatic temporary-file cleanup.
- **Discord Ingestion:** Ingest messages via the **Firefox WebExtension** (`apps/firefox-extension`), **Discord App/Bot** (`services/discord-app`), or Discord Data Package `.zip` uploads (up to 100 MiB). Includes a validated query DSL with ReDoS guards, live autocomplete, SSE scan progress, `note_taking`/`knowledge_saving` Mind Space writes, and `person_profile_editing` review diffs into Relationships.
- **Signed OTA Updates & Packaging:** Ed25519-signed release bundles and SHA-256 verification across Server/Copilot (`scripts/ota-apply.sh` with `VACUUM INTO` backup and automatic rollback), Linux Tauri v2 desktop updater, Android Capacitor live web bundle + APK OTA, and Firefox WebExtension `updates.json` feed.
- **Security Built for Cloudflare Tunnel:** Single-owner Argon2id password auth, TOTP 2FA + single-use backup codes, SHA-256 hashed bearer tokens, loopback `CF-Connecting-IP` rate limiting & auth lockouts, isolated public-share rate limiting, strict CORS allowlisting, and security headers.

---

## Documentation

| Guide | Contents |
|---|---|
| **[API Reference](docs/API.md)** | Complete catalog of all `/api/v1/*` REST, WebSocket, and SSE endpoints (including Publishing, Relationships, Discord, Manim, Audio Upload, and Updates) plus the local Python Copilot daemon API (`127.0.0.1:8765`). |
| **[Directory Structure & Architecture](docs/DIRECTORY_STRUCTURE.md)** | Monorepo package map, backend/frontend module breakdown, extensions/services, scripts, test layout, and runtime disk storage paths. |
| **[Build, Run & Deployment Guide](docs/BUILD_AND_RUN.md)** | Prerequisites, environment variables, Manim venv setup, build steps (Server, Web, Linux Tauri, Android APK, Firefox WebExtension, Discord App, signed OTA bundles), hosting/`systemd` setup, Cloudflare Tunnel checklist, OTA rollout/rollback, and test commands. |
| **[E2E Test Suite Guide](tests/e2e/README.md)** | 4-tier opaque-box Pytest + Playwright E2E test harness (**268 tests** across F1–F22, T3, and T4). |

---

## Quick Start

### Prerequisites
- **Node.js `>= 22.12`** (uses built-in `node:sqlite`)
- **pnpm `12.x`** (`corepack enable`)

### Install & Build

```bash
pnpm install
pnpm build
```

### Run in Development (Hot Reload)

```bash
# Terminal 1 — Fastify API server on http://127.0.0.1:3000
pnpm dev:server

# Terminal 2 — Vite React UI on http://localhost:5173 (proxies /api and /ws to :3000)
pnpm dev:web
```

### Run in Production (Server + Built Web UI)

```bash
HOST=127.0.0.1 PORT=3000 node apps/server/dist/index.js
```

Open `http://127.0.0.1:3000` to create your owner account and enroll TOTP 2FA in **Settings → Security**.

---

## Common Scripts

| Command | Description |
|---|---|
| `pnpm build` | Build `@adstratica/shared`, `@adstratica/server`, and `@adstratica/web`. |
| `pnpm typecheck` | Type-check all workspace packages (`tsc --noEmit`). |
| `pnpm test` | Run all server (`node:test`, 141 tests) and web (`vitest`, 53 tests) unit/integration tests. |
| `pnpm dev:server` | Start backend in watch mode (`tsx watch`). |
| `pnpm dev:web` | Start Vite frontend dev server on port `5173`. |
| `pnpm --filter @adstratica/desktop build` | Build native Linux Tauri v2 desktop binary. |
| `pnpm android:sync && pnpm android:build` | Sync `apps/web/dist` into Capacitor and build Android debug APK. |
| `pnpm --filter @adstratica/firefox-extension build` | Build the Firefox WebExtension Discord bridge (`apps/firefox-extension/dist`). |
| `pnpm --filter @adstratica/discord-app build` | Compile the optional Discord bot/app (`services/discord-app/dist`). |
| `./scripts/setup-manim-venv.sh` | Create/update the isolated Manim CE Python venv (`~/.local/share/adstratica/manim-venv`). |
| `./scripts/release-build.sh --channel stable --signing-key <key>` | Build & Ed25519-sign a cross-platform OTA release bundle in `releases/stable/`. |
| `python3 -m unittest discover -s services/copilot/tests` | Run Python Copilot daemon & batch audio unit tests (14 tests). |
| `python3 tests/e2e/run_e2e.py` | Run the 4-tier Pytest + Playwright E2E suite (268 tests). |

---

## Repository Layout (At a Glance)

```text
adstratica/
├── packages/shared/          # Shared TypeScript DTOs, Discord DSL & Relationships analytics
├── apps/server/              # Fastify 5 API server, SQLite/FTS5, vault sync & module engines
├── apps/web/                 # React 19 + Vite + Tailwind + Three.js web client
├── apps/desktop/             # Tauri v2 native Linux desktop client (with OTA updater)
├── apps/mobile/              # Capacitor 7 Android client (with live bundle + APK OTA)
├── apps/firefox-extension/   # Firefox MV3 WebExtension Discord bridge
├── services/copilot/         # Stdlib Python Live Audio Copilot daemon (127.0.0.1:8765) & batch audio CLI
├── services/discord-app/     # Optional discord.js bot/user-install ingestion service
├── scripts/                  # setup-manim-venv.sh, release-build.sh & ota-apply.sh
├── releases/                 # Staged signed OTA release bundles & SHA256SUMS (generated)
├── tests/                    # Unit tests (tests/unit/) and 4-tier E2E suite (tests/e2e/)
└── docs/                     # API, Architecture, and Build/Run/Hosting documentation
```
