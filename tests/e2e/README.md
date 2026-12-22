# Adstratica Opaque-Box E2E Test Suite

This directory implements the opaque-box, requirement-driven 4-tier E2E test harness and suite for Adstratica.

## Principles
- **Zero internal imports**: Tests communicate strictly over HTTP/REST, WebSocket, Server-Sent Events (SSE), Playwright Chromium DOM/Canvas, CLI subprocesses, and filesystem `.md`/`.canvas`/PDF artifacts.
- **Zero production side effects**: All tests use isolated temporary directories and `ADSTRATICA_*` environment overrides. Never mutates `~/Adstratica/vault`, `~/TTRPG`, or `~/.config/ttrpg-copilot/token`.

## Environment Variables (`ADSTRATICA_*`)

| Variable | Default | Purpose |
|---|---|---|
| `ADSTRATICA_BASE_URL` | `http://127.0.0.1:3000` | Target Adstratica server URL |
| `ADSTRATICA_VAULT_DIR` | `<tempdir>/vault` | Isolated Markdown / JSON-Canvas vault |
| `ADSTRATICA_DB_PATH` | `<tempdir>/adstratica.sqlite` | Isolated SQLite DB path |
| `ADSTRATICA_TTRPG_DIR` | `<tempdir>/ttrpg_fixture` | Isolated TTRPG campaign fixture |
| `ADSTRATICA_MIHOGAR_URL` | *(local mock server)* | Mock or live MiHogar-Core URL |
| `ADSTRATICA_COPILOT_URL` | *(local mock daemon)* | Mock or live `127.0.0.1:8765` Copilot URL |
| `ADSTRATICA_COPILOT_TOKEN_PATH` | `<tempdir>/copilot_token` | `0600` bearer token path |
| `ADSTRATICA_OWNER_PASSWORD` | `AdstraticaTest!2026` | Owner password |
| `ADSTRATICA_TOTP_SECRET` | `""` | Optional Base32 TOTP secret |
| `ADSTRATICA_CHROMIUM_PATH` | `/usr/bin/chromium` | Explicit Chromium binary |
| `ADSTRATICA_HEADLESS` | `1` | Headless Chromium (`1`/`0`) |
| `ADSTRATICA_TIMEOUT_MS` | `15000` | Explicit wait timeout in ms |
| `ADSTRATICA_REQUIRE_SERVER` | `1` | Fail (`1`) or skip (`0`) if `ADSTRATICA_BASE_URL` is down |
| `ADSTRATICA_RUN_HOST_SANDBOX` | `0` | `1` on host to enable Chromium/WebGL, `bwrap`, Tauri/APK checks |
| `ADSTRATICA_RUN_LIVE_LLM` | `0` | `1` on host to enable live `whisper-server` + `agy` smoke tests |
| `ADSTRATICA_LLM_FALLBACK` | *(server env)* | Set `none` **on the Adstratica server under test**: copilot jobs inherit its environment, and with the default `claude` fallback, mock-`agy` failure tests (e.g. F21-T2-03) would call the real `claude` CLI instead of failing |
| `ADSTRATICA_DESKTOP_BIN` | `""` | Optional built Tauri v2 desktop binary path |
| `ADSTRATICA_ANDROID_APK` | `""` | Optional built Capacitor Android APK path |

## CLI Usage

```bash
# List all 268 planned test IDs deterministically
python3 tests/e2e/run_e2e.py --list

# Filter catalog by tier or feature
python3 tests/e2e/run_e2e.py --list --tier 1 --feature F4,F8

# Validate fixture schemas & pytest collection without starting live server
python3 tests/e2e/run_e2e.py --dry-run

# Run self-tests on mocks, audio generator, vault seed, Poppler PDF, and (on host) Chromium+WebGL
python3 tests/e2e/run_e2e.py --self-test
ADSTRATICA_RUN_HOST_SANDBOX=1 python3 tests/e2e/run_e2e.py --self-test

# Execute E2E tests against a running Adstratica server
python3 tests/e2e/run_e2e.py --tier 1 --junit-xml reports/t1.xml --report-json reports/t1.json
```

## Layout
- `config.py` — `E2EConfig.from_env()`
- `registry.py` — 268-test catalog (`TestCaseMeta`: `T1=117, T2=119, T3=20, T4=12`) & invariant checks
- `conftest.py` — Pytest fixtures (`temp_vault`, `mock_mihogar`, `mock_copilot`, `api_client`, `authed_client`, `clean_page`, `mobile_page`)
- `fixtures/` — `mock_mihogar.py`, `mock_copilot.py`, `audio_gen.py`, `vault_seed.py`
- `helpers/` — `api_client.py`, `playwright_helper.py`, `pdf_helper.py`
- `specs/` — Tier 1–4 pytest test modules (`test_f01_*.py` .. `test_tier4_*.py`). Import harness modules directly from `tests/e2e/` (`from config import E2EConfig`, `from fixtures.mock_mihogar import ...`, `from helpers.api_client import ...`) since `pytest.ini` sets `pythonpath = .` (avoids colliding with global `tests` packages).
