"""Tier 1 & Tier 2 opaque-box E2E tests for Feature F10: Full Markdown & LaTeX (KaTeX + TeX Live)."""

from __future__ import annotations

import base64
import hashlib
from pathlib import Path
import time
from typing import Any
import uuid

import httpx
import pytest
from playwright.sync_api import Page

from config import E2EConfig
from helpers.api_client import AdstraticaApiClient
from helpers.playwright_helper import PageErrorTracker, login_owner_ui, wait_for_settled


pytestmark = [pytest.mark.feature("F10")]


def _extract_compiled_bytes(resp: httpx.Response) -> bytes:
    ct = (resp.headers.get("content-type") or "").lower()
    if "application/json" in ct:
        body = resp.json()
        if isinstance(body.get("svg"), str):
            return body["svg"].encode("utf-8")
        raw_b64 = (
            body.get("dataBase64")
            or body.get("pdfBase64")
            or body.get("pngBase64")
            or body.get("artifactBase64")
            or ""
        )
        if raw_b64:
            return base64.b64decode(raw_b64)
        if isinstance(body.get("data"), str):
            return body["data"].encode("utf-8")
    return resp.content


def _assert_valid_tex_artifact(raw: bytes) -> None:
    assert len(raw) > 20, f"TeX Live artifact unexpectedly tiny ({len(raw)} bytes)"
    head = raw.lstrip()[:200]
    assert (
        b"<svg" in head
        or raw.startswith(b"%PDF-")
        or raw.startswith(b"\x89PNG\r\n\x1a\n")
    ), f"Unexpected TeX artifact header: {raw[:40]!r}"


def _write_vault_note(client: AdstraticaApiClient, rel_path: str, content: str) -> None:
    clean_path = rel_path.lstrip("/")
    resp = client.put(
        f"/api/v1/vault/notes/{clean_path}",
        json={"rawMarkdown": content},
    )
    if resp.status_code in (404, 405):
        resp = client.post(
            "/api/v1/vault/notes",
            json={"path": clean_path, "content": content},
        )
    assert resp.status_code in (200, 201), f"Create note failed: {resp.status_code} {resp.text}"


def _open_note_in_mindspace(
    authed_client: AdstraticaApiClient,
    page: Page,
    e2e_config: E2EConfig,
    *,
    title: str,
    content: str,
) -> dict[str, Any]:
    layer_resp = authed_client.post("/api/v1/mindspace/layers", json={"name": f"MdLayer-{uuid.uuid4().hex[:6]}"})
    assert layer_resp.status_code in (200, 201)
    layer = layer_resp.json().get("layer", layer_resp.json())

    file_path = f"notes/{title}.md"
    _write_vault_note(authed_client, file_path, content)

    node_resp = authed_client.post(
        "/api/v1/mindspace/nodes",
        json={
            "layerId": layer["id"],
            "type": "file",
            "file": file_path,
            "text": content,
            "x": 100,
            "y": 100,
            "width": 460,
            "height": 340,
            "displayMode": "inline",
        },
    )
    assert node_resp.status_code in (200, 201)
    node = node_resp.json().get("node", node_resp.json())

    login_owner_ui(
        page,
        e2e_config.base_url,
        e2e_config.owner_password,
        totp_secret=e2e_config.totp_secret,
        username=e2e_config.owner_username,
        display_name=e2e_config.owner_display_name,
        timeout_ms=e2e_config.timeout_ms,
    )
    page.goto(f"{e2e_config.base_url}/#/mindspace?layerId={layer['id']}", wait_until="domcontentloaded")
    wait_for_settled(page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)
    return {"layer": layer, "node": node, "path": file_path}


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f10_01_full_markdown_rendering_and_wikilinks(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T1-F10-01: Render GFM tables, checkboxes, blockquotes, fenced code, and clickable [[Wikilinks]]."""
    suffix = uuid.uuid4().hex[:6]
    target_name = f"TargetNote-{suffix}"
    target_body = f"# {target_name}\n\nArrived at target note {suffix}."
    _write_vault_note(authed_client, f"notes/{target_name}.md", target_body)

    md_content = (
        f"# Markdown Showcase {suffix}\n\n"
        "> Quoted insight line\n\n"
        "- [x] Completed task\n"
        "- [ ] Pending task\n\n"
        "| ColA | ColB |\n|---|---|\n| Cell1 | Cell2 |\n\n"
        "```text\nfenced sample\n```\n\n"
        f"Link to [[{target_name}]].\n"
    )
    info = _open_note_in_mindspace(
        authed_client,
        clean_page,
        e2e_config,
        title=f"Showcase-{suffix}",
        content=md_content,
    )
    card = clean_page.get_by_test_id(f"mindspace-node-{info['node']['id']}")
    card.wait_for(state="visible", timeout=e2e_config.timeout_ms)

    assert card.locator("table").count() >= 1
    assert card.locator('input[type="checkbox"]').count() >= 2
    assert card.locator("blockquote").count() >= 1
    assert card.locator("pre code").count() >= 1

    wikilink = card.get_by_text(target_name).first
    wikilink.click()
    clean_page.get_by_text(f"Arrived at target note {suffix}.").first.wait_for(
        state="visible",
        timeout=e2e_config.timeout_ms,
    )


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f10_02_katex_inline_and_block_math_rendering(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T1-F10-02: Inline $...$ and block $$...$$ render .katex/.katex-display with zero .katex-error."""
    suffix = uuid.uuid4().hex[:6]
    content = (
        f"# KaTeX Physics {suffix}\n\n"
        "Energy relation $E = mc^2$ in inline form.\n\n"
        "$$\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}$$\n"
    )
    info = _open_note_in_mindspace(
        authed_client,
        clean_page,
        e2e_config,
        title=f"KaTeX-{suffix}",
        content=content,
    )
    card = clean_page.get_by_test_id(f"mindspace-node-{info['node']['id']}")
    card.locator(".katex").first.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    card.locator(".katex-display").first.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    assert card.locator(".katex-error").count() == 0


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f10_03_backend_texlive_compilation_with_usepackage(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T1-F10-03: Backend TeX Live compilation supports \\usepackage{amsmath,amssymb} and renders in UI."""
    resp = authed_client.post(
        "/api/v1/mindspace/latex/compile",
        json={
            "engine": "pdflatex",
            "preamble": "\\usepackage{amsmath,amssymb}",
            "body": "\\begin{aligned} a^2 + b^2 &= c^2 \\\\ \\sum_{k=1}^{n} k &= \\frac{n(n+1)}{2} \\end{aligned}",
        },
    )
    assert resp.status_code == 200, f"TeX Live compile failed: {resp.status_code} {resp.text}"
    _assert_valid_tex_artifact(_extract_compiled_bytes(resp))

    suffix = uuid.uuid4().hex[:6]
    tex_md = (
        f"# TeX Live Block {suffix}\n\n"
        "```latex-live\n"
        "\\usepackage{amsmath,amssymb}\n"
        "\\begin{aligned} a^2 + b^2 &= c^2 \\end{aligned}\n"
        "```\n"
    )
    info = _open_note_in_mindspace(
        authed_client,
        clean_page,
        e2e_config,
        title=f"TeXLive-{suffix}",
        content=tex_md,
    )
    card = clean_page.get_by_test_id(f"mindspace-node-{info['node']['id']}")
    card.locator("img, svg, object, iframe").first.wait_for(state="visible", timeout=e2e_config.timeout_ms)


@pytest.mark.tier1
def test_t1_f10_04_custom_preamble_support_macros_and_packages(
    authed_client: AdstraticaApiClient,
) -> None:
    """T1-F10-04: Custom preamble \\newcommand macros and \\usepackage{mathtools} compile cleanly."""
    resp = authed_client.post(
        "/api/v1/mindspace/latex/compile",
        json={
            "engine": "pdflatex",
            "preamble": "\\usepackage{amssymb}\n\\usepackage{mathtools}\n\\newcommand{\\R}{\\mathbb{R}}",
            "body": "$\\vec{v} \\in \\R^3$",
        },
    )
    assert resp.status_code == 200, f"Custom preamble compile failed: {resp.status_code} {resp.text}"
    _assert_valid_tex_artifact(_extract_compiled_bytes(resp))


@pytest.mark.tier1
def test_t1_f10_05_engine_selection_pdflatex_xelatex_lualatex(
    authed_client: AdstraticaApiClient,
) -> None:
    """T1-F10-05: Engine selection (xelatex, lualatex, pdflatex) compiles UTF-8 Spanish math cleanly."""
    for engine in ("xelatex", "lualatex", "pdflatex"):
        preamble = (
            "\\usepackage{amsmath}"
            if engine != "pdflatex"
            else "\\usepackage[utf8]{inputenc}\n\\usepackage{amsmath}"
        )
        resp = authed_client.post(
            "/api/v1/mindspace/latex/compile",
            json={
                "engine": engine,
                "preamble": preamble,
                "body": "Fuerza máxima: $F = ma$ — cálculo año 2026",
            },
        )
        assert resp.status_code == 200, f"Engine {engine} failed: {resp.status_code} {resp.text}"
        _assert_valid_tex_artifact(_extract_compiled_bytes(resp))


@pytest.mark.tier1
def test_t1_f10_06_texlive_output_caching_and_recompile_determinism(
    authed_client: AdstraticaApiClient,
) -> None:
    """T1-F10-06: Identical compile repeats cleanly; edited body produces distinct artifact."""
    payload_a = {
        "engine": "pdflatex",
        "preamble": "\\usepackage{amsmath}",
        "body": "Invariant Cache Check: $\\alpha + \\beta = \\gamma$",
    }
    r1 = authed_client.post("/api/v1/mindspace/latex/compile", json=payload_a)
    r2 = authed_client.post("/api/v1/mindspace/latex/compile", json=payload_a)
    assert r1.status_code == 200 and r2.status_code == 200
    b1 = _extract_compiled_bytes(r1)
    b2 = _extract_compiled_bytes(r2)
    _assert_valid_tex_artifact(b1)
    _assert_valid_tex_artifact(b2)

    payload_b = {
        "engine": "pdflatex",
        "preamble": "\\usepackage{amsmath}",
        "body": "Updated Equation: $\\int_a^b f(x)\\,dx = F(b) - F(a)$",
    }
    r3 = authed_client.post("/api/v1/mindspace/latex/compile", json=payload_b)
    assert r3.status_code == 200
    b3 = _extract_compiled_bytes(r3)
    _assert_valid_tex_artifact(b3)
    assert hashlib.sha256(b3).digest() != hashlib.sha256(b1).digest()


@pytest.mark.tier2
@pytest.mark.host_only
def test_t2_f10_01_latex_syntax_error_diagnostics(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    page_error_tracker: PageErrorTracker,
    e2e_config: E2EConfig,
) -> None:
    """T2-F10-01: Invalid LaTeX returns structured 400/422 with TeX log and UI banner without crash."""
    resp = authed_client.post(
        "/api/v1/mindspace/latex/compile",
        json={
            "engine": "pdflatex",
            "preamble": "",
            "body": "\\undefinedcommand{abc}\n\\begin{equation} x = 1",
        },
    )
    assert resp.status_code in (400, 422), f"Expected 400/422 for broken LaTeX, got {resp.status_code}"
    err_text = resp.text.lower()
    assert "undefined" in err_text or "error" in err_text or "log" in err_text

    suffix = uuid.uuid4().hex[:6]
    info = _open_note_in_mindspace(
        authed_client,
        clean_page,
        e2e_config,
        title=f"BrokenTex-{suffix}",
        content="```latex-live\n\\undefinedcommand{abc}\n```\n\nEditor still alive.",
    )
    card = clean_page.get_by_test_id(f"mindspace-node-{info['node']['id']}")
    card.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    assert "Editor still alive." in card.inner_text()
    card.get_by_role("alert").wait_for(state="visible", timeout=e2e_config.timeout_ms)
    assert page_error_tracker.page_errors == []
    assert page_error_tracker.server_5xx == []
    assert all(
        "status of 422" in msg or "422 (Unprocessable" in msg
        for msg in page_error_tracker.console_errors
    ), page_error_tracker.console_errors
    page_error_tracker.clear()


@pytest.mark.tier2
@pytest.mark.host_only
def test_t2_f10_02_katex_malformed_math_graceful_fallback(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T2-F10-02: Malformed KaTeX math isolates error locally without blanking valid Markdown."""
    suffix = uuid.uuid4().hex[:6]
    content = (
        f"# Surviving Heading {suffix}\n\n"
        "Broken span: $\\frac{1}{$ end.\n\n"
        f"Surviving paragraph text {suffix}.\n"
    )
    info = _open_note_in_mindspace(
        authed_client,
        clean_page,
        e2e_config,
        title=f"KatexFallback-{suffix}",
        content=content,
    )
    card = clean_page.get_by_test_id(f"mindspace-node-{info['node']['id']}")
    card.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    assert f"Surviving Heading {suffix}" in card.locator("h1").inner_text()
    assert f"Surviving paragraph text {suffix}." in card.inner_text()


@pytest.mark.tier2
def test_t2_f10_03_shell_escape_write18_security_restriction(
    authed_client: AdstraticaApiClient,
) -> None:
    """T2-F10-03: --no-shell-escape blocks \\write18 execution and \\input{/etc/passwd} exfiltration."""
    marker_name = f"adstratica_tex_pwn_{uuid.uuid4().hex[:8]}"
    marker_path = Path("/tmp") / marker_name
    assert not marker_path.exists()

    r_w18 = authed_client.post(
        "/api/v1/mindspace/latex/compile",
        json={
            "engine": "pdflatex",
            "preamble": "",
            "body": f"\\immediate\\write18{{touch {marker_path}}}\\input{{/etc/passwd}}",
        },
    )
    assert not marker_path.exists(), f"SECURITY VIOLATION: \\write18 executed and created {marker_path}!"
    assert "root:x:0:0" not in r_w18.text
    if r_w18.status_code == 200:
        artifact = _extract_compiled_bytes(r_w18)
        assert b"root:x:0:0" not in artifact


@pytest.mark.tier2
def test_t2_f10_04_infinite_tex_macro_loop_timeout_protection(
    authed_client: AdstraticaApiClient,
) -> None:
    """T2-F10-04: Infinite TeX macro loop terminates cleanly within timeout without hanging server."""
    started = time.monotonic()
    resp = authed_client.post(
        "/api/v1/mindspace/latex/compile",
        json={
            "engine": "pdflatex",
            "preamble": "",
            "body": "\\def\\infloop{\\infloop}\\infloop",
        },
        timeout=30.0,
    )
    elapsed = time.monotonic() - started
    assert resp.status_code in (400, 408, 422, 504), f"Unexpected status {resp.status_code} for infinite TeX loop"
    assert elapsed < 25.0, f"TeX macro loop took too long ({elapsed:.1f}s)"
    assert authed_client.health().status_code == 200


@pytest.mark.tier2
def test_t2_f10_05_missing_ctan_package_error_handling(
    authed_client: AdstraticaApiClient,
) -> None:
    """T2-F10-05: Missing CTAN package returns structured error citing missing .sty without crashing."""
    resp = authed_client.post(
        "/api/v1/mindspace/latex/compile",
        json={
            "engine": "pdflatex",
            "preamble": "\\usepackage{nonexistent_fake_pkg_xyz}",
            "body": "Hello",
        },
    )
    assert resp.status_code in (400, 422)
    assert "nonexistent_fake_pkg_xyz" in resp.text or ".sty" in resp.text.lower()
    assert authed_client.health().status_code == 200


@pytest.mark.tier2
def test_t2_f10_06_unauthenticated_texlive_endpoint_rejection(
    api_client: AdstraticaApiClient,
) -> None:
    """T2-F10-06: Unauthenticated POST /api/v1/mindspace/latex/compile returns 401."""
    resp = api_client.post(
        "/api/v1/mindspace/latex/compile",
        json={"engine": "pdflatex", "preamble": "", "body": "$x=1$"},
        include_auth=False,
    )
    assert resp.status_code == 401
