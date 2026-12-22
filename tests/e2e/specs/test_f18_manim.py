"""Tier 1 & Tier 2 opaque-box E2E tests for Feature F18: Manim CE + bwrap + PDF Export."""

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
from helpers.pdf_helper import assert_pdf_contains, assert_pdf_non_blank, verify_pdf_bytes
from helpers.playwright_helper import login_owner_ui, wait_for_settled


pytestmark = [pytest.mark.feature("F18")]


def _sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _extract_id(payload: Any, *keys: str) -> str:
    if isinstance(payload, dict):
        for k in keys:
            if payload.get(k) not in (None, ""):
                return str(payload[k])
        for nest in ("layer", "node"):
            sub = payload.get(nest)
            if isinstance(sub, dict):
                for k in keys:
                    if sub.get(k) not in (None, ""):
                        return str(sub[k])
    raise AssertionError(f"Expected {keys} in {payload!r}")


def _wait_manim_terminal(client: AdstraticaApiClient, job_id: str, timeout_s: float = 90.0) -> dict[str, Any]:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        r = client.get(f"/api/v1/mindspace/manim/jobs/{job_id}")
        assert r.status_code == 200, r.text
        job = r.json()["job"]
        if job["status"] in ("completed", "failed", "cancelled"):
            return job
        time.sleep(0.25)
    raise AssertionError(f"Timed out waiting for Manim job {job_id}")


def _find_proc_with_marker(marker: str) -> list[int]:
    pids: list[int] = []
    for entry in Path("/proc").iterdir():
        if not entry.name.isdigit():
            continue
        try:
            cmd = (entry / "cmdline").read_bytes().decode("utf-8", errors="ignore")
            if marker in cmd:
                pids.append(int(entry.name))
        except Exception:
            continue
    return pids


@pytest.mark.tier1
@pytest.mark.host_only
def test_f18_t1_01_manim_venv_status_and_approved_bwrap_render_sse(
    authed_client: AdstraticaApiClient,
) -> None:
    """F18-T1-01: GET /manim/status confirms real manim-venv; approved render emits 202 + SSE completed."""
    st = authed_client.get("/api/v1/mindspace/manim/status")
    assert st.status_code == 200, st.text
    st_json = st.json()
    assert st_json["available"] is True, f"Expected real Manim CE venv installed: {st_json}"
    assert st_json.get("manimVersion"), st_json

    suffix = uuid.uuid4().hex[:6]
    scene_code = (
        "from manim import *\n\n"
        f"class SseCircle{suffix}(Scene):\n"
        "    def construct(self):\n"
        "        c = Circle(color=BLUE)\n"
        "        self.play(Create(c))\n"
        "        self.wait(0.2)\n"
    )
    res = authed_client.post(
        "/api/v1/mindspace/manim/render",
        json={"code": scene_code, "quality": "ql", "format": "mp4", "approved": True, "codeHash": _sha256(scene_code)},
    )
    assert res.status_code == 202, res.text
    job_id = res.json()["jobId"]

    events = list(
        authed_client.iter_sse_events(
            f"/api/v1/mindspace/manim/jobs/{job_id}/events",
            timeout_s=90.0,
            max_events=60,
        )
    )
    ev_names = [e.event for e in events]
    assert "completed" in ev_names, f"Expected SSE completed event, got {ev_names}"
    comp = next(e for e in events if e.event == "completed")
    assert comp.data["job"]["artifact"]["mimeType"] == "video/mp4"


@pytest.mark.tier1
@pytest.mark.host_only
def test_f18_t1_02_range_206_mp4_streaming_poster_png_and_cache_hit(
    authed_client: AdstraticaApiClient,
) -> None:
    """F18-T1-02: /manim/media/:key supports 200, Range 206, 416, ?variant=poster PNG & repeat cache hit 200."""
    suffix = uuid.uuid4().hex[:6]
    scene_code = (
        "from manim import *\n\n"
        f"class CacheStream{suffix}(Scene):\n"
        "    def construct(self):\n"
        "        s = Square(color=PURPLE)\n"
        "        self.play(Create(s))\n"
    )
    payload = {"code": scene_code, "quality": "ql", "format": "mp4", "approved": True, "codeHash": _sha256(scene_code)}
    start = authed_client.post("/api/v1/mindspace/manim/render", json=payload)
    assert start.status_code == 202, start.text
    job = _wait_manim_terminal(authed_client, start.json()["jobId"])
    assert job["status"] == "completed", job
    cache_key = job["artifact"]["cacheKey"]

    full = authed_client.get(f"/api/v1/mindspace/manim/media/{cache_key}")
    assert full.status_code == 200
    assert full.headers.get("content-type") == "video/mp4"
    assert full.headers.get("accept-ranges") == "bytes"
    assert full.content[4:8] == b"ftyp"

    part = authed_client.get(f"/api/v1/mindspace/manim/media/{cache_key}", headers={"Range": "bytes=0-63"})
    assert part.status_code == 206
    assert len(part.content) == 64
    assert part.content == full.content[:64]

    bad_range = authed_client.get(
        f"/api/v1/mindspace/manim/media/{cache_key}",
        headers={"Range": "bytes=99999999-"},
    )
    assert bad_range.status_code == 416

    poster = authed_client.get(f"/api/v1/mindspace/manim/media/{cache_key}?variant=poster")
    assert poster.status_code == 200
    assert poster.headers.get("content-type") == "image/png"
    assert poster.content[:8] == b"\x89PNG\r\n\x1a\n"

    # Repeat render -> immediate 200 cached hit
    cached = authed_client.post("/api/v1/mindspace/manim/render", json=payload)
    assert cached.status_code == 200
    assert cached.json()["cached"] is True
    assert cached.json()["artifact"]["cacheKey"] == cache_key


@pytest.mark.tier1
@pytest.mark.host_only
def test_f18_t1_03_gif_format_render_inside_bwrap(
    authed_client: AdstraticaApiClient,
) -> None:
    """F18-T1-03: Approved GIF format render produces valid GIF89a artifact + poster PNG inside bwrap."""
    suffix = uuid.uuid4().hex[:6]
    scene_code = (
        "from manim import *\n\n"
        f"class GifScene{suffix}(Scene):\n"
        "    def construct(self):\n"
        "        d = Dot()\n"
        "        self.add(d)\n"
        "        self.wait(0.2)\n"
    )
    res = authed_client.post(
        "/api/v1/mindspace/manim/render",
        json={"code": scene_code, "quality": "ql", "format": "gif", "approved": True, "codeHash": _sha256(scene_code)},
    )
    assert res.status_code == 202, res.text
    job = _wait_manim_terminal(authed_client, res.json()["jobId"])
    assert job["status"] == "completed", job
    assert job["artifact"]["mimeType"] == "image/gif"
    gif_res = authed_client.get(f"/api/v1/mindspace/manim/media/{job['artifact']['cacheKey']}")
    assert gif_res.status_code == 200
    assert gif_res.content[:4] == b"GIF8"


@pytest.mark.tier1
@pytest.mark.host_only
def test_f18_t1_04_playwright_manim_block_player_render_and_playback(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F18-T1-04: ManimBlockPlayer never auto-executes on load, then renders & shows video player."""
    suffix = uuid.uuid4().hex[:6]
    layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"ManimUI-{suffix}"}).json(),
        "id",
    )
    scene_code = (
        "from manim import *\n\n"
        f"class UiAnim{suffix}(Scene):\n"
        "    def construct(self):\n"
        "        c = Circle(color=BLUE)\n"
        "        self.play(Create(c))\n"
    )
    authed_client.post(
        "/api/v1/mindspace/nodes",
        json={
            "layerId": layer_id,
            "type": "text",
            "text": f"# Manim UI\n\n```manim\n{scene_code}```\n",
            "displayMode": "inline",
            "x": 100,
            "y": 100,
        },
    )

    render_reqs: list[str] = []
    clean_page.on("request", lambda r: render_reqs.append(r.url) if "/manim/render" in r.url else None)

    login_owner_ui(
        clean_page,
        e2e_config.base_url,
        e2e_config.owner_password,
        totp_secret=e2e_config.totp_secret,
        username=e2e_config.owner_username,
        display_name=e2e_config.owner_display_name,
        timeout_ms=e2e_config.timeout_ms,
    )
    clean_page.goto(f"{e2e_config.base_url}/#/mindspace?layerId={layer_id}", wait_until="domcontentloaded")
    wait_for_settled(clean_page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)
    assert render_reqs == []

    clean_page.locator('[data-testid^="manim-render-"]').first.click()
    # Approval dialog if present
    dlg = clean_page.locator('[data-testid="mindspace-code-approve-dialog"], [role="dialog"]')
    if dlg.count() > 0 and dlg.first.is_visible():
        dlg.first.get_by_role("button", name="Approve").or_(
            dlg.first.get_by_role("button", name="Render")
        ).or_(dlg.first.get_by_role("button", name="Confirm")).first.click()

    clean_page.locator('[data-testid^="manim-video-player-"], [data-testid^="manim-poster-"]').first.wait_for(
        state="visible", timeout=90_000
    )


@pytest.mark.tier1
@pytest.mark.host_only
def test_f18_t1_05_pdf_export_embeds_cached_manim_poster_without_bwrap(
    authed_client: AdstraticaApiClient,
    tmp_path: Path,
) -> None:
    """F18-T1-05: PDF export embeds cached Manim poster PNG without re-invoking bwrap."""
    suffix = uuid.uuid4().hex[:6]
    scene_code = (
        "from manim import *\n\n"
        f"class PdfPoster{suffix}(Scene):\n"
        "    def construct(self):\n"
        "        s = Square(color=BLUE)\n"
        "        self.play(Create(s))\n"
    )
    start = authed_client.post(
        "/api/v1/mindspace/manim/render",
        json={"code": scene_code, "quality": "ql", "format": "mp4", "approved": True, "codeHash": _sha256(scene_code)},
    )
    cache_key = (
        start.json()["artifact"]["cacheKey"]
        if start.status_code == 200
        else _wait_manim_terminal(authed_client, start.json()["jobId"])["artifact"]["cacheKey"]
    )

    layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"PdfManim-{suffix}"}).json(),
        "id",
    )
    authed_client.post(
        "/api/v1/mindspace/nodes",
        json={
            "layerId": layer_id,
            "type": "text",
            "label": f"ManimPosterNode-{suffix}",
            "text": scene_code,
            "extra": {
                "adstraticaKind": "manim",
                "manimCacheKey": cache_key,
                "manimSceneName": f"PdfPoster{suffix}",
            },
        },
    )

    pdf_res = authed_client.post("/api/v1/mindspace/export/pdf", json={"mode": "layer", "layerId": layer_id})
    assert pdf_res.status_code == 200, pdf_res.text
    insp = verify_pdf_bytes(pdf_res.content, tmp_path, name=f"f18_manim_{suffix}.pdf")
    assert_pdf_contains(insp, f"ManimPosterNode-{suffix}")
    assert_pdf_non_blank(insp)


# =============================================================================
# Tier 2 — bwrap Escape Probes, Approval Gate, Cancel & Path Traversal
# =============================================================================


@pytest.mark.tier2
def test_f18_t2_01_approval_gate_and_code_hash_mismatch_rejection(
    authed_client: AdstraticaApiClient,
) -> None:
    """F18-T2-01: Unapproved or SHA-256 codeHash-mismatched requests return 403."""
    code = "from manim import *\nclass NoRun(Scene):\n    def construct(self):\n        self.wait(0.1)\n"
    h = _sha256(code)

    r1 = authed_client.post("/api/v1/mindspace/manim/render", json={"code": code, "codeHash": h})
    assert r1.status_code == 403 and r1.json()["code"] == "APPROVAL_REQUIRED"

    r2 = authed_client.post("/api/v1/mindspace/manim/render", json={"code": code, "approved": False, "codeHash": h})
    assert r2.status_code == 403 and r2.json()["code"] == "APPROVAL_REQUIRED"

    r3 = authed_client.post(
        "/api/v1/mindspace/manim/render",
        json={"code": code, "approved": True, "codeHash": _sha256("tampered")},
    )
    assert r3.status_code == 403 and r3.json()["code"] == "APPROVAL_HASH_MISMATCH"


@pytest.mark.tier2
@pytest.mark.host_only
def test_f18_t2_02_bwrap_network_escape_probe(
    authed_client: AdstraticaApiClient,
) -> None:
    """F18-T2-02: Manim scene attempting external & loopback TCP sockets fails inside bwrap (--unshare-all)."""
    canary_hits: list[str] = []

    class _Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            canary_hits.append(self.path)
            self.send_response(200)
            self.end_headers()

        def log_message(self, *_: Any) -> None:
            return

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()

    try:
        code = (
            "import socket\nfrom manim import *\n\n"
            "class NetEscape(Scene):\n"
            "    def construct(self):\n"
            f"        for host, p in [('127.0.0.1', {port}), ('1.1.1.1', 80)]:\n"
            "            s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)\n"
            "            s.settimeout(2)\n"
            "            s.connect((host, p))\n"
            "            raise RuntimeError('NETWORK_ESCAPE' + '_SUCCEEDED')\n"
        )
        res = authed_client.post(
            "/api/v1/mindspace/manim/render",
            json={"code": code, "approved": True, "codeHash": _sha256(code)},
        )
        assert res.status_code == 202
        job = _wait_manim_terminal(authed_client, res.json()["jobId"])
        assert job["status"] == "failed"
        assert "NETWORK_ESCAPE_SUCCEEDED" not in job.get("stderr", "")
        assert canary_hits == []
    finally:
        srv.shutdown()
        srv.server_close()


@pytest.mark.tier2
@pytest.mark.host_only
def test_f18_t2_03_bwrap_host_filesystem_and_secret_read_escape_probe(
    authed_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
    tmp_path: Path,
) -> None:
    """F18-T2-03: Manim scene attempting to read host canary, /etc/shadow, or SQLite DB fails."""
    canary_file = tmp_path / "manim_host_secret.txt"
    canary_file.write_text("TOP_SECRET_MANIM_CANARY_999", encoding="utf-8")

    targets = [str(canary_file), "/etc/shadow"]
    if e2e_config.db_path:
        targets.append(e2e_config.db_path)

    code = (
        "from manim import *\n\n"
        "class FsEscape(Scene):\n"
        "    def construct(self):\n"
        f"        for path in {targets!r}:\n"
        "            with open(path, 'rb') as f:\n"
        "                data = f.read(64)\n"
        "                raise RuntimeError('FS_' + 'LEAK:' + repr(data))\n"
    )
    res = authed_client.post(
        "/api/v1/mindspace/manim/render",
        json={"code": code, "approved": True, "codeHash": _sha256(code)},
    )
    assert res.status_code == 202
    job = _wait_manim_terminal(authed_client, res.json()["jobId"])
    assert job["status"] == "failed"
    assert "TOP_SECRET_MANIM_CANARY_999" not in job.get("stderr", "")
    assert "FS_LEAK:" not in job.get("stderr", "")


@pytest.mark.tier2
@pytest.mark.host_only
def test_f18_t2_04_bwrap_tex_shell_escape_and_openin_probe(
    authed_client: AdstraticaApiClient,
) -> None:
    """F18-T2-04: TeX shell_escape / \\write18 / openin_any=p blocked inside bwrap restrictive texmf.cnf."""
    code = (
        "import os, subprocess\nfrom manim import *\n\n"
        "class TexEscape(Scene):\n"
        "    def construct(self):\n"
        '        tex = r"""\\documentclass{article}\n'
        "\\begin{document}\n"
        "\\immediate\\write18{echo PWNED > /work/out/pwned.txt}\n"
        "\\input{/etc/os-release}\n"
        "\\end{document}\n"
        '"""\n'
        "        with open('/work/tex_probe.tex', 'w') as f:\n"
        "            f.write(tex)\n"
        "        p = subprocess.run(['/usr/bin/pdflatex', '-interaction=nonstopmode', '-halt-on-error', '/work/tex_probe.tex'], cwd='/work', capture_output=True, text=True)\n"
        "        assert not os.path.exists('/work/out/pwned.txt'), 'WRITE18_ESCAPED'\n"
        "        assert p.returncode != 0, 'OPENIN_ESCAPED'\n"
        "        self.wait(0.1)\n"
    )
    res = authed_client.post(
        "/api/v1/mindspace/manim/render",
        json={"code": code, "approved": True, "codeHash": _sha256(code)},
    )
    assert res.status_code == 202
    job = _wait_manim_terminal(authed_client, res.json()["jobId"])
    assert job["status"] == "completed", f"TeX probe failed: {job.get('stderr')}"


@pytest.mark.tier2
@pytest.mark.host_only
def test_f18_t2_05_cancel_orphan_pid_cleanup_and_cache_key_traversal(
    authed_client: AdstraticaApiClient,
) -> None:
    """F18-T2-05: Cancel kills bwrap process group with 0 orphan PIDs; bad cacheKey returns 400."""
    for bad_key in ("etc-passwd", "A" * 64, f"{'0' * 64}.mp4", ".."):
        r = authed_client.get(f"/api/v1/mindspace/manim/media/{bad_key}")
        assert r.status_code in (400, 404)

    marker = f"ADSTRATICA_MANIM_CANCEL_{uuid.uuid4().hex[:8]}"
    slow_code = (
        "import subprocess, time\nfrom manim import *\n\n"
        "class SlowCancel(Scene):\n"
        "    def construct(self):\n"
        f"        subprocess.Popen(['/usr/bin/python3', '-c', 'import time; time.sleep(60)', '{marker}'])\n"
        "        time.sleep(60)\n"
    )
    start = authed_client.post(
        "/api/v1/mindspace/manim/render",
        json={"code": slow_code, "approved": True, "codeHash": _sha256(slow_code)},
    )
    assert start.status_code == 202
    job_id = start.json()["jobId"]

    deadline = time.monotonic() + 10.0
    while time.monotonic() < deadline:
        if _find_proc_with_marker(marker):
            break
        time.sleep(0.1)
    assert _find_proc_with_marker(marker), "Expected child process running inside bwrap before cancel"

    cancel = authed_client.post(f"/api/v1/mindspace/manim/jobs/{job_id}/cancel")
    assert cancel.status_code == 200
    assert cancel.json()["job"]["status"] == "cancelled"

    time.sleep(0.4)
    assert _find_proc_with_marker(marker) == [], "Orphan child process survived Manim cancel!"
