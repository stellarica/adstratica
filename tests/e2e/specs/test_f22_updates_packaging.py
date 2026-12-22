"""Tier 1 & Tier 2 opaque-box E2E tests for Feature F22: Signed OTA Updates & Cross-Platform Packaging."""

from __future__ import annotations

from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
from typing import Any, Iterator
import uuid
import zipfile

import pytest
from playwright.sync_api import Page

from config import E2EConfig
from helpers.api_client import AdstraticaApiClient
from helpers.playwright_helper import login_owner_ui, wait_for_settled


pytestmark = [pytest.mark.feature("F22")]

REPO_ROOT = Path(__file__).resolve().parents[3]
SIGNER_CLI = REPO_ROOT / "apps" / "server" / "dist" / "modules" / "updates" / "releaseSignerCli.js"
OTA_APPLY_SCRIPT = REPO_ROOT / "scripts" / "ota-apply.sh"


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _create_dummy_server_tar(out_tar: Path, version: str, copilot_marker: str) -> None:
    stage = out_tar.parent / f"stage_{uuid.uuid4().hex[:6]}"
    try:
        (stage / "apps" / "server" / "dist").mkdir(parents=True, exist_ok=True)
        (stage / "apps" / "web" / "dist").mkdir(parents=True, exist_ok=True)
        (stage / "services" / "copilot" / "adstratica_copilot").mkdir(parents=True, exist_ok=True)
        (stage / "RELEASE_VERSION").write_text(f"{version}\n", encoding="utf-8")
        (stage / "apps" / "server" / "dist" / "index.js").write_text(f"export const VERSION = '{version}';\n", encoding="utf-8")
        (stage / "apps" / "web" / "dist" / "index.html").write_text(f"<html>{version}</html>", encoding="utf-8")
        (stage / "services" / "copilot" / "adstratica_copilot" / "__init__.py").write_text(
            f'__version__ = "{version}"\nMARKER = "{copilot_marker}"\n',
            encoding="utf-8",
        )
        out_tar.parent.mkdir(parents=True, exist_ok=True)
        with tarfile.open(out_tar, "w:gz") as tf:
            for p in stage.rglob("*"):
                tf.add(p, arcname=p.relative_to(stage))
    finally:
        shutil.rmtree(stage, ignore_errors=True)


def _stage_signed_release(out_dir: Path, priv_key: str, version: str = "9.9.0", channel: str = "stable") -> dict[str, Path]:
    srv_dir = out_dir / "artifacts" / "server"
    desk_dir = out_dir / "artifacts" / "desktop"
    and_dir = out_dir / "artifacts" / "android"
    fx_dir = out_dir / "artifacts" / "firefox"
    for d in (srv_dir, desk_dir, and_dir, fx_dir):
        d.mkdir(parents=True, exist_ok=True)

    srv_tar = srv_dir / f"adstratica-server-{version}.tar.gz"
    _create_dummy_server_tar(srv_tar, version, f"copilot-v{version}")
    appimage = desk_dir / f"adstratica_{version}_amd64.AppImage"
    appimage.write_bytes(f"APPIMAGE_{version}".encode("utf-8"))
    web_zip = and_dir / "web-dist.zip"
    web_zip.write_bytes(f"PK_WEB_DIST_{version}".encode("utf-8"))
    apk = and_dir / f"adstratica-{version}.apk"
    apk.write_bytes(f"APK_{version}".encode("utf-8"))
    xpi = fx_dir / f"adstratica-discord-bridge-{version}.xpi"
    xpi.write_bytes(f"XPI_{version}".encode("utf-8"))

    subprocess.run(
        [
            "node",
            str(SIGNER_CLI),
            "manifest",
            "--out-dir",
            str(out_dir),
            "--version",
            version,
            "--channel",
            channel,
            "--signing-key",
            priv_key,
            "--base-url",
            "https://hub.stellarica.local",
            "--android-version-code",
            "99",
            "--min-android-version-code",
            "1",
        ],
        check=True,
        capture_output=True,
        text=True,
        timeout=20,
    )
    return {
        "server": srv_tar,
        "desktop": appimage,
        "web_zip": web_zip,
        "apk": apk,
        "xpi": xpi,
        "manifest": out_dir / "release-manifest.json",
    }


def _gen_keypair(tmp_path: Path) -> dict[str, str]:
    proc = subprocess.run(
        ["node", str(SIGNER_CLI), "keygen", "--out-dir", str(tmp_path / "keys")],
        check=True,
        capture_output=True,
        text=True,
        timeout=15,
    )
    return json.loads(proc.stdout)


@contextmanager
def _staged_server_releases(
    client: AdstraticaApiClient,
    cfg: E2EConfig,
    priv_key: str,
    pub_key: str,
    *,
    version: str = "9.9.0",
    channel: str = "stable",
) -> Iterator[dict[str, Path]]:
    prev = client.get("/api/v1/updates/status").json()
    releases_root = Path(cfg.db_path).parent / "releases" if cfg.db_path else (REPO_ROOT / "releases")
    channel_dir = releases_root / channel
    had_existing = channel_dir.exists()
    backup_dir = releases_root / f".bak_{channel}_{uuid.uuid4().hex[:6]}"
    if had_existing:
        shutil.move(str(channel_dir), str(backup_dir))

    try:
        files = _stage_signed_release(channel_dir, priv_key, version=version, channel=channel)
        r_cfg = client.put(
            "/api/v1/updates/config",
            json={"channel": channel, "upstreamUrl": "local://releases", "publicKeyBase64": pub_key},
        )
        assert r_cfg.status_code == 200, r_cfg.text
        yield files
    finally:
        client.put(
            "/api/v1/updates/config",
            json={
                "channel": prev.get("channel", "stable"),
                "upstreamUrl": prev.get("upstreamUrl", "local://releases"),
                "publicKeyBase64": prev.get("publicKeyBase64") or pub_key,
            },
        )
        shutil.rmtree(channel_dir, ignore_errors=True)
        if had_existing and backup_dir.exists():
            shutil.move(str(backup_dir), str(channel_dir))


@pytest.mark.tier1
def test_f22_t1_01_release_signer_cli_keygen_manifest_and_verify(tmp_path: Path) -> None:
    """F22-T1-01: releaseSignerCli keygen, manifest signing, and verify-archive pass."""
    assert SIGNER_CLI.exists(), f"Missing {SIGNER_CLI}"
    kp = _gen_keypair(tmp_path)
    assert kp.get("privateKeyBase64") and kp.get("publicKeyBase64")

    staged = _stage_signed_release(tmp_path / "rel_stable", kp["privateKeyBase64"], version="0.2.5")
    sig_b64 = staged["server"].with_suffix(".gz.sig").read_text(encoding="utf-8").strip()
    sha_hex = _sha256_bytes(staged["server"].read_bytes())

    ver = subprocess.run(
        [
            "node",
            str(SIGNER_CLI),
            "verify-archive",
            "--archive",
            str(staged["server"]),
            "--sha256",
            sha_hex,
            "--signature",
            sig_b64,
            "--public-key",
            kp["publicKeyBase64"],
        ],
        capture_output=True,
        text=True,
        timeout=15,
    )
    assert ver.returncode == 0, ver.stderr


@pytest.mark.tier1
def test_f22_t1_02_authenticated_updates_check_and_signed_platform_feeds(
    authed_client: AdstraticaApiClient,
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
    tmp_path: Path,
) -> None:
    """F22-T1-02: /updates/check issues ufeed_ token; Tauri/Android/Firefox feeds & artifact download verify."""
    kp = _gen_keypair(tmp_path)
    with _staged_server_releases(authed_client, e2e_config, kp["privateKeyBase64"], kp["publicKeyBase64"], version="9.9.0") as files:
        chk = authed_client.post("/api/v1/updates/check", json={})
        assert chk.status_code == 200, chk.text
        chk_body = chk.json()
        assert chk_body["updateAvailable"] is True
        assert chk_body["latestVersion"] == "9.9.0"
        feed_tok = chk_body["feedToken"]
        assert feed_tok.startswith("ufeed_")

        # Tauri: older version -> 200; current -> 204
        t_200 = api_client.get(
            f"/api/v1/updates/feeds/tauri/linux/x86_64/0.1.0?token={feed_tok}",
            include_auth=False,
        )
        assert t_200.status_code == 200 and t_200.json()["version"] == "9.9.0"
        t_204 = api_client.get(
            f"/api/v1/updates/feeds/tauri/linux/x86_64/9.9.0?token={feed_tok}",
            include_auth=False,
        )
        assert t_204.status_code == 204

        # Android feed + verified artifact download
        and_res = api_client.get(f"/api/v1/updates/feeds/android?token={feed_tok}", include_auth=False)
        assert and_res.status_code == 200
        dl_res = api_client.get(
            f"/api/v1/updates/artifacts/android/web-dist.zip?token={feed_tok}",
            include_auth=False,
        )
        assert dl_res.status_code == 200
        assert dl_res.content == files["web_zip"].read_bytes()

        # Firefox feed
        fx_res = api_client.get(
            f"/api/v1/updates/feeds/firefox/updates.json?token={feed_tok}",
            include_auth=False,
        )
        assert fx_res.status_code == 200
        assert "addons" in fx_res.json()


@pytest.mark.tier1
@pytest.mark.host_only
def test_f22_t1_03_playwright_updates_settings_panel_ui(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
    tmp_path: Path,
) -> None:
    """F22-T1-03: UpdatesSettingsPanel displays versions and triggers check-for-updates cleanly."""
    kp = _gen_keypair(tmp_path)
    with _staged_server_releases(
        authed_client,
        e2e_config,
        kp["privateKeyBase64"],
        kp["publicKeyBase64"],
        version="9.9.0",
    ):
        login_owner_ui(
            clean_page,
            e2e_config.base_url,
            e2e_config.owner_password,
            totp_secret=e2e_config.totp_secret,
            username=e2e_config.owner_username,
            display_name=e2e_config.owner_display_name,
            timeout_ms=e2e_config.timeout_ms,
        )
        clean_page.get_by_test_id("nav-item-settings").click()
        clean_page.get_by_test_id("settings-tab-updates").click()
        panel = clean_page.get_by_test_id("settings-updates-panel")
        panel.wait_for(state="visible", timeout=e2e_config.timeout_ms)
        clean_page.get_by_test_id("version-server").wait_for(state="visible", timeout=e2e_config.timeout_ms)
        clean_page.get_by_test_id("version-web").wait_for(state="visible", timeout=e2e_config.timeout_ms)

        with clean_page.expect_response(
            lambda r: "/api/v1/updates/check" in r.url and r.status == 200,
            timeout=e2e_config.timeout_ms,
        ):
            clean_page.get_by_test_id("updates-check-btn").click()


@pytest.mark.tier1
@pytest.mark.host_only
def test_f22_t1_04_cross_platform_built_artifacts_and_sha256_parity(e2e_config: E2EConfig) -> None:
    """F22-T1-04: Verifies web/dist, Tauri desktop, Android APK, Firefox .xpi & SHA256SUMS parity."""
    web_index = REPO_ROOT / "apps" / "web" / "dist" / "index.html"
    assert web_index.exists(), f"Missing built web dist: {web_index}"
    web_index_sha = _sha256_bytes(web_index.read_bytes())

    fx_manifest = REPO_ROOT / "apps" / "firefox-extension" / "dist" / "manifest.json"
    assert fx_manifest.exists(), f"Missing built Firefox extension manifest: {fx_manifest}"
    assert json.loads(fx_manifest.read_text(encoding="utf-8")).get("manifest_version") == 3
    fx_manifest_sha = _sha256_bytes(fx_manifest.read_bytes())

    desk_bin = Path(e2e_config.desktop_bin) if e2e_config.desktop_bin else (
        REPO_ROOT / "apps" / "desktop" / "src-tauri" / "target" / "release" / "adstratica-desktop"
    )
    assert desk_bin.exists(), f"Missing Tauri desktop binary: {desk_bin}"
    assert os.access(desk_bin, os.X_OK), f"Tauri binary not executable: {desk_bin}"
    ldd = subprocess.run(["ldd", str(desk_bin)], capture_output=True, text=True, check=True)
    assert "libwebkit2gtk-4.1" in ldd.stdout
    desk_bin_sha = _sha256_bytes(desk_bin.read_bytes())

    apk_path = Path(e2e_config.android_apk) if e2e_config.android_apk else (
        REPO_ROOT / "apps" / "mobile" / "android" / "app" / "build" / "outputs" / "apk" / "debug" / "app-debug.apk"
    )
    assert apk_path.exists(), f"Missing Android APK: {apk_path}"
    with zipfile.ZipFile(apk_path, "r") as zf:
        names = set(zf.namelist())
        assert "assets/public/index.html" in names and "classes.dex" in names
        assert _sha256_bytes(zf.read("assets/public/index.html")) == web_index_sha
    apk_sha = _sha256_bytes(apk_path.read_bytes())

    stable_dir = REPO_ROOT / "releases" / "stable"
    sums_file = stable_dir / "SHA256SUMS"
    sums_sig = stable_dir / "SHA256SUMS.sig"
    assert sums_file.exists(), f"Missing signed release checksums: {sums_file}"
    assert sums_sig.exists(), f"Missing signed release checksum signature: {sums_sig}"

    chk = subprocess.run(
        ["sha256sum", "-c", "SHA256SUMS"],
        cwd=str(stable_dir),
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert chk.returncode == 0, f"SHA256SUMS check failed:\n{chk.stdout}\n{chk.stderr}"

    pub_key_env = os.environ.get("ADSTRATICA_SIGNING_PUBLIC_KEY", "").strip()
    ephem_pub = stable_dir / ".ephemeral-keys" / "ed25519.pub"
    pub_key = pub_key_env or (ephem_pub.read_text(encoding="utf-8").strip() if ephem_pub.exists() else "")
    assert pub_key, "Expected public key via ADSTRATICA_SIGNING_PUBLIC_KEY or releases/stable/.ephemeral-keys/ed25519.pub"
    ver_sums = subprocess.run(
        [
            "node",
            str(SIGNER_CLI),
            "verify-archive",
            "--archive",
            str(sums_file),
            "--sha256",
            _sha256_bytes(sums_file.read_bytes()),
            "--signature",
            sums_sig.read_text(encoding="utf-8").strip(),
            "--public-key",
            pub_key,
        ],
        capture_output=True,
        text=True,
        timeout=15,
    )
    assert ver_sums.returncode == 0, f"SHA256SUMS.sig verification failed:\n{ver_sums.stderr}"

    # Cross-artifact SHA-256 parity across web-dist.zip, staged APK, Firefox .xpi, and Desktop tarball
    staged_web_zip = stable_dir / "artifacts" / "android" / "web-dist.zip"
    assert staged_web_zip.exists(), f"Missing staged web-dist.zip: {staged_web_zip}"
    with zipfile.ZipFile(staged_web_zip, "r") as zf:
        assert _sha256_bytes(zf.read("index.html")) == web_index_sha

    staged_apks = sorted((stable_dir / "artifacts" / "android").glob("adstratica-*.apk"))
    assert staged_apks, "Missing staged APK under releases/stable/artifacts/android"
    assert _sha256_bytes(staged_apks[0].read_bytes()) == apk_sha

    staged_xpis = sorted((stable_dir / "artifacts" / "firefox").glob("adstratica-discord-bridge-*.xpi"))
    assert staged_xpis, "Missing staged Firefox .xpi under releases/stable/artifacts/firefox"
    with zipfile.ZipFile(staged_xpis[0], "r") as zf:
        assert _sha256_bytes(zf.read("manifest.json")) == fx_manifest_sha

    staged_desk_tars = sorted((stable_dir / "artifacts" / "desktop").glob("adstratica-desktop-*-linux-x86_64.tar.gz"))
    assert staged_desk_tars, "Missing staged desktop tarball under releases/stable/artifacts/desktop"
    with tarfile.open(staged_desk_tars[0], "r:gz") as tf:
        bin_member = next((m for m in tf.getmembers() if m.isfile() and Path(m.name).name == desk_bin.name), None)
        assert bin_member is not None, f"Desktop binary {desk_bin.name} missing from {staged_desk_tars[0]}"
        extracted_file = tf.extractfile(bin_member)
        assert extracted_file is not None
        assert _sha256_bytes(extracted_file.read()) == desk_bin_sha


@pytest.mark.tier1
def test_f22_t1_05_ota_apply_healthy_deploy_and_sqlite_backup(tmp_path: Path) -> None:
    """F22-T1-05: Isolated ota-apply.sh verifies signature, creates SQLite backup & deploys cleanly."""
    assert OTA_APPLY_SCRIPT.exists()
    kp = _gen_keypair(tmp_path)
    install_dir = tmp_path / "install"
    prev_dir = install_dir / "releases" / "release-0.1.0"
    (prev_dir / "services" / "copilot" / "adstratica_copilot").mkdir(parents=True, exist_ok=True)
    (prev_dir / "RELEASE_VERSION").write_text("0.1.0\n", encoding="utf-8")
    (install_dir / "current").symlink_to(prev_dir)

    copilot_live = tmp_path / "copilot_live"
    (copilot_live / "adstratica_copilot").mkdir(parents=True, exist_ok=True)

    staged = _stage_signed_release(tmp_path / "rel", kp["privateKeyBase64"], version="0.2.9")
    sig_b64 = staged["server"].with_suffix(".gz.sig").read_text(encoding="utf-8").strip()
    sha_hex = _sha256_bytes(staged["server"].read_bytes())

    mock_systemctl = tmp_path / "mock-systemctl"
    mock_systemctl.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
    mock_systemctl.chmod(0o755)

    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    import threading

    class _HealthHandler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'{"status":"ok"}')

        def log_message(self, *_: Any) -> None:
            return

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _HealthHandler)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()

    try:
        db_path = tmp_path / "test.db"
        import sqlite3

        conn = sqlite3.connect(db_path)
        conn.execute("CREATE TABLE t (x TEXT); INSERT INTO t VALUES ('ok');") if False else None
        conn.execute("CREATE TABLE t (x TEXT)")
        conn.execute("INSERT INTO t VALUES ('ok')")
        conn.commit()
        conn.close()

        backup_path = tmp_path / "backup.db"
        proc = subprocess.run(
            [
                "bash",
                str(OTA_APPLY_SCRIPT),
                "--archive",
                str(staged["server"]),
                "--signature",
                sig_b64,
                "--sha256",
                sha_hex,
                "--public-key",
                kp["publicKeyBase64"],
                "--backup-path",
                str(backup_path),
                "--install-dir",
                str(install_dir),
                "--copilot-sync-dir",
                str(copilot_live),
                "--data-dir",
                str(tmp_path),
                "--db-path",
                str(db_path),
                "--version",
                "0.2.9",
                "--systemctl-bin",
                str(mock_systemctl),
                "--server-health-url",
                f"http://127.0.0.1:{port}/api/v1/health",
                "--copilot-health-url",
                f"http://127.0.0.1:{port}/api/v1/health",
                "--health-retries",
                "2",
                "--health-delay-sec",
                "0.05",
            ],
            capture_output=True,
            text=True,
            timeout=30,
        )
        assert proc.returncode == 0, f"ota-apply.sh failed:\n{proc.stdout}\n{proc.stderr}"
        assert backup_path.exists()
        assert (install_dir / "current" / "RELEASE_VERSION").read_text(encoding="utf-8").strip() == "0.2.9"
    finally:
        srv.shutdown()
        srv.server_close()


# =============================================================================
# Tier 2 — Tampered Artifacts, Rollback, Confirmation Guards & Auth
# =============================================================================


@pytest.mark.tier2
def test_f22_t2_01_tampered_artifact_and_forged_signature_rejection(
    authed_client: AdstraticaApiClient,
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
    tmp_path: Path,
) -> None:
    """F22-T2-01: Tampered staged artifact returns 422 on download and fails CLI signature check."""
    kp = _gen_keypair(tmp_path)
    with _staged_server_releases(authed_client, e2e_config, kp["privateKeyBase64"], kp["publicKeyBase64"], version="9.9.1") as files:
        chk = authed_client.post("/api/v1/updates/check", json={}).json()
        feed_tok = chk["feedToken"]

        # Tamper artifact bytes on disk
        files["web_zip"].write_bytes(b"TAMPERED_BYTES")
        r_bad = api_client.get(
            f"/api/v1/updates/artifacts/android/web-dist.zip?token={feed_tok}",
            include_auth=False,
        )
        assert r_bad.status_code == 422

        # Forged archive fails releaseSignerCli verify-archive
        ver = subprocess.run(
            [
                "node",
                str(SIGNER_CLI),
                "verify-archive",
                "--archive",
                str(files["web_zip"]),
                "--sha256",
                _sha256_bytes(b"TAMPERED_BYTES"),
                "--signature",
                "AAAA",
                "--public-key",
                kp["publicKeyBase64"],
            ],
            capture_output=True,
            text=True,
        )
        assert ver.returncode != 0


@pytest.mark.tier2
def test_f22_t2_02_ota_apply_auto_rollback_on_health_failure(tmp_path: Path) -> None:
    """F22-T2-02: Simulated 503 health check causes ota-apply.sh to exit 75 & rollback symlink."""
    kp = _gen_keypair(tmp_path)
    install_dir = tmp_path / "install_rb"
    prev_dir = install_dir / "releases" / "release-0.1.0"
    (prev_dir / "services" / "copilot" / "adstratica_copilot").mkdir(parents=True, exist_ok=True)
    (prev_dir / "RELEASE_VERSION").write_text("0.1.0\n", encoding="utf-8")
    (prev_dir / "services" / "copilot" / "adstratica_copilot" / "__init__.py").write_text('MARKER = "v0.1.0"\n', encoding="utf-8")
    (install_dir / "current").symlink_to(prev_dir)

    copilot_live = tmp_path / "copilot_rb"
    (copilot_live / "adstratica_copilot").mkdir(parents=True, exist_ok=True)
    (copilot_live / "adstratica_copilot" / "__init__.py").write_text('MARKER = "v0.1.0"\n', encoding="utf-8")

    staged = _stage_signed_release(tmp_path / "rel_rb", kp["privateKeyBase64"], version="0.2.9")
    sig_b64 = staged["server"].with_suffix(".gz.sig").read_text(encoding="utf-8").strip()
    sha_hex = _sha256_bytes(staged["server"].read_bytes())

    mock_systemctl = tmp_path / "mock-systemctl"
    mock_systemctl.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
    mock_systemctl.chmod(0o755)

    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    import threading

    class _FailHealthHandler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            self.send_response(503)
            self.end_headers()
            self.wfile.write(b'{"status":"error"}')

        def log_message(self, *_: Any) -> None:
            return

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _FailHealthHandler)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()

    try:
        proc = subprocess.run(
            [
                "bash",
                str(OTA_APPLY_SCRIPT),
                "--archive",
                str(staged["server"]),
                "--signature",
                sig_b64,
                "--sha256",
                sha_hex,
                "--public-key",
                kp["publicKeyBase64"],
                "--backup-path",
                str(tmp_path / "backup_rb.db"),
                "--install-dir",
                str(install_dir),
                "--copilot-sync-dir",
                str(copilot_live),
                "--data-dir",
                str(tmp_path),
                "--version",
                "0.2.9",
                "--systemctl-bin",
                str(mock_systemctl),
                "--server-health-url",
                f"http://127.0.0.1:{port}/api/v1/health",
                "--copilot-health-url",
                f"http://127.0.0.1:{port}/api/v1/health",
                "--health-retries",
                "2",
                "--health-delay-sec",
                "0.05",
            ],
            capture_output=True,
            text=True,
            timeout=30,
        )
        assert proc.returncode == 75, f"Expected rollback exit 75, got {proc.returncode}:\n{proc.stdout}\n{proc.stderr}"
        assert (install_dir / "current").resolve() == prev_dir.resolve()
        assert 'MARKER = "v0.1.0"' in (copilot_live / "adstratica_copilot" / "__init__.py").read_text(encoding="utf-8")
    finally:
        srv.shutdown()
        srv.server_close()


@pytest.mark.tier2
def test_f22_t2_03_server_apply_confirmation_and_backup_guard(
    authed_client: AdstraticaApiClient,
) -> None:
    """F22-T2-03: POST /updates/server/apply without confirm=true or createBackup=true returns 400."""
    r1 = authed_client.post("/api/v1/updates/server/apply", json={"confirm": False, "createBackup": True})
    assert r1.status_code == 400 and r1.json()["code"] == "CONFIRMATION_REQUIRED"

    r2 = authed_client.post("/api/v1/updates/server/apply", json={"confirm": True, "createBackup": False})
    assert r2.status_code == 400 and r2.json()["code"] == "BACKUP_REQUIRED"


@pytest.mark.tier2
def test_f22_t2_04_scoped_feed_token_isolation_and_channel_gating(
    authed_client: AdstraticaApiClient,
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
    tmp_path: Path,
) -> None:
    """F22-T2-04: ufeed_ token cannot call /server/apply (401); stable channel rejects beta prerelease."""
    kp = _gen_keypair(tmp_path)
    with _staged_server_releases(
        authed_client,
        e2e_config,
        kp["privateKeyBase64"],
        kp["publicKeyBase64"],
        version="9.9.0-beta.1",
        channel="stable",
    ):
        chk = authed_client.post("/api/v1/updates/check", json={})
        assert chk.status_code in (200, 422)
        if chk.status_code == 200:
            assert chk.json().get("updateAvailable") is False

        tok = authed_client.post("/api/v1/updates/feed-token", json={"ttlHours": 1}).json()["token"]
        r_admin = api_client.post(
            "/api/v1/updates/server/apply",
            json={"confirm": True, "createBackup": True},
            include_auth=False,
            headers={"Authorization": f"Bearer {tok}"},
        )
        assert r_admin.status_code == 401


@pytest.mark.tier2
def test_f22_t2_05_updates_admin_requires_auth_feeds_public(
    api_client: AdstraticaApiClient,
) -> None:
    """F22-T2-05: Updates admin endpoints return 401 unauthenticated; feeds & artifacts are public."""
    for method, path in (
        ("GET", "/api/v1/updates/status"),
        ("POST", "/api/v1/updates/check"),
        ("POST", "/api/v1/updates/server/apply"),
        ("GET", "/api/v1/updates/history"),
    ):
        assert api_client.request(method, path, include_auth=False).status_code == 401
    for method, path in (
        ("GET", "/api/v1/updates/feeds/tauri"),
        ("GET", "/api/v1/updates/feeds/android"),
        ("GET", "/api/v1/updates/feeds/firefox/updates.json"),
        ("GET", "/api/v1/updates/artifacts/android/web-dist.zip"),
        ("GET", "/api/v1/updates/feeds/android?token=ufeed_tampered.invalid"),
    ):
        assert api_client.request(method, path, include_auth=False).status_code != 401
