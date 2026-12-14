"""F1: Owner Auth & Cloudflare Tunnel Security E2E tests (5 Tier 1 + 6 Tier 2)."""

from __future__ import annotations

import base64
from pathlib import Path
import socket
import sqlite3
import time
from typing import Any
from urllib.parse import urlparse

import pyotp
import pytest
from playwright.sync_api import Page

from config import E2EConfig
from helpers.api_client import AdstraticaApiClient, next_isolated_cf_ip
from helpers.playwright_helper import login_owner_ui


REQUIRED_SECURITY_HEADERS = {
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "cache-control": "no-store",
}


def _ensure_owner_initialized(
    client: AdstraticaApiClient,
    cfg: E2EConfig,
    *,
    cf_ip: str | None = None,
) -> tuple[str, str]:
    username = cfg.owner_username
    password = cfg.owner_password
    status = client.get("/api/v1/auth/status", include_auth=False, cf_ip=cf_ip)
    assert status.status_code == 200, f"Unexpected /auth/status response: {status.status_code} {status.text}"
    body = status.json()
    if body.get("initialized") is False or body.get("needsSetup") is True:
        setup_resp = client.post(
            "/api/v1/auth/setup",
            json={
                "username": username,
                "displayName": cfg.owner_display_name,
                "password": password,
            },
            include_auth=False,
            cf_ip=cf_ip,
        )
        assert setup_resp.status_code in (200, 201, 409), (
            f"Setup failed: {setup_resp.status_code} {setup_resp.text}"
        )
    return username, password


def _extract_token(body: dict[str, Any]) -> str | None:
    for key in ("token", "apiToken", "accessToken"):
        val = body.get(key)
        if isinstance(val, str) and val:
            return val
    return None


def _token_entropy_bits(token: str) -> int:
    raw = token
    for prefix in ("ads_", "tok_"):
        if raw.startswith(prefix):
            raw = raw[len(prefix):]
            break
    # Hex-encoded 256-bit token (64+ hex chars)
    if len(raw) >= 64 and all(c in "0123456789abcdefABCDEF" for c in raw):
        return len(bytes.fromhex(raw[:64])) * 8
    # Base64url-encoded 256-bit token (~43 chars)
    padded = raw + "=" * (-len(raw) % 4)
    decoded = base64.urlsafe_b64decode(padded.encode("ascii"))
    return len(decoded) * 8


def _login_via_api(
    client: AdstraticaApiClient,
    username: str,
    password: str,
    *,
    totp_code: str | None = None,
    backup_code: str | None = None,
    cf_ip: str | None = None,
    xff: str | None = None,
):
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
        xff=xff,
    )
    if resp.status_code == 200:
        tok = _extract_token(resp.json())
        if tok:
            client.set_token(tok)
    return resp


def _enroll_and_enable_totp(client: AdstraticaApiClient) -> tuple[str, list[str]]:
    enroll_resp = client.post("/api/v1/auth/totp/enroll", json={})
    if enroll_resp.status_code == 404:
        enroll_resp = client.post("/api/v1/auth/totp/setup", json={})
    assert enroll_resp.status_code == 200, f"TOTP enroll failed: {enroll_resp.status_code} {enroll_resp.text}"
    enroll_data = enroll_resp.json()
    secret = enroll_data["secret"]
    assert len(secret) >= 16
    assert str(enroll_data.get("otpauthUri", "")).startswith("otpauth://totp/")

    # Confirm using step - 1 (valid within window=1) so immediate subsequent login at current step
    # does not replay the confirmation step (enforced by ADV-04 single-use step tracking).
    if time.time() % 30 > 29.2:
        time.sleep(1.0)
    code = pyotp.TOTP(secret).at(time.time() - 30)
    confirm_resp = client.post("/api/v1/auth/totp/confirm", json={"code": code})
    if confirm_resp.status_code == 404:
        confirm_resp = client.post("/api/v1/auth/totp/enable", json={"code": code})
    assert confirm_resp.status_code == 200, f"TOTP confirm failed: {confirm_resp.status_code} {confirm_resp.text}"
    confirm_data = confirm_resp.json()
    assert confirm_data.get("enabled") is True
    backup_codes = confirm_data.get("backupCodes") or []
    assert len(backup_codes) >= 4
    return secret, [str(c) for c in backup_codes]


def _disable_totp_cleanup(
    client: AdstraticaApiClient,
    username: str,
    password: str,
    secret: str,
    backup_codes: list[str],
    *,
    cf_ip: str | None = None,
) -> None:
    remaining = list(backup_codes)
    if not client.token or client.get("/api/v1/auth/me", cf_ip=cf_ip).status_code != 200:
        client.clear_token()
        if remaining:
            login_resp = _login_via_api(client, username, password, backup_code=remaining.pop(0), cf_ip=cf_ip)
        else:
            login_resp = _login_via_api(
                client,
                username,
                password,
                totp_code=pyotp.TOTP(secret).now(),
                cf_ip=cf_ip,
            )
        assert login_resp.status_code == 200, (
            f"TOTP cleanup re-auth failed: {login_resp.status_code} {login_resp.text}"
        )

    payload: dict[str, Any] = {"password": password}
    if remaining:
        payload["backupCode"] = remaining.pop(0)
    else:
        payload["code"] = pyotp.TOTP(secret).now()

    disable_resp = client.post("/api/v1/auth/totp/disable", json=payload, cf_ip=cf_ip)
    assert disable_resp.status_code == 200, (
        f"TOTP disable cleanup failed: {disable_resp.status_code} {disable_resp.text}"
    )


def _ui_login_or_setup(
    page: Page,
    cfg: E2EConfig,
    username: str,
    password: str,
    *,
    use_cached_token: bool = False,
) -> None:
    login_owner_ui(
        page,
        cfg.base_url,
        password,
        cfg.totp_secret or None,
        username=username,
        display_name=cfg.owner_display_name,
        timeout_ms=cfg.timeout_ms,
        use_cached_token=use_cached_token,
    )


# =============================================================================
# Tier 1 — Happy Path (5 tests)
# =============================================================================


@pytest.mark.tier1
@pytest.mark.feature("F1")
def test_f1_t1_01_health_endpoint_public_surface(api_client: AdstraticaApiClient) -> None:
    """F1-T1-01: GET /api/v1/health returns 200 OK with required security headers and no auth."""
    resp = api_client.get("/api/v1/health", include_auth=False)
    assert resp.status_code == 200
    data = resp.json()
    assert str(data.get("status", "")).lower() == "ok"

    lower_headers = {k.lower(): v for k, v in resp.headers.items()}
    for header_name, expected in REQUIRED_SECURITY_HEADERS.items():
        assert header_name in lower_headers, f"Missing security header {header_name}"
        assert expected.lower() in lower_headers[header_name].lower(), (
            f"Header {header_name}={lower_headers[header_name]!r} does not contain {expected!r}"
        )


@pytest.mark.tier1
@pytest.mark.feature("F1")
@pytest.mark.host_only
def test_f1_t1_02_owner_login_256bit_bearer_and_ui_shell(
    api_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F1-T1-02: Argon2id login issues >=256-bit Bearer token, /auth/me returns 200, UI shows shell."""
    username, password = _ensure_owner_initialized(api_client, e2e_config)
    resp = _login_via_api(api_client, username, password)
    assert resp.status_code == 200, f"Owner login failed: {resp.status_code} {resp.text}"
    token = _extract_token(resp.json())
    assert token is not None
    assert _token_entropy_bits(token) >= 256, f"Token has <256 bits entropy: {token!r}"

    me_resp = api_client.get("/api/v1/auth/me")
    assert me_resp.status_code == 200
    me_data = me_resp.json()
    assert me_data.get("username", "").lower() == username.lower()

    _ui_login_or_setup(clean_page, e2e_config, username, password)
    shell_loc = clean_page.locator(
        '[data-testid="app-shell"], nav[aria-label="Main navigation"], header button[aria-label="Sign out"]'
    ).locator("visible=true")
    assert shell_loc.first.is_visible()


@pytest.mark.tier1
@pytest.mark.feature("F1")
def test_f1_t1_03_totp_2fa_enrollment_challenge_and_login(
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
) -> None:
    """F1-T1-03: Setup TOTP secret + backup codes, enable, enforce 2FA step on re-login."""
    ip = next_isolated_cf_ip()
    username, password = _ensure_owner_initialized(api_client, e2e_config, cf_ip=ip)
    login_resp = _login_via_api(api_client, username, password, cf_ip=ip)
    assert login_resp.status_code == 200

    secret, backup_codes = _enroll_and_enable_totp(api_client)
    assert len(backup_codes) >= 4
    try:
        with AdstraticaApiClient(api_client.base_url, timeout_s=e2e_config.timeout_s) as second_client:
            challenge = _login_via_api(second_client, username, password, cf_ip=ip)
            assert challenge.status_code in (401, 403), f"Expected 2FA challenge, got {challenge.status_code}"
            ch_body = challenge.json()
            assert ch_body.get("totpRequired") is True or ch_body.get("code") == "TOTP_REQUIRED"

            ok_resp = _login_via_api(
                second_client,
                username,
                password,
                totp_code=pyotp.TOTP(secret).now(),
                cf_ip=ip,
            )
            assert ok_resp.status_code == 200, f"TOTP login failed: {ok_resp.status_code} {ok_resp.text}"
            tok = _extract_token(ok_resp.json())
            assert tok and _token_entropy_bits(tok) >= 256
            me = second_client.get("/api/v1/auth/me", cf_ip=ip)
            assert me.status_code == 200
            assert me.json().get("totpEnabled") is True
    finally:
        _disable_totp_cleanup(api_client, username, password, secret, backup_codes, cf_ip=ip)


@pytest.mark.tier1
@pytest.mark.feature("F1")
def test_f1_t1_04_logout_token_revocation(
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
) -> None:
    """F1-T1-04: POST /api/v1/auth/logout revokes token so subsequent protected calls return 401."""
    username, password = _ensure_owner_initialized(api_client, e2e_config)
    login_resp = _login_via_api(api_client, username, password)
    assert login_resp.status_code == 200
    assert api_client.get("/api/v1/auth/me").status_code == 200

    logout_resp = api_client.post("/api/v1/auth/logout")
    assert logout_resp.status_code == 200

    assert api_client.get("/api/v1/auth/me").status_code == 401
    assert api_client.get("/api/v1/vault/notes").status_code == 401
    assert api_client.get("/api/v1/did/alters").status_code == 401


@pytest.mark.tier1
@pytest.mark.feature("F1")
def test_f1_t1_05_protected_route_enforcement_matrix(api_client: AdstraticaApiClient) -> None:
    """F1-T1-05: Unauthenticated requests across all module prefixes return 401 without stack leaks."""
    protected_routes = [
        ("GET", "/api/v1/auth/me"),
        ("GET", "/api/v1/vault/notes"),
        ("POST", "/api/v1/vault/sync"),
        ("GET", "/api/v1/mihogar/homes"),
        ("GET", "/api/v1/calendar/activities"),
        ("GET", "/api/v1/calendar/overlays"),
        ("GET", "/api/v1/did/alters"),
        ("GET", "/api/v1/finance/accounts"),
        ("GET", "/api/v1/mindspace/layers"),
        ("GET", "/api/v1/copilot/profiles"),
    ]
    for method, path in protected_routes:
        resp = api_client.request(method, path, include_auth=False)
        assert resp.status_code == 401, f"Expected 401 for {method} {path}, got {resp.status_code}: {resp.text}"
        body_text = resp.text
        assert "Traceback" not in body_text
        assert "at Object." not in body_text
        assert "/home/" not in body_text


# =============================================================================
# Tier 2 — Boundary, Corner & Negative Cases (6 tests)
# =============================================================================


@pytest.mark.tier2
@pytest.mark.feature("F1")
def test_f1_t2_01_cf_connecting_ip_rate_limiting_429(
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
) -> None:
    """F1-T2-01: Repeated failed logins from CF-Connecting-IP A trigger 429 while IP B succeeds."""
    ip_a = next_isolated_cf_ip()
    ip_b = next_isolated_cf_ip()
    username, password = _ensure_owner_initialized(api_client, e2e_config, cf_ip=ip_b)

    statuses: list[int] = []
    for _ in range(12):
        resp = _login_via_api(api_client, username, "WrongPassword!999", cf_ip=ip_a)
        statuses.append(resp.status_code)
        if resp.status_code == 429:
            break
    assert 401 in statuses, f"Expected initial 401 before lockout, got {statuses}"
    assert 429 in statuses, f"Expected 429 rate limit lockout for {ip_a}, got {statuses}"

    locked_valid = _login_via_api(api_client, username, password, cf_ip=ip_a)
    assert locked_valid.status_code == 429, (
        f"Expected valid password from locked {ip_a} to return 429, got {locked_valid.status_code}"
    )

    isolated_ok = _login_via_api(api_client, username, password, cf_ip=ip_b)
    assert isolated_ok.status_code == 200, (
        f"Expected unblocked {ip_b} to succeed with 200, got {isolated_ok.status_code} {isolated_ok.text}"
    )


@pytest.mark.tier2
@pytest.mark.feature("F1")
def test_f1_t2_02_invalid_tampered_tokens_and_forged_headers(
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
) -> None:
    """F1-T2-02: Bit-flipped, empty, Basic auth, and forged X-User-Id headers all return 401."""
    username, password = _ensure_owner_initialized(api_client, e2e_config)
    resp = _login_via_api(api_client, username, password)
    assert resp.status_code == 200
    tok = _extract_token(resp.json())
    assert tok is not None

    flipped = tok[:-1] + ("A" if tok[-1] != "A" else "B")
    bad_headers_list = [
        {"Authorization": f"Bearer {flipped}"},
        {"Authorization": "Bearer"},
        {"Authorization": "Bearer invalid"},
        {"Authorization": "Basic YWRtaW46cGFzc3dvcmQ="},
        {"X-User-Id": "user_admin"},
    ]
    for hdrs in bad_headers_list:
        r = api_client.get("/api/v1/auth/me", include_auth=False, headers=hdrs)
        assert r.status_code == 401, f"Expected 401 for headers {hdrs}, got {r.status_code}"
        r_vault = api_client.get("/api/v1/vault/notes", include_auth=False, headers=hdrs)
        assert r_vault.status_code == 401

    parsed = urlparse(api_client.base_url)
    if parsed.scheme == "http" and parsed.hostname:
        port = parsed.port or 80
        for path in ("/api/v1/auth/me", "/api/v1/vault/notes"):
            with socket.create_connection((parsed.hostname, port), timeout=e2e_config.timeout_s) as sock:
                req = (
                    f"GET {path} HTTP/1.1\r\n"
                    f"Host: {parsed.netloc}\r\n"
                    "Authorization: Bearer \r\n"
                    "Connection: close\r\n\r\n"
                ).encode("ascii")
                sock.sendall(req)
                status_line = sock.recv(256).split(b"\r\n", 1)[0].decode("ascii", errors="replace")
            status_code = int(status_line.split()[1])
            assert status_code == 401, f"Expected 401 for raw 'Bearer ' on {path}, got {status_line!r}"


@pytest.mark.tier2
@pytest.mark.feature("F1")
def test_f1_t2_03_invalid_expired_totp_and_backup_code_single_use(
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
) -> None:
    """F1-T2-03: Wrong/stale TOTP codes return 401; backup code works once and fails on reuse."""
    ip = next_isolated_cf_ip()
    username, password = _ensure_owner_initialized(api_client, e2e_config, cf_ip=ip)
    assert _login_via_api(api_client, username, password, cf_ip=ip).status_code == 200

    secret, backup_codes = _enroll_and_enable_totp(api_client)
    try:
        with AdstraticaApiClient(api_client.base_url, timeout_s=e2e_config.timeout_s) as c2:
            wrong = _login_via_api(c2, username, password, totp_code="000000", cf_ip=ip)
            assert wrong.status_code == 401

            stale_code = pyotp.TOTP(secret).at(time.time() - 120)
            if stale_code != pyotp.TOTP(secret).now():
                stale = _login_via_api(c2, username, password, totp_code=stale_code, cf_ip=ip)
                assert stale.status_code == 401

            single_code = backup_codes[0]
            first_use = _login_via_api(c2, username, password, backup_code=single_code, cf_ip=ip)
            assert first_use.status_code == 200, f"Backup code login failed: {first_use.status_code} {first_use.text}"

            reuse = _login_via_api(c2, username, password, backup_code=single_code, cf_ip=ip)
            assert reuse.status_code == 401, f"Reused backup code must fail with 401, got {reuse.status_code}"
    finally:
        _disable_totp_cleanup(api_client, username, password, secret, backup_codes[1:], cf_ip=ip)


@pytest.mark.tier2
@pytest.mark.feature("F1")
def test_f1_t2_04_oversized_auth_payload_and_malformed_json_guard(
    api_client: AdstraticaApiClient,
) -> None:
    """F1-T2-04: Oversized >1MB login payload or malformed JSON returns 400/401/413 without 500."""
    bad_json = api_client.post(
        "/api/v1/auth/login",
        content=b"{invalid json",
        headers={"Content-Type": "application/json"},
        include_auth=False,
    )
    assert bad_json.status_code in (400, 415)

    over_1mb = api_client.post(
        "/api/v1/auth/login",
        json={"username": "owner", "password": "A" * 1_100_000},
        include_auth=False,
    )
    assert over_1mb.status_code in (400, 401, 413)

    over_5mb = api_client.post(
        "/api/v1/auth/login",
        content=b'{"username":"owner","password":"' + (b"B" * (5 * 1024 * 1024 + 512)) + b'"}',
        headers={"Content-Type": "application/json"},
        include_auth=False,
    )
    assert over_5mb.status_code in (400, 413)

    assert api_client.health().status_code == 200


@pytest.mark.tier2
@pytest.mark.feature("F1")
def test_f1_t2_05_x_forwarded_for_multi_hop_parsing(
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
) -> None:
    """F1-T2-05: Rate limiter extracts leftmost client IP from X-Forwarded-For when CF-Connecting-IP absent."""
    ip_1 = next_isolated_cf_ip()
    ip_2 = next_isolated_cf_ip()
    xff_1 = f"{ip_1}, 10.0.0.1"
    xff_2 = f"{ip_2}, 10.0.0.1"
    username, password = _ensure_owner_initialized(api_client, e2e_config, cf_ip=ip_2)

    statuses: list[int] = []
    for _ in range(12):
        resp = _login_via_api(api_client, username, "WrongPass!123", xff=xff_1)
        statuses.append(resp.status_code)
        if resp.status_code == 429:
            break
    assert 429 in statuses, f"Expected 429 for XFF {xff_1}, got {statuses}"

    ok_resp = _login_via_api(api_client, username, password, xff=xff_2)
    assert ok_resp.status_code == 200, f"Expected {xff_2} to bypass {xff_1} lockout, got {ok_resp.status_code}"


@pytest.mark.tier2
@pytest.mark.feature("F1")
def test_f1_t2_06_sqlite_stored_hash_is_argon2id(
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
) -> None:
    """F1-T2-06: Read-only SQLite inspection verifies stored owner hash begins with $argon2id$."""
    _, password = _ensure_owner_initialized(api_client, e2e_config)
    if not e2e_config.db_path:
        pytest.skip("ADSTRATICA_DB_PATH not configured for read-only DB inspection")

    db_file = Path(e2e_config.db_path)
    assert db_file.exists(), f"Expected SQLite DB at {db_file}"

    conn = sqlite3.connect(f"file:{db_file}?mode=ro", uri=True)
    try:
        rows = conn.execute("SELECT username, password_hash FROM users").fetchall()
    finally:
        conn.close()

    assert len(rows) >= 1, "Expected at least one user row in users table"
    for uname, pw_hash in rows:
        assert isinstance(pw_hash, str)
        assert pw_hash.startswith("$argon2id$"), f"User {uname!r} password hash is not Argon2id: {pw_hash!r}"
        assert password not in pw_hash
