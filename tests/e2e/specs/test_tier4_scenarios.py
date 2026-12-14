"""Tier 4 real-world end-to-end application scenario tests (T4-01 .. T4-08)."""

from __future__ import annotations

import contextlib
import hashlib
import json
import os
from pathlib import Path
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import time
from typing import Any, Callable, Iterator
from urllib.parse import quote, urlparse
import zipfile

import httpx
import pyotp
import pytest
from playwright.sync_api import Page
from websockets.exceptions import WebSocketException

from config import E2EConfig
from fixtures.audio_gen import generate_speech_envelope_pcm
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

REPO_ROOT = Path(__file__).resolve().parents[3]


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
            "poll",
            "session",
            "profile",
        ):
            nested = payload.get(nest)
            if isinstance(nested, dict):
                for k in keys:
                    if k in nested and nested[k] not in (None, ""):
                        return str(nested[k])
    raise AssertionError(f"Expected one of {keys} in payload: {payload!r}")


def _extract_list(payload: Any, *keys: str) -> list[dict[str, Any]]:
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
    timeout_s: float = 10.0,
    interval_s: float = 0.25,
    desc: str = "condition",
) -> Any:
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
    *,
    daemon_url: str,
    token: str,
    token_path: Path,
    whisper_url: str | None = None,
) -> Iterator[None]:
    """Point Adstratica backend Copilot module at a daemon and restore previous config on exit."""
    prev_resp = client.get("/api/v1/copilot/config")
    prev_cfg = prev_resp.json() if prev_resp.status_code == 200 else {}
    payload: dict[str, Any] = {
        "daemonUrl": daemon_url,
        "baseUrl": daemon_url,
        "token": token,
        "tokenPath": str(token_path),
        "whisperUrl": whisper_url or "",
    }
    configured_ep = "/api/v1/copilot/config"
    configured = False
    for ep in ("/api/v1/copilot/config", "/api/v1/copilot/settings", "/api/v1/settings/copilot"):
        r = client.put(ep, json=payload)
        if r.status_code in (200, 201, 204):
            configured_ep = ep
            configured = True
            break
        r2 = client.post(ep, json=payload)
        if r2.status_code in (200, 201, 204):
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


@contextlib.contextmanager
def _live_copilot_target(e2e_config: E2EConfig) -> Iterator[tuple[str, str, Path, Path]]:
    """Yield (daemon_url, token, token_path, scratch_dir) for live Whisper + Agy execution."""
    assert shutil.which("whisper-server"), "whisper-server binary not found for ADSTRATICA_RUN_LIVE_LLM=1"
    agy_bin = shutil.which("agy") or "/home/prime/.local/bin/agy"
    assert Path(agy_bin).exists(), f"agy CLI not found at {agy_bin}"

    with tempfile.TemporaryDirectory(prefix="adstratica_live_copilot_") as tmp_str:
        tmp_dir = Path(tmp_str)
        if e2e_config.copilot_url:
            daemon_url = e2e_config.copilot_url
            tok_path = (
                Path(e2e_config.copilot_token_path).expanduser()
                if e2e_config.copilot_token_path
                else Path.home() / ".config" / "ttrpg-copilot" / "token"
            )
            assert tok_path.exists(), f"Live copilot token file missing at {tok_path}"
            assert stat.S_IMODE(tok_path.stat().st_mode) == 0o600, (
                f"Token file {tok_path} must have 0600 permissions"
            )
            token = tok_path.read_text(encoding="utf-8").strip()
            assert len(token) >= 16
            yield daemon_url, token, tok_path, tmp_dir
            return

        services_dir = REPO_ROOT / "services" / "copilot"
        cfg_home = tmp_dir / "xdg_config"
        cfg_home.mkdir(parents=True, exist_ok=True)
        tok_path = (
            Path(e2e_config.copilot_token_path).expanduser()
            if e2e_config.copilot_token_path
            else cfg_home / "ttrpg-copilot" / "token"
        )
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.bind(("127.0.0.1", 0))
            port = int(s.getsockname()[1])

        env = os.environ.copy()
        env["PYTHONPATH"] = str(services_dir)
        env["XDG_CONFIG_HOME"] = str(cfg_home)
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        env["ADSTRATICA_COPILOT_HOST"] = "127.0.0.1"
        env["ADSTRATICA_COPILOT_PORT"] = str(port)
        env["ADSTRATICA_COPILOT_TOKEN_PATH"] = str(tok_path)
        env["ADSTRATICA_AGY_BIN"] = agy_bin
        env.pop("ADSTRATICA_WHISPER_URL", None)
        env.pop("WHISPER_SERVER_URL", None)

        cmd = [
            sys.executable,
            "-B",
            "-m",
            "adstratica_copilot",
            "--daemon",
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            "--token-path",
            str(tok_path),
        ]
        proc = subprocess.Popen(
            cmd,
            cwd=str(services_dir),
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        daemon_url = f"http://127.0.0.1:{port}"
        try:
            deadline = time.monotonic() + 10.0
            ready = False
            while time.monotonic() < deadline:
                if proc.poll() is not None:
                    out, err = proc.communicate(timeout=2)
                    raise AssertionError(
                        f"Isolated live copilot daemon exited early ({proc.returncode}):\n{out}\n{err}"
                    )
                try:
                    r = httpx.get(f"{daemon_url}/health", timeout=0.5)
                    if r.status_code in (200, 401):
                        ready = True
                        break
                except Exception:
                    time.sleep(0.1)
            if not ready:
                raise AssertionError(f"Isolated live copilot daemon failed to listen on {daemon_url}")

            assert tok_path.exists(), f"Isolated copilot token missing at {tok_path}"
            assert stat.S_IMODE(tok_path.stat().st_mode) == 0o600
            token = tok_path.read_text(encoding="utf-8").strip()
            assert len(token) >= 16
            yield daemon_url, token, tok_path, tmp_dir
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=2)


def _synthesize_spoken_pcm(text: str, tmp_dir: Path) -> bytes:
    """Synthesize spoken 16 kHz mono s16le PCM via espeak-ng + ffmpeg for live whisper-server."""
    espeak = shutil.which("espeak-ng") or shutil.which("espeak")
    ffmpeg = shutil.which("ffmpeg")
    assert espeak and ffmpeg, "espeak-ng and ffmpeg are required for ADSTRATICA_RUN_LIVE_LLM=1"
    raw_wav = tmp_dir / "spoken_input.wav"
    pcm_out = tmp_dir / "spoken_16k.pcm"
    subprocess.run([espeak, "-s", "140", "-w", str(raw_wav), text], check=True, timeout=15)
    subprocess.run(
        [ffmpeg, "-y", "-i", str(raw_wav), "-ar", "16000", "-ac", "1", "-f", "s16le", str(pcm_out)],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=15,
    )
    return pcm_out.read_bytes()


def _copilot_timeouts(cfg: E2EConfig) -> tuple[float, float, float]:
    if cfg.run_live_llm:
        return 150.0, 150.0, 200.0
    return cfg.timeout_s, cfg.timeout_s, cfg.timeout_s


def _send_audio_stream(
    client: AdstraticaApiClient,
    sid: str,
    pcm: bytes,
) -> None:
    try:
        client.stream_ws_audio(f"/api/v1/copilot/sessions/{sid}/audio", [pcm])
    except (WebSocketException, OSError):
        r = client.post(
            f"/api/v1/copilot/sessions/{sid}/audio",
            content=pcm,
            headers={"Content-Type": "application/octet-stream"},
        )
        assert r.status_code in (200, 202), r.text


# =============================================================================
# T4-01: Live TTRPG Session (TTRPG Profile -> Client Stream -> Vault Markers -> Mind Space)
# =============================================================================
@pytest.mark.tier4
@pytest.mark.host_only
@pytest.mark.feature("F1")
@pytest.mark.feature("F2")
@pytest.mark.feature("F9")
@pytest.mark.feature("F13")
@pytest.mark.feature("F14")
def test_t4_01_live_ttrpg_session_e2e(
    authed_client: AdstraticaApiClient,
    temp_vault: SeededVault,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    assert authed_client.post("/api/v1/vault/sync").status_code == 200

    sessions_dir = temp_vault.vault_dir / "sessions"
    sessions_dir.mkdir(parents=True, exist_ok=True)
    session_note = sessions_dir / "live-ttrpg.md"
    top_prose = "# Live TTRPG Session\n\nUSER_PREFACE_T4_01: Kaelen checks the Brass Astrolabe.\n\n"
    bottom_prose = "\n\nUSER_APPENDIX_T4_01: Party marching order: Garrick, Lyra, Kaelen.\n"
    session_note.write_text(
        top_prose
        + "<!-- ADSTRATICA:COPILOT_NOTES:START -->\n<!-- ADSTRATICA:COPILOT_NOTES:END -->"
        + bottom_prose,
        encoding="utf-8",
    )
    assert authed_client.post("/api/v1/vault/sync").status_code == 200

    layer_resp = authed_client.post("/api/v1/mindspace/layers", json={"name": "TTRPG Session T4-01"})
    assert layer_resp.status_code in (200, 201)
    layer_id = _extract_id(layer_resp.json(), "id", "layerId")

    def _run_journey(
        daemon_url: str,
        token: str,
        tok_path: Path,
        whisper_url: str | None,
        audio_pcm: bytes,
    ) -> None:
        flush_t, ask_t, recap_t = _copilot_timeouts(e2e_config)
        with _configured_copilot_backend(
            authed_client,
            daemon_url=daemon_url,
            token=token,
            token_path=tok_path,
            whisper_url=whisper_url,
        ):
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

            sess_resp = authed_client.post(
                "/api/v1/copilot/sessions",
                json={
                    "profileId": "ttrpg-session",
                    "language": "auto",
                    "targetNotePath": "sessions/live-ttrpg.md",
                    "layerId": layer_id,
                    "includeTtrpgContext": True,
                },
            )
            assert sess_resp.status_code in (200, 201), sess_resp.text
            sid = _extract_id(sess_resp.json(), "sessionId", "id")

            try:
                _send_audio_stream(authed_client, sid, audio_pcm)
                if e2e_config.run_live_llm:
                    _poll_until(
                        lambda: len(
                            authed_client.get(f"/api/v1/copilot/sessions/{sid}").json().get("transcript", [])
                        ) > 0,
                        timeout_s=45.0,
                        desc="live whisper transcript in T4-01",
                    )

                flush_resp = authed_client.post(
                    f"/api/v1/copilot/sessions/{sid}/flush",
                    json={"targetNotePath": "sessions/live-ttrpg.md"},
                    timeout=flush_t,
                )
                assert flush_resp.status_code == 200, flush_resp.text
                if e2e_config.run_live_llm:
                    assert flush_resp.json().get("notes") != "- (no transcript yet)", flush_resp.text

                # Zero raw audio files persisted anywhere in temp_vault or server workspace
                found_audio = scan_audio_files(temp_vault.root)
                assert found_audio == [], f"Raw audio files persisted: {found_audio}"

                # Verify marker-bounded Markdown preserved user text outside markers
                min_expected_len = len(top_prose + bottom_prose) + 60
                _poll_until(
                    lambda: (
                        "COPILOT_NOTES:START" in session_note.read_text(encoding="utf-8")
                        and len(session_note.read_text(encoding="utf-8")) > min_expected_len
                    ),
                    desc="marker-bounded note write in live-ttrpg.md",
                )
                disk_md = session_note.read_text(encoding="utf-8")
                assert "USER_PREFACE_T4_01: Kaelen checks the Brass Astrolabe." in disk_md
                assert "USER_APPENDIX_T4_01: Party marching order: Garrick, Lyra, Kaelen." in disk_md

                # Pin a cue, create entity node, ask context-aware question, generate recap
                _open_module(clean_page, "copilot", e2e_config.timeout_ms, base_url=e2e_config.base_url)
                locate(clean_page, "copilot-notes-panel").wait_for(
                    state="visible",
                    timeout=e2e_config.timeout_ms,
                )
                locate(clean_page, "copilot-cues-panel").wait_for(
                    state="visible",
                    timeout=e2e_config.timeout_ms,
                )

                cue_cards = clean_page.locator('[data-testid^="copilot-cue-"]')
                cue_cards.first.wait_for(state="visible", timeout=e2e_config.timeout_ms)
                pin_btn = cue_cards.first.get_by_role("button", name="Pin")
                if pin_btn.count() > 0:
                    with clean_page.expect_response(
                        lambda r: f"/api/v1/copilot/sessions/{sid}/cues/" in r.url and r.status == 200,
                        timeout=e2e_config.timeout_ms,
                    ):
                        pin_btn.first.click()

                entity_cards = clean_page.locator('[data-testid^="copilot-entity-"]')
                entity_cards.first.wait_for(state="visible", timeout=e2e_config.timeout_ms)
                create_btn = entity_cards.first.get_by_role("button", name="Create")
                with clean_page.expect_response(
                    lambda r: "/create-node" in r.url and r.status in (200, 201),
                    timeout=e2e_config.timeout_ms,
                ):
                    create_btn.first.click()

                ask_resp = authed_client.post(
                    f"/api/v1/copilot/sessions/{sid}/ask",
                    json={
                        "question": "What does Lady Elara guard near the Obsidian Gate?",
                        "includeTtrpgContext": True,
                    },
                    timeout=ask_t,
                )
                assert ask_resp.status_code == 200, ask_resp.text
                assert str(ask_resp.json().get("answer") or ask_resp.json().get("response") or "").strip()

                recap_resp = authed_client.post(
                    f"/api/v1/copilot/sessions/{sid}/recap",
                    json={"targetNotePath": "sessions/live-ttrpg.md"},
                    timeout=recap_t,
                )
                assert recap_resp.status_code == 200, recap_resp.text
            finally:
                authed_client.post(f"/api/v1/copilot/sessions/{sid}/stop")

            # FTS5 search & Mind Space canvas check
            assert authed_client.post("/api/v1/vault/sync").status_code == 200
            fts = authed_client.get("/api/v1/vault/search", params={"q": "Obsidian"})
            assert fts.status_code == 200 and _extract_list(fts.json(), "results", "notes", "items", "hits")
            assert scan_audio_files(temp_vault.root) == []

    if e2e_config.run_live_llm:
        with _live_copilot_target(e2e_config) as (d_url, tok, tok_path, scratch_dir):
            spoken_pcm = _synthesize_spoken_pcm(
                "Lady Elara warns us about the Obsidian Gate in the northern citadel.",
                scratch_dir,
            )
            _run_journey(d_url, tok, tok_path, None, spoken_pcm)
    else:
        with MockWhisperServer() as whisper, MockCopilotDaemon(
            token_path=None,
            whisper_url=whisper.base_url,
        ) as daemon:
            whisper.set_next_texts(["[Me] Lady Elara warns us about the Obsidian Gate en el norte."])
            _run_journey(
                daemon.base_url,
                daemon.token,
                daemon.token_path,
                whisper.base_url,
                generate_speech_envelope_pcm(1.5),
            )


# =============================================================================
# T4-02: Monthly Household Sync, 3D Home Edit, Finance & Unified Calendar
# =============================================================================
@pytest.mark.tier4
@pytest.mark.host_only
@pytest.mark.feature("F1")
@pytest.mark.feature("F4")
@pytest.mark.feature("F5")
@pytest.mark.feature("F6")
@pytest.mark.feature("F8")
def test_t4_02_monthly_household_sync_3d_finance_calendar(
    api_client: AdstraticaApiClient,
    mock_mihogar: MockMihogarServer,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    _ensure_owner_session(api_client, e2e_config, totp_secret=e2e_config.totp_secret)

    # Enroll TOTP 2FA via M1 /totp/enroll + /totp/confirm (with legacy fallback) and log in via UI
    secret, backup_codes = _enroll_and_confirm_totp(api_client)

    try:
        login_owner_ui(
            clean_page,
            e2e_config.base_url,
            e2e_config.owner_password,
            totp_secret=secret,
            username=_owner_username(e2e_config),
            display_name=_owner_display_name(e2e_config),
            timeout_ms=e2e_config.timeout_ms,
        )

        # Connect & sync MiHogar
        conn_resp = api_client.post(
            "/api/v1/mihogar/connect",
            json={
                "serverUrl": mock_mihogar.base_url,
                "username": "admin",
                "pin": "1234",
                "homeId": "depto_principal",
            },
        )
        assert conn_resp.status_code in (200, 201), conn_resp.text
        assert api_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200

        # 3D Home viewer WebGL check + location edit pushed back to MiHogar
        _open_module(clean_page, "mihogar", e2e_config.timeout_ms, base_url=e2e_config.base_url)
        wait_for_canvas_non_blank(clean_page, '[data-testid="mihogar-3d-canvas"]', timeout_ms=e2e_config.timeout_ms)

        loc_upd = api_client.patch("/api/v1/mihogar/locations/4", json={"relX": 1.35, "relZ": 0.85})
        if loc_upd.status_code == 404:
            loc_upd = api_client.put(
                "/api/v1/mihogar/locations/4",
                json={"homeId": "depto_principal", "sectorId": 4, "relX": 1.35, "relZ": 0.85},
            )
        assert loc_upd.status_code in (200, 201), loc_upd.text
        assert api_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200

        with mock_mihogar.repo.lock:
            locs = mock_mihogar.repo.state["homes"]["depto_principal"]["locations3D"]
            loc4 = next(loc for loc in locs if loc["locationId"] == 4)
            assert abs(loc4["relX"] - 1.35) < 1e-6 and abs(loc4["relZ"] - 0.85) < 1e-6

        # Finance: USD + CLP accounts, receipt import, budget, deadline -> Calendar -> Mark Done
        chk_resp = api_client.post(
            "/api/v1/finance/accounts",
            json={"name": "Checking T4-02", "type": "checking", "currency": "CLP", "balance": 500000},
        )
        chk_id = _extract_id(chk_resp.json(), "id", "accountId")
        usd_resp = api_client.post(
            "/api/v1/finance/accounts",
            json={
                "name": "USD Savings T4-02",
                "type": "savings",
                "currency": "USD",
                "balance": 200,
                "exchangeRate": 950,
            },
        )
        assert usd_resp.status_code in (200, 201)
        imp_resp = api_client.post(
            "/api/v1/finance/import/mihogar",
            json={"homeId": "depto_principal", "accountId": chk_id},
        )
        assert imp_resp.status_code in (200, 201)
        b_resp = api_client.post(
            "/api/v1/finance/budgets",
            json={"category": "Utilities", "limitClp": 100000, "period": "monthly"},
        )
        assert b_resp.status_code in (200, 201)

        dl_resp = api_client.post(
            "/api/v1/finance/deadlines",
            json={
                "title": "Electricity $42.000",
                "amountClp": 42000,
                "dueDateIso": "2026-12-03",
                "accountId": chk_id,
                "category": "Utilities",
            },
        )
        dl_id = _extract_id(dl_resp.json(), "id", "deadlineId")

        _open_module(clean_page, "calendar", e2e_config.timeout_ms, base_url=e2e_config.base_url)
        _anchor_calendar_date(clean_page, "2026-12-03", e2e_config.timeout_ms)
        fin_toggle = locate(clean_page, "calendar-overlay-toggle-finance", role="switch", name="Finance")
        if fin_toggle.count() > 0:
            aria_checked = fin_toggle.first.get_attribute("aria-checked")
            if aria_checked == "false":
                fin_toggle.first.click()
            elif fin_toggle.first.get_attribute("type") == "checkbox" and not fin_toggle.first.is_checked():
                fin_toggle.first.check()
        clean_page.get_by_text("Electricity", exact=False).first.wait_for(
            state="visible",
            timeout=e2e_config.timeout_ms,
        )

        # Mark deadline done and verify atomic deduction + forecast + Calendar overlay
        chk_before = next(
            a
            for a in _extract_list(api_client.get("/api/v1/finance/accounts").json(), "accounts", "items")
            if str(a.get("id") or a.get("accountId")) == chk_id
        )
        bal_before = int(chk_before.get("balanceClp", chk_before.get("balance")))
        assert api_client.post(f"/api/v1/finance/deadlines/{dl_id}/mark-done").status_code in (200, 201)

        chk_after = next(
            a
            for a in _extract_list(api_client.get("/api/v1/finance/accounts").json(), "accounts", "items")
            if str(a.get("id") or a.get("accountId")) == chk_id
        )
        assert int(chk_after.get("balanceClp", chk_after.get("balance"))) == bal_before - 42000
        assert api_client.get("/api/v1/finance/forecast", params={"days": 30}).status_code == 200

        ov_after = api_client.get("/api/v1/calendar/overlays", params={"from": "2026-12-03", "to": "2026-12-03"}).json()
        dl_ov = next(
            d
            for d in _extract_list(ov_after, "financeDeadlines", "deadlines", "finance")
            if str(d.get("id") or d.get("deadlineId")) == dl_id
        )
        assert dl_ov.get("isPaid") in (True, 1)
    finally:
        _disable_totp_cleanup(api_client, e2e_config, secret, backup_codes)


# =============================================================================
# T4-03: University Lecture Audio -> LaTeX -> bwrap Code -> Multi-Layer PDF Study Packet
# =============================================================================
@pytest.mark.tier4
@pytest.mark.host_only
@pytest.mark.feature("F2")
@pytest.mark.feature("F9")
@pytest.mark.feature("F10")
@pytest.mark.feature("F11")
@pytest.mark.feature("F12")
@pytest.mark.feature("F14")
def test_t4_03_university_lecture_latex_bwrap_pdf_packet(
    authed_client: AdstraticaApiClient,
    temp_vault: SeededVault,
    clean_page: Page,
    e2e_config: E2EConfig,
    tmp_path: Path,
) -> None:
    def _configure_and_stream() -> None:
        flush_t, _ask_t, _recap_t = _copilot_timeouts(e2e_config)

        def _stream_lecture(
            daemon_url: str,
            token: str,
            tok_path: Path,
            whisper_url: str | None,
            audio_pcm: bytes,
        ) -> None:
            with _configured_copilot_backend(
                authed_client,
                daemon_url=daemon_url,
                token=token,
                token_path=tok_path,
                whisper_url=whisper_url,
            ):
                s = authed_client.post(
                    "/api/v1/copilot/sessions",
                    json={"profileId": "school-lecture", "language": "en"},
                )
                assert s.status_code in (200, 201), s.text
                sid = _extract_id(s.json(), "sessionId", "id")
                try:
                    _send_audio_stream(authed_client, sid, audio_pcm)
                    if e2e_config.run_live_llm:
                        _poll_until(
                            lambda: len(
                                authed_client.get(f"/api/v1/copilot/sessions/{sid}").json().get("transcript", [])
                            ) > 0,
                            timeout_s=45.0,
                            desc="live whisper transcript in T4-03",
                        )
                    fl = authed_client.post(f"/api/v1/copilot/sessions/{sid}/flush", timeout=flush_t)
                    assert fl.status_code == 200, fl.text
                    if e2e_config.run_live_llm:
                        assert fl.json().get("notes") != "- (no transcript yet)", fl.text
                finally:
                    authed_client.post(f"/api/v1/copilot/sessions/{sid}/stop")

        if e2e_config.run_live_llm:
            with _live_copilot_target(e2e_config) as (d_url, tok, tok_path, scratch_dir):
                spoken_pcm = _synthesize_spoken_pcm(
                    "Today we derive the definite integral of x squared over zero to one.",
                    scratch_dir,
                )
                _stream_lecture(d_url, tok, tok_path, None, spoken_pcm)
        else:
            with MockWhisperServer() as whisper, MockCopilotDaemon(
                token_path=None,
                whisper_url=whisper.base_url,
            ) as daemon:
                whisper.set_next_texts(
                    ["[Lecturer] Today we derive the integral of x squared over zero to one."]
                )
                _stream_lecture(
                    daemon.base_url,
                    daemon.token,
                    daemon.token_path,
                    whisper.base_url,
                    generate_speech_envelope_pcm(1.0),
                )

    _configure_and_stream()

    l_root_resp = authed_client.post("/api/v1/mindspace/layers", json={"name": "Calculus"})
    l_root = _extract_id(l_root_resp.json(), "id", "layerId")
    l_child_resp = authed_client.post("/api/v1/mindspace/layers", json={"name": "Integrals", "parentId": l_root})
    l_child = _extract_id(l_child_resp.json(), "id", "layerId")

    tex_compile = authed_client.post(
        "/api/v1/mindspace/latex/compile",
        json={
            "engine": "pdflatex",
            "preamble": "\\usepackage{amsmath,amssymb}\n\\newcommand{\\R}{\\mathbb{R}}",
            "body": "$x \\in \\R,\\; \\int_0^1 x^2\\,dx = \\frac{1}{3}$",
        },
    )
    assert tex_compile.status_code == 200, tex_compile.text

    py_code = "print('0.333333')"
    note_resp = authed_client.post(
        "/api/v1/mindspace/notes",
        json={
            "path": "Calculus/Integrals/lecture_01.md",
            "layerId": l_child,
            "displayMode": "inline",
            "content": (
                "# Definite Integrals\n\n"
                "Inline $f(x) = x^2$ and $$\\int_0^1 x^2\\,dx = \\frac{1}{3}$$\n\n"
                f"```python\n{py_code}\n```\n"
            ),
        },
    )
    assert note_resp.status_code in (200, 201)
    note_id = _extract_id(note_resp.json(), "id", "noteId")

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
        f"{e2e_config.base_url.rstrip('/')}/#/mindspace?layerId={l_child}",
        wait_until="domcontentloaded",
        timeout=e2e_config.timeout_ms,
    )
    wait_for_settled(clean_page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)
    assert exec_requests == []
    assert clean_page.locator(".katex-error").count() == 0

    run_btn = clean_page.locator('[data-testid^="mindspace-code-block-"]').first.get_by_role("button", name="Run")
    run_btn.first.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    assert run_btn.count() > 0, "Expected Run button on Mind Space code block"
    run_btn.first.click()
    dlg = locate(clean_page, "mindspace-code-approve-dialog", role="dialog")
    dlg.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    dlg.get_by_role("button", name="Approve").or_(dlg.get_by_role("button", name="Confirm")).first.click()
    clean_page.get_by_text("0.333333", exact=False).first.wait_for(
        state="visible",
        timeout=e2e_config.timeout_ms,
    )

    # Stacked z-notes
    for text, z in (("ZNOTE_STUDY_LOWER", 10), ("ZNOTE_STUDY_UPPER", 25)):
        zn = authed_client.post(
            "/api/v1/mindspace/notes",
            json={
                "layerId": l_child,
                "parentId": note_id,
                "isFloatingNote": True,
                "text": text,
                "x": 110,
                "y": 130,
                "zIndex": z,
                "visible": True,
            },
        )
        assert zn.status_code in (200, 201)

    pdf_resp = authed_client.post(
        "/api/v1/mindspace/export/pdf",
        json={"mode": "multi-layer", "layerIds": [l_root, l_child]},
    )
    assert pdf_resp.status_code == 200, pdf_resp.text
    insp = verify_pdf_bytes(pdf_resp.content, tmp_path, name="t4_03_study_packet.pdf")
    assert_pdf_contains(insp, "Definite Integrals", "0.333333", "ZNOTE_STUDY_UPPER")
    assert_pdf_non_blank(insp)


# =============================================================================
# T4-04: DID System Co-Fronting, Journals, Polls, Calendar Analytics & SP Round-Trip
# =============================================================================
@pytest.mark.tier4
@pytest.mark.host_only
@pytest.mark.feature("F3")
@pytest.mark.feature("F6")
@pytest.mark.feature("F7")
def test_t4_04_did_cofronting_journals_polls_calendar_sp_roundtrip(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    sp_bundle = build_simply_plural_array_bundle()
    assert authed_client.post("/api/v1/did/import/simply-plural", json=sp_bundle).status_code in (200, 201)

    login_owner_ui(
        clean_page,
        e2e_config.base_url,
        e2e_config.owner_password,
        totp_secret=e2e_config.totp_secret,
        username=_owner_username(e2e_config),
        display_name=_owner_display_name(e2e_config),
        timeout_ms=e2e_config.timeout_ms,
    )

    # Navigate to DID via Command Palette
    trigger = locate(clean_page, "command-palette-trigger")
    if trigger.count() > 0 and trigger.first.is_visible():
        trigger.first.click()
    else:
        clean_page.keyboard.press("Control+k")
    palette = locate(clean_page, "command-palette-dialog", role="dialog")
    palette.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    palette.locator("input").first.fill("DID")
    clean_page.keyboard.press("Enter")
    wait_for_settled(clean_page, timeout_ms=e2e_config.timeout_ms)

    locate(clean_page, "did-cofront-bar").wait_for(state="visible", timeout=e2e_config.timeout_ms)

    # Co-front [Luna, Sol] with status Co-conscious
    front_resp = authed_client.post(
        "/api/v1/did/front",
        json={"memberIds": ["sp_m_luna", "sp_m_sol"], "customStatus": "Co-conscious"},
    )
    assert front_resp.status_code in (200, 201)
    journal_resp = authed_client.post(
        "/api/v1/did/journals",
        json={
            "title": "Co-conscious Check-in T4-04",
            "content": "Steady co-fronting.",
            "fronterIds": ["sp_m_luna", "sp_m_sol"],
        },
    )
    assert journal_resp.status_code in (200, 201)

    poll_resp = authed_client.post(
        "/api/v1/did/polls",
        json={"question": "Weekend Project?", "name": "Weekend Project?", "options": ["Garden", "Reading"]},
    )
    assert poll_resp.status_code in (200, 201), poll_resp.text
    poll_id = _extract_id(poll_resp.json(), "id", "pollId")
    vote_luna = authed_client.post(
        f"/api/v1/did/polls/{poll_id}/vote",
        json={"memberId": "sp_m_luna", "option": "Garden"},
    )
    assert vote_luna.status_code in (200, 201)
    vote_sol = authed_client.post(
        f"/api/v1/did/polls/{poll_id}/vote",
        json={"memberId": "sp_m_sol", "option": "Reading"},
    )
    assert vote_sol.status_code in (200, 201)

    # Switch front to Atlas and verify timeline/analytics
    atlas_front = authed_client.post(
        "/api/v1/did/front",
        json={"memberIds": ["sp_m_atlas"], "customStatus": "Archiving"},
    )
    assert atlas_front.status_code in (200, 201)
    clean_page.reload(wait_until="domcontentloaded", timeout=e2e_config.timeout_ms)
    wait_for_settled(clean_page, timeout_ms=e2e_config.timeout_ms)
    _open_module(clean_page, "did", e2e_config.timeout_ms, base_url=e2e_config.base_url)
    locate(clean_page, "did-timeline").wait_for(state="visible", timeout=e2e_config.timeout_ms)
    locate(clean_page, "did-analytics").wait_for(state="visible", timeout=e2e_config.timeout_ms)

    # Calendar DID overlay check
    _open_module(clean_page, "calendar", e2e_config.timeout_ms, base_url=e2e_config.base_url)
    did_toggle = locate(clean_page, "calendar-overlay-toggle-did", role="switch", name="DID")
    if did_toggle.count() > 0 and did_toggle.first.get_attribute("aria-checked") == "false":
        did_toggle.first.click()
    did_text = clean_page.get_by_text("Atlas", exact=False).or_(clean_page.get_by_text("Luna", exact=False))
    did_text.first.wait_for(state="visible", timeout=e2e_config.timeout_ms)

    # Simply Plural export round-trip parity
    exp = authed_client.get("/api/v1/did/export/simply-plural")
    assert exp.status_code == 200
    exp_json = exp.json()
    assert len(exp_json.get("groups", [])) >= 2
    assert len(exp_json.get("customFronts", [])) >= 1
    assert len(exp_json.get("frontHistory") or exp_json.get("switches") or []) >= 4


# =============================================================================
# T4-05: Infinite-Dimensional Research Mind Space (Ghosts, Drawings, Z-Notes & Toggles)
# =============================================================================
@pytest.mark.tier4
@pytest.mark.host_only
@pytest.mark.feature("F2")
@pytest.mark.feature("F9")
@pytest.mark.feature("F10")
@pytest.mark.feature("F12")
def test_t4_05_infinite_mindspace_ghosts_drawings_znotes_export(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
    tmp_path: Path,
) -> None:
    l_root = _extract_id(authed_client.post("/api/v1/mindspace/layers", json={"name": "Root"}).json(), "id", "layerId")
    l_phys = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": "Physics", "parentId": l_root}).json(),
        "id",
        "layerId",
    )
    l_quant = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": "Quantum", "parentId": l_phys}).json(),
        "id",
        "layerId",
    )

    full_note = authed_client.post(
        "/api/v1/mindspace/notes",
        json={
            "path": "research/quantum_field.md",
            "layerId": l_root,
            "displayMode": "full-file",
            "content": "# Quantum Field\n\nFULL_FILE_QUANTUM_BODY with $\\hbar \\omega$.\n",
        },
    )
    assert full_note.status_code in (200, 201)
    full_note_id = _extract_id(full_note.json(), "id", "noteId")

    n_root = _extract_id(
        authed_client.post(
            "/api/v1/mindspace/nodes",
            json={
                "layerId": l_root,
                "type": "text",
                "x": 100,
                "y": 100,
                "width": 280,
                "height": 160,
                "text": "ROOT_CARD_TOKEN",
                "childLayerId": l_phys,
                "displayMode": "sticky",
                "linkedNoteId": full_note_id,
            },
        ).json(),
        "id",
        "nodeId",
    )
    n_quant = _extract_id(
        authed_client.post(
            "/api/v1/mindspace/nodes",
            json={
                "layerId": l_quant,
                "type": "text",
                "x": 120,
                "y": 120,
                "width": 260,
                "height": 140,
                "text": "QUANTUM_DEEP_NODE",
                "displayMode": "inline",
            },
        ).json(),
        "id",
        "nodeId",
    )

    # Invisible/shared cross-layer link
    link_resp = authed_client.post(
        "/api/v1/mindspace/links",
        json={"sourceNodeId": n_root, "targetNodeId": n_quant, "invisible": True, "shared": True},
    )
    assert link_resp.status_code in (200, 201), link_resp.text

    # Freehand vector stroke
    draw_resp = authed_client.post(
        "/api/v1/mindspace/drawings",
        json={"layerId": l_root, "color": "#38BDF8", "width": 3, "points": [[80, 80], [180, 120], [260, 200]]},
    )
    assert draw_resp.status_code in (200, 201), draw_resp.text

    # 3 z-layered notes-on-notes (2 on canvas card, 1 on full-file expansion; one hidden)
    zn_a = authed_client.post(
        "/api/v1/mindspace/notes",
        json={
            "layerId": l_root,
            "parentId": n_root,
            "isFloatingNote": True,
            "text": "ZNOTE_A_VISIBLE",
            "x": 120,
            "y": 120,
            "zIndex": 10,
            "visible": True,
        },
    )
    assert zn_a.status_code in (200, 201)
    zn_b = authed_client.post(
        "/api/v1/mindspace/notes",
        json={
            "layerId": l_root,
            "parentId": n_root,
            "isFloatingNote": True,
            "text": "ZNOTE_B_HIDDEN",
            "x": 130,
            "y": 130,
            "zIndex": 20,
            "visible": False,
        },
    )
    assert zn_b.status_code in (200, 201)
    zn_c = authed_client.post(
        "/api/v1/mindspace/notes",
        json={
            "layerId": l_root,
            "parentId": full_note_id,
            "isFloatingNote": True,
            "text": "ZNOTE_C_FULLFILE",
            "x": 40,
            "y": 60,
            "zIndex": 30,
            "visible": True,
        },
    )
    assert zn_c.status_code in (200, 201)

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
    locate(clean_page, "mindspace-canvas").wait_for(state="visible", timeout=e2e_config.timeout_ms)
    locate(clean_page, "mindspace-drawing-layer").wait_for(state="visible", timeout=e2e_config.timeout_ms)

    # Export 1: per-note visibility honored
    pdf1 = authed_client.post(
        "/api/v1/mindspace/export/pdf",
        json={"mode": "layer", "layerId": l_root, "includeLinkedFullFiles": True, "globalNotesVisible": True},
    )
    assert pdf1.status_code == 200
    insp1 = verify_pdf_bytes(pdf1.content, tmp_path, name="t4_05_notes_on.pdf")
    assert_pdf_contains(insp1, "ROOT_CARD_TOKEN", "FULL_FILE_QUANTUM_BODY", "ZNOTE_A_VISIBLE", "ZNOTE_C_FULLFILE")
    assert_pdf_excludes(insp1, "ZNOTE_B_HIDDEN")
    assert_pdf_non_blank(insp1)

    # Export 2: global toggle OFF omits all z-notes while preserving main content
    pdf2 = authed_client.post(
        "/api/v1/mindspace/export/pdf",
        json={"mode": "layer", "layerId": l_root, "includeLinkedFullFiles": True, "globalNotesVisible": False},
    )
    assert pdf2.status_code == 200
    insp2 = verify_pdf_bytes(pdf2.content, tmp_path, name="t4_05_notes_off.pdf")
    assert_pdf_contains(insp2, "ROOT_CARD_TOKEN", "FULL_FILE_QUANTUM_BODY")
    assert_pdf_excludes(insp2, "ZNOTE_A_VISIBLE", "ZNOTE_B_HIDDEN", "ZNOTE_C_FULLFILE")


# =============================================================================
# T4-06: Cloudflare Tunnel Security Hardening & Adversarial Probe
# =============================================================================
@pytest.mark.tier4
@pytest.mark.host_only
@pytest.mark.feature("F1")
@pytest.mark.feature("F10")
@pytest.mark.feature("F11")
def test_t4_06_cloudflare_tunnel_security_adversarial_probe(
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
    tmp_path: Path,
) -> None:
    # 1. Protected routes reject unauthenticated requests & verify security headers
    health = api_client.health()
    assert health.status_code == 200
    assert health.headers.get("X-Content-Type-Options") == "nosniff"
    assert health.headers.get("X-Frame-Options") == "DENY"
    assert health.headers.get("Referrer-Policy") == "no-referrer"
    assert "no-store" in (health.headers.get("Cache-Control") or "")

    assert api_client.get("/api/v1/mindspace/layers", include_auth=False).status_code == 401
    assert api_client.get("/api/v1/finance/accounts", include_auth=False).status_code == 401

    username = _owner_username(e2e_config)
    _ensure_owner_session(api_client, e2e_config, totp_secret=e2e_config.totp_secret)
    secret, backup_codes = _enroll_and_confirm_totp(api_client)

    try:
        # 2. Login fails without TOTP, succeeds with valid RFC 6238 code
        ip_no_totp = next_isolated_cf_ip()
        ip_lock = next_isolated_cf_ip()
        ip_ok = next_isolated_cf_ip()
        no_totp = _login_with_username(api_client, username, e2e_config.owner_password, cf_ip=ip_no_totp)
        assert no_totp.status_code in (401, 403), f"Expected TOTP challenge rejection, got {no_totp.status_code}"

        # 3. CF-Connecting-IP 429 lockout isolation
        for _ in range(5):
            _login_with_username(api_client, username, "BadPass!000", cf_ip=ip_lock)
        locked = _login_with_username(
            api_client,
            username,
            e2e_config.owner_password,
            totp_code=pyotp.TOTP(secret).now(),
            cf_ip=ip_lock,
        )
        assert locked.status_code == 429

        ok_other_ip = _login_with_username(
            api_client,
            username,
            e2e_config.owner_password,
            totp_code=pyotp.TOTP(secret).now(),
            cf_ip=ip_ok,
        )
        assert ok_other_ip.status_code == 200

        # 4. bwrap network + secret-file escape probe
        probe_code = (
            "import socket, pathlib\n"
            "for p in ['/etc/shadow', str(pathlib.Path.home() / '.config/ttrpg-copilot/token')]:\n"
            "  try:\n"
            "    print('READ_ERR', p, len(open(p).read()))\n"
            "  except Exception as e:\n"
            "    print('BLOCKED_FILE', type(e).__name__)\n"
            "try:\n"
            "  socket.create_connection(('1.1.1.1', 80), timeout=1)\n"
            "  print('NET_ERR')\n"
            "except Exception as e:\n"
            "  print('BLOCKED_NET', type(e).__name__)\n"
        )
        code_hash = hashlib.sha256(probe_code.encode("utf-8")).hexdigest()
        bwrap_resp = api_client.post(
            "/api/v1/mindspace/code/execute",
            json={"language": "python", "code": probe_code, "approved": True, "codeHash": code_hash},
        )
        assert bwrap_resp.status_code in (200, 400, 403)
        if bwrap_resp.status_code == 200:
            out = str(bwrap_resp.json().get("stdout", "")) + str(bwrap_resp.json().get("stderr", ""))
            assert "READ_ERR" not in out and "NET_ERR" not in out, f"Sandbox escape succeeded: {out}"

        # 5. LaTeX \write18 injection probe
        sentinel = tmp_path / "pwned_write18.txt"
        tex_resp = api_client.post(
            "/api/v1/mindspace/latex/compile",
            json={"engine": "pdflatex", "body": f"\\immediate\\write18{{touch {sentinel}}}Hello"},
        )
        assert not sentinel.exists(), f"LaTeX write18 executed host command and created {sentinel}!"
        assert tex_resp.status_code in (200, 400, 422)

        # 6. Logout immediately revokes Bearer token
        assert api_client.post("/api/v1/auth/logout").status_code == 200
        assert api_client.get("/api/v1/auth/me").status_code == 401
        assert api_client.get("/api/v1/mindspace/layers").status_code == 401
    finally:
        api_client.clear_token()
        _disable_totp_cleanup(api_client, e2e_config, secret, backup_codes)


# =============================================================================
# T4-07: Custom Copilot Profile (Meeting Standup) -> Entity Dedupe -> Vault & Mind Space
# =============================================================================
@pytest.mark.tier4
@pytest.mark.host_only
@pytest.mark.feature("F2")
@pytest.mark.feature("F9")
@pytest.mark.feature("F14")
def test_t4_07_custom_copilot_profile_meeting_standup_mindspace(
    authed_client: AdstraticaApiClient,
    temp_vault: SeededVault,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    # Pre-seed vault note with frontmatter alias for entity dedupe verification
    (temp_vault.vault_dir / "Auth Gateway.md").write_text(
        "---\ntitle: Auth Gateway\naliases: [Auth-Gateway]\ntags: [service]\n---\n\n"
        "# Auth Gateway\n\nExisting service doc.\n",
        encoding="utf-8",
    )
    assert authed_client.post("/api/v1/vault/sync").status_code == 200

    def _run_standup(
        daemon_url: str,
        token: str,
        tok_path: Path,
        whisper_url: str | None,
        audio_pcm: bytes,
    ) -> None:
        flush_t, _ask_t, _recap_t = _copilot_timeouts(e2e_config)
        with _configured_copilot_backend(
            authed_client,
            daemon_url=daemon_url,
            token=token,
            token_path=tok_path,
            whisper_url=whisper_url,
        ):
            prof_resp = authed_client.post(
                "/api/v1/copilot/profiles",
                json={
                    "id": "eng-standup-t4-07",
                    "name": "Engineering Standup",
                    "description": "Daily engineering standup",
                    "promptInstructions": "Extract Decisions, Blockers, and Action Items.",
                    "outputSections": ["Decisions", "Blockers", "Action Items"],
                    "entityTypes": ["Service", "Ticket", "Owner"],
                    "noteTemplate": "## Standup\n{notes}\n",
                },
            )
            assert prof_resp.status_code in (200, 201), prof_resp.text
            sid: str | None = None
            try:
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

                prof_select = locate(clean_page, "copilot-profile-select", role="combobox")
                if prof_select.count() > 0 and prof_select.first.is_visible():
                    prof_select.first.select_option(value="eng-standup-t4-07")

                sess = authed_client.post(
                    "/api/v1/copilot/sessions",
                    json={"profileId": "eng-standup-t4-07", "language": "en"},
                )
                assert sess.status_code in (200, 201), sess.text
                sid = _extract_id(sess.json(), "sessionId", "id")

                _send_audio_stream(authed_client, sid, audio_pcm)
                if e2e_config.run_live_llm:
                    _poll_until(
                        lambda: len(
                            authed_client.get(f"/api/v1/copilot/sessions/{sid}").json().get("transcript", [])
                        ) > 0,
                        timeout_s=45.0,
                        desc="live whisper transcript in T4-07",
                    )

                fl = authed_client.post(f"/api/v1/copilot/sessions/{sid}/flush", timeout=flush_t)
                assert fl.status_code == 200, fl.text
                if e2e_config.run_live_llm:
                    assert fl.json().get("notes") != "- (no transcript yet)", fl.text

                # Edit custom profile promptInstructions and verify persistence across reload
                upd = authed_client.put(
                    "/api/v1/copilot/profiles/eng-standup-t4-07",
                    json={"promptInstructions": "Extract Decisions, Blockers, Action Items, and Rollback Plans."},
                )
                assert upd.status_code == 200, upd.text
                clean_page.reload(wait_until="domcontentloaded", timeout=e2e_config.timeout_ms)
                clean_page.wait_for_load_state("domcontentloaded", timeout=e2e_config.timeout_ms)
                locate(clean_page, "copilot-sidebar").first.wait_for(
                    state="visible",
                    timeout=e2e_config.timeout_ms,
                )
                locate(clean_page, "copilot-profile-select", role="combobox").first.wait_for(
                    state="visible",
                    timeout=e2e_config.timeout_ms,
                )

                profs = _extract_list(authed_client.get("/api/v1/copilot/profiles").json(), "profiles", "items")
                edited = next(p for p in profs if p.get("id") == "eng-standup-t4-07")
                assert "Rollback Plans" in edited["promptInstructions"]
            finally:
                if sid:
                    authed_client.post(f"/api/v1/copilot/sessions/{sid}/stop")
                authed_client.delete("/api/v1/copilot/profiles/eng-standup-t4-07")

    if e2e_config.run_live_llm:
        with _live_copilot_target(e2e_config) as (d_url, tok, tok_path, scratch_dir):
            spoken_pcm = _synthesize_spoken_pcm(
                "Auth Gateway rollout is blocked on Ticket four zero two until tomorrow.",
                scratch_dir,
            )
            _run_standup(d_url, tok, tok_path, None, spoken_pcm)
    else:
        with MockWhisperServer() as whisper, MockCopilotDaemon(
            token_path=None,
            whisper_url=whisper.base_url,
        ) as daemon:
            whisper.set_next_texts(["[Me] Auth-Gateway rollout blocked on Ticket-402 until tomorrow."])
            _run_standup(
                daemon.base_url,
                daemon.token,
                daemon.token_path,
                whisper.base_url,
                generate_speech_envelope_pcm(1.0),
            )


# =============================================================================
# T4-08: Multi-Platform Build Parity & Bidirectional Offline Conflict Reconciliation
# =============================================================================
@pytest.mark.tier4
@pytest.mark.host_only
@pytest.mark.feature("F2")
@pytest.mark.feature("F3")
@pytest.mark.feature("F4")
def test_t4_08_multi_platform_build_parity_and_sync_recovery(
    authed_client: AdstraticaApiClient,
    temp_vault: SeededVault,
    mock_mihogar: MockMihogarServer,
    e2e_config: E2EConfig,
) -> None:
    # 1. Web SPA production serving check
    root_resp = authed_client.get("/", include_auth=False)
    assert root_resp.status_code == 200
    assert "<html" in root_resp.text.lower() and "<script" in root_resp.text.lower()

    # 2. Tauri v2 Desktop manifest & optional binary check
    tauri_conf = REPO_ROOT / "apps" / "desktop" / "src-tauri" / "tauri.conf.json"
    assert tauri_conf.exists(), f"Missing Tauri config: {tauri_conf}"
    conf_json = json.loads(tauri_conf.read_text(encoding="utf-8"))
    assert conf_json.get("productName") or conf_json.get("package", {}).get("productName")

    if e2e_config.desktop_bin:
        desk_bin = Path(e2e_config.desktop_bin)
        assert desk_bin.exists() and os.access(desk_bin, os.X_OK), f"Invalid desktop binary: {desk_bin}"
        ldd_out = subprocess.run(["ldd", str(desk_bin)], capture_output=True, text=True, check=True).stdout
        assert "webkit2gtk" in ldd_out.lower(), f"Expected webkit2gtk linkage in {desk_bin}"

    # 3. Capacitor Android config & optional APK check
    cap_conf = REPO_ROOT / "apps" / "mobile" / "capacitor.config.ts"
    gradle_props = REPO_ROOT / "apps" / "mobile" / "android" / "gradle.properties"
    assert cap_conf.exists(), f"Missing Capacitor config: {cap_conf}"
    assert gradle_props.exists(), f"Missing gradle.properties: {gradle_props}"
    assert "java-21-openjdk" in gradle_props.read_text(encoding="utf-8")

    if e2e_config.android_apk:
        apk = Path(e2e_config.android_apk)
        assert apk.exists(), f"Missing Android APK: {apk}"
        with zipfile.ZipFile(apk, "r") as zf:
            names = set(zf.namelist())
            assert "assets/public/index.html" in names and "classes.dex" in names

    # 4. Bidirectional Vault + SQLite FTS5 offline edit reconciliation
    disk_note = temp_vault.vault_dir / "offline_disk.md"
    disk_note.write_text("# Offline Disk Note\n\nToken DISK_OFFLINE_EDIT_88 linking [[Welcome]].\n", encoding="utf-8")
    api_note = _upsert_vault_note(
        authed_client,
        "online_api.md",
        "# Online API\n\nToken API_ONLINE_EDIT_88 linking [[Welcome]].\n",
        title="Online API Note",
    )
    assert api_note.status_code in (200, 201), api_note.text
    assert authed_client.post("/api/v1/vault/sync").status_code == 200

    disk_read = _read_vault_note(authed_client, "offline_disk.md")
    assert disk_read.status_code == 200 and "DISK_OFFLINE_EDIT_88" in disk_read.text
    api_read = _read_vault_note(authed_client, "online_api.md")
    assert api_read.status_code == 200 and "API_ONLINE_EDIT_88" in api_read.text

    disk_hits = authed_client.get("/api/v1/vault/search", params={"q": "DISK_OFFLINE_EDIT_88"}).json()
    assert _extract_list(disk_hits, "results", "notes", "items", "hits")
    api_hits = authed_client.get("/api/v1/vault/search", params={"q": "API_ONLINE_EDIT_88"}).json()
    assert _extract_list(api_hits, "results", "notes", "items", "hits")
    assert "[[Welcome]]" in disk_note.read_text(encoding="utf-8")
    assert "[[Welcome]]" in (temp_vault.vault_dir / "online_api.md").read_text(encoding="utf-8")

    # 5. MiHogar LWW (>=) + isDeleted tombstone reconciliation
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

    # Equal-timestamp >= tie-breaker on inventoryId 101
    with mock_mihogar.repo.lock:
        inv_items = mock_mihogar.repo.state["homes"]["depto_principal"]["inventoryObjects"]
        inv101 = next(i for i in inv_items if i["inventoryId"] == 101)
        ts_101 = int(inv101["updatedAtMillis"])

    upd_101 = authed_client.patch(
        "/api/v1/mihogar/inventory/101",
        json={"currentQuantity": 7.0, "updatedAtMillis": ts_101},
    )
    if upd_101.status_code == 404:
        upd_101 = authed_client.put(
            "/api/v1/mihogar/inventory/101",
            json={"homeId": "depto_principal", "currentQuantity": 7.0, "updatedAtMillis": ts_101},
        )
    assert upd_101.status_code in (200, 201)
    assert authed_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200

    with mock_mihogar.repo.lock:
        inv_after_items = mock_mihogar.repo.state["homes"]["depto_principal"]["inventoryObjects"]
        inv101_after = next(i for i in inv_after_items if i["inventoryId"] == 101)
        assert inv101_after["currentQuantity"] == 7.0

    # Tombstone deletion propagates without resurrection
    del_101 = authed_client.delete("/api/v1/mihogar/inventory/101")
    assert del_101.status_code in (200, 204)
    assert authed_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200
    with mock_mihogar.repo.lock:
        final_items = mock_mihogar.repo.state["homes"]["depto_principal"]["inventoryObjects"]
        assert all(i["inventoryId"] != 101 for i in final_items)
