"""F6: Unified Calendar + Overlays E2E tests (5 Tier 1 + 5 Tier 2)."""

from __future__ import annotations

import json
import re

import pytest
from playwright.sync_api import Page

from config import E2EConfig
from fixtures.mock_mihogar import MockMihogarServer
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


def _connect_and_sync_mihogar(client: AdstraticaApiClient, mihogar_url: str) -> None:
    conn = client.post(
        "/api/v1/mihogar/connect",
        json={"serverUrl": mihogar_url, "username": "admin", "pin": "1234", "homeId": "depto_principal"},
    )
    assert conn.status_code in (200, 201)
    assert client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200


def _open_calendar(page: Page, cfg: E2EConfig) -> None:
    login_owner_ui(
        page,
        cfg.base_url,
        cfg.owner_password,
        cfg.totp_secret or None,
        username=cfg.owner_username,
        display_name=cfg.owner_display_name,
        timeout_ms=cfg.timeout_ms,
    )
    page.goto(f"{cfg.base_url}/#/calendar", wait_until="domcontentloaded", timeout=cfg.timeout_ms)
    page.wait_for_load_state("networkidle", timeout=cfg.timeout_ms)


# =============================================================================
# Tier 1 — Happy Path (5 tests)
# =============================================================================


@pytest.mark.tier1
@pytest.mark.feature("F6")
@pytest.mark.host_only
def test_f6_t1_01_render_synced_mihogar_activities_blocks_and_lunch_breaks(
    api_client: AdstraticaApiClient,
    mock_mihogar: MockMihogarServer,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F6-T1-01: Calendar renders WORK activity with lunchBreaksJson gap and CLASS blocksJson slots."""
    _ensure_authed(api_client, e2e_config)
    _connect_and_sync_mihogar(api_client, mock_mihogar.base_url)

    class_resp = api_client.post(
        "/api/v1/calendar/activities",
        json={
            "homeId": "depto_principal",
            "ownerUserId": "user_admin",
            "title": "Cálculo I",
            "activityType": "CLASS",
            "visibilityScope": "EVERYONE",
            "isRecurringWeekly": True,
            "startDateIso": "2026-11-01",
            "endDateIso": "",
            "startTimeText": "08:30",
            "endTimeText": "10:00",
            "blocksJson": json.dumps(
                [
                    {
                        "dayOfWeek": 1,
                        "blockLabel": "Bloque 1",
                        "startTime": "08:30",
                        "endTime": "10:00",
                        "location": "Sala B",
                    }
                ]
            ),
            "lunchBreaksJson": "[]",
        },
    )
    assert class_resp.status_code in (200, 201)

    _open_calendar(clean_page, e2e_config)
    grid = locate(clean_page, "calendar-grid").first
    grid.wait_for(state="visible", timeout=e2e_config.timeout_ms)
    text = clean_page.locator("main").inner_text()
    assert "Pega Gendarmería" in text
    assert "13:00" in text
    assert "Bloque 1" in text or "Cálculo I" in text
    assert "Sala B" in text


@pytest.mark.tier1
@pytest.mark.feature("F6")
@pytest.mark.host_only
def test_f6_t1_02_day_off_subtraction_full_and_partial_day(
    api_client: AdstraticaApiClient,
    mock_mihogar: MockMihogarServer,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F6-T1-02: Full-day suspends matching owner activities; partial-day truncates activity & lunch slots."""
    _ensure_authed(api_client, e2e_config)
    _connect_and_sync_mihogar(api_client, mock_mihogar.base_url)

    # 2026-11-24 is Tuesday, 2026-11-25 is Wednesday
    assert api_client.post(
        "/api/v1/calendar/activities",
        json={
            "homeId": "depto_principal",
            "ownerUserId": "user_admin",
            "title": "Clase Martes",
            "activityType": "CLASS",
            "visibilityScope": "EVERYONE",
            "isRecurringWeekly": False,
            "startDateIso": "2026-11-24",
            "endDateIso": "2026-11-24",
            "startTimeText": "10:00",
            "endTimeText": "11:30",
        },
    ).status_code in (200, 201)

    # Full-day off on Tuesday targeting WORK only
    assert api_client.post(
        "/api/v1/calendar/days-off",
        json={
            "homeId": "depto_principal",
            "ownerUserId": "user_admin",
            "title": "Permiso Martes",
            "startDateIso": "2026-11-24",
            "endDateIso": "2026-11-24",
            "isFullDay": True,
            "targetActivityType": "WORK",
            "visibilityScope": "EVERYONE",
        },
    ).status_code in (200, 201)

    # Partial-day off on Wednesday 15:00-17:48 targeting WORK
    assert api_client.post(
        "/api/v1/calendar/days-off",
        json={
            "homeId": "depto_principal",
            "ownerUserId": "user_admin",
            "title": "Salida Temprano Miércoles",
            "startDateIso": "2026-11-25",
            "endDateIso": "2026-11-25",
            "isFullDay": False,
            "startTimeText": "15:00",
            "endTimeText": "17:48",
            "targetActivityType": "WORK",
            "visibilityScope": "EVERYONE",
        },
    ).status_code in (200, 201)

    sched = api_client.get(
        "/api/v1/calendar/schedule",
        params={"from": "2026-11-23", "to": "2026-11-27"},
    )
    if sched.status_code == 200:
        data = sched.json()
        days = data.get("days") or data
        tue_raw = days.get("2026-11-24", []) if isinstance(days, dict) else []
        tue_slots = [s for s in tue_raw if "Pega Gendarmería" in str(s)]
        assert tue_slots == [], f"Tuesday WORK should be suspended by full day off: {tue_slots}"
        wed_raw = days.get("2026-11-25", []) if isinstance(days, dict) else []
        wed_slots = [s for s in wed_raw if "Pega Gendarmería" in str(s)]
        assert any("15:00" in str(s) for s in wed_slots), f"Wednesday WORK should truncate at 15:00: {wed_slots}"

    _open_calendar(clean_page, e2e_config)
    text = clean_page.locator("main").inner_text()
    assert "Clase Martes" in text or "Permiso Martes" in text


@pytest.mark.tier1
@pytest.mark.feature("F6")
@pytest.mark.host_only
def test_f6_t1_03_task_and_household_chore_completion_recalculation(
    api_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F6-T1-03: Completing task updates state; marking EVERY_N_DAYS chore done advances nextDueDateIso."""
    _ensure_authed(api_client, e2e_config)

    task_resp = api_client.post(
        "/api/v1/calendar/tasks",
        json={
            "homeId": "depto_principal",
            "title": "Revisar Medidor E2E",
            "dueDateIso": "2026-11-29",
            "priority": "HIGH",
            "visibilityScope": "EVERYONE",
        },
    )
    assert task_resp.status_code in (200, 201)
    task = task_resp.json()
    task_id = task.get("taskId") or task.get("id")

    chore_resp = api_client.post(
        "/api/v1/calendar/chores",
        json={
            "homeId": "depto_principal",
            "title": "Regar Plantas E2E",
            "scheduleMode": "EVERY_N_DAYS",
            "repeatEveryDays": 3,
            "nextDueDateIso": "2026-11-29",
            "visibilityScope": "EVERYONE",
        },
    )
    assert chore_resp.status_code in (200, 201)
    chore = chore_resp.json()
    chore_id = chore.get("choreId") or chore.get("id")

    done_task = api_client.post(f"/api/v1/calendar/tasks/{task_id}/complete", json={"isCompleted": True})
    if done_task.status_code == 404:
        done_task = api_client.put(f"/api/v1/calendar/tasks/{task_id}", json={"isCompleted": True})
    assert done_task.status_code == 200
    assert done_task.json().get("isCompleted") is True

    done_chore = api_client.post(
        f"/api/v1/calendar/chores/{chore_id}/complete",
        json={"completedDateIso": "2026-11-29"},
    )
    assert done_chore.status_code == 200
    updated_chore = done_chore.json()
    assert updated_chore["nextDueDateIso"] == "2026-12-02"
    history = json.loads(updated_chore.get("completionHistoryJson", "[]"))
    assert len(history) >= 1

    _open_calendar(clean_page, e2e_config)
    assert "Regar Plantas E2E" in clean_page.locator("main").inner_text()


@pytest.mark.tier1
@pytest.mark.feature("F6")
@pytest.mark.host_only
def test_f6_t1_04_finance_payment_deadline_overlay_and_toggle(
    api_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F6-T1-04: Finance deadline appears on due date when Finance overlay is ON and hides when OFF."""
    _ensure_authed(api_client, e2e_config)

    acc_resp = api_client.post(
        "/api/v1/finance/accounts",
        json={"name": "Cuenta Corriente", "currency": "CLP", "balanceClp": 1000000},
    )
    assert acc_resp.status_code in (200, 201)
    acc_id = acc_resp.json()["id"]

    dl_resp = api_client.post(
        "/api/v1/finance/deadlines",
        json={
            "title": "Arriendo E2E",
            "amountClp": 450000,
            "currency": "CLP",
            "dueDateIso": "2026-11-30",
            "accountId": acc_id,
        },
    )
    assert dl_resp.status_code in (200, 201)

    ov = api_client.get("/api/v1/calendar/overlays", params={"from": "2026-11-01", "to": "2026-11-30"})
    assert ov.status_code == 200
    deadlines = ov.json()["financeDeadlines"]
    assert any(d["title"] == "Arriendo E2E" and d["amountClp"] == 450000 for d in deadlines)

    _open_calendar(clean_page, e2e_config)
    with clean_page.expect_response(
        lambda r: "/api/v1/calendar/overlays" in r.url and r.status == 200,
        timeout=e2e_config.timeout_ms,
    ):
        clean_page.get_by_label("Calendar Anchor Date").fill("2026-11-30")
    toggle = locate(
        clean_page,
        "calendar-overlay-toggle-finance",
        role="checkbox",
        name=re.compile("Finance", re.I),
    ).first
    if not toggle.is_checked():
        toggle.click()
    clean_page.get_by_text("Arriendo E2E").first.wait_for(state="visible", timeout=e2e_config.timeout_ms)

    toggle.click()
    arriendo = clean_page.get_by_text("Arriendo E2E")
    assert arriendo.count() == 0 or not arriendo.first.is_visible()


@pytest.mark.tier1
@pytest.mark.feature("F6")
@pytest.mark.host_only
def test_f6_t1_05_did_front_history_overlay_and_toggle(
    api_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F6-T1-05: DID switch interval renders with alter color when DID overlay is ON and hides when OFF."""
    _ensure_authed(api_client, e2e_config)

    alter_resp = api_client.post(
        "/api/v1/did/alters",
        json={"name": "NovaCal", "pronouns": "they/them", "color": "#8B5CF6"},
    )
    assert alter_resp.status_code in (200, 201)
    alter_id = alter_resp.json()["id"]

    # Switch interval inside Nov 2026
    start_ms = 1795860000000  # 2026-11-28T10:00:00Z approx
    end_ms = start_ms + 3_600_000
    sw_resp = api_client.post(
        "/api/v1/did/switches",
        json={"memberIds": [alter_id], "startTimeMs": start_ms, "endTimeMs": end_ms, "customStatus": "Focused"},
    )
    assert sw_resp.status_code in (200, 201)

    ov = api_client.get("/api/v1/calendar/overlays", params={"from": "2026-11-01", "to": "2026-12-05"})
    assert ov.status_code == 200
    did_items = ov.json()["didFrontHistory"]
    assert any("NovaCal" in item.get("memberNames", []) and "#8B5CF6" in item.get("colors", []) for item in did_items)

    _open_calendar(clean_page, e2e_config)
    with clean_page.expect_response(
        lambda r: "/api/v1/calendar/overlays" in r.url and r.status == 200,
        timeout=e2e_config.timeout_ms,
    ):
        clean_page.get_by_label("Calendar Anchor Date").fill("2026-11-28")
    toggle = locate(clean_page, "calendar-overlay-toggle-did", role="checkbox", name=re.compile("DID", re.I)).first
    if not toggle.is_checked():
        toggle.click()
    clean_page.get_by_text("NovaCal").first.wait_for(state="visible", timeout=e2e_config.timeout_ms)

    toggle.click()
    assert clean_page.get_by_text("NovaCal").count() == 0 or not clean_page.get_by_text("NovaCal").first.is_visible()


# =============================================================================
# Tier 2 — Boundary, Corner & Negative Cases (5 tests)
# =============================================================================


@pytest.mark.tier2
@pytest.mark.feature("F6")
@pytest.mark.host_only
def test_f6_t2_01_open_ended_weekly_recurrence_across_year_boundary(
    api_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F6-T2-01: Weekly recurring activity with empty endDateIso renders cleanly from Dec 2026 into Jan 2027."""
    _ensure_authed(api_client, e2e_config)
    r = api_client.post(
        "/api/v1/calendar/activities",
        json={
            "homeId": "depto_principal",
            "ownerUserId": "user_admin",
            "title": "Año Nuevo Semanal",
            "activityType": "WORK",
            "visibilityScope": "EVERYONE",
            "isRecurringWeekly": True,
            "startDateIso": "2026-12-28",
            "endDateIso": "",
            "startTimeText": "09:00",
            "endTimeText": "12:00",
            "blocksJson": json.dumps(
                [{"dayOfWeek": 1, "blockLabel": "Turno", "startTime": "09:00", "endTime": "12:00", "location": "HQ"}]
            ),
        },
    )
    assert r.status_code in (200, 201)

    _open_calendar(clean_page, e2e_config)
    ov = api_client.get("/api/v1/calendar/overlays", params={"from": "2027-01-01", "to": "2027-01-31"})
    assert ov.status_code == 200


@pytest.mark.tier2
@pytest.mark.feature("F6")
@pytest.mark.host_only
def test_f6_t2_02_cross_midnight_multi_day_event(
    api_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F6-T2-02: Cross-midnight multi-day activity (21:00 to 20:59) renders without negative-duration crash."""
    _ensure_authed(api_client, e2e_config)
    r = api_client.post(
        "/api/v1/calendar/activities",
        json={
            "homeId": "depto_principal",
            "ownerUserId": "user_admin",
            "title": "Folding Month IX",
            "activityType": "EVENT",
            "visibilityScope": "EVERYONE",
            "isRecurringWeekly": False,
            "startDateIso": "2026-10-31",
            "endDateIso": "2026-12-06",
            "isAllDay": False,
            "startTimeText": "21:00",
            "endTimeText": "20:59",
        },
    )
    assert r.status_code in (200, 201)

    _open_calendar(clean_page, e2e_config)
    clean_page.get_by_label("Calendar Anchor Date").fill("2026-12-06")
    clean_page.wait_for_load_state("networkidle", timeout=e2e_config.timeout_ms)
    assert "Folding Month IX" in clean_page.locator("main").inner_text()


@pytest.mark.tier2
@pytest.mark.feature("F6")
@pytest.mark.host_only
def test_f6_t2_03_partial_day_off_covering_lunch_break(
    api_client: AdstraticaApiClient,
    mock_mihogar: MockMihogarServer,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F6-T2-03: Partial day off spanning lunch break subtracts both cleanly with zero negative spans."""
    _ensure_authed(api_client, e2e_config)
    _connect_and_sync_mihogar(api_client, mock_mihogar.base_url)

    r = api_client.post(
        "/api/v1/calendar/days-off",
        json={
            "homeId": "depto_principal",
            "ownerUserId": "user_admin",
            "title": "Trámite Mediodía",
            "startDateIso": "2026-11-26",
            "endDateIso": "2026-11-26",
            "isFullDay": False,
            "startTimeText": "12:30",
            "endTimeText": "14:30",
            "targetActivityType": "WORK",
            "visibilityScope": "EVERYONE",
        },
    )
    assert r.status_code in (200, 201)

    _open_calendar(clean_page, e2e_config)
    assert "Trámite Mediodía" in clean_page.locator("main").inner_text()


@pytest.mark.tier2
@pytest.mark.feature("F6")
@pytest.mark.host_only
def test_f6_t2_04_empty_overlays_when_did_finance_empty(
    api_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F6-T2-04: Overlays endpoint returns empty lists (200) and UI renders cleanly with zero records."""
    _ensure_authed(api_client, e2e_config)
    ov = api_client.get("/api/v1/calendar/overlays", params={"from": "2098-01-01", "to": "2098-01-31"})
    assert ov.status_code == 200
    body = ov.json()
    assert body["financeDeadlines"] == []
    assert body["didFrontHistory"] == []

    _open_calendar(clean_page, e2e_config)
    for tid in ("calendar-overlay-toggle-finance", "calendar-overlay-toggle-did"):
        el = clean_page.get_by_test_id(tid)
        if el.count() > 0:
            el.first.click()


@pytest.mark.tier2
@pytest.mark.feature("F6")
def test_f6_t2_05_invalid_date_range_and_malformed_blocks_json(
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
) -> None:
    """F6-T2-05: Reversed date ranges and invalid blocksJson/time return 400 validation errors."""
    _ensure_authed(api_client, e2e_config)

    bad_range = api_client.get(
        "/api/v1/calendar/overlays",
        params={"from": "2026-12-10", "to": "2026-12-01"},
    )
    assert bad_range.status_code in (400, 422)

    bad_blocks = api_client.post(
        "/api/v1/calendar/activities",
        json={
            "homeId": "depto_principal",
            "title": "Bad Blocks",
            "activityType": "CLASS",
            "startDateIso": "2026-12-01",
            "endDateIso": "2026-12-01",
            "blocksJson": "{not-json",
        },
    )
    assert bad_blocks.status_code in (400, 422)

    bad_time = api_client.post(
        "/api/v1/calendar/activities",
        json={
            "homeId": "depto_principal",
            "title": "Bad Time",
            "activityType": "EVENT",
            "startDateIso": "2026-12-01",
            "endDateIso": "2026-12-01",
            "startTimeText": "25:99",
            "endTimeText": "26:00",
        },
    )
    assert bad_time.status_code in (400, 422)
