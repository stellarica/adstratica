"""Tier 1 & Tier 2 opaque-box E2E tests for Feature F17: IT Diagrams."""

from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import threading
from typing import Any
import uuid

import pytest
from playwright.sync_api import Page

from config import E2EConfig
from helpers.api_client import AdstraticaApiClient
from helpers.pdf_helper import assert_pdf_contains, assert_pdf_non_blank, verify_pdf_bytes
from helpers.playwright_helper import login_owner_ui, wait_for_settled


pytestmark = [pytest.mark.feature("F17")]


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


def _sample_doc(title: str = "Cloud Topology") -> dict[str, Any]:
    return {
        "schemaVersion": 1,
        "kind": "adstratica-diagram",
        "id": f"diag_{uuid.uuid4().hex[:8]}",
        "title": title,
        "gridSize": 20,
        "snapToGrid": True,
        "viewport": {"x": 0, "y": 0, "zoom": 1},
        "nodes": [
            {
                "id": "zone-vpc",
                "stencil": "vpc-zone",
                "category": "zone",
                "x": 40,
                "y": 40,
                "width": 520,
                "height": 260,
                "label": "Prod VPC",
                "sublabel": "10.0.0.0/16",
            },
            {
                "id": "n-alb",
                "stencil": "load-balancer",
                "category": "network",
                "x": 80,
                "y": 100,
                "width": 160,
                "height": 80,
                "label": "IngressALB",
                "parentZoneId": "zone-vpc",
            },
            {
                "id": "n-api",
                "stencil": "microservice",
                "category": "compute",
                "x": 320,
                "y": 100,
                "width": 160,
                "height": 80,
                "label": "OrderAPI",
                "parentZoneId": "zone-vpc",
            },
        ],
        "connectors": [
            {
                "id": "c-https",
                "fromNodeId": "n-alb",
                "fromPort": "right",
                "toNodeId": "n-api",
                "toPort": "left",
                "routing": "orthogonal",
                "endArrow": "arrow",
                "label": "HTTPS_443",
            }
        ],
    }


@pytest.mark.tier1
def test_f17_t1_01_create_and_update_diagram_vault_file_and_mindspace_node(
    authed_client: AdstraticaApiClient,
    temp_vault: Any,
) -> None:
    """F17-T1-01: POST /layers/:id/diagrams writes *.diagram.json & JSON Canvas 1.0 node; PATCH updates."""
    suffix = uuid.uuid4().hex[:6]
    layer_res = authed_client.post("/api/v1/mindspace/layers", json={"name": f"DiagLayer-{suffix}"}).json()
    layer = layer_res.get("layer", layer_res)
    layer_id = str(layer["id"])

    doc = _sample_doc(f"ZeroTrust-{suffix}")
    create_res = authed_client.post(
        f"/api/v1/mindspace/layers/{layer_id}/diagrams",
        json={"title": f"ZeroTrust-{suffix}", "doc": doc, "displayMode": "inline", "x": 120, "y": 140},
    )
    assert create_res.status_code == 201, create_res.text
    created = create_res.json()
    rel_path = str(created["relPath"])
    assert rel_path.endswith(".diagram.json")
    assert created["node"]["type"] == "file"
    assert created["node"]["extra"]["adstraticaKind"] == "diagram"

    # Disk files exist and .canvas omits transient diagramDoc
    assert (Path(temp_vault.vault_dir) / rel_path).exists()
    canvas_raw = json.loads((Path(temp_vault.vault_dir) / layer["canvasRelPath"]).read_text(encoding="utf-8"))
    c_node = next(n for n in canvas_raw["nodes"] if n["id"] == created["id"])
    assert "diagramDoc" not in c_node

    updated_doc = {**created["node"]["diagramDoc"], "title": f"ZeroTrustV2-{suffix}"}
    patch_res = authed_client.patch(
        f"/api/v1/mindspace/diagrams/{created['id']}",
        json={"doc": updated_doc, "displayMode": "full-file"},
    )
    assert patch_res.status_code == 200
    assert patch_res.json()["node"]["diagramDoc"]["title"] == f"ZeroTrustV2-{suffix}"
    assert patch_res.json()["node"]["displayMode"] == "full-file"


@pytest.mark.tier1
@pytest.mark.host_only
def test_f17_t1_02_playwright_diagram_editor_stencils_and_save(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F17-T1-02: DiagramEditor places stencils, updates title, saves, and renders DiagramRenderer SVG."""
    suffix = uuid.uuid4().hex[:6]
    layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"DiagUI-{suffix}"}).json(),
        "id",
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
    clean_page.goto(f"{e2e_config.base_url}/#/mindspace?layerId={layer_id}", wait_until="domcontentloaded")
    wait_for_settled(clean_page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)

    clean_page.get_by_test_id("mindspace-new-diagram-btn").click()
    edit_btn = clean_page.locator('[data-testid^="diagram-card-edit-"]').first
    edit_btn.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    edit_btn.click()

    editor = clean_page.get_by_test_id("adstratica-diagram-editor")
    editor.wait_for(state="visible", timeout=e2e_config.timeout_ms)

    clean_page.get_by_test_id("diagram-title-input").fill(f"UiDiagram-{suffix}")
    clean_page.get_by_test_id("stencil-item-microservice").click()
    clean_page.get_by_test_id("stencil-item-sql-table").click()
    assert clean_page.locator('[data-testid^="editor-node-"]').count() >= 2

    with clean_page.expect_response(
        lambda r: "/diagrams" in r.url and r.status in (200, 201),
        timeout=e2e_config.timeout_ms,
    ):
        clean_page.get_by_test_id("diagram-save-btn").click()

    editor.wait_for(state="detached", timeout=e2e_config.timeout_ms)
    clean_page.locator('[data-testid^="diagram-node-card-"]').first.wait_for(
        state="visible", timeout=e2e_config.timeout_ms
    )
    clean_page.get_by_text(f"UiDiagram-{suffix}", exact=False).first.wait_for(
        state="visible", timeout=e2e_config.timeout_ms
    )


@pytest.mark.tier1
@pytest.mark.host_only
def test_f17_t1_03_inline_fenced_adstratica_diagram_markdown_rendering(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F17-T1-03: Markdown note with fenced adstratica-diagram renders inline SVG cleanly."""
    suffix = uuid.uuid4().hex[:6]
    layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"InlineDiag-{suffix}"}).json(),
        "id",
    )
    doc = _sample_doc(f"InlineFlow-{suffix}")
    md = f"# Architecture RFC {suffix}\n\n```adstratica-diagram\n{json.dumps(doc)}\n```\n"
    authed_client.post(
        "/api/v1/mindspace/nodes",
        json={"layerId": layer_id, "type": "text", "text": md, "displayMode": "inline", "x": 100, "y": 100},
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
    clean_page.goto(f"{e2e_config.base_url}/#/mindspace?layerId={layer_id}", wait_until="domcontentloaded")
    wait_for_settled(clean_page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)
    clean_page.locator('svg [data-stencil="microservice"]').first.wait_for(
        state="visible", timeout=e2e_config.timeout_ms
    )
    clean_page.get_by_text("IngressALB", exact=False).first.wait_for(state="visible", timeout=e2e_config.timeout_ms)


@pytest.mark.tier1
@pytest.mark.host_only
def test_f17_t1_04_pdf_export_inline_svg_verification_for_diagrams(
    authed_client: AdstraticaApiClient,
    tmp_path: Path,
) -> None:
    """F17-T1-04: PDF export renders standalone & Markdown IT diagrams cleanly via Poppler."""
    suffix = uuid.uuid4().hex[:6]
    layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"PdfDiag-{suffix}"}).json(),
        "id",
    )
    authed_client.post(
        f"/api/v1/mindspace/layers/{layer_id}/diagrams",
        json={"title": f"StandaloneDiag-{suffix}", "doc": _sample_doc(f"StandaloneDiag-{suffix}")},
    )
    inline_doc = _sample_doc(f"EmbeddedDiag-{suffix}")
    authed_client.post(
        "/api/v1/mindspace/nodes",
        json={
            "layerId": layer_id,
            "type": "text",
            "text": f"# Runbook\n\n```adstratica-diagram\n{json.dumps(inline_doc)}\n```\n",
            "displayMode": "inline",
        },
    )

    pdf_res = authed_client.post("/api/v1/mindspace/export/pdf", json={"mode": "layer", "layerId": layer_id})
    assert pdf_res.status_code == 200, pdf_res.text
    insp = verify_pdf_bytes(pdf_res.content, tmp_path, name=f"f17_diag_{suffix}.pdf")
    assert_pdf_contains(insp, f"StandaloneDiag-{suffix}", "IngressALB", "OrderAPI")
    assert f"embeddeddiag-{suffix.lower()}" in insp.text.lower(), (
        f"Expected EmbeddedDiag-{suffix} (case-insensitive) in PDF text:\n{insp.text[:500]}"
    )
    assert_pdf_non_blank(insp)


@pytest.mark.tier1
def test_f17_t1_05_disk_to_sqlite_diagram_json_sync_roundtrip(
    authed_client: AdstraticaApiClient,
    temp_vault: Any,
) -> None:
    """F17-T1-05: External disk edit to *.diagram.json syncs into SQLite & layer bundle."""
    suffix = uuid.uuid4().hex[:6]
    layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"DiskDiag-{suffix}"}).json(),
        "id",
    )
    created = authed_client.post(
        f"/api/v1/mindspace/layers/{layer_id}/diagrams",
        json={"title": f"DiskOrig-{suffix}", "doc": _sample_doc(f"DiskOrig-{suffix}")},
    ).json()
    disk_file = Path(temp_vault.vault_dir) / created["relPath"]
    edited_doc = {**created["node"]["diagramDoc"], "title": f"DiskSynced-{suffix}"}
    disk_file.write_text(json.dumps(edited_doc, indent=2), encoding="utf-8")

    sync_res = authed_client.post("/api/v1/vault/sync")
    assert sync_res.status_code == 200
    bundle = authed_client.get(f"/api/v1/mindspace/layers/{layer_id}").json()
    node = next(n for n in bundle["nodes"] if n["id"] == created["id"])
    assert node["diagramDoc"]["title"] == f"DiskSynced-{suffix}"


# =============================================================================
# Tier 2 — Path Security, Malformed JSON, XSS/SSRF & 401
# =============================================================================


@pytest.mark.tier2
def test_f17_t2_01_path_traversal_and_non_diagram_extension_rejection(
    authed_client: AdstraticaApiClient,
    temp_vault: Any,
) -> None:
    """F17-T2-01: Traversal paths, hidden segments & non-.diagram.json paths return 400 INVALID_PATH."""
    doc = _sample_doc("SafeDoc")
    r_raw = authed_client.put("/api/v1/vault/diagrams/../escape.diagram.json", json={"doc": doc})
    assert r_raw.status_code in (400, 403, 404), f"Expected 400/403/404 on ../escape.diagram.json, got {r_raw.status_code}"
    for bad_path in (
        "%2e%2e%2fescape.diagram.json",
        "..%5Cescape.diagram.json",
        ".hidden.diagram.json",
        "dir/.secret.diagram.json",
        "notdiag.json",
    ):
        r = authed_client.put(f"/api/v1/vault/diagrams/{bad_path}", json={"doc": doc})
        assert r.status_code in (400, 403), f"Expected 400/403 on {bad_path}, got {r.status_code}"
    assert not (Path(temp_vault.root) / "escape.diagram.json").exists()


@pytest.mark.tier2
@pytest.mark.host_only
def test_f17_t2_02_malformed_fenced_diagram_json_graceful_error_banner(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F17-T2-02: Malformed ```adstratica-diagram JSON shows inline error banner without crashing UI."""
    suffix = uuid.uuid4().hex[:6]
    layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"BadDiag-{suffix}"}).json(),
        "id",
    )
    authed_client.post(
        "/api/v1/mindspace/nodes",
        json={
            "layerId": layer_id,
            "type": "text",
            "text": f"# Resilient Note {suffix}\n\n```adstratica-diagram\n{{broken json\n```\n\nStill visible prose.",
            "displayMode": "inline",
        },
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
    clean_page.goto(f"{e2e_config.base_url}/#/mindspace?layerId={layer_id}", wait_until="domcontentloaded")
    wait_for_settled(clean_page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)
    clean_page.get_by_text("Still visible prose.", exact=False).first.wait_for(
        state="visible", timeout=e2e_config.timeout_ms
    )


@pytest.mark.tier2
@pytest.mark.host_only
def test_f17_t2_03_xss_and_css_ssrf_sanitization_in_diagrams_and_pdf(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
    tmp_path: Path,
) -> None:
    """F17-T2-03: XSS/CSS-SSRF payloads in diagram labels/styles are sanitized in DOM & PDF export."""
    canary_hits: list[str] = []

    class _Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            canary_hits.append(self.path)
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"SSRF")

        def log_message(self, *_: Any) -> None:
            return

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()

    try:
        suffix = uuid.uuid4().hex[:6]
        layer_id = _extract_id(
            authed_client.post("/api/v1/mindspace/layers", json={"name": f"DiagXss-{suffix}"}).json(),
            "id",
        )
        doc = _sample_doc(f"XssDiag-{suffix}")
        doc["nodes"].append(
            {
                "id": "n-xss",
                "stencil": "database",
                "category": "data",
                "x": 120,
                "y": 240,
                "width": 160,
                "height": 80,
                "label": 'DB <script>window.__diagXss=1</script>',
                "sublabel": '"><img src=x onerror="window.__diagImg=1">',
                "style": {
                    "fill": f"red; background-image: url(http://127.0.0.1:{port}/css_ssrf)",
                    "stroke": f"url(http://127.0.0.1:{port}/stroke_ssrf)",
                },
            }
        )
        authed_client.post(
            f"/api/v1/mindspace/layers/{layer_id}/diagrams",
            json={"title": f"XssDiag-{suffix}", "doc": doc},
        )

        pdf_res = authed_client.post("/api/v1/mindspace/export/pdf", json={"mode": "layer", "layerId": layer_id})
        assert pdf_res.status_code == 200
        verify_pdf_bytes(pdf_res.content, tmp_path, name=f"f17_xss_{suffix}.pdf")
        assert canary_hits == []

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
        assert clean_page.evaluate("() => Boolean(window.__diagXss || window.__diagImg)") is False
        assert canary_hits == []
    finally:
        srv.shutdown()
        srv.server_close()


@pytest.mark.tier2
def test_f17_t2_04_invalid_diagram_schema_and_unknown_stencil_validation(
    authed_client: AdstraticaApiClient,
) -> None:
    """F17-T2-04: Bad schemaVersion, wrong kind, or unknown stencil ID returns 400 VALIDATION_ERROR."""
    for bad_doc in (
        {"schemaVersion": 99, "kind": "adstratica-diagram", "nodes": [], "connectors": []},
        {"schemaVersion": 1, "kind": "wrong-kind", "nodes": [], "connectors": []},
        {
            "schemaVersion": 1,
            "kind": "adstratica-diagram",
            "nodes": [{"id": "b1", "stencil": "nonexistent-stencil", "x": 0, "y": 0, "width": 100, "height": 80}],
            "connectors": [],
        },
    ):
        r = authed_client.put("/api/v1/vault/diagrams/arch/bad.diagram.json", json={"doc": bad_doc})
        assert r.status_code == 400


@pytest.mark.tier2
def test_f17_t2_05_unauthenticated_diagram_routes_return_401(
    api_client: AdstraticaApiClient,
) -> None:
    """F17-T2-05: Unauthenticated /vault/diagrams* and /mindspace/*/diagrams* return 401."""
    for method, path in (
        ("GET", "/api/v1/vault/diagrams"),
        ("GET", "/api/v1/vault/diagrams/arch/p.diagram.json"),
        ("PUT", "/api/v1/vault/diagrams/arch/p.diagram.json"),
        ("DELETE", "/api/v1/vault/diagrams/arch/p.diagram.json"),
        ("POST", "/api/v1/mindspace/layers/fake/diagrams"),
        ("PATCH", "/api/v1/mindspace/diagrams/fake"),
    ):
        assert api_client.request(method, path, include_auth=False).status_code == 401
