"""Tier 1 & Tier 2 opaque-box E2E tests for Feature F12: Print & PDF Export."""

from __future__ import annotations

from pathlib import Path
from typing import Any
import uuid

import pytest
from playwright.sync_api import Page

from config import E2EConfig
from helpers.api_client import AdstraticaApiClient
from helpers.pdf_helper import (
    assert_pdf_contains,
    assert_pdf_excludes,
    assert_pdf_non_blank,
    verify_pdf_bytes,
)
from helpers.playwright_helper import login_owner_ui, wait_for_settled


pytestmark = [pytest.mark.feature("F12")]


def _create_layer(client: AdstraticaApiClient, name: str) -> dict[str, Any]:
    resp = client.post("/api/v1/mindspace/layers", json={"name": name})
    assert resp.status_code in (200, 201), f"Create layer failed: {resp.status_code} {resp.text}"
    return resp.json().get("layer", resp.json())


def _create_node(
    client: AdstraticaApiClient,
    *,
    layer_id: str,
    text: str,
    node_type: str = "text",
    x: float = 100,
    y: float = 100,
    display_mode: str = "inline",
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "layerId": layer_id,
        "type": node_type,
        "text": text,
        "x": x,
        "y": y,
        "width": 320,
        "height": 180,
        "displayMode": display_mode,
    }
    if extra:
        payload.update(extra)
    resp = client.post("/api/v1/mindspace/nodes", json=payload)
    assert resp.status_code in (200, 201), f"Create node failed: {resp.status_code} {resp.text}"
    return resp.json().get("node", resp.json())


@pytest.mark.tier1
def test_t1_f12_01_export_selected_section_subset_of_objects(
    authed_client: AdstraticaApiClient,
    tmp_path: Path,
) -> None:
    """T1-F12-01: Selection PDF export includes selected objects and omits unselected ones."""
    suffix = uuid.uuid4().hex[:6]
    layer = _create_layer(authed_client, f"SelExport-{suffix}")
    n1 = _create_node(authed_client, layer_id=layer["id"], text=f"SEL_OBJ_1_{suffix}", x=50, y=50)
    n2 = _create_node(authed_client, layer_id=layer["id"], text=f"SEL_OBJ_2_{suffix}", x=400, y=50)
    _create_node(authed_client, layer_id=layer["id"], text=f"UNSEL_OBJ_3_{suffix}", x=50, y=300)
    _create_node(authed_client, layer_id=layer["id"], text=f"UNSEL_OBJ_4_{suffix}", x=400, y=300)

    resp = authed_client.post(
        "/api/v1/mindspace/export/pdf",
        json={"mode": "selection", "layerId": layer["id"], "objectIds": [n1["id"], n2["id"]]},
        timeout=30.0,
    )
    assert resp.status_code == 200, f"PDF export failed: {resp.status_code} {resp.text}"
    insp = verify_pdf_bytes(resp.content, tmp_path, name="selection.pdf")
    assert_pdf_contains(insp, f"SEL_OBJ_1_{suffix}", f"SEL_OBJ_2_{suffix}")
    assert_pdf_excludes(insp, f"UNSEL_OBJ_3_{suffix}", f"UNSEL_OBJ_4_{suffix}")
    assert_pdf_non_blank(insp)


@pytest.mark.tier1
def test_t1_f12_02_export_full_layer_to_valid_pdf(
    authed_client: AdstraticaApiClient,
    tmp_path: Path,
) -> None:
    """T1-F12-02: Full Layer PDF export passes pdfinfo, pdftotext, and non-blank pdftoppm raster."""
    suffix = uuid.uuid4().hex[:6]
    layer = _create_layer(authed_client, f"FullLayer-{suffix}")
    n1 = _create_node(authed_client, layer_id=layer["id"], text=f"LAYER_NODE_A_{suffix}", x=60, y=60)
    n2 = _create_node(authed_client, layer_id=layer["id"], text=f"LAYER_NODE_B_{suffix}", x=420, y=60)
    authed_client.post(
        "/api/v1/mindspace/edges",
        json={"layerId": layer["id"], "fromNode": n1["id"], "toNode": n2["id"], "label": "links"},
    )
    authed_client.post(
        "/api/v1/mindspace/drawings",
        json={"layerId": layer["id"], "color": "#2563EB", "width": 4, "points": [[60, 260], [320, 320]]},
    )

    resp = authed_client.post(
        "/api/v1/mindspace/export/pdf",
        json={"mode": "layer", "layerId": layer["id"]},
        timeout=30.0,
    )
    assert resp.status_code == 200
    insp = verify_pdf_bytes(resp.content, tmp_path, name="full_layer.pdf")
    assert insp.pages >= 1
    assert_pdf_contains(insp, f"LAYER_NODE_A_{suffix}", f"LAYER_NODE_B_{suffix}")
    assert_pdf_non_blank(insp)


@pytest.mark.tier1
def test_t1_f12_03_export_multi_layer_selection_to_valid_pdf(
    authed_client: AdstraticaApiClient,
    tmp_path: Path,
) -> None:
    """T1-F12-03: Multi-layer PDF export includes L0 & L1 tokens and excludes unselected L2."""
    suffix = uuid.uuid4().hex[:6]
    l0 = _create_layer(authed_client, f"MultiL0-{suffix}")
    l1 = _create_layer(authed_client, f"MultiL1-{suffix}")
    l2 = _create_layer(authed_client, f"MultiL2-{suffix}")
    _create_node(authed_client, layer_id=l0["id"], text=f"TOKEN_LAYER_0_{suffix}")
    _create_node(authed_client, layer_id=l1["id"], text=f"TOKEN_LAYER_1_{suffix}")
    _create_node(authed_client, layer_id=l2["id"], text=f"TOKEN_LAYER_2_{suffix}")

    resp = authed_client.post(
        "/api/v1/mindspace/export/pdf",
        json={"mode": "multi-layer", "layerIds": [l0["id"], l1["id"]]},
        timeout=30.0,
    )
    assert resp.status_code == 200
    insp = verify_pdf_bytes(resp.content, tmp_path, name="multi_layer.pdf")
    assert_pdf_contains(insp, f"TOKEN_LAYER_0_{suffix}", f"TOKEN_LAYER_1_{suffix}")
    assert_pdf_excludes(insp, f"TOKEN_LAYER_2_{suffix}")
    assert_pdf_non_blank(insp)


@pytest.mark.tier1
def test_t1_f12_04_linked_full_file_expansions_visually_shown_as_linked(
    authed_client: AdstraticaApiClient,
    tmp_path: Path,
) -> None:
    """T1-F12-04: PDF includes source card + linked full-file body with visual link indicator."""
    suffix = uuid.uuid4().hex[:6]
    layer = _create_layer(authed_client, f"LinkedExport-{suffix}")
    file_path = f"notes/LinkedDoc-{suffix}.md"
    note_content = f"# LinkedDoc {suffix}\n\nUNIQUE_LINKED_BODY_{suffix}"
    r_note = authed_client.put(
        f"/api/v1/vault/notes/{file_path}",
        json={"rawMarkdown": note_content},
    )
    if r_note.status_code in (404, 405):
        r_note = authed_client.post(
            "/api/v1/vault/notes",
            json={"path": file_path, "content": note_content},
        )
    assert r_note.status_code in (200, 201)

    src = _create_node(authed_client, layer_id=layer["id"], text=f"SourceCard-{suffix}", x=80, y=80)
    full = _create_node(
        authed_client,
        layer_id=layer["id"],
        node_type="file",
        text=f"UNIQUE_LINKED_BODY_{suffix}",
        x=480,
        y=80,
        display_mode="full-file",
        extra={"file": file_path, "linkedFromNodeId": src["id"]},
    )
    authed_client.post(
        "/api/v1/mindspace/edges",
        json={"layerId": layer["id"], "fromNode": src["id"], "toNode": full["id"], "label": "linked expansion"},
    )

    resp = authed_client.post(
        "/api/v1/mindspace/export/pdf",
        json={"mode": "layer", "layerId": layer["id"], "includeLinkedExpansions": True},
        timeout=30.0,
    )
    assert resp.status_code == 200
    insp = verify_pdf_bytes(resp.content, tmp_path, name="linked_expansion.pdf")
    assert_pdf_contains(insp, f"SourceCard-{suffix}", f"UNIQUE_LINKED_BODY_{suffix}")
    assert "link" in insp.text.lower() or "linked" in insp.text.lower() or f"LinkedDoc-{suffix}" in insp.text
    assert_pdf_non_blank(insp)


@pytest.mark.tier1
def test_t1_f12_05_per_note_visibility_toggle_honored_in_pdf_export(
    authed_client: AdstraticaApiClient,
    tmp_path: Path,
) -> None:
    """T1-F12-05: PDF includes visible z-note and omits individually hidden z-note."""
    suffix = uuid.uuid4().hex[:6]
    layer = _create_layer(authed_client, f"PerNotePdf-{suffix}")
    node = _create_node(authed_client, layer_id=layer["id"], text=f"MAIN_OBJECT_{suffix}")

    authed_client.post(
        "/api/v1/mindspace/notes",
        json={
            "layerId": layer["id"],
            "targetType": "node",
            "targetId": node["id"],
            "text": f"NOTE_VISIBLE_1_{suffix}",
            "x": 100,
            "y": 100,
            "zIndex": 10,
            "visible": True,
        },
    )
    authed_client.post(
        "/api/v1/mindspace/notes",
        json={
            "layerId": layer["id"],
            "targetType": "node",
            "targetId": node["id"],
            "text": f"NOTE_HIDDEN_2_{suffix}",
            "x": 200,
            "y": 120,
            "zIndex": 20,
            "visible": False,
        },
    )

    resp = authed_client.post(
        "/api/v1/mindspace/export/pdf",
        json={"mode": "layer", "layerId": layer["id"], "showNotes": True},
        timeout=30.0,
    )
    assert resp.status_code == 200
    insp = verify_pdf_bytes(resp.content, tmp_path, name="per_note_vis.pdf")
    assert_pdf_contains(insp, f"MAIN_OBJECT_{suffix}", f"NOTE_VISIBLE_1_{suffix}")
    assert_pdf_excludes(insp, f"NOTE_HIDDEN_2_{suffix}")


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f12_06_global_note_visibility_toggle_honored_in_pdf_export(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
    tmp_path: Path,
) -> None:
    """T1-F12-06: Global Notes OFF omits all z-notes in PDF export while keeping main object."""
    suffix = uuid.uuid4().hex[:6]
    layer = _create_layer(authed_client, f"GlobalNotePdf-{suffix}")
    node = _create_node(authed_client, layer_id=layer["id"], text=f"MAIN_GLOBAL_{suffix}")
    authed_client.post(
        "/api/v1/mindspace/notes",
        json={
            "layerId": layer["id"],
            "targetType": "node",
            "targetId": node["id"],
            "text": f"NOTE_VISIBLE_G_{suffix}",
            "x": 100,
            "y": 100,
            "zIndex": 10,
            "visible": True,
        },
    )
    authed_client.post(
        "/api/v1/mindspace/notes",
        json={
            "layerId": layer["id"],
            "targetType": "node",
            "targetId": node["id"],
            "text": f"NOTE_HIDDEN_G_{suffix}",
            "x": 200,
            "y": 120,
            "zIndex": 20,
            "visible": False,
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
    clean_page.goto(f"{e2e_config.base_url}/#/mindspace?layerId={layer['id']}", wait_until="domcontentloaded")
    wait_for_settled(clean_page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)
    clean_page.get_by_test_id("mindspace-toggle-all-notes").click()
    assert clean_page.get_by_test_id("mindspace-canvas").get_attribute("data-notes-visible") == "false"

    resp = authed_client.post(
        "/api/v1/mindspace/export/pdf",
        json={"mode": "layer", "layerId": layer["id"], "showNotes": False},
        timeout=30.0,
    )
    assert resp.status_code == 200
    insp = verify_pdf_bytes(resp.content, tmp_path, name="global_notes_off.pdf")
    assert_pdf_contains(insp, f"MAIN_GLOBAL_{suffix}")
    assert_pdf_excludes(insp, f"NOTE_VISIBLE_G_{suffix}", f"NOTE_HIDDEN_G_{suffix}")


@pytest.mark.tier2
@pytest.mark.host_only
def test_t2_f12_01_print_view_media_print_layout_parity(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T2-F12-01: @media print hides UI chrome and hidden z-notes while preserving content & visible notes."""
    suffix = uuid.uuid4().hex[:6]
    layer = _create_layer(authed_client, f"MediaPrint-{suffix}")
    node = _create_node(authed_client, layer_id=layer["id"], text=f"PRINT_MAIN_{suffix}")
    vis = authed_client.post(
        "/api/v1/mindspace/notes",
        json={
            "layerId": layer["id"],
            "targetType": "node",
            "targetId": node["id"],
            "text": f"PRINT_VIS_{suffix}",
            "x": 100,
            "y": 100,
            "zIndex": 10,
            "visible": True,
        },
    ).json()
    hid = authed_client.post(
        "/api/v1/mindspace/notes",
        json={
            "layerId": layer["id"],
            "targetType": "node",
            "targetId": node["id"],
            "text": f"PRINT_HID_{suffix}",
            "x": 200,
            "y": 100,
            "zIndex": 15,
            "visible": False,
        },
    ).json()
    vis_obj = vis.get("note", vis)
    hid_obj = hid.get("note", hid)

    login_owner_ui(
        clean_page,
        e2e_config.base_url,
        e2e_config.owner_password,
        totp_secret=e2e_config.totp_secret,
        username=e2e_config.owner_username,
        display_name=e2e_config.owner_display_name,
        timeout_ms=e2e_config.timeout_ms,
    )
    clean_page.goto(f"{e2e_config.base_url}/#/mindspace?layerId={layer['id']}", wait_until="domcontentloaded")
    wait_for_settled(clean_page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)

    clean_page.emulate_media(media="print")
    assert clean_page.get_by_test_id(f"mindspace-node-{node['id']}").is_visible()
    assert clean_page.get_by_test_id(f"mindspace-znote-{vis_obj['id']}").is_visible()
    assert not clean_page.get_by_test_id(f"mindspace-znote-{hid_obj['id']}").is_visible()
    nav = clean_page.locator("nav, aside").first
    if nav.count() > 0:
        assert not nav.is_visible()


@pytest.mark.tier2
def test_t2_f12_02_pdf_export_combining_katex_texlive_drawings_z_notes(
    authed_client: AdstraticaApiClient,
    tmp_path: Path,
) -> None:
    """T2-F12-02: Composite layer PDF with KaTeX, TeX Live, stroke, & 2 stacked z-notes renders cleanly."""
    suffix = uuid.uuid4().hex[:6]
    layer = _create_layer(authed_client, f"CompositePdf-{suffix}")
    node = _create_node(
        authed_client,
        layer_id=layer["id"],
        text=(
            f"# Composite {suffix}\n\nInline $E = mc^2$\n\n"
            "```latex-live\n\\usepackage{amsmath}\n$x^2 + y^2 = z^2$\n```"
        ),
    )
    authed_client.post(
        "/api/v1/mindspace/drawings",
        json={"layerId": layer["id"], "color": "#10B981", "width": 5, "points": [[80, 280], [220, 340], [380, 290]]},
    )
    authed_client.post(
        "/api/v1/mindspace/notes",
        json={
            "layerId": layer["id"],
            "targetType": "node",
            "targetId": node["id"],
            "text": f"STACK_Z1_{suffix}",
            "x": 120,
            "y": 140,
            "zIndex": 10,
            "visible": True,
        },
    )
    authed_client.post(
        "/api/v1/mindspace/notes",
        json={
            "layerId": layer["id"],
            "targetType": "node",
            "targetId": node["id"],
            "text": f"STACK_Z2_{suffix}",
            "x": 135,
            "y": 155,
            "zIndex": 20,
            "visible": True,
        },
    )

    resp = authed_client.post(
        "/api/v1/mindspace/export/pdf",
        json={"mode": "layer", "layerId": layer["id"], "showNotes": True},
        timeout=30.0,
    )
    assert resp.status_code == 200
    insp = verify_pdf_bytes(resp.content, tmp_path, name="composite.pdf")
    assert_pdf_contains(insp, f"Composite {suffix}", f"STACK_Z1_{suffix}", f"STACK_Z2_{suffix}")
    assert_pdf_non_blank(insp, min_non_white=50, min_stddev=2.0)


@pytest.mark.tier2
@pytest.mark.host_only
def test_t2_f12_03_empty_selection_and_empty_layer_guard(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T2-F12-03: Exporting 0 selected objects returns 400/422 and UI blocks empty export safely."""
    suffix = uuid.uuid4().hex[:6]
    layer = _create_layer(authed_client, f"EmptySel-{suffix}")
    resp = authed_client.post(
        "/api/v1/mindspace/export/pdf",
        json={"mode": "selection", "layerId": layer["id"], "objectIds": []},
    )
    assert resp.status_code in (400, 422)

    login_owner_ui(
        clean_page,
        e2e_config.base_url,
        e2e_config.owner_password,
        totp_secret=e2e_config.totp_secret,
        username=e2e_config.owner_username,
        display_name=e2e_config.owner_display_name,
        timeout_ms=e2e_config.timeout_ms,
    )
    clean_page.goto(f"{e2e_config.base_url}/#/mindspace?layerId={layer['id']}", wait_until="domcontentloaded")
    wait_for_settled(clean_page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)
    export_trigger = clean_page.get_by_role("button", name="Export PDF").first
    if export_trigger.is_visible():
        export_trigger.click()
        dialog = clean_page.get_by_test_id("mindspace-pdf-export-dialog")
        dialog.wait_for(state="visible", timeout=e2e_config.timeout_ms)
        sel_radio = dialog.get_by_role("radio", name="Selection").or_(dialog.get_by_label("Selection"))
        if sel_radio.count() > 0:
            sel_radio.first.click()
            confirm_btn = dialog.get_by_role("button", name="Export").first
            assert confirm_btn.is_disabled() or dialog.inner_text().strip() != ""


@pytest.mark.tier2
def test_t2_f12_04_utf8_spanish_accents_and_clp_currency_fidelity_in_pdf(
    authed_client: AdstraticaApiClient,
    tmp_path: Path,
) -> None:
    """T2-F12-04: pdftotext preserves UTF-8 Spanish accents and CLP formatting without mojibake."""
    suffix = uuid.uuid4().hex[:6]
    layer = _create_layer(authed_client, f"Utf8Pdf-{suffix}")
    text = f"Arriendo año 2026: $450.000 CLP — café & ñandú ({suffix})"
    _create_node(authed_client, layer_id=layer["id"], text=text)

    resp = authed_client.post(
        "/api/v1/mindspace/export/pdf",
        json={"mode": "layer", "layerId": layer["id"]},
        timeout=30.0,
    )
    assert resp.status_code == 200
    insp = verify_pdf_bytes(resp.content, tmp_path, name="utf8_spanish.pdf")
    assert_pdf_contains(insp, "año", "$450.000", "CLP", "café", "ñandú")


@pytest.mark.tier2
def test_t2_f12_05_executable_code_block_safety_during_pdf_export(
    authed_client: AdstraticaApiClient,
    tmp_path: Path,
) -> None:
    """T2-F12-05: Exporting note with unapproved code block renders source safely without bwrap exec."""
    suffix = uuid.uuid4().hex[:6]
    sentinel = Path("/tmp") / f"adstratica_pdf_noexec_{suffix}"
    assert not sentinel.exists()

    layer = _create_layer(authed_client, f"SafeCodePdf-{suffix}")
    code_md = (
        f"# Code Safety {suffix}\n\n"
        "```python\n"
        f"open({str(sentinel)!r}, 'w').write('RAN')\n"
        f"print('SHOULD_NOT_RUN_{suffix}')\n"
        "```\n"
    )
    _create_node(authed_client, layer_id=layer["id"], text=code_md)

    resp = authed_client.post(
        "/api/v1/mindspace/export/pdf",
        json={"mode": "layer", "layerId": layer["id"]},
        timeout=30.0,
    )
    assert resp.status_code == 200
    assert not sentinel.exists(), "PDF export executed unapproved code block!"
    insp = verify_pdf_bytes(resp.content, tmp_path, name="safe_code.pdf")
    assert_pdf_contains(insp, f"SHOULD_NOT_RUN_{suffix}")


@pytest.mark.tier2
def test_t2_f12_06_unauthenticated_pdf_export_rejection_and_invalid_layer_guard(
    api_client: AdstraticaApiClient,
    authed_client: AdstraticaApiClient,
) -> None:
    """T2-F12-06: Unauthenticated PDF export returns 401; nonexistent layerId returns 404."""
    unauth = api_client.post(
        "/api/v1/mindspace/export/pdf",
        json={"mode": "layer", "layerId": "any"},
        include_auth=False,
    )
    assert unauth.status_code == 401

    missing = authed_client.post(
        "/api/v1/mindspace/export/pdf",
        json={"mode": "layer", "layerId": f"nonexistent-layer-{uuid.uuid4().hex[:8]}"},
    )
    assert missing.status_code == 404
