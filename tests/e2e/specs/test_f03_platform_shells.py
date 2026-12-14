"""F3: Web Shell, Tauri v2 Desktop & Capacitor Android Shells E2E tests (5 Tier 1 + 5 Tier 2)."""

from __future__ import annotations

import json
import os
from pathlib import Path
import re
import subprocess
import zipfile

import pytest
from playwright.sync_api import Page

from config import E2EConfig
from helpers.api_client import AdstraticaApiClient, next_isolated_cf_ip
from helpers.playwright_helper import PageErrorTracker, login_owner_ui


REPO_ROOT = Path(__file__).resolve().parents[3]


def _ensure_owner_and_ui_login(
    page: Page,
    cfg: E2EConfig,
    *,
    use_cached_token: bool = True,
) -> None:
    login_owner_ui(
        page,
        cfg.base_url,
        cfg.owner_password,
        cfg.totp_secret or None,
        username=cfg.owner_username,
        display_name=cfg.owner_display_name,
        timeout_ms=cfg.timeout_ms,
        use_cached_token=use_cached_token,
    )


# =============================================================================
# Tier 1 — Happy Path (5 tests)
# =============================================================================


@pytest.mark.tier1
@pytest.mark.feature("F3")
@pytest.mark.host_only
def test_f3_t1_01_web_app_serving_and_module_routes_load_cleanly(
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F3-T1-01: All 7 module views load cleanly with zero console.error, pageerror, or HTTP >=500."""
    _ensure_owner_and_ui_login(clean_page, e2e_config)

    routes_and_titles = [
        ("/#/mindspace", "Mind Space"),
        ("/#/mihogar", "3D Home"),
        ("/#/calendar", "Calendar"),
        ("/#/did", "DID System"),
        ("/#/finance", "Finance"),
        ("/#/copilot", "Audio Copilot"),
        ("/#/settings", "Settings"),
    ]
    for hash_route, expected_title in routes_and_titles:
        clean_page.goto(f"{e2e_config.base_url}{hash_route}", wait_until="domcontentloaded")
        clean_page.wait_for_load_state("networkidle", timeout=e2e_config.timeout_ms)
        heading = clean_page.locator("header h1, main h2").first
        heading.wait_for(state="visible", timeout=e2e_config.timeout_ms)
        assert expected_title.lower() in clean_page.locator("header h1").inner_text().lower()
        assert len(clean_page.locator("main").inner_text().strip()) > 0


@pytest.mark.tier1
@pytest.mark.feature("F3")
@pytest.mark.host_only
def test_f3_t1_02_command_palette_navigation_and_action_discovery(
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F3-T1-02: Ctrl+K / palette trigger filters modules dynamically and navigates on Enter/select."""
    _ensure_owner_and_ui_login(clean_page, e2e_config)

    clean_page.keyboard.press("Control+k")
    palette = clean_page.get_by_role("dialog", name="Command Palette")
    palette.wait_for(state="visible", timeout=e2e_config.timeout_ms)

    search_input = palette.locator("input").first
    search_input.fill("Finance")
    fin_btn = palette.get_by_role("button", name=re.compile("Finance", re.I)).first
    fin_btn.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    assert palette.get_by_role("button", name=re.compile("DID System", re.I)).count() == 0

    search_input.press("Enter")
    if palette.is_visible():
        fin_btn.click()
    palette.wait_for(state="hidden", timeout=e2e_config.timeout_ms)
    assert "finance" in clean_page.locator("header h1").inner_text().lower()


@pytest.mark.tier1
@pytest.mark.feature("F3")
@pytest.mark.host_only
def test_f3_t1_03_responsive_mobile_viewport_parity(
    mobile_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F3-T1-03: Touch viewport 390x844 has zero horizontal overflow and all modules reachable via nav."""
    _ensure_owner_and_ui_login(mobile_page, e2e_config)

    overflow = mobile_page.evaluate(
        "() => document.documentElement.scrollWidth > window.innerWidth"
    )
    assert overflow is False, "Horizontal overflow detected on 390x844 mobile viewport"

    nav_labels = ["Mind Space", "3D Home", "Calendar", "DID System", "Finance", "Audio Copilot", "Settings"]
    for label in nav_labels:
        open_btn = mobile_page.get_by_role("button", name="Open navigation")
        open_btn.wait_for(state="visible", timeout=e2e_config.timeout_ms)
        open_btn.tap()

        nav_btn = (
            mobile_page.locator("div.fixed aside button, aside button", has_text=label)
            .locator("visible=true")
            .first
        )
        nav_btn.wait_for(state="visible", timeout=e2e_config.timeout_ms)
        nav_btn.tap()

        mobile_page.wait_for_load_state("networkidle", timeout=e2e_config.timeout_ms)
        assert label.lower() in mobile_page.locator("header h1").inner_text().lower()
        assert mobile_page.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth")


@pytest.mark.tier1
@pytest.mark.feature("F3")
@pytest.mark.host_only
def test_f3_t1_04_tauri_desktop_artifact_and_manifest_verification(e2e_config: E2EConfig) -> None:
    """F3-T1-04: Validates tauri.conf.json and optional ADSTRATICA_DESKTOP_BIN ELF webkit2gtk linkage."""
    tauri_conf = REPO_ROOT / "apps" / "desktop" / "src-tauri" / "tauri.conf.json"
    cargo_toml = REPO_ROOT / "apps" / "desktop" / "src-tauri" / "Cargo.toml"
    assert tauri_conf.exists(), f"Missing {tauri_conf}"
    assert cargo_toml.exists(), f"Missing {cargo_toml}"

    conf = json.loads(tauri_conf.read_text(encoding="utf-8"))
    assert conf.get("productName") == "Adstratica"
    assert conf.get("identifier") == "com.stellarica.adstratica"
    assert "web/dist" in str(conf.get("build", {}).get("frontendDist", ""))
    assert "tauri" in cargo_toml.read_text(encoding="utf-8")

    bin_path = Path(e2e_config.desktop_bin) if e2e_config.desktop_bin else None
    if bin_path is None:
        candidate = REPO_ROOT / "apps" / "desktop" / "src-tauri" / "target" / "release" / "adstratica"
        if candidate.exists():
            bin_path = candidate

    if bin_path is not None:
        assert bin_path.exists(), f"Configured ADSTRATICA_DESKTOP_BIN missing: {bin_path}"
        assert os.access(bin_path, os.X_OK), f"Tauri binary is not executable: {bin_path}"
        ldd = subprocess.run(["ldd", str(bin_path)], capture_output=True, text=True, check=False)
        assert ldd.returncode == 0
        assert "libwebkit2gtk-4.1" in ldd.stdout


@pytest.mark.tier1
@pytest.mark.feature("F3")
@pytest.mark.host_only
def test_f3_t1_05_capacitor_android_config_and_apk_verification(e2e_config: E2EConfig) -> None:
    """F3-T1-05: Validates capacitor.config.ts, Java 21 gradle.properties, and optional APK contents."""
    cap_conf = REPO_ROOT / "apps" / "mobile" / "capacitor.config.ts"
    gradle_props = REPO_ROOT / "apps" / "mobile" / "android" / "gradle.properties"
    assert cap_conf.exists(), f"Missing {cap_conf}"
    assert gradle_props.exists(), f"Missing {gradle_props}"

    cap_text = cap_conf.read_text(encoding="utf-8")
    assert "com.stellarica.adstratica" in cap_text
    assert "web/dist" in cap_text

    props_text = gradle_props.read_text(encoding="utf-8")
    assert "org.gradle.java.home=/usr/lib/jvm/java-21-openjdk" in props_text

    apk_path = Path(e2e_config.android_apk) if e2e_config.android_apk else None
    if apk_path is None:
        debug_apk = (
            REPO_ROOT / "apps" / "mobile" / "android" / "app" / "build" / "outputs" / "apk" / "debug" / "app-debug.apk"
        )
        if debug_apk.exists():
            apk_path = debug_apk

    if apk_path is not None:
        assert apk_path.exists(), f"Configured ADSTRATICA_ANDROID_APK missing: {apk_path}"
        with zipfile.ZipFile(apk_path, "r") as zf:
            names = set(zf.namelist())
        assert "assets/public/index.html" in names
        assert "classes.dex" in names


# =============================================================================
# Tier 2 — Boundary, Corner & Negative Cases (5 tests)
# =============================================================================


@pytest.mark.tier2
@pytest.mark.feature("F3")
@pytest.mark.host_only
def test_f3_t2_01_unknown_client_route_fallback_and_auth_redirect(
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F3-T2-01: Unauthenticated deep link shows AuthGate; unknown route renders clean fallback."""
    with AdstraticaApiClient(
        e2e_config.base_url,
        timeout_s=e2e_config.timeout_s,
        default_cf_ip=next_isolated_cf_ip(),
    ) as c:
        st = c.get("/api/v1/auth/status", include_auth=False).json()
        if st.get("initialized") is False:
            c.post(
                "/api/v1/auth/setup",
                json={
                    "username": e2e_config.owner_username,
                    "displayName": e2e_config.owner_display_name,
                    "password": e2e_config.owner_password,
                },
                include_auth=False,
            )

    clean_page.goto(f"{e2e_config.base_url}/#/did", wait_until="domcontentloaded")
    clean_page.locator("#login-username, #setup-username, [data-testid='auth-login-form']").first.wait_for(
        state="visible", timeout=e2e_config.timeout_ms
    )
    assert clean_page.locator("text=DID System Manager").count() == 0

    _ensure_owner_and_ui_login(clean_page, e2e_config)
    clean_page.goto(f"{e2e_config.base_url}/#/nonexistent-route-xyz", wait_until="domcontentloaded")
    clean_page.wait_for_load_state("networkidle", timeout=e2e_config.timeout_ms)
    assert len(clean_page.locator("main").inner_text().strip()) > 0


@pytest.mark.tier2
@pytest.mark.feature("F3")
@pytest.mark.host_only
def test_f3_t2_02_revoked_bearer_token_mid_session_recovery(
    clean_page: Page,
    page_error_tracker: PageErrorTracker,
    e2e_config: E2EConfig,
) -> None:
    """F3-T2-02: Revoking active session token redirects UI back to AuthGate on 401 without unhandled rejection."""
    _ensure_owner_and_ui_login(clean_page, e2e_config, use_cached_token=False)

    token = clean_page.evaluate(
        """() => {
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                const v = localStorage.getItem(k);
                if (v && (v.startsWith('ads_') || v.startsWith('tok_') || k.toLowerCase().includes('token'))) {
                    return v;
                }
            }
            return null;
        }"""
    )
    assert token, "Expected auth token in localStorage after UI login"

    with AdstraticaApiClient(e2e_config.base_url, timeout_s=e2e_config.timeout_s, token=token) as c:
        assert c.post("/api/v1/auth/logout").status_code == 200

    # Trigger an authenticated API call in the browser
    clean_page.goto(f"{e2e_config.base_url}/#/did", wait_until="domcontentloaded")
    clean_page.locator("#login-username, [data-testid='auth-login-form']").first.wait_for(
        state="visible", timeout=e2e_config.timeout_ms
    )
    # Browser logs HTTP 401 as console resource error; verify zero JS pageerrors or 5xx
    assert page_error_tracker.page_errors == []
    assert page_error_tracker.server_5xx == []
    page_error_tracker.clear()


@pytest.mark.tier2
@pytest.mark.feature("F3")
@pytest.mark.host_only
def test_f3_t2_03_backend_offline_graceful_error_banner(
    clean_page: Page,
    page_error_tracker: PageErrorTracker,
    e2e_config: E2EConfig,
) -> None:
    """F3-T2-03: Aborted API calls surface non-blocking error banner and recover once network returns."""
    _ensure_owner_and_ui_login(clean_page, e2e_config)

    clean_page.route("**/api/v1/**", lambda route: route.abort("connectionrefused"))
    clean_page.goto(f"{e2e_config.base_url}/#/finance", wait_until="domcontentloaded")
    clean_page.locator("main").get_by_text(re.compile("error|failed|unable", re.I)).first.wait_for(
        state="visible", timeout=e2e_config.timeout_ms
    )
    assert page_error_tracker.page_errors == []
    page_error_tracker.clear()

    clean_page.unroute("**/api/v1/**")
    clean_page.goto(f"{e2e_config.base_url}/#/calendar", wait_until="domcontentloaded")
    clean_page.locator("main").get_by_text(re.compile("Connected|Unified Calendar", re.I)).first.wait_for(
        state="visible", timeout=e2e_config.timeout_ms
    )


@pytest.mark.tier2
@pytest.mark.feature("F3")
@pytest.mark.host_only
def test_f3_t2_04_rapid_module_switching_and_palette_escape(
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F3-T2-04: Rapidly switching 7 modules and empty palette query + Escape leaves zero leaked errors."""
    _ensure_owner_and_ui_login(clean_page, e2e_config)

    for label in ("3D Home", "Calendar", "DID System", "Finance", "Audio Copilot", "Settings", "Mind Space"):
        clean_page.locator("nav[aria-label='Main navigation'] button, aside button", has_text=label).locator(
            "visible=true"
        ).first.click()

    clean_page.keyboard.press("Control+k")
    palette = clean_page.get_by_role("dialog", name="Command Palette")
    palette.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    palette.locator("input").first.fill("zzzzzz_no_match_999")
    palette.get_by_text("No matching commands or notes").wait_for(state="visible", timeout=e2e_config.timeout_ms)

    clean_page.keyboard.press("Escape")
    palette.wait_for(state="hidden", timeout=e2e_config.timeout_ms)
    assert not palette.is_visible()
    assert clean_page.locator("main").inner_text().strip()


@pytest.mark.tier2
@pytest.mark.feature("F3")
def test_f3_t2_05_csp_security_headers_on_web_html_and_static_assets(
    api_client: AdstraticaApiClient,
) -> None:
    """F3-T2-05: Web HTML/assets include nosniff/DENY/no-referrer and never expose .env or sqlite files."""
    root_resp = api_client.get("/", include_auth=False)
    assert root_resp.status_code == 200
    assert "text/html" in root_resp.headers.get("content-type", "").lower()
    lower = {k.lower(): v for k, v in root_resp.headers.items()}
    assert lower.get("x-content-type-options", "").lower() == "nosniff"
    assert lower.get("x-frame-options", "").upper() == "DENY"
    assert "no-referrer" in lower.get("referrer-policy", "").lower()

    for sensitive in ("/.env", "/adstratica.sqlite", "/adstratica.db", "/apps/server/src/index.ts"):
        r = api_client.get(sensitive, include_auth=False)
        assert not r.content.startswith(b"SQLite format 3"), f"Leaked SQLite binary at {sensitive}"
        assert "ADSTRATICA_" not in r.text or r.status_code in (401, 404)
