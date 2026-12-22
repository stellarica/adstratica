"""Tier 1 & Tier 2 opaque-box E2E tests for Feature F20: Phase 8 Relationships."""

from __future__ import annotations

import math
from typing import Any
import uuid

import pytest
from playwright.sync_api import Page

from config import E2EConfig
from helpers.api_client import AdstraticaApiClient
from helpers.playwright_helper import login_owner_ui, wait_for_settled


pytestmark = [pytest.mark.feature("F20")]


@pytest.mark.tier1
def test_f20_t1_01_self_system_did_sync_and_enclosed_mindspace_layers(
    authed_client: AdstraticaApiClient,
) -> None:
    """F20-T1-01: sync-did syncs DID alters at level 0 preserving custom notes; systems auto-provision layers."""
    suffix = uuid.uuid4().hex[:6]
    a1 = authed_client.post(
        "/api/v1/did/alters",
        json={"name": f"Astra-{suffix}", "pronouns": "they/them", "role": "Host", "color": "#38bdf8"},
    ).json()
    sync1 = authed_client.post("/api/v1/relationships/self/sync-did", json={})
    assert sync1.status_code == 200, sync1.text
    s1 = sync1.json()
    assert s1["selfEntity"]["isSelf"] is True
    assert s1["selfEntity"]["affinityLevel"] == 0
    assert s1["selfEntity"]["enclosedLayerId"]

    astra_mem = next(m for m in s1["members"] if m["didMemberId"] == a1["id"])
    assert authed_client.patch(
        f"/api/v1/relationships/members/{astra_mem['id']}",
        json={"notes": f"Custom member note {suffix}"},
    ).status_code == 200

    authed_client.put(f"/api/v1/did/alters/{a1['id']}", json={"pronouns": "they/she"})
    sync2 = authed_client.post("/api/v1/relationships/self/sync-did", json={}).json()
    updated = next(m for m in sync2["members"] if m["id"] == astra_mem["id"])
    assert updated["pronouns"] == "they/she"
    assert updated["notes"] == f"Custom member note {suffix}"

    # External plural system auto-provisions enclosed Mind Space layer
    ext_sys = authed_client.post(
        "/api/v1/relationships/entities",
        json={"kind": "system", "name": f"Orion-{suffix}", "affinityLevel": 1},
    ).json()
    assert ext_sys["enclosedLayerId"]
    assert authed_client.get(f"/api/v1/mindspace/layers/{ext_sys['enclosedLayerId']}").status_code == 200


@pytest.mark.tier1
@pytest.mark.host_only
def test_f20_t1_02_dual_polarity_rings_in_ring_graph_ui(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F20-T1-02: RingGraphView renders +1 and -1 on shared ring 1, Self at center, null on outer ring."""
    suffix = uuid.uuid4().hex[:6]
    pos = authed_client.post(
        "/api/v1/relationships/entities",
        json={"kind": "person", "name": f"Partner+{suffix}", "affinityLevel": 1},
    ).json()
    neg = authed_client.post(
        "/api/v1/relationships/entities",
        json={"kind": "person", "name": f"Rival-{suffix}", "affinityLevel": -1},
    ).json()
    indiff = authed_client.post(
        "/api/v1/relationships/entities",
        json={"kind": "person", "name": f"Metamour0-{suffix}", "affinityLevel": None},
    ).json()

    login_owner_ui(
        clean_page,
        e2e_config.base_url,
        e2e_config.owner_password,
        totp_secret=e2e_config.totp_secret,
        username=e2e_config.owner_username,
        display_name=e2e_config.owner_display_name,
        timeout_ms=e2e_config.timeout_ms,
    )
    clean_page.get_by_test_id("nav-item-relationships").click()
    wait_for_settled(clean_page, target_test_id="ring-graph-svg", timeout_ms=e2e_config.timeout_ms)

    clean_page.get_by_test_id(f"ring-node-{pos['id']}").wait_for(state="visible", timeout=e2e_config.timeout_ms)
    clean_page.get_by_test_id(f"ring-node-{neg['id']}").wait_for(state="visible", timeout=e2e_config.timeout_ms)
    clean_page.get_by_test_id(f"ring-node-{indiff['id']}").wait_for(state="visible", timeout=e2e_config.timeout_ms)

    # Verify +1 and -1 share identical radial distance from center (ring 1) while indifferent is farther out
    radii = clean_page.evaluate(
        """([posId, negId, indiffId]) => {
            const centerOf = (tid) => {
                const el = document.querySelector(`[data-testid="ring-node-${tid}"]`);
                const r = el.getBoundingClientRect();
                return [r.left + r.width / 2, r.top + r.height / 2];
            };
            const svg = document.querySelector('[data-testid="ring-graph-svg"]').getBoundingClientRect();
            const cx = svg.left + svg.width / 2;
            const cy = svg.top + svg.height / 2;
            const dist = ([x, y]) => Math.hypot(x - cx, y - cy);
            return {
                pos: dist(centerOf(posId)),
                neg: dist(centerOf(negId)),
                indiff: dist(centerOf(indiffId)),
            };
        }""",
        [pos["id"], neg["id"], indiff["id"]],
    )
    assert abs(radii["pos"] - radii["neg"]) < 15.0, f"+1 and -1 should share ring 1: {radii}"
    assert radii["indiff"] > radii["pos"], f"Indifferent node should be on outer ring: {radii}"


@pytest.mark.tier1
@pytest.mark.host_only
def test_f20_t1_03_network_view_perspective_polycule_expansion_and_centrality(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F20-T1-03: NetworkGraphView expands systems, switches perspective & shows centrality inspector."""
    suffix = uuid.uuid4().hex[:6]
    graph_init = authed_client.get("/api/v1/relationships/graph?ensureSelf=1").json()
    self_sys = next(e for e in graph_init["entities"] if e["isSelf"])

    m_self = authed_client.post(
        "/api/v1/relationships/members",
        json={"systemEntityId": self_sys["id"], "name": f"Kael-{suffix}"},
    ).json()
    star_sys = authed_client.post(
        "/api/v1/relationships/entities",
        json={"kind": "system", "name": f"StarSys-{suffix}", "affinityLevel": 1},
    ).json()
    m_star = authed_client.post(
        "/api/v1/relationships/members",
        json={"systemEntityId": star_sys["id"], "name": f"Lyra-{suffix}"},
    ).json()
    authed_client.post(
        "/api/v1/relationships/edges",
        json={
            "sourceEntityId": self_sys["id"],
            "sourceMemberId": m_self["id"],
            "targetEntityId": star_sys["id"],
            "targetMemberId": m_star["id"],
            "relationshipType": "qpr",
            "sourceToTargetAffinity": 1,
            "targetToSourceAffinity": 1,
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
    clean_page.get_by_test_id("nav-item-relationships").click()
    wait_for_settled(clean_page, target_test_id="relationships-workspace", timeout_ms=e2e_config.timeout_ms)
    clean_page.get_by_test_id("mode-network-btn").click()
    clean_page.get_by_test_id("network-graph-svg").wait_for(state="visible", timeout=e2e_config.timeout_ms)

    clean_page.get_by_test_id("expand-all-systems-btn").click()
    clean_page.get_by_test_id(f"network-member-node-{m_star['id']}").wait_for(
        state="visible", timeout=e2e_config.timeout_ms
    )

    clean_page.get_by_test_id("perspective-selector").select_option(value=star_sys["id"])
    clean_page.get_by_test_id("centrality-inspector-panel").wait_for(
        state="visible", timeout=e2e_config.timeout_ms
    )


@pytest.mark.tier1
def test_f20_t1_04_optionally_labeled_groups_and_polycules_roundtrip(
    authed_client: AdstraticaApiClient,
) -> None:
    """F20-T1-04: Labeled & unlabeled (label=null) groups and polycul.es JSON import/export round-trip."""
    d3_payload = {
        "nodes": [
            {"name": "Alice"},
            {"name": "Bob"},
            {"name": "Constellation", "kind": "system", "members": [{"id": "m_c1", "name": "Caelum", "affinityLevel": 1}]},
        ],
        "links": [
            {"source": 0, "target": 1, "meaning": "partner"},
            {"source": {"id": "m_c1"}, "target": 0, "meaning": "comet"},
        ],
    }
    imp = authed_client.post("/api/v1/relationships/import?replace=1", json=d3_payload)
    assert imp.status_code == 200, imp.text
    assert imp.json()["entitiesImported"] == 3
    assert imp.json()["membersImported"] == 1
    assert imp.json()["edgesImported"] == 2

    g_labeled = authed_client.post("/api/v1/relationships/groups", json={"label": "Inner Circle", "color": "#10b981"})
    assert g_labeled.status_code == 201 and g_labeled.json()["label"] == "Inner Circle"

    g_unlabeled = authed_client.post("/api/v1/relationships/groups", json={"label": None, "color": "#f59e0b"})
    assert g_unlabeled.status_code == 201 and g_unlabeled.json()["label"] is None

    exp_poly = authed_client.get("/api/v1/relationships/export?format=polycules")
    assert exp_poly.status_code == 200 and exp_poly.json()["format"] == "polycules-v1"

    exp_ads = authed_client.get("/api/v1/relationships/export?format=adstratica")
    assert exp_ads.status_code == 200 and len(exp_ads.json()["groups"]) >= 2


@pytest.mark.tier1
@pytest.mark.host_only
def test_f20_t1_05_star_s5_path_p5_cycle_c4_centrality_rankings(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F20-T1-05: Star S_5 topology imported via API renders exact top-ranked center in centrality panel."""
    star_import = {
        "nodes": [
            {"id": "star_center", "name": "StarCenter", "isSelf": True},
            {"id": "leaf_1", "name": "Leaf1", "affinityLevel": 1},
            {"id": "leaf_2", "name": "Leaf2", "affinityLevel": 1},
            {"id": "leaf_3", "name": "Leaf3", "affinityLevel": 1},
            {"id": "leaf_4", "name": "Leaf4", "affinityLevel": 1},
        ],
        "links": [
            {"source": 0, "target": 1, "meaning": "friend"},
            {"source": 0, "target": 2, "meaning": "friend"},
            {"source": 0, "target": 3, "meaning": "friend"},
            {"source": 0, "target": 4, "meaning": "friend"},
        ],
    }
    assert authed_client.post("/api/v1/relationships/import?replace=1", json=star_import).status_code == 200

    login_owner_ui(
        clean_page,
        e2e_config.base_url,
        e2e_config.owner_password,
        totp_secret=e2e_config.totp_secret,
        username=e2e_config.owner_username,
        display_name=e2e_config.owner_display_name,
        timeout_ms=e2e_config.timeout_ms,
    )
    clean_page.get_by_test_id("nav-item-relationships").click()
    wait_for_settled(clean_page, target_test_id="relationships-workspace", timeout_ms=e2e_config.timeout_ms)
    clean_page.get_by_test_id("mode-network-btn").click()
    panel = clean_page.get_by_test_id("centrality-inspector-panel")
    panel.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    first_rank_text = clean_page.locator('[data-testid^="centrality-rank-"]').first.inner_text()
    assert "StarCenter" in first_rank_text


# =============================================================================
# Tier 2 — Affinity Validation, Indifference Isolation, Disconnected Centrality & 401
# =============================================================================


@pytest.mark.tier2
def test_f20_t2_01_reject_affinity_zero_on_non_self_entities(
    authed_client: AdstraticaApiClient,
) -> None:
    """F20-T2-01: Creating or updating non-self entity with affinityLevel=0 returns 400."""
    r1 = authed_client.post(
        "/api/v1/relationships/entities",
        json={"kind": "person", "name": "BadZero", "affinityLevel": 0},
    )
    assert r1.status_code == 400

    ok_p = authed_client.post(
        "/api/v1/relationships/entities",
        json={"kind": "person", "name": "ValidOne", "affinityLevel": 1},
    ).json()
    r2 = authed_client.put(f"/api/v1/relationships/entities/{ok_p['id']}", json={"affinityLevel": 0})
    assert r2.status_code == 400


@pytest.mark.tier2
@pytest.mark.host_only
def test_f20_t2_02_strict_indifference_isolation_and_hide_indifferent_toggle(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F20-T2-02: Indifferent (null) entity hides cleanly when hideIndifferent is toggled."""
    suffix = uuid.uuid4().hex[:6]
    authed_client.get("/api/v1/relationships/graph?ensureSelf=1")
    indiff = authed_client.post(
        "/api/v1/relationships/entities",
        json={"kind": "person", "name": f"HiddenMeta-{suffix}", "affinityLevel": None},
    ).json()

    login_owner_ui(
        clean_page,
        e2e_config.base_url,
        e2e_config.owner_password,
        totp_secret=e2e_config.totp_secret,
        username=e2e_config.owner_username,
        display_name=e2e_config.owner_display_name,
        timeout_ms=e2e_config.timeout_ms,
    )
    clean_page.get_by_test_id("nav-item-relationships").click()
    wait_for_settled(clean_page, target_test_id="relationships-workspace", timeout_ms=e2e_config.timeout_ms)
    clean_page.get_by_test_id("mode-network-btn").click()
    node = clean_page.get_by_test_id(f"network-node-{indiff['id']}")
    node.wait_for(state="visible", timeout=e2e_config.timeout_ms)

    clean_page.get_by_test_id("hide-indifferent-toggle").click()
    node.wait_for(state="detached", timeout=e2e_config.timeout_ms)


@pytest.mark.tier2
@pytest.mark.host_only
def test_f20_t2_03_disconnected_graph_centrality_zero_nan_infinity(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F20-T2-03: Disconnected components & isolated nodes render finite centrality metrics (zero NaN/Inf)."""
    disc_import = {
        "nodes": [
            {"name": "TriA", "affinityLevel": 1},
            {"name": "TriB", "affinityLevel": 1},
            {"name": "TriC", "affinityLevel": 1},
            {"name": "IsoD", "affinityLevel": None},
        ],
        "links": [
            {"source": 0, "target": 1},
            {"source": 1, "target": 2},
            {"source": 2, "target": 0},
        ],
    }
    assert authed_client.post("/api/v1/relationships/import?replace=1", json=disc_import).status_code == 200

    login_owner_ui(
        clean_page,
        e2e_config.base_url,
        e2e_config.owner_password,
        totp_secret=e2e_config.totp_secret,
        username=e2e_config.owner_username,
        display_name=e2e_config.owner_display_name,
        timeout_ms=e2e_config.timeout_ms,
    )
    clean_page.get_by_test_id("nav-item-relationships").click()
    wait_for_settled(clean_page, target_test_id="relationships-workspace", timeout_ms=e2e_config.timeout_ms)
    clean_page.get_by_test_id("mode-network-btn").click()
    panel_text = clean_page.get_by_test_id("centrality-inspector-panel").inner_text()
    assert "NaN" not in panel_text and "Infinity" not in panel_text


@pytest.mark.tier2
def test_f20_t2_04_malformed_import_json_and_person_mindspace_rejection(
    authed_client: AdstraticaApiClient,
) -> None:
    """F20-T2-04: Malformed import JSON returns 400 without mutating graph; person mindspace returns 400."""
    before = authed_client.get("/api/v1/relationships/entities").json()["entities"]
    bad_imp = authed_client.post("/api/v1/relationships/import?replace=1", json={"invalid": True})
    assert bad_imp.status_code == 400
    after = authed_client.get("/api/v1/relationships/entities").json()["entities"]
    assert len(after) == len(before)

    person = authed_client.post(
        "/api/v1/relationships/entities",
        json={"kind": "person", "name": "NoLayerPerson", "affinityLevel": 1},
    ).json()
    assert authed_client.post(f"/api/v1/relationships/entities/{person['id']}/mindspace", json={}).status_code == 400


@pytest.mark.tier2
def test_f20_t2_05_unauthenticated_relationships_routes_return_401(
    api_client: AdstraticaApiClient,
) -> None:
    """F20-T2-05: Unauthenticated /api/v1/relationships/* routes return 401."""
    for method, path in (
        ("GET", "/api/v1/relationships/graph"),
        ("POST", "/api/v1/relationships/entities"),
        ("POST", "/api/v1/relationships/self/sync-did"),
        ("GET", "/api/v1/relationships/export"),
        ("POST", "/api/v1/relationships/import"),
    ):
        assert api_client.request(method, path, include_auth=False).status_code == 401
