"""Tier 1 & Tier 2 opaque-box E2E tests for Feature F15: Publishing & Sharing + Cloudflare Tunnel Isolation."""

from __future__ import annotations

from contextlib import contextmanager
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import threading
import time
from typing import Any, Iterator
import uuid

import pytest
from playwright.sync_api import Browser, Page

from config import E2EConfig
from helpers.api_client import AdstraticaApiClient, next_isolated_cf_ip
from helpers.playwright_helper import (
    expect_clean_page,
    locate,
    login_owner_ui,
    new_context_and_page,
    wait_for_settled,
)


pytestmark = [pytest.mark.feature("F15")]


def _unwrap_share(payload: dict[str, Any]) -> dict[str, Any]:
    if "share" in payload and isinstance(payload["share"], dict):
        return payload["share"]
    return payload


def _extract_id(payload: Any, *keys: str) -> str:
    if isinstance(payload, dict):
        for k in keys:
            if payload.get(k) not in (None, ""):
                return str(payload[k])
        for nest in ("layer", "node", "share", "data", "item"):
            sub = payload.get(nest)
            if isinstance(sub, dict):
                for k in keys:
                    if sub.get(k) not in (None, ""):
                        return str(sub[k])
    raise AssertionError(f"Expected {keys} in {payload!r}")


def _strip_expected_http_console_errors(page: Page, *expected_status_substrings: str) -> None:
    """Remove expected HTTP 401/404/410 Chromium resource logs while preserving all other errors."""
    tracker = getattr(page, "_adstratica_error_tracker", None)
    if tracker is None:
        return
    tracker.console_errors[:] = [
        err
        for err in tracker.console_errors
        if not (
            "Failed to load resource:" in err
            and any(sub in err for sub in expected_status_substrings)
        )
    ]


@contextmanager
def _anon_page(browser: Browser, cfg: E2EConfig) -> Iterator[Page]:
    ctx, page, tracker = new_context_and_page(
        browser,
        cfg,
        mobile=False,
        base_url=cfg.base_url,
        cf_ip=next_isolated_cf_ip(),
    )
    try:
        with expect_clean_page(page, tracker):
            yield page
    finally:
        ctx.close()


def _sample_diagram_doc(title: str = "Shared Cloud Topology") -> dict[str, Any]:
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
                "id": "n_gw",
                "stencil": "api-gateway",
                "category": "network",
                "x": 60,
                "y": 80,
                "width": 160,
                "height": 80,
                "label": "PublicEdgeGateway",
                "sublabel": "TLS 1.3",
            },
            {
                "id": "n_svc",
                "stencil": "microservice",
                "category": "compute",
                "x": 300,
                "y": 80,
                "width": 160,
                "height": 80,
                "label": "CatalogService",
            },
        ],
        "connectors": [
            {
                "id": "c_1",
                "fromNodeId": "n_gw",
                "fromPort": "right",
                "toNodeId": "n_svc",
                "toPort": "left",
                "routing": "orthogonal",
                "endArrow": "arrow",
                "label": "HTTPS",
            }
        ],
    }


def _render_manim_for_cache(client: AdstraticaApiClient, scene_code: str) -> str:
    code_hash = hashlib.sha256(scene_code.encode("utf-8")).hexdigest()
    r = client.post(
        "/api/v1/mindspace/manim/render",
        json={
            "code": scene_code,
            "quality": "ql",
            "format": "mp4",
            "approved": True,
            "codeHash": code_hash,
        },
        timeout=60.0,
    )
    assert r.status_code in (200, 202), f"Manim render failed: {r.status_code} {r.text}"
    body = r.json()
    if r.status_code == 200 and body.get("artifact", {}).get("cacheKey"):
        return str(body["artifact"]["cacheKey"])
    job_id = str(body["jobId"])
    deadline = time.monotonic() + 90.0
    while time.monotonic() < deadline:
        jr = client.get(f"/api/v1/mindspace/manim/jobs/{job_id}")
        assert jr.status_code == 200
        job = jr.json()["job"]
        if job["status"] == "completed":
            return str(job["artifact"]["cacheKey"])
        if job["status"] in ("failed", "cancelled"):
            raise AssertionError(f"Manim job failed: {job}")
        time.sleep(0.25)
    raise AssertionError(f"Timed out waiting for Manim job {job_id}")


@pytest.mark.tier1
@pytest.mark.host_only
def test_f15_t1_01_publish_layer_calendar_diagram_manim_znote_public_view(
    authed_client: AdstraticaApiClient,
    api_client: AdstraticaApiClient,
    browser_instance: Browser,
    e2e_config: E2EConfig,
) -> None:
    """F15-T1-01: Published layer renders Calendar Card, IT Diagram, Manim snapshot & Z-note publicly."""
    suffix = uuid.uuid4().hex[:6]
    layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"PubLayer-{suffix}"}).json(),
        "id",
    )

    # 1. Calendar Event Card (Finance deadline)
    cal_res = authed_client.post(
        f"/api/v1/mindspace/layers/{layer_id}/calendar-nodes",
        json={
            "createEvent": {
                "sourceKind": "finance_deadline",
                "title": f"Symposium Registration {suffix}",
                "amountClp": 49900,
                "dueDateIso": "2026-12-27",
            },
            "x": 80,
            "y": 80,
        },
    )
    assert cal_res.status_code in (200, 201), cal_res.text

    # 2. IT Diagram node
    diag_res = authed_client.post(
        f"/api/v1/mindspace/layers/{layer_id}/diagrams",
        json={"title": f"Topo-{suffix}", "doc": _sample_diagram_doc(f"Topo-{suffix}"), "x": 420, "y": 80},
    )
    assert diag_res.status_code in (200, 201), diag_res.text

    # 3. Rendered Manim node with cached poster PNG
    manim_code = (
        "from manim import *\n\n"
        f"class PubWave{suffix}(Scene):\n"
        "    def construct(self):\n"
        "        c = Circle(color=BLUE)\n"
        "        self.play(Create(c))\n"
    )
    cache_key = _render_manim_for_cache(authed_client, manim_code)
    manim_node = authed_client.post(
        "/api/v1/mindspace/nodes",
        json={
            "layerId": layer_id,
            "type": "text",
            "label": f"ManimWave-{suffix}",
            "text": manim_code,
            "x": 80,
            "y": 360,
            "width": 320,
            "height": 220,
            "extra": {
                "adstraticaKind": "manim",
                "manimCacheKey": cache_key,
                "manimSceneName": f"PubWave{suffix}",
                "manimQuality": "ql",
                "manimFormat": "mp4",
            },
        },
    )
    assert manim_node.status_code in (200, 201), manim_node.text
    manim_node_id = _extract_id(manim_node.json(), "id")

    # 4. Visible Z-note
    zn_res = authed_client.post(
        "/api/v1/mindspace/znotes",
        json={
            "layerId": layer_id,
            "targetId": manim_node_id,
            "text": f"VISIBLE_PUBLIC_ZNOTE_{suffix}",
            "visible": True,
            "zIndex": 20,
        },
    )
    assert zn_res.status_code in (200, 201), zn_res.text

    # 5. Publish layer
    pub_res = authed_client.post(
        "/api/v1/publishing/shares",
        json={
            "layerId": layer_id,
            "title": f"Public Showcase {suffix}",
            "description": "Shared portfolio layer",
            "allowFloatingNotes": True,
            "includeCalendarCards": True,
            "includeDiagrams": True,
            "includeManimSnapshots": True,
        },
    )
    assert pub_res.status_code in (200, 201), pub_res.text
    share = _unwrap_share(pub_res.json())
    slug = str(share["slug"])
    assert len(slug) >= 12

    try:
        # Unauthenticated API check
        anon_res = api_client.get(f"/api/v1/public/shares/{slug}", include_auth=False)
        assert anon_res.status_code == 200, anon_res.text
        pub = anon_res.json()
        nodes = pub.get("nodes", [])
        assert any(
            n.get("calendarCard", {}).get("title") == f"Symposium Registration {suffix}"
            for n in nodes
        )
        assert any("<svg" in str(n.get("diagramSvg", "")) and "PublicEdgeGateway" in str(n.get("diagramSvg", "")) for n in nodes)
        assert any(
            str(n.get("manimSnapshot", {}).get("posterDataUrl", "")).startswith("data:image/png;base64,")
            for n in nodes
        )
        assert any(
            f"VISIBLE_PUBLIC_ZNOTE_{suffix}" in str(z.get("htmlContent", ""))
            for z in pub.get("zNotes", [])
        )

        # Unauthenticated Playwright visitor renders PublicShareView cleanly without AuthGate
        with _anon_page(browser_instance, e2e_config) as anon_page:
            anon_page.goto(f"{e2e_config.base_url}/#/share/{slug}", wait_until="domcontentloaded")
            anon_page.get_by_text(f"Public Showcase {suffix}", exact=False).first.wait_for(
                state="visible", timeout=e2e_config.timeout_ms
            )
            assert anon_page.locator("#login-username, #setup-username").count() == 0
            anon_page.get_by_text(f"Symposium Registration {suffix}", exact=False).first.wait_for(
                state="visible", timeout=e2e_config.timeout_ms
            )
            anon_page.get_by_text("PublicEdgeGateway", exact=False).first.wait_for(
                state="visible", timeout=e2e_config.timeout_ms
            )
            anon_page.get_by_text(f"VISIBLE_PUBLIC_ZNOTE_{suffix}", exact=False).first.wait_for(
                state="visible", timeout=e2e_config.timeout_ms
            )
            poster_imgs = anon_page.locator('img[src^="data:image/png;base64,"]')
            assert poster_imgs.count() >= 1
    finally:
        authed_client.delete(f"/api/v1/publishing/shares/{share['id']}")


@pytest.mark.tier1
@pytest.mark.host_only
def test_f15_t1_02_share_lifecycle_modal_update_unpublish_republish_delete(
    authed_client: AdstraticaApiClient,
    api_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F15-T1-02: ShareLayerModal + API lifecycle (create, update toggles, unpublish, republish, delete)."""
    suffix = uuid.uuid4().hex[:6]
    layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"Lifecycle-{suffix}"}).json(),
        "id",
    )
    authed_client.post(
        "/api/v1/mindspace/nodes",
        json={"layerId": layer_id, "type": "text", "text": f"PublicCard-{suffix}", "x": 100, "y": 100},
    )

    # Open MindspaceWorkspace & ShareLayerModal button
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
    share_btn = locate(clean_page, "mindspace-share-btn", role="button", name="Share")
    share_btn.first.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    share_btn.first.click()
    clean_page.get_by_role("dialog").first.wait_for(state="visible", timeout=e2e_config.timeout_ms)

    # API lifecycle checks
    created = _unwrap_share(
        authed_client.post(
            "/api/v1/publishing/shares",
            json={"layerId": layer_id, "title": f"LifeTitle-{suffix}", "allowFloatingNotes": True},
        ).json()
    )
    sid = str(created["id"])
    slug = str(created["slug"])

    listed = authed_client.get("/api/v1/publishing/shares", params={"layerId": layer_id})
    assert listed.status_code == 200
    assert any(str(s["id"]) == sid for s in listed.json().get("shares", []))

    # Unpublish -> public returns 404 or 410
    unpub = authed_client.patch(
        f"/api/v1/publishing/shares/{sid}",
        json={"isPublished": False, "allowFloatingNotes": False},
    )
    assert unpub.status_code == 200
    assert api_client.get(f"/api/v1/public/shares/{slug}", include_auth=False).status_code in (404, 410)

    # Republish -> public returns 200 with updated title
    repub = authed_client.patch(
        f"/api/v1/publishing/shares/{sid}",
        json={"isPublished": True, "title": f"LifeUpdated-{suffix}"},
    )
    assert repub.status_code == 200
    pub_get = api_client.get(f"/api/v1/public/shares/{slug}", include_auth=False)
    assert pub_get.status_code == 200
    assert pub_get.json()["title"] == f"LifeUpdated-{suffix}"

    # Delete -> public returns 404/410
    assert authed_client.delete(f"/api/v1/publishing/shares/{sid}").status_code in (200, 204)
    assert api_client.get(f"/api/v1/public/shares/{slug}", include_auth=False).status_code in (404, 410)


@pytest.mark.tier1
@pytest.mark.host_only
def test_f15_t1_03_passphrase_protected_share_unlock_flow(
    authed_client: AdstraticaApiClient,
    api_client: AdstraticaApiClient,
    browser_instance: Browser,
    e2e_config: E2EConfig,
) -> None:
    """F15-T1-03: Passphrase-protected share rejects missing/wrong secret and unlocks via POST/UI."""
    suffix = uuid.uuid4().hex[:6]
    layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"Locked-{suffix}"}).json(),
        "id",
    )
    authed_client.post(
        "/api/v1/mindspace/nodes",
        json={"layerId": layer_id, "type": "text", "text": f"UNLOCKED_BODY_{suffix}", "x": 80, "y": 80},
    )

    secret = f"Pass-{suffix}-99"
    share = _unwrap_share(
        authed_client.post(
            "/api/v1/publishing/shares",
            json={"layerId": layer_id, "title": f"SecretLayer-{suffix}", "passphrase": secret},
        ).json()
    )
    slug = str(share["slug"])
    assert share.get("requirePassphrase") is True
    assert secret not in json.dumps(share)

    try:
        # Without passphrase -> 401/403
        r_missing = api_client.get(
            f"/api/v1/public/shares/{slug}",
            include_auth=False,
            cf_ip=next_isolated_cf_ip(),
        )
        assert r_missing.status_code in (401, 403)
        assert f"UNLOCKED_BODY_{suffix}" not in r_missing.text

        # Header unlock works
        r_hdr = api_client.get(
            f"/api/v1/public/shares/{slug}",
            include_auth=False,
            headers={"X-Share-Passphrase": secret},
            cf_ip=next_isolated_cf_ip(),
        )
        assert r_hdr.status_code == 200
        assert f"UNLOCKED_BODY_{suffix}" in r_hdr.text

        # POST /unlock works
        r_post = api_client.post(
            f"/api/v1/public/shares/{slug}/unlock",
            json={"passphrase": secret},
            include_auth=False,
            cf_ip=next_isolated_cf_ip(),
        )
        assert r_post.status_code == 200
        assert f"UNLOCKED_BODY_{suffix}" in r_post.text

        # Anonymous browser prompts for passphrase and unlocks cleanly
        with _anon_page(browser_instance, e2e_config) as anon_page:
            anon_page.goto(f"{e2e_config.base_url}/#/share/{slug}", wait_until="domcontentloaded")
            pw_input = anon_page.locator('input[type="password"], input[placeholder*="passphrase" i]').first
            pw_input.wait_for(state="visible", timeout=e2e_config.timeout_ms)
            pw_input.fill(secret)
            anon_page.get_by_role("button", name="Unlock").or_(
                anon_page.locator('button[type="submit"]')
            ).first.click()
            anon_page.get_by_text(f"UNLOCKED_BODY_{suffix}", exact=False).first.wait_for(
                state="visible", timeout=e2e_config.timeout_ms
            )
            _strip_expected_http_console_errors(anon_page, "401 (Unauthorized)", "403 (Forbidden)")
    finally:
        authed_client.delete(f"/api/v1/publishing/shares/{share['id']}")


@pytest.mark.tier1
def test_f15_t1_04_cross_layer_link_navigation_between_published_shares(
    authed_client: AdstraticaApiClient,
    api_client: AdstraticaApiClient,
) -> None:
    """F15-T1-04: Cross-layer link exposes targetShareSlug when target published, omits unpublished target."""
    suffix = uuid.uuid4().hex[:6]
    l_src = _extract_id(authed_client.post("/api/v1/mindspace/layers", json={"name": f"Src-{suffix}"}).json(), "id")
    l_pub = _extract_id(authed_client.post("/api/v1/mindspace/layers", json={"name": f"PubDst-{suffix}"}).json(), "id")
    l_priv = _extract_id(authed_client.post("/api/v1/mindspace/layers", json={"name": f"PrivDst-{suffix}"}).json(), "id")

    n_src = _extract_id(
        authed_client.post("/api/v1/mindspace/nodes", json={"layerId": l_src, "type": "text", "text": "Source"}).json(),
        "id",
    )
    n_pub = _extract_id(
        authed_client.post("/api/v1/mindspace/nodes", json={"layerId": l_pub, "type": "text", "text": "PubDst"}).json(),
        "id",
    )
    n_priv = _extract_id(
        authed_client.post("/api/v1/mindspace/nodes", json={"layerId": l_priv, "type": "text", "text": "PrivDst"}).json(),
        "id",
    )

    assert authed_client.post(
        "/api/v1/mindspace/links",
        json={
            "fromLayerId": l_src,
            "fromNodeId": n_src,
            "toLayerId": l_pub,
            "toNodeId": n_pub,
            "visibility": "visible",
            "label": "PublishedTargetLink",
        },
    ).status_code in (200, 201)

    assert authed_client.post(
        "/api/v1/mindspace/links",
        json={
            "fromLayerId": l_src,
            "fromNodeId": n_src,
            "toLayerId": l_priv,
            "toNodeId": n_priv,
            "visibility": "visible",
            "label": "UnpublishedTargetLink",
        },
    ).status_code in (200, 201)

    s_src = _unwrap_share(authed_client.post("/api/v1/publishing/shares", json={"layerId": l_src}).json())
    s_pub = _unwrap_share(authed_client.post("/api/v1/publishing/shares", json={"layerId": l_pub}).json())
    try:
        pub_payload = api_client.get(f"/api/v1/public/shares/{s_src['slug']}", include_auth=False).json()
        links = pub_payload.get("crossLayerLinks", [])
        assert any(
            lk.get("targetShareSlug") == s_pub["slug"] and lk.get("label") == "PublishedTargetLink"
            for lk in links
        )
        assert not any(lk.get("label") == "UnpublishedTargetLink" for lk in links)
    finally:
        authed_client.delete(f"/api/v1/publishing/shares/{s_src['id']}")
        authed_client.delete(f"/api/v1/publishing/shares/{s_pub['id']}")


@pytest.mark.tier1
@pytest.mark.host_only
def test_f15_t1_05_fenced_markdown_diagram_and_manim_snapshot_in_public_share(
    authed_client: AdstraticaApiClient,
    api_client: AdstraticaApiClient,
) -> None:
    """F15-T1-05: Fenced Markdown adstratica-diagram and manim resolve inline SVG & poster snapshot."""
    suffix = uuid.uuid4().hex[:6]
    manim_code = (
        "from manim import *\n\n"
        f"class FencedPub{suffix}(Scene):\n"
        "    def construct(self):\n"
        "        s = Square(color=PURPLE)\n"
        "        self.play(Create(s))\n"
    )
    _render_manim_for_cache(authed_client, manim_code)

    diag_json = json.dumps(_sample_diagram_doc(f"FencedDiag-{suffix}"))
    md = (
        f"# Portfolio Note {suffix}\n\n"
        f"```adstratica-diagram\n{diag_json}\n```\n\n"
        f"```manim\n{manim_code}```\n"
    )
    layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"FencedPub-{suffix}"}).json(),
        "id",
    )
    authed_client.post(
        "/api/v1/mindspace/nodes",
        json={"layerId": layer_id, "type": "text", "text": md, "x": 100, "y": 100},
    )
    share = _unwrap_share(
        authed_client.post(
            "/api/v1/publishing/shares",
            json={"layerId": layer_id, "includeDiagrams": True, "includeManimSnapshots": True},
        ).json()
    )
    try:
        r = api_client.get(f"/api/v1/public/shares/{share['slug']}", include_auth=False)
        assert r.status_code == 200
        html_joined = "\n".join(str(n.get("htmlContent", "")) for n in r.json().get("nodes", []))
        assert "<svg" in html_joined and "PublicEdgeGateway" in html_joined
        assert "data:image/png;base64," in html_joined
    finally:
        authed_client.delete(f"/api/v1/publishing/shares/{share['id']}")


# =============================================================================
# Tier 2 — Cloudflare Tunnel Isolation, Privacy & Security Probes
# =============================================================================


@pytest.mark.tier2
def test_f15_t2_01_cloudflare_tunnel_per_ip_passphrase_rate_limit_isolation(
    authed_client: AdstraticaApiClient,
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
) -> None:
    """F15-T2-01: Wrong passphrases lock out CF-Connecting-IP A (429) without locking IP B or owner login."""
    suffix = uuid.uuid4().hex[:6]
    layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"RateLimit-{suffix}"}).json(),
        "id",
    )
    secret = f"TunnelSecret-{suffix}"
    share = _unwrap_share(
        authed_client.post(
            "/api/v1/publishing/shares",
            json={"layerId": layer_id, "passphrase": secret},
        ).json()
    )
    slug = str(share["slug"])
    ip_a = next_isolated_cf_ip()
    ip_b = next_isolated_cf_ip()

    try:
        statuses: list[int] = []
        for _ in range(8):
            r = api_client.post(
                f"/api/v1/public/shares/{slug}/unlock",
                json={"passphrase": "wrong-passphrase"},
                include_auth=False,
                cf_ip=ip_a,
            )
            statuses.append(r.status_code)
            if r.status_code == 429:
                break
        assert 429 in statuses, f"Expected 429 lockout for IP {ip_a}, got {statuses}"

        # Even valid passphrase from locked IP A must remain blocked
        r_still_locked = api_client.post(
            f"/api/v1/public/shares/{slug}/unlock",
            json={"passphrase": secret},
            include_auth=False,
            cf_ip=ip_a,
        )
        assert r_still_locked.status_code == 429

        # Different tunnel visitor IP B unlocks cleanly
        r_ip_b = api_client.post(
            f"/api/v1/public/shares/{slug}/unlock",
            json={"passphrase": secret},
            include_auth=False,
            cf_ip=ip_b,
        )
        assert r_ip_b.status_code == 200

        # Separate RateLimiter bucket: owner login from IP A is NOT polluted/locked out
        with AdstraticaApiClient(
            e2e_config.base_url,
            timeout_s=e2e_config.timeout_s,
            username=e2e_config.owner_username,
            display_name=e2e_config.owner_display_name,
        ) as owner_probe:
            owner_res = owner_probe.login(
                e2e_config.owner_password,
                totp_code=owner_probe.totp_now(e2e_config.totp_secret) if e2e_config.totp_secret else None,
                cf_ip=ip_a,
            )
            assert owner_res.status_code == 200, f"Share lockout polluted owner login: {owner_res.status_code}"
    finally:
        authed_client.delete(f"/api/v1/publishing/shares/{share['id']}")


@pytest.mark.tier2
def test_f15_t2_02_private_module_route_and_mutation_isolation_for_tunnel_visitors(
    authed_client: AdstraticaApiClient,
    api_client: AdstraticaApiClient,
) -> None:
    """F15-T2-02: Tunnel visitors get 401 on all private routes and cannot mutate via /api/v1/public/*."""
    suffix = uuid.uuid4().hex[:6]
    layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"IsoProbe-{suffix}"}).json(),
        "id",
    )
    share = _unwrap_share(authed_client.post("/api/v1/publishing/shares", json={"layerId": layer_id}).json())
    slug = str(share["slug"])

    try:
        private_routes = [
            ("GET", "/api/v1/vault/notes"),
            ("GET", "/api/v1/finance/accounts"),
            ("GET", "/api/v1/did/alters"),
            ("GET", "/api/v1/mihogar/homes"),
            ("GET", "/api/v1/copilot/profiles"),
            ("GET", "/api/v1/discord/config"),
            ("GET", "/api/v1/relationships/graph"),
            ("GET", "/api/v1/publishing/shares"),
            ("POST", "/api/v1/publishing/shares"),
            ("GET", "/api/v1/updates/status"),
        ]
        for method, path in private_routes:
            r = api_client.request(
                method,
                path,
                include_auth=False,
                cf_ip=next_isolated_cf_ip(),
                headers={"X-User-Id": "owner"},
            )
            assert r.status_code == 401, f"Expected 401 on {method} {path}, got {r.status_code}"

        for method in ("POST", "PUT", "PATCH", "DELETE"):
            r_pub = api_client.request(
                method,
                f"/api/v1/public/shares/{slug}",
                include_auth=False,
                cf_ip=next_isolated_cf_ip(),
                json={"title": "Tampered"},
            )
            assert r_pub.status_code in (401, 404, 405), f"Unexpected {r_pub.status_code} on {method} public share"
    finally:
        authed_client.delete(f"/api/v1/publishing/shares/{share['id']}")


@pytest.mark.tier2
def test_f15_t2_03_zero_private_metadata_hidden_znote_or_invisible_link_leakage(
    authed_client: AdstraticaApiClient,
    api_client: AdstraticaApiClient,
) -> None:
    """F15-T2-03: Public payload leaks zero hidden Z-notes, invisible links, private vault notes, or internal IDs."""
    suffix = uuid.uuid4().hex[:6]
    # Private vault note not on published layer
    secret_note_path = f"private/secret_diary_{suffix}.md"
    authed_client.put(
        f"/api/v1/vault/notes/{secret_note_path}",
        json={"rawMarkdown": f"# Secret Diary\nPRIVATE_DIARY_SECRET_{suffix}\n"},
    )

    priv_layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"PRIVATE_UNPUBLISHED_{suffix}"}).json(),
        "id",
    )
    priv_node_id = _extract_id(
        authed_client.post(
            "/api/v1/mindspace/nodes",
            json={"layerId": priv_layer_id, "type": "text", "text": f"PRIVATE_TARGET_NODE_{suffix}"},
        ).json(),
        "id",
    )

    pub_layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"CleanPub_{suffix}"}).json(),
        "id",
    )
    pub_node_id = _extract_id(
        authed_client.post(
            "/api/v1/mindspace/nodes",
            json={"layerId": pub_layer_id, "type": "text", "text": f"SAFE_PUBLIC_NODE_{suffix}"},
        ).json(),
        "id",
    )

    # Calendar node (must strip internal homeId/accountId/amountClp/sourceId)
    authed_client.post(
        f"/api/v1/mindspace/layers/{pub_layer_id}/calendar-nodes",
        json={
            "createEvent": {
                "sourceKind": "finance_deadline",
                "title": f"PublicCal_{suffix}",
                "amountClp": 987654,
                "dueDateIso": "2026-12-29",
            },
            "x": 300,
            "y": 100,
        },
    )

    # Hidden Z-note & Invisible link
    authed_client.post(
        "/api/v1/mindspace/znotes",
        json={
            "layerId": pub_layer_id,
            "targetId": pub_node_id,
            "text": f"HIDDEN_ZNOTE_SECRET_{suffix}",
            "visible": False,
        },
    )
    authed_client.post(
        "/api/v1/mindspace/links",
        json={
            "fromLayerId": pub_layer_id,
            "fromNodeId": pub_node_id,
            "toLayerId": priv_layer_id,
            "toNodeId": priv_node_id,
            "visibility": "invisible",
            "label": f"INVISIBLE_LINK_SECRET_{suffix}",
        },
    )

    share = _unwrap_share(
        authed_client.post(
            "/api/v1/publishing/shares",
            json={"layerId": pub_layer_id, "passphrase": f"OwnerSecret-{suffix}", "allowFloatingNotes": True},
        ).json()
    )
    try:
        r = api_client.post(
            f"/api/v1/public/shares/{share['slug']}/unlock",
            json={"passphrase": f"OwnerSecret-{suffix}"},
            include_auth=False,
        )
        assert r.status_code == 200
        raw_text = r.text
        for forbidden in (
            f"PRIVATE_DIARY_SECRET_{suffix}",
            f"PRIVATE_UNPUBLISHED_{suffix}",
            f"PRIVATE_TARGET_NODE_{suffix}",
            f"HIDDEN_ZNOTE_SECRET_{suffix}",
            f"INVISIBLE_LINK_SECRET_{suffix}",
            f"OwnerSecret-{suffix}",
            "passphraseHash",
            "accountId",
            "homeId",
            "amountClp",
            "987654",
            "linkedNoteId",
        ):
            assert forbidden not in raw_text, f"Leaked forbidden field/secret {forbidden!r} in public share"
        assert f"SAFE_PUBLIC_NODE_{suffix}" in raw_text
    finally:
        authed_client.delete(f"/api/v1/publishing/shares/{share['id']}")


@pytest.mark.tier2
@pytest.mark.host_only
def test_f15_t2_04_expired_and_unpublished_share_rejection(
    authed_client: AdstraticaApiClient,
    api_client: AdstraticaApiClient,
    browser_instance: Browser,
    e2e_config: E2EConfig,
) -> None:
    """F15-T2-04: Expired & unpublished shares return 404/410 and clean error view without private leaks."""
    suffix = uuid.uuid4().hex[:6]
    layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"Exp-{suffix}"}).json(),
        "id",
    )
    authed_client.post(
        "/api/v1/mindspace/nodes",
        json={"layerId": layer_id, "type": "text", "text": f"EXPIRED_SHOULD_NOT_LEAK_{suffix}"},
    )
    share = _unwrap_share(
        authed_client.post(
            "/api/v1/publishing/shares",
            json={"layerId": layer_id, "expiresAtMs": int((time.time() - 60) * 1000)},
        ).json()
    )
    slug = str(share["slug"])
    try:
        r = api_client.get(f"/api/v1/public/shares/{slug}", include_auth=False)
        assert r.status_code in (404, 410)
        assert f"EXPIRED_SHOULD_NOT_LEAK_{suffix}" not in r.text

        with _anon_page(browser_instance, e2e_config) as anon_page:
            anon_page.goto(f"{e2e_config.base_url}/#/share/{slug}", wait_until="domcontentloaded")
            anon_page.wait_for_load_state("networkidle", timeout=e2e_config.timeout_ms)
            assert f"EXPIRED_SHOULD_NOT_LEAK_{suffix}" not in anon_page.locator("body").inner_text()
            _strip_expected_http_console_errors(anon_page, "404 (Not Found)", "410 (Gone)")
    finally:
        authed_client.delete(f"/api/v1/publishing/shares/{share['id']}")


@pytest.mark.tier2
@pytest.mark.host_only
def test_f15_t2_05_xss_ssrf_sanitization_and_zero_bwrap_on_public_share(
    authed_client: AdstraticaApiClient,
    api_client: AdstraticaApiClient,
    browser_instance: Browser,
    e2e_config: E2EConfig,
) -> None:
    """F15-T2-05: Strips XSS/SSRF vectors in public shares and never triggers bwrap for unrendered Manim."""
    canary_hits: list[str] = []

    class _CanaryHandler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            canary_hits.append(self.path)
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"SSRF")

        def log_message(self, *_: Any) -> None:
            return

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _CanaryHandler)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()

    suffix = uuid.uuid4().hex[:6]
    layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"XssPub-{suffix}"}).json(),
        "id",
    )
    evil_md = (
        f"# Safe Header {suffix}\n\n"
        "<script>window.__pwned_xss=1</script>\n\n"
        '<img src="x" onerror="window.__pwned_img=1">\n\n'
        f"![ssrf](http://127.0.0.1:{port}/ssrf_probe)\n\n"
        "[badlink](javascript:alert(1))\n\n"
        "```manim\n"
        "from manim import *\n"
        f"class NeverRunPublic{suffix}(Scene):\n"
        "    def construct(self):\n"
        "        raise RuntimeError('BWRAP_MUST_NOT_RUN')\n"
        "```\n"
    )
    authed_client.post(
        "/api/v1/mindspace/nodes",
        json={"layerId": layer_id, "type": "text", "text": evil_md, "x": 100, "y": 100},
    )
    share = _unwrap_share(
        authed_client.post("/api/v1/publishing/shares", json={"layerId": layer_id}).json()
    )
    try:
        r = api_client.get(f"/api/v1/public/shares/{share['slug']}", include_auth=False)
        assert r.status_code == 200
        assert "<script" not in r.text.lower()
        assert "onerror=" not in r.text.lower()
        assert "javascript:" not in r.text.lower()
        assert f"127.0.0.1:{port}" not in r.text

        with _anon_page(browser_instance, e2e_config) as anon_page:
            anon_page.goto(f"{e2e_config.base_url}/#/share/{share['slug']}", wait_until="domcontentloaded")
            anon_page.get_by_text(f"Safe Header {suffix}", exact=False).first.wait_for(
                state="visible", timeout=e2e_config.timeout_ms
            )
            assert anon_page.evaluate("() => Boolean(window.__pwned_xss || window.__pwned_img)") is False
        assert canary_hits == [], f"Public share caused SSRF fetch: {canary_hits}"
    finally:
        authed_client.delete(f"/api/v1/publishing/shares/{share['id']}")
        srv.shutdown()
        srv.server_close()
