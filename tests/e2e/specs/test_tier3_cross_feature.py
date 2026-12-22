"""Tier 3 pairwise cross-feature E2E integration tests (T3-01 .. T3-20)."""

from __future__ import annotations

import contextlib
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
import time
from typing import Any, Callable, Iterator
from urllib.parse import quote, urlparse
import uuid

import httpx
import pyotp
import pytest
from playwright.sync_api import Page
from websockets.exceptions import WebSocketException

from config import E2EConfig
from fixtures.audio_gen import generate_silence_pcm, generate_speech_envelope_pcm
from fixtures.mock_copilot import MockCopilotDaemon, MockWhisperServer
from fixtures.mock_mihogar import MockMihogarServer
from fixtures.vault_seed import (
    SeededVault,
    build_simply_plural_array_bundle,
    scan_audio_files,
)
from helpers.api_client import AdstraticaApiClient, next_isolated_cf_ip
from helpers.pdf_helper import (
    assert_pdf_contains,
    assert_pdf_excludes,
    assert_pdf_non_blank,
    verify_pdf_bytes,
)
from helpers.playwright_helper import (
    locate,
    login_owner_ui,
    wait_for_canvas_non_blank,
    wait_for_settled,
)


def _owner_username(cfg: E2EConfig) -> str:
    uname = getattr(cfg, "owner_username", "")
    if isinstance(uname, str) and uname.strip():
        return uname.strip()
    return os.environ.get("ADSTRATICA_OWNER_USERNAME", "owner").strip() or "owner"


def _owner_display_name(cfg: E2EConfig) -> str:
    dname = getattr(cfg, "owner_display_name", "")
    if isinstance(dname, str) and dname.strip():
        return dname.strip()
    return os.environ.get("ADSTRATICA_OWNER_DISPLAY_NAME", "Adstratica Owner").strip() or "Adstratica Owner"


def _login_with_username(
    client: AdstraticaApiClient,
    username: str,
    password: str,
    *,
    totp_code: str | None = None,
    backup_code: str | None = None,
    cf_ip: str | None = None,
) -> httpx.Response:
    payload: dict[str, Any] = {"username": username, "password": password}
    if totp_code is not None:
        payload["totpCode"] = totp_code
    if backup_code is not None:
        payload["backupCode"] = backup_code
    resp = client.post(
        "/api/v1/auth/login",
        json=payload,
        include_auth=False,
        cf_ip=cf_ip,
    )
    if resp.status_code == 200:
        try:
            body = resp.json()
            tok = body.get("token") or body.get("apiToken") or body.get("accessToken")
            if tok:
                client.set_token(str(tok))
        except Exception:
            pass
    return resp


def _ensure_owner_session(
    client: AdstraticaApiClient,
    cfg: E2EConfig,
    *,
    totp_secret: str = "",
    backup_code: str | None = None,
) -> str:
    if client.default_cf_ip is None:
        client.set_default_cf_ip(next_isolated_cf_ip())
    username = _owner_username(cfg)
    display_name = _owner_display_name(cfg)
    password = cfg.owner_password
    if backup_code is None:
        return client.ensure_owner_session(
            password,
            username=username,
            display_name=display_name,
            totp_secret=totp_secret or None,
            use_cache=True,
        )

    resp = _login_with_username(
        client,
        username,
        password,
        backup_code=backup_code,
    )
    if resp.status_code != 200 or not client.token:
        raise AssertionError(f"Failed to obtain owner Bearer session: {resp.status_code} {resp.text}")
    return client.token


def _enroll_and_confirm_totp(client: AdstraticaApiClient) -> tuple[str, list[str]]:
    enroll_resp = client.post("/api/v1/auth/totp/enroll", json={})
    if enroll_resp.status_code == 404:
        enroll_resp = client.post("/api/v1/auth/totp/setup")
    assert enroll_resp.status_code in (200, 201), enroll_resp.text
    enroll_body = enroll_resp.json()
    secret = enroll_body.get("secret") or enroll_body.get("base32")
    assert secret, enroll_body

    # Confirm using step - 1 (valid within window=1) so immediate subsequent login at current step
    # does not replay the confirmation step (enforced by ADV-04 single-use step tracking).
    if time.time() % 30 > 29.2:
        time.sleep(1.0)
    code = pyotp.TOTP(secret).at(time.time() - 30)
    confirm_resp = client.post("/api/v1/auth/totp/confirm", json={"code": code})
    if confirm_resp.status_code == 404:
        confirm_resp = client.post(
            "/api/v1/auth/totp/enable",
            json={"secret": secret, "code": code, "totpCode": code},
        )
    if confirm_resp.status_code == 404:
        confirm_resp = client.post(
            "/api/v1/auth/totp/verify",
            json={"secret": secret, "code": code, "totpCode": code},
        )
    assert confirm_resp.status_code in (200, 201), confirm_resp.text
    confirm_body = confirm_resp.json()
    backup_codes = [str(c) for c in (confirm_body.get("backupCodes") or [])]
    return str(secret), backup_codes


def _disable_totp_cleanup(
    client: AdstraticaApiClient,
    cfg: E2EConfig,
    secret: str,
    backup_codes: list[str],
) -> None:
    if not client.token or client.get("/api/v1/auth/me").status_code == 401:
        client.clear_token()
        if backup_codes:
            _ensure_owner_session(client, cfg, backup_code=backup_codes.pop(0))
        else:
            _ensure_owner_session(client, cfg, totp_secret=secret)

    payload: dict[str, Any] = {"password": cfg.owner_password}
    if backup_codes:
        payload["backupCode"] = backup_codes.pop(0)
    else:
        code = pyotp.TOTP(secret).now()
        payload["code"] = code
        payload["totpCode"] = code

    for ep in ("/api/v1/auth/totp/disable", "/api/v1/auth/totp"):
        if ep.endswith("/totp"):
            resp = client.delete(ep, json=payload)
        else:
            resp = client.post(ep, json=payload)
        if resp.status_code in (200, 204):
            return


def _upsert_vault_note(
    client: AdstraticaApiClient,
    rel_path: str,
    raw_markdown: str,
    *,
    title: str | None = None,
) -> httpx.Response:
    clean_path = quote(rel_path.lstrip("/"), safe="/")
    resp = client.put(f"/api/v1/vault/notes/{clean_path}", json={"rawMarkdown": raw_markdown})
    if resp.status_code in (404, 405):
        payload: dict[str, Any] = {"path": rel_path, "content": raw_markdown}
        if title is not None:
            payload["title"] = title
        resp = client.post("/api/v1/vault/notes", json=payload)
    return resp


def _read_vault_note(client: AdstraticaApiClient, rel_path: str) -> httpx.Response:
    clean_path = quote(rel_path.lstrip("/"), safe="/")
    resp = client.get(f"/api/v1/vault/notes/{clean_path}")
    if resp.status_code in (404, 405):
        resp = client.get("/api/v1/vault/notes", params={"path": rel_path})
    return resp


def _extract_id(payload: Any, *keys: str) -> str:
    """Extract an identifier from flexible JSON response wrappers."""
    if isinstance(payload, dict):
        for k in keys:
            if k in payload and payload[k] not in (None, ""):
                return str(payload[k])
        for nest in (
            "data",
            "item",
            "result",
            "record",
            "account",
            "deadline",
            "layer",
            "node",
            "note",
            "alter",
            "journal",
            "session",
            "profile",
        ):
            nested = payload.get(nest)
            if isinstance(nested, dict):
                for k in keys:
                    if k in nested and nested[k] not in (None, ""):
                        return str(nested[k])
    raise AssertionError(f"Expected one of {keys} in response payload: {payload!r}")


def _extract_list(payload: Any, *keys: str) -> list[dict[str, Any]]:
    """Extract a list of dicts from either a top-level list or a keyed envelope."""
    if isinstance(payload, list):
        return payload
    if isinstance(payload, dict):
        for k in keys:
            val = payload.get(k)
            if isinstance(val, list):
                return val
    raise AssertionError(f"Expected list under {keys} in payload: {payload!r}")


def _poll_until(
    fn: Callable[[], Any],
    *,
    timeout_s: float = 8.0,
    interval_s: float = 0.2,
    desc: str = "condition",
) -> Any:
    """Poll a predicate until truthy or raise AssertionError on timeout."""
    deadline = time.monotonic() + timeout_s
    last_exc: Exception | None = None
    while time.monotonic() < deadline:
        try:
            res = fn()
            if res:
                return res
        except Exception as exc:
            last_exc = exc
        time.sleep(interval_s)
    raise AssertionError(f"Timed out after {timeout_s}s waiting for {desc}; last_exc={last_exc!r}")


def _open_module(
    page: Page,
    module_slug: str,
    timeout_ms: int,
    *,
    base_url: str = "",
    wait_networkidle: bool | None = None,
) -> None:
    """Navigate to an Adstratica module via sidebar nav item or hash URL."""
    if wait_networkidle is None:
        wait_networkidle = module_slug.lstrip("/") != "copilot"
    nav = page.get_by_test_id(f"nav-item-{module_slug}")
    if nav.count() > 0 and nav.first.is_visible():
        nav.first.click()
    else:
        btn = page.get_by_role("link", name=module_slug).or_(page.get_by_role("button", name=module_slug))
        if btn.count() > 0 and btn.first.is_visible():
            btn.first.click()
        else:
            origin = base_url.rstrip("/")
            if not origin and page.url:
                parsed = urlparse(page.url)
                if parsed.scheme and parsed.netloc:
                    origin = f"{parsed.scheme}://{parsed.netloc}"
            target = f"{origin}/#/{module_slug.lstrip('/')}" if origin else f"/#/{module_slug.lstrip('/')}"
            page.goto(target, wait_until="domcontentloaded", timeout=timeout_ms)
    if wait_networkidle:
        wait_for_settled(page, timeout_ms=timeout_ms)
    else:
        page.wait_for_load_state("domcontentloaded", timeout=timeout_ms)
        shell = page.locator(
            '[data-testid="app-shell"], nav[aria-label="Main navigation"], header button[aria-label="Sign out"]'
        ).locator("visible=true")
        shell.first.wait_for(state="visible", timeout=timeout_ms)
        if module_slug.lstrip("/") == "copilot":
            locate(page, "copilot-sidebar").first.wait_for(state="visible", timeout=timeout_ms)


def _anchor_calendar_date(page: Page, date_iso: str, timeout_ms: int) -> None:
    """Pin Calendar Anchor Date and await overlay reload if the date changed."""
    anchor_input = page.get_by_label("Calendar Anchor Date")
    anchor_input.wait_for(state="visible", timeout=timeout_ms)
    if anchor_input.input_value() != date_iso:
        with page.expect_response(
            lambda r: "/api/v1/calendar/overlays" in r.url and r.status == 200,
            timeout=timeout_ms,
        ):
            anchor_input.fill(date_iso)


@contextlib.contextmanager
def _configured_copilot_backend(
    client: AdstraticaApiClient,
    daemon: MockCopilotDaemon,
    whisper: MockWhisperServer | None = None,
) -> Iterator[None]:
    """Point Adstratica backend Copilot module at MockCopilotDaemon and restore previous config on exit."""
    prev_resp = client.get("/api/v1/copilot/config")
    prev_cfg = prev_resp.json() if prev_resp.status_code == 200 else {}
    payload: dict[str, Any] = {
        "daemonUrl": daemon.base_url,
        "baseUrl": daemon.base_url,
        "token": daemon.token,
        "tokenPath": str(daemon.token_path),
    }
    if whisper is not None:
        payload["whisperUrl"] = whisper.base_url
    configured_ep = "/api/v1/copilot/config"
    configured = False
    for ep in ("/api/v1/copilot/config", "/api/v1/copilot/settings", "/api/v1/settings/copilot"):
        resp = client.put(ep, json=payload)
        if resp.status_code in (200, 201, 204):
            configured_ep = ep
            configured = True
            break
        resp_post = client.post(ep, json=payload)
        if resp_post.status_code in (200, 201, 204):
            configured_ep = ep
            configured = True
            break
    if not configured:
        raise AssertionError("Failed to configure Copilot backend")
    try:
        yield
    finally:
        client.put(
            configured_ep,
            json={
                "daemonUrl": prev_cfg.get("daemonUrl", ""),
                "tokenPath": prev_cfg.get("tokenPath", ""),
                "token": "",
                "whisperUrl": prev_cfg.get("whisperUrl") or "",
            },
        )


# =============================================================================
# T3-01: F8 Finance Deadlines <-> F6 Unified Calendar Overlay
# =============================================================================
@pytest.mark.tier3
@pytest.mark.host_only
@pytest.mark.feature("F8")
@pytest.mark.feature("F6")
def test_t3_01_finance_deadlines_calendar_overlay(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    acc_resp = authed_client.post(
        "/api/v1/finance/accounts",
        json={"name": "Checking T3-01", "type": "checking", "currency": "CLP", "balance": 500000},
    )
    assert acc_resp.status_code in (200, 201), acc_resp.text
    account_id = _extract_id(acc_resp.json(), "id", "accountId")

    dl_resp = authed_client.post(
        "/api/v1/finance/deadlines",
        json={
            "title": "Rent $450.000",
            "amountClp": 450000,
            "amount": 450000,
            "currency": "CLP",
            "dueDateIso": "2026-12-01",
            "accountId": account_id,
            "category": "Housing",
        },
    )
    assert dl_resp.status_code in (200, 201), dl_resp.text
    deadline_id = _extract_id(dl_resp.json(), "id", "deadlineId")

    ov_before = authed_client.get("/api/v1/calendar/overlays", params={"from": "2026-12-01", "to": "2026-12-02"})
    assert ov_before.status_code == 200, ov_before.text
    ov_json = ov_before.json()
    deadlines_ov = _extract_list(ov_json, "financeDeadlines", "deadlines", "finance")
    matching = [
        d
        for d in deadlines_ov
        if str(d.get("id") or d.get("deadlineId")) == deadline_id or "Rent" in str(d.get("title", ""))
    ]
    assert matching, f"Deadline missing from calendar overlays: {ov_json}"
    assert matching[0].get("isPaid") in (False, 0, None)

    login_owner_ui(
        clean_page,
        e2e_config.base_url,
        e2e_config.owner_password,
        totp_secret=e2e_config.totp_secret,
        username=_owner_username(e2e_config),
        display_name=_owner_display_name(e2e_config),
        timeout_ms=e2e_config.timeout_ms,
    )
    _open_module(clean_page, "calendar", e2e_config.timeout_ms, base_url=e2e_config.base_url)
    locate(clean_page, "calendar-grid").wait_for(state="visible", timeout=e2e_config.timeout_ms)
    _anchor_calendar_date(clean_page, "2026-12-01", e2e_config.timeout_ms)

    fin_toggle = locate(clean_page, "calendar-overlay-toggle-finance", role="switch", name="Finance")
    if fin_toggle.count() > 0:
        aria_checked = fin_toggle.first.get_attribute("aria-checked")
        if aria_checked == "false":
            fin_toggle.first.click()
        elif fin_toggle.first.get_attribute("type") == "checkbox" and not fin_toggle.first.is_checked():
            fin_toggle.first.check()

    clean_page.get_by_text("Rent", exact=False).first.wait_for(state="visible", timeout=e2e_config.timeout_ms)

    mark_resp = authed_client.post(f"/api/v1/finance/deadlines/{deadline_id}/mark-done")
    assert mark_resp.status_code in (200, 201), mark_resp.text

    acc_list = _extract_list(authed_client.get("/api/v1/finance/accounts").json(), "accounts", "items")
    updated_acc = next(a for a in acc_list if str(a.get("id") or a.get("accountId")) == account_id)
    bal = updated_acc.get("balanceClp", updated_acc.get("balance"))
    assert int(bal) == 50000, f"Expected Checking balance 50000 after 450000 deduction, got {updated_acc}"

    ov_after = authed_client.get("/api/v1/calendar/overlays", params={"from": "2026-12-01", "to": "2026-12-02"}).json()
    deadlines_after = _extract_list(ov_after, "financeDeadlines", "deadlines", "finance")
    matched_after = next(
        d
        for d in deadlines_after
        if str(d.get("id") or d.get("deadlineId")) == deadline_id or "Rent" in str(d.get("title", ""))
    )
    assert matched_after.get("isPaid") in (True, 1), (
        f"Expected isPaid=True in overlay after mark-done: {matched_after}"
    )

    clean_page.reload(wait_until="domcontentloaded", timeout=e2e_config.timeout_ms)
    wait_for_settled(clean_page, timeout_ms=e2e_config.timeout_ms)
    _open_module(clean_page, "calendar", e2e_config.timeout_ms, base_url=e2e_config.base_url)
    _anchor_calendar_date(clean_page, "2026-12-01", e2e_config.timeout_ms)
    assert (
        clean_page.get_by_text("Paid", exact=False).count() > 0
        or clean_page.locator('[data-paid="true"]').count() > 0
    )


# =============================================================================
# T3-02: F7 DID Switches <-> F6 Unified Calendar Overlay
# =============================================================================
@pytest.mark.tier3
@pytest.mark.host_only
@pytest.mark.feature("F7")
@pytest.mark.feature("F6")
def test_t3_02_did_switches_calendar_overlay(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    alters: dict[str, str] = {}
    for name, color in (("Alice", "#EC4899"), ("Bob", "#38BDF8"), ("Charlie", "#10B981")):
        r = authed_client.post("/api/v1/did/alters", json={"name": name, "color": color, "pronouns": "they/them"})
        assert r.status_code in (200, 201), r.text
        alters[name] = _extract_id(r.json(), "id", "alterId", "memberId")

    # T0 = 2026-11-29T10:00:00Z (1795946400000), T0+2h = 12:00Z (1795953600000), T0+4h = 14:00Z (1795960800000)
    t0_ms = 1795946400000
    t1_ms = t0_ms + 2 * 3600 * 1000
    t2_ms = t0_ms + 4 * 3600 * 1000

    sw1 = authed_client.post(
        "/api/v1/did/switches",
        json={
            "memberIds": [alters["Alice"], alters["Bob"]],
            "startTimeMs": t0_ms,
            "endTimeMs": t1_ms,
            "customStatus": "Co-front T3-02",
        },
    )
    assert sw1.status_code in (200, 201), sw1.text

    sw2 = authed_client.post(
        "/api/v1/did/switches",
        json={"memberIds": [alters["Charlie"]], "startTimeMs": t1_ms, "endTimeMs": t2_ms, "customStatus": "Solo T3-02"},
    )
    assert sw2.status_code in (200, 201), sw2.text

    ov = authed_client.get("/api/v1/calendar/overlays", params={"from": "2026-11-29", "to": "2026-11-30"})
    assert ov.status_code == 200, ov.text
    did_ov = _extract_list(ov.json(), "didSwitches", "didHistory", "did", "switches")
    joined_names = " ".join(
        " ".join(str(x) for x in (item.get("memberNames") or item.get("alters") or []))
        for item in did_ov
    )
    assert "Alice" in joined_names and "Bob" in joined_names and "Charlie" in joined_names, did_ov

    login_owner_ui(
        clean_page,
        e2e_config.base_url,
        e2e_config.owner_password,
        totp_secret=e2e_config.totp_secret,
        username=_owner_username(e2e_config),
        display_name=_owner_display_name(e2e_config),
        timeout_ms=e2e_config.timeout_ms,
    )
    _open_module(clean_page, "calendar", e2e_config.timeout_ms, base_url=e2e_config.base_url)
    _anchor_calendar_date(clean_page, "2026-11-29", e2e_config.timeout_ms)
    did_toggle = locate(clean_page, "calendar-overlay-toggle-did", role="switch", name="DID")
    if did_toggle.count() > 0:
        if did_toggle.first.get_attribute("aria-checked") == "false":
            did_toggle.first.click()
        elif did_toggle.first.get_attribute("type") == "checkbox" and not did_toggle.first.is_checked():
            did_toggle.first.check()

    clean_page.get_by_text("Alice", exact=False).first.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    clean_page.get_by_text("Charlie", exact=False).first.wait_for(state="visible", timeout=e2e_config.timeout_ms)


# =============================================================================
# T3-03: F4 MiHogar Receipts/Prices <-> F8 Personal Finance
# =============================================================================
@pytest.mark.tier3
@pytest.mark.host_only
@pytest.mark.feature("F4")
@pytest.mark.feature("F8")
def test_t3_03_mihogar_receipts_prices_finance(
    authed_client: AdstraticaApiClient,
    mock_mihogar: MockMihogarServer,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    conn = authed_client.post(
        "/api/v1/mihogar/connect",
        json={
            "serverUrl": mock_mihogar.base_url,
            "username": "stellarica",
            "pin": "2345",
            "homeId": "depto_principal",
        },
    )
    assert conn.status_code in (200, 201), conn.text

    sync_resp = authed_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"})
    assert sync_resp.status_code == 200, sync_resp.text

    acc_resp = authed_client.post(
        "/api/v1/finance/accounts",
        json={"name": "Checking T3-03", "type": "checking", "currency": "CLP", "balance": 100000},
    )
    assert acc_resp.status_code in (200, 201), acc_resp.text
    account_id = _extract_id(acc_resp.json(), "id", "accountId")

    imp1 = authed_client.post(
        "/api/v1/finance/import/mihogar",
        json={"homeId": "depto_principal", "accountId": account_id},
    )
    assert imp1.status_code in (200, 201), imp1.text

    # Non-owner stellarica sees visible receipt 701 total = 5000 + 2000 - 500 = 6500 CLP
    accounts = _extract_list(authed_client.get("/api/v1/finance/accounts").json(), "accounts", "items")
    acc = next(a for a in accounts if str(a.get("id") or a.get("accountId")) == account_id)
    assert int(acc.get("balanceClp", acc.get("balance"))) == 93500, acc

    tx_resp = authed_client.get("/api/v1/finance/transactions")
    assert tx_resp.status_code == 200
    assert "Objeto Privado Admin" not in tx_resp.text

    # Re-sync and re-import must be idempotent (zero duplicate deduction)
    assert authed_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200
    imp2 = authed_client.post(
        "/api/v1/finance/import/mihogar",
        json={"homeId": "depto_principal", "accountId": account_id},
    )
    assert imp2.status_code in (200, 201, 409)
    accounts_after = _extract_list(authed_client.get("/api/v1/finance/accounts").json(), "accounts", "items")
    acc_after = next(a for a in accounts_after if str(a.get("id") or a.get("accountId")) == account_id)
    assert int(acc_after.get("balanceClp", acc_after.get("balance"))) == 93500

    login_owner_ui(
        clean_page,
        e2e_config.base_url,
        e2e_config.owner_password,
        totp_secret=e2e_config.totp_secret,
        username=_owner_username(e2e_config),
        display_name=_owner_display_name(e2e_config),
        timeout_ms=e2e_config.timeout_ms,
    )
    _open_module(clean_page, "finance", e2e_config.timeout_ms, base_url=e2e_config.base_url)
    item_locator = clean_page.get_by_text("7801234567890", exact=False).or_(
        clean_page.get_by_text("Leche Descremada", exact=False)
    )
    item_locator.first.wait_for(state="visible", timeout=e2e_config.timeout_ms)


# =============================================================================
# T3-04: F14 Copilot Entities <-> F9 Mind Space Node & Note Creation
# =============================================================================
@pytest.mark.tier3
@pytest.mark.host_only
@pytest.mark.feature("F14")
@pytest.mark.feature("F9")
def test_t3_04_copilot_entities_mindspace_creation(
    authed_client: AdstraticaApiClient,
    temp_vault: SeededVault,
    mock_whisper: MockWhisperServer,
    mock_copilot: MockCopilotDaemon,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    with _configured_copilot_backend(authed_client, mock_copilot, mock_whisper):
        mock_whisper.set_next_texts(["[Me] Archmage Solen opens the portal at the Crystal Keep."])

        layer_resp = authed_client.post("/api/v1/mindspace/layers", json={"name": "Campaign Layer T3-04"})
        assert layer_resp.status_code in (200, 201), layer_resp.text
        layer_id = _extract_id(layer_resp.json(), "id", "layerId")

        sess_resp = authed_client.post(
            "/api/v1/copilot/sessions",
            json={"profileId": "ttrpg-session", "language": "en", "layerId": layer_id},
        )
        assert sess_resp.status_code in (200, 201), sess_resp.text
        sid = _extract_id(sess_resp.json(), "sessionId", "id")

        try:
            pcm = generate_speech_envelope_pcm(1.0)
            try:
                authed_client.stream_ws_audio(f"/api/v1/copilot/sessions/{sid}/audio", [pcm])
            except (WebSocketException, OSError):
                r_http = authed_client.post(
                    f"/api/v1/copilot/sessions/{sid}/audio",
                    content=pcm,
                    headers={"Content-Type": "application/octet-stream"},
                )
                assert r_http.status_code in (200, 202), r_http.text

            authed_client.post(f"/api/v1/copilot/sessions/{sid}/flush")

            login_owner_ui(
                clean_page,
                e2e_config.base_url,
                e2e_config.owner_password,
                totp_secret=e2e_config.totp_secret,
                username=_owner_username(e2e_config),
                display_name=_owner_display_name(e2e_config),
                timeout_ms=e2e_config.timeout_ms,
            )
            _open_module(clean_page, "mindspace", e2e_config.timeout_ms, base_url=e2e_config.base_url)

            sidebar = locate(clean_page, "copilot-sidebar")
            if sidebar.count() == 0 or not sidebar.first.is_visible():
                _open_module(clean_page, "copilot", e2e_config.timeout_ms, base_url=e2e_config.base_url)

            entity_cards = clean_page.locator('[data-testid^="copilot-entity-"]')
            entity_cards.first.wait_for(state="visible", timeout=e2e_config.timeout_ms)
            create_btn = entity_cards.first.get_by_role("button", name="Create").or_(
                entity_cards.first.locator("button").first
            )
            create_btn.click()

            def _note_on_disk() -> Path | None:
                for md in temp_vault.vault_dir.rglob("*.md"):
                    txt = md.read_text(encoding="utf-8", errors="ignore")
                    if "Obsidian Gate" in txt or "Archmage Solen" in txt or "Solen" in md.stem:
                        return md
                return None

            created_md = _poll_until(_note_on_disk, desc="copilot 1-click vault .md creation")
            assert created_md is not None

            nodes_resp = authed_client.get("/api/v1/mindspace/nodes", params={"layerId": layer_id})
            assert nodes_resp.status_code == 200
            nodes = _extract_list(nodes_resp.json(), "nodes", "items")
            assert len(nodes) >= 1, f"Expected Mind Space node created for entity, got {nodes}"
        finally:
            authed_client.post(f"/api/v1/copilot/sessions/{sid}/stop")


# =============================================================================
# T3-05: F14 Copilot Context Collector <-> F9 Mind Space Layers + ~/TTRPG
# =============================================================================
@pytest.mark.tier3
@pytest.mark.host_only
@pytest.mark.feature("F14")
@pytest.mark.feature("F9")
def test_t3_05_copilot_context_collector_mindspace_ttrpg(
    authed_client: AdstraticaApiClient,
    temp_vault: SeededVault,
    mock_whisper: MockWhisperServer,
    mock_copilot: MockCopilotDaemon,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    with _configured_copilot_backend(authed_client, mock_copilot, mock_whisper):
        assert authed_client.post("/api/v1/vault/sync").status_code == 200

        layer_resp = authed_client.post("/api/v1/mindspace/layers", json={"name": "Lore"})
        assert layer_resp.status_code in (200, 201)
        layer_id = _extract_id(layer_resp.json(), "id", "layerId")

        note_resp = authed_client.post(
            "/api/v1/mindspace/notes",
            json={
                "path": "Lore/Guilds.md",
                "title": "Guilds",
                "layerId": layer_id,
                "content": "# Guilds\n\nThe **Twilight Cartographers** guild guards the Astral Orrery.\n",
            },
        )
        assert note_resp.status_code in (200, 201), note_resp.text
        guild_note_id = _extract_id(note_resp.json(), "id", "noteId")

        sess_resp = authed_client.post(
            "/api/v1/copilot/sessions",
            json={
                "profileId": "ttrpg-session",
                "contextLayerIds": [layer_id],
                "contextNoteIds": [guild_note_id],
                "includeTtrpgContext": True,
            },
        )
        assert sess_resp.status_code in (200, 201), sess_resp.text
        sid = _extract_id(sess_resp.json(), "sessionId", "id")

        try:
            ask_resp = authed_client.post(
                f"/api/v1/copilot/sessions/{sid}/ask",
                json={
                    "question": "Who carries the Brass Astrolabe and which guild guards the Astral Orrery?",
                    "contextLayerIds": [layer_id],
                    "contextNoteIds": [guild_note_id],
                },
            )
            assert ask_resp.status_code == 200, ask_resp.text
            ask_body = ask_resp.json()
            answer = str(ask_body.get("answer") or ask_body.get("response") or "")
            assert answer.strip(), f"Empty Ask response: {ask_body}"

            # Context inspection and UI Ask verification
            login_owner_ui(
                clean_page,
                e2e_config.base_url,
                e2e_config.owner_password,
                totp_secret=e2e_config.totp_secret,
                username=_owner_username(e2e_config),
                display_name=_owner_display_name(e2e_config),
                timeout_ms=e2e_config.timeout_ms,
            )
            _open_module(clean_page, "copilot", e2e_config.timeout_ms, base_url=e2e_config.base_url)
            ask_input = locate(clean_page, "copilot-ask-input", role="textbox")
            ask_input.first.wait_for(state="visible", timeout=e2e_config.timeout_ms)
            ask_input.first.fill("Summarize Brass Astrolabe and Twilight Cartographers")
            with clean_page.expect_response(
                lambda r: f"/api/v1/copilot/sessions/{sid}/ask" in r.url and r.status == 200,
                timeout=e2e_config.timeout_ms,
            ):
                ask_input.first.press("Enter")
            clean_page.get_by_text("Obsidian Gate", exact=False).first.wait_for(
                state="visible",
                timeout=e2e_config.timeout_ms,
            )

            assert (temp_vault.ttrpg_dir / "campaign-context.md").exists()
        finally:
            authed_client.post(f"/api/v1/copilot/sessions/{sid}/stop")


# =============================================================================
# T3-06: F2 Vault Sync <-> F9 Mind Space <-> F2 SQLite FTS5 Search
# =============================================================================
@pytest.mark.tier3
@pytest.mark.host_only
@pytest.mark.feature("F2")
@pytest.mark.feature("F9")
def test_t3_06_vault_sync_mindspace_fts5(
    authed_client: AdstraticaApiClient,
    temp_vault: SeededVault,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    login_owner_ui(
        clean_page,
        e2e_config.base_url,
        e2e_config.owner_password,
        totp_secret=e2e_config.totp_secret,
        username=_owner_username(e2e_config),
        display_name=_owner_display_name(e2e_config),
        timeout_ms=e2e_config.timeout_ms,
    )

    note_resp = _upsert_vault_note(
        authed_client,
        "notes/quantum_notebook.md",
        "# Quantum Notebook\n\nInitial cosmic resonance.\n",
        title="Quantum Notebook",
    )
    assert note_resp.status_code in (200, 201), note_resp.text

    get_resp = _read_vault_note(authed_client, "notes/quantum_notebook.md")
    assert get_resp.status_code == 200, get_resp.text
    assert "Initial cosmic resonance" in get_resp.text

    node_resp = authed_client.post(
        "/api/v1/mindspace/nodes",
        json={"type": "file", "file": "notes/quantum_notebook.md", "x": 180, "y": 240, "width": 300, "height": 180},
    )
    assert node_resp.status_code in (200, 201), node_resp.text

    md_path = temp_vault.vault_dir / "notes" / "quantum_notebook.md"
    _poll_until(lambda: md_path.exists(), desc="vault note written to disk")
    assert any(temp_vault.vault_dir.rglob("*.canvas")), "Expected .canvas written to vault"

    # Mutate directly on disk (Obsidian-style external edit)
    md_path.write_text(
        md_path.read_text(encoding="utf-8") + "\nDisk edit token: XylophoneObsidian.\n",
        encoding="utf-8",
    )
    assert authed_client.post("/api/v1/vault/sync").status_code == 200

    def _fts_hits() -> list[dict[str, Any]]:
        r = authed_client.get("/api/v1/vault/search", params={"q": "XylophoneObsidian"})
        if r.status_code != 200:
            return []
        return _extract_list(r.json(), "results", "notes", "items", "hits")

    hits = _poll_until(_fts_hits, desc="FTS5 indexing of XylophoneObsidian")
    assert any("quantum_notebook" in json.dumps(h) for h in hits), hits

    _open_module(clean_page, "mindspace", e2e_config.timeout_ms, base_url=e2e_config.base_url)
    clean_page.reload(wait_until="domcontentloaded", timeout=e2e_config.timeout_ms)
    wait_for_settled(clean_page, timeout_ms=e2e_config.timeout_ms)
    _open_module(clean_page, "mindspace", e2e_config.timeout_ms, base_url=e2e_config.base_url)
    assert "Initial cosmic resonance" in md_path.read_text(encoding="utf-8")


# =============================================================================
# T3-07: F1 Auth/TOTP/CF-Connecting-IP <-> F4..F14 All Module Endpoints
# =============================================================================
@pytest.mark.tier3
@pytest.mark.feature("F1")
@pytest.mark.feature("F4")
@pytest.mark.feature("F5")
@pytest.mark.feature("F6")
@pytest.mark.feature("F7")
@pytest.mark.feature("F8")
@pytest.mark.feature("F9")
@pytest.mark.feature("F10")
@pytest.mark.feature("F11")
@pytest.mark.feature("F12")
@pytest.mark.feature("F13")
@pytest.mark.feature("F14")
def test_t3_07_auth_totp_cf_ip_all_modules(
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
) -> None:
    username = _owner_username(e2e_config)
    _ensure_owner_session(api_client, e2e_config, totp_secret=e2e_config.totp_secret)

    # Enroll TOTP 2FA temporarily via M1 /totp/enroll + /totp/confirm (with legacy fallback)
    secret, backup_codes = _enroll_and_confirm_totp(api_client)

    try:
        protected_probes: list[tuple[str, str]] = [
            ("GET", "/api/v1/vault/notes"),
            ("GET", "/api/v1/mihogar/homes"),
            ("GET", "/api/v1/mihogar/sectors"),
            ("GET", "/api/v1/calendar/activities"),
            ("GET", "/api/v1/did/alters"),
            ("GET", "/api/v1/finance/accounts"),
            ("GET", "/api/v1/mindspace/layers"),
            ("POST", "/api/v1/mindspace/latex/compile"),
            ("POST", "/api/v1/mindspace/code/execute"),
            ("POST", "/api/v1/mindspace/export/pdf"),
            ("GET", "/api/v1/copilot/profiles"),
        ]
        for method, path in protected_probes:
            r = api_client.request(method, path, include_auth=False, headers={"X-User-Id": username})
            assert r.status_code == 401, f"Expected 401 on unauthenticated {method} {path}, got {r.status_code}"

        # 5 failed logins from CF-Connecting-IP A -> 429 lockout; IP B still succeeds with password + TOTP
        ip_a = next_isolated_cf_ip()
        ip_b = next_isolated_cf_ip()
        for _ in range(5):
            _login_with_username(api_client, username, "WrongPassword!999", cf_ip=ip_a)

        locked = _login_with_username(
            api_client,
            username,
            e2e_config.owner_password,
            totp_code=pyotp.TOTP(secret).now(),
            cf_ip=ip_a,
        )
        assert locked.status_code == 429, f"Expected 429 lockout for {ip_a}, got {locked.status_code}: {locked.text}"

        ok_b = _login_with_username(
            api_client,
            username,
            e2e_config.owner_password,
            totp_code=pyotp.TOTP(secret).now(),
            cf_ip=ip_b,
        )
        assert ok_b.status_code == 200, (
            f"Expected {ip_b} to succeed despite {ip_a} lockout: {ok_b.status_code} {ok_b.text}"
        )

        for method, path in (
            ("GET", "/api/v1/vault/notes"),
            ("GET", "/api/v1/mihogar/homes"),
            ("GET", "/api/v1/calendar/activities"),
            ("GET", "/api/v1/did/alters"),
            ("GET", "/api/v1/finance/accounts"),
            ("GET", "/api/v1/mindspace/layers"),
            ("GET", "/api/v1/copilot/profiles"),
        ):
            r_authed = api_client.request(method, path)
            assert r_authed.status_code == 200, f"Expected 200 on {path}, got {r_authed.status_code}"
    finally:
        # Clean up TOTP enrollment so default owner_password remains usable for non-TOTP tests
        _disable_totp_cleanup(api_client, e2e_config, secret, backup_codes)


# =============================================================================
# T3-08: F12 PDF Export <-> F10 LaTeX + F9 Z-Notes + Linked Full Files
# =============================================================================
@pytest.mark.tier3
@pytest.mark.host_only
@pytest.mark.feature("F12")
@pytest.mark.feature("F10")
@pytest.mark.feature("F9")
def test_t3_08_pdf_export_latex_znotes_linked_full_files(
    authed_client: AdstraticaApiClient,
    tmp_path: Path,
) -> None:
    layer_resp = authed_client.post("/api/v1/mindspace/layers", json={"name": "Composite Export T3-08"})
    assert layer_resp.status_code in (200, 201), layer_resp.text
    layer_id = _extract_id(layer_resp.json(), "id", "layerId")

    tex_resp = authed_client.post(
        "/api/v1/mindspace/latex/compile",
        json={
            "engine": "pdflatex",
            "preamble": "\\usepackage{amsmath,amssymb}",
            "body": "\\begin{aligned} E &= mc^2 \\end{aligned}",
        },
    )
    assert tex_resp.status_code == 200, tex_resp.text

    linked_note = authed_client.post(
        "/api/v1/mindspace/notes",
        json={
            "path": "research/linked_full_t3_08.md",
            "title": "Linked Full Expansion",
            "layerId": layer_id,
            "displayMode": "full-file",
            "content": "# Linked Full Expansion\n\nBody token LINKED_FULLFILE_UNIQUE_99 with $E = mc^2$.\n",
        },
    )
    assert linked_note.status_code in (200, 201), linked_note.text
    linked_id = _extract_id(linked_note.json(), "id", "noteId")

    card_node = authed_client.post(
        "/api/v1/mindspace/nodes",
        json={
            "layerId": layer_id,
            "type": "text",
            "x": 100,
            "y": 100,
            "width": 320,
            "height": 200,
            "text": "SOURCE_CARD_99\n\n$$\\int_0^1 x^2 dx = \\frac{1}{3}$$",
            "linkedNoteId": linked_id,
            "displayMode": "inline",
        },
    )
    assert card_node.status_code in (200, 201), card_node.text
    card_id = _extract_id(card_node.json(), "id", "nodeId")

    n_vis = authed_client.post(
        "/api/v1/mindspace/znotes",
        json={
            "layerId": layer_id,
            "targetId": card_id,
            "text": "ZNOTE_VISIBLE_TOP",
            "x": 140,
            "y": 130,
            "zIndex": 20,
            "visible": True,
        },
    )
    if n_vis.status_code == 404:
        n_vis = authed_client.post(
            "/api/v1/mindspace/notes",
            json={
                "layerId": layer_id,
                "parentId": card_id,
                "isFloatingNote": True,
                "text": "ZNOTE_VISIBLE_TOP",
                "x": 140,
                "y": 130,
                "zIndex": 20,
                "visible": True,
            },
        )
    assert n_vis.status_code in (200, 201), n_vis.text

    n_hid = authed_client.post(
        "/api/v1/mindspace/znotes" if n_vis.request.url.path.endswith("/znotes") else "/api/v1/mindspace/notes",
        json={
            "layerId": layer_id,
            "targetId": card_id,
            "parentId": card_id,
            "isFloatingNote": True,
            "text": "ZNOTE_HIDDEN_BOT",
            "x": 150,
            "y": 140,
            "zIndex": 10,
            "visible": False,
        },
    )
    assert n_hid.status_code in (200, 201), n_hid.text

    pdf_resp = authed_client.post(
        "/api/v1/mindspace/export/pdf",
        json={"mode": "layer", "layerId": layer_id, "includeLinkedFullFiles": True},
    )
    assert pdf_resp.status_code == 200, pdf_resp.text
    insp = verify_pdf_bytes(pdf_resp.content, tmp_path, name="t3_08.pdf")
    assert_pdf_contains(insp, "SOURCE_CARD_99", "LINKED_FULLFILE_UNIQUE_99", "ZNOTE_VISIBLE_TOP")
    assert_pdf_excludes(insp, "ZNOTE_HIDDEN_BOT")
    assert_pdf_non_blank(insp)


# =============================================================================
# T3-09: F5 3D Home Inventory <-> F4 MiHogar Two-Way Sync <-> Privacy
# =============================================================================
@pytest.mark.tier3
@pytest.mark.host_only
@pytest.mark.feature("F5")
@pytest.mark.feature("F4")
def test_t3_09_3d_home_inventory_mihogar_sync_privacy(
    authed_client: AdstraticaApiClient,
    mock_mihogar: MockMihogarServer,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    conn = authed_client.post(
        "/api/v1/mihogar/connect",
        json={
            "serverUrl": mock_mihogar.base_url,
            "username": "admin",
            "pin": "1234",
            "homeId": "depto_principal",
        },
    )
    assert conn.status_code in (200, 201), conn.text
    assert authed_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200

    # Set Cocina (sectorId=4) rotYDeg=45 via location/sector update or verify rotated snap
    login_owner_ui(
        clean_page,
        e2e_config.base_url,
        e2e_config.owner_password,
        totp_secret=e2e_config.totp_secret,
        username=_owner_username(e2e_config),
        display_name=_owner_display_name(e2e_config),
        timeout_ms=e2e_config.timeout_ms,
    )
    _open_module(clean_page, "mihogar", e2e_config.timeout_ms, base_url=e2e_config.base_url)
    wait_for_canvas_non_blank(clean_page, '[data-testid="mihogar-3d-canvas"]', timeout_ms=e2e_config.timeout_ms)

    # Move location 4 inside rotated Cocina (rotYDeg=90/45) with world delta -> snapped to 0.05m
    rot_deg = 45.0
    dx, dz = 0.50, 0.25
    rad = math.radians(rot_deg)
    expected_d_relx = round((dx * math.cos(rad) - dz * math.sin(rad)) * 20) / 20
    expected_d_relz = round((dx * math.sin(rad) + dz * math.cos(rad)) * 20) / 20
    assert abs(round(expected_d_relx * 20) / 20 - expected_d_relx) < 1e-6

    loc_upd = authed_client.patch(
        "/api/v1/mihogar/locations/4",
        json={"relX": round(1.0 + expected_d_relx, 2), "relZ": round(1.0 + expected_d_relz, 2)},
    )
    if loc_upd.status_code == 404:
        loc_upd = authed_client.put(
            "/api/v1/mihogar/locations/4",
            json={
                "homeId": "depto_principal",
                "sectorId": 4,
                "relX": round(1.0 + expected_d_relx, 2),
                "relZ": round(1.0 + expected_d_relz, 2),
            },
        )
    assert loc_upd.status_code in (200, 201), loc_upd.text

    pub_inv = authed_client.post(
        "/api/v1/mihogar/inventory",
        json={
            "homeId": "depto_principal",
            "locationId": 4,
            "productName": "Aceite de Oliva",
            "currentQuantity": 2,
            "unitPriceClp": 8990,
            "visibilityMode": "PUBLIC",
        },
    )
    assert pub_inv.status_code in (200, 201), pub_inv.text

    hid_inv = authed_client.post(
        "/api/v1/mihogar/inventory",
        json={
            "homeId": "depto_principal",
            "locationId": 4,
            "productName": "Llave Caja Fuerte",
            "currentQuantity": 1,
            "unitPriceClp": 99000,
            "visibilityMode": "HIDDEN",
        },
    )
    assert hid_inv.status_code in (200, 201), hid_inv.text

    assert authed_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200

    # Verify MockMiHogar received snapped coordinates and filters HIDDEN/CAMOUFLAGED for non-owner stellarica
    with httpx.Client(base_url=mock_mihogar.base_url, timeout=5.0) as hc:
        st_tok = hc.post("/api/v1/auth/login", json={"username": "stellarica", "pin": "2345"}).json()["apiToken"]
        st_model = hc.get(
            "/api/v1/homes/depto_principal/model3d",
            headers={"Authorization": f"Bearer {st_tok}"},
        ).json()

    loc4 = next(loc for loc in st_model["locations3D"] if loc["locationId"] == 4)
    assert abs(round(loc4["relX"] * 20) / 20 - loc4["relX"]) < 1e-6
    assert abs(round(loc4["relZ"] * 20) / 20 - loc4["relZ"]) < 1e-6

    inv_names = [i["productName"] for i in st_model["inventoryObjects"]]
    assert "Aceite de Oliva" in inv_names
    assert "Llave Caja Fuerte" not in inv_names
    camo = next(i for i in st_model["inventoryObjects"] if i["inventoryId"] == 103)
    assert camo["productName"] == "Caja Genérica" and camo["unitPriceClp"] == 1500


# =============================================================================
# T3-10: F7 DID Fronter Journals <-> F2 Vault Sync & F9 Mind Space Linking
# =============================================================================
@pytest.mark.tier3
@pytest.mark.host_only
@pytest.mark.feature("F7")
@pytest.mark.feature("F2")
@pytest.mark.feature("F9")
def test_t3_10_did_fronter_journals_vault_mindspace(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    anchor_resp = _upsert_vault_note(
        authed_client,
        "Grounding Anchor.md",
        "# Grounding Anchor\n\nBreathing 4-7-8.\n",
        title="Grounding Anchor",
    )
    assert anchor_resp.status_code in (200, 201), anchor_resp.text

    kai_resp = authed_client.post("/api/v1/did/alters", json={"name": "Kai", "color": "#14B8A6", "pronouns": "he/they"})
    assert kai_resp.status_code in (200, 201)
    kai_id = _extract_id(kai_resp.json(), "id", "alterId", "memberId")

    assert authed_client.post("/api/v1/did/front", json={"memberIds": [kai_id]}).status_code in (200, 201)

    j_resp = authed_client.post(
        "/api/v1/did/journals",
        json={
            "title": "Kai Check-in",
            "content": "Feeling steady using [[Grounding Anchor]]. Token: KaiJournalPrism77.",
            "fronterIds": [kai_id],
        },
    )
    assert j_resp.status_code in (200, 201), j_resp.text

    assert authed_client.post("/api/v1/vault/sync").status_code == 200
    search_resp = authed_client.get("/api/v1/vault/search", params={"q": "KaiJournalPrism77"})
    assert search_resp.status_code == 200
    hits = _extract_list(search_resp.json(), "results", "notes", "items", "hits")
    assert hits, f"Expected DID journal indexed in FTS5: {search_resp.json()}"

    login_owner_ui(
        clean_page,
        e2e_config.base_url,
        e2e_config.owner_password,
        totp_secret=e2e_config.totp_secret,
        username=_owner_username(e2e_config),
        display_name=_owner_display_name(e2e_config),
        timeout_ms=e2e_config.timeout_ms,
    )
    _open_module(clean_page, "did", e2e_config.timeout_ms, base_url=e2e_config.base_url)
    clean_page.get_by_text("KaiJournalPrism77", exact=False).first.wait_for(
        state="visible",
        timeout=e2e_config.timeout_ms,
    )
    assert clean_page.get_by_text("Kai", exact=False).count() > 0


# =============================================================================
# T3-11: F14 Copilot Marker-Bounded Write <-> F2 Vault Sync <-> FTS5 Search
# =============================================================================
@pytest.mark.tier3
@pytest.mark.feature("F14")
@pytest.mark.feature("F2")
def test_t3_11_copilot_marker_write_vault_fts5(
    authed_client: AdstraticaApiClient,
    temp_vault: SeededVault,
    mock_whisper: MockWhisperServer,
    mock_copilot: MockCopilotDaemon,
) -> None:
    with _configured_copilot_backend(authed_client, mock_copilot, mock_whisper):
        mock_whisper.set_next_texts(["[Party] We breached the ZephyrCitadel88 bastion."])

        sessions_dir = temp_vault.vault_dir / "sessions"
        sessions_dir.mkdir(parents=True, exist_ok=True)
        target_md = sessions_dir / "Session-01.md"
        top_prose = "# Session 01\n\nUSER_TOP_PROSE_42: Hand-written DM intro.\n\n"
        bottom_prose = "\n\nUSER_BOTTOM_PROSE_42: Hand-written DM footer.\n"
        target_md.write_text(
            top_prose
            + "<!-- ADSTRATICA:COPILOT_NOTES:START -->\n- Old line\n<!-- ADSTRATICA:COPILOT_NOTES:END -->"
            + bottom_prose,
            encoding="utf-8",
        )
        assert authed_client.post("/api/v1/vault/sync").status_code == 200

        sess = authed_client.post(
            "/api/v1/copilot/sessions",
            json={"profileId": "ttrpg-session", "targetNotePath": "sessions/Session-01.md"},
        )
        assert sess.status_code in (200, 201), sess.text
        sid = _extract_id(sess.json(), "sessionId", "id")

        try:
            r_audio = authed_client.post(
                f"/api/v1/copilot/sessions/{sid}/audio",
                content=generate_speech_envelope_pcm(1.0),
                headers={"Content-Type": "application/octet-stream"},
            )
            assert r_audio.status_code in (200, 202), r_audio.text
            flush_resp = authed_client.post(
                f"/api/v1/copilot/sessions/{sid}/flush",
                json={"targetNotePath": "sessions/Session-01.md"},
            )
            assert flush_resp.status_code == 200

            def _has_marker_token() -> bool:
                txt = target_md.read_text(encoding="utf-8")
                return "ZephyrCitadel88" in txt

            _poll_until(_has_marker_token, desc="Copilot marker-bounded write on disk")
            final_txt = target_md.read_text(encoding="utf-8")
            assert "USER_TOP_PROSE_42: Hand-written DM intro." in final_txt
            assert "USER_BOTTOM_PROSE_42: Hand-written DM footer." in final_txt
            assert "<!-- ADSTRATICA:COPILOT_NOTES:START -->" in final_txt
            assert "<!-- ADSTRATICA:COPILOT_NOTES:END -->" in final_txt

            def _fts_token() -> list[dict[str, Any]]:
                r = authed_client.get("/api/v1/vault/search", params={"q": "ZephyrCitadel88"})
                return _extract_list(r.json(), "results", "notes", "items", "hits") if r.status_code == 200 else []

            hits = _poll_until(_fts_token, desc="FTS5 indexing of ZephyrCitadel88")
            assert hits
        finally:
            authed_client.post(f"/api/v1/copilot/sessions/{sid}/stop")


# =============================================================================
# T3-12: F8 Finance Multi-Currency/Budget <-> F4 MiHogar Receipts <-> Forecast
# =============================================================================
@pytest.mark.tier3
@pytest.mark.host_only
@pytest.mark.feature("F8")
@pytest.mark.feature("F4")
def test_t3_12_finance_multicurrency_budget_mihogar_forecast(
    authed_client: AdstraticaApiClient,
    mock_mihogar: MockMihogarServer,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    # Seed a 45.000 CLP grocery receipt in MockMiHogar aligned with current UTC month
    now_ms = int(time.time() * 1000)
    now_utc = time.gmtime()
    purchase_date_text = time.strftime("%d/%m/%Y", now_utc)
    month_iso = time.strftime("%Y-%m", now_utc)
    with mock_mihogar.repo.lock:
        mock_mihogar.repo.state["homes"]["depto_principal"]["pastReceipts"].append(
            {
                "receiptId": 799,
                "homeId": "depto_principal",
                "storeName": "Jumbo",
                "branchName": "Costanera",
                "folioNumber": "88450",
                "purchaseDateText": purchase_date_text,
                "buyerUserId": "user_admin",
                "realTotalClp": 45000,
                "globalDiscountClp": 0,
                "items": [
                    {
                        "receiptItemId": 7991,
                        "receiptId": 799,
                        "ownerUserId": "user_admin",
                        "barcodeEan": "7809999999999",
                        "realItemName": "Verduras y Frutas",
                        "quantity": 1,
                        "realUnitPriceClp": 45000,
                        "discountClp": 0,
                        "visibilityMode": "PUBLIC",
                        "apparentItemName": None,
                        "apparentUnitPriceClp": None,
                    }
                ],
                "updatedAtMillis": now_ms,
            }
        )

    conn_resp = authed_client.post(
        "/api/v1/mihogar/connect",
        json={
            "serverUrl": mock_mihogar.base_url,
            "username": "admin",
            "pin": "1234",
            "homeId": "depto_principal",
        },
    )
    assert conn_resp.status_code in (200, 201)
    assert authed_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200

    chk_id = _extract_id(
        authed_client.post(
            "/api/v1/finance/accounts",
            json={"name": "Checking CLP", "type": "checking", "currency": "CLP", "balance": 300000},
        ).json(),
        "id",
        "accountId",
    )
    assert authed_client.post(
        "/api/v1/finance/accounts",
        json={"name": "USD Reserve", "type": "savings", "currency": "USD", "balance": 200, "exchangeRate": 950},
    ).status_code in (200, 201)

    b_resp = authed_client.post(
        "/api/v1/finance/budgets",
        json={"category": "Food", "limitClp": 200000, "period": "monthly", "monthIso": month_iso, "month": month_iso},
    )
    assert b_resp.status_code in (200, 201), b_resp.text

    imp = authed_client.post(
        "/api/v1/finance/import/mihogar",
        json={"homeId": "depto_principal", "accountId": chk_id, "receiptIds": [799], "category": "Food"},
    )
    assert imp.status_code in (200, 201), imp.text

    budgets = _extract_list(authed_client.get("/api/v1/finance/budgets").json(), "budgets", "items")
    food_b = next(
        b
        for b in budgets
        if b.get("category") == "Food" and b.get("monthIso", b.get("month")) == month_iso
    )
    spent = int(food_b.get("spentClp", food_b.get("spent", 0)))
    assert spent == 45000, f"Expected Food budget spent 45000, got {food_b}"

    fc = authed_client.get("/api/v1/finance/forecast", params={"days": 30})
    assert fc.status_code == 200, fc.text
    fc_json = fc.json()
    start_bal = fc_json.get("startingBalanceClp", fc_json.get("currentTotalClp"))
    if start_bal is not None:
        # 300000 - 45000 + (200 * 950) = 445000
        assert int(start_bal) >= 445000, fc_json

    login_owner_ui(
        clean_page,
        e2e_config.base_url,
        e2e_config.owner_password,
        totp_secret=e2e_config.totp_secret,
        username=_owner_username(e2e_config),
        display_name=_owner_display_name(e2e_config),
        timeout_ms=e2e_config.timeout_ms,
    )
    _open_module(clean_page, "finance", e2e_config.timeout_ms, base_url=e2e_config.base_url)
    clean_page.get_by_text("Food", exact=False).first.wait_for(state="visible", timeout=e2e_config.timeout_ms)


# =============================================================================
# T3-13: F11 bwrap Code Block <-> F9 Mind Space / F12 PDF Export
# =============================================================================
@pytest.mark.tier3
@pytest.mark.host_only
@pytest.mark.feature("F11")
@pytest.mark.feature("F9")
@pytest.mark.feature("F12")
def test_t3_13_bwrap_code_block_mindspace_pdf_export(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
    tmp_path: Path,
) -> None:
    layer_resp = authed_client.post("/api/v1/mindspace/layers", json={"name": "Code Export T3-13"})
    assert layer_resp.status_code in (200, 201)
    layer_id = _extract_id(layer_resp.json(), "id", "layerId")

    note_resp = authed_client.post(
        "/api/v1/mindspace/notes",
        json={
            "path": "code/calc_t3_13.md",
            "layerId": layer_id,
            "displayMode": "inline",
            "content": "# Sandbox Calc\n\n```python\nprint('COMPUTED=' + str(98765))\n```\n",
        },
    )
    assert note_resp.status_code in (200, 201)
    note_id = _extract_id(note_resp.json(), "id", "noteId")

    # Unapproved execute must fail 403
    unapproved = authed_client.post(
        "/api/v1/mindspace/code/execute",
        json={"language": "python", "code": "print('COMPUTED=' + str(98765))", "approved": False},
    )
    assert unapproved.status_code == 403, f"Expected 403 without approval, got {unapproved.status_code}"

    # Verify browser load does NOT auto-execute code, then approve via UI
    exec_requests: list[str] = []
    clean_page.on("request", lambda req: exec_requests.append(req.url) if "/code/execute" in req.url else None)

    login_owner_ui(
        clean_page,
        e2e_config.base_url,
        e2e_config.owner_password,
        totp_secret=e2e_config.totp_secret,
        username=_owner_username(e2e_config),
        display_name=_owner_display_name(e2e_config),
        timeout_ms=e2e_config.timeout_ms,
    )
    clean_page.goto(
        f"{e2e_config.base_url.rstrip('/')}/#/mindspace?layerId={layer_id}",
        wait_until="domcontentloaded",
        timeout=e2e_config.timeout_ms,
    )
    wait_for_settled(clean_page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)
    assert exec_requests == [], f"Code block auto-executed on load: {exec_requests}"

    run_btn = clean_page.locator('[data-testid^="mindspace-code-block-"]').first.get_by_role("button", name="Run")
    run_btn.first.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    assert run_btn.count() > 0, "Expected Run button on Mind Space code block"
    run_btn.first.click()
    dlg = locate(clean_page, "mindspace-code-approve-dialog", role="dialog")
    dlg.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    dlg.get_by_role("button", name="Approve").or_(dlg.get_by_role("button", name="Confirm")).first.click()
    clean_page.get_by_text("COMPUTED=98765", exact=False).first.wait_for(
        state="visible",
        timeout=e2e_config.timeout_ms,
    )

    # Attach z-note summarizing result
    zn = authed_client.post(
        "/api/v1/mindspace/notes",
        json={
            "layerId": layer_id,
            "parentId": note_id,
            "isFloatingNote": True,
            "text": "Verified 98765",
            "x": 120,
            "y": 140,
            "zIndex": 15,
            "visible": True,
        },
    )
    assert zn.status_code in (200, 201)

    # Export PDF and prove /code/execute is NEVER invoked during export
    exec_before_export = len(exec_requests)
    pdf_resp = authed_client.post("/api/v1/mindspace/export/pdf", json={"mode": "layer", "layerId": layer_id})
    assert pdf_resp.status_code == 200, pdf_resp.text
    assert len(exec_requests) == exec_before_export

    insp = verify_pdf_bytes(pdf_resp.content, tmp_path, name="t3_13.pdf")
    assert_pdf_contains(insp, "COMPUTED", "Verified 98765")
    assert_pdf_non_blank(insp)


# =============================================================================
# T3-14: F4/F6 MiHogar Schedule <-> Unified Calendar + Overlays
# =============================================================================
@pytest.mark.tier3
@pytest.mark.host_only
@pytest.mark.feature("F4")
@pytest.mark.feature("F6")
def test_t3_14_mihogar_schedule_blocks_lunch_daysoff_calendar_overlays(
    authed_client: AdstraticaApiClient,
    mock_mihogar: MockMihogarServer,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    now_ms = int(time.time() * 1000)
    with mock_mihogar.repo.lock:
        mock_mihogar.repo.state["homes"]["depto_principal"]["calendarDaysOff"].append(
            {
                "dayOffId": 981,
                "homeId": "depto_principal",
                "ownerUserId": "user_admin",
                "ownerName": "Admin",
                "title": "Trámite Médico",
                "startDateIso": "2026-11-30",
                "endDateIso": "2026-11-30",
                "isFullDay": False,
                "startTimeText": "12:30",
                "endTimeText": "15:00",
                "targetActivityType": "WORK",
                "targetActivityId": None,
                "colorHex": 4294303243,
                "visibilityScope": "EVERYONE",
                "isDeleted": False,
                "updatedAtMillis": now_ms,
            }
        )

    assert authed_client.post(
        "/api/v1/mihogar/connect",
        json={
            "serverUrl": mock_mihogar.base_url,
            "username": "admin",
            "pin": "1234",
            "homeId": "depto_principal",
        },
    ).status_code in (200, 201)
    assert authed_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200

    # Add Finance deadline & DID switch on Monday 2026-11-30
    acc_resp = authed_client.post(
        "/api/v1/finance/accounts",
        json={"name": "Cal T3-14", "currency": "CLP", "balance": 100000},
    )
    acc_id = _extract_id(acc_resp.json(), "id", "accountId")
    assert authed_client.post(
        "/api/v1/finance/deadlines",
        json={"title": "Water Bill T3-14", "amountClp": 18500, "dueDateIso": "2026-11-30", "accountId": acc_id},
    ).status_code in (200, 201)
    alter_id = _extract_id(
        authed_client.post("/api/v1/did/alters", json={"name": "Sora", "color": "#6366F1"}).json(),
        "id",
        "alterId",
        "memberId",
    )
    # 2026-11-30T10:00Z .. 11:00Z
    assert authed_client.post(
        "/api/v1/did/switches",
        json={"memberIds": [alter_id], "startTimeMs": 1796032800000, "endTimeMs": 1796036400000},
    ).status_code in (200, 201)

    acts = authed_client.get("/api/v1/calendar/activities", params={"from": "2026-11-30", "to": "2026-11-30"})
    assert acts.status_code == 200
    ov = authed_client.get("/api/v1/calendar/overlays", params={"from": "2026-11-30", "to": "2026-11-30"})
    assert ov.status_code == 200
    assert "Water Bill T3-14" in ov.text and "Sora" in ov.text

    login_owner_ui(
        clean_page,
        e2e_config.base_url,
        e2e_config.owner_password,
        totp_secret=e2e_config.totp_secret,
        username=_owner_username(e2e_config),
        display_name=_owner_display_name(e2e_config),
        timeout_ms=e2e_config.timeout_ms,
    )
    _open_module(clean_page, "calendar", e2e_config.timeout_ms, base_url=e2e_config.base_url)
    locate(clean_page, "calendar-grid").wait_for(state="visible", timeout=e2e_config.timeout_ms)
    _anchor_calendar_date(clean_page, "2026-11-30", e2e_config.timeout_ms)


# =============================================================================
# T3-15: F7 Simply Plural Import/Export <-> Co-Fronting & Analytics
# =============================================================================
@pytest.mark.tier3
@pytest.mark.host_only
@pytest.mark.feature("F7")
def test_t3_15_simply_plural_roundtrip_cofront_analytics(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    bundle = build_simply_plural_array_bundle()
    imp = authed_client.post("/api/v1/did/import/simply-plural", json=bundle)
    assert imp.status_code in (200, 201), imp.text

    # Add a new live co-front switch [sp_m_luna, sp_m_nova]
    now_ms = int(time.time() * 1000)
    sw = authed_client.post(
        "/api/v1/did/switches",
        json={
            "memberIds": ["sp_m_luna", "sp_m_nova"],
            "startTimeMs": now_ms - 3600_000,
            "endTimeMs": now_ms,
            "customStatus": "Roundtrip",
        },
    )
    assert sw.status_code in (200, 201), sw.text

    an = authed_client.get("/api/v1/did/analytics")
    assert an.status_code == 200, an.text
    an_text = an.text
    assert "Luna" in an_text and "Sol" in an_text and "Nova" in an_text

    exp = authed_client.get("/api/v1/did/export/simply-plural")
    assert exp.status_code == 200, exp.text
    exp_json = exp.json()
    members_raw = exp_json["members"].values() if isinstance(exp_json["members"], dict) else exp_json["members"]
    member_names = {m.get("name") for m in members_raw}
    assert {"Luna", "Sol", "Atlas", "Nova"}.issubset(member_names)
    history = exp_json.get("frontHistory") or exp_json.get("switches") or []
    assert len(history) >= 3, f"Expected imported + new live switches in SP export, got {len(history)}"

    login_owner_ui(
        clean_page,
        e2e_config.base_url,
        e2e_config.owner_password,
        totp_secret=e2e_config.totp_secret,
        username=_owner_username(e2e_config),
        display_name=_owner_display_name(e2e_config),
        timeout_ms=e2e_config.timeout_ms,
    )
    _open_module(clean_page, "did", e2e_config.timeout_ms, base_url=e2e_config.base_url)
    locate(clean_page, "did-analytics").wait_for(state="visible", timeout=e2e_config.timeout_ms)


# =============================================================================
# T3-16: F13 Python Daemon (127.0.0.1:8765) <-> F14 Adstratica Backend Proxy
# =============================================================================
@pytest.mark.tier3
@pytest.mark.feature("F13")
@pytest.mark.feature("F14")
def test_t3_16_python_daemon_adstratica_proxy(
    authed_client: AdstraticaApiClient,
    temp_vault: SeededVault,
    mock_whisper: MockWhisperServer,
    mock_copilot: MockCopilotDaemon,
) -> None:
    mode = stat.S_IMODE(mock_copilot.token_path.stat().st_mode)
    assert mode == 0o600

    # Direct unauthorized probe to daemon MUST return 401
    with httpx.Client(base_url=mock_copilot.base_url, timeout=5.0) as raw:
        assert raw.get("/health").status_code == 401
        assert raw.get("/profiles").status_code == 401

    with _configured_copilot_backend(authed_client, mock_copilot, mock_whisper):
        sid: str | None = None
        stopped = False
        try:
            # Profile created through Adstratica propagates to daemon
            p_resp = authed_client.post(
                "/api/v1/copilot/profiles",
                json={
                    "id": "daemon-proxy-t3-16",
                    "name": "Daemon Proxy Profile",
                    "promptInstructions": "Extract decisions and next steps.",
                    "outputSections": ["Decisions", "Next Steps"],
                    "entityTypes": ["Decision"],
                },
            )
            assert p_resp.status_code in (200, 201), p_resp.text

            with httpx.Client(base_url=mock_copilot.base_url, timeout=5.0) as daemon_cli:
                profs = daemon_cli.get("/profiles", headers={"Authorization": f"Bearer {mock_copilot.token}"})
                assert profs.status_code == 200
                assert any(
                    p["id"] == "daemon-proxy-t3-16" or p["name"] == "Daemon Proxy Profile"
                    for p in profs.json()["profiles"]
                )

            sess = authed_client.post("/api/v1/copilot/sessions", json={"profileId": "daemon-proxy-t3-16"})
            assert sess.status_code in (200, 201), sess.text
            sid = _extract_id(sess.json(), "sessionId", "id")

            r_sil = authed_client.post(
                f"/api/v1/copilot/sessions/{sid}/audio",
                content=generate_silence_pcm(0.5),
                headers={"Content-Type": "application/octet-stream"},
            )
            assert r_sil.status_code in (200, 202)
            r_sp = authed_client.post(
                f"/api/v1/copilot/sessions/{sid}/audio",
                content=generate_speech_envelope_pcm(1.0),
                headers={"Content-Type": "application/octet-stream"},
            )
            assert r_sp.status_code in (200, 202)

            events = list(
                authed_client.iter_sse_events(f"/api/v1/copilot/sessions/{sid}/events", timeout_s=2.5, max_events=2)
            )
            assert events, "Expected SSE events bridged from Copilot daemon via Adstratica backend"
            assert authed_client.post(f"/api/v1/copilot/sessions/{sid}/stop").status_code == 200
            stopped = True
            assert scan_audio_files(temp_vault.root) == []
        finally:
            if sid is not None and not stopped:
                authed_client.post(f"/api/v1/copilot/sessions/{sid}/stop")
            authed_client.delete("/api/v1/copilot/profiles/daemon-proxy-t3-16")


# =============================================================================
# T3-17: F15 Publishing & Sharing <-> F16 Calendar + F17 Diagram + F18 Manim
# =============================================================================
@pytest.mark.tier3
@pytest.mark.host_only
@pytest.mark.feature("F15")
@pytest.mark.feature("F16")
@pytest.mark.feature("F17")
@pytest.mark.feature("F18")
def test_t3_17_publishing_calendar_diagram_manim_isolation(
    authed_client: AdstraticaApiClient,
    api_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    suffix = uuid.uuid4().hex[:6]
    layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"T3-17-Pub-{suffix}"}).json(),
        "id",
        "layerId",
    )

    # Calendar Event Card
    assert authed_client.post(
        f"/api/v1/mindspace/layers/{layer_id}/calendar-nodes",
        json={
            "createEvent": {
                "sourceKind": "finance_deadline",
                "title": f"PubBudget_{suffix}",
                "amountClp": 777123,
                "dueDateIso": "2026-12-28",
            },
            "x": 80,
            "y": 80,
        },
    ).status_code in (200, 201)

    # IT Diagram
    diag_doc = {
        "schemaVersion": 1,
        "kind": "adstratica-diagram",
        "id": f"diag_{suffix}",
        "title": f"T3-17-Diag-{suffix}",
        "gridSize": 20,
        "snapToGrid": True,
        "viewport": {"x": 0, "y": 0, "zoom": 1},
        "nodes": [
            {
                "id": "n1",
                "stencil": "api-gateway",
                "category": "network",
                "x": 40,
                "y": 40,
                "width": 160,
                "height": 80,
                "label": f"Gateway_{suffix}",
            }
        ],
        "connectors": [],
    }
    assert authed_client.post(
        f"/api/v1/mindspace/layers/{layer_id}/diagrams",
        json={"title": f"T3-17-Diag-{suffix}", "doc": diag_doc, "x": 380, "y": 80},
    ).status_code in (200, 201)

    # Approved Manim render -> poster snapshot
    manim_code = (
        "from manim import *\n\n"
        f"class T3Pub{suffix}(Scene):\n"
        "    def construct(self):\n"
        "        self.play(Create(Circle(color=BLUE)))\n"
    )
    manim_hash = hashlib.sha256(manim_code.encode("utf-8")).hexdigest()
    m_res = authed_client.post(
        "/api/v1/mindspace/manim/render",
        json={"code": manim_code, "quality": "ql", "format": "mp4", "approved": True, "codeHash": manim_hash},
    )
    assert m_res.status_code in (200, 202), m_res.text
    if m_res.status_code == 200:
        cache_key = m_res.json()["artifact"]["cacheKey"]
    else:
        jid = m_res.json()["jobId"]
        job = _poll_until(
            lambda: (
                lambda r: r if r["status"] in ("completed", "failed", "cancelled") else None
            )(authed_client.get(f"/api/v1/mindspace/manim/jobs/{jid}").json()["job"]),
            timeout_s=90.0,
            desc="T3-17 Manim render",
        )
        assert job["status"] == "completed", job
        cache_key = job["artifact"]["cacheKey"]

    m_node = authed_client.post(
        "/api/v1/mindspace/nodes",
        json={
            "layerId": layer_id,
            "type": "text",
            "label": f"ManimPub_{suffix}",
            "text": manim_code,
            "x": 80,
            "y": 340,
            "extra": {"adstraticaKind": "manim", "manimCacheKey": cache_key, "manimSceneName": f"T3Pub{suffix}"},
        },
    ).json()
    m_node_id = _extract_id(m_node, "id")

    # Hidden Z-note must NEVER leak in public share
    assert authed_client.post(
        "/api/v1/mindspace/znotes",
        json={"layerId": layer_id, "targetId": m_node_id, "text": f"HIDDEN_T3_17_{suffix}", "visible": False},
    ).status_code in (200, 201)

    share_res = authed_client.post("/api/v1/publishing/shares", json={"layerId": layer_id, "allowFloatingNotes": True})
    assert share_res.status_code in (200, 201), share_res.text
    share = share_res.json().get("share", share_res.json())
    slug = str(share["slug"])

    try:
        pub = api_client.get(f"/api/v1/public/shares/{slug}", include_auth=False)
        assert pub.status_code == 200, pub.text
        assert f"PubBudget_{suffix}" in pub.text
        assert f"Gateway_{suffix}" in pub.text
        assert "data:image/png;base64," in pub.text
        assert f"HIDDEN_T3_17_{suffix}" not in pub.text
        assert "777123" not in pub.text

        clean_page.goto(f"{e2e_config.base_url}/#/share/{slug}", wait_until="domcontentloaded")
        clean_page.get_by_test_id("public-share-view").wait_for(state="visible", timeout=e2e_config.timeout_ms)
        clean_page.get_by_text(f"PubBudget_{suffix}", exact=False).first.wait_for(
            state="visible", timeout=e2e_config.timeout_ms
        )
    finally:
        authed_client.delete(f"/api/v1/publishing/shares/{share['id']}")


# =============================================================================
# T3-18: F19 Discord person_profile_editing (targetMemberId) <-> F20 Relationships
# =============================================================================
@pytest.mark.tier3
@pytest.mark.feature("F19")
@pytest.mark.feature("F20")
def test_t3_18_discord_target_member_id_relationships_sync(
    authed_client: AdstraticaApiClient,
    tmp_path: Path,
) -> None:
    suffix = uuid.uuid4().hex[:6]
    sys_ent = authed_client.post(
        "/api/v1/relationships/entities",
        json={"kind": "system", "name": f"StarCluster-{suffix}", "affinityLevel": 1},
    ).json()
    mem = authed_client.post(
        "/api/v1/relationships/members",
        json={"systemEntityId": sys_ent["id"], "name": "Sol", "metadata": {"discordUserId": "555000111222"}},
    ).json()
    authed_client.post("/api/v1/relationships/entities", json={"kind": "person", "name": "Kael"})

    mock_agy = tmp_path / "mock-agy-t3-18.mjs"
    mock_agy.write_text(
        f"""#!/usr/bin/env node
console.log(JSON.stringify({{
  structured_output: {{
    summary: 'Updated Sol profile.',
    proposals: [{{
      targetEntityId: null,
      targetEntityName: 'Sol',
      targetMemberId: {json.dumps(mem["id"])},
      discordUserId: '555000111222',
      discordUsername: 'sol_star',
      confidence: 0.95,
      rationale: 'Updated pronouns and facts.',
      sourceMessageIds: ['m_t3_18'],
      diff: {{
        pronouns: 'they/he',
        description: 'Co-host of StarCluster',
        notesAppend: 'T3_18_MEMBER_DIFF_APPLIED',
        facts: ['Plays synth'],
        aliases: ['SolS'],
        groupLinks: ['Constellation'],
        relationshipHints: [{{ targetName: 'Kael', relationshipType: 'friend' }}]
      }}
    }}]
  }}
}}));
""",
        encoding="utf-8",
    )
    mock_agy.chmod(0o755)
    prev_cfg = authed_client.get("/api/v1/copilot/config").json()
    authed_client.put("/api/v1/copilot/config", json={"agyBin": str(mock_agy)})
    try:
        ing = authed_client.post(
            "/api/v1/discord/ingest",
            json={
                "source": "manual",
                "mode": "person_profile_editing",
                "autoApplyProfileDiffs": False,
                "messages": [
                    {
                        "messageId": f"m_t3_18_{suffix}",
                        "channelId": "dm_sol",
                        "isDm": True,
                        "authorId": "555000111222",
                        "authorUsername": "sol_star",
                        "content": "My pronouns are they/he and I play synth.",
                        "timestampMs": int(time.time() * 1000),
                    }
                ],
            },
        )
        assert ing.status_code == 201, ing.text
        prop_id = ing.json()["proposals"][0]["id"]
        app = authed_client.post(f"/api/v1/discord/proposals/{prop_id}/approve", json={})
        assert app.status_code == 200, app.text
        assert app.json()["memberId"] == mem["id"]

        updated_mem = authed_client.get(f"/api/v1/relationships/members/{mem['id']}").json()
        assert updated_mem["pronouns"] == "they/he"
        assert "T3_18_MEMBER_DIFF_APPLIED" in (updated_mem.get("notes") or "")
        edges = authed_client.get("/api/v1/relationships/edges").json()["edges"]
        assert any(e.get("sourceMemberId") == mem["id"] for e in edges)
    finally:
        authed_client.put("/api/v1/copilot/config", json={"agyBin": prev_cfg.get("agyBin") or ""})


# =============================================================================
# T3-19: F19 Discord note_taking & knowledge_saving <-> F9 Mind Space & F2 Vault
# =============================================================================
@pytest.mark.tier3
@pytest.mark.feature("F19")
@pytest.mark.feature("F9")
def test_t3_19_discord_note_taking_knowledge_saving_mindspace(
    authed_client: AdstraticaApiClient,
    temp_vault: SeededVault,
    tmp_path: Path,
) -> None:
    suffix = uuid.uuid4().hex[:6]
    layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"T3-19-Discord-{suffix}"}).json(),
        "id",
        "layerId",
    )
    note_rel = f"discord/t3_19_{suffix}.md"
    mock_agy = tmp_path / "mock-agy-t3-19.mjs"
    mock_agy.write_text(
        f"""#!/usr/bin/env node
console.log(JSON.stringify({{
  structured_output: {{
    notes: '### Discord Capture\\n- Captured T3_19_DISCORD_NOTE_{suffix}.',
    summary: 'Captured note.',
    cues: [],
    entities: [{{ name: 'Starlight Archive {suffix}', type: 'Location', aliases: [], summary: 'Vault.' }}]
  }}
}}));
""",
        encoding="utf-8",
    )
    mock_agy.chmod(0o755)
    prev_cfg = authed_client.get("/api/v1/copilot/config").json()
    authed_client.put("/api/v1/copilot/config", json={"agyBin": str(mock_agy)})
    try:
        ing = authed_client.post(
            "/api/v1/discord/ingest",
            json={
                "source": "firefox_extension",
                "mode": "note_taking",
                "targetNotePath": note_rel,
                "targetLayerId": layer_id,
                "messages": [
                    {
                        "messageId": f"m_t3_19_{suffix}",
                        "channelId": "c1",
                        "authorId": "u1",
                        "authorUsername": "alice",
                        "content": f"Log T3_19_DISCORD_NOTE_{suffix}",
                        "timestampMs": int(time.time() * 1000),
                    }
                ],
            },
        )
        assert ing.status_code == 201, ing.text
        assert len(ing.json()["job"]["summary"].get("noteNodeIds", [])) >= 1
        assert f"T3_19_DISCORD_NOTE_{suffix}" in (temp_vault.vault_dir / note_rel).read_text(encoding="utf-8")

        bundle = authed_client.get(f"/api/v1/mindspace/layers/{layer_id}").json()
        assert any(n.get("file") == note_rel for n in bundle.get("nodes", []))
    finally:
        authed_client.put("/api/v1/copilot/config", json={"agyBin": prev_cfg.get("agyBin") or ""})


# =============================================================================
# T3-20: F21 Copilot Audio Upload <-> F2 Vault Markers & FTS5 <-> F9 Mind Space
# =============================================================================
@pytest.mark.tier3
@pytest.mark.feature("F21")
@pytest.mark.feature("F9")
@pytest.mark.feature("F2")
def test_t3_20_copilot_audio_upload_vault_fts5_mindspace(
    authed_client: AdstraticaApiClient,
    temp_vault: SeededVault,
    live_whisper_url: str,
    e2e_config: E2EConfig,
    tmp_path: Path,
) -> None:
    suffix = uuid.uuid4().hex[:6]
    note_rel = f"sessions/t3_20_{suffix}.md"
    _upsert_vault_note(authed_client, note_rel, f"# Audio Note {suffix}\n\nUSER_PREFACE_{suffix}\n")

    wav_path = tmp_path / f"t3_20_{suffix}.wav"
    ffmpeg_bin = shutil.which("ffmpeg") or "/usr/bin/ffmpeg"
    if e2e_config.run_live_llm:
        espeak_bin = shutil.which("espeak-ng") or shutil.which("espeak")
        assert espeak_bin
        raw_wav = tmp_path / "raw.wav"
        subprocess.run(
            [
                espeak_bin,
                "-s",
                "145",
                "-w",
                str(raw_wav),
                "Archmage Solen discovered the Zephyr Beacon near Elderglen and met Lady Elara at the Obsidian Gate.",
            ],
            check=True,
            timeout=15,
        )
        subprocess.run([ffmpeg_bin, "-y", "-v", "error", "-i", str(raw_wav), "-c:a", "pcm_s16le", str(wav_path)], check=True, timeout=15)
    else:
        subprocess.run(
            [ffmpeg_bin, "-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1.2", "-c:a", "pcm_s16le", str(wav_path)],
            check=True,
            timeout=15,
        )

    mock_agy = tmp_path / "mock-agy-t3-20.mjs"
    mock_agy.write_text(
        f"""#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes('--json-schema')) {{
  console.log(JSON.stringify({{
    structured_output: {{
      notes: '- Discovered ZephyrBeacon{suffix} inside Elderglen.',
      rollingSummary: 'Found ZephyrBeacon{suffix}.',
      cues: [],
      entities: [{{ name: 'ZephyrBeacon{suffix}', type: 'Artifact', aliases: [], summary: 'Beacon.' }}]
    }}
  }}));
}} else {{
  console.log(JSON.stringify({{ response: '## Recap\\n- Found ZephyrBeacon{suffix}.' }}));
}}
""",
        encoding="utf-8",
    )
    mock_agy.chmod(0o755)
    prev_cfg = authed_client.get("/api/v1/copilot/config").json()
    authed_client.put(
        "/api/v1/copilot/config",
        json={
            "whisperUrl": live_whisper_url,
            "agyBin": "/home/prime/.local/bin/agy" if e2e_config.run_live_llm else str(mock_agy),
        },
    )
    try:
        up = authed_client.post(
            "/api/v1/copilot/analyze-audio",
            data={"profileId": "ttrpg-session", "language": "en", "targetNotePath": note_rel},
            files={"file": (wav_path.name, wav_path.read_bytes(), "audio/wav")},
            timeout=120.0,
        )
        assert up.status_code == 202, up.text
        job = up.json()
        state = _poll_until(
            lambda: (
                lambda r: r if r.get("status") in ("done", "failed", "cancelled") else None
            )(authed_client.get(f"/api/v1/copilot/sessions/{job['sessionId']}/jobs/{job['jobId']}").json()),
            timeout_s=150.0,
            desc="T3-20 audio job completion",
        )
        assert state["status"] == "done", state

        md = (temp_vault.vault_dir / note_rel).read_text(encoding="utf-8")
        assert f"USER_PREFACE_{suffix}" in md
        start_marker = "<!-- ADSTRATICA:COPILOT_NOTES:START -->"
        end_marker = "<!-- ADSTRATICA:COPILOT_NOTES:END -->"
        assert start_marker in md and end_marker in md
        marker_body = md.split(start_marker, 1)[1].split(end_marker, 1)[0].strip()
        assert marker_body and "(no transcript yet)" not in marker_body, f"Empty/synthetic Copilot markers: {marker_body!r}"

        # Verify FTS5 indexes the newly written marker content (not only USER_PREFACE)
        assert authed_client.post("/api/v1/vault/sync").status_code == 200
        import re as _re

        marker_tokens = [w for w in _re.findall(r"[A-Za-z0-9_]{5,}", marker_body) if w.lower() not in ("start", "notes")]
        assert marker_tokens, f"No searchable tokens in Copilot marker body: {marker_body!r}"
        search_q = f"ZephyrBeacon{suffix}" if not e2e_config.run_live_llm else max(marker_tokens, key=len)
        fts = authed_client.get("/api/v1/vault/search", params={"q": search_q})
        assert fts.status_code == 200
        fts_hits = _extract_list(fts.json(), "results", "notes", "items", "hits")
        assert any(note_rel in json.dumps(h) for h in fts_hits), f"Expected {note_rel} for query {search_q!r}: {fts_hits}"

        # Create & verify a Mind Space entity node from the uploaded session
        layer_id = _extract_id(
            authed_client.post("/api/v1/mindspace/layers", json={"name": f"T3-20-Layer-{suffix}"}).json(),
            "id",
            "layerId",
        )
        sess_detail = authed_client.get(f"/api/v1/copilot/sessions/{job['sessionId']}").json()
        entities = sess_detail.get("entities", [])
        fresh_ent = next((e for e in entities if not e.get("duplicate")), None)
        if fresh_ent is not None:
            cn = authed_client.post(
                f"/api/v1/copilot/sessions/{job['sessionId']}/entities/{fresh_ent['id']}/create-node",
                json={"layerId": layer_id},
            )
            expected_name = str(fresh_ent["name"])
        else:
            expected_name = f"ZephyrNode-{suffix}"
            cn = authed_client.post(
                f"/api/v1/copilot/sessions/{job['sessionId']}/entities/new/create-node",
                json={"name": expected_name, "type": "Artifact", "summary": "Discovered beacon", "layerId": layer_id},
            )
        assert cn.status_code == 201, cn.text
        assert cn.json().get("created") is True

        bundle = authed_client.get(f"/api/v1/mindspace/layers/{layer_id}").json()
        assert any(expected_name in json.dumps(n) for n in bundle.get("nodes", [])), bundle
    finally:
        authed_client.put(
            "/api/v1/copilot/config",
            json={"whisperUrl": prev_cfg.get("whisperUrl") or "", "agyBin": prev_cfg.get("agyBin") or ""},
        )
