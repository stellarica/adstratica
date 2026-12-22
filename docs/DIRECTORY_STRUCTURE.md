# Directory Structure & Architecture

Adstratica is a `pnpm` monorepo combining a TypeScript/Fastify backend server, a React + Vite web application, native Linux (Tauri v2) and Android (Capacitor) clients, a Firefox MV3 WebExtension, a stdlib-only Python Live Audio Copilot daemon/CLI, an optional `discord.js` ingestion service, release/OTA scripts, and unit + opaque-box E2E test suites.

---

## Top-Level Layout

```text
adstratica/
├── package.json                # Root workspace scripts (build, typecheck, test, desktop, android)
├── pnpm-workspace.yaml         # Workspace packages: packages/*, apps/*, services/*
├── tsconfig.base.json          # Shared TypeScript compiler settings
├── README.md                   # Project overview and quick start
├── docs/                       # Project documentation
│   ├── API.md                  # Complete REST, WebSocket, SSE & Copilot daemon reference
│   ├── BUILD_AND_RUN.md        # Build instructions, env vars, hosting, OTA & Cloudflare Tunnel
│   └── DIRECTORY_STRUCTURE.md  # This document
├── packages/
│   └── shared/                 # @adstratica/shared — canonical TypeScript DTOs, DSL & analytics
├── apps/
│   ├── server/                 # @adstratica/server — Fastify 5 + node:sqlite backend & SPA host
│   ├── web/                    # @adstratica/web — React 19 + Vite + Tailwind + Three.js frontend
│   ├── desktop/                # @adstratica/desktop — Tauri v2 native Linux shell + OTA updater
│   ├── mobile/                 # @adstratica/mobile — Capacitor 7 Android wrapper + OTA plugin
│   └── firefox-extension/      # @adstratica/firefox-extension — MV3 Discord bridge extension
├── services/
│   ├── copilot/                # Python 3 stdlib Live Audio Copilot daemon & batch audio CLI
│   └── discord-app/            # @adstratica/discord-app — Optional discord.js bot/user-install service
├── scripts/
│   ├── setup-manim-venv.sh     # Creates isolated Manim CE Python venv
│   ├── release-build.sh        # Builds & Ed25519-signs cross-platform OTA release bundles
│   └── ota-apply.sh            # Verifies, backs up (VACUUM INTO), deploys & rolls back server OTA
├── releases/                   # Generated signed OTA bundles (releases/<channel>/SHA256SUMS, artifacts/)
└── tests/
    ├── unit/                   # Node.js built-in test runner suites (m1–m6, m8; 141 tests)
    └── e2e/                    # 4-tier opaque-box Pytest + Playwright E2E suite (268 tests)
```

---

## Packages & Applications

### `packages/shared/` (`@adstratica/shared`)

Shared TypeScript interfaces, parsers, and pure graph analytics consumed by `apps/server`, `apps/web`, `apps/firefox-extension`, and `services/discord-app`.

```text
packages/shared/src/
├── index.ts                  # Barrel export for all domain types & helpers
├── discord/
│   └── queryDsl.ts           # Query DSL parser, GUI filter bridge, autocomplete & ReDoS AST guard
├── relationships/
│   ├── centrality.ts         # Graph centrality metrics
│   └── perspective.ts        # Perspective / ego-graph projection helpers
└── types/
    ├── auth.ts               # Auth status, login/setup, user profile, TOTP enrollment
    ├── calendar.ts           # Unified calendar events, overlays, Mind Space back-links
    ├── copilot.ts            # Profiles, sessions, cues, entities, audio upload jobs, SSE payloads
    ├── diagram.ts            # IT-standard vector diagram shapes, connectors & vault schema
    ├── did.ts                # Alters, subsystems, custom fields/fronts, switches, journals, polls, Simply Plural
    ├── discord.ts            # Catalog, rules, normalized messages, scan jobs, proposals, config
    ├── finance.ts            # Accounts, FX rates, transactions, deadlines, recurring rules, budgets, forecast
    ├── mihogar.ts            # MiHogar-Core sync payloads, 3D sectors/locations, inventory, receipts, calendar DTOs
    ├── mindspace.ts          # Layers, JSON Canvas nodes/edges, links, ghosts, drawings, Z-notes, Manim, PDF/LaTeX/code
    ├── publishing.ts         # Published share metadata, flags & public snapshot payloads
    ├── relationships.ts      # Entities, system members, typed edges, groups, memberships & import/export DTOs
    └── updates.ts            # Release manifest, artifact entries, channel/config & OTA feed DTOs
```

### `apps/server/` (`@adstratica/server`)

Fastify 5 HTTP/WebSocket backend backed by Node's built-in `node:sqlite` (`WAL` mode + FTS5) and a live filesystem-synced vault. When `apps/web/dist` exists, the server also serves the compiled web SPA directly.

```text
apps/server/src/
├── index.ts                    # Fastify app factory (buildServer), middleware, CORS, security headers, SPA fallback & CLI entrypoint
├── config.ts                   # Environment variable resolution (PORT, HOST, ADSTRATICA_* paths & version)
├── db/
│   ├── index.ts                # SQLite initialization, PRAGMAs, and per-module schema registration
│   └── coreSchema.ts           # Users, auth_sessions, auth_totp, vault_notes, FTS5 tables, canvases & diagrams
├── auth/
│   ├── password.ts             # Argon2id password hashing & verification
│   ├── totp.ts                 # RFC 6238 TOTP generation, verification & single-use backup codes
│   ├── tokens.ts               # Bearer token generation (ads_*), SHA-256 hashing & requireAuth hook
│   ├── rateLimit.ts            # General + auth burst rate limiting, lockouts & loopback CF-Connecting-IP resolution
│   └── routes.ts               # /api/v1/auth/* endpoints
├── security/
│   └── urlGuard.ts             # SSRF protection for outbound MiHogar / Copilot URLs
├── vault/
│   ├── markdown.ts             # YAML frontmatter, [[wikilink]] extraction & Markdown parsing
│   ├── canvas.ts               # JSON Canvas 1.0 serialization preserving unknown extension fields
│   ├── ttrpg.ts                # Importer for legacy ~/TTRPG Markdown campaign folders
│   ├── syncService.ts          # Bidirectional filesystem <-> SQLite sync, fs.watch & conflict copies
│   └── routes.ts               # /api/v1/vault/* endpoints
└── modules/
    ├── mihogar/
    │   ├── schema.ts           # MiHogar homes, 3D sectors/locations, inventory, receipts, calendar tables
    │   ├── client.ts           # MiHogar-Core HTTP client, 5 MiB request chunking & auth handling
    │   ├── syncEngine.ts       # Two-way LWW sync, tombstones, privacy masking & offline queue
    │   ├── scheduleEngine.ts   # Weekly recurrence, blocks, lunch-break splits & day-off evaluation
    │   └── routes.ts           # /api/v1/mihogar/* and /api/v1/calendar/* endpoints
    ├── did/
    │   ├── schema.ts           # Alters, subsystems, custom fields/fronts, switches, journals & polls tables
    │   ├── repository.ts       # Co-front interval logic, vault-synced journals & CRUD queries
    │   ├── analytics.ts        # Front duration & percentage calculations
    │   ├── simplyPlural.ts     # Idempotent Simply Plural JSON import & canonical round-trip export
    │   └── routes.ts           # /api/v1/did/* endpoints
    ├── relationships/
    │   ├── schema.ts           # Entities, system members, typed edges, groups & memberships tables
    │   ├── service.ts          # Graph CRUD, DID self-sync, enclosed Mind Space layer & JSON import/export
    │   └── routes.ts           # /api/v1/relationships/* endpoints
    ├── finance/
    │   ├── schema.ts           # Accounts, FX rates, transactions, deadlines, recurring rules, budgets & receipts
    │   ├── service.ts          # Atomic balance ledger, deadline mark-done, recurring execution & budgets
    │   ├── mihogarImport.ts    # Deduplicated MiHogar receipt & barcode price record importer
    │   ├── forecast.ts         # Deterministic multi-day cash-flow projection engine
    │   └── routes.ts           # /api/v1/finance/* endpoints
    ├── mindspace/
    │   ├── schema.ts           # Layers, nodes, edges, cross-layer links, drawings, Z-notes & calendar links
    │   ├── service.ts          # Layer hierarchy, cycle guards, ghost previews, .canvas sync & diagram nodes
    │   ├── calendarBridge.ts   # Bidirectional Calendar <-> Mind Space hydration, tombstones & two-way edits
    │   ├── latex.ts            # Sandboxed TeX Live compiler (4-layer allowlist, primitive guard & cache)
    │   ├── sandbox.ts          # Networkless bubblewrap (bwrap) multi-language code executor with SHA-256 approval
    │   ├── manim.ts            # Sandboxed Manim CE renderer (bwrap, explicit approval, job queue, LRU cache & poster frames)
    │   ├── pdfExport.ts        # Headless Chromium offline PDF renderer with strict CSP, diagrams, Calendar cards & Manim posters
    │   └── routes.ts           # /api/v1/mindspace/* endpoints
    ├── publishing/
    │   ├── schema.ts           # Published shares table (slugs, passphrase hashes, inclusion flags, expiry)
    │   ├── service.ts          # Snapshot resolution & strict private-object stripping
    │   └── routes.ts           # Owner /api/v1/publishing/* & isolated public /api/v1/public/shares/* routes
    ├── discord/
    │   ├── schema.ts           # Discord config, catalog, scan rules, jobs & profile diff proposals tables
    │   ├── crypto.ts           # AES-256-GCM encryption for bot tokens at rest
    │   ├── zipParser.ts        # Discord Data Package ZIP parser with inflated-byte budget guard
    │   ├── agyPipeline.ts      # agy CLI extraction for notes, knowledge & person_profile_editing diffs
    │   ├── service.ts          # Catalog sync, rule CRUD, message/ZIP ingestion, SSE hub & proposal apply
    │   └── routes.ts           # /api/v1/discord/* endpoints
    ├── copilot/
    │   ├── schema.ts           # Profiles, sessions, transcripts, notes log, cues, entities & config tables
    │   ├── daemonClient.ts     # Bridge to local 127.0.0.1:8765 daemon, whisper-server & agy CLI
    │   ├── audioUpload.ts      # Streaming multipart upload (500 MiB), ffprobe/ffmpeg validation & batch worker cleanup
    │   ├── contextCollector.ts # Token-budgeted vault context assembly from folders & frontmatter
    │   ├── entityDedupe.ts     # Vault note name + alias deduplication
    │   ├── markerWriter.ts     # Safe marker-bounded Markdown note updates (preserves manual edits)
    │   └── routes.ts           # /api/v1/copilot/* REST, audio upload, WebSocket audio & SSE event endpoints
    └── updates/
        ├── schema.ts           # updates_config & updates_history tables
        ├── service.ts          # Ed25519/SHA-256 verification, downgrade guard, feed tokens & ota-apply.sh runner
        ├── releaseSignerCli.ts # CLI for keygen, manifest signing & archive verification
        └── routes.ts           # Owner /api/v1/updates/* & feed-token-gated /feeds/* + /artifacts/* endpoints
```

### `apps/web/` (`@adstratica/web`)

Single-page React 19 + Vite + Tailwind CSS application shared across the web browser, Linux desktop (Tauri), and Android (Capacitor) clients.

```text
apps/web/src/
├── main.tsx                # React entrypoint
├── App.tsx                 # Hash-based router (#/mindspace, #/relationships, #/discord, etc.) + PublicShareView
├── index.css               # Theme tokens and Tailwind styles
├── api/
│   ├── client.ts           # Authenticated fetch wrapper, vault & auth API helpers
│   ├── nativeUpdaters.ts   # Tauri v2 & Capacitor Android OTA updater client bridges
│   └── tokenStorage.ts     # Server origin & bearer token persistence (localStorage)
├── shell/
│   ├── AppLayout.tsx       # Responsive sidebar + top bar + command palette shell
│   ├── AuthGate.tsx        # First-run setup wizard, password + TOTP/backup login gate
│   ├── CommandPalette.tsx  # Quick navigation & search palette
│   ├── SettingsView.tsx    # Password, TOTP 2FA, server origin, theme & updates settings
│   ├── UpdatesSettingsPanel.tsx # OTA channel, feed token, check/apply controls & update history
│   ├── Sidebar.tsx         # Module navigation rail
│   └── Theme.tsx           # Light/dark theme provider
└── modules/
    ├── registry.ts         # Ordered list of active UI modules
    ├── mindspace/          # Infinite canvas, nested layers, Z-notes, drawings, LaTeX, code runner, ManimBlockPlayer, PDF dialog, calendar cards
    ├── publishing/         # ShareLayerModal & read-only PublicShareView
    ├── diagrams/           # IT-standard SVG diagram editor, stencils & inline renderer
    ├── calendar/           # Day/Week/Month/Tasks/Chores calendar, Finance/DID overlays & Mind Space drawer
    ├── mihogar/            # Three.js 3D home layout viewport, sector/location/inventory editor & sync settings
    ├── did/                # Co-front bar, alters/subsystems, switch timeline/analytics, journals, polls & Simply Plural import/export
    ├── relationships/      # NetworkGraphView, RingGraphView, EntityInspectorDrawer, GroupControlsBar & ImportExportModal
    ├── finance/            # Net worth dashboard, accounts, FX rates, transactions, deadlines, recurring, budgets & forecast chart
    ├── discord/            # DiscordWorkspace, QueryFilterBuilder, ProfileReviewQueue & API client
    └── copilot/            # Live audio capture (Web Audio -> WS PCM), batch audio upload, SSE feed, cues, entities, ask bar & settings
```

### `apps/desktop/` (`@adstratica/desktop`)

Native Linux desktop application built with **Tauri v2**, embedding `apps/web/dist` directly with a strict CSP, Wayland/X11 window configuration, and **Tauri updater plugin** (`plugins.updater` in `tauri.conf.json`, exposing `desktop_check_update` and `desktop_install_and_restart` commands).

```text
apps/desktop/
├── package.json
└── src-tauri/
    ├── Cargo.toml
    ├── capabilities/default.json
    ├── tauri.conf.json     # Product metadata, CSP, updater pubkey/endpoints, frontendDist -> ../../web/dist
    ├── icons/              # Application icons
    └── src/
        ├── main.rs         # Binary entrypoint
        └── lib.rs          # Tauri runtime & OTA updater commands
```

### `apps/mobile/` (`@adstratica/mobile`)

Native Android application built with **Capacitor 7**, bundling `apps/web/dist` into `android/` with a custom Ed25519-verified **OTA live bundle + APK updater plugin**.

```text
apps/mobile/
├── package.json
├── capacitor.config.ts     # App ID (com.stellarica.adstratica), webDir -> ../web/dist
└── android/
    └── app/src/main/java/com/stellarica/adstratica/
        ├── MainActivity.java
        └── ota/
            ├── AdstraticaOtaPlugin.java  # Capacitor bridge for live bundle & APK updates
            ├── Ed25519Verifier.java      # Native Ed25519 + SHA-256 verification
            └── OtaBundleManager.java     # Live web-dist.zip staging, activation & rollback
```

### `apps/firefox-extension/` (`@adstratica/firefox-extension`)

Firefox Manifest V3 WebExtension providing browser-side Discord authentication bridging, message fetching, user enrichment, and Data Package `.zip` upload to Adstratica.

```text
apps/firefox-extension/
├── package.json
├── public/manifest.json
├── scripts/buildExtension.mjs  # Builds popup, background.js (ESM), content.js (IIFE) & optional update_url/version
└── src/
    ├── background/index.ts
    ├── content/discordAuthBridge.ts
    ├── popup/                  # PopupApp.tsx, main.tsx, popup.css
    └── services/               # AdstraticaBridgeService, DataPackageZipService, MessageFetchService, UserDataEnrichmentService
```

### `services/copilot/`

Zero-external-dependency Python 3 package providing the **loopback HTTP/SSE companion daemon** (`--daemon`, `127.0.0.1:8765`), the **standalone Linux PipeWire CLI** (`ttrpg-copilot`), and the **batch audio file processor** (`batch_audio.py`).

```text
services/copilot/
├── adstratica_copilot/
│   ├── __init__.py
│   ├── __main__.py         # Enables `python3 -m adstratica_copilot`
│   ├── cli.py              # CLI argument parser, PipeWire capture loop, `--daemon`, `--check`, `--list-apps`
│   ├── config.py           # Defaults, env resolution, audio framing & Whisper hallucination filter
│   ├── daemon.py           # ThreadingHTTPServer REST/SSE daemon with in-memory VAD queue
│   ├── audio.py            # PipeWire pw-record workers, WirePlumber app linker, PCM/WAV helpers & MP3 mixer
│   ├── batch_audio.py      # Subprocess batch transcription/analysis worker (deletes temp audio on finish)
│   ├── whisper_client.py   # Local whisper-server (Vulkan GPU) lifecycle & transcription HTTP client
│   ├── llm_agy.py          # Antigravity (`agy`) CLI wrapper, JSON schema prompt & Markdown fallback
│   ├── profiles.py         # Built-in & custom Copilot profiles persistence
│   └── token_auth.py       # 0600 bearer token generation and timing-safe verification
└── tests/
    ├── test_copilot_daemon.py  # Daemon auth, VAD, Whisper/agy & SSE tests
    └── test_batch_audio.py     # Batch audio chunking, decoding & cleanup tests
```

### `services/discord-app/` (`@adstratica/discord-app`)

Optional `discord.js` bot / user-install ingestion service that registers slash commands, fetches Discord history within rate-limit guards, and posts normalized batches to `/api/v1/discord/ingest`.

```text
services/discord-app/
├── package.json
└── src/
    ├── index.ts            # Bot entrypoint & interaction handlers
    ├── config.ts           # DISCORD_* & ADSTRATICA_* env resolution
    ├── commands.ts         # Slash command definitions
    ├── deployCommands.ts   # Registers slash commands with Discord API
    ├── autocomplete.ts     # Command option autocomplete
    ├── fetcher.ts          # Rate-limited Discord message pagination
    └── adstraticaClient.ts # Authenticated HTTP client for Adstratica /api/v1/discord/*
```

### `tests/`

```text
tests/
├── unit/
│   ├── m1/   # Auth, Argon2id/TOTP, rate limits, HTTP/WS hardening, vault sync & security
│   ├── m2/   # Schedule engine, MiHogar 3D geometry math & MiHogar two-way sync connector
│   ├── m3/   # DID system CRUD, co-fronting, UI helpers & Simply Plural round-trip
│   ├── m4/   # Finance ledger atomicity, FX rates, deadlines, recurring, budgets & forecast
│   ├── m5/   # Mind Space layers/canvas/links, TeX Live guard, bwrap code sandbox & PDF export security
│   ├── m6/   # Copilot profiles, audio WS streaming, marker writer, entity dedupe & daemon bridge
│   └── m8/   # v0.2 suites: calendar-mindspace, diagrams, manim, publishing, discord-dsl-and-ingest,
│             # relationships-api, relationships-centrality, copilot-audio-upload, updates
└── e2e/      # Opaque-box 4-tier Pytest + Playwright test harness (268 tests; see tests/e2e/README.md)
```

---

## Runtime Data Layout (On Disk)

By default, the server stores persistent state outside the repository under `~/Adstratica` (all paths are configurable via environment variables):

```text
~/Adstratica/
├── data/
│   ├── adstratica.db              # SQLite database (WAL mode: -wal / -shm alongside)
│   ├── .discord-secret.key        # 0600 AES-256-GCM key for Discord bot tokens (if ADSTRATICA_SECRET_KEY unset)
│   ├── backups/                   # Pre-OTA SQLite VACUUM INTO snapshots (0600)
│   ├── releases/                  # Default ADSTRATICA_RELEASES_DIR for local://releases OTA bundles
│   └── deployments/               # Default ADSTRATICA_INSTALL_DIR (releases/ + current symlink for ota-apply.sh)
└── vault/                         # Portable human-readable workspace (Obsidian/JSON-Canvas compatible)
    ├── *.md                       # Notes, DID journals, Copilot session notes & entity stubs
    ├── mindspace/*.canvas         # JSON Canvas 1.0 layer files
    └── diagrams/*.diagram.json    # IT-standard vector diagrams

~/.local/share/adstratica/
└── manim-venv/                    # Isolated Manim CE Python virtual environment

~/.local/share/ttrpg-copilot/
├── adstratica_copilot/            # Synced standalone Copilot package (run via ~/.local/bin/ttrpg-copilot)
└── models/                        # whisper-cpp GGML models

~/.config/ttrpg-copilot/
├── token                          # 0600 bearer token shared between server and local Python Copilot daemon
└── profiles.json                  # Custom profiles stored by the Python daemon
```
