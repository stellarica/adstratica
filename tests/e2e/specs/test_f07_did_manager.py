"""F7: DID System Manager E2E tests (5 Tier 1 + 5 Tier 2)."""

from __future__ import annotations

import math
import time

import pytest
from playwright.sync_api import Page

from config import E2EConfig
from fixtures.vault_seed import build_simply_plural_array_bundle, build_simply_plural_legacy_map_bundle
from helpers.api_client import AdstraticaApiClient, next_isolated_cf_ip
from helpers.playwright_helper import locate, login_owner_ui


def _ensure_authed(client: AdstraticaApiClient, cfg: E2EConfig) -> None:
    if client.default_cf_ip is None:
        client.set_default_cf_ip(next_isolated_cf_ip())
    client.ensure_owner_session(
        cfg.owner_password,
        username=cfg.owner_username,
        display_name=cfg.owner_display_name,
        totp_secret=cfg.totp_secret or None,
    )


def _open_did(page: Page, cfg: E2EConfig) -> None:
    login_owner_ui(
        page,
        cfg.base_url,
        cfg.owner_password,
        cfg.totp_secret or None,
        username=cfg.owner_username,
        display_name=cfg.owner_display_name,
        timeout_ms=cfg.timeout_ms,
    )
    page.goto(f"{cfg.base_url}/#/did", wait_until="domcontentloaded", timeout=cfg.timeout_ms)
    page.wait_for_load_state("networkidle", timeout=cfg.timeout_ms)


# =============================================================================
# Tier 1 — Happy Path (5 tests)
# =============================================================================


@pytest.mark.tier1
@pytest.mark.feature("F7")
@pytest.mark.host_only
def test_f7_t1_01_alter_crud_and_custom_fields(
    api_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F7-T1-01: Create, edit, and persist alters with pronouns, colors, and custom fields across reload."""
    _ensure_authed(api_client, e2e_config)

    r1 = api_client.post(
        "/api/v1/did/alters",
        json={
            "name": "Astra",
            "pronouns": "they/them",
            "color": "#38BDF8",
            "description": "Initial Astra bio",
            "metadata": {"role": "Host"},
        },
    )
    assert r1.status_code in (200, 201)
    astra_id = r1.json()["id"]

    r2 = api_client.post(
        "/api/v1/did/alters",
        json={"name": "Vesper", "pronouns": "she/her", "color": "#F472B6"},
    )
    assert r2.status_code in (200, 201)

    upd = api_client.put(
        f"/api/v1/did/alters/{astra_id}",
        json={"description": "Updated Astra bio"},
    )
    assert upd.status_code == 200
    assert upd.json()["description"] == "Updated Astra bio"

    _open_did(clean_page, e2e_config)
    card = locate(clean_page, f"did-alter-card-{astra_id}", text="Astra").first
    card.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    clean_page.reload(wait_until="domcontentloaded")
    locate(clean_page, f"did-alter-card-{astra_id}", text="Astra").first.wait_for(
        state="visible", timeout=e2e_config.timeout_ms
    )

    page_text = clean_page.locator("main").inner_text()
    assert "Astra" in page_text and "they/them" in page_text
    assert "Vesper" in page_text and "she/her" in page_text


@pytest.mark.tier1
@pytest.mark.feature("F7")
@pytest.mark.host_only
def test_f7_t1_02_subsystem_management_and_filtering(
    api_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F7-T1-02: Create subsystem, assign members, and filter member directory by subsystem."""
    _ensure_authed(api_client, e2e_config)

    sub = api_client.post(
        "/api/v1/did/subsystems",
        json={"name": "Core Fronters E2E", "color": "#10B981", "description": "Primary group"},
    )
    assert sub.status_code in (200, 201)
    sub_id = sub.json()["id"]

    a1 = api_client.post(
        "/api/v1/did/alters",
        json={"name": "AstraSub", "color": "#38BDF8", "subsystemId": sub_id},
    ).json()
    a2 = api_client.post(
        "/api/v1/did/alters",
        json={"name": "VesperSub", "color": "#F472B6", "subsystemId": sub_id},
    ).json()
    a3 = api_client.post(
        "/api/v1/did/alters",
        json={"name": "OutsideMember", "color": "#64748B", "subsystemId": None},
    ).json()
    assert a1["subsystemId"] == sub_id and a2["subsystemId"] == sub_id and a3["subsystemId"] is None

    _open_did(clean_page, e2e_config)
    sub_filter = clean_page.locator('[data-testid="did-subsystem-filter"], select[aria-label*="Subsystem" i]')
    if sub_filter.count() > 0:
        sub_filter.first.select_option(sub_id)
    else:
        clean_page.get_by_text("Core Fronters E2E").first.click()

    dir_text = clean_page.locator("main").inner_text()
    assert "AstraSub" in dir_text and "VesperSub" in dir_text


@pytest.mark.tier1
@pytest.mark.feature("F7")
@pytest.mark.host_only
def test_f7_t1_03_live_co_fronting_bar(
    api_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F7-T1-03: Add/remove simultaneous co-fronters and custom front status, closing only removed interval."""
    _ensure_authed(api_client, e2e_config)

    astra = api_client.post("/api/v1/did/alters", json={"name": "AstraCo", "color": "#38BDF8"}).json()
    vesper = api_client.post("/api/v1/did/alters", json={"name": "VesperCo", "color": "#F472B6"}).json()

    front1 = api_client.post(
        "/api/v1/did/front",
        json={"memberIds": [astra["id"], vesper["id"]], "customStatus": "Blurry"},
    )
    assert front1.status_code in (200, 201)

    _open_did(clean_page, e2e_config)
    bar = locate(clean_page, "did-cofront-bar").first
    bar.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    bar_text = bar.inner_text()
    assert "AstraCo" in bar_text and "VesperCo" in bar_text and "Blurry" in bar_text

    # Remove AstraCo while keeping VesperCo active
    front2 = api_client.post(
        "/api/v1/did/front",
        json={"memberIds": [vesper["id"]], "customStatus": "Blurry"},
    )
    assert front2.status_code in (200, 201)

    hist = api_client.get("/api/v1/did/history").json()
    switches = hist if isinstance(hist, list) else hist.get("switches", [])
    astra_switches = [s for s in switches if astra["id"] in s.get("memberIds", [])]
    vesper_active = [s for s in switches if vesper["id"] in s.get("memberIds", []) and s.get("endTimeMs") is None]
    assert any(s.get("endTimeMs") is not None for s in astra_switches)
    assert len(vesper_active) >= 1


@pytest.mark.tier1
@pytest.mark.feature("F7")
@pytest.mark.host_only
def test_f7_t1_04_front_history_timeline_analytics_journals_and_polls(
    api_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F7-T1-04: Timeline displays intervals, analytics computes percentages, journals & polls tag fronters."""
    _ensure_authed(api_client, e2e_config)

    astra = api_client.post("/api/v1/did/alters", json={"name": "AstraStat", "color": "#38BDF8"}).json()
    vesper = api_client.post("/api/v1/did/alters", json={"name": "VesperStat", "color": "#F472B6"}).json()

    # Isolated window in 2028 to avoid pollution from other tests
    t0 = 1830297600000  # 2028-01-01T00:00:00Z
    t1 = t0 + 60 * 60_000  # 60 min
    t2 = t1 + 30 * 60_000  # 30 min
    assert api_client.post(
        "/api/v1/did/switches",
        json={"memberIds": [astra["id"]], "startTimeMs": t0, "endTimeMs": t1},
    ).status_code in (200, 201)
    assert api_client.post(
        "/api/v1/did/switches",
        json={"memberIds": [vesper["id"]], "startTimeMs": t1, "endTimeMs": t2},
    ).status_code in (200, 201)

    analytics = api_client.get(
        "/api/v1/did/analytics",
        params={"from": "2028-01-01", "to": "2028-01-02"},
    )
    assert analytics.status_code == 200
    entries = analytics.json() if isinstance(analytics.json(), list) else analytics.json().get("entries", [])
    by_id = {e["memberId"]: e for e in entries}
    assert math.isclose(by_id[astra["id"]]["percentage"], 66.67, abs_tol=1.0)
    assert math.isclose(by_id[vesper["id"]]["percentage"], 33.33, abs_tol=1.0)

    # Set active fronter and create journal + poll
    api_client.post("/api/v1/did/front", json={"memberIds": [astra["id"]]})
    journal = api_client.post(
        "/api/v1/did/journals",
        json={"title": "Check-in E2E", "content": "Calm evening", "tags": ["daily"]},
    )
    assert journal.status_code in (200, 201)
    assert astra["id"] in journal.json().get("authorMemberIds", [])

    poll = api_client.post(
        "/api/v1/did/polls",
        json={"question": "Dinner?", "options": [{"label": "Pasta"}, {"label": "Soup"}]},
    )
    assert poll.status_code in (200, 201)
    poll_data = poll.json()
    opts = poll_data["options"]
    assert api_client.post(
        f"/api/v1/did/polls/{poll_data['id']}/vote",
        json={"memberId": astra["id"], "optionId": opts[0]["id"]},
    ).status_code in (200, 201)
    v2 = api_client.post(
        f"/api/v1/did/polls/{poll_data['id']}/vote",
        json={"memberId": vesper["id"], "optionId": opts[1]["id"]},
    )
    assert v2.status_code in (200, 201)
    assert len(v2.json()["votes"]) == 2

    _open_did(clean_page, e2e_config)
    locate(clean_page, "did-timeline").first.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    locate(clean_page, "did-analytics").first.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    text = clean_page.locator("main").inner_text()
    assert "Dinner?" in text and "Check-in E2E" in text


@pytest.mark.tier1
@pytest.mark.feature("F7")
@pytest.mark.host_only
def test_f7_t1_05_simply_plural_import_and_export_round_trip(
    api_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F7-T1-05: Imports Simply Plural bundle and exports back preserving members, groups, and switches."""
    _ensure_authed(api_client, e2e_config)
    bundle = build_simply_plural_array_bundle()

    imp = api_client.post("/api/v1/did/import/simply-plural", json=bundle)
    assert imp.status_code in (200, 201), f"SP import failed: {imp.status_code} {imp.text}"

    exp = api_client.get("/api/v1/did/export/simply-plural")
    assert exp.status_code == 200
    exported = exp.json()
    exp_names = {m["name"] for m in exported.get("members", [])}
    assert {"Luna", "Sol", "Atlas", "Nova"}.issubset(exp_names)
    exp_groups = {g["name"] for g in exported.get("groups", [])}
    assert {"Core Fronters", "Archive Wing"}.issubset(exp_groups)
    assert len(exported.get("switches", []) or exported.get("frontHistory", [])) >= 2

    _open_did(clean_page, e2e_config)
    text = clean_page.locator("main").inner_text()
    assert "Luna" in text and "Nova" in text


# =============================================================================
# Tier 2 — Boundary, Corner & Negative Cases (5 tests)
# =============================================================================


@pytest.mark.tier2
@pytest.mark.feature("F7")
def test_f7_t2_01_simply_plural_import_map_vs_array_variants(
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
) -> None:
    """F7-T2-01: Both dict/ISO/switches and array/epoch/frontHistory Simply Plural variants import cleanly."""
    _ensure_authed(api_client, e2e_config)

    r_map = api_client.post("/api/v1/did/import/simply-plural", json=build_simply_plural_legacy_map_bundle())
    assert r_map.status_code in (200, 201)

    r_arr = api_client.post("/api/v1/did/import/simply-plural", json=build_simply_plural_array_bundle())
    assert r_arr.status_code in (200, 201)

    alters = api_client.get("/api/v1/did/alters").json()
    alter_list = alters if isinstance(alters, list) else alters.get("alters", [])
    names = {a["name"] for a in alter_list}
    assert {"Iris", "Orion", "Luna", "Sol", "Atlas", "Nova"}.issubset(names)

    hist = api_client.get("/api/v1/did/history").json()
    switches = hist if isinstance(hist, list) else hist.get("switches", [])
    assert all(isinstance(s["startTimeMs"], (int, float)) and s["startTimeMs"] > 0 for s in switches)


@pytest.mark.tier2
@pytest.mark.feature("F7")
def test_f7_t2_02_simply_plural_idempotent_reimport(
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
) -> None:
    """F7-T2-02: Importing identical Simply Plural bundle twice upserts without duplicating members/switches."""
    _ensure_authed(api_client, e2e_config)
    bundle = build_simply_plural_array_bundle()

    assert api_client.post("/api/v1/did/import/simply-plural", json=bundle).status_code in (200, 201)
    alters_1 = api_client.get("/api/v1/did/alters").json()
    hist_1 = api_client.get("/api/v1/did/history").json()
    count_m1 = len(alters_1 if isinstance(alters_1, list) else alters_1.get("alters", []))
    count_s1 = len(hist_1 if isinstance(hist_1, list) else hist_1.get("switches", []))

    assert api_client.post("/api/v1/did/import/simply-plural", json=bundle).status_code in (200, 201)
    alters_2 = api_client.get("/api/v1/did/alters").json()
    hist_2 = api_client.get("/api/v1/did/history").json()
    count_m2 = len(alters_2 if isinstance(alters_2, list) else alters_2.get("alters", []))
    count_s2 = len(hist_2 if isinstance(hist_2, list) else hist_2.get("switches", []))

    assert count_m2 == count_m1
    assert count_s2 == count_s1


@pytest.mark.tier2
@pytest.mark.feature("F7")
def test_f7_t2_03_invalid_switch_interval_and_missing_alter(
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
) -> None:
    """F7-T2-03: endTimeMs < startTimeMs or unknown memberId returns 400/404 without NaN analytics."""
    _ensure_authed(api_client, e2e_config)
    astra = api_client.post("/api/v1/did/alters", json={"name": "AstraValid", "color": "#38BDF8"}).json()

    now_ms = int(time.time() * 1000)
    bad_interval = api_client.post(
        "/api/v1/did/switches",
        json={"memberIds": [astra["id"]], "startTimeMs": now_ms, "endTimeMs": now_ms - 60_000},
    )
    assert bad_interval.status_code in (400, 422)

    missing_alter = api_client.post(
        "/api/v1/did/switches",
        json={"memberIds": ["does_not_exist_999"], "startTimeMs": now_ms - 60_000, "endTimeMs": now_ms},
    )
    assert missing_alter.status_code in (400, 404, 422)

    analytics = api_client.get("/api/v1/did/analytics")
    assert analytics.status_code == 200
    assert "NaN" not in analytics.text


@pytest.mark.tier2
@pytest.mark.feature("F7")
@pytest.mark.host_only
def test_f7_t2_04_analytics_zero_interval_and_empty_range(
    api_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F7-T2-04: Empty date range returns 0% cleanly; ongoing active switch clamps to query window."""
    _ensure_authed(api_client, e2e_config)

    empty = api_client.get("/api/v1/did/analytics", params={"from": "2099-01-01", "to": "2099-01-07"})
    assert empty.status_code == 200
    entries = empty.json() if isinstance(empty.json(), list) else empty.json().get("entries", [])
    for e in entries:
        assert math.isfinite(e["percentage"]) and e["percentage"] == 0.0

    # Start an open active switch 10 minutes ago
    alter = api_client.post("/api/v1/did/alters", json={"name": "OpenSwitchAlter", "color": "#10B981"}).json()
    start_ms = int(time.time() * 1000) - 600_000
    assert api_client.post(
        "/api/v1/did/switches",
        json={"memberIds": [alter["id"]], "startTimeMs": start_ms, "endTimeMs": None},
    ).status_code in (200, 201)

    now_analytics = api_client.get("/api/v1/did/analytics")
    assert now_analytics.status_code == 200
    raw_analytics = now_analytics.json()
    now_entries = raw_analytics if isinstance(raw_analytics, list) else raw_analytics.get("entries", [])
    match = next((e for e in now_entries if e["memberId"] == alter["id"]), None)
    assert match is not None and 0 < match["totalDurationMs"] <= 1_200_000

    _open_did(clean_page, e2e_config)
    assert "NaN" not in clean_page.locator("main").inner_text()


@pytest.mark.tier2
@pytest.mark.feature("F7")
@pytest.mark.host_only
def test_f7_t2_05_malformed_simply_plural_import_rejection(
    api_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F7-T2-05: Non-JSON or wrong-typed Simply Plural payload returns 400 without mutating existing data."""
    _ensure_authed(api_client, e2e_config)
    before = api_client.get("/api/v1/did/alters").json()
    before_count = len(before if isinstance(before, list) else before.get("alters", []))

    bad_text = api_client.post(
        "/api/v1/did/import/simply-plural",
        content=b"not valid json at all",
        headers={"Content-Type": "application/json"},
    )
    assert bad_text.status_code in (400, 422)

    for bad_obj in ({}, [], {"members": "bad-string"}):
        r = api_client.post("/api/v1/did/import/simply-plural", json=bad_obj)
        assert r.status_code in (400, 422), f"Expected 400/422 for {bad_obj!r}, got {r.status_code}"

    after = api_client.get("/api/v1/did/alters").json()
    after_count = len(after if isinstance(after, list) else after.get("alters", []))
    assert after_count == before_count

    _open_did(clean_page, e2e_config)
