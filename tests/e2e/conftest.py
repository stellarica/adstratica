"""Pytest fixtures and collection hooks for the Adstratica opaque-box E2E test suite."""

from __future__ import annotations

from pathlib import Path
import sys
from typing import Iterator

import httpx
import pytest
from playwright.sync_api import Browser, Page

_E2E_DIR = Path(__file__).resolve().parent
if str(_E2E_DIR) not in sys.path:
    sys.path.insert(0, str(_E2E_DIR))

from config import E2EConfig  # noqa: E402
from fixtures.mock_copilot import MockCopilotDaemon, MockWhisperServer  # noqa: E402
from fixtures.mock_mihogar import MockMihogarServer, create_default_mihogar_seed  # noqa: E402
from fixtures.vault_seed import SeededVault  # noqa: E402
from helpers.api_client import AdstraticaApiClient, next_isolated_cf_ip  # noqa: E402
from helpers.playwright_helper import (  # noqa: E402
    PageErrorTracker,
    expect_clean_page,
    launch_chromium,
    new_context_and_page,
)


def pytest_collection_modifyitems(config: pytest.Config, items: list[pytest.Item]) -> None:
    """Propagate @pytest.mark.feature('F...') to F* markers and apply host/LLM guards."""
    del config
    cfg = E2EConfig.from_env()
    for item in items:
        for mark in list(item.iter_markers(name="feature")):
            for arg in mark.args:
                feat = str(arg).strip().upper()
                if feat and not item.get_closest_marker(feat):
                    item.add_marker(getattr(pytest.mark, feat))

        if item.get_closest_marker("host_only") and not cfg.run_host_sandbox:
            item.add_marker(
                pytest.mark.skip(
                    reason="host_only test skipped inside sandbox (set ADSTRATICA_RUN_HOST_SANDBOX=1 on host)"
                )
            )
        if item.get_closest_marker("live_llm") and not cfg.run_live_llm:
            item.add_marker(
                pytest.mark.skip(
                    reason="live_llm test skipped (set ADSTRATICA_RUN_LIVE_LLM=1 on host)"
                )
            )


@pytest.fixture(scope="session")
def e2e_config() -> E2EConfig:
    cfg = E2EConfig.from_env()
    cfg.assert_isolated_defaults()
    return cfg


@pytest.fixture(scope="function")
def temp_vault(e2e_config: E2EConfig) -> Iterator[SeededVault]:
    """Provide an isolated temporary vault, ~/TTRPG fixture, and SQLite DB path."""
    seeded = SeededVault.create(
        vault_dir=Path(e2e_config.vault_dir) if e2e_config.vault_dir else None,
        ttrpg_dir=Path(e2e_config.ttrpg_dir) if e2e_config.ttrpg_dir else None,
        db_path=Path(e2e_config.db_path) if e2e_config.db_path else None,
        copilot_token_path=Path(e2e_config.copilot_token_path) if e2e_config.copilot_token_path else None,
    )
    try:
        yield seeded
    finally:
        seeded.cleanup()


@pytest.fixture(scope="function")
def mock_mihogar() -> Iterator[MockMihogarServer]:
    """Start an isolated local Mock MiHogar-Core v4.3.1 HTTP server."""
    with MockMihogarServer(initial_state=create_default_mihogar_seed()) as srv:
        yield srv


@pytest.fixture(scope="function")
def mock_whisper() -> Iterator[MockWhisperServer]:
    """Start an isolated local Mock whisper-server HTTP double."""
    with MockWhisperServer() as srv:
        yield srv


@pytest.fixture(scope="function")
def mock_copilot(
    mock_whisper: MockWhisperServer,
    tmp_path_factory: pytest.TempPathFactory,
) -> Iterator[MockCopilotDaemon]:
    """Start an isolated local Mock Copilot daemon with an ephemeral 0600 bearer token."""
    tok_dir = tmp_path_factory.mktemp("mock_copilot")
    with MockCopilotDaemon(
        token_path=tok_dir / "token",
        whisper_url=mock_whisper.base_url,
    ) as daemon:
        yield daemon


@pytest.fixture(scope="session")
def live_server_guard(e2e_config: E2EConfig) -> str:
    """Verify ADSTRATICA_BASE_URL is reachable (fails when ADSTRATICA_REQUIRE_SERVER=1, else skips)."""
    url = f"{e2e_config.base_url}/api/v1/health"
    try:
        resp = httpx.get(url, timeout=min(5.0, e2e_config.timeout_s))
        if resp.status_code >= 500:
            raise RuntimeError(f"Health endpoint returned {resp.status_code}: {resp.text}")
        return e2e_config.base_url
    except Exception as exc:
        msg = f"Adstratica server unreachable at {url}: {exc}"
        if e2e_config.require_server:
            pytest.fail(msg)
        pytest.skip(msg)


@pytest.fixture(scope="function")
def api_client(live_server_guard: str, e2e_config: E2EConfig) -> Iterator[AdstraticaApiClient]:
    """Unauthenticated opaque-box API client targeting ADSTRATICA_BASE_URL."""
    with AdstraticaApiClient(
        live_server_guard,
        timeout_s=e2e_config.timeout_s,
        username=e2e_config.owner_username,
        display_name=e2e_config.owner_display_name,
    ) as client:
        yield client


@pytest.fixture(scope="function")
def authed_client(live_server_guard: str, e2e_config: E2EConfig) -> Iterator[AdstraticaApiClient]:
    """Authenticated owner API client targeting ADSTRATICA_BASE_URL."""
    with AdstraticaApiClient(
        live_server_guard,
        timeout_s=e2e_config.timeout_s,
        username=e2e_config.owner_username,
        display_name=e2e_config.owner_display_name,
        default_cf_ip=next_isolated_cf_ip(),
    ) as client:
        client.ensure_owner_session(
            e2e_config.owner_password,
            username=e2e_config.owner_username,
            display_name=e2e_config.owner_display_name,
            totp_secret=e2e_config.totp_secret,
        )
        yield client


@pytest.fixture(scope="session")
def browser_instance(e2e_config: E2EConfig) -> Iterator[Browser]:
    """Launch explicit /usr/bin/chromium browser for Playwright tests."""
    try:
        pw, browser = launch_chromium(e2e_config)
    except Exception as exc:
        if not e2e_config.run_host_sandbox:
            pytest.skip(
                f"Chromium unavailable in restricted sandbox (set ADSTRATICA_RUN_HOST_SANDBOX=1 on host): {exc}"
            )
        raise
    try:
        yield browser
    finally:
        browser.close()
        pw.stop()


@pytest.fixture(scope="function")
def clean_page(
    browser_instance: Browser,
    live_server_guard: str,
    e2e_config: E2EConfig,
) -> Iterator[Page]:
    """Desktop 1440x900 Playwright Page guarded against console errors, pageerrors, and >=500s."""
    ctx, page, tracker = new_context_and_page(
        browser_instance,
        e2e_config,
        mobile=False,
        base_url=live_server_guard,
        cf_ip=next_isolated_cf_ip(),
    )
    try:
        with expect_clean_page(page, tracker):
            yield page
    finally:
        ctx.close()


@pytest.fixture(scope="function")
def mobile_page(
    browser_instance: Browser,
    live_server_guard: str,
    e2e_config: E2EConfig,
) -> Iterator[Page]:
    """Mobile 390x844 touch Playwright Page guarded against console errors, pageerrors, and >=500s."""
    ctx, page, tracker = new_context_and_page(
        browser_instance,
        e2e_config,
        mobile=True,
        base_url=live_server_guard,
        cf_ip=next_isolated_cf_ip(),
    )
    try:
        with expect_clean_page(page, tracker):
            yield page
    finally:
        ctx.close()


@pytest.fixture(scope="function")
def page_error_tracker(clean_page: Page) -> PageErrorTracker:
    """Expose PageErrorTracker attached to clean_page for tests that intentionally clear or allow errors."""
    tracker = getattr(clean_page, "_adstratica_error_tracker", None)
    assert isinstance(tracker, PageErrorTracker)
    return tracker
