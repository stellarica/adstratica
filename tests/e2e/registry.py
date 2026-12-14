"""Central catalog metadata and coverage invariants for all 180 Adstratica E2E tests."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Iterable, Sequence


ALL_FEATURES: tuple[str, ...] = tuple(f"F{i}" for i in range(1, 15))


@dataclass(frozen=True)
class TestCaseMeta:
    """Metadata describing a planned opaque-box E2E test case."""

    test_id: str
    tier: int
    feature: str
    title: str
    modality: str
    description: str

    @property
    def features(self) -> tuple[str, ...]:
        return tuple(part.strip() for part in self.feature.split(",") if part.strip())


def _m(
    test_id: str,
    tier: int,
    feature: str,
    title: str,
    modality: str,
    description: str,
) -> TestCaseMeta:
    return TestCaseMeta(
        test_id=test_id,
        tier=tier,
        feature=feature,
        title=title,
        modality=modality,
        description=description,
    )


TEST_CATALOG: tuple[TestCaseMeta, ...] = (
    # =========================================================================
    # F1: Owner Auth & Cloudflare Tunnel Security (Tier 1: 5, Tier 2: 6)
    # =========================================================================
    _m("F1-T1-01", 1, "F1", "Health Endpoint & Public Unauthenticated Surface", "HTTP",
       "GET /api/v1/health returns 200 OK with required security headers and no auth."),
    _m("F1-T1-02", 1, "F1", "Owner Password Login & 256-bit Bearer Token Issuance", "HTTP+DOM",
       "Argon2id login issues >=256-bit Bearer token, /auth/me returns 200, UI shows app-shell."),
    _m("F1-T1-03", 1, "F1", "Optional TOTP 2FA Enrollment, Challenge & Login Verification", "HTTP+DOM",
       "Setup TOTP secret + backup codes, enable, enforce 2FA step on re-login with pyotp."),
    _m("F1-T1-04", 1, "F1", "Logout Token Revocation", "HTTP",
       "POST /api/v1/auth/logout immediately revokes token so subsequent protected calls return 401."),
    _m("F1-T1-05", 1, "F1", "Protected Route Enforcement Matrix", "HTTP",
       "Unauthenticated requests across all module prefixes return 401 without stack trace leaks."),
    _m("F1-T2-01", 2, "F1", "CF-Connecting-IP Per-IP Rate Limiting (429)", "HTTP",
       "Repeated failed logins from CF-Connecting-IP A trigger 429 while CF-Connecting-IP B succeeds."),
    _m("F1-T2-02", 2, "F1", "Invalid & Tampered Bearer Tokens + Forged X-User-Id Header", "HTTP",
       "Bit-flipped, empty, Basic auth, and forged X-User-Id headers all return 401."),
    _m("F1-T2-03", 2, "F1", "Invalid & Expired TOTP Codes + Backup Code Single-Use", "HTTP",
       "Wrong/stale TOTP codes return 401; backup code works once and fails on reuse."),
    _m("F1-T2-04", 2, "F1", "Oversized Auth Payload & Malformed JSON Guard", "HTTP",
       "Oversized >1MB login payload or malformed JSON returns 400/401/413 without 500."),
    _m("F1-T2-05", 2, "F1", "X-Forwarded-For Multi-Hop Parsing", "HTTP",
       "Rate limiter extracts leftmost client IP from X-Forwarded-For when CF-Connecting-IP absent."),
    _m("F1-T2-06", 2, "F1", "SQLite DB Stored Hash Is Argon2id", "File/DB",
       "Read-only SQLite inspection verifies stored owner hash begins with $argon2id$."),

    # =========================================================================
    # F2: SQLite FTS5 & Bidirectional Vault Sync (Tier 1: 5, Tier 2: 5)
    # =========================================================================
    _m("F2-T1-01", 1, "F2", "Initial Vault Bootstrap & ~/TTRPG Import", "HTTP+File/DB",
       "Isolated TTRPG fixture imports into vault preserving wikilinks and indexing in FTS5."),
    _m("F2-T1-02", 1, "F2", "App-to-Disk Markdown Write Preserves Frontmatter & Wikilinks", "HTTP+File/DB",
       "Creating/updating notes via API writes valid YAML frontmatter and intact [[Wikilinks]] to disk."),
    _m("F2-T1-03", 1, "F2", "Disk-to-SQLite Bidirectional Sync & FTS5 Re-Index", "File/DB+HTTP+DOM",
       "Disk edits sync into FTS5 search; subsequent disk modifications update and drop stale terms."),
    _m("F2-T1-04", 1, "F2", "JSON-Canvas 1.0 Bidirectional Round-Trip", "File/DB+HTTP",
       "Updating node coordinates via API preserves valid JSON-Canvas 1.0 and customObsidianMeta."),
    _m("F2-T1-05", 1, "F2", "FTS5 Multi-Term & Prefix Search in UI", "DOM+HTTP",
       "UI search bar / command palette matches accented Spanish and English notes via FTS5."),
    _m("F2-T2-01", 2, "F2", "Path Traversal Rejection on Note & Canvas Paths", "HTTP+File/DB",
       "Traversal paths (../, /etc/passwd, null byte) return 400/403 with zero files outside vault."),
    _m("F2-T2-02", 2, "F2", "Corrupted .canvas JSON & Malformed YAML Frontmatter Handling", "File/DB+HTTP",
       "Malformed .canvas or unclosed YAML frontmatter reports warning without crashing or truncating."),
    _m("F2-T2-03", 2, "F2", "Symlink Loop & Hidden/Dotfile Exclusion", "HTTP+File/DB",
       "Symlink loops terminate safely in bounded time; .git/.obsidian dotfiles excluded from FTS5."),
    _m("F2-T2-04", 2, "F2", "Concurrent Edit Conflict (Disk vs App) Without Data Loss", "File/DB+HTTP",
       "Simultaneous disk and API edits produce valid UTF-8 Markdown with no silent content loss."),
    _m("F2-T2-05", 2, "F2", "Broken Wikilink & Rename Propagation", "HTTP+File/DB",
       "Unresolved wikilinks do not 500; renaming target note updates referencing wikilinks cleanly."),

    # =========================================================================
    # F3: Web, Tauri v2 Desktop & Capacitor Android Shells (Tier 1: 5, Tier 2: 5)
    # =========================================================================
    _m("F3-T1-01", 1, "F3", "Web App Serving & All Module Routes Load Cleanly", "DOM",
       "All 7 module views load cleanly with zero console.error, pageerror, or HTTP >=500."),
    _m("F3-T1-02", 1, "F3", "Command Palette Navigation & Action Discovery", "DOM",
       "Ctrl+K / palette trigger filters modules dynamically and navigates on Enter."),
    _m("F3-T1-03", 1, "F3", "Responsive Mobile Viewport Parity (390x844)", "DOM",
       "Touch viewport 390x844 has zero horizontal overflow and all modules reachable via nav."),
    _m("F3-T1-04", 1, "F3", "Tauri v2 Desktop Artifact & Manifest Verification", "CLI+File/DB",
       "Validates tauri.conf.json and optional ADSTRATICA_DESKTOP_BIN ELF webkit2gtk linkage."),
    _m("F3-T1-05", 1, "F3", "Capacitor Android Config & APK Verification", "CLI+File/DB",
       "Validates capacitor.config.ts, Java 21 gradle.properties, and optional APK contents."),
    _m("F3-T2-01", 2, "F3", "Unknown Client Route Fallback & Deep-Link Auth Redirect", "DOM",
       "Unauthenticated deep link shows AuthGate; unknown route renders clean 404 fallback."),
    _m("F3-T2-02", 2, "F3", "Expired/Revoked Bearer Token Mid-Session Recovery", "DOM+HTTP",
       "Revoking active session token redirects UI back to AuthGate on 401 without unhandled rejection."),
    _m("F3-T2-03", 2, "F3", "Backend Offline / Network Timeout Graceful Error Banner", "DOM",
       "Aborted API calls surface non-blocking error banner and recover once network returns."),
    _m("F3-T2-04", 2, "F3", "Rapid Module Switching & Command Palette Escape/Empty Search", "DOM",
       "Rapidly switching 7 modules and empty palette query + Escape leaves zero leaked errors."),
    _m("F3-T2-05", 2, "F3", "CSP / Security Headers on Served Web HTML & Static Assets", "HTTP",
       "Web HTML/assets include nosniff/DENY/no-referrer and never expose .env or sqlite files."),

    # =========================================================================
    # F4: MiHogar-Core Two-Way Sync Connector (Tier 1: 5, Tier 2: 6)
    # =========================================================================
    _m("F4-T1-01", 1, "F4", "Configure MiHogar Connection, Authenticate & Fetch Homes", "HTTP+DOM",
       "Connect to mock MiHogar, authenticate via PIN, pull homes and depto_principal model3d."),
    _m("F4-T1-02", 1, "F4", "Bidirectional Push & Pull Round-Trip", "HTTP+File/DB",
       "Push new Adstratica inventory/task to MiHogar and pull external MiHogar items back."),
    _m("F4-T1-03", 1, "F4", "LWW Conflict Resolution (updatedAtMillis >=)", "HTTP",
       "Newer server timestamp wins on pull; equal timestamp push wins per >= tie-breaker."),
    _m("F4-T1-04", 1, "F4", "isDeleted Tombstone Propagation & Local Pruning", "HTTP+DOM",
       "Deleting items on either side propagates isDeleted tombstones without resurrection."),
    _m("F4-T1-05", 1, "F4", "Privacy Modes (PUBLIC, HIDDEN, CAMOUFLAGED) & EVERYONE/SELF Filtering", "HTTP+DOM",
       "Non-owner sync omits HIDDEN/SELF, masks CAMOUFLAGED values, and recomputes receipt totals."),
    _m("F4-T2-01", 2, "F4", "5 MB Sync Payload Limit Guard (413) & Batching", "HTTP+DOM",
       "Oversized sync payload (>5 MB) either batches cleanly or handles 413 without losing queue."),
    _m("F4-T2-02", 2, "F4", "READ_ONLY Home Membership Rejection (403)", "HTTP",
       "READ_ONLY user can pull model3d (200) but mutating sync handles 403 gracefully."),
    _m("F4-T2-03", 2, "F4", "Non-Owner Cannot Overwrite HIDDEN / CAMOUFLAGED Owner Metadata", "HTTP",
       "Non-owner updates preserve owner productName/unitPriceClp/visibilityMode and block HIDDEN delete."),
    _m("F4-T2-04", 2, "F4", "MiHogar Auth Lockout (429) & MUST_SET_PIN Handling", "HTTP+DOM",
       "Connector surfaces 429 RATE_LIMITED and MUST_SET_PIN states cleanly without loops."),
    _m("F4-T2-05", 2, "F4", "Duplicate Sector Names & Missing isDeleted on Sectors/Locations", "HTTP+File/DB",
       "Distinguishes duplicate sector names by sectorId and prunes deleted SYNCED sectors safely."),
    _m("F4-T2-06", 2, "F4", "MiHogar Server Unreachable Preserves Local Queue", "HTTP+DOM",
       "Offline sync preserves PENDING_UPLOAD queue and pushes cleanly when MiHogar returns."),

    # =========================================================================
    # F5: Three.js 3D Home Layout & Inventory Editor (Tier 1: 5, Tier 2: 5)
    # =========================================================================
    _m("F5-T1-01", 1, "F5", "Three.js WebGL Scene Renders Non-Blank 3D Home", "Canvas+DOM",
       "Renders 11 sectors & 40 locations in non-blank WebGL canvas with zero shader/console errors."),
    _m("F5-T1-02", 1, "F5", "Sector Selection, Location Inspection & Storage Type Filtering", "DOM+Canvas",
       "Selecting Cocina (rotYDeg=90) and filtering by storageType narrows displayed locations."),
    _m("F5-T1-03", 1, "F5", "Inventory Item CRUD Inside Selected Storage Location", "DOM+HTTP",
       "Create, update quantity, and soft-delete inventory item inside location with persistence."),
    _m("F5-T1-04", 1, "F5", "Rotated Sector Location Transform & 0.05m Snap Verification", "DOM+HTTP",
       "Dragging location inside rotYDeg=90 sector applies inverse Y-rotation and snaps to 0.05m."),
    _m("F5-T1-05", 1, "F5", "Unsigned 32-bit ARGB colorHex Rendering", "DOM+Canvas",
       "Unsigned 32-bit ARGB sector colorHex (e.g. 4283417591) renders accurate lower-24-bit RGB."),
    _m("F5-T2-01", 2, "F5", "Negative relX Offset & Out-of-Bounds Location Rendering", "Canvas+DOM",
       "Location with relX=-1.0 renders without NaN errors and remains selectable in inspector."),
    _m("F5-T2-02", 2, "F5", "Empty Home (segundo_hogar: 0 Sectors, 0 Locations)", "DOM+Canvas",
       "Switching to empty home renders clean empty state without WebGL errors."),
    _m("F5-T2-03", 2, "F5", "Invalid Inventory Quantities & Negative Price Rejection", "DOM+HTTP",
       "Negative quantity, threshold, price, or blank productName rejected with 400/validation."),
    _m("F5-T2-04", 2, "F5", "CAMOUFLAGED Item Without apparentItemName Fallback", "DOM+HTTP",
       "Non-owner sees safe fallback 'Artículo reservado' without leaking real productName."),
    _m("F5-T2-05", 2, "F5", "Camera Orbit/Zoom + Resize Stability", "Canvas+DOM",
       "Orbit/zoom and viewport resize 1440x900 -> 390x844 preserve active WebGL context."),

    # =========================================================================
    # F6: Unified Calendar + Overlays (Tier 1: 5, Tier 2: 5)
    # =========================================================================
    _m("F6-T1-01", 1, "F6", "Render Synced MiHogar Activities, Blocks & Lunch Breaks", "DOM+HTTP",
       "Calendar renders WORK activity with lunchBreaksJson gap and CLASS blocksJson slots."),
    _m("F6-T1-02", 1, "F6", "Day Off Subtraction (Full-Day & Partial-Day)", "DOM+HTTP",
       "Full-day suspends matching owner activities; partial-day truncates activity & lunch slots."),
    _m("F6-T1-03", 1, "F6", "Calendar Task & Household Chore Completion Recalculation", "DOM+HTTP",
       "Completing task updates state; marking EVERY_N_DAYS chore done advances nextDueDateIso."),
    _m("F6-T1-04", 1, "F6", "Finance Payment Deadline Overlay & Toggle", "DOM+HTTP",
       "Finance deadline appears on due date when Finance overlay is ON and hides when OFF."),
    _m("F6-T1-05", 1, "F6", "DID Front History Overlay & Toggle", "DOM+HTTP",
       "DID switch interval renders with alter color when DID overlay is ON and hides when OFF."),
    _m("F6-T2-01", 2, "F6", "Open-Ended Weekly Recurrence Across Year Boundary", "DOM+HTTP",
       "Weekly recurring activity with empty endDateIso renders cleanly from Dec 2026 into Jan 2027."),
    _m("F6-T2-02", 2, "F6", "Cross-Midnight Multi-Day Event", "DOM",
       "Cross-midnight multi-day activity (21:00 to 20:59) renders without negative-duration crash."),
    _m("F6-T2-03", 2, "F6", "Partial Day Off Completely Covering Lunch Break", "HTTP+DOM",
       "Partial day off spanning lunch break subtracts both cleanly with zero negative spans."),
    _m("F6-T2-04", 2, "F6", "Empty Overlays When DID/Finance Tables Have Zero Records", "HTTP+DOM",
       "Overlays endpoint returns empty lists (200) and UI renders cleanly with zero records."),
    _m("F6-T2-05", 2, "F6", "Invalid Date Range (from > to) & Malformed blocksJson", "HTTP",
       "Reversed date ranges and invalid blocksJson/time return 400 validation errors."),

    # =========================================================================
    # F7: DID System Manager (Tier 1: 5, Tier 2: 5)
    # =========================================================================
    _m("F7-T1-01", 1, "F7", "Alter/Member CRUD & Custom Fields", "DOM+HTTP",
       "Create, edit, and persist alters with pronouns, colors, and custom fields across reload."),
    _m("F7-T1-02", 1, "F7", "Subsystem / Group Management & Membership Assignment", "DOM+HTTP",
       "Create subsystem, assign members, and filter member directory by subsystem."),
    _m("F7-T1-03", 1, "F7", "Live Co-Fronting Bar (Multi-Fronter + Custom Front Status)", "DOM+HTTP",
       "Add/remove simultaneous co-fronters and custom front status, closing only removed interval."),
    _m("F7-T1-04", 1, "F7", "Front History Timeline, Analytics & Fronter-Tagged Journals/Polls", "DOM+HTTP",
       "Timeline displays intervals, analytics computes percentages, journals & polls tag fronters."),
    _m("F7-T1-05", 1, "F7", "Simply Plural JSON Import & Export Round-Trip", "HTTP+DOM",
       "Imports Simply Plural bundle and exports back preserving members, groups, and switches."),
    _m("F7-T2-01", 2, "F7", "Simply Plural Import: Map vs Array members & Legacy switches Key", "HTTP",
       "Both dict/ISO/switches and array/epoch/frontHistory Simply Plural variants import cleanly."),
    _m("F7-T2-02", 2, "F7", "Idempotent Re-Import & Duplicate ID Conflict Handling", "HTTP+File/DB",
       "Importing identical Simply Plural bundle twice upserts without duplicating members/switches."),
    _m("F7-T2-03", 2, "F7", "Invalid Switch Interval & Missing Alter Reference", "HTTP",
       "endTimeMs < startTimeMs or unknown memberId returns 400/404 without NaN analytics."),
    _m("F7-T2-04", 2, "F7", "Analytics Zero-Interval / Empty Range Edge Case", "HTTP+DOM",
       "Empty date range returns 0% cleanly; ongoing active switch clamps to query window."),
    _m("F7-T2-05", 2, "F7", "Malformed / Oversized Simply Plural JSON Import Rejection", "HTTP+DOM",
       "Non-JSON or wrong-typed Simply Plural payload returns 400 without mutating existing data."),

    # =========================================================================
    # F8: Personal Finance Manager (Tier 1: 6, Tier 2: 6)
    # =========================================================================
    _m("T1-F8-01", 1, "F8", "Multi-Account Creation & Live Total CLP", "DOM+HTTP",
       "Create CLP accounts and verify exact es-CL formatted live total available money."),
    _m("T1-F8-02", 1, "F8", "Multi-Currency Account & CLP Normalization", "HTTP+DOM",
       "USD account with conversion rate normalizes into CLP total available and persists."),
    _m("T1-F8-03", 1, "F8", "Manual Income, Expense & Transfer Transactions", "DOM+HTTP",
       "Income, expense, and inter-account transfer update individual accounts and net total accurately."),
    _m("T1-F8-04", 1, "F8", "MiHogar Receipt & Price Record Import", "HTTP+DOM",
       "Imports PastReceiptDto as deduction transaction and PriceRecordDto into price tracker."),
    _m("T1-F8-05", 1, "F8", "Payment Deadline Mark-As-Done Auto-Deduction", "DOM+HTTP",
       "Marking deadline done atomically creates deduction transaction and reduces account balance."),
    _m("T1-F8-06", 1, "F8", "Recurring Payments, Budgets & Balance Forecast", "DOM+HTTP",
       "Category budget tracks spend; forecast projects current + recurring + unpaid deadlines."),
    _m("T2-F8-01", 2, "F8", "Duplicate MiHogar Receipt & Price Import Idempotency", "HTTP",
       "Re-importing identical receipt or price record skips duplicates without double deduction."),
    _m("T2-F8-02", 2, "F8", "Idempotent Mark-As-Done Guard", "HTTP+DOM",
       "Calling mark-done twice on same deadline deducts balance once only."),
    _m("T2-F8-03", 2, "F8", "CAMOUFLAGED & HIDDEN MiHogar Receipt Privacy Import", "HTTP",
       "Privacy-filtered receipt import never exposes hidden items and matches visible realTotalClp."),
    _m("T2-F8-04", 2, "F8", "Zero / Negative Currency Rate & Malformed Amount Rejection", "HTTP",
       "exchangeRate <= 0, NaN, or negative deadline amounts return 400 validation error."),
    _m("T2-F8-05", 2, "F8", "Overdraft / Negative Account Balance & Budget Overspend", "DOM+HTTP",
       "Overdraft updates balance accurately below zero and marks budget >100% overspent."),
    _m("T2-F8-06", 2, "F8", "Undated Receipt & Same-Account Transfer Boundary", "HTTP",
       "Empty purchaseDateText stores cleanly; same-account transfer rejects or leaves total unchanged."),

    # =========================================================================
    # F9: Infinite-Dimensional Mind Space (Tier 1: 6, Tier 2: 6)
    # =========================================================================
    _m("T1-F9-01", 1, "F9", "Infinite Nested Layers & Folder Hierarchy", "DOM+HTTP",
       "Create folders and drill 3+ nested layers deep with breadcrumb navigation."),
    _m("T1-F9-02", 1, "F9", "Invisible / Shared Cross-Layer Linking", "DOM+HTTP",
       "Shared entity across layers supports invisible link hidden by default and navigable on select."),
    _m("T1-F9-03", 1, "F9", "Translucent Ghost / Shadow Previews", "DOM",
       "Parent node renders translucent ghost preview behind foreground card for deeper/linked objects."),
    _m("T1-F9-04", 1, "F9", "Freehand Vector Drawing Anywhere in Space", "DOM",
       "Freehand pen tool records SVG/vector stroke in drawing layer and persists across reload."),
    _m("T1-F9-05", 1, "F9", "Per-Object Display Modes: Sticky, Inline, Full-File", "DOM",
       "Toggling sticky, inline, and full-file updates data-display-mode and opens full-file pane."),
    _m("T1-F9-06", 1, "F9", "Floating Z-Layered Notes-on-Notes + Per-Note & Global Toggles", "DOM",
       "Stacked z-notes on canvas and full-file respect zIndex, per-note hide, and global toggle."),
    _m("T2-F9-01", 2, "F9", "Deep Nesting (6+ Levels) & Cyclic Layer Guard", "HTTP+DOM",
       "6-level nesting succeeds; cyclic parent-child layer nesting rejected without recursion crash."),
    _m("T2-F9-02", 2, "F9", "Z-Layer Stacking Controls & Colliding Z-Index Tie-Break", "DOM",
       "Bring-to-front / send-to-back updates pointer hit-testing order and persists across reload."),
    _m("T2-F9-03", 2, "F9", "Global Toggle vs Per-Note Override Precedence", "DOM",
       "Global OFF hides all notes; Global ON restores visible notes while preserving per-note hides."),
    _m("T2-F9-04", 2, "F9", "JSON-Canvas 1.0 Unknown Field Round-Trip Preservation", "HTTP+File/DB",
       "Editing Mind Space node preserves third-party x-externalMeta fields in disk .canvas."),
    _m("T2-F9-05", 2, "F9", "Large Pan/Zoom Coordinate Precision & Negative Coordinates", "DOM+HTTP",
       "Nodes and strokes at (-25000, 18500) across 0.25x..3.0x zoom persist without NaN/clipping."),
    _m("T2-F9-06", 2, "F9", "Deleting Source Object with Attached Z-Notes & Cross-Layer Links", "HTTP+DOM",
       "Deleting node cleans up attached z-notes and cross-layer links without 500s on reload."),

    # =========================================================================
    # F10: Full Markdown & LaTeX (KaTeX + TeX Live) (Tier 1: 6, Tier 2: 6)
    # =========================================================================
    _m("T1-F10-01", 1, "F10", "Full Markdown Rendering + Wikilinks", "DOM",
       "Renders GFM tables, task checkboxes, blockquotes, fenced code, and clickable [[Wikilinks]]."),
    _m("T1-F10-02", 1, "F10", "KaTeX Inline & Block Math Rendering", "DOM",
       "Inline $...$ and block $$...$$ render .katex/.katex-display with zero .katex-error."),
    _m("T1-F10-03", 1, "F10", "Backend TeX Live Compilation with \\usepackage", "HTTP+DOM",
       "Compiles \\usepackage{amsmath,amssymb} block via backend TeX Live returning valid SVG/PNG/PDF."),
    _m("T1-F10-04", 1, "F10", "Custom Preamble Support (Macros & Packages)", "HTTP+DOM",
       "Custom \\newcommand macros and \\usepackage{mathtools} compile cleanly with exit 0."),
    _m("T1-F10-05", 1, "F10", "Engine Selection (pdflatex, xelatex, lualatex)", "HTTP",
       "UTF-8 accented math text compiles cleanly on selected TeX Live engine."),
    _m("T1-F10-06", 1, "F10", "TeX Live Output Caching / Re-Compile Determinism", "HTTP",
       "Repeated compile hits cleanly; edited body produces distinct updated visual asset."),
    _m("T2-F10-01", 2, "F10", "LaTeX Syntax Error Diagnostics", "HTTP+DOM",
       "Invalid LaTeX returns structured 400/422 with TeX log and displays inline error banner."),
    _m("T2-F10-02", 2, "F10", "KaTeX Malformed Math Graceful Fallback", "DOM",
       "Malformed math span isolates error locally without blanking surrounding Markdown."),
    _m("T2-F10-03", 2, "F10", "Shell-Escape / \\write18 Security Restriction", "HTTP",
       "\\immediate\\write18 and \\input{/etc/passwd} blocked (--no-shell-escape); no host side effect."),
    _m("T2-F10-04", 2, "F10", "Infinite TeX Macro Loop Timeout Protection", "HTTP",
       "Infinite TeX macro loop terminates within timeout (408/422/504) with no zombie processes."),
    _m("T2-F10-05", 2, "F10", "Missing CTAN Package Error Handling", "HTTP",
       "Unknown \\usepackage returns structured compilation failure citing missing .sty file."),
    _m("T2-F10-06", 2, "F10", "Unauthenticated TeX Live Endpoint Rejection", "HTTP",
       "POST /api/v1/mindspace/latex/compile without Bearer token returns 401."),

    # =========================================================================
    # F11: Sandboxed Executable Code Blocks (bwrap) (Tier 1: 6, Tier 2: 6)
    # =========================================================================
    _m("T1-F11-01", 1, "F11", "No Auto-Execution on Load/Render", "DOM+HTTP",
       "Loading/rendering note with code block never auto-executes or calls /code/execute."),
    _m("T1-F11-02", 1, "F11", "Explicit Per-Block Run Approval Gate", "DOM+HTTP",
       "Unapproved API call returns 403; clicking Run opens approval dialog then executes cleanly."),
    _m("T1-F11-03", 1, "F11", "Multi-Language Support: Python, Node.js & Bash", "DOM+HTTP",
       "Approved Python, Node.js, and Bash blocks execute inside bwrap returning expected stdout."),
    _m("T1-F11-04", 1, "F11", "Network Isolation (--unshare-net) Enforcement", "HTTP+DOM",
       "Outbound and loopback network connections inside sandbox fail due to --unshare-net."),
    _m("T1-F11-05", 1, "F11", "Timeout Limit Enforcement", "HTTP+DOM",
       "Infinite loop inside sandbox is killed at timeout returning timedOut=true without stray PIDs."),
    _m("T1-F11-06", 1, "F11", "Memory & CPU Resource Limit Enforcement", "HTTP+DOM",
       "2 GB allocation bomb fails with MemoryError/SIGKILL inside sandbox without harming host."),
    _m("T2-F11-01", 2, "F11", "Approval Isolation Across Blocks & Post-Edit Invalidation", "DOM+HTTP",
       "Approval on Block A does not authorize Block B or edited source of Block A."),
    _m("T2-F11-02", 2, "F11", "Host Secrets & DB Isolation inside bwrap", "HTTP",
       "Attempts to read ~/.config/ttrpg-copilot/token, /etc/shadow, or SQLite DB fail inside bwrap."),
    _m("T2-F11-03", 2, "F11", "Ephemeral Filesystem Cleanup Between Runs", "HTTP",
       "Files written to /tmp during Block 1 do not persist in Block 2 or on host."),
    _m("T2-F11-04", 2, "F11", "Process/Fork Limit Containment", "HTTP",
       "Rapid subprocess spawning inside sandbox is contained without exhausting host PIDs."),
    _m("T2-F11-05", 2, "F11", "Huge Stdout/Stderr Output Bounding", "HTTP",
       "Massive stdout loop is truncated cleanly at byte cap keeping server responsive."),
    _m("T2-F11-06", 2, "F11", "Unsupported Language & Unauthenticated Execute Rejection", "HTTP",
       "Unknown language returns 400; unauthenticated execute request returns 401."),

    # =========================================================================
    # F12: Print & PDF Export (Tier 1: 6, Tier 2: 6)
    # =========================================================================
    _m("T1-F12-01", 1, "F12", "Export Selected Section / Subset of Objects", "DOM+CLI",
       "Poppler verifies exported selection PDF includes selected objects and omits unselected ones."),
    _m("T1-F12-02", 1, "F12", "Export Full Layer to Valid PDF", "DOM+CLI",
       "Full layer PDF passes pdfinfo, pdftotext, and non-blank pdftoppm PNG raster check."),
    _m("T1-F12-03", 1, "F12", "Export Multi-Layer Selection to Valid PDF", "DOM+CLI",
       "Multi-layer export contains L0/L1 tokens and excludes unselected L2 tokens."),
    _m("T1-F12-04", 1, "F12", "Linked Full-File Expansions Visually Shown as Linked", "DOM+CLI",
       "Exported PDF includes both source card and linked full-file body with visual link indicator."),
    _m("T1-F12-05", 1, "F12", "Per-Note Visibility Toggle Honored in PDF Export", "DOM+CLI",
       "Exported PDF includes visible z-note text and omits individually hidden z-note text."),
    _m("T1-F12-06", 1, "F12", "Global Note Visibility Toggle Honored in PDF Export", "DOM+CLI",
       "With global notes toggled OFF, exported PDF preserves main content while omitting all z-notes."),
    _m("T2-F12-01", 2, "F12", "Print View (@media print) Layout Parity", "DOM",
       "Playwright print media emulation hides UI chrome and hidden z-notes cleanly."),
    _m("T2-F12-02", 2, "F12", "PDF Export Combining KaTeX + TeX Live + Vector Drawings + Z-Notes", "HTTP+CLI",
       "Composite layer PDF contains text tokens and non-empty rasterized graphics via pdftoppm."),
    _m("T2-F12-03", 2, "F12", "Empty Selection / Empty Layer Guard", "DOM+HTTP",
       "Exporting 0 selected objects returns 400 validation or disables export without crash."),
    _m("T2-F12-04", 2, "F12", "UTF-8 Spanish Accents & CLP Currency Fidelity in PDF", "HTTP+CLI",
       "pdftotext preserves UTF-8 Spanish accents and $450.000 CLP formatting without mojibake."),
    _m("T2-F12-05", 2, "F12", "Executable Code Block Safety During PDF Export", "HTTP+DOM",
       "Exporting note with unapproved code block renders source safely without invoking bwrap."),
    _m("T2-F12-06", 2, "F12", "Unauthenticated PDF Export Rejection & Invalid Layer Guard", "HTTP",
       "Unauthenticated export returns 401; nonexistent layerId returns 404."),

    # =========================================================================
    # F13: Modular Python 3.14 Copilot Package & 127.0.0.1:8765 Daemon (Tier 1: 6, Tier 2: 6)
    # =========================================================================
    _m("T1-F13-01", 1, "F13", "Standalone CLI --check & --list-apps Preservation", "CLI",
       "/home/prime/.local/bin/ttrpg-copilot --check and --list-apps succeed with exit 0."),
    _m("T1-F13-02", 1, "F13", "Standalone CLI --record-audio Preservation", "CLI",
       "CLI --record-audio writes valid audio-me.wav / audio-party.wav / session.mp3 cleanly."),
    _m("T1-F13-03", 1, "F13", "Stdlib-Only Python 3.14 Package Verification", "CLI+File/DB",
       "AST import audit confirms all imports belong to Python 3.14 stdlib; imports under python3 -I."),
    _m("T1-F13-04", 1, "F13", "Loopback 127.0.0.1:8765 Binding & 0600 Token Security", "CLI+File/DB",
       "Daemon binds strictly to 127.0.0.1 and creates token file with 0o600 permissions."),
    _m("T1-F13-05", 1, "F13", "Daemon Token Auth Enforcement & /health + /profiles REST API", "HTTP",
       "Missing/wrong token returns 401; valid Bearer token accesses /health and built-in /profiles."),
    _m("T1-F13-06", 1, "F13", "Daemon Session Lifecycle & SSE Event Stream", "HTTP",
       "POST /sessions -> GET /events SSE -> /audio -> /flush -> /stop emits valid SSE frames."),
    _m("T2-F13-01", 2, "F13", "Energy VAD Threshold & Hallucination Filter Parity", "HTTP",
       "Silence skipped (RMS=0); exact/regex hallucinations dropped; real speech emits transcript."),
    _m("T2-F13-02", 2, "F13", "Root-Owned __pycache__ Resilience", "CLI",
       "ttrpg-copilot --check exits 0 cleanly even when __pycache__ is non-writable."),
    _m("T2-F13-03", 2, "F13", "Token File Over-Permissive Mode Rejection / Auto-Tightening", "CLI+HTTP",
       "Daemon tightens 0644 token file to 0600 or rejects/rotates insecure token file."),
    _m("T2-F13-04", 2, "F13", "Invalid Session / Profile ID & Malformed JSON Handling", "HTTP",
       "Nonexistent session -> 404, built-in profile delete -> 400/403, bad JSON -> 400."),
    _m("T2-F13-05", 2, "F13", "SSE Client Disconnect & Reconnect Resilience", "HTTP",
       "Abrupt SSE client disconnect handles BrokenPipeError cleanly and allows reconnect."),
    _m("T2-F13-06", 2, "F13", "Audio Queue Overflow Protection (>32 Chunks Burst)", "HTTP",
       "50-chunk rapid burst drops oldest safely without OOM, deadlock, or server crash."),

    # =========================================================================
    # F14: Multi-Profile Live Audio Copilot & Client Streaming (Tier 1: 6, Tier 2: 6)
    # =========================================================================
    _m("T1-F14-01", 1, "F14", "Four Built-In Profiles & Profile-Specific Outputs", "DOM+HTTP",
       "School Lecture, General Notes, Meeting, and TTRPG Session exist with distinct schemas."),
    _m("T1-F14-02", 1, "F14", "Custom Profile Creation, Editing & Active Session Use", "DOM+HTTP",
       "Create/edit custom profile, persist across reload, and drive session output sections."),
    _m("T1-F14-03", 1, "F14", "Client-to-Server Live Streaming + Zero Raw Audio Persistence", "HTTP+File/DB",
       "WS/HTTP audio stream emits transcript/notes/cues/entities with ZERO audio files saved on disk."),
    _m("T1-F14-04", 1, "F14", "Bilingual (auto/es/en) + Marker-Bounded Markdown Note Writing", "HTTP+File/DB",
       "Live notes inject inside ADSTRATICA:COPILOT_NOTES markers leaving external text untouched."),
    _m("T1-F14-05", 1, "F14", "Cues Pin/Dismiss + Entity Alias Dedupe & 1-Click Mind Space Creation", "DOM+HTTP",
       "Pin/dismiss cues, dedupe entity against frontmatter aliases, 1-click create note & canvas node."),
    _m("T1-F14-06", 1, "F14", "Ask Bar, Recap, Context Collector, Sidebar, Settings & Command Palette", "DOM+HTTP",
       "Command palette opens Copilot, context collector feeds Ask bar, Recap writes bounded markers."),
    _m("T2-F14-01", 2, "F14", "Marker-Bounded Write With Concurrent User Edits & Corrupt Markers", "HTTP+File/DB",
       "Handles missing markers, concurrent user edits outside markers, and orphan START marker."),
    _m("T2-F14-02", 2, "F14", "Entity Alias Deduplication Edge Cases", "HTTP",
       "Case, diacritic, and whitespace variants deduplicate to existing vault note."),
    _m("T2-F14-03", 2, "F14", "Mind Space Context Collector max_chars Budget Enforcement", "HTTP",
       "Selecting >50k chars of notes caps context cleanly within configured max_chars budget."),
    _m("T2-F14-04", 2, "F14", "Downstream whisper-server / agy Failure & Recovery", "HTTP+DOM",
       "Downstream 503/non-zero exit emits structured error event while keeping session recoverable."),
    _m("T2-F14-05", 2, "F14", "Built-In Profile Immutability & Blank Profile Validation", "HTTP",
       "Deleting built-in profile returns 400/403; blank custom profile name/instructions returns 400."),
    _m("T2-F14-06", 2, "F14", "Unauthenticated WS Audio Stream & Malformed Frame Rejection", "HTTP",
       "Unauthenticated WS audio rejected (401/1008); malformed frames do not crash server."),

    # =========================================================================
    # Tier 3: Cross-Feature Pairwise Combinations (16 tests)
    # =========================================================================
    _m("T3-01", 3, "F8,F6", "Finance Deadlines <-> Unified Calendar Overlay", "DOM+HTTP",
       "Unpaid Finance deadline renders on Calendar overlay and reflects paid + deducted balance on Done."),
    _m("T3-02", 3, "F7,F6", "DID Switches <-> Unified Calendar Overlay", "DOM+HTTP",
       "Co-fronting and switch intervals render with alter colors and accurate spans on Calendar."),
    _m("T3-03", 3, "F4,F8", "MiHogar Receipts/Prices <-> Personal Finance", "HTTP+DOM",
       "Synced MiHogar receipts (with CAMOUFLAGED items) and prices import idempotently into Finance."),
    _m("T3-04", 3, "F14,F9", "Copilot Entities <-> Mind Space Node & Note Creation", "DOM+HTTP+File/DB",
       "1-click create on Copilot entity creates vault .md note and active Mind Space canvas node."),
    _m("T3-05", 3, "F14,F9", "Copilot Context Collector <-> Mind Space Layers + ~/TTRPG", "HTTP+DOM",
       "Context collector combines nested Mind Space layer notes and imported ~/TTRPG context for Ask."),
    _m("T3-06", 3, "F2,F9", "Vault Sync <-> Mind Space <-> SQLite FTS5 Search", "DOM+File/DB+HTTP",
       "Mind Space edits write .md/.canvas to disk; disk edits sync back to Mind Space and FTS5."),
    _m("T3-07", 3, "F1,F4,F5,F6,F7,F8,F9,F10,F11,F12,F13,F14",
       "Auth/TOTP/CF-Connecting-IP <-> All Module Endpoints", "HTTP",
       "TOTP + CF-Connecting-IP 429 isolation + 401 gate enforced uniformly across all module routes."),
    _m("T3-08", 3, "F12,F10,F9", "PDF Export <-> LaTeX + Z-Notes + Linked Full Files", "DOM+CLI",
       "Composite PDF export renders LaTeX, linked full-file, and visible z-notes while omitting hidden ones."),
    _m("T3-09", 3, "F5,F4", "3D Home Inventory <-> MiHogar Two-Way Sync <-> Privacy", "Canvas+HTTP",
       "Rotated 3D drag snapped coordinates sync to MiHogar while preserving HIDDEN/CAMOUFLAGED rules."),
    _m("T3-10", 3, "F7,F2,F9", "DID Fronter Journals <-> Vault Sync & Mind Space Linking", "DOM+File/DB",
       "Fronter-tagged DID journal with [[Wikilink]] indexes in FTS5 and links inside Mind Space."),
    _m("T3-11", 3, "F14,F2", "Copilot Marker-Bounded Write <-> Vault Sync <-> FTS5 Search", "HTTP+File/DB",
       "Marker-bounded Copilot notes index immediately in FTS5 while preserving external user prose."),
    _m("T3-12", 3, "F8,F4", "Finance Multi-Currency/Budget <-> MiHogar Receipts <-> Forecast", "HTTP+DOM",
       "Imported MiHogar receipt updates category budget progress and multi-currency 30-day forecast."),
    _m("T3-13", 3, "F11,F9,F12", "bwrap Code Block <-> Mind Space / PDF Export", "DOM+CLI",
       "Approved Python block output + z-note export to PDF without re-invoking bwrap on export."),
    _m("T3-14", 3, "F4,F6", "MiHogar Schedule (blocks/lunch/daysOff) <-> Unified Calendar + Overlays", "HTTP+DOM",
       "Partial day off subtracts work block and lunch break cleanly alongside Finance & DID overlays."),
    _m("T3-15", 3, "F7", "Simply Plural Import/Export <-> Co-Fronting & Analytics", "HTTP+DOM",
       "Imported SP bundle + live co-front switches combine in analytics and round-trip on export."),
    _m("T3-16", 3, "F13,F14", "Python Daemon (127.0.0.1:8765) <-> Adstratica Backend Proxy", "HTTP",
       "Profile edits propagate to daemon, SSE bridges to Web UI, unauthenticated daemon probe returns 401."),

    # =========================================================================
    # Tier 4: Real-World Application Scenarios (8 tests)
    # =========================================================================
    _m("T4-01", 4, "F1,F2,F9,F13,F14",
       "Live TTRPG Session (TTRPG Profile -> Client Stream -> Vault Markers -> Mind Space)",
       "HTTP+DOM+File/DB",
       "End-to-end TTRPG session with ~/TTRPG context, WS streaming, zero audio saved, Ask, Recap, and Mind Space."),
    _m("T4-02", 4, "F1,F4,F5,F6,F8",
       "Monthly Household Sync, 3D Home Edit, Finance & Unified Calendar",
       "HTTP+DOM+Canvas",
       "TOTP login, MiHogar sync, 3D edit push, receipt import, USD+CLP accounts, deadline Done & Calendar."),
    _m("T4-03", 4, "F2,F9,F10,F11,F12,F14",
       "University Lecture Audio -> LaTeX -> bwrap Code -> Multi-Layer PDF Study Packet",
       "HTTP+DOM+CLI",
       "Lecture profile stream -> nested Calculus layer -> KaTeX + TeX Live + approved bwrap -> Poppler PDF."),
    _m("T4-04", 4, "F3,F6,F7",
       "DID System Co-Fronting, Journals, Polls, Calendar Analytics & Simply Plural Round-Trip",
       "HTTP+DOM",
       "Import SP JSON -> live co-front + custom status -> journal & poll -> Calendar overlay -> SP export."),
    _m("T4-05", 4, "F2,F9,F10,F12",
       "Infinite-Dimensional Research Mind Space (Ghost Previews, Drawings, Z-Notes & Export Toggles)",
       "DOM+CLI",
       "3 nested layers, invisible cross-layer link, ghost preview, drawings, sticky/inline/full-file, z-notes & PDF."),
    _m("T4-06", 4, "F1,F10,F11",
       "Cloudflare Tunnel Security Hardening & Adversarial Probe",
       "HTTP",
       "Argon2id + TOTP + CF-Connecting-IP 429 + headers + bwrap escape + LaTeX \\write18 + logout revocation."),
    _m("T4-07", 4, "F2,F9,F14",
       "Custom Copilot Profile (Meeting Standup) -> Entity Dedupe -> Vault & Mind Space",
       "DOM+HTTP+File/DB",
       "Create/edit custom Meeting Standup profile via Settings -> stream audio -> entity node creation."),
    _m("T4-08", 4, "F2,F3,F4",
       "Multi-Platform Build Parity & Bidirectional Offline Conflict Reconciliation",
       "CLI+HTTP+File/DB",
       "Web/Tauri/Android build artifact checks + concurrent vault/SQLite & MiHogar LWW conflict resolution."),
)


def filter_catalog(
    tier: int | None = None,
    features: Sequence[str] | None = None,
) -> list[TestCaseMeta]:
    """Return catalog entries matching the optional tier and feature filters."""
    feat_set = {f.strip().upper() for f in (features or []) if f.strip()}
    results: list[TestCaseMeta] = []
    for entry in TEST_CATALOG:
        if tier is not None and entry.tier != tier:
            continue
        if feat_set and not (set(entry.features) & feat_set):
            continue
        results.append(entry)
    return results


def verify_catalog_invariants() -> dict[str, Any]:
    """Check catalog uniqueness and 4-tier coverage thresholds."""
    ids = [e.test_id for e in TEST_CATALOG]
    if len(ids) != len(set(ids)):
        dups = sorted({x for x in ids if ids.count(x) > 1})
        raise AssertionError(f"Duplicate test IDs in catalog: {dups}")

    tier_counts = {1: 0, 2: 0, 3: 0, 4: 0}
    per_feature_t1: dict[str, int] = {f: 0 for f in ALL_FEATURES}
    per_feature_t2: dict[str, int] = {f: 0 for f in ALL_FEATURES}

    for entry in TEST_CATALOG:
        tier_counts[entry.tier] = tier_counts.get(entry.tier, 0) + 1
        if entry.tier == 1:
            for f in entry.features:
                if f in per_feature_t1:
                    per_feature_t1[f] += 1
        elif entry.tier == 2:
            for f in entry.features:
                if f in per_feature_t2:
                    per_feature_t2[f] += 1

    for feat in ALL_FEATURES:
        if per_feature_t1[feat] < 5:
            raise AssertionError(f"Feature {feat} has only {per_feature_t1[feat]} Tier 1 tests (<5)")
        if per_feature_t2[feat] < 5:
            raise AssertionError(f"Feature {feat} has only {per_feature_t2[feat]} Tier 2 tests (<5)")
    if tier_counts[3] < 14:
        raise AssertionError(f"Tier 3 has only {tier_counts[3]} tests (<14)")
    if tier_counts[4] < 7:
        raise AssertionError(f"Tier 4 has only {tier_counts[4]} tests (<7)")

    return {
        "total": len(TEST_CATALOG),
        "tier_counts": tier_counts,
        "per_feature_t1": per_feature_t1,
        "per_feature_t2": per_feature_t2,
    }


def sync_check_collected_ids(collected_node_ids: Iterable[str]) -> dict[str, Any]:
    """Compare collected pytest node IDs against static catalog test IDs."""
    collected = list(collected_node_ids)
    matched: list[str] = []
    missing_from_pytest: list[str] = []
    joined = "\n".join(collected)
    for entry in TEST_CATALOG:
        normalized_alt = entry.test_id.lower().replace("-", "_")
        if entry.test_id in joined or normalized_alt in joined.lower():
            matched.append(entry.test_id)
        else:
            missing_from_pytest.append(entry.test_id)
    return {
        "catalog_total": len(TEST_CATALOG),
        "collected_count": len(collected),
        "matched_catalog_ids": len(matched),
        "missing_from_pytest": missing_from_pytest,
    }


def format_catalog_table(entries: Sequence[TestCaseMeta]) -> str:
    """Format catalog entries as a deterministic plain-text table."""
    if not entries:
        return "No matching E2E test cases.\n"

    headers = ("ID", "Tier", "Feature", "Modality", "Title")
    rows = [
        (e.test_id, f"T{e.tier}", e.feature, e.modality, e.title)
        for e in entries
    ]
    widths = [
        max(len(headers[i]), *(len(r[i]) for r in rows))
        for i in range(len(headers))
    ]
    sep = " | "
    lines = [
        sep.join(headers[i].ljust(widths[i]) for i in range(len(headers))),
        "-+-".join("-" * widths[i] for i in range(len(headers))),
    ]
    for r in rows:
        lines.append(sep.join(r[i].ljust(widths[i]) for i in range(len(headers))))

    t_counts = {t: sum(1 for e in entries if e.tier == t) for t in (1, 2, 3, 4)}
    lines.append("")
    lines.append(
        f"Total: {len(entries)} tests "
        f"(T1={t_counts[1]}, T2={t_counts[2]}, T3={t_counts[3]}, T4={t_counts[4]})"
    )
    return "\n".join(lines) + "\n"
