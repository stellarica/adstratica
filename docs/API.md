# Adstratica API Reference

Adstratica exposes a versioned JSON REST API (plus WebSocket and Server-Sent Events streams for Live Audio Copilot, Manim rendering, and Discord scan jobs) under `/api/v1` from the Fastify backend (`apps/server`), along with an optional loopback-only companion daemon (`services/copilot`, default `http://127.0.0.1:8765`).

---

## Table of Contents

1. [Conventions, Auth & Security](#conventions-auth--security)
2. [Health & Authentication (`/api/v1/health`, `/api/v1/auth`)](#health--authentication)
3. [Vault & Knowledge Graph (`/api/v1/vault`)](#vault--knowledge-graph)
4. [MiHogar-Core & 3D Home (`/api/v1/mihogar`)](#mihogar-core--3d-home)
5. [Unified Calendar (`/api/v1/calendar`)](#unified-calendar)
6. [DID System Manager (`/api/v1/did`)](#did-system-manager)
7. [Relationships (`/api/v1/relationships`)](#relationships)
8. [Personal Finance (`/api/v1/finance`)](#personal-finance)
9. [Mind Space (`/api/v1/mindspace`)](#mind-space)
10. [Publishing & Sharing (`/api/v1/publishing`, `/api/v1/public/shares`)](#publishing--sharing)
11. [Discord Ingestion (`/api/v1/discord`)](#discord-ingestion)
12. [Live Audio & AI Copilot (`/api/v1/copilot`)](#live-audio--ai-copilot)
13. [Updates & Signed OTA Feeds (`/api/v1/updates`)](#updates--signed-ota-feeds)
14. [Local Python Copilot Daemon (`127.0.0.1:8765`)](#local-python-copilot-daemon)

---

## Conventions, Auth & Security

- **Default Base URL:** `http://127.0.0.1:3000`
- **Content-Type:** `application/json` (except multipart audio uploads up to **500 MiB**, multipart Discord Data Package `.zip` uploads up to **100 MiB**, PDF export `application/pdf`, Manim media assets, OTA release downloads, and SSE `text/event-stream`).
- **Default JSON Body Limit:** 5 MiB (`5 * 1024 * 1024` bytes) on the Fastify server.
- **Authentication:**
  - **Public endpoints** (no token required): `GET /api/v1/health`, `GET /api/v1/auth/status`, `POST /api/v1/auth/setup`, `POST /api/v1/auth/login`, and read-only shared layer routes `GET /api/v1/public/shares/:slug` / `POST /api/v1/public/shares/:slug/unlock`.
  - **OTA feed endpoints** (`/api/v1/updates/feeds/*`, `/api/v1/updates/artifacts/:platform/:filename`): **public**. Every artifact is SHA-256 + Ed25519 signed and verified by clients before install. An optional owner session token (`ads_...`) or feed token (`ufeed_...`) via `Authorization: Bearer`, `X-Update-Token`, or `?token=` is propagated into locally served artifact URLs; missing, expired or invalid tokens are treated as anonymous, never rejected.
  - **All other `/api/v1/*` endpoints** require an owner session bearer token issued by `/auth/setup`, `/auth/login`, or `/discord/pairing-token`:
    ```http
    Authorization: Bearer ads_<base64url-token>
    ```
  - **WebSocket audio route** (`GET /api/v1/copilot/sessions/:id/audio` with `Upgrade: websocket`) also accepts `?token=ads_<token>` for browser WebSocket clients that cannot set custom headers.
  - Tokens are 32 random bytes (`ads_` prefix), stored as SHA-256 hashes in SQLite (`auth_sessions`) with timing-safe verification and a 30-day default TTL (pairing tokens default to 90 days, configurable 1–365 days).
- **Rate Limiting & Cloudflare Tunnel Compatibility:**
  - General API limit: **300 requests / minute** per client IP.
  - Auth endpoints (`/login`, `/password`, `/totp/confirm`, `/totp/disable`): **30 requests / minute** burst limit plus **15-minute lockout** after 5 failed attempts per user or 10 failed attempts per IP (`429 RATE_LIMITED` with `Retry-After`).
  - Public share routes (`/api/v1/public/shares/*`) use an **isolated `RateLimiter` instance** for burst limiting and per-slug passphrase lockout enforcement.
  - `CF-Connecting-IP` and `X-Forwarded-For` headers are honored **only** when the TCP socket connects from loopback (e.g., `cloudflared` running locally).
- **Security Headers:** Every response includes `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and `Cache-Control: no-store` on `/api/*`.
- **CORS:** Reflects `Origin` only for `localhost`, `127.0.0.1` (any port), `tauri://localhost`, `http(s)://tauri.localhost`, `capacitor://localhost`, and origins explicitly listed in `ADSTRATICA_CORS_ORIGINS`. SSE endpoints for Discord and Manim also allow `moz-extension://<uuid>` (Discord).
- **Error Envelope:**
  ```json
  {
    "error": "Human-readable error message",
    "code": "MACHINE_READABLE_CODE"
  }
  ```

---

## Health & Authentication

### Health

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/v1/health` | Public | Server liveness, version (`0.1.0`), `initialized` flag (whether an owner user exists), and `uptimeSec`. |

### Authentication (`/api/v1/auth`)

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/v1/auth/status` | Public | Returns `{ initialized, totpEnabled }` so clients know whether to show first-run setup or login. |
| `POST` | `/api/v1/auth/setup` | Public (once) | Creates the single owner account (`username`, `displayName`, `password`; Argon2id hashed) and returns an active session token. Fails with `409` once initialized. |
| `POST` | `/api/v1/auth/login` | Public | Authenticates with `username`, `password`, and optional `totpCode` or `backupCode` (when 2FA is enabled). Returns `{ token, expiresAtMs, user }`. |
| `GET` | `/api/v1/auth/me` | Bearer | Returns the authenticated owner profile (`id`, `username`, `displayName`, `totpEnabled`, `createdAtMs`). |
| `POST` | `/api/v1/auth/logout` | Bearer | Revokes the current session token. |
| `POST` | `/api/v1/auth/password` | Bearer | Changes the owner password (requires `currentPassword` and `newPassword`; revokes other active sessions). |
| `POST` | `/api/v1/auth/totp/enroll` | Bearer | Generates a new TOTP secret, `otpauth://` URI, QR code data URL, and single-use backup codes (pending confirmation). |
| `POST` | `/api/v1/auth/totp/confirm` | Bearer | Verifies a 6-digit TOTP code (`code`) to activate 2FA on the owner account. |
| `POST` | `/api/v1/auth/totp/disable` | Bearer | Disables TOTP 2FA after verifying `password` and a valid `totpCode` or `backupCode`. |

---

## Vault & Knowledge Graph

Prefix: `/api/v1/vault` (all routes require Bearer auth). Manages portable Markdown (`.md`), JSON Canvas 1.0 (`.canvas`), and IT diagram (`.diagram.json`) files stored on disk in `ADSTRATICA_VAULT_DIR` and indexed in SQLite + FTS5. Path traversal and symlink escapes outside the vault root are rejected.

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/v1/vault/notes` | Lists all indexed Markdown notes with frontmatter metadata, titles, tags, and hashes. |
| `GET` | `/api/v1/vault/notes/*` | Reads a single Markdown note by relative path (e.g., `/api/v1/vault/notes/Studies/LinearAlgebra.md`). |
| `PUT` | `/api/v1/vault/notes/*` | Creates or updates a Markdown note on disk and updates the SQLite/FTS5 index (supports optimistic conflict checks and conflict copies). |
| `DELETE` | `/api/v1/vault/notes/*` | Deletes a Markdown note from disk and removes it from the index. |
| `GET` | `/api/v1/vault/search?q=...` | Full-text FTS5 search across notes (diacritic-insensitive) returning ranked matches and snippets. |
| `GET` | `/api/v1/vault/canvases` | Lists all `.canvas` files in the vault. |
| `GET` | `/api/v1/vault/canvases/*` | Reads a `.canvas` file as parsed JSON Canvas 1.0 data. |
| `PUT` | `/api/v1/vault/canvases/*` | Writes or updates a `.canvas` file while preserving unknown JSON Canvas extension fields. |
| `DELETE` | `/api/v1/vault/canvases/*` | Deletes a `.canvas` file from disk and index. |
| `GET` | `/api/v1/vault/diagrams` | Lists all `.diagram.json` files in the vault. |
| `GET` | `/api/v1/vault/diagrams/*` | Reads a `.diagram.json` file by relative path. |
| `PUT` | `/api/v1/vault/diagrams/*` | Creates or updates a `.diagram.json` file in the vault. |
| `DELETE` | `/api/v1/vault/diagrams/*` | Deletes a `.diagram.json` file. |
| `GET` | `/api/v1/vault/links` | Returns the extracted `[[wikilink]]` graph across all vault notes. |
| `POST` | `/api/v1/vault/sync` | Triggers a manual bidirectional filesystem ↔ SQLite vault re-index. |
| `POST` | `/api/v1/vault/import-ttrpg` | Imports legacy Markdown campaign notes from `ADSTRATICA_TTRPG_DIR` (default `~/TTRPG`) into the vault. |

---

## MiHogar-Core & 3D Home

Prefix: `/api/v1/mihogar` (all routes require Bearer auth). Integrates two-way with a MiHogar-Core Server using Last-Write-Wins (`updatedAtMillis`), tombstones, 5 MiB request chunking, and offline `PENDING_UPLOAD` queuing. Local mutations respect MiHogar visibility modes (`PUBLIC`, `CAMOUFLAGED`, `HIDDEN`) and `READ_ONLY` home roles.

### Connection & Sync

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/v1/mihogar/health` | Module health check (`{ ok, module: "mihogar" }`). |
| `GET` | `/api/v1/mihogar/status` | Connection state, configured server URL, active `homeId`, user identity, and `lastSyncAtMs`. |
| `POST` | `/api/v1/mihogar/connect` | Connects to MiHogar-Core (`serverUrl`, `username`, `pin`, optional `homeId`). Handles `MUST_SET_PIN` flows and SSRF-guards URLs (blocks cloud metadata/link-local while allowing LAN/loopback). |
| `POST` | `/api/v1/mihogar/set-pin` | Completes first-time PIN setup on a MiHogar-Core account. |
| `POST` | `/api/v1/mihogar/disconnect` | Clears stored MiHogar-Core API credentials. |
| `GET` | `/api/v1/mihogar/homes` | Lists synced MiHogar homes with sector/storage/object counts. |
| `POST` | `/api/v1/mihogar/sync` | Runs two-way synchronization (`homeId`, `mode`) pushing `PENDING_UPLOAD` changes and pulling remote updates. |
| `GET` | `/api/v1/mihogar/homes/:homeId/model3d` | Returns the complete 3D home layout bundle (sectors, locations, inventory, receipts, price records, purchase requests). |

### 3D Home Sectors, Locations, Inventory & Shopping

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/v1/mihogar/sectors?homeId=...` | Lists 3D room/area sectors (`posX/Y/Z`, dimensions, ARGB `colorHex`, `rotYDeg`). |
| `POST` | `/api/v1/mihogar/sectors` | Creates a 3D sector (queued as `PENDING_UPLOAD`). |
| `PUT` / `PATCH` | `/api/v1/mihogar/sectors/:id` | Updates sector geometry, name, or color. |
| `DELETE` | `/api/v1/mihogar/sectors/:id?homeId=...` | Tombstones (`is_deleted = 1`) a sector. |
| `GET` | `/api/v1/mihogar/locations?homeId=...&sectorId=...&storageType=...` | Lists storage locations/compartments inside sectors (`AMBIENTE`, `REFRIGERADO`, `CONGELADO`, etc.). |
| `POST` | `/api/v1/mihogar/locations` | Creates a storage location relative to a sector. |
| `PUT` / `PATCH` | `/api/v1/mihogar/locations/:id` | Updates location geometry, sub-compartment, or storage type. |
| `DELETE` | `/api/v1/mihogar/locations/:id?homeId=...` | Tombstones a storage location. |
| `GET` | `/api/v1/mihogar/inventory?homeId=...&locationId=...` | Lists household inventory items (masking `CAMOUFLAGED` / hiding `HIDDEN` items per viewer). |
| `POST` | `/api/v1/mihogar/inventory` | Creates an inventory object. |
| `PUT` / `PATCH` | `/api/v1/mihogar/inventory/:id` | Updates inventory quantity, location, expiry, or visibility. |
| `DELETE` | `/api/v1/mihogar/inventory/:id?homeId=...` | Tombstones an inventory item. |
| `GET` | `/api/v1/mihogar/receipts?homeId=...` | Lists synced MiHogar past receipts (filtered for viewer privacy). |
| `GET` | `/api/v1/mihogar/price-records?homeId=...` | Lists synced store/barcode price history records. |
| `GET` | `/api/v1/mihogar/purchase-requests?homeId=...` | Lists household purchase requests. |
| `POST` | `/api/v1/mihogar/purchase-requests` | Creates a purchase request. |
| `PUT` / `PATCH` | `/api/v1/mihogar/purchase-requests/:id` | Updates a purchase request status or items. |
| `DELETE` | `/api/v1/mihogar/purchase-requests/:id?homeId=...` | Tombstones a purchase request. |

---

## Unified Calendar

Prefix: `/api/v1/calendar` (all routes require Bearer auth). Combines MiHogar two-way synced activities, days off, tasks, and recurring chores with read-only overlays for Finance deadlines and DID front history, plus Mind Space back-links (`linkedMindspaceRefs`).

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/v1/calendar/health` | Module health check (`{ ok, module: "calendar" }`). |
| `GET` | `/api/v1/calendar/schedule?from=YYYY-MM-DD&to=YYYY-MM-DD&homeId=...` | Resolves weekly recurring blocks, lunch-break splits, cross-midnight blocks, and day-off suspensions for a date range. |
| `GET` | `/api/v1/calendar/overlays?from=YYYY-MM-DD&to=YYYY-MM-DD` | Returns Finance deadlines (with `linkedMindspaceRefs`) and DID front switches (`didFrontHistory` / `didSwitches`) in range. |
| `GET` | `/api/v1/calendar/events?homeId=...&q=...` | Unified searchable list of all calendar items (`mihogar_activity`, `mihogar_task`, `mihogar_chore`, `mihogar_day_off`, `finance_deadline`) with `linkedMindspaceRefs`. |
| `GET` | `/api/v1/calendar/activities?homeId=...` | Lists activities (with `linkedMindspaceRefs`). |
| `GET` | `/api/v1/calendar/activities/:id?homeId=...` | Fetches a single activity by ID (with `linkedMindspaceRefs`). |
| `POST` | `/api/v1/calendar/activities` | Creates a calendar activity (`CLASS`, `WORK`, `EVENT`, optional weekly `blocksJson` & `lunchBreaksJson`). |
| `PUT` / `PATCH` | `/api/v1/calendar/activities/:id` | Updates an activity (marks `PENDING_UPLOAD`). |
| `DELETE` | `/api/v1/calendar/activities/:id?homeId=...` | Tombstones an activity. |
| `GET` | `/api/v1/calendar/days-off?homeId=...` | Lists full or partial days off (with `linkedMindspaceRefs`). |
| `GET` | `/api/v1/calendar/days-off/:id?homeId=...` | Fetches a single day off by ID. |
| `POST` | `/api/v1/calendar/days-off` | Creates a day off / leave override (`ALL`, `WORK`, `CLASS`, `EVENT`, or `SPECIFIC` activity). |
| `PUT` / `PATCH` | `/api/v1/calendar/days-off/:id` | Updates a day off. |
| `DELETE` | `/api/v1/calendar/days-off/:id?homeId=...` | Tombstones a day off. |
| `GET` | `/api/v1/calendar/tasks?homeId=...` | Lists calendar tasks (with `linkedMindspaceRefs`). |
| `GET` | `/api/v1/calendar/tasks/:id?homeId=...` | Fetches a single task by ID. |
| `POST` | `/api/v1/calendar/tasks` | Creates a task (`title`, `dueDateIso`, `priority`: `LOW` / `NORMAL` / `HIGH`). |
| `PUT` / `PATCH` | `/api/v1/calendar/tasks/:id` | Updates a task. |
| `POST` | `/api/v1/calendar/tasks/:id/complete` | Marks a task completed or incomplete (`{ isCompleted, homeId? }`). |
| `DELETE` | `/api/v1/calendar/tasks/:id?homeId=...` | Tombstones a task. |
| `GET` | `/api/v1/calendar/chores?homeId=...` | Lists household chores (with `linkedMindspaceRefs`). |
| `GET` | `/api/v1/calendar/chores/:id?homeId=...` | Fetches a single chore by ID. |
| `POST` | `/api/v1/calendar/chores` | Creates a recurring chore (`EVERY_N_DAYS`, `WEEKLY_DAYS`, or `ONCE`). |
| `PUT` / `PATCH` | `/api/v1/calendar/chores/:id` | Updates a chore. |
| `POST` | `/api/v1/calendar/chores/:id/complete` | Logs chore completion (`{ completedDateIso, doneByUserId?, doneByName?, homeId? }`), appends to history (capped at 20), and recalculates `nextDueDateIso`. |
| `DELETE` | `/api/v1/calendar/chores/:id?homeId=...` | Tombstones a chore. |

---

## DID System Manager

Prefix: `/api/v1/did` (all routes require Bearer auth). Simply Plural–compatible system management with co-fronting interval preservation, analytics, vault-synced Markdown journals, internal system polls, and round-trip Simply Plural JSON import/export.

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/v1/did/health` | Module health check (`{ ok, module: "did" }`). |
| `GET` | `/api/v1/did/alters?subsystemId=...&includeArchived=...&q=...` | Lists system members (alters) with pronouns, roles, colors, avatars, subsystems, and custom fields. |
| `POST` | `/api/v1/did/alters` | Creates an alter profile. |
| `GET` | `/api/v1/did/alters/:id` | Fetches a single alter profile. |
| `PUT` / `PATCH` | `/api/v1/did/alters/:id` | Updates an alter profile. |
| `DELETE` | `/api/v1/did/alters/:id` | Deletes an alter and cleans up active front references. |
| `GET` | `/api/v1/did/subsystems` | Lists subsystems / groups. |
| `POST` | `/api/v1/did/subsystems` | Creates a subsystem. |
| `GET` | `/api/v1/did/subsystems/:id` | Fetches a subsystem. |
| `PUT` / `PATCH` | `/api/v1/did/subsystems/:id` | Updates a subsystem. |
| `DELETE` | `/api/v1/did/subsystems/:id` | Deletes a subsystem. |
| `GET` | `/api/v1/did/custom-fields` | Lists custom alter field definitions. |
| `POST` | `/api/v1/did/custom-fields` | Creates a custom field definition. |
| `PUT` | `/api/v1/did/custom-fields/:id` | Updates a custom field definition. |
| `DELETE` | `/api/v1/did/custom-fields/:id` | Deletes a custom field definition. |
| `GET` | `/api/v1/did/custom-fronts` | Lists custom front states (e.g., Blurry, Dissociated). |
| `POST` | `/api/v1/did/custom-fronts` | Creates a custom front state. |
| `PUT` | `/api/v1/did/custom-fronts/:id` | Updates a custom front state. |
| `DELETE` | `/api/v1/did/custom-fronts/:id` | Deletes a custom front state. |
| `GET` | `/api/v1/did/front` | Returns the current active front / co-fronting members and custom statuses. |
| `POST` | `/api/v1/did/front` | Sets the exact current front set (closing previous intervals and starting new ones). |
| `POST` | `/api/v1/did/front/add` | Adds a member or custom front to the active co-front without disturbing existing fronters' start timestamps. |
| `POST` | `/api/v1/did/front/remove` | Removes a single member or custom front from the active co-front. |
| `GET` | `/api/v1/did/switches` (alias `/history`) | Lists front switch history (supports date-range and member query filters). |
| `POST` | `/api/v1/did/switches` | Logs a historical or active switch entry. |
| `PUT` / `PATCH` | `/api/v1/did/switches/:id` | Edits a switch entry's timestamps, members, or status note. |
| `DELETE` | `/api/v1/did/switches/:id` | Deletes a switch entry. |
| `GET` | `/api/v1/did/analytics?from=...&to=...` | Computes front duration totals, percentages, co-front statistics, and switch counts in range. |
| `GET` | `/api/v1/did/journals?memberId=...&tag=...&includePrivate=...` | Lists fronter-tagged journal entries (also mirrored as Markdown notes in the vault). |
| `POST` | `/api/v1/did/journals` | Creates a journal entry and writes it to the vault + FTS5 index. |
| `GET` | `/api/v1/did/journals/:id` | Fetches a single journal entry. |
| `PUT` / `PATCH` | `/api/v1/did/journals/:id` | Updates a journal entry and syncs the vault Markdown file. |
| `DELETE` | `/api/v1/did/journals/:id` | Deletes a journal entry and removes its vault Markdown file. |
| `GET` | `/api/v1/did/polls` | Lists internal system polls with options and vote tallies. |
| `POST` | `/api/v1/did/polls` | Creates a single-choice or multi-choice system poll. |
| `GET` | `/api/v1/did/polls/:id` | Fetches a single poll. |
| `PUT` / `PATCH` | `/api/v1/did/polls/:id` | Updates poll metadata or closed status. |
| `POST` | `/api/v1/did/polls/:id/vote` | Casts or updates an alter's vote on a poll. |
| `DELETE` | `/api/v1/did/polls/:id` | Deletes a poll. |
| `POST` | `/api/v1/did/import/simply-plural` | Idempotently imports a Simply Plural JSON export (supports array and object-map formats). |
| `GET` | `/api/v1/did/export/simply-plural` | Exports system data in canonical Simply Plural–compatible JSON format. |

---

## Relationships

Prefix: `/api/v1/relationships` (all routes require Bearer auth). Models systems, individual people, system members (with optional self-system sync from the DID module), directed/undirected typed relationship edges with bidirectional affinity levels, polycule/group memberships, centrality metrics (computed in `@adstratica/shared`), enclosed Mind Space layers, and Adstratica / `polycul.es` JSON import/export.

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/v1/relationships/health` | Module health check (`{ ok, module: "relationships" }`). |
| `GET` | `/api/v1/relationships/graph?ensureSelf=1` | Returns the complete graph (entities, members, edges, groups, memberships, centrality analytics). |
| `POST` | `/api/v1/relationships/self/sync-did` | Synchronizes the `isSelf` system entity and its members from the DID module. |
| `GET` | `/api/v1/relationships/entities` | Lists all `system` and `person` entities. |
| `POST` | `/api/v1/relationships/entities` | Creates a `system` or `person` entity (`kind`, `name`, `affinityLevel`, `pronouns`, `description`, `notes`, `color`, `avatarUrl`, `isSelf`, `didSyncEnabled`, `metadata`). |
| `GET` | `/api/v1/relationships/entities/:id` | Fetches a single entity. |
| `PUT` / `PATCH` | `/api/v1/relationships/entities/:id` | Updates an entity. |
| `DELETE` | `/api/v1/relationships/entities/:id` | Deletes an entity. |
| `POST` | `/api/v1/relationships/entities/:id/mindspace` | Creates or returns the enclosed Mind Space layer linked to an entity. |
| `GET` | `/api/v1/relationships/members?systemEntityId=...` | Lists system members (optionally filtered by `systemEntityId`). |
| `POST` | `/api/v1/relationships/members` | Creates a member inside a system entity (`systemEntityId`, `name`, `affinityLevel`, `pronouns`, `role`, `didMemberId`, etc.). |
| `GET` | `/api/v1/relationships/members/:id` | Fetches a single system member. |
| `PUT` / `PATCH` | `/api/v1/relationships/members/:id` | Updates a system member. |
| `DELETE` | `/api/v1/relationships/members/:id` | Deletes a system member. |
| `GET` | `/api/v1/relationships/edges` | Lists all relationship edges. |
| `POST` | `/api/v1/relationships/edges` | Creates a typed relationship edge between entities and/or members (`relationshipType`, `directed`, `sourceToTargetAffinity`, `targetToSourceAffinity`, `label`, `status`, `tags`, `weight`, etc.). |
| `GET` | `/api/v1/relationships/edges/:id` | Fetches a single relationship edge. |
| `PUT` / `PATCH` | `/api/v1/relationships/edges/:id` | Updates an edge. |
| `DELETE` | `/api/v1/relationships/edges/:id` | Deletes an edge. |
| `GET` | `/api/v1/relationships/groups` | Lists polycule/relationship groups. |
| `POST` | `/api/v1/relationships/groups` | Creates a group (`label`, `color`, `description`). |
| `PUT` / `PATCH` | `/api/v1/relationships/groups/:id` | Updates a group. |
| `DELETE` | `/api/v1/relationships/groups/:id` | Deletes a group. |
| `GET` | `/api/v1/relationships/memberships?groupId=...` | Lists group memberships. |
| `POST` | `/api/v1/relationships/memberships` | Adds an entity (or member) to a group (`groupId`, `entityId`, optional `memberId`). |
| `DELETE` | `/api/v1/relationships/memberships/:id` | Removes a membership by ID. |
| `POST` | `/api/v1/relationships/memberships/remove` | Removes a membership by composite key (`groupId`, `entityId`, optional `memberId`). |
| `GET` | `/api/v1/relationships/export?format=adstratica|polycules` | Exports the graph in native Adstratica JSON or `polycul.es` format. |
| `POST` | `/api/v1/relationships/import?replace=0|1` | Imports Adstratica or `polycul.es` JSON (`replace=1` clears existing graph first). |

---

## Personal Finance

Prefix: `/api/v1/finance` (all routes require Bearer auth). Multi-currency ledger (CLP base currency with configurable FX rates), atomic account balance tracking, payment deadlines, recurring rules, monthly budgets, MiHogar receipt/price import, and deterministic cash-flow forecasting.

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/v1/finance/health` | Module health check (`{ ok, module: "finance" }`). |
| `GET` | `/api/v1/finance/summary` | Net worth in CLP, total liquid balance, upcoming unpaid deadlines, and monthly income/expense totals. |
| `GET` | `/api/v1/finance/fx-rates` | Lists configured currency exchange rates to CLP. |
| `PUT` | `/api/v1/finance/fx-rates` | Sets or updates a currency's `rateToClp` (`{ currency, rateToClp }`). |
| `GET` | `/api/v1/finance/accounts` | Lists financial accounts with native balance and CLP equivalent. |
| `POST` | `/api/v1/finance/accounts` | Creates an account (`name`, `type`, `currency`, `balance` / `balanceClp`, optional `exchangeRate`). |
| `PUT` / `PATCH` | `/api/v1/finance/accounts/:id` | Updates account metadata or balance. |
| `DELETE` | `/api/v1/finance/accounts/:id` | Deletes an account (cascading dependent links cleanly). |
| `GET` | `/api/v1/finance/transactions` | Lists ledger transactions (supports `accountId`, `type`, `category`, `from`, `to` filters). |
| `POST` | `/api/v1/finance/transactions` | Records an income, expense, or transfer and atomically updates account balance(s). |
| `DELETE` | `/api/v1/finance/transactions/:id` | Deletes a transaction, reverses its balance impact, and cleans up deadline/receipt links. |
| `POST` | `/api/v1/finance/import/mihogar` | Imports MiHogar synced receipts & price records into Finance (with deduplication and privacy filtering). |
| `GET` | `/api/v1/finance/prices?barcodeEan=...&storeName=...&q=...` | Searches imported MiHogar store/barcode price records. |
| `GET` | `/api/v1/finance/receipts` | Lists imported MiHogar receipts. |
| `GET` | `/api/v1/finance/deadlines?isPaid=...&from=...&to=...` | Lists payment deadlines. |
| `POST` | `/api/v1/finance/deadlines` | Creates a payment deadline (`title`, `amount` / `amountClp`, `currency`, `dueDateIso`, optional `accountId`). |
| `PUT` / `PATCH` | `/api/v1/finance/deadlines/:id` | Updates an unpaid deadline (rejects edits to already-paid deadlines with `409 ALREADY_PAID`). |
| `DELETE` | `/api/v1/finance/deadlines/:id` | Deletes a payment deadline. |
| `POST` | `/api/v1/finance/deadlines/:id/mark-done` | Atomically marks a deadline paid, creates an expense transaction, and deducts from the linked account (`409` if already paid). |
| `GET` | `/api/v1/finance/recurring` | Lists scheduled recurring income/expense rules. |
| `POST` | `/api/v1/finance/recurring` | Creates a recurring rule (`daily`, `weekly`, `monthly`, `yearly`, with `anchorDay` preservation). |
| `PUT` / `PATCH` | `/api/v1/finance/recurring/:id` | Updates a recurring rule. |
| `DELETE` | `/api/v1/finance/recurring/:id` | Deletes a recurring rule. |
| `POST` | `/api/v1/finance/recurring/:id/run` | Executes a single recurring rule immediately and advances `nextRunDateIso`. |
| `POST` | `/api/v1/finance/recurring/process-due` | Atomically executes all due recurring rules up to today. |
| `GET` | `/api/v1/finance/budgets?month=YYYY-MM` | Lists monthly category budgets with live spent amounts and overspend calculations. |
| `POST` | `/api/v1/finance/budgets` | Creates a category budget limit. |
| `PATCH` | `/api/v1/finance/budgets/:id` | Updates a budget limit or category. |
| `DELETE` | `/api/v1/finance/budgets/:id` | Deletes a budget. |
| `GET` | `/api/v1/finance/forecast?days=30` | Computes daily projected balances incorporating recurring inflows/outflows and unpaid deadlines. |

---

## Mind Space

Prefix: `/api/v1/mindspace` (all routes require Bearer auth). Infinite-dimensional nested canvas workspace backed by portable JSON Canvas 1.0 (`.canvas`) files, Markdown full-file expansions, cross-layer/invisible links, ghost previews, freehand vector drawings, stacked floating Z-notes, TeX Live compilation, sandboxed code execution, **sandboxed Manim CE rendering**, IT diagrams, Calendar bidirectional cards, and offline PDF export.

### Layers, Nodes, Edges & Cross-Layer Links

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/v1/mindspace/health` | Module health check (`{ ok, module: "mindspace" }`). |
| `GET` | `/api/v1/mindspace/layers?ensureDefault=1` | Lists all Mind Space layers (nested hierarchy + virtual folders). |
| `GET` | `/api/v1/mindspace/layers/:id` | Returns a full `MindspaceLayerBundle`: layer metadata, breadcrumbs, hydrated nodes (with `calendarEvent` & `linkedCalendarEvents`), edges, cross-layer links, ghost previews, vector drawings, floating Z-notes, and calendar links. |
| `POST` | `/api/v1/mindspace/layers` | Creates a layer (optional `parentLayerId`, `folder` / `folderPath`). |
| `PUT` / `PATCH` | `/api/v1/mindspace/layers/:id` | Updates layer metadata (`name`, `parentLayerId` with cycle detection `409`, `folderPath`, `globalNotesVisible`). |
| `DELETE` | `/api/v1/mindspace/layers/:id` | Cascade-deletes a layer and its objects/canvas file. |
| `GET` | `/api/v1/mindspace/nodes?layerId=...` | Lists nodes (hydrated with live calendar metadata) and ghost previews. |
| `GET` | `/api/v1/mindspace/nodes/:id` | Fetches a single hydrated node. |
| `POST` | `/api/v1/mindspace/nodes` | Creates a canvas node (`text`, `file`, `link`, `group`; `displayMode`: `sticky` / `inline` / `full-file`; optional `childLayerId`, `showGhostPreview`, `extra`). |
| `PUT` / `PATCH` | `/api/v1/mindspace/nodes/:id` | Updates node coordinates, size, text, display mode, portal links, or `extra` (preserves unknown JSON Canvas fields). |
| `DELETE` | `/api/v1/mindspace/nodes/:id` | Deletes a node and cleans up attached edges, links, Z-notes, and calendar links. |
| `GET` | `/api/v1/mindspace/edges?layerId=...` | Lists same-layer edges. |
| `POST` | `/api/v1/mindspace/edges` | Creates a directed/undirected edge between two nodes. |
| `PUT` / `PATCH` | `/api/v1/mindspace/edges/:id` | Updates an edge label, color, or endpoints. |
| `DELETE` | `/api/v1/mindspace/edges/:id` | Deletes an edge. |
| `GET` | `/api/v1/mindspace/links?layerId=...&nodeId=...` | Lists cross-layer links (including `visibility: "invisible"` shared-layer links). |
| `POST` | `/api/v1/mindspace/links` | Creates a cross-layer link (`fromLayerId`, `fromNodeId`, `toLayerId`, `toNodeId`, `visibility`, `isShared`, `sharedEntity`). |
| `DELETE` | `/api/v1/mindspace/links/:id` | Deletes a cross-layer link. |

### Drawings, Floating Z-Notes & Vault Note Creation

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/v1/mindspace/drawings?layerId=...` | Lists freehand vector strokes on a layer. |
| `POST` | `/api/v1/mindspace/drawings` | Persists a vector drawing stroke (`points`, `color`, `width`, `opacity`, `zIndex`). |
| `DELETE` | `/api/v1/mindspace/drawings/:id` | Deletes a drawing stroke. |
| `GET` | `/api/v1/mindspace/znotes?layerId=...` (alias `/notes`) | Lists stacked floating Z-notes/addendums attached to nodes, full files, or other Z-notes. |
| `POST` | `/api/v1/mindspace/znotes` | Creates a floating Z-note (`targetType`, `targetId`, `x`, `y`, `zIndex`, `content`, `color`, `visible`). |
| `PUT` / `PATCH` | `/api/v1/mindspace/znotes/:id` (alias `/notes/:id`) | Updates Z-note position, text, visibility toggle, or stacking order (`bringToFront`, `sendToBack`, `zIndex`). |
| `DELETE` | `/api/v1/mindspace/znotes/:id` (alias `/notes/:id`) | Deletes a Z-note (cascading nested child notes). |
| `POST` | `/api/v1/mindspace/notes` | Creates a new Markdown note file in the vault and places it as a linked node on a Mind Space layer (or creates a Z-note if Z-note fields are passed). |

### LaTeX, Code Execution, Manim CE, Calendar Bridge, Diagrams & PDF Export

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/v1/mindspace/latex/compile` | Compiles a full TeX Live document (`pdflatex`, `xelatex`, or `lualatex`, `outputFormat`: `svg` / `pdf`) inside an isolated `bwrap` sandbox with a 4-layer package allowlist, primitive blocker (`\write18`, `\input`, `\directlua`, etc.), and SHA-256 disk cache. |
| `POST` | `/api/v1/mindspace/code/execute` | Executes a code block inside a networkless `bwrap` sandbox (`--unshare-net`, read-only OS mounts, ephemeral `/tmp`, memory & timeout caps). Requires explicit `{ approved: true, codeHash: "<sha256>" }`. Supported languages: `python`, `node`/`js`, `bash`/`sh`, `ruby`, `lua`, `c`, `cpp`. |
| `GET` | `/api/v1/mindspace/manim/status` | Reports whether `bwrap`, `ffmpeg`, and the isolated Manim CE venv are available, plus queue/cache limits. |
| `POST` | `/api/v1/mindspace/manim/render` | Submits a Manim CE scene render inside a networkless `bwrap` sandbox. **Requires `{ approved: true }`** (`403 APPROVAL_REQUIRED` otherwise). Returns job status or cached media metadata. |
| `GET` | `/api/v1/mindspace/manim/jobs/:jobId` | Returns current Manim render job state, progress, logs, and `cacheKey`. |
| `GET` (SSE) | `/api/v1/mindspace/manim/jobs/:jobId/events` | Server-Sent Events stream emitting `snapshot`, progress, `completed`, `failed`, and `cancelled` events. |
| `POST` | `/api/v1/mindspace/manim/jobs/:jobId/cancel` | Cancels a queued or running Manim render job. |
| `GET` | `/api/v1/mindspace/manim/media/:cacheKey?variant=media|poster` | Streams the rendered animation (supports HTTP `Range` / `206 Partial Content`) or its poster frame (`variant=poster`). `cacheKey` must be a 64-char lowercase hex SHA-256 digest. |
| `POST` | `/api/v1/mindspace/layers/:layerId/calendar-nodes` | Places an existing calendar item (`sourceKind`, `sourceId`) **or** creates a new MiHogar/Finance event (`createEvent`) and places it as a portable JSON Canvas 1.0 Calendar Event Card on `:layerId`, with optional `linkedNodeIds`. |
| `PUT` / `PATCH` | `/api/v1/mindspace/calendar-nodes/:nodeId` | Propagates title, date/time, notes, or completion toggles from a Mind Space Calendar Card back to MiHogar (`sync_state = 'PENDING_UPLOAD'`) or Finance deadlines (atomic account deduction; returns `409 ALREADY_PAID` when re-completing a paid deadline). Returns `409 ARCHIVED_CALENDAR_EVENT` for deleted/tombstoned events. |
| `GET` | `/api/v1/mindspace/calendar-links` | Lists calendar ↔ Mind Space links (filterable by `layerId`, `nodeId`, `sourceKind`, `sourceId`). |
| `POST` | `/api/v1/mindspace/calendar-links` | Links any calendar event to an existing Mind Space node, layer, or vault note. |
| `DELETE` | `/api/v1/mindspace/calendar-links/:id` | Deletes a calendar link by ID. |
| `DELETE` | `/api/v1/mindspace/calendar-links` | Deletes calendar links matching query parameters (`sourceKind`, `sourceId`, optional `nodeId`/`layerId`). |
| `POST` | `/api/v1/mindspace/layers/:layerId/diagrams` | Creates an IT-standard vector diagram (`.diagram.json` in vault + portable canvas node on `:layerId`). |
| `PUT` / `PATCH` | `/api/v1/mindspace/diagrams/:nodeId` | Updates a diagram's shapes, connectors, viewport, and vault file. |
| `POST` | `/api/v1/mindspace/export/pdf` | Renders a selection, single layer, or multiple layers (with linked full-file expansions, calendar cards, diagrams, **Manim poster frames**, KaTeX/TeX Live math, and per-note/global Z-note visibility toggles) to a PDF binary via headless Chromium with strict offline CSP (`default-src 'none'`). Never executes code blocks. |

---

## Publishing & Sharing

### Owner Management (`/api/v1/publishing`, Bearer auth)

Publishes read-only snapshots of selected Mind Space layers without exposing private layers, vault notes outside the share, or owner API credentials.

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/v1/publishing/health` | Module health check (`{ ok, module: "publishing" }`). |
| `GET` | `/api/v1/publishing/shares?layerId=...` | Lists published shares (optionally filtered by `layerId`). |
| `POST` | `/api/v1/publishing/shares` | Creates a share (`layerId`, optional `title`, `description`, `slug`, `passphrase`, `isPublished`, `allowFloatingNotes`, `includeCalendarCards`, `includeDiagrams`, `includeManimSnapshots`, `expiresAtMs`). |
| `PATCH` / `PUT` | `/api/v1/publishing/shares/:id` | Updates share metadata, visibility flags, expiration, published state, or passphrase (`null` removes passphrase). |
| `DELETE` | `/api/v1/publishing/shares/:id` | Deletes/revokes a published share. |

### Public Read-Only Access (`/api/v1/public/shares`, Unauthenticated)

Protected by an isolated `RateLimiter` (burst limit + per-slug passphrase lockout).

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/v1/public/shares/:slug` | Resolves a published share payload (accepts optional `X-Share-Passphrase` header when passphrase-protected). Strips unshared/private objects according to the share's inclusion flags. |
| `POST` | `/api/v1/public/shares/:slug/unlock` | Unlocks a passphrase-protected share with `{ passphrase }` and returns the read-only layer payload. |

---

## Discord Ingestion

Prefix: `/api/v1/discord` (all routes require Bearer auth; pairing tokens issued via `/pairing-token` work for the Firefox WebExtension and Discord App). Bot tokens are encrypted at rest with AES-256-GCM (`ADSTRATICA_SECRET_KEY` or `<dataDir>/.discord-secret.key`).

Supported modes: `note_taking`, `knowledge_saving`, `person_profile_editing`, `ttrpg_mode`, `custom`.

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/v1/discord/health` | Module health check (`{ ok, module: "discord" }`). |
| `GET` | `/api/v1/discord/config` | Returns Discord integration settings (never leaks plaintext bot token). |
| `PUT` | `/api/v1/discord/config` | Updates bot token, application ID, guild/user-install flags, default mode/profile/note/layer, and `autoApplyProfileDiffs`. |
| `POST` | `/api/v1/discord/pairing-token` | Mints a scoped session bearer token (`label`, `ttlDays`, 1–365) for pairing the Firefox WebExtension or `services/discord-app`. |
| `GET` | `/api/v1/discord/catalog?kind=...` | Lists synced Discord catalog entries (`guild`, `channel`, `thread`, `dm`, `user`) and autocomplete dictionary. |
| `POST` | `/api/v1/discord/catalog/sync` | Upserts guild/channel/thread/dm/user entries from the extension or bot. |
| `POST` | `/api/v1/discord/dsl/validate` | Parses and validates a query DSL expression (including structural RegExp AST ReDoS checks) and returns the equivalent GUI filter tree. |
| `POST` | `/api/v1/discord/dsl/autocomplete` | Returns cursor-aware autocomplete completions for the query DSL against the synced catalog. |
| `GET` | `/api/v1/discord/rules` | Lists saved Discord scan rules. |
| `POST` | `/api/v1/discord/rules` | Creates a scan rule (`name`, `queryDsl`, `mode`, optional `profileId`, `targetNotePath`, `targetLayerId`, `autoApplyProfileDiffs`, `enabled`). |
| `PUT` / `PATCH` | `/api/v1/discord/rules/:id` | Updates a scan rule. |
| `DELETE` | `/api/v1/discord/rules/:id` | Deletes a scan rule. |
| `POST` | `/api/v1/discord/ingest` | Ingests a normalized batch of Discord messages (`source`: `discord_app` / `firefox_extension` / `data_package_zip` / `manual`, `messages[]`). |
| `POST` | `/api/v1/discord/ingest/zip` | Ingests a Discord Data Package `.zip` via `multipart/form-data` (up to 100 MiB) or JSON `{ zipBase64 }` with strict inflated-byte budget enforcement against zip bombs (`413`). |
| `GET` | `/api/v1/discord/jobs?limit=50` | Lists recent ingestion/scan jobs. |
| `GET` | `/api/v1/discord/jobs/:id` | Fetches a single scan job. |
| `GET` (SSE) | `/api/v1/discord/jobs/:id/events` | Server-Sent Events stream for live scan job progress (use `:id = all` to subscribe to all jobs). |
| `GET` | `/api/v1/discord/proposals?status=...` | Lists `person_profile_editing` diff proposals (`pending`, `approved`, `rejected`, `applied`). |
| `POST` | `/api/v1/discord/proposals/:id/approve` | Approves and applies a profile diff proposal to the matching Phase 8 Relationships entity or system member. |
| `POST` | `/api/v1/discord/proposals/:id/reject` | Rejects a profile diff proposal. |

---

## Live Audio & AI Copilot

Prefix: `/api/v1/copilot` (all routes require Bearer auth; WebSocket route also supports `?token=...`). Use-case-agnostic live audio transcription (`whisper-server` GPU/Vulkan) + LLM analysis (`agy` CLI) with built-in profiles (`TTRPG Session`, `Lecture / Class`, `Meeting / Standup`, `General Notes`) and custom user profiles. Raw audio chunks are processed **strictly in memory** in streaming mode, and **batch audio uploads** delete all temporary files in a `finally` block upon completion, failure, or cancellation.

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/v1/copilot/health` | Checks server module health, local Copilot daemon reachability, `whisper-server` status, and `agy` binary availability. |
| `GET` | `/api/v1/copilot/config` | Returns configured daemon URL, token path, Whisper URL, `agy` binary path, and default models. |
| `PUT` / `POST` | `/api/v1/copilot/config` (aliases `/settings`) | Updates Copilot runtime configuration in SQLite. |
| `GET` | `/api/v1/copilot/profiles` | Lists built-in and custom Copilot analysis profiles. |
| `POST` | `/api/v1/copilot/profiles` | Creates a custom Copilot profile (system prompt, output sections, entity types, speaker labels, model). |
| `PUT` | `/api/v1/copilot/profiles/:id` | Updates a custom profile. |
| `DELETE` | `/api/v1/copilot/profiles/:id` | Deletes a custom profile. |
| `POST` | `/api/v1/copilot/context/collect` | Collects vault Markdown notes from configured folders / frontmatter markers within a `maxChars` budget. |
| `POST` | `/api/v1/copilot/entities/dedupe` | Deduplicates extracted entity candidates against existing vault notes and YAML `aliases`. |
| `GET` | `/api/v1/copilot/sessions` | Lists Copilot sessions. |
| `POST` | `/api/v1/copilot/sessions` | Starts a new Copilot session (`profileId`, `title`, `language`, `audioSource`: `client_stream` or `pipewire_host`, `vaultNotePath`, `contextFolders`, `vadThreshold`). |
| `GET` | `/api/v1/copilot/sessions/:id` | Fetches full session state (status, transcripts, notes Markdown, cues, detected entities, recap, `activeJob`). |
| `POST` | `/api/v1/copilot/sessions/:id/upload-audio` | Multipart upload (up to **500 MiB**) to transcribe & analyze an audio file (`MP3`, `WAV`, `M4A`, `AAC`, `OGG`, `OPUS`, `FLAC`, `WebM`) inside an existing session. Validates with `ffprobe` + 1 s `ffmpeg` decode check and returns `202` with batch job info. |
| `POST` | `/api/v1/copilot/analyze-audio` | Auto-creates a session and runs batch audio upload analysis (`profileId`, `language`, `title`, `targetNotePath`, `layerId`, `contextFolder`, `contextPaths`, `maxChunkSec`). Validates audio before creating the SQLite session. |
| `GET` | `/api/v1/copilot/sessions/:id/jobs/:jobId` | Returns batch audio job progress (`decoding`, `transcribing`, `analyzing`, `recapping`, `done`, `cancelled`, `failed`). |
| `GET` | `/api/v1/copilot/jobs/:jobId` | Convenience lookup for a batch audio job by ID. |
| `POST` / `DELETE` | `/api/v1/copilot/sessions/:id/jobs/:jobId/cancel` (and `DELETE .../jobs/:jobId`, `POST /jobs/:jobId/cancel`) | Cancels an active batch audio job and cleans up temporary files. |
| `GET` (WS) | `/api/v1/copilot/sessions/:id/audio` | **WebSocket** binary audio stream (`16 kHz` mono `s16le` PCM or WAV frames) -> in-memory VAD -> Whisper -> transcript events. |
| `POST` | `/api/v1/copilot/sessions/:id/audio` | HTTP fallback for streaming an audio chunk (`application/octet-stream`, `audio/wav`, `audio/pcm`, or base64 JSON). |
| `POST` | `/api/v1/copilot/sessions/:id/flush` | Flushes buffered transcript lines to `agy` (Gemini), extracts notes/cues/entities, and writes marker-bounded sections (`<!-- ADSTRATICA:COPILOT_NOTES:START/END -->`) into the target vault note. |
| `GET` | `/api/v1/copilot/sessions/:id/cues` | Lists live cues / recommendations for a session. |
| `PATCH` | `/api/v1/copilot/sessions/:id/cues/:cueId` | Pins (appending into the vault session note) or updates a cue. |
| `DELETE` | `/api/v1/copilot/sessions/:id/cues/:cueId` | Dismisses a cue. |
| `POST` | `/api/v1/copilot/sessions/:id/entities/:entityId/create-node` | Creates a vault stub note (with YAML frontmatter & aliases) and optional Mind Space node for a detected entity. |
| `POST` | `/api/v1/copilot/sessions/:id/ask` | Sends a mid-session ad-hoc question (`{ question, contextText? }`) to the active Copilot conversation. |
| `POST` | `/api/v1/copilot/sessions/:id/recap` | Generates a full end-of-session structured recap (optionally using a higher-tier recap model) and writes it to the session note. |
| `POST` | `/api/v1/copilot/sessions/:id/stop` | Stops an active session cleanly and closes PipeWire/streaming workers. |
| `GET` (SSE) | `/api/v1/copilot/sessions/:id/events` | **Server-Sent Events** stream emitting typed events: `status`, `progress`, `transcript`, `notes`, `cues`, `entities`, `ask`, `recap`, `error`. |

---

## Updates & Signed OTA Feeds

Prefix: `/api/v1/updates`. Manages Ed25519-signed release manifests, SHA-256 verification, downgrade protection (`409 DOWNGRADE_NOT_ALLOWED` / `ALREADY_UP_TO_DATE`), server self-updates via `scripts/ota-apply.sh`, and signed client update feeds.

### Administration Endpoints (Owner Bearer Auth)

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/v1/updates/health` | Module health check (`{ ok, module: "updates" }`). |
| `GET` | `/api/v1/updates/status` | Returns active update channel (`stable` / `beta`), upstream URL, configured Ed25519 public key, latest checked manifest, and available updates per platform. |
| `PUT` / `PATCH` | `/api/v1/updates/config` | Updates `channel`, `upstreamUrl`, `publicKeyBase64`, or `autoCheckEnabled`. |
| `POST` | `/api/v1/updates/check` | Checks the configured upstream source (`local://releases` or HTTPS URL) and verifies manifest signatures. |
| `POST` | `/api/v1/updates/server/apply` | Triggers a verified server + Copilot OTA update via `scripts/ota-apply.sh` (`confirm: true`, optional `createBackup`, `targetVersion`, `archivePath`). Rejects downgrades/same-version before creating backups. |
| `GET` | `/api/v1/updates/history?limit=50` | Lists update check/apply/rollback audit records. |
| `POST` | `/api/v1/updates/feed-token` | Issues a time-bounded HMAC-SHA256 feed token (`ttlHours`, 1–2160, default 168) for native updater clients. |

### Client Feed & Artifact Endpoints (Public)

No authentication required. An optional token (`Authorization: Bearer <token>`, `X-Update-Token: <token>`, or `?token=<token>`) is honoured if valid. When the signed release manifest points at external artifact URLs (e.g. GitHub Releases), feeds pass those URLs through unchanged so clients download directly from there.

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/v1/updates/feeds/tauri?currentVersion=...` | Tauri v2 updater JSON manifest (returns `204` when already up to date). |
| `GET` | `/api/v1/updates/feeds/tauri/:target/:arch/:currentVersion` | Standard Tauri v2 parameterized updater endpoint. |
| `GET` | `/api/v1/updates/feeds/android` | Android Capacitor OTA manifest (live `web-dist.zip` bundle + signed APK metadata; `204` when up to date). |
| `GET` | `/api/v1/updates/feeds/firefox/updates.json` | Firefox WebExtension self-hosted `updates.json` manifest. |
| `GET` | `/api/v1/updates/artifacts/:platform/:filename` | Streams a SHA-256 + Ed25519 verified release artifact with `X-Artifact-Sha256` and `X-Artifact-Signature` response headers. |

---

## Local Python Copilot Daemon

The optional Python companion daemon (`services/copilot`, launched via `python3 -m adstratica_copilot --daemon` or `ttrpg-copilot --daemon`) binds strictly to **`127.0.0.1:8765`** and requires a `0600`-permission bearer token from `~/.config/ttrpg-copilot/token` (override via `ADSTRATICA_COPILOT_TOKEN_PATH`) on **every** endpoint:

```http
Authorization: Bearer <contents-of-token-file>
```

| Method | Path | Description |
|---|---|---|
| `GET` | `/health` | Daemon liveness, active session count, and `audioFilesWritten` invariant (`0`). |
| `GET` | `/profiles` | Lists daemon profiles. |
| `POST` | `/profiles` | Creates a daemon profile. |
| `PUT` | `/profiles/:id` | Updates a daemon profile. |
| `DELETE` | `/profiles/:id` | Deletes a daemon profile. |
| `GET` | `/sessions` | Lists active/stopped daemon sessions. |
| `POST` | `/sessions` | Creates a daemon session (`client_stream` or Linux `pipewire_host` capture for mic + Discord/app audio). |
| `POST` | `/sessions/:id/audio` | Submits an in-memory PCM/WAV chunk for VAD + `whisper-server` transcription. |
| `POST` | `/sessions/:id/flush` | Sends buffered transcript lines to `agy` CLI and emits `notes`, `cues`, and `entities` SSE events. |
| `POST` | `/sessions/:id/ask` | Asks a mid-session question via `agy`. |
| `POST` | `/sessions/:id/recap` | Generates an end-of-session Markdown recap via `agy`. |
| `POST` | `/sessions/:id/stop` | Stops the session and terminates any `pw-record` / PipeWire linker threads cleanly. |
| `GET` (SSE) | `/sessions/:id/events` | Server-Sent Events stream (`status`, `transcript`, `notes`, `cues`, `entities`, `ask`, `recap`, `error`). |
