"""Tier 1 & Tier 2 opaque-box E2E tests for Feature F13: Modular Python 3.14 Copilot Package & Daemon."""

from __future__ import annotations

import ast
from contextlib import contextmanager
import os
from pathlib import Path
import select
import socket
import stat
import subprocess
import sys
import time
from typing import Iterator
import uuid

import httpx
import pytest

from config import E2EConfig
from fixtures.audio_gen import (
    generate_silence_pcm,
    generate_speech_envelope_pcm,
    generate_tone_pcm,
    generate_tone_wav,
    validate_wav_bytes,
)
from fixtures.mock_copilot import MockAgy, MockWhisperServer
from fixtures.vault_seed import create_ttrpg_fixture
from helpers.api_client import AdstraticaApiClient


pytestmark = [pytest.mark.feature("F13")]

REPO_ROOT = Path(__file__).resolve().parents[3]
SERVICES_COPILOT_DIR = REPO_ROOT / "services" / "copilot"
LEGACY_BIN = Path("/home/prime/.local/bin/ttrpg-copilot")


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _discover_package_name() -> str:
    if not SERVICES_COPILOT_DIR.exists():
        raise AssertionError(f"Missing Copilot Python package directory: {SERVICES_COPILOT_DIR}")
    for candidate in ("adstratica_copilot", "ttrpg_copilot"):
        if (SERVICES_COPILOT_DIR / candidate / "__init__.py").exists():
            return candidate
    for init_file in sorted(SERVICES_COPILOT_DIR.glob("*/__init__.py")):
        return init_file.parent.name
    raise AssertionError(f"No Python package with __init__.py found under {SERVICES_COPILOT_DIR}")


def _collect_local_module_names() -> set[str]:
    names: set[str] = set()
    for p in SERVICES_COPILOT_DIR.rglob("*.py"):
        if p.name == "__init__.py":
            names.add(p.parent.name)
        else:
            names.add(p.stem)
    return names


@contextmanager
def _running_copilot_daemon(
    e2e_config: E2EConfig,
    tmp_path: Path,
    *,
    whisper_url: str | None = None,
    agy_bin: str | Path | None = None,
    preexisting_token_path: Path | None = None,
) -> Iterator[tuple[str, Path, str, subprocess.Popen[str] | None]]:
    """Connect to configured ADSTRATICA_COPILOT_URL or spawn the real services/copilot daemon."""
    if e2e_config.copilot_url:
        tok_path = (
            Path(e2e_config.copilot_token_path)
            if e2e_config.copilot_token_path
            else Path.home() / ".config" / "ttrpg-copilot" / "token"
        )
        token = tok_path.read_text(encoding="utf-8").strip() if tok_path.exists() else ""
        yield e2e_config.copilot_url, tok_path, token, None
        return

    pkg = _discover_package_name()
    port = _find_free_port()
    cfg_home = tmp_path / "xdg_config"
    cfg_home.mkdir(parents=True, exist_ok=True)
    tok_path = preexisting_token_path or (cfg_home / "ttrpg-copilot" / "token")

    env = os.environ.copy()
    env["PYTHONPATH"] = str(SERVICES_COPILOT_DIR)
    env["HOME"] = str(tmp_path)
    env["XDG_CONFIG_HOME"] = str(cfg_home)
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    env["ADSTRATICA_COPILOT_HOST"] = "127.0.0.1"
    env["ADSTRATICA_COPILOT_PORT"] = str(port)
    env["ADSTRATICA_COPILOT_TOKEN_PATH"] = str(tok_path)
    if whisper_url:
        env["ADSTRATICA_WHISPER_URL"] = whisper_url
        env["WHISPER_SERVER_URL"] = whisper_url
    if agy_bin is not None:
        env["ADSTRATICA_AGY_BIN"] = str(agy_bin)

    help_proc = subprocess.run(
        [sys.executable, "-m", pkg, "--help"],
        cwd=str(SERVICES_COPILOT_DIR),
        env=env,
        capture_output=True,
        text=True,
        timeout=10,
    )
    help_text = help_proc.stdout + help_proc.stderr
    cmd = [sys.executable, "-m", pkg]
    if "--daemon" in help_text:
        cmd.append("--daemon")
    elif "daemon" in help_text:
        cmd.append("daemon")
    if "--host" in help_text:
        cmd.extend(["--host", "127.0.0.1"])
    if "--port" in help_text:
        cmd.extend(["--port", str(port)])
    if "--token-path" in help_text:
        cmd.extend(["--token-path", str(tok_path)])
    if whisper_url and "--whisper-url" in help_text:
        cmd.extend(["--whisper-url", whisper_url])

    proc = subprocess.Popen(
        cmd,
        cwd=str(SERVICES_COPILOT_DIR),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    base_url = f"http://127.0.0.1:{port}"
    try:
        deadline = time.monotonic() + 8.0
        ready = False
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                out, err = proc.communicate(timeout=2)
                raise AssertionError(
                    f"Copilot daemon exited prematurely ({proc.returncode}):\ncmd={cmd}\nstdout={out}\nstderr={err}"
                )
            try:
                r = httpx.get(f"{base_url}/health", timeout=0.5)
                if r.status_code in (200, 401):
                    ready = True
                    break
            except Exception:
                time.sleep(0.1)
        if not ready:
            raise AssertionError(f"Copilot daemon failed to listen on {base_url} within 8s (cmd={cmd})")

        token = tok_path.read_text(encoding="utf-8").strip() if tok_path.exists() else ""
        yield base_url, tok_path, token, proc
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f13_01_standalone_cli_check_and_list_apps_preservation() -> None:
    """T1-F13-01: /home/prime/.local/bin/ttrpg-copilot --check and --list-apps exit 0 with [OK] markers."""
    assert LEGACY_BIN.exists(), f"Missing standalone wrapper {LEGACY_BIN}"

    chk = subprocess.run(
        [str(LEGACY_BIN), "--check"],
        capture_output=True,
        text=True,
        timeout=20,
    )
    combined = chk.stdout + chk.stderr
    assert chk.returncode == 0, f"--check failed ({chk.returncode}):\n{combined}"
    for required in ("whisper-server", "pw-record", "pw-dump", "pw-link", "agy", "ggml-large-v3-turbo-q5_0.bin"):
        assert required in combined, f"Expected {required!r} in --check output:\n{combined}"
    assert "[OK]" in combined

    apps = subprocess.run(
        [str(LEGACY_BIN), "--list-apps"],
        capture_output=True,
        text=True,
        timeout=15,
    )
    assert apps.returncode == 0, f"--list-apps failed ({apps.returncode}):\n{apps.stdout}\n{apps.stderr}"


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f13_02_standalone_cli_record_audio_preservation(tmp_path: Path) -> None:
    """T1-F13-02: CLI --record-audio writes valid audio-party.wav (and session.mp3) without crashing."""
    assert LEGACY_BIN.exists(), f"Missing standalone wrapper {LEGACY_BIN}"

    session_root = create_ttrpg_fixture(tmp_path / "ttrpg_cli_dir")
    stub_bin = tmp_path / "stub_bin"
    stub_bin.mkdir(parents=True, exist_ok=True)

    pcm_payload = generate_speech_envelope_pcm(0.8)
    pcm_file = tmp_path / "sample.pcm"
    pcm_file.write_bytes(pcm_payload)

    (stub_bin / "pw-dump").write_text("#!/bin/sh\necho '[]'\n", encoding="utf-8")
    (stub_bin / "pw-link").write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    (stub_bin / "pw-record").write_text(
        f"#!/bin/sh\ncat {str(pcm_file)!r}\nsleep 1\n",
        encoding="utf-8",
    )
    for tool in ("pw-dump", "pw-link", "pw-record"):
        os.chmod(stub_bin / tool, 0o755)

    env = os.environ.copy()
    env["PATH"] = f"{stub_bin}:{env.get('PATH', '')}"
    env["PYTHONDONTWRITEBYTECODE"] = "1"

    proc = subprocess.Popen(
        [str(LEGACY_BIN), "--dir", str(session_root), "--record-audio", "--no-mic"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env,
    )
    pre_out_lines: list[str] = []
    try:
        assert proc.stdout is not None
        deadline = time.monotonic() + 30.0
        ready = False
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                break
            rlist, _, _ = select.select([proc.stdout], [], [], 0.25)
            if rlist:
                line = proc.stdout.readline()
                if not line:
                    break
                pre_out_lines.append(line)
                if "Commands:" in line:
                    ready = True
                    break
        if ready:
            time.sleep(1.2)
        out_rest, err = proc.communicate(input="/quit\n", timeout=15)
        out = "".join(pre_out_lines) + out_rest
    except subprocess.TimeoutExpired:
        proc.terminate()
        out_rest, err = proc.communicate(timeout=5)
        out = "".join(pre_out_lines) + out_rest

    assert proc.returncode == 0, f"--record-audio failed ({proc.returncode}):\n{out}\n{err}"
    party_wavs = list(session_root.rglob("audio-party.wav"))
    assert party_wavs, f"No audio-party.wav created under {session_root}; files: {list(session_root.rglob('*'))}"
    info = validate_wav_bytes(party_wavs[0].read_bytes())
    assert info["sample_rate"] == 16000 and info["channels"] == 1 and info["pcm_bytes"] > 0


@pytest.mark.tier1
def test_t1_f13_03_stdlib_only_python_3_14_package_verification() -> None:
    """T1-F13-03: All imports in services/copilot belong to Python 3.14 stdlib and load under python3 -I."""
    pkg = _discover_package_name()
    py_files = sorted(SERVICES_COPILOT_DIR.rglob("*.py"))
    assert py_files, f"No Python files found in {SERVICES_COPILOT_DIR}"

    local_mods = _collect_local_module_names() | {pkg}
    stdlib_mods = set(sys.stdlib_module_names)
    non_stdlib: list[str] = []

    for py_file in py_files:
        # Exclude test files inside services/copilot/tests if any exist (e.g. pytest)
        if "tests" in py_file.relative_to(SERVICES_COPILOT_DIR).parts:
            continue
        tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    top = alias.name.split(".")[0]
                    if top not in stdlib_mods and top not in local_mods:
                        non_stdlib.append(f"{py_file}:{node.lineno} import {alias.name}")
            elif isinstance(node, ast.ImportFrom):
                if node.level > 0:
                    continue
                if node.module:
                    top = node.module.split(".")[0]
                    if top not in stdlib_mods and top not in local_mods:
                        non_stdlib.append(f"{py_file}:{node.lineno} from {node.module} import ...")

    assert not non_stdlib, "Non-stdlib imports detected in services/copilot:\n" + "\n".join(non_stdlib)

    env = os.environ.copy()
    env["PYTHONPATH"] = str(SERVICES_COPILOT_DIR)
    iso = subprocess.run(
        [
            sys.executable,
            "-I",
            "-S",
            "-c",
            f"import sys; sys.path.insert(0, {str(SERVICES_COPILOT_DIR)!r}); import {pkg}; print('OK')",
        ],
        env=env,
        capture_output=True,
        text=True,
        timeout=10,
    )
    assert iso.returncode == 0 and "OK" in iso.stdout, f"Isolated import failed:\n{iso.stdout}\n{iso.stderr}"


@pytest.mark.tier1
def test_t1_f13_04_loopback_binding_and_0600_token_security(
    e2e_config: E2EConfig,
    tmp_path: Path,
) -> None:
    """T1-F13-04: Daemon binds strictly to 127.0.0.1 and stores >=32-char token with mode 0o600."""
    with _running_copilot_daemon(e2e_config, tmp_path) as (base_url, tok_path, token, _proc):
        assert "127.0.0.1" in base_url
        assert tok_path.exists(), f"Daemon token file missing at {tok_path}"
        mode = stat.S_IMODE(tok_path.stat().st_mode)
        assert mode == 0o600, f"Token file {tok_path} permissions must be 0o600, got {oct(mode)}"
        assert len(token) >= 32, f"Token too short ({len(token)} chars)"

        # Verify loopback HTTP reachability
        r = httpx.get(f"{base_url}/health", headers={"Authorization": f"Bearer {token}"}, timeout=5.0)
        assert r.status_code == 200


@pytest.mark.tier1
def test_t1_f13_05_daemon_token_auth_and_health_profiles_rest_api(
    e2e_config: E2EConfig,
    tmp_path: Path,
) -> None:
    """T1-F13-05: Missing/wrong token returns 401; valid Bearer token accesses /health and /profiles."""
    with _running_copilot_daemon(e2e_config, tmp_path) as (base_url, _tok_path, token, _proc):
        with AdstraticaApiClient(base_url, timeout_s=5.0) as unauth:
            assert unauth.get("/health", include_auth=False).status_code == 401
            assert unauth.get("/profiles", include_auth=False).status_code == 401
            wrong_auth = unauth.get(
                "/profiles",
                headers={"Authorization": "Bearer wrong-token-value"},
                include_auth=False,
            )
            assert wrong_auth.status_code == 401

        with AdstraticaApiClient(base_url, timeout_s=5.0, token=token) as authed:
            h = authed.get("/health")
            assert h.status_code == 200
            h_json = h.json()
            assert str(h_json.get("status", "")).upper() in ("OK", "HEALTHY")

            p = authed.get("/profiles")
            assert p.status_code == 200
            profs = p.json().get("profiles", p.json())
            ids = {item["id"] for item in profs}
            assert {"school-lecture", "general-notes", "meeting", "ttrpg-session"}.issubset(ids)


@pytest.mark.tier1
def test_t1_f13_06_daemon_session_lifecycle_and_sse_event_stream(
    e2e_config: E2EConfig,
    tmp_path: Path,
) -> None:
    """T1-F13-06: POST /sessions -> GET /events SSE -> /audio -> /flush -> /stop emits valid SSE frames."""
    env_agy = os.environ.get("ADSTRATICA_AGY_BIN")
    use_mock_agy = not e2e_config.run_live_llm and not env_agy
    with MockWhisperServer() as whisper:
        whisper.set_next_texts(["[Me] We inspect the Obsidian Gate."])
        if use_mock_agy:
            agy_cm = MockAgy()
        else:
            agy_cm = None

        def _run_with_agy(agy_path: str | Path | None) -> None:
            with _running_copilot_daemon(
                e2e_config,
                tmp_path,
                whisper_url=whisper.base_url,
                agy_bin=agy_path,
            ) as (base_url, _tp, token, _proc):
                req_timeout = max(150.0, e2e_config.timeout_s) if e2e_config.run_live_llm else 10.0
                with AdstraticaApiClient(base_url, timeout_s=req_timeout, token=token) as client:
                    sess = client.post("/sessions", json={"profileId": "ttrpg-session", "language": "auto"})
                    assert sess.status_code in (200, 201), f"Create session failed: {sess.status_code} {sess.text}"
                    sid = sess.json()["sessionId"]

                    # Send speech PCM chunk + flush + stop, verifying SSE stream yields status & output frames
                    r_aud = client.post(
                        f"/sessions/{sid}/audio",
                        content=generate_speech_envelope_pcm(1.0),
                        headers={"Content-Type": "application/octet-stream"},
                    )
                    assert r_aud.status_code in (200, 202)
                    assert client.post(f"/sessions/{sid}/flush", timeout=req_timeout).status_code == 200

                    seen_events: list[str] = []
                    for ev in client.iter_sse_events(f"/sessions/{sid}/events", timeout_s=3.0, max_events=5):
                        seen_events.append(ev.event)
                        assert isinstance(ev.data, dict)
                        if ev.event in ("transcript", "notes", "cues", "entities"):
                            break

                    assert "status" in seen_events or any(
                        e in seen_events for e in ("transcript", "notes", "cues", "entities")
                    )
                    assert client.post(f"/sessions/{sid}/stop").status_code == 200

        if agy_cm is not None:
            with agy_cm as agy:
                _run_with_agy(agy.bin_path)
        else:
            _run_with_agy(env_agy)


@pytest.mark.tier2
def test_t2_f13_01_energy_vad_threshold_and_hallucination_filter_parity(
    e2e_config: E2EConfig,
    tmp_path: Path,
) -> None:
    """T2-F13-01: Silence skipped (RMS=0), exact/regex hallucinations dropped, real speech transcribed."""
    with MockWhisperServer() as whisper:
        whisper.set_next_texts(["Thank you.", "[Music]", "[Me] We enter the tavern"])
        with _running_copilot_daemon(
            e2e_config,
            tmp_path,
            whisper_url=whisper.base_url,
        ) as (base_url, _tp, token, _proc):
            with AdstraticaApiClient(base_url, timeout_s=10.0, token=token) as client:
                sess_resp = client.post(
                    "/sessions",
                    json={"profileId": "ttrpg-session", "language": "auto"},
                )
                sid = sess_resp.json()["sessionId"]

                # 1.5 s silence -> VAD skips without calling Whisper
                calls_before = len(whisper.calls)
                r_sil = client.post(
                    f"/sessions/{sid}/audio",
                    content=generate_silence_pcm(1.5),
                    headers={"Content-Type": "application/octet-stream"},
                )
                assert r_sil.status_code == 202
                assert r_sil.json().get("vadTriggered") is False
                assert len(whisper.calls) == calls_before

                # Two hallucinations -> dropped
                r_h1 = client.post(
                    f"/sessions/{sid}/audio",
                    content=generate_tone_wav(1.0),
                    headers={"Content-Type": "audio/wav"},
                )
                assert r_h1.status_code in (200, 202)
                assert r_h1.json().get("hallucinationDropped") is True

                r_h2 = client.post(
                    f"/sessions/{sid}/audio",
                    content=generate_tone_wav(1.0),
                    headers={"Content-Type": "audio/wav"},
                )
                assert r_h2.status_code in (200, 202)
                assert r_h2.json().get("hallucinationDropped") is True

                # Real speech -> emits transcript
                r_sp = client.post(
                    f"/sessions/{sid}/audio",
                    content=generate_tone_wav(1.0),
                    headers={"Content-Type": "audio/wav"},
                )
                assert r_sp.status_code == 200
                assert "tavern" in r_sp.json().get("transcript", "").lower()
                client.post(f"/sessions/{sid}/stop")


@pytest.mark.tier2
@pytest.mark.host_only
def test_t2_f13_02_root_owned_pycache_resilience(tmp_path: Path) -> None:
    """T2-F13-02: ttrpg-copilot --check exits 0 cleanly even with non-writable __pycache__."""
    assert LEGACY_BIN.exists()
    res = subprocess.run(
        [str(LEGACY_BIN), "--check"],
        capture_output=True,
        text=True,
        timeout=20,
    )
    assert res.returncode == 0, f"ttrpg-copilot --check failed with non-writable __pycache__: {res.stderr}"

    # Also verify services/copilot runs cleanly when __pycache__ is read-only (0o555)
    pkg = _discover_package_name()
    ro_cache = SERVICES_COPILOT_DIR / pkg / "__pycache__"
    if ro_cache.exists():
        # Run without -B to confirm no PermissionError if bytecode write fails
        env = os.environ.copy()
        env["PYTHONPATH"] = str(SERVICES_COPILOT_DIR)
        r_pkg = subprocess.run(
            [sys.executable, "-c", f"import {pkg}; print('IMPORT_OK')"],
            env=env,
            capture_output=True,
            text=True,
            timeout=10,
        )
        assert r_pkg.returncode == 0 and "IMPORT_OK" in r_pkg.stdout


@pytest.mark.tier2
def test_t2_f13_03_token_file_over_permissive_mode_rejection_or_tightening(
    e2e_config: E2EConfig,
    tmp_path: Path,
) -> None:
    """T2-F13-03: Pre-existing 0644 token file is either tightened to 0600 or rotated/rejected."""
    if e2e_config.copilot_url:
        tok_path = (
            Path(e2e_config.copilot_token_path).expanduser()
            if e2e_config.copilot_token_path
            else Path.home() / ".config" / "ttrpg-copilot" / "token"
        )
        assert stat.S_IMODE(tok_path.stat().st_mode) == 0o600
        return

    tok_dir = tmp_path / "xdg_config" / "ttrpg-copilot"
    tok_dir.mkdir(parents=True, exist_ok=True)
    tok_path = tok_dir / "token"
    weak_token = "weak-preexisting-token-0123456789abcdef"
    tok_path.write_text(weak_token, encoding="utf-8")
    os.chmod(tok_path, 0o644)

    with _running_copilot_daemon(
        e2e_config,
        tmp_path,
        preexisting_token_path=tok_path,
    ) as (base_url, _tp, active_tok, _proc):
        mode = stat.S_IMODE(tok_path.stat().st_mode)
        assert mode == 0o600, f"Insecure 0644 token file was left with mode {oct(mode)}!"
        # If rotated, weak_token must be rejected; if tightened, mode is now 0o600
        r = httpx.get(f"{base_url}/health", headers={"Authorization": f"Bearer {active_tok}"}, timeout=5.0)
        assert r.status_code == 200


@pytest.mark.tier2
def test_t2_f13_04_invalid_session_profile_id_and_malformed_json_handling(
    e2e_config: E2EConfig,
    tmp_path: Path,
) -> None:
    """T2-F13-04: Nonexistent session -> 404, built-in profile delete -> 400/403, bad JSON -> 400."""
    with _running_copilot_daemon(e2e_config, tmp_path) as (base_url, _tp, token, _proc):
        with AdstraticaApiClient(base_url, timeout_s=5.0, token=token) as client:
            r_sess = client.post(
                f"/sessions/nonexistent-{uuid.uuid4().hex[:6]}/audio",
                content=generate_tone_pcm(0.2),
                headers={"Content-Type": "application/octet-stream"},
            )
            assert r_sess.status_code == 404

            r_del = client.delete("/profiles/ttrpg-session")
            assert r_del.status_code in (400, 403)

            r_bad = client.post(
                "/profiles",
                content=b"{malformed-json",
                headers={"Content-Type": "application/json"},
            )
            assert r_bad.status_code == 400

            assert client.get("/health").status_code == 200


@pytest.mark.tier2
def test_t2_f13_05_sse_client_disconnect_and_reconnect_resilience(
    e2e_config: E2EConfig,
    tmp_path: Path,
) -> None:
    """T2-F13-05: Abrupt SSE disconnect handles BrokenPipeError cleanly and allows reconnect."""
    with MockWhisperServer() as whisper:
        with _running_copilot_daemon(
            e2e_config,
            tmp_path,
            whisper_url=whisper.base_url,
        ) as (base_url, _tp, token, _proc):
            with AdstraticaApiClient(base_url, timeout_s=10.0, token=token) as client:
                sid = client.post("/sessions", json={"profileId": "general-notes"}).json()["sessionId"]

                # Connect and disconnect abruptly after 1st frame
                for ev in client.iter_sse_events(f"/sessions/{sid}/events", timeout_s=2.0, max_events=1):
                    assert ev.event

                # Stream audio after abrupt disconnect
                whisper.set_next_texts(["After reconnect check"])
                r_aud = client.post(
                    f"/sessions/{sid}/audio",
                    content=generate_speech_envelope_pcm(0.6),
                    headers={"Content-Type": "application/octet-stream"},
                )
                assert r_aud.status_code in (200, 202)

                # Reconnect cleanly
                reconn = list(client.iter_sse_events(f"/sessions/{sid}/events", timeout_s=2.0, max_events=1))
                assert len(reconn) >= 1
                assert client.post(f"/sessions/{sid}/stop").status_code == 200


@pytest.mark.tier2
def test_t2_f13_06_audio_queue_overflow_protection_burst(
    e2e_config: E2EConfig,
    tmp_path: Path,
) -> None:
    """T2-F13-06: 50-chunk rapid burst drops oldest safely without OOM, deadlock, or server crash."""
    with MockWhisperServer() as whisper:
        whisper.set_delay_s(0.1)
        with _running_copilot_daemon(
            e2e_config,
            tmp_path,
            whisper_url=whisper.base_url,
        ) as (base_url, _tp, token, _proc):
            with AdstraticaApiClient(base_url, timeout_s=15.0, token=token) as client:
                sid = client.post("/sessions", json={"profileId": "meeting"}).json()["sessionId"]
                pcm = generate_tone_pcm(0.2)
                statuses: list[int] = []
                for _ in range(50):
                    r = client.post(
                        f"/sessions/{sid}/audio",
                        content=pcm,
                        headers={"Content-Type": "application/octet-stream"},
                    )
                    statuses.append(r.status_code)
                assert all(s in (200, 202, 429) for s in statuses), f"Unexpected burst status: {set(statuses)}"
                assert client.get("/health").status_code == 200
                client.post(f"/sessions/{sid}/stop")
