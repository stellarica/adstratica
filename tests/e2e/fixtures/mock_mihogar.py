"""Faithful local ThreadingHTTPServer double for MiHogar-Core Server v4.3.1 (HogarCoreServer.kt)."""

from __future__ import annotations

import copy
from dataclasses import dataclass
import hashlib
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import ipaddress
import json
from pathlib import Path
import re
import secrets
import socket
import threading
import time
from typing import Any
from urllib.parse import unquote, urlparse

MAX_BODY_BYTES: int = 5 * 1024 * 1024
MAX_SESSION_TOKENS: int = 10
PBKDF2_ITERATIONS: int = 120_000
TOKEN_RE = re.compile(r"^tok_[0-9a-f]{64}$")
PIN_RE = re.compile(r"^\d{4}$")
WEEK_MS: int = 7 * 24 * 60 * 60 * 1000
LOCKOUT_WINDOW_MS: int = 15 * 60 * 1000
AUTH_USERS_WINDOW_MS: int = 60 * 1000


def _now_ms() -> int:
    return int(time.time() * 1000)


def hash_pin_pbkdf2(pin: str, salt_hex: str | None = None, iterations: int = PBKDF2_ITERATIONS) -> str:
    """Hash a 4-digit PIN using PBKDF2-HMAC-SHA256 matching HogarCoreServer.kt."""
    salt = bytes.fromhex(salt_hex) if salt_hex else secrets.token_bytes(16)
    derived = hashlib.pbkdf2_hmac("sha256", pin.encode("utf-8"), salt, iterations, dklen=32)
    return f"pbkdf2${iterations}${salt.hex()}${derived.hex()}"


def verify_pin_hash(pin: str, stored_hash: str | None) -> tuple[bool, bool]:
    """Verify PIN against stored PBKDF2 (or legacy SHA-256) hash. Returns (matches, should_upgrade)."""
    if not stored_hash:
        return False, False
    if stored_hash.startswith("pbkdf2$"):
        parts = stored_hash.split("$")
        if len(parts) != 4:
            return False, False
        try:
            iterations = int(parts[1])
            salt = bytes.fromhex(parts[2])
            expected = bytes.fromhex(parts[3])
        except ValueError:
            return False, False
        actual = hashlib.pbkdf2_hmac("sha256", pin.encode("utf-8"), salt, iterations, dklen=len(expected))
        return hmac.compare_digest(actual, expected), False
    # Legacy SHA-256 hex fallback
    legacy = hashlib.sha256(pin.encode("utf-8")).hexdigest()
    matches = hmac.compare_digest(legacy.encode("utf-8"), stored_hash.encode("utf-8"))
    return matches, matches


def is_strong_token(token: str | None) -> bool:
    return bool(token and TOKEN_RE.match(token.strip()))


def generate_mihogar_token() -> str:
    return f"tok_{secrets.token_hex(32)}"


def _empty_home(home_id: str, name: str, description: str = "") -> dict[str, Any]:
    return {
        "homeId": home_id,
        "name": name,
        "description": description,
        "sectors3D": [],
        "locations3D": [],
        "inventoryObjects": [],
        "priceRecords": [],
        "pastReceipts": [],
        "purchaseRequests": [],
        "calendarActivities": [],
        "calendarDaysOff": [],
        "calendarTasks": [],
        "householdChores": [],
    }


def create_default_mihogar_seed() -> dict[str, Any]:
    """Create deterministic seed mirroring hogar_core_data.json structure & edge cases."""
    now = _now_ms()
    admin_tok = generate_mihogar_token()
    stellarica_tok = generate_mihogar_token()
    toty_tok = generate_mihogar_token()
    readonly_tok = generate_mihogar_token()

    # 11 sectors matching hogar_core_data.json:
    # 1-3 rotYDeg=0.0; 4-8 rotYDeg=90.0 (sector 4 Cocina with unsigned ARGB 4283417591);
    # 9-11 duplicate names (Balcón, Living, Comedor) at older updatedAtMillis
    sectors: list[dict[str, Any]] = [
        {
            "sectorId": 1, "homeId": "depto_principal", "name": "Balcón",
            "posX": 0.0, "posY": 0.0, "posZ": 0.0,
            "widthX": 2.4, "heightY": 2.6, "depthZ": 1.6,
            "colorHex": 4290292122, "rotYDeg": 0.0, "updatedAtMillis": now - 5000,
        },
        {
            "sectorId": 2, "homeId": "depto_principal", "name": "Living",
            "posX": 2.4, "posY": 0.0, "posZ": 0.0,
            "widthX": 4.2, "heightY": 2.6, "depthZ": 3.8,
            "colorHex": 4284782068, "rotYDeg": 0.0, "updatedAtMillis": now - 5000,
        },
        {
            "sectorId": 3, "homeId": "depto_principal", "name": "Comedor",
            "posX": 6.6, "posY": 0.0, "posZ": 0.0,
            "widthX": 3.4, "heightY": 2.6, "depthZ": 3.8,
            "colorHex": 4294951115, "rotYDeg": 0.0, "updatedAtMillis": now - 5000,
        },
        {
            "sectorId": 4, "homeId": "depto_principal", "name": "Cocina",
            "posX": 0.0, "posY": 0.0, "posZ": 3.8,
            "widthX": 3.6, "heightY": 2.6, "depthZ": 2.8,
            "colorHex": 4283417591, "rotYDeg": 90.0, "updatedAtMillis": now - 4000,
        },
        {
            "sectorId": 5, "homeId": "depto_principal", "name": "Logia",
            "posX": 3.6, "posY": 0.0, "posZ": 3.8,
            "widthX": 2.0, "heightY": 2.6, "depthZ": 2.8,
            "colorHex": 4287349578, "rotYDeg": 90.0, "updatedAtMillis": now - 4000,
        },
        {
            "sectorId": 6, "homeId": "depto_principal", "name": "Dormitorio Principal",
            "posX": 5.6, "posY": 0.0, "posZ": 3.8,
            "widthX": 4.4, "heightY": 2.6, "depthZ": 3.6,
            "colorHex": 4291681337, "rotYDeg": 90.0, "updatedAtMillis": now - 4000,
        },
        {
            "sectorId": 7, "homeId": "depto_principal", "name": "Baño",
            "posX": 0.0, "posY": 0.0, "posZ": 6.6,
            "widthX": 2.4, "heightY": 2.6, "depthZ": 2.2,
            "colorHex": 4283215696, "rotYDeg": 90.0, "updatedAtMillis": now - 4000,
        },
        {
            "sectorId": 8, "homeId": "depto_principal", "name": "Escritorio",
            "posX": 2.4, "posY": 0.0, "posZ": 6.6,
            "widthX": 3.2, "heightY": 2.6, "depthZ": 2.8,
            "colorHex": 4289379276, "rotYDeg": 90.0, "updatedAtMillis": now - 4000,
        },
        {
            "sectorId": 9, "homeId": "depto_principal", "name": "Balcón",
            "posX": -1.5, "posY": 0.0, "posZ": 0.0,
            "widthX": 1.5, "heightY": 2.6, "depthZ": 1.6,
            "colorHex": 4290292122, "rotYDeg": 0.0, "updatedAtMillis": now - 20000,
        },
        {
            "sectorId": 10, "homeId": "depto_principal", "name": "Living",
            "posX": 2.4, "posY": 0.0, "posZ": -2.0,
            "widthX": 2.5, "heightY": 2.6, "depthZ": 2.0,
            "colorHex": 4284782068, "rotYDeg": 0.0, "updatedAtMillis": now - 20000,
        },
        {
            "sectorId": 11, "homeId": "depto_principal", "name": "Comedor",
            "posX": 6.6, "posY": 0.0, "posZ": -2.0,
            "widthX": 2.5, "heightY": 2.6, "depthZ": 2.0,
            "colorHex": 4294951115, "rotYDeg": 0.0, "updatedAtMillis": now - 20000,
        },
    ]

    storage_cycle = ("AMBIENTE", "REFRIGERADO", "CONGELADO", "QUIMICOS")
    locations: list[dict[str, Any]] = []
    for loc_id in range(1, 41):
        sector_id = ((loc_id - 1) % 8) + 1
        stype = storage_cycle[(loc_id - 1) % 4]
        rel_x = -1.0 if loc_id == 1 else round(0.2 + ((loc_id % 4) * 0.45), 2)
        rel_z = round(0.2 + ((loc_id % 3) * 0.4), 2)
        locations.append(
            {
                "locationId": loc_id,
                "homeId": "depto_principal",
                "sectorId": sector_id,
                "name": f"Estante {loc_id}",
                "subCompartment": "Congelador" if stype == "CONGELADO" else "General",
                "storageType": stype,
                "relX": rel_x,
                "relY": 0.0,
                "relZ": rel_z,
                "boxWidth": 0.8,
                "boxHeight": 1.2,
                "boxDepth": 0.6,
                "updatedAtMillis": now - 3000,
            }
        )

    inventory: list[dict[str, Any]] = [
        {
            "inventoryId": 101,
            "homeId": "depto_principal",
            "productId": 1001,
            "productName": "Café en Grano",
            "locationId": 4,
            "ownerUserId": "user_admin",
            "currentQuantity": 2.0,
            "minThreshold": 1.0,
            "shelfHeightRatio": 0.5,
            "visibilityMode": "PUBLIC",
            "apparentItemName": None,
            "apparentValueClp": None,
            "unitPriceClp": 7990,
            "isDeleted": False,
            "updatedAtMillis": now - 2000,
        },
        {
            "inventoryId": 102,
            "homeId": "depto_principal",
            "productId": 1002,
            "productName": "Regalo Sorpresa Secreto",
            "locationId": 6,
            "ownerUserId": "user_admin",
            "currentQuantity": 1.0,
            "minThreshold": 0.0,
            "shelfHeightRatio": 0.8,
            "visibilityMode": "HIDDEN",
            "apparentItemName": None,
            "apparentValueClp": None,
            "unitPriceClp": 49990,
            "isDeleted": False,
            "updatedAtMillis": now - 2000,
        },
        {
            "inventoryId": 103,
            "homeId": "depto_principal",
            "productId": 1003,
            "productName": "Chocolate Importado Premium",
            "locationId": 4,
            "ownerUserId": "user_admin",
            "currentQuantity": 3.0,
            "minThreshold": 1.0,
            "shelfHeightRatio": 0.3,
            "visibilityMode": "CAMOUFLAGED",
            "apparentItemName": "Caja Genérica",
            "apparentValueClp": 1500,
            "unitPriceClp": 12990,
            "isDeleted": False,
            "updatedAtMillis": now - 2000,
        },
    ]

    price_records: list[dict[str, Any]] = [
        {
            "recordId": 501,
            "homeId": "depto_principal",
            "barcodeEan": "7801234567890",
            "productName": "Leche Descremada 1L",
            "storeName": "Lider",
            "capturedPriceClp": 1090,
            "normalPriceClp": 1290,
            "promoMinQty": 3,
            "promoBundlePriceClp": 2990,
            "unitMeasurePriceText": "$1.090 / L",
            "isOffer": True,
            "offerValidityText": "Hasta domingo",
            "capturedByUserId": "user_admin",
            "recordedDateText": "28/11/2026",
            "recordedAtMillis": now - 86_400_000,
        }
    ]

    past_receipts: list[dict[str, Any]] = [
        {
            "receiptId": 701,
            "homeId": "depto_principal",
            "storeName": "Lider",
            "branchName": "Providencia",
            "folioNumber": "99123",
            "purchaseDateText": "28/11/2026",
            "buyerUserId": "user_admin",
            "realTotalClp": 25000,
            "globalDiscountClp": 500,
            "items": [
                {
                    "receiptItemId": 7001,
                    "receiptId": 701,
                    "ownerUserId": "user_admin",
                    "barcodeEan": "7801111111111",
                    "realItemName": "Pan Integral",
                    "quantity": 2,
                    "realUnitPriceClp": 2500,
                    "discountClp": 0,
                    "visibilityMode": "PUBLIC",
                    "apparentItemName": None,
                    "apparentUnitPriceClp": None,
                },
                {
                    "receiptItemId": 7002,
                    "receiptId": 701,
                    "ownerUserId": "user_admin",
                    "barcodeEan": "7802222222222",
                    "realItemName": "Objeto Privado Admin",
                    "quantity": 1,
                    "realUnitPriceClp": 15000,
                    "discountClp": 0,
                    "visibilityMode": "HIDDEN",
                    "apparentItemName": None,
                    "apparentUnitPriceClp": None,
                },
                {
                    "receiptItemId": 7003,
                    "receiptId": 701,
                    "ownerUserId": "user_admin",
                    "barcodeEan": "7803333333333",
                    "realItemName": "Regalo Especial",
                    "quantity": 1,
                    "realUnitPriceClp": 5500,
                    "discountClp": 0,
                    "visibilityMode": "CAMOUFLAGED",
                    "apparentItemName": "Insumo Cocina",
                    "apparentUnitPriceClp": 2000,
                },
            ],
            "updatedAtMillis": now - 40_000,
        }
    ]

    purchase_requests: list[dict[str, Any]] = [
        {
            "requestId": 801,
            "homeId": "depto_principal",
            "requesterUserId": "user_admin",
            "requesterName": "Admin",
            "requestedItemName": "Detergente",
            "quantity": 1,
            "estimatedPriceClp": 8990,
            "visibilityMode": "PUBLIC",
            "apparentItemName": None,
            "apparentPriceClp": None,
            "status": "PENDIENTE",
            "targetScope": "EVERYONE",
            "itemsJson": json.dumps([{"name": "Detergente", "quantity": 1}]),
            "boughtAtMillis": None,
            "boughtByUserId": None,
            "boughtByName": None,
            "isDeleted": False,
            "updatedAtMillis": now - 10_000,
        }
    ]

    calendar_activities: list[dict[str, Any]] = [
        {
            "activityId": 901,
            "homeId": "depto_principal",
            "ownerUserId": "user_admin",
            "ownerName": "Admin",
            "title": "Pega Gendarmería",
            "activityType": "WORK",
            "visibilityScope": "EVERYONE",
            "colorHex": 4281908984,
            "location": "Centro",
            "notes": "Turno regular",
            "isRecurringWeekly": True,
            "startDateIso": "2026-11-01",
            "endDateIso": "",
            "isAllDay": False,
            "startTimeText": "09:00",
            "endTimeText": "17:48",
            "blocksJson": json.dumps([
                {
                    "dayOfWeek": d,
                    "blockLabel": "Jornada",
                    "startTime": "09:00",
                    "endTime": "17:48",
                    "location": "Centro",
                }
                for d in range(1, 6)
            ]),
            "lunchBreaksJson": json.dumps([
                {"dayOfWeek": d, "startTime": "13:00", "endTime": "14:00"}
                for d in range(1, 6)
            ]),
            "googleCalendarId": None,
            "googleEventId": None,
            "isDeleted": False,
            "updatedAtMillis": now - 10_000,
        },
        {
            "activityId": 902,
            "homeId": "depto_principal",
            "ownerUserId": "user_admin",
            "ownerName": "Admin",
            "title": "Navidad",
            "activityType": "EVENT",
            "visibilityScope": "EVERYONE",
            "colorHex": 4293980400,
            "location": "",
            "notes": "",
            "isRecurringWeekly": False,
            "startDateIso": "2026-12-25",
            "endDateIso": "2026-12-25",
            "isAllDay": True,
            "startTimeText": "",
            "endTimeText": "",
            "blocksJson": "[]",
            "lunchBreaksJson": "[]",
            "googleCalendarId": None,
            "googleEventId": None,
            "isDeleted": False,
            "updatedAtMillis": now - 10_000,
        },
        {
            "activityId": 903,
            "homeId": "depto_principal",
            "ownerUserId": "user_admin",
            "ownerName": "Admin",
            "title": "Cita Privada Admin",
            "activityType": "EVENT",
            "visibilityScope": "SELF",
            "colorHex": 4289379276,
            "location": "Privado",
            "notes": "Solo admin",
            "isRecurringWeekly": False,
            "startDateIso": "2026-11-30",
            "endDateIso": "2026-11-30",
            "isAllDay": False,
            "startTimeText": "18:00",
            "endTimeText": "19:00",
            "blocksJson": "[]",
            "lunchBreaksJson": "[]",
            "googleCalendarId": None,
            "googleEventId": None,
            "isDeleted": False,
            "updatedAtMillis": now - 10_000,
        },
    ]

    household_chores: list[dict[str, Any]] = [
        {
            "choreId": 951,
            "homeId": "depto_principal",
            "title": "Sacar basura",
            "notes": "",
            "scheduleMode": "EVERY_N_DAYS",
            "repeatEveryDays": 3,
            "daysOfWeekCsv": "2,5",
            "scheduledTimeText": "20:00",
            "nextDueDateIso": "2026-11-29",
            "assignedUserId": "user_admin",
            "assignedUserName": "Admin",
            "visibilityScope": "EVERYONE",
            "createdByUserId": "user_admin",
            "lastDoneByUserId": None,
            "lastDoneByName": None,
            "lastDoneAtMillis": None,
            "lastDoneDateText": None,
            "completionHistoryJson": "[]",
            "isDeleted": False,
            "updatedAtMillis": now - 10_000,
        }
    ]

    depto = _empty_home("depto_principal", "Departamento Principal", "Hogar principal")
    depto["sectors3D"] = sectors
    depto["locations3D"] = locations
    depto["inventoryObjects"] = inventory
    depto["priceRecords"] = price_records
    depto["pastReceipts"] = past_receipts
    depto["purchaseRequests"] = purchase_requests
    depto["calendarActivities"] = calendar_activities
    depto["householdChores"] = household_chores

    segundo = _empty_home("segundo_hogar", "Segundo Hogar / Bodega", "Bodega secundaria vacía")

    return {
        "users": [
            {
                "userId": "user_admin",
                "username": "admin",
                "displayName": "Admin",
                "pinHash": hash_pin_pbkdf2("1234"),
                "mustSetPin": False,
                "isAdmin": True,
                "apiToken": admin_tok,
                "sessionTokens": [admin_tok],
            },
            {
                "userId": "user_stellarica",
                "username": "stellarica",
                "displayName": "Stellarica",
                "pinHash": hash_pin_pbkdf2("2345"),
                "mustSetPin": False,
                "isAdmin": False,
                "apiToken": stellarica_tok,
                "sessionTokens": [stellarica_tok],
            },
            {
                "userId": "user_toty",
                "username": "toty",
                "displayName": "Toty",
                "pinHash": hash_pin_pbkdf2("3456"),
                "mustSetPin": False,
                "isAdmin": False,
                "apiToken": toty_tok,
                "sessionTokens": [toty_tok],
            },
            {
                "userId": "user_readonly",
                "username": "readonly_user",
                "displayName": "Solo Lectura",
                "pinHash": hash_pin_pbkdf2("4567"),
                "mustSetPin": False,
                "isAdmin": False,
                "apiToken": readonly_tok,
                "sessionTokens": [readonly_tok],
            },
            {
                "userId": "user_new",
                "username": "new_user",
                "displayName": "Nuevo Usuario",
                "pinHash": None,
                "mustSetPin": True,
                "isAdmin": False,
                "apiToken": "",
                "sessionTokens": [],
            },
        ],
        "memberships": [
            {"userId": "user_admin", "homeId": "depto_principal", "role": "OWNER"},
            {"userId": "user_admin", "homeId": "segundo_hogar", "role": "OWNER"},
            {"userId": "user_stellarica", "homeId": "depto_principal", "role": "MEMBER"},
            {"userId": "user_toty", "homeId": "depto_principal", "role": "MEMBER"},
            {"userId": "user_readonly", "homeId": "depto_principal", "role": "READ_ONLY"},
        ],
        "homes": {
            "depto_principal": depto,
            "segundo_hogar": segundo,
        },
    }


def load_hogar_core_json(json_path: str | Path) -> dict[str, Any]:
    """Load an existing hogar_core_data.json file into memory (deep copied)."""
    data = json.loads(Path(json_path).read_text(encoding="utf-8"))
    return copy.deepcopy(data)


def build_privacy_filtered_response(home: dict[str, Any], viewer_user_id: str) -> dict[str, Any]:
    """Apply HogarCoreServer.kt buildPrivacyFilteredResponse rules for a viewer."""
    filtered_inventory: list[dict[str, Any]] = []
    for obj in home.get("inventoryObjects", []):
        if obj.get("isDeleted"):
            continue
        vis = obj.get("visibilityMode", "PUBLIC")
        if obj.get("ownerUserId") == viewer_user_id or vis == "PUBLIC":
            filtered_inventory.append(copy.deepcopy(obj))
        elif vis == "HIDDEN":
            continue
        else:
            masked = copy.deepcopy(obj)
            masked["productName"] = obj.get("apparentItemName") or "Artículo reservado"
            apparent_val = obj.get("apparentValueClp")
            masked["unitPriceClp"] = apparent_val if apparent_val is not None else obj.get("unitPriceClp", 0)
            masked["apparentItemName"] = None
            filtered_inventory.append(masked)

    filtered_receipts: list[dict[str, Any]] = []
    for receipt in home.get("pastReceipts", []):
        visible_items: list[dict[str, Any]] = []
        for item in receipt.get("items", []):
            vis = item.get("visibilityMode", "PUBLIC")
            if item.get("ownerUserId") == viewer_user_id or vis == "PUBLIC":
                visible_items.append(copy.deepcopy(item))
            elif vis == "HIDDEN":
                continue
            else:
                masked_item = copy.deepcopy(item)
                masked_item["realItemName"] = item.get("apparentItemName") or "Artículo de hogar"
                apparent_price = item.get("apparentUnitPriceClp")
                masked_item["realUnitPriceClp"] = (
                    apparent_price if apparent_price is not None else item.get("realUnitPriceClp", 0)
                )
                visible_items.append(masked_item)
        subtotal = sum(
            (int(it.get("realUnitPriceClp", 0)) * int(it.get("quantity", 1))) - int(it.get("discountClp", 0))
            for it in visible_items
        )
        apparent_total = max(0, subtotal - int(receipt.get("globalDiscountClp", 0)))
        rc = copy.deepcopy(receipt)
        rc["items"] = visible_items
        rc["realTotalClp"] = apparent_total
        filtered_receipts.append(rc)

    now = _now_ms()
    filtered_requests: list[dict[str, Any]] = []
    for raw_req in home.get("purchaseRequests", []):
        req = copy.deepcopy(raw_req)
        if req.get("status") == "APROBADA":
            req["status"] = "COMPRADA"
            if req.get("boughtAtMillis") is None:
                req["boughtAtMillis"] = req.get("updatedAtMillis", now)
        if req.get("isDeleted"):
            continue
        if req.get("status") == "COMPRADA":
            fulfilled_at = req.get("boughtAtMillis") or req.get("updatedAtMillis", now)
            if (now - int(fulfilled_at)) > WEEK_MS:
                continue
        is_personal = req.get("targetScope") == "SELF" or req.get("visibilityMode") == "HIDDEN"
        if is_personal and req.get("requesterUserId") != viewer_user_id:
            continue
        filtered_requests.append(req)

    def _filter_scoped(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for item in items:
            if item.get("isDeleted"):
                continue
            if item.get("visibilityScope") == "SELF" and item.get("ownerUserId") != viewer_user_id:
                continue
            out.append(copy.deepcopy(item))
        return out

    filtered_chores: list[dict[str, Any]] = []
    for ch in home.get("householdChores", []):
        if ch.get("isDeleted"):
            continue
        is_personal = ch.get("visibilityScope") == "SELF"
        if is_personal and ch.get("createdByUserId") != viewer_user_id and ch.get("assignedUserId") != viewer_user_id:
            continue
        filtered_chores.append(copy.deepcopy(ch))

    return {
        "homeId": home["homeId"],
        "homeName": home.get("name", home["homeId"]),
        "serverTimestampMillis": now,
        "sectors3D": copy.deepcopy(home.get("sectors3D", [])),
        "locations3D": copy.deepcopy(home.get("locations3D", [])),
        "inventoryObjects": filtered_inventory,
        "priceRecords": copy.deepcopy(home.get("priceRecords", [])),
        "pastReceipts": filtered_receipts,
        "purchaseRequests": filtered_requests,
        "calendarActivities": _filter_scoped(home.get("calendarActivities", [])),
        "calendarDaysOff": _filter_scoped(home.get("calendarDaysOff", [])),
        "calendarTasks": _filter_scoped(home.get("calendarTasks", [])),
        "householdChores": filtered_chores,
    }


class _LoginRateLimiter:
    """Thread-safe replica of HogarCoreServer.kt LoginRateLimiter."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._failures: dict[str, list[int]] = {}
        self._locked_until: dict[str, int] = {}
        self._auth_users_hits: dict[str, list[int]] = {}

    def allow_auth_list_request(self, client_ip: str) -> bool:
        now = _now_ms()
        with self._lock:
            hits = [t for t in self._auth_users_hits.get(client_ip, []) if now - t < AUTH_USERS_WINDOW_MS]
            if len(hits) >= 60:
                self._auth_users_hits[client_ip] = hits
                return False
            hits.append(now)
            self._auth_users_hits[client_ip] = hits
            return True

    def check_locked(self, username: str, client_ip: str) -> int | None:
        now = _now_ms()
        keys = [f"user:{username.strip().lower()}", f"ip:{client_ip}"]
        with self._lock:
            max_rem = 0
            for k in keys:
                until = self._locked_until.get(k, 0)
                if until > now:
                    max_rem = max(max_rem, until - now)
                elif k in self._locked_until:
                    del self._locked_until[k]
            return max_rem if max_rem > 0 else None

    def record_failure(self, username: str, client_ip: str) -> int | None:
        now = _now_ms()
        user_key = f"user:{username.strip().lower()}"
        ip_key = f"ip:{client_ip}"
        with self._lock:
            locked_ms: int | None = None
            for key, threshold in ((user_key, 5), (ip_key, 15)):
                arr = [t for t in self._failures.get(key, []) if now - t < LOCKOUT_WINDOW_MS]
                arr.append(now)
                self._failures[key] = arr
                if len(arr) >= threshold:
                    self._locked_until[key] = now + LOCKOUT_WINDOW_MS
                    locked_ms = LOCKOUT_WINDOW_MS
            return locked_ms

    def clear_user_failures(self, username: str) -> None:
        user_key = f"user:{username.strip().lower()}"
        with self._lock:
            self._failures.pop(user_key, None)
            self._locked_until.pop(user_key, None)


@dataclass(frozen=True)
class RecordedRequest:
    method: str
    path: str
    headers: dict[str, str]
    body_bytes: int
    timestamp_ms: int


class _MihogarCoreRepo:
    """Thread-safe repository backing MockMihogarServer."""

    def __init__(self, initial_state: dict[str, Any] | None = None) -> None:
        self.lock = threading.RLock()
        self.state = copy.deepcopy(initial_state) if initial_state is not None else create_default_mihogar_seed()
        self.rate_limiter = _LoginRateLimiter()
        self.request_log: list[RecordedRequest] = []

    def log_request(self, method: str, path: str, headers: dict[str, str], body_bytes: int) -> None:
        with self.lock:
            self.request_log.append(
                RecordedRequest(
                    method=method,
                    path=path,
                    headers=dict(headers),
                    body_bytes=body_bytes,
                    timestamp_ms=_now_ms(),
                )
            )

    def get_public_users(self) -> list[dict[str, Any]]:
        with self.lock:
            return [
                {
                    "userId": u["userId"],
                    "username": u["username"],
                    "displayName": u["displayName"],
                    "mustSetPin": bool(u.get("mustSetPin", False) or not u.get("pinHash")),
                }
                for u in self.state.get("users", [])
            ]

    def login_user(self, username: str, pin: str | None, client_ip: str) -> tuple[int, dict[str, Any]]:
        locked = self.rate_limiter.check_locked(username, client_ip)
        if locked is not None:
            mins = max(1, (locked + 59_999) // 60_000)
            return 429, {
                "status": "RATE_LIMITED",
                "userId": None,
                "username": None,
                "displayName": None,
                "apiToken": None,
                "message": f"Demasiados intentos fallidos. Intenta nuevamente en {mins} min.",
                "isAdmin": False,
            }

        with self.lock:
            users = self.state.get("users", [])
            idx = next((i for i, u in enumerate(users) if u["username"].lower() == username.strip().lower()), -1)
            if idx == -1:
                self.rate_limiter.record_failure(username, client_ip)
                return 401, {
                    "status": "INVALID_CREDENTIALS",
                    "userId": None,
                    "username": None,
                    "displayName": None,
                    "apiToken": None,
                    "message": "Credenciales inválidas.",
                    "isAdmin": False,
                }
            user = users[idx]
            if user.get("mustSetPin") or not user.get("pinHash"):
                return 200, {
                    "status": "MUST_SET_PIN",
                    "userId": user["userId"],
                    "username": user["username"],
                    "displayName": user["displayName"],
                    "apiToken": None,
                    "message": "Primer inicio de sesión: debes establecer un PIN de 4 dígitos.",
                    "isAdmin": bool(user.get("isAdmin", False)),
                }

            pin_input = (pin or "").strip()
            if not pin_input:
                return 401, {
                    "status": "PIN_REQUIRED",
                    "userId": user["userId"],
                    "username": user["username"],
                    "displayName": user["displayName"],
                    "apiToken": None,
                    "message": "Ingresa tu PIN de 4 dígitos.",
                    "isAdmin": bool(user.get("isAdmin", False)),
                }

            matches, should_upgrade = verify_pin_hash(pin_input, user.get("pinHash"))
            if not matches:
                locked_ms = self.rate_limiter.record_failure(user["username"], client_ip)
                if locked_ms is not None:
                    mins = max(1, (locked_ms + 59_999) // 60_000)
                    return 429, {
                        "status": "RATE_LIMITED",
                        "userId": None,
                        "username": None,
                        "displayName": None,
                        "apiToken": None,
                        "message": f"Demasiados intentos fallidos. Cuenta bloqueada temporalmente por {mins} min.",
                        "isAdmin": False,
                    }
                return 401, {
                    "status": "INVALID_CREDENTIALS",
                    "userId": None,
                    "username": None,
                    "displayName": None,
                    "apiToken": None,
                    "message": "PIN incorrecto.",
                    "isAdmin": False,
                }

            self.rate_limiter.clear_user_failures(user["username"])
            session_token = generate_mihogar_token()
            tokens = [t for t in user.get("sessionTokens", []) if is_strong_token(t)]
            tokens.append(session_token)
            while len(tokens) > MAX_SESSION_TOKENS:
                tokens.pop(0)
            if should_upgrade:
                user["pinHash"] = hash_pin_pbkdf2(pin_input)
            user["mustSetPin"] = False
            user["apiToken"] = session_token
            user["sessionTokens"] = tokens
            return 200, {
                "status": "OK",
                "userId": user["userId"],
                "username": user["username"],
                "displayName": user["displayName"],
                "apiToken": session_token,
                "message": "Sesión iniciada.",
                "isAdmin": bool(user.get("isAdmin", False)),
            }

    def set_user_pin(self, username: str, raw_pin: str, client_ip: str) -> tuple[int, dict[str, Any]]:
        locked = self.rate_limiter.check_locked(username, client_ip)
        if locked is not None:
            mins = max(1, (locked + 59_999) // 60_000)
            return 429, {"message": f"Demasiados intentos. Espera {mins} min antes de reintentar."}

        pin = raw_pin.strip()
        if not PIN_RE.match(pin):
            return 400, {"message": "El PIN debe tener exactamente 4 dígitos numéricos."}

        with self.lock:
            users = self.state.get("users", [])
            idx = next((i for i, u in enumerate(users) if u["username"].lower() == username.strip().lower()), -1)
            if idx == -1:
                self.rate_limiter.record_failure(username, client_ip)
                return 404, {"message": "Usuario no encontrado."}
            current = users[idx]
            if not current.get("mustSetPin") and current.get("pinHash"):
                self.rate_limiter.record_failure(current["username"], client_ip)
                return 403, {"message": "Este usuario ya tiene un PIN activo. Solicita un reseteo al administrador."}

            new_tok = generate_mihogar_token()
            current["pinHash"] = hash_pin_pbkdf2(pin)
            current["mustSetPin"] = False
            current["apiToken"] = new_tok
            current["sessionTokens"] = [new_tok]
            self.rate_limiter.clear_user_failures(current["username"])
            return 200, {
                "status": "OK",
                "userId": current["userId"],
                "username": current["username"],
                "displayName": current["displayName"],
                "apiToken": new_tok,
                "message": "PIN configurado con éxito.",
                "isAdmin": bool(current.get("isAdmin", False)),
            }

    def authenticate_token(self, raw_token: str | None) -> dict[str, Any] | None:
        token = raw_token.strip() if raw_token else ""
        if not is_strong_token(token):
            return None
        with self.lock:
            for u in self.state.get("users", []):
                if u.get("mustSetPin") or not u.get("pinHash"):
                    continue
                if is_strong_token(u.get("apiToken")) and hmac.compare_digest(u["apiToken"], token):
                    return u
                for sess_tok in u.get("sessionTokens", []):
                    if is_strong_token(sess_tok) and hmac.compare_digest(sess_tok, token):
                        return u
        return None

    def logout_token(self, raw_token: str | None) -> bool:
        if not raw_token:
            return False
        token = raw_token.strip()
        changed = False
        with self.lock:
            for u in self.state.get("users", []):
                rem = [t for t in u.get("sessionTokens", []) if not hmac.compare_digest(t, token)]
                api_matches = bool(u.get("apiToken")) and hmac.compare_digest(u["apiToken"], token)
                if len(rem) != len(u.get("sessionTokens", [])) or api_matches:
                    u["sessionTokens"] = rem
                    if api_matches:
                        u["apiToken"] = rem[-1] if rem else ""
                    changed = True
        return changed

    def get_redacted_state(self) -> dict[str, Any]:
        with self.lock:
            out = copy.deepcopy(self.state)
            for u in out.get("users", []):
                u["pinHash"] = "[REDACTED]" if u.get("pinHash") else None
                u["apiToken"] = "[REDACTED]" if u.get("apiToken") else ""
                u["sessionTokens"] = []
            return out

    def _membership_role(self, user_id: str, home_id: str) -> str | None:
        for m in self.state.get("memberships", []):
            if m.get("userId") == user_id and m.get("homeId") == home_id:
                return m.get("role")
        return None

    def get_allowed_homes(self, user_id: str) -> list[dict[str, Any]]:
        with self.lock:
            summaries: list[dict[str, Any]] = []
            homes = self.state.get("homes", {})
            for m in self.state.get("memberships", []):
                if m.get("userId") != user_id:
                    continue
                hid = m.get("homeId")
                home = homes.get(hid)
                if not home:
                    continue
                filtered = build_privacy_filtered_response(home, user_id)
                summaries.append(
                    {
                        "homeId": hid,
                        "name": home.get("name", hid),
                        "description": home.get("description", ""),
                        "userRole": m.get("role", "MEMBER"),
                        "sectorCount": len(filtered["sectors3D"]),
                        "storageCount": len(filtered["locations3D"]),
                        "objectCount": len(filtered["inventoryObjects"]),
                    }
                )
            return summaries

    def get_home_model3d(self, user_id: str, home_id: str) -> tuple[int, dict[str, Any]]:
        with self.lock:
            role = self._membership_role(user_id, home_id)
            if role is None:
                return 403, {"message": "No tienes acceso a este hogar."}
            home = self.state.get("homes", {}).get(home_id)
            if not home:
                return 404, {"message": f"Hogar '{home_id}' no encontrado."}
            return 200, build_privacy_filtered_response(home, user_id)

    def sync_home(self, user_id: str, home_id: str, req: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        with self.lock:
            role = self._membership_role(user_id, home_id)
            if role is None:
                return 403, {"message": "No tienes acceso a este hogar."}
            if role == "READ_ONLY":
                return 403, {"message": "Tu rol es READ_ONLY en este hogar."}
            home = self.state.get("homes", {}).get(home_id)
            if not home:
                return 404, {"message": f"Hogar '{home_id}' no encontrado."}
            self._merge_home_sync(home, req, actor_user_id=user_id)
            return 200, build_privacy_filtered_response(home, user_id)

    def _merge_home_sync(self, home: dict[str, Any], req: dict[str, Any], actor_user_id: str = "") -> None:
        # 1. Sectors & Locations (LWW >=)
        for inc in req.get("sectors3D", []):
            sectors = home.setdefault("sectors3D", [])
            idx = next((i for i, s in enumerate(sectors) if s["sectorId"] == inc["sectorId"]), -1)
            if idx == -1:
                sectors.append(copy.deepcopy(inc))
            elif int(inc.get("updatedAtMillis", 0)) >= int(sectors[idx].get("updatedAtMillis", 0)):
                sectors[idx] = copy.deepcopy(inc)

        for inc in req.get("locations3D", []):
            locs = home.setdefault("locations3D", [])
            idx = next((i for i, loc in enumerate(locs) if loc["locationId"] == inc["locationId"]), -1)
            if idx == -1:
                locs.append(copy.deepcopy(inc))
            elif int(inc.get("updatedAtMillis", 0)) >= int(locs[idx].get("updatedAtMillis", 0)):
                locs[idx] = copy.deepcopy(inc)

        # 2. Inventory Objects (LWW >=, isDeleted owner check on HIDDEN, non-owner metadata preservation)
        inv_list = home.setdefault("inventoryObjects", [])
        for inc in req.get("inventoryObjects", []):
            idx = next((i for i, obj in enumerate(inv_list) if obj["inventoryId"] == inc["inventoryId"]), -1)
            inc_ts = int(inc.get("updatedAtMillis", 0))
            if inc.get("isDeleted"):
                if idx != -1 and inc_ts >= int(inv_list[idx].get("updatedAtMillis", 0)):
                    existing = inv_list[idx]
                    can_delete = (
                        not actor_user_id
                        or existing.get("ownerUserId") == actor_user_id
                        or existing.get("visibilityMode") != "HIDDEN"
                    )
                    if can_delete:
                        inv_list.pop(idx)
            elif idx == -1:
                inv_list.append(copy.deepcopy(inc))
            elif inc_ts >= int(inv_list[idx].get("updatedAtMillis", 0)):
                existing = inv_list[idx]
                if (
                    actor_user_id
                    and existing.get("ownerUserId") != actor_user_id
                    and existing.get("visibilityMode") != "PUBLIC"
                ):
                    updated = copy.deepcopy(existing)
                    updated["locationId"] = inc.get("locationId", existing.get("locationId"))
                    updated["currentQuantity"] = inc.get("currentQuantity", existing.get("currentQuantity"))
                    updated["minThreshold"] = inc.get("minThreshold", existing.get("minThreshold"))
                    updated["updatedAtMillis"] = inc_ts
                    inv_list[idx] = updated
                else:
                    inv_list[idx] = copy.deepcopy(inc)

        # 3. Price Records (append-only dedupe by (recordId, recordedAtMillis))
        prices = home.setdefault("priceRecords", [])
        for inc in req.get("priceRecords", []):
            exists = any(
                p.get("recordId") == inc.get("recordId") and p.get("recordedAtMillis") == inc.get("recordedAtMillis")
                for p in prices
            )
            if not exists:
                prices.append(copy.deepcopy(inc))

        # 4. Past Receipts (match by receiptId OR (folioNumber != "" and folio+store))
        receipts = home.setdefault("pastReceipts", [])
        for inc in req.get("pastReceipts", []):
            folio = (inc.get("folioNumber") or "").strip()
            store = inc.get("storeName", "")
            idx = next(
                (
                    i
                    for i, r in enumerate(receipts)
                    if r.get("receiptId") == inc.get("receiptId")
                    or (folio != "" and r.get("folioNumber") == folio and r.get("storeName") == store)
                ),
                -1,
            )
            if idx == -1:
                receipts.append(copy.deepcopy(inc))
            elif int(inc.get("updatedAtMillis", 0)) >= int(receipts[idx].get("updatedAtMillis", 0)):
                receipts[idx] = copy.deepcopy(inc)

        # 5. Purchase Requests (APROBADA->COMPRADA + 7-day purge)
        reqs = home.setdefault("purchaseRequests", [])
        for raw_inc in req.get("purchaseRequests", []):
            inc = copy.deepcopy(raw_inc)
            if inc.get("status") == "APROBADA":
                inc["status"] = "COMPRADA"
                if inc.get("boughtAtMillis") is None:
                    inc["boughtAtMillis"] = inc.get("updatedAtMillis")
            idx = next((i for i, pr in enumerate(reqs) if pr.get("requestId") == inc.get("requestId")), -1)
            if idx == -1:
                reqs.append(inc)
            elif int(inc.get("updatedAtMillis", 0)) >= int(reqs[idx].get("updatedAtMillis", 0)):
                reqs[idx] = inc

        cutoff = _now_ms() - WEEK_MS
        home["purchaseRequests"] = [
            pr
            for pr in reqs
            if not (
                (
                    (pr.get("status") in ("COMPRADA", "APROBADA"))
                    and int(pr.get("boughtAtMillis") or pr.get("updatedAtMillis", 0)) < cutoff
                )
                or (pr.get("isDeleted") and int(pr.get("updatedAtMillis", 0)) < cutoff)
            )
        ]

        # 6. Calendar Activities, Days Off, Tasks (LWW >= + SELF owner protection)
        def _merge_self_protected(key: str, id_field: str) -> None:
            lst = home.setdefault(key, [])
            for inc in req.get(key, []):
                idx = next((i for i, item in enumerate(lst) if item.get(id_field) == inc.get(id_field)), -1)
                inc_ts = int(inc.get("updatedAtMillis", 0))
                if inc.get("isDeleted"):
                    if idx != -1 and inc_ts >= int(lst[idx].get("updatedAtMillis", 0)):
                        existing = lst[idx]
                        if (
                            not actor_user_id
                            or existing.get("ownerUserId") == actor_user_id
                            or existing.get("visibilityScope") != "SELF"
                        ):
                            lst.pop(idx)
                elif idx == -1:
                    lst.append(copy.deepcopy(inc))
                elif inc_ts >= int(lst[idx].get("updatedAtMillis", 0)):
                    existing = lst[idx]
                    if (
                        not actor_user_id
                        or existing.get("ownerUserId") == actor_user_id
                        or existing.get("visibilityScope") != "SELF"
                    ):
                        lst[idx] = copy.deepcopy(inc)

        _merge_self_protected("calendarActivities", "activityId")
        _merge_self_protected("calendarDaysOff", "dayOffId")
        _merge_self_protected("calendarTasks", "taskId")

        # 7. Household Chores
        chores = home.setdefault("householdChores", [])
        for inc in req.get("householdChores", []):
            idx = next((i for i, c in enumerate(chores) if c.get("choreId") == inc.get("choreId")), -1)
            inc_ts = int(inc.get("updatedAtMillis", 0))
            if inc.get("isDeleted"):
                if idx != -1 and inc_ts >= int(chores[idx].get("updatedAtMillis", 0)):
                    chores.pop(idx)
            elif idx == -1:
                chores.append(copy.deepcopy(inc))
            elif inc_ts >= int(chores[idx].get("updatedAtMillis", 0)):
                chores[idx] = copy.deepcopy(inc)


class _PayloadTooLargeError(Exception):
    pass


class _MihogarHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(self, server_address: tuple[str, int], repo: _MihogarCoreRepo) -> None:
        self.repo = repo
        self._sockets_lock = threading.Lock()
        self._active_sockets: set[socket.socket] = set()
        super().__init__(server_address, _MihogarRequestHandler)

    def get_request(self) -> tuple[Any, Any]:
        sock, addr = super().get_request()
        with self._sockets_lock:
            self._active_sockets.add(sock)
        return sock, addr

    def close_request(self, request: Any) -> None:
        with self._sockets_lock:
            self._active_sockets.discard(request)
        super().close_request(request)

    def close_active_sockets(self) -> None:
        with self._sockets_lock:
            sockets = list(self._active_sockets)
            self._active_sockets.clear()
        for sock in sockets:
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            try:
                sock.close()
            except OSError:
                pass


class _MihogarRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        return

    def _resolve_client_ip(self) -> str:
        peer = self.client_address[0]
        try:
            is_loopback = ipaddress.ip_address(peer).is_loopback
        except ValueError:
            is_loopback = False
        if is_loopback:
            cf_ip = (self.headers.get("CF-Connecting-IP") or "").strip()
            if cf_ip:
                return cf_ip
            xff = (self.headers.get("X-Forwarded-For") or "").strip()
            if xff:
                first = xff.split(",")[0].strip()
                if first:
                    return first
        return peer

    def _extract_bearer(self) -> str | None:
        auth = (self.headers.get("Authorization") or "").strip()
        if not auth.lower().startswith("bearer "):
            return None
        tok = auth[7:].strip()
        return tok or None

    def _add_security_headers(self, *, is_api: bool = True) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        if is_api:
            self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-User-Id")

    def _send_json(self, status_code: int, payload: Any, *, head_only: bool = False) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status_code)
        self._add_security_headers(is_api=True)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if not head_only:
            self.wfile.write(body)

    def _send_error_json(self, status_code: int, message: str) -> None:
        self._send_json(status_code, {"message": message})

    def _read_body_bytes(self) -> bytes:
        cl_raw = self.headers.get("Content-Length")
        if cl_raw is not None:
            try:
                cl = int(cl_raw)
            except ValueError:
                cl = 0
            if cl > MAX_BODY_BYTES:
                # Drain bounded chunk or close connection cleanly after 413
                self.close_connection = True
                raise _PayloadTooLargeError("El cuerpo de la solicitud supera el límite de 5 MB.")
            if cl <= 0:
                return b""
            data = self.rfile.read(cl)
            if len(data) > MAX_BODY_BYTES:
                raise _PayloadTooLargeError("El cuerpo de la solicitud supera el límite de 5 MB.")
            return data
        return b""

    def _read_json(self, method: str, path: str) -> Any:
        raw = self._read_body_bytes()
        self.server.repo.log_request(method, path, dict(self.headers.items()), len(raw))  # type: ignore[attr-defined]
        if not raw:
            raise ValueError("Empty JSON body")
        return json.loads(raw.decode("utf-8"))

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(204)
        self._add_security_headers(is_api=True)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_HEAD(self) -> None:  # noqa: N802
        self._dispatch("HEAD")

    def do_GET(self) -> None:  # noqa: N802
        self._dispatch("GET")

    def do_POST(self) -> None:  # noqa: N802
        self._dispatch("POST")

    def do_PUT(self) -> None:  # noqa: N802
        self._dispatch("PUT")

    def do_DELETE(self) -> None:  # noqa: N802
        self._dispatch("DELETE")

    def _dispatch(self, method: str) -> None:
        repo: _MihogarCoreRepo = self.server.repo  # type: ignore[attr-defined]
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/") or "/"

        if method in ("GET", "HEAD"):
            repo.log_request(method, path, dict(self.headers.items()), 0)

        try:
            if path == "/api/v1/health":
                if method not in ("GET", "HEAD"):
                    self._send_error_json(405, "Method Not Allowed")
                    return
                self._send_json(
                    200,
                    {"status": "OK", "service": "HogarCoreServer v4.3.1", "authRequired": True},
                    head_only=(method == "HEAD"),
                )
                return

            if path == "/api/v1/auth/users":
                if method != "GET":
                    self._send_error_json(405, "Method Not Allowed")
                    return
                client_ip = self._resolve_client_ip()
                if not repo.rate_limiter.allow_auth_list_request(client_ip):
                    self._send_error_json(429, "Demasiadas solicitudes. Intenta en un minuto.")
                    return
                self._send_json(200, repo.get_public_users())
                return

            if path == "/api/v1/auth/login":
                if method != "POST":
                    self._send_error_json(405, "Method Not Allowed")
                    return
                body = self._read_json(method, path)
                code, resp = repo.login_user(str(body.get("username", "")), body.get("pin"), self._resolve_client_ip())
                self._send_json(code, resp)
                return

            if path == "/api/v1/auth/set-pin":
                if method != "POST":
                    self._send_error_json(405, "Method Not Allowed")
                    return
                body = self._read_json(method, path)
                code, resp = repo.set_user_pin(
                    str(body.get("username", "")), str(body.get("newPin", "")), self._resolve_client_ip()
                )
                self._send_json(code, resp)
                return

            if path == "/api/v1/auth/me":
                if method != "GET":
                    self._send_error_json(405, "Method Not Allowed")
                    return
                user = repo.authenticate_token(self._extract_bearer())
                if not user:
                    self._send_error_json(401, "No autorizado.")
                    return
                self._send_json(
                    200,
                    {
                        "status": "OK",
                        "userId": user["userId"],
                        "username": user["username"],
                        "displayName": user["displayName"],
                        "apiToken": None,
                        "message": "Sesión válida.",
                        "isAdmin": bool(user.get("isAdmin", False)),
                    },
                )
                return

            if path == "/api/v1/auth/logout":
                if method != "POST":
                    self._send_error_json(405, "Method Not Allowed")
                    return
                self._read_body_bytes()
                repo.log_request(method, path, dict(self.headers.items()), 0)
                repo.logout_token(self._extract_bearer())
                self._send_json(200, {"status": "LOGGED_OUT"})
                return

            if path == "/api/v1/admin/state":
                user = repo.authenticate_token(self._extract_bearer())
                if not user:
                    self._send_error_json(401, "No autorizado.")
                    return
                if not user.get("isAdmin"):
                    self._send_error_json(403, "Acceso denegado: se requieren permisos de administrador.")
                    return
                if method == "GET":
                    self._send_json(200, repo.get_redacted_state())
                    return
                self._send_error_json(405, "Method Not Allowed")
                return

            if path == "/api/v1/homes":
                if method != "GET":
                    self._send_error_json(405, "Method Not Allowed")
                    return
                user = repo.authenticate_token(self._extract_bearer())
                if not user:
                    self._send_error_json(401, "No autorizado.")
                    return
                self._send_json(200, repo.get_allowed_homes(user["userId"]))
                return

            segments = [unquote(s) for s in path.split("/") if s]
            # /api/v1/homes/{homeId}/model3d or /api/v1/homes/{homeId}/sync
            if len(segments) == 5 and segments[:3] == ["api", "v1", "homes"]:
                user = repo.authenticate_token(self._extract_bearer())
                if not user:
                    self._send_error_json(401, "No autorizado.")
                    return
                home_id = segments[3]
                action = segments[4]
                if action == "model3d" and method == "GET":
                    code, resp = repo.get_home_model3d(user["userId"], home_id)
                    self._send_json(code, resp)
                    return
                if action == "sync" and method == "POST":
                    sync_req = self._read_json(method, path)
                    code, resp = repo.sync_home(user["userId"], home_id, sync_req)
                    self._send_json(code, resp)
                    return

            self._send_error_json(404, "Ruta no encontrada.")
        except _PayloadTooLargeError as exc:
            self._send_error_json(413, str(exc))
        except (ValueError, json.JSONDecodeError) as exc:
            self._send_error_json(400, f"JSON inválido: {exc}")
        except Exception as exc:  # pragma: no cover
            self._send_error_json(500, f"Error interno del servidor: {exc}")


class MockMihogarServer:
    """Lifecycle wrapper around the local ThreadingHTTPServer MiHogar-Core double."""

    def __init__(self, initial_state: dict[str, Any] | None = None, port: int = 0) -> None:
        self.repo = _MihogarCoreRepo(initial_state=initial_state)
        self._server = _MihogarHTTPServer(("127.0.0.1", port), self.repo)
        self._thread: threading.Thread | None = None

    @property
    def port(self) -> int:
        return int(self._server.server_address[1])

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    @property
    def request_log(self) -> list[RecordedRequest]:
        with self.repo.lock:
            return list(self.repo.request_log)

    def clear_request_log(self) -> None:
        with self.repo.lock:
            self.repo.request_log.clear()

    def start(self) -> "MockMihogarServer":
        if self._thread is None:
            self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
            self._thread.start()
        return self

    def stop(self) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._server.close_active_sockets()
        if self._thread is not None:
            self._thread.join(timeout=2.0)
            self._thread = None

    def __enter__(self) -> "MockMihogarServer":
        return self.start()

    def __exit__(self, *_: Any) -> None:
        self.stop()
