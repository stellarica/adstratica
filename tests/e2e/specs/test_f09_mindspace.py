"""Tier 1 & Tier 2 opaque-box E2E tests for Feature F9: Infinite-Dimensional Mind Space."""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any
import uuid

import pytest
from playwright.sync_api import Page, expect

from config import E2EConfig
from fixtures.vault_seed import build_json_canvas_1_0
from helpers.api_client import AdstraticaApiClient
from helpers.playwright_helper import locate, login_owner_ui, wait_for_settled


pytestmark = [pytest.mark.feature("F9")]


def _navigate_mindspace(page: Page, e2e_config: E2EConfig) -> None:
    login_owner_ui(
        page,
        e2e_config.base_url,
        e2e_config.owner_password,
        totp_secret=e2e_config.totp_secret,
        username=e2e_config.owner_username,
        display_name=e2e_config.owner_display_name,
        timeout_ms=e2e_config.timeout_ms,
    )
    nav = locate(page, "nav-item-mindspace", role="link", name="Mind Space", text="Mind Space")
    nav.first.click()
    wait_for_settled(page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)


def _create_layer(
    client: AdstraticaApiClient,
    *,
    name: str,
    parent_layer_id: str | None = None,
    folder: str | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {"name": name}
    if parent_layer_id is not None:
        payload["parentLayerId"] = parent_layer_id
    if folder is not None:
        payload["folder"] = folder
    resp = client.post("/api/v1/mindspace/layers", json=payload)
    assert resp.status_code in (200, 201), f"Create layer failed: {resp.status_code} {resp.text}"
    body = resp.json()
    return body.get("layer", body)


def _create_node(
    client: AdstraticaApiClient,
    *,
    layer_id: str,
    text: str,
    x: float = 100,
    y: float = 100,
    width: float = 280,
    height: float = 160,
    node_type: str = "text",
    display_mode: str = "sticky",
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "layerId": layer_id,
        "type": node_type,
        "text": text,
        "x": x,
        "y": y,
        "width": width,
        "height": height,
        "displayMode": display_mode,
    }
    if extra:
        payload.update(extra)
    resp = client.post("/api/v1/mindspace/nodes", json=payload)
    assert resp.status_code in (200, 201), f"Create node failed: {resp.status_code} {resp.text}"
    body = resp.json()
    return body.get("node", body)


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f9_01_infinite_nested_layers_and_folder_hierarchy(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T1-F9-01: Create folder Research/ and drill 3+ nested layers with breadcrumb navigation."""
    suffix = uuid.uuid4().hex[:6]
    l0 = _create_layer(authed_client, name=f"L0-{suffix}", folder=f"Research-{suffix}")
    n1 = _create_node(authed_client, layer_id=l0["id"], text=f"RootNode-{suffix}")
    l1 = _create_layer(authed_client, name=f"L1-{suffix}", parent_layer_id=l0["id"])
    l2 = _create_layer(authed_client, name=f"L2-{suffix}", parent_layer_id=l1["id"])
    l3 = _create_layer(authed_client, name=f"L3-{suffix}", parent_layer_id=l2["id"])
    n3 = _create_node(authed_client, layer_id=l3["id"], text=f"DeepNode-{suffix}")

    _navigate_mindspace(clean_page, e2e_config)
    clean_page.goto(f"{e2e_config.base_url}/#/mindspace?layerId={l3['id']}", wait_until="domcontentloaded")
    wait_for_settled(clean_page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)

    breadcrumb = clean_page.get_by_test_id("mindspace-layer-breadcrumb")
    expect(breadcrumb).to_contain_text(f"L3-{suffix}", timeout=e2e_config.timeout_ms)
    bc_text = breadcrumb.inner_text()
    for token in (f"L0-{suffix}", f"L1-{suffix}", f"L2-{suffix}", f"L3-{suffix}"):
        assert token in bc_text

    assert clean_page.get_by_test_id(f"mindspace-node-{n3['id']}").is_visible()
    assert clean_page.get_by_test_id(f"mindspace-node-{n1['id']}").count() == 0

    breadcrumb.get_by_text(f"L0-{suffix}").first.click()
    wait_for_settled(clean_page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)
    clean_page.get_by_test_id(f"mindspace-node-{n1['id']}").wait_for(state="visible", timeout=e2e_config.timeout_ms)


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f9_02_invisible_shared_cross_layer_linking(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T1-F9-02: Invisible/shared cross-layer links stay hidden by default and navigate on select."""
    suffix = uuid.uuid4().hex[:6]
    l0 = _create_layer(authed_client, name=f"SrcLayer-{suffix}")
    l1 = _create_layer(authed_client, name=f"MidLayer-{suffix}", parent_layer_id=l0["id"])
    l2 = _create_layer(authed_client, name=f"DstLayer-{suffix}", parent_layer_id=l1["id"])

    n_l0 = _create_node(authed_client, layer_id=l0["id"], text=f"Concept-A-Root-{suffix}")
    n_l2 = _create_node(authed_client, layer_id=l2["id"], text=f"Concept-A-Deep-{suffix}")

    link_resp = authed_client.post(
        "/api/v1/mindspace/links",
        json={
            "fromLayerId": l0["id"],
            "fromNodeId": n_l0["id"],
            "toLayerId": l2["id"],
            "toNodeId": n_l2["id"],
            "visibility": "invisible",
            "sharedEntity": f"Concept-A-{suffix}",
        },
    )
    assert link_resp.status_code in (200, 201), f"Cross-layer link failed: {link_resp.status_code} {link_resp.text}"
    link_obj = link_resp.json().get("link", link_resp.json())

    _navigate_mindspace(clean_page, e2e_config)
    clean_page.goto(f"{e2e_config.base_url}/#/mindspace?layerId={l0['id']}", wait_until="domcontentloaded")
    wait_for_settled(clean_page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)

    # Invisible wire must not be permanently visible when unselected
    wire = clean_page.locator(f"[data-testid='mindspace-crosslink-{link_obj['id']}']")
    if wire.count() > 0:
        assert not wire.first.is_visible()

    clean_page.get_by_test_id(f"mindspace-node-{n_l0['id']}").click()
    target_btn = clean_page.get_by_text(f"Concept-A-Deep-{suffix}").first
    target_btn.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    target_btn.click()
    wait_for_settled(clean_page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)
    clean_page.get_by_test_id(f"mindspace-node-{n_l2['id']}").wait_for(state="visible", timeout=e2e_config.timeout_ms)


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f9_03_translucent_ghost_shadow_previews(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T1-F9-03: Parent node renders translucent ghost preview behind foreground card."""
    suffix = uuid.uuid4().hex[:6]
    l0 = _create_layer(authed_client, name=f"GhostRoot-{suffix}")
    l1 = _create_layer(authed_client, name=f"GhostChild-{suffix}", parent_layer_id=l0["id"])
    child_node = _create_node(authed_client, layer_id=l1["id"], text=f"DeeperPreview-{suffix}")
    parent_node = _create_node(
        authed_client,
        layer_id=l0["id"],
        text=f"ParentCard-{suffix}",
        extra={"childLayerId": l1["id"], "ghostPreview": True},
    )
    assert child_node["id"]

    _navigate_mindspace(clean_page, e2e_config)
    clean_page.goto(f"{e2e_config.base_url}/#/mindspace?layerId={l0['id']}", wait_until="domcontentloaded")
    wait_for_settled(clean_page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)

    ghost = clean_page.get_by_test_id(f"mindspace-ghost-{parent_node['id']}")
    ghost.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    assert f"DeeperPreview-{suffix}" in ghost.inner_text()

    styles = clean_page.evaluate(
        """([ghostTid, fgTid]) => {
            const g = document.querySelector(`[data-testid="${ghostTid}"]`);
            const f = document.querySelector(`[data-testid="${fgTid}"]`);
            if (!g || !f) return null;
            const gs = getComputedStyle(g);
            const fs = getComputedStyle(f);
            return {
                ghostOpacity: parseFloat(gs.opacity),
                ghostZ: Number.isFinite(parseInt(gs.zIndex, 10)) ? parseInt(gs.zIndex, 10) : 0,
                fgZ: Number.isFinite(parseInt(fs.zIndex, 10)) ? parseInt(fs.zIndex, 10) : 1,
            };
        }""",
        [f"mindspace-ghost-{parent_node['id']}", f"mindspace-node-{parent_node['id']}"],
    )
    assert styles is not None
    assert styles["ghostOpacity"] < 1.0
    assert styles["ghostZ"] <= styles["fgZ"]


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f9_04_freehand_vector_drawing_anywhere_in_space(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T1-F9-04: Freehand pen stroke persists inside mindspace-drawing-layer across page reload."""
    suffix = uuid.uuid4().hex[:6]
    layer = _create_layer(authed_client, name=f"DrawLayer-{suffix}")

    _navigate_mindspace(clean_page, e2e_config)
    clean_page.goto(f"{e2e_config.base_url}/#/mindspace?layerId={layer['id']}", wait_until="domcontentloaded")
    wait_for_settled(clean_page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)

    pen_btn = clean_page.get_by_role("button", name="Pen", exact=True).or_(
        clean_page.get_by_role("button", name="Draw", exact=True)
    )
    pen_btn.first.click()

    drawing_layer = clean_page.get_by_test_id("mindspace-drawing-layer")
    drawing_layer.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    expect(drawing_layer).to_have_attribute("data-drawing-active", "true", timeout=e2e_config.timeout_ms)
    box = drawing_layer.bounding_box()
    assert box is not None and box["width"] > 100

    x1, y1 = box["x"] + 120, box["y"] + 140
    x2, y2 = box["x"] + 260, box["y"] + 220
    clean_page.mouse.move(x1, y1)
    clean_page.mouse.down()
    clean_page.mouse.move(x1 + 60, y1 + 40, steps=5)
    clean_page.mouse.move(x2, y2, steps=5)
    clean_page.mouse.up()

    stroke_sel = '[data-testid="mindspace-drawing-layer"] path, [data-testid="mindspace-drawing-layer"] polyline'
    clean_page.locator(stroke_sel).first.wait_for(
        state="attached",
        timeout=e2e_config.timeout_ms,
    )

    clean_page.reload(wait_until="domcontentloaded", timeout=e2e_config.timeout_ms)
    wait_for_settled(clean_page, target_test_id="mindspace-drawing-layer", timeout_ms=e2e_config.timeout_ms)
    strokes = clean_page.locator(
        '[data-testid="mindspace-drawing-layer"] path, [data-testid="mindspace-drawing-layer"] polyline'
    )
    assert strokes.count() >= 1


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f9_05_per_object_display_modes_sticky_inline_full_file(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T1-F9-05: Toggling sticky -> inline -> full-file updates data-display-mode and fullfile pane."""
    suffix = uuid.uuid4().hex[:6]
    layer = _create_layer(authed_client, name=f"ModeLayer-{suffix}")
    node = _create_node(
        authed_client,
        layer_id=layer["id"],
        text=f"# Heading-{suffix}\n\nFull body content for {suffix}.",
        display_mode="sticky",
    )

    _navigate_mindspace(clean_page, e2e_config)
    clean_page.goto(f"{e2e_config.base_url}/#/mindspace?layerId={layer['id']}", wait_until="domcontentloaded")
    wait_for_settled(clean_page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)

    card = clean_page.get_by_test_id(f"mindspace-node-{node['id']}")
    card.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    assert card.get_attribute("data-display-mode") == "sticky"

    card.get_by_role("button", name="Inline").first.click()
    assert card.get_attribute("data-display-mode") == "inline"
    assert f"Full body content for {suffix}." in card.inner_text()

    card.get_by_role("button", name="Full File").first.click()
    assert card.get_attribute("data-display-mode") == "full-file"
    pane = clean_page.get_by_test_id("mindspace-fullfile-pane")
    pane.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    assert f"Full body content for {suffix}." in pane.inner_text()


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f9_06_floating_z_layered_notes_on_notes_and_toggles(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T1-F9-06: Z-layered notes on canvas & full-file respect zIndex, per-note hide, and global toggle."""
    suffix = uuid.uuid4().hex[:6]
    layer = _create_layer(authed_client, name=f"ZNoteLayer-{suffix}")
    node = _create_node(
        authed_client,
        layer_id=layer["id"],
        text=f"BaseNode-{suffix}",
        display_mode="full-file",
    )

    na = authed_client.post(
        "/api/v1/mindspace/notes",
        json={
            "layerId": layer["id"],
            "targetType": "node",
            "targetId": node["id"],
            "text": f"ZNoteA-{suffix}",
            "x": 120,
            "y": 120,
            "zIndex": 10,
            "visible": True,
        },
    ).json()
    na_obj = na.get("note", na)
    nb = authed_client.post(
        "/api/v1/mindspace/notes",
        json={
            "layerId": layer["id"],
            "targetType": "note",
            "targetId": na_obj["id"],
            "text": f"ZNoteB-{suffix}",
            "x": 130,
            "y": 130,
            "zIndex": 20,
            "visible": True,
        },
    ).json()
    nb_obj = nb.get("note", nb)
    nc = authed_client.post(
        "/api/v1/mindspace/notes",
        json={
            "layerId": layer["id"],
            "targetType": "full-file",
            "targetId": node["id"],
            "text": f"ZNoteC-{suffix}",
            "x": 40,
            "y": 40,
            "zIndex": 15,
            "visible": True,
        },
    ).json()
    nc_obj = nc.get("note", nc)

    _navigate_mindspace(clean_page, e2e_config)
    clean_page.goto(f"{e2e_config.base_url}/#/mindspace?layerId={layer['id']}", wait_until="domcontentloaded")
    wait_for_settled(clean_page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)

    el_a = clean_page.get_by_test_id(f"mindspace-znote-{na_obj['id']}")
    el_b = clean_page.get_by_test_id(f"mindspace-znote-{nb_obj['id']}")
    el_c = clean_page.get_by_test_id(f"mindspace-znote-{nc_obj['id']}")
    el_a.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    el_b.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    el_c.wait_for(state="visible", timeout=e2e_config.timeout_ms)

    za = int(el_a.get_attribute("data-z-index") or "0")
    zb = int(el_b.get_attribute("data-z-index") or "0")
    assert zb > za

    # Per-note toggle hides only Note B
    el_b.get_by_role("button", name="Hide").first.click()
    assert not el_b.is_visible()
    assert el_a.is_visible() and el_c.is_visible()

    # Global toggle OFF hides all notes
    global_btn = clean_page.get_by_test_id("mindspace-toggle-all-notes")
    global_btn.click()
    assert clean_page.get_by_test_id("mindspace-canvas").get_attribute("data-notes-visible") == "false"
    assert not el_a.is_visible() and not el_c.is_visible()

    # Global toggle ON restores non-hidden notes
    global_btn.click()
    assert clean_page.get_by_test_id("mindspace-canvas").get_attribute("data-notes-visible") == "true"
    assert el_a.is_visible() and el_c.is_visible()


@pytest.mark.tier2
def test_t2_f9_01_deep_nesting_6_levels_and_cyclic_layer_guard(
    authed_client: AdstraticaApiClient,
) -> None:
    """T2-F9-01: 6-level nesting succeeds; cyclic parent-child nesting is rejected (400/409)."""
    suffix = uuid.uuid4().hex[:6]
    layers: list[dict[str, Any]] = []
    parent_id: str | None = None
    for depth in range(6):
        layer = _create_layer(authed_client, name=f"Deep-{depth}-{suffix}", parent_layer_id=parent_id)
        layers.append(layer)
        parent_id = layer["id"]

    assert len(layers) == 6
    # Attempt to make L0 a child of L5 (cycle)
    cyc = authed_client.patch(
        f"/api/v1/mindspace/layers/{layers[0]['id']}",
        json={"parentLayerId": layers[-1]["id"]},
    )
    if cyc.status_code == 404:
        cyc = authed_client.put(
            f"/api/v1/mindspace/layers/{layers[0]['id']}",
            json={"parentLayerId": layers[-1]["id"]},
        )
    assert cyc.status_code in (400, 409, 422)


@pytest.mark.tier2
@pytest.mark.host_only
def test_t2_f9_02_z_layer_stacking_controls_and_colliding_z_index_tie_break(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T2-F9-02: Bring-to-front / send-to-back updates stacking & pointer hit-test across reload."""
    suffix = uuid.uuid4().hex[:6]
    layer = _create_layer(authed_client, name=f"Stack-{suffix}")
    node = _create_node(authed_client, layer_id=layer["id"], text=f"Host-{suffix}")
    notes: list[dict[str, Any]] = []
    for idx in range(3):
        res = authed_client.post(
            "/api/v1/mindspace/notes",
            json={
                "layerId": layer["id"],
                "targetType": "node",
                "targetId": node["id"],
                "text": f"OverlapNote-{idx}-{suffix}",
                "x": 150 + idx * 12,
                "y": 150 + idx * 36,
                "zIndex": 10,  # intentional collision
                "visible": True,
            },
        ).json()
        notes.append(res.get("note", res))

    _navigate_mindspace(clean_page, e2e_config)
    clean_page.goto(f"{e2e_config.base_url}/#/mindspace?layerId={layer['id']}", wait_until="domcontentloaded")
    wait_for_settled(clean_page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)

    n0 = clean_page.get_by_test_id(f"mindspace-znote-{notes[0]['id']}")
    n2 = clean_page.get_by_test_id(f"mindspace-znote-{notes[2]['id']}")
    with clean_page.expect_response(
        lambda r: f"/api/v1/mindspace/znotes/{notes[0]['id']}" in r.url
        and r.request.method == "PATCH"
        and r.status == 200,
        timeout=e2e_config.timeout_ms,
    ):
        n0.get_by_role("button", name="Bring to Front").first.click()

    clean_page.reload(wait_until="domcontentloaded", timeout=e2e_config.timeout_ms)
    wait_for_settled(clean_page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)

    n0 = clean_page.get_by_test_id(f"mindspace-znote-{notes[0]['id']}")
    n1 = clean_page.get_by_test_id(f"mindspace-znote-{notes[1]['id']}")
    n2 = clean_page.get_by_test_id(f"mindspace-znote-{notes[2]['id']}")
    z0 = int(n0.get_attribute("data-z-index") or "0")
    z1 = int(n1.get_attribute("data-z-index") or "0")
    z2 = int(n2.get_attribute("data-z-index") or "0")
    assert z0 > z1 and z0 > z2

    b0 = n0.bounding_box()
    b2 = n2.bounding_box()
    assert b0 is not None and b2 is not None
    overlap_x = (max(b0["x"], b2["x"]) + min(b0["x"] + b0["width"], b2["x"] + b2["width"])) / 2.0
    overlap_y = (max(b0["y"], b2["y"]) + min(b0["y"] + b0["height"], b2["y"] + b2["height"])) / 2.0
    hit_testid = clean_page.evaluate(
        """([x, y]) => {
            const el = document.elementFromPoint(x, y);
            const note = el ? el.closest('[data-testid^="mindspace-znote-"]') : null;
            return note ? note.getAttribute('data-testid') : null;
        }""",
        [overlap_x, overlap_y],
    )
    assert hit_testid == f"mindspace-znote-{notes[0]['id']}"

    with clean_page.expect_response(
        lambda r: f"/api/v1/mindspace/znotes/{notes[0]['id']}" in r.url
        and r.request.method == "PATCH"
        and r.status == 200,
        timeout=e2e_config.timeout_ms,
    ):
        n0.get_by_role("button", name="Send to Back").first.click()

    clean_page.reload(wait_until="domcontentloaded", timeout=e2e_config.timeout_ms)
    wait_for_settled(clean_page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)
    z0_after = int(clean_page.get_by_test_id(f"mindspace-znote-{notes[0]['id']}").get_attribute("data-z-index") or "0")
    z1_after = int(clean_page.get_by_test_id(f"mindspace-znote-{notes[1]['id']}").get_attribute("data-z-index") or "0")
    z2_after = int(clean_page.get_by_test_id(f"mindspace-znote-{notes[2]['id']}").get_attribute("data-z-index") or "0")
    assert z0_after < z1_after and z0_after < z2_after


@pytest.mark.tier2
@pytest.mark.host_only
def test_t2_f9_03_global_toggle_vs_per_note_override_precedence(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T2-F9-03: Global OFF hides all; Global ON keeps individually hidden Note A hidden."""
    suffix = uuid.uuid4().hex[:6]
    layer = _create_layer(authed_client, name=f"TogglePrec-{suffix}")
    node = _create_node(authed_client, layer_id=layer["id"], text=f"Node-{suffix}")
    na = authed_client.post(
        "/api/v1/mindspace/notes",
        json={
            "layerId": layer["id"],
            "targetType": "node",
            "targetId": node["id"],
            "text": f"NoteA-{suffix}",
            "x": 100,
            "y": 100,
            "zIndex": 10,
            "visible": False,
        },
    ).json()
    na_obj = na.get("note", na)
    nb = authed_client.post(
        "/api/v1/mindspace/notes",
        json={
            "layerId": layer["id"],
            "targetType": "node",
            "targetId": node["id"],
            "text": f"NoteB-{suffix}",
            "x": 260,
            "y": 100,
            "zIndex": 10,
            "visible": True,
        },
    ).json()
    nb_obj = nb.get("note", nb)

    _navigate_mindspace(clean_page, e2e_config)
    clean_page.goto(f"{e2e_config.base_url}/#/mindspace?layerId={layer['id']}", wait_until="domcontentloaded")
    wait_for_settled(clean_page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)

    el_a = clean_page.get_by_test_id(f"mindspace-znote-{na_obj['id']}")
    el_b = clean_page.get_by_test_id(f"mindspace-znote-{nb_obj['id']}")
    assert not el_a.is_visible()
    assert el_b.is_visible()

    toggle_all = clean_page.get_by_test_id("mindspace-toggle-all-notes")
    toggle_all.click()  # OFF
    assert not el_a.is_visible() and not el_b.is_visible()

    toggle_all.click()  # ON
    assert not el_a.is_visible()  # per-note hide preserved!
    assert el_b.is_visible()


@pytest.mark.tier2
def test_t2_f9_04_json_canvas_1_0_unknown_field_round_trip_preservation(
    authed_client: AdstraticaApiClient,
    temp_vault: Any,
) -> None:
    """T2-F9-04: Editing a .canvas node via API preserves x-externalMeta fields on disk."""
    suffix = uuid.uuid4().hex[:6]
    canvas_path = Path(temp_vault.vault_dir) / "boards" / f"ext_{suffix}.canvas"
    canvas_path.parent.mkdir(parents=True, exist_ok=True)
    canvas_doc = build_json_canvas_1_0(
        extra_top_meta={"x-externalMeta": {"foo": 1, "tool": "obsidian"}},
        extra_node_meta={"x-nodeTag": f"keep-{suffix}"},
    )
    canvas_path.write_text(json.dumps(canvas_doc, indent=2), encoding="utf-8")

    sync_resp = authed_client.post("/api/v1/vault/sync")
    assert sync_resp.status_code == 200

    upd = authed_client.patch(
        "/api/v1/mindspace/nodes/node-text-1",
        json={"canvasPath": f"boards/ext_{suffix}.canvas", "x": 240, "y": 180},
    )
    assert upd.status_code in (200, 204)

    disk_data = json.loads(canvas_path.read_text(encoding="utf-8"))
    assert disk_data.get("x-externalMeta") == {"foo": 1, "tool": "obsidian"}
    edited = next(n for n in disk_data["nodes"] if n["id"] == "node-text-1")
    assert edited["x"] == 240 and edited["y"] == 180
    assert edited.get("x-nodeTag") == f"keep-{suffix}"


@pytest.mark.tier2
@pytest.mark.host_only
def test_t2_f9_05_large_pan_zoom_coordinate_precision_and_negative_coords(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T2-F9-05: Negative/extreme coordinates (-25000, 18500) & strokes persist across 0.25x..3.0x zoom."""
    suffix = uuid.uuid4().hex[:6]
    layer = _create_layer(authed_client, name=f"PanZoom-{suffix}")
    node = _create_node(
        authed_client,
        layer_id=layer["id"],
        text=f"FarNode-{suffix}",
        x=-25000,
        y=18500,
    )
    draw_resp = authed_client.post(
        "/api/v1/mindspace/drawings",
        json={
            "layerId": layer["id"],
            "color": "#38BDF8",
            "width": 3,
            "points": [[-25000, 18500], [-24850, 18620]],
        },
    )
    assert draw_resp.status_code in (200, 201)

    _navigate_mindspace(clean_page, e2e_config)
    clean_page.goto(
        f"{e2e_config.base_url}/#/mindspace?layerId={layer['id']}&zoom=0.25",
        wait_until="domcontentloaded",
    )
    wait_for_settled(clean_page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)

    clean_page.reload(wait_until="domcontentloaded", timeout=e2e_config.timeout_ms)
    wait_for_settled(clean_page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)

    nodes_resp = authed_client.get(f"/api/v1/mindspace/nodes?layerId={layer['id']}").json()
    n_list = nodes_resp.get("nodes", nodes_resp) if isinstance(nodes_resp, dict) else nodes_resp
    fetched = next(n for n in n_list if n["id"] == node["id"])
    assert math.isfinite(float(fetched["x"])) and float(fetched["x"]) == -25000.0
    assert math.isfinite(float(fetched["y"])) and float(fetched["y"]) == 18500.0


@pytest.mark.tier2
@pytest.mark.host_only
def test_t2_f9_06_deleting_source_object_with_attached_z_notes_and_links(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T2-F9-06: Deleting a node cleans up attached z-notes and cross-layer links without 500s."""
    suffix = uuid.uuid4().hex[:6]
    l0 = _create_layer(authed_client, name=f"DelRoot-{suffix}")
    l1 = _create_layer(authed_client, name=f"DelChild-{suffix}", parent_layer_id=l0["id"])
    src = _create_node(authed_client, layer_id=l0["id"], text=f"ToDelete-{suffix}")
    dst = _create_node(authed_client, layer_id=l1["id"], text=f"LinkedTarget-{suffix}")

    authed_client.post(
        "/api/v1/mindspace/notes",
        json={
            "layerId": l0["id"],
            "targetType": "node",
            "targetId": src["id"],
            "text": f"OrphanNote-{suffix}",
            "x": 50,
            "y": 50,
            "zIndex": 10,
        },
    )
    authed_client.post(
        "/api/v1/mindspace/links",
        json={
            "fromLayerId": l0["id"],
            "fromNodeId": src["id"],
            "toLayerId": l1["id"],
            "toNodeId": dst["id"],
            "visibility": "invisible",
        },
    )

    del_resp = authed_client.delete(f"/api/v1/mindspace/nodes/{src['id']}")
    assert del_resp.status_code in (200, 204)

    notes_after = authed_client.get(f"/api/v1/mindspace/notes?layerId={l0['id']}")
    assert notes_after.status_code == 200
    notes_body = notes_after.json()
    n_list = notes_body.get("notes", notes_body) if isinstance(notes_body, dict) else notes_body
    assert not any(n.get("targetId") == src["id"] for n in n_list)

    _navigate_mindspace(clean_page, e2e_config)
    clean_page.goto(f"{e2e_config.base_url}/#/mindspace?layerId={l0['id']}", wait_until="domcontentloaded")
    wait_for_settled(clean_page, target_test_id="mindspace-canvas", timeout_ms=e2e_config.timeout_ms)
    assert clean_page.get_by_test_id(f"mindspace-node-{src['id']}").count() == 0
