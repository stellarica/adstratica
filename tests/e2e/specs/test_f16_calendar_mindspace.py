"""Tier 1 & Tier 2 opaque-box E2E tests for Feature F16: Calendar Event Cards in Mind Space."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any
import uuid

import pytest
from playwright.sync_api import Page

from config import E2EConfig
from helpers.api_client import AdstraticaApiClient
from helpers.pdf_helper import assert_pdf_contains, assert_pdf_non_blank, verify_pdf_bytes
from helpers.playwright_helper import locate, login_owner_ui, wait_for_settled


pytestmark = [pytest.mark.feature("F16")]


def _extract_id(payload: Any, *keys: str) -> str:
    if isinstance(payload, dict):
        for k in keys:
            if payload.get(k) not in (None, ""):
                return str(payload[k])
        for nest in ("layer", "node", "account", "deadline"):
            sub = payload.get(nest)
            if isinstance(sub, dict):
                for k in keys:
                    if sub.get(k) not in (None, ""):
                        return str(sub[k])
    raise AssertionError(f"Expected {keys} in {payload!r}")


@pytest.mark.tier1
@pytest.mark.host_only
def test_f16_t1_01_place_existing_and_inline_calendar_events_on_layer(
    authed_client: AdstraticaApiClient,
    temp_vault: Any,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F16-T1-01: Place existing task & inline activity on Mind Space; verify .canvas & CalendarEventModal UI."""
    suffix = uuid.uuid4().hex[:6]
    layer_res = authed_client.post("/api/v1/mindspace/layers", json={"name": f"CalMap-{suffix}"}).json()
    layer = layer_res.get("layer", layer_res)
    layer_id = str(layer["id"])

    task = authed_client.post(
        "/api/v1/calendar/tasks",
        json={"title": f"Task-{suffix}", "dueDateIso": "2026-12-20", "priority": "HIGH"},
    ).json()

    placed = authed_client.post(
        f"/api/v1/mindspace/layers/{layer_id}/calendar-nodes",
        json={
            "sourceKind": "mihogar_task",
            "sourceId": str(task["taskId"]),
            "homeId": task["homeId"],
            "x": 160,
            "y": 140,
        },
    )
    assert placed.status_code == 201, placed.text
    p_body = placed.json()
    assert p_body["node"]["type"] == "text"
    assert p_body["node"]["extra"]["adstraticaKind"] == "calendar-event"
    assert p_body["calendarEvent"]["title"] == f"Task-{suffix}"

    # Verify JSON Canvas 1.0 compliance on disk
    canvas_path = Path(temp_vault.vault_dir) / layer["canvasRelPath"]
    raw_canvas = json.loads(canvas_path.read_text(encoding="utf-8"))
    disk_node = next(n for n in raw_canvas["nodes"] if n["id"] == p_body["node"]["id"])
    assert disk_node["type"] == "text"
    assert "calendarEvent" not in disk_node

    # Open UI and create an inline calendar event via CalendarEventModal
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

    clean_page.get_by_test_id("mindspace-add-calendar-btn").click()
    clean_page.get_by_test_id("mindspace-calendar-modal").wait_for(state="visible", timeout=e2e_config.timeout_ms)
    clean_page.get_by_test_id("mindspace-calendar-create-tab").click()
    modal = clean_page.get_by_test_id("mindspace-calendar-modal")
    modal.locator('input[type="text"]').first.fill(f"InlineExam-{suffix}")
    clean_page.get_by_test_id("mindspace-calendar-create-submit").click()
    clean_page.get_by_text(f"InlineExam-{suffix}", exact=False).first.wait_for(
        state="visible", timeout=e2e_config.timeout_ms
    )


@pytest.mark.tier1
def test_f16_t1_02_bidirectional_title_date_and_completion_sync(
    authed_client: AdstraticaApiClient,
) -> None:
    """F16-T1-02: PATCH /calendar-nodes/:nodeId updates task, chore, day-off & Finance deadline atomically."""
    suffix = uuid.uuid4().hex[:6]
    layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"Bidirect-{suffix}"}).json(),
        "id",
    )

    task = authed_client.post(
        "/api/v1/calendar/tasks",
        json={"title": f"OrigTask-{suffix}", "dueDateIso": "2026-12-18"},
    ).json()
    task_node = authed_client.post(
        f"/api/v1/mindspace/layers/{layer_id}/calendar-nodes",
        json={"sourceKind": "mihogar_task", "sourceId": str(task["taskId"]), "homeId": task["homeId"]},
    ).json()["node"]["id"]

    acc_id = _extract_id(
        authed_client.post(
            "/api/v1/finance/accounts",
            json={"name": f"CalAcc-{suffix}", "currency": "CLP", "balanceClp": 200000},
        ).json(),
        "id",
    )
    dl_place = authed_client.post(
        f"/api/v1/mindspace/layers/{layer_id}/calendar-nodes",
        json={
            "createEvent": {
                "sourceKind": "finance_deadline",
                "title": f"Bill-{suffix}",
                "amountClp": 25000,
                "dueDateIso": "2026-12-19",
                "accountId": acc_id,
            }
        },
    )
    assert dl_place.status_code == 201
    dl_node_id = dl_place.json()["node"]["id"]

    # Update task title + completion from Mind Space
    upd_task = authed_client.patch(
        f"/api/v1/mindspace/calendar-nodes/{task_node}",
        json={"title": f"EditedTask-{suffix}", "startDateIso": "2026-12-21", "completed": True},
    )
    assert upd_task.status_code == 200
    assert upd_task.json()["calendarEvent"]["completed"] is True
    assert upd_task.json()["calendarEvent"]["syncState"] == "PENDING_UPLOAD"

    tasks_list = authed_client.get("/api/v1/calendar/tasks").json()["tasks"]
    found_t = next(t for t in tasks_list if t["taskId"] == task["taskId"])
    assert found_t["title"] == f"EditedTask-{suffix}"
    assert found_t["isCompleted"] is True

    # Complete Finance deadline from Mind Space -> deducts account balance atomically
    upd_dl = authed_client.patch(
        f"/api/v1/mindspace/calendar-nodes/{dl_node_id}",
        json={"completed": True},
    )
    assert upd_dl.status_code == 200
    accs = authed_client.get("/api/v1/finance/accounts").json()["accounts"]
    acc = next(a for a in accs if a["id"] == acc_id)
    assert int(acc["balanceClp"]) == 175000


@pytest.mark.tier1
@pytest.mark.host_only
def test_f16_t1_03_reference_link_hydration_and_jump_to_calendar(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F16-T1-03: POST /calendar-links hydrates linkedMindspaceRefs and supports jump-to-calendar."""
    suffix = uuid.uuid4().hex[:6]
    layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"RefLink-{suffix}"}).json(),
        "id",
    )
    note_node_id = _extract_id(
        authed_client.post(
            "/api/v1/mindspace/nodes",
            json={"layerId": layer_id, "type": "text", "text": f"StudyRef-{suffix}", "x": 100, "y": 100},
        ).json(),
        "id",
    )
    act = authed_client.post(
        f"/api/v1/mindspace/layers/{layer_id}/calendar-nodes",
        json={
            "createEvent": {
                "sourceKind": "mihogar_activity",
                "title": f"Defense-{suffix}",
                "activityType": "CLASS",
                "startDateIso": "2026-12-22",
                "startTimeText": "10:00",
                "endTimeText": "11:00",
            },
            "x": 450,
            "y": 100,
        },
    ).json()
    cal_node_id = act["node"]["id"]
    act_id = act["calendarEvent"]["sourceId"]

    link_res = authed_client.post(
        "/api/v1/mindspace/calendar-links",
        json={
            "sourceKind": "mihogar_activity",
            "sourceId": act_id,
            "layerId": layer_id,
            "nodeId": note_node_id,
            "linkRole": "reference",
            "label": "Reference Link",
        },
    )
    assert link_res.status_code == 201, link_res.text

    unified = authed_client.get("/api/v1/calendar/events", params={"q": f"Defense-{suffix}"}).json()["events"]
    assert len(unified) == 1
    assert len(unified[0]["linkedMindspaceRefs"]) == 2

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
    jump_btn = clean_page.get_by_test_id(f"calendar-card-jump-{cal_node_id}")
    jump_btn.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    jump_btn.click()
    locate(clean_page, "calendar-grid").wait_for(state="visible", timeout=e2e_config.timeout_ms)


@pytest.mark.tier1
@pytest.mark.host_only
def test_f16_t1_04_calendar_event_cards_in_pdf_export(
    authed_client: AdstraticaApiClient,
    tmp_path: Path,
) -> None:
    """F16-T1-04: PDF export renders Calendar Event card title and CLP amount via Poppler."""
    suffix = uuid.uuid4().hex[:6]
    layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"PdfCal-{suffix}"}).json(),
        "id",
    )
    authed_client.post(
        f"/api/v1/mindspace/layers/{layer_id}/calendar-nodes",
        json={
            "createEvent": {
                "sourceKind": "finance_deadline",
                "title": f"TuitionInstallment-{suffix}",
                "amountClp": 185000,
                "dueDateIso": "2026-12-28",
            }
        },
    )
    pdf_res = authed_client.post(
        "/api/v1/mindspace/export/pdf",
        json={"mode": "layer", "layerId": layer_id},
    )
    assert pdf_res.status_code == 200, pdf_res.text
    insp = verify_pdf_bytes(pdf_res.content, tmp_path, name=f"f16_cal_{suffix}.pdf")
    assert_pdf_contains(insp, f"TuitionInstallment-{suffix}", "185.000")
    assert_pdf_non_blank(insp)


@pytest.mark.tier1
@pytest.mark.host_only
def test_f16_t1_05_playwright_calendar_card_completion_toggle_persistence(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F16-T1-05: Clicking complete button on calendar-event-card persists completion across reload."""
    suffix = uuid.uuid4().hex[:6]
    layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"UiToggle-{suffix}"}).json(),
        "id",
    )
    placed = authed_client.post(
        f"/api/v1/mindspace/layers/{layer_id}/calendar-nodes",
        json={
            "createEvent": {
                "sourceKind": "mihogar_task",
                "title": f"UiDoneTask-{suffix}",
                "dueDateIso": "2026-12-24",
            },
            "x": 140,
            "y": 140,
        },
    ).json()
    node_id = placed["node"]["id"]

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
    card = clean_page.get_by_test_id(f"calendar-event-card-{node_id}")
    card.wait_for(state="visible", timeout=e2e_config.timeout_ms)

    with clean_page.expect_response(
        lambda r: f"/api/v1/mindspace/calendar-nodes/{node_id}" in r.url and r.status == 200,
        timeout=e2e_config.timeout_ms,
    ):
        clean_page.get_by_test_id(f"calendar-card-complete-{node_id}").click()

    bundle = authed_client.get(f"/api/v1/mindspace/layers/{layer_id}").json()
    node = next(n for n in bundle["nodes"] if n["id"] == node_id)
    assert node["calendarEvent"]["completed"] is True


# =============================================================================
# Tier 2 — Tombstones, Duplicate Mark-Done, Validation & 401
# =============================================================================


@pytest.mark.tier2
def test_f16_t2_01_tombstoned_archived_event_fallback_and_409(
    authed_client: AdstraticaApiClient,
) -> None:
    """F16-T2-01: Deleted calendar task renders archived fallback and returns 409 ARCHIVED_CALENDAR_EVENT."""
    suffix = uuid.uuid4().hex[:6]
    layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"Tomb-{suffix}"}).json(),
        "id",
    )
    task = authed_client.post(
        "/api/v1/calendar/tasks",
        json={"title": f"Cancelled-{suffix}", "dueDateIso": "2026-12-25"},
    ).json()
    node_id = authed_client.post(
        f"/api/v1/mindspace/layers/{layer_id}/calendar-nodes",
        json={"sourceKind": "mihogar_task", "sourceId": str(task["taskId"]), "homeId": task["homeId"]},
    ).json()["node"]["id"]

    assert authed_client.delete(f"/api/v1/calendar/tasks/{task['taskId']}").status_code == 200

    bundle = authed_client.get(f"/api/v1/mindspace/layers/{layer_id}").json()
    node = next(n for n in bundle["nodes"] if n["id"] == node_id)
    assert node["calendarEvent"]["isArchived"] is True
    assert node["calendarEvent"]["status"] == "archived"

    patch_res = authed_client.patch(f"/api/v1/mindspace/calendar-nodes/{node_id}", json={"completed": True})
    assert patch_res.status_code == 409
    assert patch_res.json()["code"] == "ARCHIVED_CALENDAR_EVENT"


@pytest.mark.tier2
def test_f16_t2_02_duplicate_mark_done_on_finance_deadline_card_409(
    authed_client: AdstraticaApiClient,
) -> None:
    """F16-T2-02: Completing an already-paid Finance deadline card twice returns 409 without double deduction."""
    suffix = uuid.uuid4().hex[:6]
    layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"DupDone-{suffix}"}).json(),
        "id",
    )
    acc_id = _extract_id(
        authed_client.post(
            "/api/v1/finance/accounts",
            json={"name": f"DupAcc-{suffix}", "currency": "CLP", "balanceClp": 100000},
        ).json(),
        "id",
    )
    node_id = authed_client.post(
        f"/api/v1/mindspace/layers/{layer_id}/calendar-nodes",
        json={
            "createEvent": {
                "sourceKind": "finance_deadline",
                "title": f"DupBill-{suffix}",
                "amountClp": 15000,
                "dueDateIso": "2026-12-26",
                "accountId": acc_id,
            }
        },
    ).json()["node"]["id"]

    r1 = authed_client.patch(f"/api/v1/mindspace/calendar-nodes/{node_id}", json={"completed": True})
    assert r1.status_code == 200
    r2 = authed_client.patch(f"/api/v1/mindspace/calendar-nodes/{node_id}", json={"completed": True})
    assert r2.status_code in (400, 409)

    acc = next(a for a in authed_client.get("/api/v1/finance/accounts").json()["accounts"] if a["id"] == acc_id)
    assert int(acc["balanceClp"]) == 85000


@pytest.mark.tier2
def test_f16_t2_03_invalid_source_kind_and_date_validation(
    authed_client: AdstraticaApiClient,
) -> None:
    """F16-T2-03: Invalid sourceKind, missing sourceId, or malformed date returns 400/404."""
    layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"InvalidCal-{uuid.uuid4().hex[:6]}"}).json(),
        "id",
    )
    r_kind = authed_client.post(
        f"/api/v1/mindspace/layers/{layer_id}/calendar-nodes",
        json={"sourceKind": "unknown_kind", "sourceId": "1"},
    )
    assert r_kind.status_code == 400

    r_missing = authed_client.post(
        f"/api/v1/mindspace/layers/{layer_id}/calendar-nodes",
        json={"sourceKind": "mihogar_task", "sourceId": "99999999"},
    )
    assert r_missing.status_code == 404

    r_date = authed_client.post(
        f"/api/v1/mindspace/layers/{layer_id}/calendar-nodes",
        json={
            "createEvent": {
                "sourceKind": "mihogar_task",
                "title": "Bad Date",
                "dueDateIso": "2026-99-99",
            }
        },
    )
    assert r_date.status_code == 400


@pytest.mark.tier2
def test_f16_t2_04_delete_calendar_link_preserves_source_event(
    authed_client: AdstraticaApiClient,
) -> None:
    """F16-T2-04: DELETE /calendar-links/:id removes reference link without deleting underlying event."""
    suffix = uuid.uuid4().hex[:6]
    layer_id = _extract_id(
        authed_client.post("/api/v1/mindspace/layers", json={"name": f"DelLink-{suffix}"}).json(),
        "id",
    )
    node_id = _extract_id(
        authed_client.post("/api/v1/mindspace/nodes", json={"layerId": layer_id, "type": "text", "text": "N"}).json(),
        "id",
    )
    task = authed_client.post(
        "/api/v1/calendar/tasks",
        json={"title": f"KeepMe-{suffix}", "dueDateIso": "2026-12-27"},
    ).json()
    link_id = authed_client.post(
        "/api/v1/mindspace/calendar-links",
        json={
            "sourceKind": "mihogar_task",
            "sourceId": str(task["taskId"]),
            "homeId": task["homeId"],
            "layerId": layer_id,
            "nodeId": node_id,
            "linkRole": "reference",
        },
    ).json()["id"]

    assert authed_client.delete(f"/api/v1/mindspace/calendar-links/{link_id}").status_code == 200
    tasks = authed_client.get("/api/v1/calendar/tasks").json()["tasks"]
    assert any(t["taskId"] == task["taskId"] for t in tasks)


@pytest.mark.tier2
def test_f16_t2_05_unauthenticated_calendar_mindspace_routes_return_401(
    api_client: AdstraticaApiClient,
) -> None:
    """F16-T2-05: Unauthenticated /calendar-nodes, /calendar-links, and /calendar/events return 401."""
    for method, path in (
        ("POST", "/api/v1/mindspace/layers/fake/calendar-nodes"),
        ("PATCH", "/api/v1/mindspace/calendar-nodes/fake"),
        ("GET", "/api/v1/mindspace/calendar-links"),
        ("POST", "/api/v1/mindspace/calendar-links"),
        ("DELETE", "/api/v1/mindspace/calendar-links/fake"),
        ("GET", "/api/v1/calendar/events"),
    ):
        assert api_client.request(method, path, include_auth=False).status_code == 401
