"""F4: MiHogar-Core Two-Way Sync Connector E2E tests (5 Tier 1 + 6 Tier 2)."""

from __future__ import annotations

import copy
import time

import pytest
from playwright.sync_api import Page

from config import E2EConfig
from fixtures.mock_mihogar import MAX_BODY_BYTES, MockMihogarServer, create_default_mihogar_seed
from helpers.api_client import AdstraticaApiClient, next_isolated_cf_ip
from helpers.playwright_helper import login_owner_ui


def _ensure_authed(client: AdstraticaApiClient, cfg: E2EConfig) -> AdstraticaApiClient:
    if client.default_cf_ip is None:
        client.set_default_cf_ip(next_isolated_cf_ip())
    client.ensure_owner_session(
        cfg.owner_password,
        username=cfg.owner_username,
        display_name=cfg.owner_display_name,
        totp_secret=cfg.totp_secret or None,
    )
    return client


def _ui_login_or_setup(page: Page, cfg: E2EConfig) -> None:
    login_owner_ui(
        page,
        cfg.base_url,
        cfg.owner_password,
        cfg.totp_secret or None,
        username=cfg.owner_username,
        display_name=cfg.owner_display_name,
        timeout_ms=cfg.timeout_ms,
    )


def _connect_mihogar(
    client: AdstraticaApiClient,
    server_url: str,
    username: str,
    pin: str,
    home_id: str = "depto_principal",
):
    return client.post(
        "/api/v1/mihogar/connect",
        json={
            "serverUrl": server_url,
            "username": username,
            "pin": pin,
            "homeId": home_id,
        },
    )


# =============================================================================
# Tier 1 — Happy Path (5 tests)
# =============================================================================


@pytest.mark.tier1
@pytest.mark.feature("F4")
@pytest.mark.host_only
def test_f4_t1_01_configure_mihogar_authenticate_and_fetch_homes(
    api_client: AdstraticaApiClient,
    mock_mihogar: MockMihogarServer,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """F4-T1-01: Connect to mock MiHogar, authenticate via PIN, pull homes and depto_principal model3d."""
    _ensure_authed(api_client, e2e_config)
    conn = _connect_mihogar(api_client, mock_mihogar.base_url, "admin", "1234")
    assert conn.status_code in (200, 201), f"MiHogar connect failed: {conn.status_code} {conn.text}"

    homes_resp = api_client.get("/api/v1/mihogar/homes")
    assert homes_resp.status_code == 200
    homes = homes_resp.json() if isinstance(homes_resp.json(), list) else homes_resp.json().get("homes", [])
    home_ids = {h["homeId"] for h in homes}
    assert {"depto_principal", "segundo_hogar"}.issubset(home_ids)

    sync_resp = api_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"})
    assert sync_resp.status_code == 200

    model_resp = api_client.get("/api/v1/mihogar/homes/depto_principal/model3d")
    assert model_resp.status_code == 200
    model = model_resp.json()
    assert len(model.get("sectors3D", [])) == 11
    assert len(model.get("locations3D", [])) == 40

    logged_paths = [r.path for r in mock_mihogar.request_log]
    assert "/api/v1/auth/login" in logged_paths
    assert "/api/v1/homes" in logged_paths

    _ui_login_or_setup(clean_page, e2e_config)
    clean_page.goto(f"{e2e_config.base_url}/#/mihogar", wait_until="domcontentloaded")
    clean_page.wait_for_load_state("networkidle", timeout=e2e_config.timeout_ms)
    body_text = clean_page.locator("main").inner_text()
    assert "Departamento Principal" in body_text or "Cocina" in body_text or "depto_principal" in body_text


@pytest.mark.tier1
@pytest.mark.feature("F4")
def test_f4_t1_02_bidirectional_push_and_pull_round_trip(
    api_client: AdstraticaApiClient,
    mock_mihogar: MockMihogarServer,
    e2e_config: E2EConfig,
) -> None:
    """F4-T1-02: Push new Adstratica inventory/task to MiHogar and pull external MiHogar items back."""
    _ensure_authed(api_client, e2e_config)
    assert _connect_mihogar(api_client, mock_mihogar.base_url, "admin", "1234").status_code in (200, 201)
    assert api_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200

    now_ms = int(time.time() * 1000)
    inv_create = api_client.post(
        "/api/v1/mihogar/inventory",
        json={
            "homeId": "depto_principal",
            "productName": "Yerba Mate E2E",
            "locationId": 4,
            "currentQuantity": 2.0,
            "minThreshold": 1.0,
            "unitPriceClp": 4500,
            "visibilityMode": "PUBLIC",
        },
    )
    assert inv_create.status_code in (200, 201), f"Create inventory failed: {inv_create.status_code} {inv_create.text}"

    task_create = api_client.post(
        "/api/v1/calendar/tasks",
        json={
            "homeId": "depto_principal",
            "title": "Comprar Filtro Agua E2E",
            "dueDateIso": "2026-12-05",
            "priority": "HIGH",
            "visibilityScope": "EVERYONE",
        },
    )
    assert task_create.status_code in (200, 201), f"Create task failed: {task_create.status_code} {task_create.text}"

    assert api_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200

    with mock_mihogar.repo.lock:
        home = mock_mihogar.repo.state["homes"]["depto_principal"]
        assert any(o["productName"] == "Yerba Mate E2E" for o in home["inventoryObjects"])
        assert any(t["title"] == "Comprar Filtro Agua E2E" for t in home["calendarTasks"])

        # Add external item directly on Mock MiHogar
        home["inventoryObjects"].append(
            {
                "inventoryId": 5555,
                "homeId": "depto_principal",
                "productId": 5555,
                "productName": "Té Verde Externo",
                "locationId": 4,
                "ownerUserId": "user_admin",
                "currentQuantity": 3.0,
                "minThreshold": 1.0,
                "shelfHeightRatio": 0.5,
                "visibilityMode": "PUBLIC",
                "apparentItemName": None,
                "apparentValueClp": None,
                "unitPriceClp": 3200,
                "isDeleted": False,
                "updatedAtMillis": now_ms + 2000,
            }
        )

    assert api_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200
    model = api_client.get("/api/v1/mihogar/homes/depto_principal/model3d").json()
    assert any(o["productName"] == "Té Verde Externo" for o in model["inventoryObjects"])


@pytest.mark.tier1
@pytest.mark.feature("F4")
def test_f4_t1_03_lww_conflict_resolution_updated_at_gte(
    api_client: AdstraticaApiClient,
    mock_mihogar: MockMihogarServer,
    e2e_config: E2EConfig,
) -> None:
    """F4-T1-03: Newer server timestamp wins on pull; equal timestamp push wins per >= tie-breaker."""
    _ensure_authed(api_client, e2e_config)
    assert _connect_mihogar(api_client, mock_mihogar.base_url, "admin", "1234").status_code in (200, 201)
    assert api_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200

    # 1. Server advances item 101 to qty=5.0 at newer_ts
    with mock_mihogar.repo.lock:
        inv_list = mock_mihogar.repo.state["homes"]["depto_principal"]["inventoryObjects"]
        item = next(o for o in inv_list if o["inventoryId"] == 101)
        newer_ts = int(item["updatedAtMillis"]) + 50_000
        item["currentQuantity"] = 5.0
        item["updatedAtMillis"] = newer_ts

    assert api_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200
    model1 = api_client.get("/api/v1/mihogar/homes/depto_principal/model3d").json()
    ad_item1 = next(o for o in model1["inventoryObjects"] if o["inventoryId"] == 101)
    assert ad_item1["currentQuantity"] == 5.0

    # 2. Equal-timestamp tie-breaker (>=): push qty=9.0 at exact newer_ts
    upd = api_client.put(
        "/api/v1/mihogar/inventory/101",
        json={"currentQuantity": 9.0, "updatedAtMillis": newer_ts},
    )
    assert upd.status_code == 200
    assert api_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200

    with mock_mihogar.repo.lock:
        inv_list = mock_mihogar.repo.state["homes"]["depto_principal"]["inventoryObjects"]
        srv_item = next(o for o in inv_list if o["inventoryId"] == 101)
        assert srv_item["currentQuantity"] == 9.0


@pytest.mark.tier1
@pytest.mark.feature("F4")
def test_f4_t1_04_is_deleted_tombstone_propagation_and_pruning(
    api_client: AdstraticaApiClient,
    mock_mihogar: MockMihogarServer,
    e2e_config: E2EConfig,
) -> None:
    """F4-T1-04: Deleting items on either side propagates isDeleted tombstones without resurrection."""
    _ensure_authed(api_client, e2e_config)
    assert _connect_mihogar(api_client, mock_mihogar.base_url, "admin", "1234").status_code in (200, 201)

    now_ms = int(time.time() * 1000)
    with mock_mihogar.repo.lock:
        mock_mihogar.repo.state["homes"]["depto_principal"]["inventoryObjects"].append(
            {
                "inventoryId": 6001,
                "homeId": "depto_principal",
                "productId": 6001,
                "productName": "Borrame Remoto",
                "locationId": 4,
                "ownerUserId": "user_admin",
                "currentQuantity": 1.0,
                "minThreshold": 0.0,
                "shelfHeightRatio": 0.5,
                "visibilityMode": "PUBLIC",
                "apparentItemName": None,
                "apparentValueClp": None,
                "unitPriceClp": 1000,
                "isDeleted": False,
                "updatedAtMillis": now_ms,
            }
        )

    assert api_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200

    # Delete 101 locally in Adstratica -> should disappear on Mock MiHogar after sync
    del_resp = api_client.delete("/api/v1/mihogar/inventory/101")
    assert del_resp.status_code in (200, 204)
    assert api_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200

    with mock_mihogar.repo.lock:
        inv = mock_mihogar.repo.state["homes"]["depto_principal"]["inventoryObjects"]
        assert not any(o["inventoryId"] == 101 and not o.get("isDeleted") for o in inv)
        target = next(o for o in inv if o["inventoryId"] == 6001)
        target["isDeleted"] = True
        target["updatedAtMillis"] = now_ms + 10_000

    # Sync again -> remote tombstone removes 6001 from Adstratica and stays gone on follow-up sync
    assert api_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200
    assert api_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200
    model = api_client.get("/api/v1/mihogar/homes/depto_principal/model3d").json()
    inv_ids = {o["inventoryId"] for o in model["inventoryObjects"] if not o.get("isDeleted")}
    assert 101 not in inv_ids
    assert 6001 not in inv_ids


@pytest.mark.tier1
@pytest.mark.feature("F4")
def test_f4_t1_05_privacy_modes_and_everyone_self_filtering(
    api_client: AdstraticaApiClient,
    mock_mihogar: MockMihogarServer,
    e2e_config: E2EConfig,
) -> None:
    """F4-T1-05: Non-owner sync omits HIDDEN/SELF, masks CAMOUFLAGED values, and recomputes receipt totals."""
    _ensure_authed(api_client, e2e_config)
    assert _connect_mihogar(api_client, mock_mihogar.base_url, "stellarica", "2345").status_code in (200, 201)
    assert api_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200

    model = api_client.get("/api/v1/mihogar/homes/depto_principal/model3d").json()
    inv_by_id = {o["inventoryId"]: o for o in model["inventoryObjects"]}
    assert 102 not in inv_by_id, "HIDDEN item 102 must be omitted for non-owner stellarica"
    assert "Regalo Sorpresa Secreto" not in str(model)

    assert inv_by_id[103]["productName"] == "Caja Genérica"
    assert inv_by_id[103]["unitPriceClp"] == 1500
    assert "Chocolate Importado Premium" not in str(inv_by_id[103])

    act_titles = {a["title"] for a in model.get("calendarActivities", [])}
    assert "Cita Privada Admin" not in act_titles, "SELF activity 903 must be omitted for stellarica"

    receipt = next(r for r in model["pastReceipts"] if r["receiptId"] == 701)
    # Pan (2*2500=5000) + HIDDEN omitted + CAMOUFLAGED (2000) - 500 globalDiscount = 6500
    assert receipt["realTotalClp"] == 6500
    assert "Objeto Privado Admin" not in str(receipt)


# =============================================================================
# Tier 2 — Boundary, Corner & Negative Cases (6 tests)
# =============================================================================


@pytest.mark.tier2
@pytest.mark.feature("F4")
def test_f4_t2_01_five_mb_sync_payload_limit_guard_413(
    api_client: AdstraticaApiClient,
    mock_mihogar: MockMihogarServer,
    e2e_config: E2EConfig,
) -> None:
    """F4-T2-01: Oversized sync payload (>5 MB) either batches cleanly under 5 MB or handles 413 safely."""
    _ensure_authed(api_client, e2e_config)
    assert _connect_mihogar(api_client, mock_mihogar.base_url, "admin", "1234").status_code in (200, 201)
    assert api_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200
    mock_mihogar.clear_request_log()

    # Seed >5 MB across local activities
    chunk_note = "X" * 900_000
    for idx in range(7):
        r = api_client.post(
            "/api/v1/calendar/activities",
            json={
                "homeId": "depto_principal",
                "title": f"Big Activity {idx}",
                "activityType": "EVENT",
                "visibilityScope": "EVERYONE",
                "startDateIso": "2026-12-10",
                "endDateIso": "2026-12-10",
                "notes": chunk_note,
            },
        )
        assert r.status_code in (200, 201, 413)

    sync_resp = api_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"})
    assert sync_resp.status_code in (200, 413, 422), (
        f"Expected 413/422 or chunked 200 on >5 MB sync, got {sync_resp.status_code} {sync_resp.text}"
    )
    assert api_client.health().status_code == 200
    if sync_resp.status_code == 200:
        sync_reqs = [r for r in mock_mihogar.request_log if r.path.endswith("/sync")]
        assert len(sync_reqs) >= 1, "Expected /sync batch request(s) in mock_mihogar.request_log on 200"
        assert all(r.body_bytes < MAX_BODY_BYTES for r in sync_reqs)


@pytest.mark.tier2
@pytest.mark.feature("F4")
def test_f4_t2_02_read_only_home_membership_rejection_403(
    api_client: AdstraticaApiClient,
    mock_mihogar: MockMihogarServer,
    e2e_config: E2EConfig,
) -> None:
    """F4-T2-02: READ_ONLY user can pull model3d (200) but mutating sync handles 403 gracefully."""
    _ensure_authed(api_client, e2e_config)
    assert _connect_mihogar(api_client, mock_mihogar.base_url, "readonly_user", "4567").status_code in (200, 201)

    pull_resp = api_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal", "mode": "pull"})
    assert pull_resp.status_code in (200, 403)
    assert api_client.get("/api/v1/mihogar/homes/depto_principal/model3d").status_code == 200

    with mock_mihogar.repo.lock:
        home_before = copy.deepcopy(mock_mihogar.repo.state["homes"]["depto_principal"])

    # Create local mutation and try push sync as READ_ONLY
    api_client.post(
        "/api/v1/mihogar/inventory",
        json={
            "homeId": "depto_principal",
            "productName": "ReadOnly Attempt",
            "locationId": 4,
            "currentQuantity": 1.0,
        },
    )
    push_resp = api_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"})
    assert push_resp.status_code in (200, 403, 422), (
        f"Expected 403/422 or explicit rejected 200 on READ_ONLY push, got {push_resp.status_code} {push_resp.text}"
    )
    if push_resp.status_code == 200:
        push_body = push_resp.json()
        push_text = push_resp.text
        rejected = (
            push_body.get("ok") is False
            or push_body.get("synced") is False
            or str(push_body.get("status", "")).upper() in ("ERROR", "REJECTED", "FAILED", "READ_ONLY", "FORBIDDEN")
            or "READ_ONLY" in push_text
            or "403" in push_text
            or "not synced" in push_text.lower()
        )
        assert rejected, f"Expected explicit error/rejected status on 200 READ_ONLY push, got {push_text}"
    assert api_client.health().status_code == 200
    with mock_mihogar.repo.lock:
        home_after = mock_mihogar.repo.state["homes"]["depto_principal"]
        inv = home_after["inventoryObjects"]
        assert not any(o["productName"] == "ReadOnly Attempt" for o in inv)
        assert home_after == home_before


@pytest.mark.tier2
@pytest.mark.feature("F4")
def test_f4_t2_03_non_owner_cannot_overwrite_hidden_camouflaged_metadata(
    api_client: AdstraticaApiClient,
    mock_mihogar: MockMihogarServer,
    e2e_config: E2EConfig,
) -> None:
    """F4-T2-03: Non-owner updates preserve owner productName/unitPriceClp/visibilityMode and block HIDDEN delete."""
    _ensure_authed(api_client, e2e_config)
    assert _connect_mihogar(api_client, mock_mihogar.base_url, "stellarica", "2345").status_code in (200, 201)
    assert api_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200

    api_client.put(
        "/api/v1/mihogar/inventory/103",
        json={
            "productName": "Tampered Name",
            "currentQuantity": 7.0,
            "unitPriceClp": 1,
            "visibilityMode": "PUBLIC",
        },
    )
    assert api_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200

    with mock_mihogar.repo.lock:
        inv = {
            o["inventoryId"]: o for o in mock_mihogar.repo.state["homes"]["depto_principal"]["inventoryObjects"]
        }
        assert 102 in inv
        assert inv[103]["productName"] == "Chocolate Importado Premium"
        assert inv[103]["unitPriceClp"] == 12990
        assert inv[103]["visibilityMode"] == "CAMOUFLAGED"


@pytest.mark.tier2
@pytest.mark.feature("F4")
def test_f4_t2_04_mihogar_auth_lockout_429_and_must_set_pin(
    api_client: AdstraticaApiClient,
    mock_mihogar: MockMihogarServer,
    e2e_config: E2EConfig,
) -> None:
    """F4-T2-04: Connector surfaces 429 RATE_LIMITED and MUST_SET_PIN states cleanly without loops."""
    _ensure_authed(api_client, e2e_config)

    # 1. Account with mustSetPin=True
    r_pin = _connect_mihogar(api_client, mock_mihogar.base_url, "new_user", "")
    assert r_pin.status_code in (200, 409, 428) or (
        r_pin.status_code in (400, 401) and "MUST_SET_PIN" in r_pin.text
    ), f"Expected MUST_SET_PIN handling, got {r_pin.status_code} {r_pin.text}"
    if r_pin.status_code == 200:
        pin_body = r_pin.json()
        assert (
            pin_body.get("status") == "MUST_SET_PIN"
            or pin_body.get("code") == "MUST_SET_PIN"
            or "MUST_SET_PIN" in r_pin.text
        ), f"Expected MUST_SET_PIN in 200 response, got {r_pin.text}"
        assert pin_body.get("connected") is not True

    # 2. Trigger 5 wrong PIN attempts for toty -> 429 RATE_LIMITED
    attempts: list[tuple[int, str]] = []
    for _ in range(6):
        r = _connect_mihogar(api_client, mock_mihogar.base_url, "toty", "0000")
        attempts.append((r.status_code, r.text))
    assert any(
        code == 429 or "RATE_LIMITED" in text or "429" in text
        for code, text in attempts
    ), f"Expected 429/RATE_LIMITED after repeated wrong PINs, got {attempts}"

    last = _connect_mihogar(api_client, mock_mihogar.base_url, "toty", "3456")
    assert last.status_code == 429 or (
        last.status_code in (200, 401, 422) and ("RATE_LIMITED" in last.text or "429" in last.text)
    ), f"Expected 429 or RATE_LIMITED error on locked-out user, got {last.status_code} {last.text}"
    if last.status_code == 200:
        assert last.json().get("connected") is not True
    assert api_client.health().status_code == 200


@pytest.mark.tier2
@pytest.mark.feature("F4")
def test_f4_t2_05_duplicate_sector_names_and_missing_is_deleted_pruning(
    api_client: AdstraticaApiClient,
    mock_mihogar: MockMihogarServer,
    e2e_config: E2EConfig,
) -> None:
    """F4-T2-05: Distinguishes duplicate sector names by sectorId and prunes deleted SYNCED sectors safely."""
    _ensure_authed(api_client, e2e_config)
    assert _connect_mihogar(api_client, mock_mihogar.base_url, "admin", "1234").status_code in (200, 201)
    assert api_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200

    model1 = api_client.get("/api/v1/mihogar/homes/depto_principal/model3d").json()
    sector_ids_1 = {s["sectorId"] for s in model1["sectors3D"]}
    assert {1, 2, 3, 9, 10, 11}.issubset(sector_ids_1), "Duplicate sector names must stay distinct by sectorId"

    with mock_mihogar.repo.lock:
        sectors = mock_mihogar.repo.state["homes"]["depto_principal"]["sectors3D"]
        mock_mihogar.repo.state["homes"]["depto_principal"]["sectors3D"] = [
            s for s in sectors if s["sectorId"] != 11
        ]

    assert api_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200
    model2 = api_client.get("/api/v1/mihogar/homes/depto_principal/model3d").json()
    sector_ids_2 = {s["sectorId"] for s in model2["sectors3D"]}
    assert 11 not in sector_ids_2
    assert 3 in sector_ids_2


@pytest.mark.tier2
@pytest.mark.feature("F4")
def test_f4_t2_06_mihogar_unreachable_preserves_local_queue(
    api_client: AdstraticaApiClient,
    e2e_config: E2EConfig,
) -> None:
    """F4-T2-06: Offline sync preserves PENDING_UPLOAD queue and pushes cleanly when MiHogar returns."""
    _ensure_authed(api_client, e2e_config)
    seed = create_default_mihogar_seed()
    srv1 = MockMihogarServer(initial_state=seed).start()
    saved_port = srv1.port
    try:
        assert _connect_mihogar(api_client, srv1.base_url, "admin", "1234").status_code in (200, 201)
        assert api_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"}).status_code == 200
    finally:
        srv1.stop()

    # Queue local inventory change while MiHogar is offline
    create_resp = api_client.post(
        "/api/v1/mihogar/inventory",
        json={
            "homeId": "depto_principal",
            "productName": "Pendiente Offline E2E",
            "locationId": 4,
            "currentQuantity": 4.0,
            "minThreshold": 1.0,
            "unitPriceClp": 1990,
            "visibilityMode": "PUBLIC",
        },
    )
    assert create_resp.status_code in (200, 201)

    offline_sync = api_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"})
    assert offline_sync.status_code in (400, 502, 503, 504) or offline_sync.json().get("ok") is False

    model_offline = api_client.get("/api/v1/mihogar/homes/depto_principal/model3d").json()
    assert any(o["productName"] == "Pendiente Offline E2E" for o in model_offline["inventoryObjects"])

    # Restart MiHogar on the same port and sync again
    with MockMihogarServer(initial_state=seed, port=saved_port) as srv2:
        # Re-auth if server restarted with fresh tokens
        _connect_mihogar(api_client, srv2.base_url, "admin", "1234")
        online_sync = api_client.post("/api/v1/mihogar/sync", json={"homeId": "depto_principal"})
        assert online_sync.status_code == 200
        with srv2.repo.lock:
            assert any(
                o["productName"] == "Pendiente Offline E2E"
                for o in srv2.repo.state["homes"]["depto_principal"]["inventoryObjects"]
            )
