import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildServer } from '../../../apps/server/dist/index.js';

function makeTempDirs() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'adstratica-m4-test-'));
  return {
    vaultDir: path.join(base, 'vault'),
    ttrpgDir: path.join(base, 'ttrpg'),
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

async function setupAuthedServer() {
  const tmp = makeTempDirs();
  const ctx = await buildServer({
    dbPath: ':memory:',
    vaultDir: tmp.vaultDir,
    ttrpgDir: tmp.ttrpgDir,
    enableWatcher: false,
  });

  const setupRes = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    payload: {
      username: 'owner',
      displayName: 'Owner',
      password: 'FinanceTestPassword!2026',
    },
  });
  assert.equal(setupRes.statusCode, 201);
  const token = setupRes.json().token as string;
  const authHeaders = { authorization: `Bearer ${token}` };

  return { ctx, tmp, authHeaders };
}

test('M4 Finance API: 401 auth guard on all finance endpoints', async () => {
  const { ctx, tmp } = await setupAuthedServer();
  try {
    const endpoints: Array<{ method: 'GET' | 'POST' | 'PUT'; url: string }> = [
      { method: 'GET', url: '/api/v1/finance/summary' },
      { method: 'GET', url: '/api/v1/finance/accounts' },
      { method: 'POST', url: '/api/v1/finance/accounts' },
      { method: 'GET', url: '/api/v1/finance/transactions' },
      { method: 'POST', url: '/api/v1/finance/transactions' },
      { method: 'POST', url: '/api/v1/finance/import/mihogar' },
      { method: 'GET', url: '/api/v1/finance/prices' },
      { method: 'GET', url: '/api/v1/finance/receipts' },
      { method: 'GET', url: '/api/v1/finance/deadlines' },
      { method: 'POST', url: '/api/v1/finance/deadlines' },
      { method: 'POST', url: '/api/v1/finance/deadlines/fake/mark-done' },
      { method: 'GET', url: '/api/v1/finance/recurring' },
      { method: 'POST', url: '/api/v1/finance/recurring' },
      { method: 'GET', url: '/api/v1/finance/budgets' },
      { method: 'POST', url: '/api/v1/finance/budgets' },
      { method: 'GET', url: '/api/v1/finance/forecast?days=30' },
      { method: 'PUT', url: '/api/v1/finance/fx-rates' },
    ];

    for (const ep of endpoints) {
      const res = await ctx.app.inject({ method: ep.method, url: ep.url });
      assert.equal(res.statusCode, 401, `Expected 401 on ${ep.method} ${ep.url}`);
    }
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('M4 Finance API: accounts, multi-currency FX, transactions atomicity, overdrafts, and cascade delete', async () => {
  const { ctx, tmp, authHeaders } = await setupAuthedServer();
  try {
    // Reject invalid exchange rates & missing name
    for (const badRate of [0, -950, 'NaN']) {
      const badRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/finance/accounts',
        headers: authHeaders,
        payload: { name: 'Bad FX', currency: 'USD', balance: 10, exchangeRate: badRate },
      });
      assert.ok(badRes.statusCode === 400 || badRes.statusCode === 422);
    }

    // Create CLP account omitting type and using balanceClp alias
    const clpRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/accounts',
      headers: authHeaders,
      payload: { name: 'Cuenta Rut', balanceClp: 500000 },
    });
    assert.equal(clpRes.statusCode, 201);
    const clpAcc = clpRes.json();
    assert.equal(clpAcc.balanceClp, 500000);
    assert.equal(clpAcc.account.id, clpAcc.id);

    // Create USD account with exchangeRate
    const usdRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/accounts',
      headers: authHeaders,
      payload: { name: 'USD Wallet', type: 'savings', currency: 'USD', balance: 100, exchangeRate: 950 },
    });
    assert.equal(usdRes.statusCode, 201);
    const usdAcc = usdRes.json();
    assert.equal(usdAcc.balanceClp, 95000);

    // Verify totalAvailableClp = 595,000
    const list1 = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/accounts',
      headers: authHeaders,
    });
    assert.equal(list1.statusCode, 200);
    assert.equal(list1.json().totalAvailableClp, 595000);

    // Update FX rate USD -> 1000 => 100 USD = 100,000 CLP => total 600,000
    const fxUpdate = await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/finance/fx-rates',
      headers: authHeaders,
      payload: { currency: 'USD', rateToClp: 1000 },
    });
    assert.equal(fxUpdate.statusCode, 200);

    const list2 = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/accounts',
      headers: authHeaders,
    });
    assert.equal(list2.json().totalAvailableClp, 600000);

    // Reject invalid transactions: amount <= 0 and same-account transfer
    const badTxAmount = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/transactions',
      headers: authHeaders,
      payload: { accountId: clpAcc.id, type: 'expense', amount: 0 },
    });
    assert.equal(badTxAmount.statusCode, 400);

    const sameAccountTx = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/transactions',
      headers: authHeaders,
      payload: { accountId: clpAcc.id, toAccountId: clpAcc.id, type: 'transfer', amount: 5000 },
    });
    assert.equal(sameAccountTx.statusCode, 400);

    // Transfer 50,000 CLP from Cuenta Rut -> USD Wallet (+50 USD at 1000 rate)
    const transferRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/transactions',
      headers: authHeaders,
      payload: {
        accountId: clpAcc.id,
        toAccountId: usdAcc.id,
        type: 'transfer',
        amount: 50000,
        description: 'Convert to USD',
      },
    });
    assert.equal(transferRes.statusCode, 201);

    // Total remains 600,000; Cuenta Rut = 450,000; USD Wallet = 150 USD (150,000 CLP)
    const list3 = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/accounts',
      headers: authHeaders,
    });
    assert.equal(list3.json().totalAvailableClp, 600000);
    const updatedClp = list3.json().accounts.find((a: { id: string }) => a.id === clpAcc.id);
    const updatedUsd = list3.json().accounts.find((a: { id: string }) => a.id === usdAcc.id);
    assert.equal(updatedClp.balanceClp, 450000);
    assert.equal(updatedUsd.balance, 150);

    // Overdraft expense of 580,000 CLP => Cuenta Rut = -130,000 CLP
    const overdraftRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/transactions',
      headers: authHeaders,
      payload: { accountId: clpAcc.id, type: 'expense', amount: 580000, category: 'Emergency' },
    });
    assert.equal(overdraftRes.statusCode, 201);
    const txId = overdraftRes.json().id as string;

    const list4 = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/accounts',
      headers: authHeaders,
    });
    const odAcc = list4.json().accounts.find((a: { id: string }) => a.id === clpAcc.id);
    assert.equal(odAcc.balanceClp, -130000);

    // Delete overdraft tx rolls balance back to 450,000
    const delTx = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/finance/transactions/${txId}`,
      headers: authHeaders,
    });
    assert.equal(delTx.statusCode, 200);

    const list5 = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/accounts',
      headers: authHeaders,
    });
    const rolledBack = list5.json().accounts.find((a: { id: string }) => a.id === clpAcc.id);
    assert.equal(rolledBack.balanceClp, 450000);

    // Cascade delete account with transactions
    const delAcc = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/finance/accounts/${clpAcc.id}`,
      headers: authHeaders,
    });
    assert.equal(delAcc.statusCode, 200);
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('M4 Finance API: deadlines, calendar overlay contract, and concurrent mark-done 409 guard', async () => {
  const { ctx, tmp, authHeaders } = await setupAuthedServer();
  try {
    const accRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/accounts',
      headers: authHeaders,
      payload: { name: 'Main Bank', balanceClp: 200000 },
    });
    const accountId = accRes.json().id as string;

    const badDl = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/deadlines',
      headers: authHeaders,
      payload: { title: 'Zero', amountClp: -5, dueDateIso: '2026-12-10' },
    });
    assert.equal(badDl.statusCode, 400);

    const dlRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/deadlines',
      headers: authHeaders,
      payload: {
        title: 'Electricity Bill',
        amountClp: 45000,
        dueDateIso: '2026-12-10',
        accountId,
        category: 'Utilities',
      },
    });
    assert.equal(dlRes.statusCode, 201);
    const deadlineId = dlRes.json().id as string;

    // Verify M2 Calendar overlay endpoint reads finance_deadlines cleanly
    const overlayBefore = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/calendar/overlays?from=2026-12-01&to=2026-12-31',
      headers: authHeaders,
    });
    assert.equal(overlayBefore.statusCode, 200);
    assert.equal(overlayBefore.json().financeDeadlines.length, 1);
    assert.equal(overlayBefore.json().financeDeadlines[0].isPaid, false);

    // Concurrent Promise.all double mark-done
    const [r1, r2] = await Promise.all([
      ctx.app.inject({
        method: 'POST',
        url: `/api/v1/finance/deadlines/${deadlineId}/mark-done`,
        headers: authHeaders,
        payload: {},
      }),
      ctx.app.inject({
        method: 'POST',
        url: `/api/v1/finance/deadlines/${deadlineId}/mark-done`,
        headers: authHeaders,
        payload: {},
      }),
    ]);

    const statuses = [r1.statusCode, r2.statusCode].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409]);

    // Verify account deducted strictly once (200,000 - 45,000 = 155,000)
    const accList = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/accounts',
      headers: authHeaders,
    });
    assert.equal(accList.json().totalAvailableClp, 155000);

    // Calendar overlay reflects paid status
    const overlayAfter = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/calendar/overlays?from=2026-12-01&to=2026-12-31',
      headers: authHeaders,
    });
    assert.equal(overlayAfter.json().financeDeadlines[0].isPaid, true);
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('M4 Finance API: MiHogar receipt/price import, privacy filtering, dedupe, empty date, and defensive DB sync', async () => {
  const { ctx, tmp, authHeaders } = await setupAuthedServer();
  try {
    const accRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/accounts',
      headers: authHeaders,
      payload: { name: 'Household Checking', balanceClp: 100000 },
    });
    const accountId = accRes.json().id as string;

    // 1. Direct JSON payload with HIDDEN, CAMOUFLAGED, PUBLIC items & empty date
    const import1 = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/import/mihogar',
      headers: authHeaders,
      payload: {
        accountId,
        category: 'Groceries',
        pastReceipts: [
          {
            receiptId: 501,
            homeId: 'home_1',
            storeName: 'Lider',
            branchName: 'Providencia',
            folioNumber: 'F-9001',
            purchaseDateText: '',
            buyerUserId: 'user_admin',
            realTotalClp: 19900,
            globalDiscountClp: 0,
            updatedAtMillis: 1730000000000,
            items: [
              {
                receiptItemId: 1,
                receiptId: 501,
                ownerUserId: 'user_admin',
                barcodeEan: '7800001',
                realItemName: 'Pan Integral',
                quantity: 1,
                realUnitPriceClp: 2500,
                discountClp: 0,
                visibilityMode: 'PUBLIC',
              },
              {
                receiptItemId: 2,
                receiptId: 501,
                ownerUserId: 'user_admin',
                barcodeEan: '7800002',
                realItemName: 'Objeto Privado Admin',
                quantity: 1,
                realUnitPriceClp: 15000,
                discountClp: 0,
                visibilityMode: 'HIDDEN',
              },
              {
                receiptItemId: 3,
                receiptId: 501,
                ownerUserId: 'user_admin',
                barcodeEan: '7800003',
                realItemName: 'Secret Gift',
                quantity: 1,
                realUnitPriceClp: 10000,
                discountClp: 0,
                visibilityMode: 'CAMOUFLAGED',
                apparentItemName: 'Insumo Cocina',
                apparentUnitPriceClp: 2400,
              },
            ],
          },
        ],
        priceRecords: [
          {
            recordId: 701,
            homeId: 'home_1',
            barcodeEan: '7801234567890',
            productName: 'Leche Descremada 1L',
            storeName: 'Lider',
            capturedPriceClp: 1090,
            normalPriceClp: 1290,
            isOffer: true,
            recordedDateText: '20/11/2026',
            recordedAtMillis: 1730000000000,
          },
        ],
      },
    });
    assert.equal(import1.statusCode, 200);
    assert.equal(import1.json().importedReceipts, 1);
    assert.equal(import1.json().importedTransactions, 1);
    assert.equal(import1.json().importedPriceRecords, 1);

    // Visible total = 2500 (PUBLIC) + 2400 (CAMOUFLAGED apparent) = 4900 => 100,000 - 4,900 = 95,100
    const accAfter1 = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/accounts',
      headers: authHeaders,
    });
    assert.equal(accAfter1.json().totalAvailableClp, 95100);

    // Ensure HIDDEN and real CAMOUFLAGED names never leak in receipts or transactions
    const receiptsRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/receipts',
      headers: authHeaders,
    });
    const receiptsText = JSON.stringify(receiptsRes.json());
    assert.ok(!receiptsText.includes('Objeto Privado Admin'));
    assert.ok(!receiptsText.includes('Secret Gift'));
    assert.ok(receiptsText.includes('Pan Integral'));
    assert.ok(receiptsText.includes('Insumo Cocina'));

    const txRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/transactions',
      headers: authHeaders,
    });
    const txText = JSON.stringify(txRes.json());
    assert.ok(!txText.includes('Objeto Privado Admin'));
    assert.ok(!txText.includes('Secret Gift'));

    // 2. Re-import same receipt (by receiptId or same store+folio) is deduplicated
    const importDup = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/import/mihogar',
      headers: authHeaders,
      payload: {
        accountId,
        pastReceipts: [
          {
            receiptId: 999,
            homeId: 'home_1',
            storeName: 'Lider',
            folioNumber: 'F-9001',
            purchaseDateText: '20/11/2026',
            realTotalClp: 4900,
            items: [],
            updatedAtMillis: 1730000000000,
          },
        ],
        priceRecords: [
          {
            recordId: 701,
            homeId: 'home_1',
            barcodeEan: '7801234567890',
            productName: 'Leche Descremada 1L',
            storeName: 'Lider',
            capturedPriceClp: 1090,
            recordedAtMillis: 1730000000000,
          },
        ],
      },
    });
    assert.equal(importDup.statusCode, 200);
    assert.equal(importDup.json().importedReceipts, 0);
    assert.equal(importDup.json().importedPriceRecords, 0);
    assert.equal(importDup.json().skippedDuplicates, 2);

    // 3. Read from landed M2 SQLite tables (mihogar_past_receipts, mihogar_receipt_items, mihogar_price_records)
    const m2Tables = ctx.db
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'table' AND name IN ('mihogar_past_receipts', 'mihogar_receipt_items', 'mihogar_price_records')
         ORDER BY name ASC`,
      )
      .all() as Array<{ name: string }>;
    assert.equal(m2Tables.length, 3);

    ctx.db.exec(`
      INSERT INTO mihogar_past_receipts (
        home_id, receipt_id, store_name, branch_name, folio_number, purchase_date_text,
        buyer_user_id, real_total_clp, global_discount_clp, items_json, updated_at_millis, is_deleted, sync_state
      ) VALUES
        (
          'home_db', 602, 'Jumbo', 'Costanera', 'J-12', '21/11/2026', 'u1', 5100, 0,
          '[{"receiptItemId":10,"receiptId":602,"ownerUserId":"u1","realItemName":"Cafe","quantity":1,"realUnitPriceClp":5100,"discountClp":0,"visibilityMode":"PUBLIC"}]',
          1730000100000, 0, 'SYNCED'
        ),
        (
          'home_db', 603, 'Jumbo', 'Costanera', 'J-13', '21/11/2026', 'u1', 7777, 0,
          '[{"receiptItemId":11,"receiptId":603,"ownerUserId":"u1","realItemName":"Deleted Receipt Item","quantity":1,"realUnitPriceClp":7777,"discountClp":0,"visibilityMode":"PUBLIC"}]',
          1730000105000, 1, 'SYNCED'
        ),
        (
          'home_db', 604, 'Unimarc', 'Centro', 'U-44', '22/11/2026', 'u1', 9900, 0,
          '[]', 1730000110000, 0, 'SYNCED'
        );

      INSERT INTO mihogar_receipt_items (
        home_id, receipt_item_id, receipt_id, owner_user_id, barcode_ean, real_item_name,
        quantity, real_unit_price_clp, discount_clp, visibility_mode, apparent_item_name, apparent_unit_price_clp
      ) VALUES
        ('home_db', 21, 604, 'u1', '7801111', 'Yerba Mate', 1, 3500, 0, 'PUBLIC', NULL, NULL),
        ('home_db', 22, 604, 'u1', '7802222', 'Hidden Normalized Item', 1, 6400, 0, 'HIDDEN', NULL, NULL);

      INSERT INTO mihogar_price_records (
        home_id, record_id, barcode_ean, product_name, store_name, captured_price_clp,
        normal_price_clp, promo_min_qty, promo_bundle_price_clp, unit_measure_price_text,
        is_offer, offer_validity_text, captured_by_user_id, recorded_date_text,
        recorded_at_millis, is_deleted, sync_state
      ) VALUES
        (
          'home_db', 802, '7809999999999', 'Cafe Molido', 'Jumbo', 5100,
          5990, NULL, NULL, NULL, 1, NULL, 'u1', '21/11/2026', 1730000100000, 0, 'SYNCED'
        ),
        (
          'home_db', 803, '7808888888888', 'Deleted Price Item', 'Jumbo', 9990,
          NULL, NULL, NULL, NULL, 0, NULL, 'u1', '21/11/2026', 1730000105000, 1, 'SYNCED'
        );
    `);

    const dbImport = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/import/mihogar',
      headers: authHeaders,
      payload: { homeId: 'home_db', accountId },
    });
    assert.equal(dbImport.statusCode, 200);
    assert.equal(dbImport.json().importedReceipts, 2);
    assert.equal(dbImport.json().importedPriceRecords, 1);

    // 95,100 - 5,100 (602) - 3,500 (604 PUBLIC only) = 86,500
    const accAfterDb = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/accounts',
      headers: authHeaders,
    });
    assert.equal(accAfterDb.json().totalAvailableClp, 86500);

    const receiptsAfterDb = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/receipts',
      headers: authHeaders,
    });
    const receiptsDbText = JSON.stringify(receiptsAfterDb.json());
    assert.ok(receiptsDbText.includes('Yerba Mate'));
    assert.ok(!receiptsDbText.includes('Hidden Normalized Item'));
    assert.ok(!receiptsDbText.includes('Deleted Receipt Item'));

    const pricesRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/prices',
      headers: authHeaders,
    });
    assert.equal(pricesRes.json().priceRecords.length, 2);
    assert.ok(!JSON.stringify(pricesRes.json()).includes('Deleted Price Item'));
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('M4 Finance API: recurring rules, budgets overspend calculation, and forecast endpoint', async () => {
  const { ctx, tmp, authHeaders } = await setupAuthedServer();
  try {
    const accRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/accounts',
      headers: authHeaders,
      payload: { name: 'Cash Flow', balanceClp: 100000 },
    });
    const accountId = accRes.json().id as string;

    const today = new Date().toISOString().slice(0, 10);
    const monthIso = today.slice(0, 7);

    // Budget Food limit 40,000 CLP
    const budRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/budgets',
      headers: authHeaders,
      payload: { category: 'Food', month: monthIso, limitClp: 40000 },
    });
    assert.equal(budRes.statusCode, 201);

    // Expense 60,000 CLP in Food => 150% spent
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/transactions',
      headers: authHeaders,
      payload: { accountId, type: 'expense', amount: 60000, category: 'Food', occurredAtIso: today },
    });

    const budList = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/budgets',
      headers: authHeaders,
    });
    assert.equal(budList.statusCode, 200);
    const foodBudget = budList.json().budgets[0];
    assert.equal(foodBudget.spentClp, 60000);
    assert.equal(foodBudget.percentUsed, 150);
    assert.equal(foodBudget.isOverBudget, true);

    // Create recurring biweekly income +80,000 starting in 5 days
    const in5Days = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
    const recRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/recurring',
      headers: authHeaders,
      payload: {
        title: 'Freelance Retainer',
        type: 'income',
        amountClp: 80000,
        accountId,
        frequency: 'biweekly',
        nextDueDateIso: in5Days,
      },
    });
    assert.equal(recRes.statusCode, 201);
    assert.equal(recRes.json().intervalUnit, 'weekly');
    assert.equal(recRes.json().intervalCount, 2);

    // Forecast 30 days: starting 40,000 + 2 biweekly runs (day 5 and day 19) = 200,000
    const fcRes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/forecast?days=30',
      headers: authHeaders,
    });
    assert.equal(fcRes.statusCode, 200);
    const fc = fcRes.json();
    assert.equal(fc.startingBalanceClp, 40000);
    assert.equal(fc.points.length, 31);
    assert.equal(fc.points[30].projectedTotalClp, 200000);
    assert.equal(fc.points[30].projectedBalanceClp, 200000);

    // Manual Run Now on recurring rule
    const runRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/finance/recurring/${recRes.json().id}/run`,
      headers: authHeaders,
    });
    assert.equal(runRes.statusCode, 200);
    assert.equal(runRes.json().account.balanceClp, 120000);
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('M4 Finance API: recurring anchorDay preservation, concurrent process-due atomicity, and budget period/concurrency', async () => {
  const { ctx, tmp, authHeaders } = await setupAuthedServer();
  try {
    const accRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/accounts',
      headers: authHeaders,
      payload: { name: 'Anchor Bank', balanceClp: 500000 },
    });
    const accountId = accRes.json().id as string;

    // 1. Monthly anchor_day preservation across Feb clamping: 2026-01-31 -> 2026-02-28 -> 2026-03-31
    const monthEndRule = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/recurring',
      headers: authHeaders,
      payload: {
        title: 'Month End Rent',
        type: 'expense',
        amountClp: 100000,
        accountId,
        frequency: 'monthly',
        nextRunDateIso: '2026-01-31',
      },
    });
    assert.equal(monthEndRule.statusCode, 201);
    assert.equal(monthEndRule.json().anchorDay, 31);
    const monthEndId = monthEndRule.json().id as string;

    const run1 = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/finance/recurring/${monthEndId}/run`,
      headers: authHeaders,
    });
    assert.equal(run1.statusCode, 200);
    assert.equal(run1.json().rule.nextRunDateIso, '2026-02-28');
    assert.equal(run1.json().rule.anchorDay, 31);

    const run2 = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/finance/recurring/${monthEndId}/run`,
      headers: authHeaders,
    });
    assert.equal(run2.statusCode, 200);
    assert.equal(run2.json().rule.nextRunDateIso, '2026-03-31');
    assert.equal(run2.json().rule.anchorDay, 31);

    // Deactivate month-end rule (2026-03-31 is still in the past) before testing concurrent process-due on a single due rule
    const deactivateRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/finance/recurring/${monthEndId}`,
      headers: authHeaders,
      payload: { isActive: false },
    });
    assert.equal(deactivateRes.statusCode, 200);

    // 2. Concurrent process-due executes due rule strictly once
    const yesterdayIso = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const dueRuleRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/recurring',
      headers: authHeaders,
      payload: {
        title: 'Due Daily Fee',
        type: 'expense',
        amountClp: 25000,
        accountId,
        intervalUnit: 'monthly',
        intervalCount: 1,
        nextRunDateIso: yesterdayIso,
      },
    });
    assert.equal(dueRuleRes.statusCode, 201);

    const [p1, p2] = await Promise.all([
      ctx.app.inject({ method: 'POST', url: '/api/v1/finance/recurring/process-due', headers: authHeaders }),
      ctx.app.inject({ method: 'POST', url: '/api/v1/finance/recurring/process-due', headers: authHeaders }),
    ]);
    assert.equal(p1.statusCode, 200);
    assert.equal(p2.statusCode, 200);
    assert.equal(p1.json().processedCount + p2.json().processedCount, 1);

    // Balance: 500,000 - 100,000*2 (monthEnd) - 25,000*1 (dueRule) = 275,000
    const accAfterDue = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/accounts',
      headers: authHeaders,
    });
    assert.equal(accAfterDue.json().totalAvailableClp, 275000);

    // 3. Budget period handling & concurrent upsert atomicity
    const badPeriod = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/budgets',
      headers: authHeaders,
      payload: { category: 'Transport', period: 'weekly', limitClp: 30000 },
    });
    assert.equal(badPeriod.statusCode, 400);

    const periodMonth = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/budgets',
      headers: authHeaders,
      payload: { category: 'Transport', period: '2026-12', limitClp: 30000 },
    });
    assert.equal(periodMonth.statusCode, 201);
    assert.equal(periodMonth.json().monthIso, '2026-12');

    const periodMonthly = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/budgets',
      headers: authHeaders,
      payload: { category: 'Coffee', period: 'monthly', limitClp: 20000 },
    });
    assert.equal(periodMonthly.statusCode, 201);
    assert.equal(periodMonthly.json().monthIso, new Date().toISOString().slice(0, 7));

    const [b1, b2] = await Promise.all([
      ctx.app.inject({
        method: 'POST',
        url: '/api/v1/finance/budgets',
        headers: authHeaders,
        payload: { category: 'Dining', monthIso: '2026-12', limitClp: 50000 },
      }),
      ctx.app.inject({
        method: 'POST',
        url: '/api/v1/finance/budgets',
        headers: authHeaders,
        payload: { category: 'Dining', monthIso: '2026-12', limitClp: 65000 },
      }),
    ]);
    assert.equal(b1.statusCode, 201);
    assert.equal(b2.statusCode, 201);

    const budConflict = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/finance/budgets/${b1.json().id}`,
      headers: authHeaders,
      payload: { category: 'Transport', monthIso: '2026-12' },
    });
    assert.equal(budConflict.statusCode, 409);
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('M4 Finance API: paid deadline edit guard (409 ALREADY_PAID) and deleteTransaction deadline/receipt cleanup', async () => {
  const { ctx, tmp, authHeaders } = await setupAuthedServer();
  try {
    const accRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/accounts',
      headers: authHeaders,
      payload: { name: 'Guard Bank', balanceClp: 300000 },
    });
    const accountId = accRes.json().id as string;

    const dlRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/deadlines',
      headers: authHeaders,
      payload: {
        title: 'Water Bill',
        amountClp: 40000,
        dueDateIso: '2026-12-15',
        accountId,
      },
    });
    assert.equal(dlRes.statusCode, 201);
    const deadlineId = dlRes.json().id as string;

    const markRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/finance/deadlines/${deadlineId}/mark-done`,
      headers: authHeaders,
      payload: {},
    });
    assert.equal(markRes.statusCode, 200);
    const dlTxId = markRes.json().transaction.id as string;

    // Financial field edits rejected with 409 ALREADY_PAID
    const badAmt = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/finance/deadlines/${deadlineId}`,
      headers: authHeaders,
      payload: { amountClp: 99000 },
    });
    assert.equal(badAmt.statusCode, 409);
    assert.equal(badAmt.json().code, 'ALREADY_PAID');

    // Non-financial metadata edits allowed
    const goodNotes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/finance/deadlines/${deadlineId}`,
      headers: authHeaders,
      payload: { notes: 'Paid via portal', title: 'Water Bill (Dec)' },
    });
    assert.equal(goodNotes.statusCode, 200);
    assert.equal(goodNotes.json().notes, 'Paid via portal');

    // Deleting the deadline payment transaction resets deadline isPaid -> false and restores balance
    const delDlTx = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/finance/transactions/${dlTxId}`,
      headers: authHeaders,
    });
    assert.equal(delDlTx.statusCode, 200);

    const dlAfterDel = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/deadlines',
      headers: authHeaders,
    });
    assert.equal(dlAfterDel.json().deadlines[0].isPaid, false);
    assert.equal(dlAfterDel.json().deadlines[0].transactionId, null);

    const overlayAfterDel = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/calendar/overlays?from=2026-12-01&to=2026-12-31',
      headers: authHeaders,
    });
    assert.equal(overlayAfterDel.json().financeDeadlines[0].isPaid, false);

    // Re-marking done succeeds after transaction deletion
    const reMark = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/finance/deadlines/${deadlineId}/mark-done`,
      headers: authHeaders,
      payload: {},
    });
    assert.equal(reMark.statusCode, 200);

    // Receipt import transaction deletion clears receipt.transactionId
    const impRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/import/mihogar',
      headers: authHeaders,
      payload: {
        accountId,
        pastReceipts: [
          {
            receiptId: 910,
            homeId: 'home_cleanup',
            storeName: 'Santa Isabel',
            folioNumber: 'SI-10',
            purchaseDateText: '2026-11-25',
            realTotalClp: 15000,
            items: [
              {
                receiptItemId: 1,
                receiptId: 910,
                realItemName: 'Arroz',
                quantity: 1,
                realUnitPriceClp: 15000,
                discountClp: 0,
                visibilityMode: 'PUBLIC',
              },
            ],
          },
        ],
      },
    });
    assert.equal(impRes.statusCode, 200);
    const receiptTxId = impRes.json().importedTransactionIds[0] as string;

    const delRecTx = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/finance/transactions/${receiptTxId}`,
      headers: authHeaders,
    });
    assert.equal(delRecTx.statusCode, 200);

    const recList = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/finance/receipts',
      headers: authHeaders,
    });
    assert.equal(recList.json().receipts[0].transactionId, null);
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('M4 Finance API: custom-currency deadline (BRL + explicit exchangeRate) supports PATCH and mark-done across currencies', async () => {
  const { ctx, tmp, authHeaders } = await setupAuthedServer();
  try {
    const clpAccRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/accounts',
      headers: authHeaders,
      payload: { name: 'CLP Main', currency: 'CLP', balanceClp: 100000 },
    });
    assert.equal(clpAccRes.statusCode, 201);
    const clpAccountId = clpAccRes.json().id as string;

    const usdAccRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/accounts',
      headers: authHeaders,
      payload: { name: 'USD Savings', currency: 'USD', balance: 100, exchangeRate: 950 },
    });
    assert.equal(usdAccRes.statusCode, 201);
    const usdAccountId = usdAccRes.json().id as string;

    // 1. Create custom-currency (BRL) deadline with explicit exchangeRate (BRL not in finance_fx_rates)
    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/deadlines',
      headers: authHeaders,
      payload: {
        title: 'BRL Subscription',
        amount: 100,
        currency: 'BRL',
        exchangeRate: 180,
        dueDateIso: '2026-12-20',
        accountId: clpAccountId,
      },
    });
    assert.equal(createRes.statusCode, 201);
    assert.equal(createRes.json().amount, 100);
    assert.equal(createRes.json().amountClp, 18000);
    assert.equal(createRes.json().currency, 'BRL');
    const brlDeadlineId = createRes.json().id as string;

    // 2. Non-financial PATCH (title rename) succeeds without requiring exchangeRate
    const renameRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/finance/deadlines/${brlDeadlineId}`,
      headers: authHeaders,
      payload: { title: 'BRL Sub Renamed' },
    });
    assert.equal(renameRes.statusCode, 200);
    assert.equal(renameRes.json().title, 'BRL Sub Renamed');
    assert.equal(renameRes.json().amount, 100);
    assert.equal(renameRes.json().amountClp, 18000);

    // 3. Amount edit with unchanged currency uses persisted FX rate (180) -> 150 * 180 = 27000
    const amtEditRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/finance/deadlines/${brlDeadlineId}`,
      headers: authHeaders,
      payload: { amount: 150 },
    });
    assert.equal(amtEditRes.statusCode, 200);
    assert.equal(amtEditRes.json().amount, 150);
    assert.equal(amtEditRes.json().amountClp, 27000);

    // Restore to 100 BRL (18000 CLP) before mark-done
    const restoreRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/finance/deadlines/${brlDeadlineId}`,
      headers: authHeaders,
      payload: { amount: 100 },
    });
    assert.equal(restoreRes.statusCode, 200);
    assert.equal(restoreRes.json().amountClp, 18000);

    // 4. mark-done against CLP account deducts 18000 CLP cleanly
    const markDoneClp = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/finance/deadlines/${brlDeadlineId}/mark-done`,
      headers: authHeaders,
      payload: {},
    });
    assert.equal(markDoneClp.statusCode, 200);
    assert.equal(markDoneClp.json().deadline.isPaid, true);
    assert.equal(markDoneClp.json().account.balanceClp, 82000);
    assert.equal(markDoneClp.json().transaction.amount, 100);
    assert.equal(markDoneClp.json().transaction.currency, 'BRL');
    assert.equal(markDoneClp.json().transaction.amountClp, 18000);
    assert.equal(markDoneClp.json().transaction.fxRateToClp, 180);

    // 5. Non-financial PATCH on paid BRL deadline succeeds; financial edit returns 409 ALREADY_PAID
    const paidNotesRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/finance/deadlines/${brlDeadlineId}`,
      headers: authHeaders,
      payload: { notes: 'Paid custom FX' },
    });
    assert.equal(paidNotesRes.statusCode, 200);
    assert.equal(paidNotesRes.json().notes, 'Paid custom FX');

    const paidAmtRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/finance/deadlines/${brlDeadlineId}`,
      headers: authHeaders,
      payload: { amount: 200 },
    });
    assert.equal(paidAmtRes.statusCode, 409);
    assert.equal(paidAmtRes.json().code, 'ALREADY_PAID');

    // 6. Second BRL deadline marked done against USD account converts via CLP (18000 / 950 = 18.9474 USD)
    const createUsdDl = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/finance/deadlines',
      headers: authHeaders,
      payload: {
        title: 'BRL Paid From USD',
        amount: 100,
        currency: 'BRL',
        exchangeRate: 180,
        dueDateIso: '2026-12-22',
      },
    });
    assert.equal(createUsdDl.statusCode, 201);
    const markDoneUsd = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/finance/deadlines/${createUsdDl.json().id}/mark-done`,
      headers: authHeaders,
      payload: { accountId: usdAccountId },
    });
    assert.equal(markDoneUsd.statusCode, 200);
    assert.equal(markDoneUsd.json().account.balance, Number((100 - 18000 / 950).toFixed(4)));
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});
