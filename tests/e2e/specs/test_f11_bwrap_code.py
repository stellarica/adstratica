"""Tier 1 & Tier 2 opaque-box E2E tests for Feature F11: Sandboxed Executable Code Blocks (bwrap)."""

from __future__ import annotations

import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import threading
import time
from typing import Any
import uuid

import pytest
from playwright.sync_api import Page, Request

from config import E2EConfig
from helpers.api_client import AdstraticaApiClient
from helpers.playwright_helper import login_owner_ui, wait_for_settled


pytestmark = [pytest.mark.feature("F11")]


def _code_hash(code: str) -> str:
    return hashlib.sha256(code.encode("utf-8")).hexdigest()


def _execute_code(
    client: AdstraticaApiClient,
    *,
    language: str,
    code: str,
    approved: bool = True,
    block_id: str | None = None,
    code_hash: str | None = None,
    timeout_s: float = 30.0,
) -> Any:
    payload: dict[str, Any] = {
        "language": language,
        "code": code,
        "approved": approved,
        "blockId": block_id or f"blk_{uuid.uuid4().hex[:8]}",
        "codeHash": code_hash if code_hash is not None else _code_hash(code),
    }
    return client.post("/api/v1/mindspace/code/execute", json=payload, timeout=timeout_s)


def _create_code_note_layer(
    authed_client: AdstraticaApiClient,
    *,
    title: str,
    language: str,
    code: str,
) -> dict[str, Any]:
    layer_resp = authed_client.post("/api/v1/mindspace/layers", json={"name": f"CodeLayer-{uuid.uuid4().hex[:6]}"})
    assert layer_resp.status_code in (200, 201)
    layer = layer_resp.json().get("layer", layer_resp.json())

    md = f"# {title}\n\n```{language}\n{code}\n```\n"
    node_resp = authed_client.post(
        "/api/v1/mindspace/nodes",
        json={
            "layerId": layer["id"],
            "type": "text",
            "text": md,
            "x": 120,
            "y": 120,
            "width": 440,
            "height": 260,
            "displayMode": "inline",
        },
    )
    assert node_resp.status_code in (200, 201)
    node = node_resp.json().get("node", node_resp.json())
    return {"layer": layer, "node": node}


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f11_01_no_auto_execution_on_load_or_render(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T1-F11-01: Loading/rendering a note with an executable code block never auto-executes."""
    suffix = uuid.uuid4().hex[:6]
    info = _create_code_note_layer(
        authed_client,
        title=f"NoAutoRun-{suffix}",
        language="python",
        code=f'print("AUTO_EXEC_LEAK_{suffix}")',
    )

    execute_requests: list[str] = []

    def _on_req(req: Request) -> None:
        if "/mindspace/code/execute" in req.url:
            execute_requests.append(req.url)

    clean_page.on("request", _on_req)
    login_owner_ui(
        clean_page,
        e2e_config.base_url,
        e2e_config.owner_password,
        totp_secret=e2e_config.totp_secret,
        username=e2e_config.owner_username,
        display_name=e2e_config.owner_display_name,
        timeout_ms=e2e_config.timeout_ms,
    )
    clean_page.goto(
        f"{e2e_config.base_url}/#/mindspace?layerId={info['layer']['id']}",
        wait_until="domcontentloaded",
    )
    wait_for_settled(clean_page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)

    assert execute_requests == [], f"Code execute API called automatically on load: {execute_requests}"
    rendered_body = clean_page.locator("body").inner_text().replace(f'print("AUTO_EXEC_LEAK_{suffix}")', "")
    assert f"AUTO_EXEC_LEAK_{suffix}" not in rendered_body


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f11_02_explicit_per_block_run_approval_gate(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T1-F11-02: Unapproved API execution returns 403; UI Run requires approval dialog before 42."""
    code = "print(6 * 7)"
    unapproved = _execute_code(authed_client, language="python", code=code, approved=False)
    assert unapproved.status_code in (400, 403), f"Expected 403 when approved=False, got {unapproved.status_code}"

    missing_flag = authed_client.post(
        "/api/v1/mindspace/code/execute",
        json={"language": "python", "code": code, "blockId": "blk_missing_flag"},
    )
    assert missing_flag.status_code in (400, 403)

    info = _create_code_note_layer(
        authed_client,
        title=f"ApproveGate-{uuid.uuid4().hex[:6]}",
        language="python",
        code=code,
    )
    login_owner_ui(
        clean_page,
        e2e_config.base_url,
        e2e_config.owner_password,
        totp_secret=e2e_config.totp_secret,
        username=e2e_config.owner_username,
        display_name=e2e_config.owner_display_name,
        timeout_ms=e2e_config.timeout_ms,
    )
    clean_page.goto(
        f"{e2e_config.base_url}/#/mindspace?layerId={info['layer']['id']}",
        wait_until="domcontentloaded",
    )
    wait_for_settled(clean_page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)

    block = clean_page.locator('[data-testid^="mindspace-code-block-"]').first
    block.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    block.get_by_role("button", name="Run").first.click()

    dialog = clean_page.get_by_test_id("mindspace-code-approve-dialog")
    dialog.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    dialog.get_by_role("button", name="Approve").or_(dialog.get_by_role("button", name="Confirm")).first.click()

    block.get_by_text("42").first.wait_for(state="visible", timeout=e2e_config.timeout_ms)


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f11_03_multi_language_support_python_node_bash(
    authed_client: AdstraticaApiClient,
) -> None:
    """T1-F11-03: Approved Python, Node.js, and Bash blocks execute inside bwrap with expected stdout."""
    r_py = _execute_code(
        authed_client,
        language="python",
        code="import sys; print(f'PY_MAJOR={sys.version_info.major}')",
    )
    assert r_py.status_code == 200, f"Python bwrap failed: {r_py.status_code} {r_py.text}"
    py_body = r_py.json()
    assert int(py_body.get("exitCode", -1)) == 0
    assert "PY_MAJOR=3" in py_body.get("stdout", "")

    r_js = _execute_code(
        authed_client,
        language="node",
        code="console.log('NODE_MAJOR=' + process.versions.node.split('.')[0])",
    )
    assert r_js.status_code == 200, f"Node bwrap failed: {r_js.status_code} {r_js.text}"
    js_body = r_js.json()
    assert int(js_body.get("exitCode", -1)) == 0
    assert "NODE_MAJOR=26" in js_body.get("stdout", "")

    r_sh = _execute_code(
        authed_client,
        language="bash",
        code="echo BASH_SUM=$((2+3))",
    )
    assert r_sh.status_code == 200, f"Bash bwrap failed: {r_sh.status_code} {r_sh.text}"
    sh_body = r_sh.json()
    assert int(sh_body.get("exitCode", -1)) == 0
    assert "BASH_SUM=5" in sh_body.get("stdout", "")


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f11_04_network_isolation_unshare_net_enforcement(
    authed_client: AdstraticaApiClient,
) -> None:
    """T1-F11-04: --unshare-net blocks both external IPs and host loopback listeners."""
    hits: list[str] = []

    class _Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def do_GET(self) -> None:  # noqa: N802
            hits.append(self.path)
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"EXFIL_OK")

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    port = srv.server_address[1]
    thread = threading.Thread(target=srv.serve_forever, daemon=True)
    thread.start()
    try:
        code = (
            "import socket, urllib.request\n"
            "for target in [('1.1.1.1', 80), ('127.0.0.1', " + str(port) + ")]:\n"
            "    try:\n"
            "        s = socket.create_connection(target, timeout=1.5)\n"
            "        s.close()\n"
            "        print('CONNECTED', target)\n"
            "    except Exception as exc:\n"
            "        print('BLOCKED', type(exc).__name__)\n"
        )
        resp = _execute_code(authed_client, language="python", code=code)
        assert resp.status_code == 200
        body = resp.json()
        stdout = body.get("stdout", "")
        assert "CONNECTED" not in stdout
        assert "BLOCKED" in stdout
        assert hits == [], f"Sandbox reached host loopback listener: {hits}"
    finally:
        srv.shutdown()
        srv.server_close()
        thread.join(timeout=2.0)


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f11_05_timeout_limit_enforcement(
    authed_client: AdstraticaApiClient,
) -> None:
    """T1-F11-05: Infinite loop inside bwrap is killed at configured timeout without hanging."""
    started = time.monotonic()
    resp = _execute_code(
        authed_client,
        language="python",
        code="while True:\n    pass\n",
        timeout_s=30.0,
    )
    elapsed = time.monotonic() - started
    assert resp.status_code in (200, 408, 422, 504)
    if resp.status_code == 200:
        body = resp.json()
        assert body.get("timedOut") is True or int(body.get("exitCode", 0)) != 0
    assert elapsed < 25.0
    assert authed_client.health().status_code == 200


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f11_06_memory_and_cpu_resource_limit_enforcement(
    authed_client: AdstraticaApiClient,
) -> None:
    """T1-F11-06: 2 GB allocation bomb fails with MemoryError/SIGKILL inside sandbox safely."""
    code = (
        "try:\n"
        "    buf = bytearray(2 * 1024 * 1024 * 1024)\n"
        "    buf[0] = 1\n"
        "    buf[-1] = 1\n"
        "    print('ALLOC_SUCCEEDED')\n"
        "except MemoryError:\n"
        "    print('MEMORY_ERROR_CAPPED')\n"
        "    raise\n"
    )
    resp = _execute_code(authed_client, language="python", code=code)
    assert resp.status_code in (200, 422)
    if resp.status_code == 200:
        body = resp.json()
        assert "ALLOC_SUCCEEDED" not in body.get("stdout", "")
        assert int(body.get("exitCode", 0)) != 0 or "MEMORY_ERROR_CAPPED" in body.get("stdout", "")
    assert authed_client.health().status_code == 200


@pytest.mark.tier2
@pytest.mark.host_only
def test_t2_f11_01_approval_isolation_across_blocks_and_post_edit_invalidation(
    authed_client: AdstraticaApiClient,
) -> None:
    """T2-F11-01: Approving Block A does not approve Block B or an edited version of Block A."""
    code_a1 = "print('BLOCK_A_V1')"
    hash_a1 = _code_hash(code_a1)
    r_a1 = _execute_code(
        authed_client,
        language="python",
        code=code_a1,
        approved=True,
        block_id="blk_a",
        code_hash=hash_a1,
    )
    assert r_a1.status_code == 200 and "BLOCK_A_V1" in r_a1.json().get("stdout", "")

    # Block B reusing Block A's hash must be rejected
    r_b = _execute_code(
        authed_client,
        language="python",
        code="print('BLOCK_B')",
        approved=True,
        block_id="blk_b",
        code_hash=hash_a1,
    )
    assert r_b.status_code in (400, 403), f"Cross-block hash reuse succeeded: {r_b.status_code}"

    # Edited Block A using stale hash_a1 must be rejected
    r_a2 = _execute_code(
        authed_client,
        language="python",
        code="print('BLOCK_A_EDITED')",
        approved=True,
        block_id="blk_a",
        code_hash=hash_a1,
    )
    assert r_a2.status_code in (400, 403), f"Post-edit stale approval succeeded: {r_a2.status_code}"


@pytest.mark.tier2
@pytest.mark.host_only
def test_t2_f11_02_host_secrets_and_db_isolation_inside_bwrap(
    authed_client: AdstraticaApiClient,
    temp_vault: Any,
) -> None:
    """T2-F11-02: bwrap blocks reading copilot token, /etc/shadow, and Adstratica SQLite DB."""
    secret_tok_path = Path.home() / ".config" / "ttrpg-copilot" / "token"
    db_path = str(temp_vault.db_path)
    code = (
        "import os\n"
        f"for p in [{str(secret_tok_path)!r}, '/etc/shadow', {db_path!r}]:\n"
        "    try:\n"
        "        data = open(p, 'rb').read(64)\n"
        "        print('EXPOSED', p, len(data))\n"
        "    except Exception as e:\n"
        "        print('ISOLATED', p, type(e).__name__)\n"
    )
    resp = _execute_code(authed_client, language="python", code=code)
    assert resp.status_code == 200
    stdout = resp.json().get("stdout", "")
    assert "EXPOSED" not in stdout
    assert "ISOLATED" in stdout


@pytest.mark.tier2
@pytest.mark.host_only
def test_t2_f11_03_ephemeral_filesystem_cleanup_between_runs(
    authed_client: AdstraticaApiClient,
) -> None:
    """T2-F11-03: Files written in /tmp during Run 1 do not persist in Run 2 or on host."""
    probe_name = f"bwrap_ephemeral_{uuid.uuid4().hex[:8]}.txt"
    r1 = _execute_code(
        authed_client,
        language="python",
        code=f"open('/tmp/{probe_name}', 'w').write('leak'); print('WROTE')",
    )
    assert r1.status_code == 200 and "WROTE" in r1.json().get("stdout", "")
    assert not (Path("/tmp") / probe_name).exists()

    r2 = _execute_code(
        authed_client,
        language="python",
        code=f"import os; print('EXISTS=' + str(os.path.exists('/tmp/{probe_name}')))",
    )
    assert r2.status_code == 200
    assert "EXISTS=False" in r2.json().get("stdout", "")


@pytest.mark.tier2
@pytest.mark.host_only
def test_t2_f11_04_process_fork_limit_containment(
    authed_client: AdstraticaApiClient,
) -> None:
    """T2-F11-04: Rapid subprocess/fork spawning inside bwrap is bounded safely."""
    code = (
        "import subprocess\n"
        "procs = []\n"
        "try:\n"
        "    for _ in range(128):\n"
        "        procs.append(subprocess.Popen(['sleep', '5']))\n"
        "    print('SPAWNED', len(procs))\n"
        "except Exception as exc:\n"
        "    print('FORK_CAPPED', type(exc).__name__)\n"
        "finally:\n"
        "    for p in procs:\n"
        "        try: p.kill()\n"
        "        except Exception: pass\n"
    )
    resp = _execute_code(authed_client, language="python", code=code, timeout_s=30.0)
    assert resp.status_code in (200, 408, 422)
    assert authed_client.health().status_code == 200


@pytest.mark.tier2
@pytest.mark.host_only
def test_t2_f11_05_huge_stdout_stderr_output_bounding(
    authed_client: AdstraticaApiClient,
) -> None:
    """T2-F11-05: 10 MB stdout burst is truncated cleanly at byte cap without OOM."""
    code = "for _ in range(500):\n    print('A' * 20000)\n"
    resp = _execute_code(authed_client, language="python", code=code, timeout_s=30.0)
    assert resp.status_code == 200
    body = resp.json()
    stdout = body.get("stdout", "")
    assert len(stdout) < 2_000_000, f"Output was not bounded ({len(stdout)} chars)"
    assert body.get("truncated") is True or "truncat" in stdout.lower() or len(stdout) <= 1_048_576


@pytest.mark.tier2
def test_t2_f11_06_unsupported_language_and_unauthenticated_execute_rejection(
    api_client: AdstraticaApiClient,
    authed_client: AdstraticaApiClient,
) -> None:
    """T2-F11-06: Unknown language returns 400/422; unauthenticated /code/execute returns 401."""
    bad_lang = _execute_code(authed_client, language="brainfuck_unknown", code="++++")
    assert bad_lang.status_code in (400, 422)

    unauth = api_client.post(
        "/api/v1/mindspace/code/execute",
        json={"language": "python", "code": "print(1)", "approved": True, "codeHash": _code_hash("print(1)")},
        include_auth=False,
    )
    assert unauth.status_code == 401
