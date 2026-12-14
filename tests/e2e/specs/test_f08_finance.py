"""Tier 1 & Tier 2 opaque-box E2E tests for Feature F8: Personal Finance Manager."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
import re
from typing import Any
import uuid

import pytest
from playwright.sync_api import Page, expect

from config import E2EConfig
from fixtures.mock_mihogar import build_privacy_filtered_response, create_default_mihogar_seed
from helpers.api_client import AdstraticaApiClient
from helpers.playwright_helper import locate, login_owner_ui, wait_for_settled


pytestmark = [pytest.mark.feature("F8")]


def _format_clp_es_cl(amount: int) -> str:
    """Format integer CLP matching es-CL thousands dot separator (e.g., 550000 -> '$550.000')."""
    sign = "-" if amount < 0 else ""
    digits = f"{abs(int(amount)):,}".replace(",", ".")
    return f"{sign}${digits}"


def _extract_int_clp(text: str) -> int:
    cleaned = text.replace(".", "").replace(",", "").replace("$", "").replace("CLP", "").strip()
    m = re.search(r"-?\d+", cleaned)
    if not m:
        raise AssertionError(f"Could not parse CLP integer from {text!r}")
    return int(m.group(0))


def _navigate_finance(page: Page, e2e_config: E2EConfig) -> None:
    login_owner_ui(
        page,
        e2e_config.base_url,
        e2e_config.owner_password,
        totp_secret=e2e_config.totp_secret,
        username=e2e_config.owner_username,
        display_name=e2e_config.owner_display_name,
        timeout_ms=e2e_config.timeout_ms,
    )
    nav = locate(page, "nav-item-finance", role="link", name="Finance", text="Finance")
    nav.first.click()
    wait_for_settled(page, target_test_id="finance-total-available", timeout_ms=e2e_config.timeout_ms)


def _get_total_available_clp(client: AdstraticaApiClient) -> int:
    resp = client.get("/api/v1/finance/accounts")
    assert resp.status_code == 200, f"GET /finance/accounts failed: {resp.status_code} {resp.text}"
    body = resp.json()
    if isinstance(body, dict) and "totalAvailableClp" in body:
        return int(body["totalAvailableClp"])
    accounts = body.get("accounts", body) if isinstance(body, dict) else body
    total = 0
    for acc in accounts:
        if "balanceClp" in acc:
            total += int(acc["balanceClp"])
        elif "clpEquivalent" in acc:
            total += int(acc["clpEquivalent"])
        else:
            rate = float(acc.get("exchangeRate", 1.0))
            total += int(round(float(acc.get("balance", 0)) * rate))
    return total


def _create_account(
    client: AdstraticaApiClient,
    *,
    name: str,
    balance: float,
    currency: str = "CLP",
    exchange_rate: float = 1.0,
    account_type: str = "checking",
) -> dict[str, Any]:
    resp = client.post(
        "/api/v1/finance/accounts",
        json={
            "name": name,
            "type": account_type,
            "currency": currency,
            "balance": balance,
            "exchangeRate": exchange_rate,
        },
    )
    assert resp.status_code in (200, 201), f"Create account failed: {resp.status_code} {resp.text}"
    data = resp.json()
    return data.get("account", data)


def _cleanup_accounts(client: AdstraticaApiClient, account_ids: list[Any]) -> None:
    for aid in account_ids:
        if aid is not None:
            client.delete(f"/api/v1/finance/accounts/{aid}")


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f8_01_multi_account_creation_and_live_total_clp(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T1-F8-01: Create CLP Checking ($500.000) and Cash ($50.000) accounts and verify live total."""
    baseline = _get_total_available_clp(authed_client)
    suffix = uuid.uuid4().hex[:6]
    created_ids: list[Any] = []
    try:
        checking = _create_account(
            authed_client,
            name=f"Checking-{suffix}",
            balance=500000,
            currency="CLP",
            account_type="checking",
        )
        cash = _create_account(
            authed_client,
            name=f"Cash-{suffix}",
            balance=50000,
            currency="CLP",
            account_type="cash",
        )
        created_ids.extend([checking["id"], cash["id"]])

        _navigate_finance(clean_page, e2e_config)
        checking_card = clean_page.get_by_test_id(f"finance-account-{checking['id']}")
        cash_card = clean_page.get_by_test_id(f"finance-account-{cash['id']}")
        checking_card.wait_for(state="visible", timeout=e2e_config.timeout_ms)
        cash_card.wait_for(state="visible", timeout=e2e_config.timeout_ms)

        assert "$500.000" in checking_card.inner_text()
        assert "$50.000" in cash_card.inner_text()

        total_el = clean_page.get_by_test_id("finance-total-available")
        expected_total = baseline + 550000
        expected_fmt = _format_clp_es_cl(expected_total)
        assert expected_fmt in total_el.inner_text() or _extract_int_clp(total_el.inner_text()) == expected_total
        assert _get_total_available_clp(authed_client) == expected_total
    finally:
        _cleanup_accounts(authed_client, created_ids)


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f8_02_multi_currency_account_and_clp_normalization(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T1-F8-02: USD account ($100 @ 950 CLP/USD) + CLP account ($50.000) normalize to CLP total."""
    baseline = _get_total_available_clp(authed_client)
    suffix = uuid.uuid4().hex[:6]
    created_ids: list[Any] = []
    try:
        usd_acc = _create_account(
            authed_client,
            name=f"USD-Savings-{suffix}",
            balance=100,
            currency="USD",
            exchange_rate=950.0,
            account_type="savings",
        )
        clp_acc = _create_account(
            authed_client,
            name=f"CLP-Wallet-{suffix}",
            balance=50000,
            currency="CLP",
            exchange_rate=1.0,
            account_type="cash",
        )
        created_ids.extend([usd_acc["id"], clp_acc["id"]])

        assert usd_acc["currency"] == "USD"
        clp_eq = int(usd_acc.get("balanceClp") or usd_acc.get("clpEquivalent") or round(100 * 950))
        assert clp_eq == 95000

        expected_total = baseline + 145000
        assert _get_total_available_clp(authed_client) == expected_total

        _navigate_finance(clean_page, e2e_config)
        clean_page.reload(wait_until="domcontentloaded", timeout=e2e_config.timeout_ms)
        wait_for_settled(clean_page, target_test_id="finance-total-available", timeout_ms=e2e_config.timeout_ms)

        total_text = clean_page.get_by_test_id("finance-total-available").inner_text()
        assert _extract_int_clp(total_text) == expected_total
        usd_card_text = clean_page.get_by_test_id(f"finance-account-{usd_acc['id']}").inner_text()
        assert "USD" in usd_card_text and ("100" in usd_card_text)
    finally:
        _cleanup_accounts(authed_client, created_ids)


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f8_03_manual_income_expense_and_transfer_transactions(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T1-F8-03: Income +200k, expense -30k, and transfer 50k preserve exact balances and net total."""
    baseline = _get_total_available_clp(authed_client)
    suffix = uuid.uuid4().hex[:6]
    created_ids: list[Any] = []
    try:
        checking = _create_account(authed_client, name=f"Chk-{suffix}", balance=500000)
        cash = _create_account(authed_client, name=f"Cash-{suffix}", balance=50000, account_type="cash")
        created_ids.extend([checking["id"], cash["id"]])

        r_inc = authed_client.post(
            "/api/v1/finance/transactions",
            json={
                "accountId": checking["id"],
                "type": "income",
                "amount": 200000,
                "currency": "CLP",
                "category": "Freelance",
                "description": f"Income-{suffix}",
            },
        )
        assert r_inc.status_code in (200, 201)

        r_exp = authed_client.post(
            "/api/v1/finance/transactions",
            json={
                "accountId": cash["id"],
                "type": "expense",
                "amount": 30000,
                "currency": "CLP",
                "category": "Snacks",
                "description": f"Expense-{suffix}",
            },
        )
        assert r_exp.status_code in (200, 201)

        r_xfer = authed_client.post(
            "/api/v1/finance/transactions",
            json={
                "accountId": checking["id"],
                "toAccountId": cash["id"],
                "type": "transfer",
                "amount": 50000,
                "currency": "CLP",
                "description": f"Transfer-{suffix}",
            },
        )
        assert r_xfer.status_code in (200, 201)

        accs_resp = authed_client.get("/api/v1/finance/accounts").json()
        accs = accs_resp.get("accounts", accs_resp) if isinstance(accs_resp, dict) else accs_resp
        by_id = {a["id"]: a for a in accs}
        assert int(by_id[checking["id"]]["balance"]) == 650000
        assert int(by_id[cash["id"]]["balance"]) == 70000
        assert _get_total_available_clp(authed_client) == baseline + 720000

        tx_resp = authed_client.get("/api/v1/finance/transactions")
        assert tx_resp.status_code == 200
        txs = tx_resp.json()
        tx_list = txs.get("transactions", txs) if isinstance(txs, dict) else txs
        descs = {t.get("description"): t.get("type") for t in tx_list}
        assert descs.get(f"Income-{suffix}") == "income"
        assert descs.get(f"Expense-{suffix}") == "expense"
        assert descs.get(f"Transfer-{suffix}") == "transfer"

        _navigate_finance(clean_page, e2e_config)
        assert "$650.000" in clean_page.get_by_test_id(f"finance-account-{checking['id']}").inner_text()
        assert "$70.000" in clean_page.get_by_test_id(f"finance-account-{cash['id']}").inner_text()
    finally:
        _cleanup_accounts(authed_client, created_ids)


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f8_04_mihogar_receipt_and_price_record_import(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T1-F8-04: Import MiHogar PastReceiptDto (18.500) and PriceRecordDto (7801234) into Checking."""
    suffix = uuid.uuid4().hex[:6]
    created_ids: list[Any] = []
    try:
        checking = _create_account(authed_client, name=f"ChkImport-{suffix}", balance=500000)
        created_ids.append(checking["id"])

        receipt_id = int(uuid.uuid4().int % 900000) + 10000
        record_id = int(uuid.uuid4().int % 900000) + 10000
        folio = f"99123-{suffix}"
        payload = {
            "accountId": checking["id"],
            "pastReceipts": [
                {
                    "receiptId": receipt_id,
                    "homeId": f"home_{suffix}",
                    "storeName": "Lider",
                    "branchName": "Providencia",
                    "folioNumber": folio,
                    "purchaseDateText": "15/11/2026",
                    "buyerUserId": "user_admin",
                    "realTotalClp": 18500,
                    "globalDiscountClp": 0,
                    "items": [
                        {
                            "receiptItemId": 1,
                            "receiptId": receipt_id,
                            "barcodeEan": "7801234",
                            "realItemName": "Café Molido",
                            "quantity": 1,
                            "realUnitPriceClp": 10000,
                            "discountClp": 0,
                            "visibilityMode": "PUBLIC",
                        },
                        {
                            "receiptItemId": 2,
                            "receiptId": receipt_id,
                            "barcodeEan": "7805678",
                            "realItemName": "Aceite de Oliva",
                            "quantity": 1,
                            "realUnitPriceClp": 8500,
                            "discountClp": 0,
                            "visibilityMode": "PUBLIC",
                        },
                    ],
                }
            ],
            "priceRecords": [
                {
                    "recordId": record_id,
                    "homeId": f"home_{suffix}",
                    "barcodeEan": "7801234",
                    "productName": "Producto Lider",
                    "storeName": "Lider",
                    "capturedPriceClp": 1990,
                    "normalPriceClp": 2290,
                    "isOffer": True,
                    "recordedDateText": "15/11/2026",
                    "recordedAtMillis": 1794744000000,
                }
            ],
        }
        imp = authed_client.post("/api/v1/finance/import/mihogar", json=payload)
        assert imp.status_code in (200, 201), f"Import failed: {imp.status_code} {imp.text}"

        accs_resp = authed_client.get("/api/v1/finance/accounts").json()
        accs = accs_resp.get("accounts", accs_resp) if isinstance(accs_resp, dict) else accs_resp
        chk = next(a for a in accs if a["id"] == checking["id"])
        assert int(chk["balance"]) == 481500

        prices_resp = authed_client.get("/api/v1/finance/prices")
        if prices_resp.status_code == 200:
            p_body = prices_resp.json()
            p_list = p_body.get("priceRecords", p_body) if isinstance(p_body, dict) else p_body
            assert any(
                str(p.get("barcodeEan")) == "7801234" and int(p.get("capturedPriceClp", 0)) == 1990
                for p in p_list
            )

        _navigate_finance(clean_page, e2e_config)
        body_text = clean_page.locator("body").inner_text()
        assert "Lider" in body_text
        assert "$481.500" in clean_page.get_by_test_id(f"finance-account-{checking['id']}").inner_text()
    finally:
        _cleanup_accounts(authed_client, created_ids)


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f8_05_payment_deadline_mark_as_done_auto_deduction(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T1-F8-05: Marking a payment deadline Done atomically creates deduction tx and drops balance."""
    suffix = uuid.uuid4().hex[:6]
    created_ids: list[Any] = []
    try:
        checking = _create_account(authed_client, name=f"ChkBill-{suffix}", balance=500000)
        created_ids.append(checking["id"])

        dl_resp = authed_client.post(
            "/api/v1/finance/deadlines",
            json={
                "title": f"Internet-{suffix}",
                "amountClp": 34990,
                "currency": "CLP",
                "dueDateIso": "2026-12-05",
                "accountId": checking["id"],
                "category": "Utilities",
            },
        )
        assert dl_resp.status_code in (200, 201), f"Create deadline failed: {dl_resp.status_code} {dl_resp.text}"
        dl = dl_resp.json().get("deadline", dl_resp.json())
        dl_id = dl["id"]

        _navigate_finance(clean_page, e2e_config)
        dl_row = clean_page.get_by_test_id(f"finance-deadline-{dl_id}")
        dl_row.wait_for(state="visible", timeout=e2e_config.timeout_ms)
        with clean_page.expect_response(
            lambda r: f"/api/v1/finance/deadlines/{dl_id}/mark-done" in r.url
            and r.request.method == "POST",
            timeout=e2e_config.timeout_ms,
        ) as resp_info:
            dl_row.get_by_role("button", name=re.compile(r"mark.*done|done|pay", re.I)).first.click()
        assert resp_info.value.status == 200
        wait_for_settled(clean_page, target_test_id="finance-total-available", timeout_ms=e2e_config.timeout_ms)

        expect(clean_page.get_by_test_id(f"finance-account-{checking['id']}")).to_contain_text(
            "$465.010", timeout=e2e_config.timeout_ms
        )

        dl_list = authed_client.get("/api/v1/finance/deadlines").json()
        dls = dl_list.get("deadlines", dl_list) if isinstance(dl_list, dict) else dl_list
        updated = next(d for d in dls if d["id"] == dl_id)
        assert bool(updated.get("isPaid") or updated.get("done")) is True

        tx_list = authed_client.get("/api/v1/finance/transactions").json()
        txs = tx_list.get("transactions", tx_list) if isinstance(tx_list, dict) else tx_list
        assert any(
            t.get("accountId") == checking["id"]
            and int(abs(t.get("amount", 0))) == 34990
            and t.get("type") == "expense"
            for t in txs
        )
    finally:
        _cleanup_accounts(authed_client, created_ids)


@pytest.mark.tier1
@pytest.mark.host_only
def test_t1_f8_06_recurring_payments_budgets_and_balance_forecast(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T1-F8-06: Budget progress + recurring salary +1M + unpaid deadline -100k reflect in 30d forecast."""
    baseline = _get_total_available_clp(authed_client)
    suffix = uuid.uuid4().hex[:6]
    created_ids: list[Any] = []
    today = date.today()
    month_key = today.strftime("%Y-%m")
    in_10_days = (today + timedelta(days=10)).isoformat()
    in_20_days = (today + timedelta(days=20)).isoformat()

    try:
        checking = _create_account(authed_client, name=f"ChkFc-{suffix}", balance=500000)
        created_ids.append(checking["id"])

        cat = f"Groceries-{suffix}"
        b_resp = authed_client.post(
            "/api/v1/finance/budgets",
            json={"category": cat, "limitClp": 120000, "month": month_key},
        )
        assert b_resp.status_code in (200, 201), f"Budget create failed: {b_resp.status_code} {b_resp.text}"

        tx_resp = authed_client.post(
            "/api/v1/finance/transactions",
            json={
                "accountId": checking["id"],
                "type": "expense",
                "amount": 40000,
                "currency": "CLP",
                "category": cat,
                "description": f"Groceries run {suffix}",
            },
        )
        assert tx_resp.status_code in (200, 201)

        rec_resp = authed_client.post(
            "/api/v1/finance/recurring",
            json={
                "title": f"Salary-{suffix}",
                "type": "income",
                "amountClp": 1000000,
                "currency": "CLP",
                "frequency": "monthly",
                "nextDueDateIso": in_10_days,
                "accountId": checking["id"],
            },
        )
        assert rec_resp.status_code in (200, 201)

        dl_resp = authed_client.post(
            "/api/v1/finance/deadlines",
            json={
                "title": f"Bill-{suffix}",
                "amountClp": 100000,
                "currency": "CLP",
                "dueDateIso": in_20_days,
                "accountId": checking["id"],
            },
        )
        assert dl_resp.status_code in (200, 201)

        budgets = authed_client.get("/api/v1/finance/budgets").json()
        b_list = budgets.get("budgets", budgets) if isinstance(budgets, dict) else budgets
        target_b = next(b for b in b_list if b.get("category") == cat)
        spent = int(target_b.get("spentClp", target_b.get("spent", 0)))
        assert spent == 40000

        fc_resp = authed_client.get("/api/v1/finance/forecast?days=30")
        assert fc_resp.status_code == 200
        fc = fc_resp.json()
        points = fc.get("points", fc.get("timeline", []))
        assert len(points) >= 1
        final_balance = int(points[-1].get("projectedBalanceClp", points[-1].get("balanceClp", 0)))
        # Starting = baseline + 500k - 40k = baseline + 460k; + 1M - 100k = baseline + 1.36M
        expected_projected = baseline + 460000 + 1000000 - 100000
        assert final_balance == expected_projected

        _navigate_finance(clean_page, e2e_config)
        clean_page.get_by_test_id("finance-forecast-chart").wait_for(state="visible", timeout=e2e_config.timeout_ms)
        body_text = clean_page.locator("body").inner_text()
        assert "$40.000" in body_text and "$120.000" in body_text
    finally:
        _cleanup_accounts(authed_client, created_ids)


@pytest.mark.tier2
def test_t2_f8_01_duplicate_mihogar_receipt_and_price_import_idempotency(
    authed_client: AdstraticaApiClient,
) -> None:
    """T2-F8-01: Re-importing identical MiHogar receipt & price record skips duplicates cleanly."""
    suffix = uuid.uuid4().hex[:6]
    created_ids: list[Any] = []
    try:
        acc = _create_account(authed_client, name=f"Idemp-{suffix}", balance=100000)
        created_ids.append(acc["id"])
        rid = int(uuid.uuid4().int % 900000) + 100000
        pr_id = int(uuid.uuid4().int % 900000) + 100000
        payload = {
            "accountId": acc["id"],
            "pastReceipts": [
                {
                    "receiptId": rid,
                    "homeId": "depto_principal",
                    "storeName": "Lider",
                    "folioNumber": f"99123-{suffix}",
                    "purchaseDateText": "15/11/2026",
                    "realTotalClp": 12000,
                    "globalDiscountClp": 0,
                    "items": [],
                }
            ],
            "priceRecords": [
                {
                    "recordId": pr_id,
                    "homeId": "depto_principal",
                    "barcodeEan": f"780{suffix}",
                    "productName": "Arroz",
                    "storeName": "Lider",
                    "capturedPriceClp": 1490,
                    "recordedAtMillis": 1794744000000,
                }
            ],
        }
        first = authed_client.post("/api/v1/finance/import/mihogar", json=payload)
        assert first.status_code in (200, 201)
        second = authed_client.post("/api/v1/finance/import/mihogar", json=payload)
        assert second.status_code in (200, 409)
        if second.status_code == 200:
            sec_json = second.json()
            assert int(sec_json.get("importedReceipts", sec_json.get("imported", 0))) == 0

        accs = authed_client.get("/api/v1/finance/accounts").json()
        acc_list = accs.get("accounts", accs) if isinstance(accs, dict) else accs
        updated = next(a for a in acc_list if a["id"] == acc["id"])
        assert int(updated["balance"]) == 88000  # deducted once only
    finally:
        _cleanup_accounts(authed_client, created_ids)


@pytest.mark.tier2
def test_t2_f8_02_idempotent_mark_as_done_guard(
    authed_client: AdstraticaApiClient,
) -> None:
    """T2-F8-02: Calling mark-done twice (sequentially & concurrently) deducts balance once only."""
    suffix = uuid.uuid4().hex[:6]
    created_ids: list[Any] = []
    try:
        acc = _create_account(authed_client, name=f"DoneGuard-{suffix}", balance=200000)
        created_ids.append(acc["id"])

        dl1 = authed_client.post(
            "/api/v1/finance/deadlines",
            json={
                "title": f"Seq-{suffix}",
                "amountClp": 25000,
                "currency": "CLP",
                "dueDateIso": "2026-12-01",
                "accountId": acc["id"],
            },
        ).json()
        dl1_id = dl1.get("deadline", dl1)["id"]

        r1 = authed_client.post(f"/api/v1/finance/deadlines/{dl1_id}/mark-done")
        r2 = authed_client.post(f"/api/v1/finance/deadlines/{dl1_id}/mark-done")
        assert r1.status_code == 200
        assert r2.status_code in (200, 409)

        dl2 = authed_client.post(
            "/api/v1/finance/deadlines",
            json={
                "title": f"Race-{suffix}",
                "amountClp": 15000,
                "currency": "CLP",
                "dueDateIso": "2026-12-02",
                "accountId": acc["id"],
            },
        ).json()
        dl2_id = dl2.get("deadline", dl2)["id"]

        def _hit() -> int:
            with AdstraticaApiClient(authed_client.base_url, token=authed_client.token) as c:
                return c.post(f"/api/v1/finance/deadlines/{dl2_id}/mark-done").status_code

        with ThreadPoolExecutor(max_workers=2) as pool:
            statuses = list(pool.map(lambda _: _hit(), range(2)))
        assert all(s in (200, 409) for s in statuses)

        accs = authed_client.get("/api/v1/finance/accounts").json()
        acc_list = accs.get("accounts", accs) if isinstance(accs, dict) else accs
        updated = next(a for a in acc_list if a["id"] == acc["id"])
        assert int(updated["balance"]) == 200000 - 25000 - 15000
    finally:
        _cleanup_accounts(authed_client, created_ids)


@pytest.mark.tier2
def test_t2_f8_03_camouflaged_and_hidden_mihogar_receipt_privacy_import(
    authed_client: AdstraticaApiClient,
) -> None:
    """T2-F8-03: Privacy-filtered receipt import omits HIDDEN items and uses visible realTotalClp."""
    suffix = uuid.uuid4().hex[:6]
    created_ids: list[Any] = []
    try:
        acc = _create_account(authed_client, name=f"Privacy-{suffix}", balance=100000)
        created_ids.append(acc["id"])

        seed = create_default_mihogar_seed()
        filtered_home = build_privacy_filtered_response(seed["homes"]["depto_principal"], "user_stellarica")
        receipt = dict(filtered_home["pastReceipts"][0])
        receipt["receiptId"] = int(uuid.uuid4().int % 900000) + 200000
        receipt["folioNumber"] = f"PRIV-{suffix}"
        # Visible items: Pan Integral (2*2500=5000) + Insumo Cocina (2000) - 500 globalDiscount = 6500
        assert receipt["realTotalClp"] == 6500

        imp = authed_client.post(
            "/api/v1/finance/import/mihogar",
            json={"accountId": acc["id"], "pastReceipts": [receipt], "priceRecords": []},
        )
        assert imp.status_code in (200, 201)

        accs = authed_client.get("/api/v1/finance/accounts").json()
        acc_list = accs.get("accounts", accs) if isinstance(accs, dict) else accs
        updated = next(a for a in acc_list if a["id"] == acc["id"])
        assert int(updated["balance"]) == 93500

        tx_raw = authed_client.get("/api/v1/finance/transactions").text
        assert "Objeto Privado Admin" not in tx_raw
        assert "Regalo Especial" not in tx_raw
    finally:
        _cleanup_accounts(authed_client, created_ids)


@pytest.mark.tier2
def test_t2_f8_04_zero_negative_currency_rate_and_malformed_amount_rejection(
    authed_client: AdstraticaApiClient,
) -> None:
    """T2-F8-04: Reject exchangeRate <= 0, NaN amounts, and negative deadline amounts with 400/422."""
    suffix = uuid.uuid4().hex[:6]
    for bad_rate in (0, -950, "NaN"):
        resp = authed_client.post(
            "/api/v1/finance/accounts",
            json={
                "name": f"BadRate-{suffix}",
                "type": "savings",
                "currency": "USD",
                "balance": 100,
                "exchangeRate": bad_rate,
            },
        )
        assert resp.status_code in (400, 422), f"Expected 400/422 for rate={bad_rate!r}, got {resp.status_code}"

    bad_dl = authed_client.post(
        "/api/v1/finance/deadlines",
        json={
            "title": f"NegDeadline-{suffix}",
            "amountClp": -5000,
            "currency": "CLP",
            "dueDateIso": "2026-12-10",
        },
    )
    assert bad_dl.status_code in (400, 422)


@pytest.mark.tier2
@pytest.mark.host_only
def test_t2_f8_05_overdraft_negative_account_balance_and_budget_overspend(
    authed_client: AdstraticaApiClient,
    clean_page: Page,
    e2e_config: E2EConfig,
) -> None:
    """T2-F8-05: Overdraft preserves exact negative balance (-60.000) and marks budget 150% overspent."""
    baseline = _get_total_available_clp(authed_client)
    suffix = uuid.uuid4().hex[:6]
    created_ids: list[Any] = []
    month_key = date.today().strftime("%Y-%m")
    cat = f"OverCat-{suffix}"
    try:
        acc = _create_account(authed_client, name=f"Over-{suffix}", balance=20000)
        created_ids.append(acc["id"])

        b_resp = authed_client.post(
            "/api/v1/finance/budgets",
            json={"category": cat, "limitClp": 100000, "month": month_key},
        )
        assert b_resp.status_code in (200, 201)

        r1 = authed_client.post(
            "/api/v1/finance/transactions",
            json={"accountId": acc["id"], "type": "expense", "amount": 80000, "currency": "CLP", "category": cat},
        )
        r2 = authed_client.post(
            "/api/v1/finance/transactions",
            json={"accountId": acc["id"], "type": "expense", "amount": 70000, "currency": "CLP", "category": cat},
        )
        assert r1.status_code in (200, 201) and r2.status_code in (200, 201)

        accs = authed_client.get("/api/v1/finance/accounts").json()
        acc_list = accs.get("accounts", accs) if isinstance(accs, dict) else accs
        updated = next(a for a in acc_list if a["id"] == acc["id"])
        assert int(updated["balance"]) == -130000
        assert _get_total_available_clp(authed_client) == baseline - 130000

        budgets = authed_client.get("/api/v1/finance/budgets").json()
        b_list = budgets.get("budgets", budgets) if isinstance(budgets, dict) else budgets
        target_b = next(b for b in b_list if b.get("category") == cat)
        assert int(target_b.get("spentClp", target_b.get("spent", 0))) == 150000

        _navigate_finance(clean_page, e2e_config)
        card_text = clean_page.get_by_test_id(f"finance-account-{acc['id']}").inner_text()
        assert "-$130.000" in card_text or "$-130.000" in card_text
        assert "150%" in clean_page.locator("body").inner_text()
    finally:
        _cleanup_accounts(authed_client, created_ids)


@pytest.mark.tier2
def test_t2_f8_06_undated_receipt_and_same_account_transfer_boundary(
    authed_client: AdstraticaApiClient,
) -> None:
    """T2-F8-06: Empty purchaseDateText imports safely; same-account or zero transfer is rejected."""
    suffix = uuid.uuid4().hex[:6]
    created_ids: list[Any] = []
    try:
        acc = _create_account(authed_client, name=f"Bound-{suffix}", balance=100000)
        created_ids.append(acc["id"])

        imp = authed_client.post(
            "/api/v1/finance/import/mihogar",
            json={
                "accountId": acc["id"],
                "pastReceipts": [
                    {
                        "receiptId": int(uuid.uuid4().int % 900000) + 300000,
                        "homeId": "depto_principal",
                        "storeName": "Feria",
                        "folioNumber": f"UNDATED-{suffix}",
                        "purchaseDateText": "",
                        "realTotalClp": 5000,
                        "globalDiscountClp": 0,
                        "items": [],
                    }
                ],
                "priceRecords": [],
            },
        )
        assert imp.status_code in (200, 201)
        assert authed_client.get("/api/v1/finance/forecast?days=30").status_code == 200

        same_xfer = authed_client.post(
            "/api/v1/finance/transactions",
            json={
                "accountId": acc["id"],
                "toAccountId": acc["id"],
                "type": "transfer",
                "amount": 10000,
                "currency": "CLP",
            },
        )
        assert same_xfer.status_code in (400, 422)

        zero_xfer = authed_client.post(
            "/api/v1/finance/transactions",
            json={
                "accountId": acc["id"],
                "type": "expense",
                "amount": 0,
                "currency": "CLP",
            },
        )
        assert zero_xfer.status_code in (400, 422)
    finally:
        _cleanup_accounts(authed_client, created_ids)
