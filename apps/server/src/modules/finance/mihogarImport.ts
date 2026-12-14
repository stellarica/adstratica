import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  FinanceImportedReceipt,
  FinanceImportedReceiptItem,
  FinancePriceRecord,
  ImportMihogarFinanceInput,
  MihogarReceiptImportResult,
  PastReceiptDto,
  PriceRecordDto,
  ReceiptItemDto,
} from '@adstratica/shared';
import { isValidIsoDate, todayIsoUtc } from './forecast.js';

export class FinanceDomainError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'FinanceDomainError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function tableExists(db: DatabaseSync, tableName: string): boolean {
  const row = db
    .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(tableName);
  return Boolean(row);
}

function getTableColumns(db: DatabaseSync, tableName: string): Set<string> {
  if (!tableExists(db, tableName)) return new Set();
  const rows = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
  return new Set(rows.map((r) => r.name));
}

function pickField<T>(row: Record<string, unknown>, ...keys: string[]): T | undefined {
  for (const key of keys) {
    if (key in row && row[key] !== undefined) {
      return row[key] as T;
    }
  }
  return undefined;
}

export function normalizeMihogarDateToIso(dateText: string | undefined | null, fallbackMs?: number): string {
  const trimmed = (dateText ?? '').trim();
  if (trimmed) {
    if (isValidIsoDate(trimmed)) {
      return trimmed;
    }
    const dmyMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(trimmed);
    if (dmyMatch) {
      const day = dmyMatch[1].padStart(2, '0');
      const month = dmyMatch[2].padStart(2, '0');
      const year = dmyMatch[3];
      const candidate = `${year}-${month}-${day}`;
      if (isValidIsoDate(candidate)) {
        return candidate;
      }
    }
  }
  if (typeof fallbackMs === 'number' && Number.isFinite(fallbackMs) && fallbackMs > 0) {
    return new Date(fallbackMs).toISOString().slice(0, 10);
  }
  return todayIsoUtc();
}

function readReceiptsFromMihogarTables(
  db: DatabaseSync,
  homeIdFilter?: string | null,
): PastReceiptDto[] {
  if (!tableExists(db, 'mihogar_past_receipts')) return [];
  const cols = getTableColumns(db, 'mihogar_past_receipts');
  const rows = db.prepare(`SELECT * FROM mihogar_past_receipts`).all() as Array<Record<string, unknown>>;

  const itemsByReceiptKey = new Map<string, ReceiptItemDto[]>();
  if (tableExists(db, 'mihogar_receipt_items')) {
    const itemRows = db.prepare(`SELECT * FROM mihogar_receipt_items`).all() as Array<
      Record<string, unknown>
    >;
    for (const r of itemRows) {
      const rawJson = pickField<string>(r, 'raw_json', 'payload_json');
      const parsed = rawJson ? (JSON.parse(rawJson) as Record<string, unknown>) : r;
      const receiptId = Number(pickField<number>(parsed, 'receiptId', 'receipt_id') ?? 0);
      const homeId = String(pickField<string>(parsed, 'homeId', 'home_id') ?? '');
      const key = homeId ? `${homeId}:${receiptId}` : String(receiptId);
      const item: ReceiptItemDto = {
        receiptItemId: Number(pickField<number>(parsed, 'receiptItemId', 'receipt_item_id', 'id') ?? 0),
        receiptId,
        ownerUserId: String(pickField<string>(parsed, 'ownerUserId', 'owner_user_id') ?? ''),
        barcodeEan: pickField<string | null>(parsed, 'barcodeEan', 'barcode_ean') ?? null,
        realItemName: String(pickField<string>(parsed, 'realItemName', 'real_item_name') ?? ''),
        quantity: Number(pickField<number>(parsed, 'quantity') ?? 1),
        realUnitPriceClp: Number(pickField<number>(parsed, 'realUnitPriceClp', 'real_unit_price_clp') ?? 0),
        discountClp: Number(pickField<number>(parsed, 'discountClp', 'discount_clp') ?? 0),
        visibilityMode: String(
          pickField<string>(parsed, 'visibilityMode', 'visibility_mode') ?? 'PUBLIC',
        ) as ReceiptItemDto['visibilityMode'],
        apparentItemName: pickField<string | null>(parsed, 'apparentItemName', 'apparent_item_name') ?? null,
        apparentUnitPriceClp:
          pickField<number | null>(parsed, 'apparentUnitPriceClp', 'apparent_unit_price_clp') ?? null,
      };
      const list = itemsByReceiptKey.get(key) ?? [];
      list.push(item);
      itemsByReceiptKey.set(key, list);
    }
  }

  const out: PastReceiptDto[] = [];
  for (const row of rows) {
    let source = row;
    const rawJson = cols.has('raw_json') || cols.has('payload_json')
      ? pickField<string>(row, 'raw_json', 'payload_json')
      : undefined;
    if (rawJson) {
      try {
        source = { ...row, ...(JSON.parse(rawJson) as Record<string, unknown>) };
      } catch {
        // fallback to columns
      }
    }

    const isDeleted = Boolean(pickField<number | boolean>(source, 'isDeleted', 'is_deleted') ?? false);
    if (isDeleted) continue;

    const homeId = String(pickField<string>(source, 'homeId', 'home_id') ?? 'home_default');
    if (homeIdFilter && homeId !== homeIdFilter) continue;

    const receiptId = Number(pickField<number>(source, 'receiptId', 'receipt_id') ?? 0);
    let items: ReceiptItemDto[] = [];
    const inlineItems = pickField<unknown>(source, 'items');
    const itemsJson = pickField<string>(source, 'itemsJson', 'items_json');
    if (Array.isArray(inlineItems) && inlineItems.length > 0) {
      items = inlineItems as ReceiptItemDto[];
    } else {
      if (typeof itemsJson === 'string' && itemsJson.trim()) {
        try {
          const parsedItems = JSON.parse(itemsJson);
          if (Array.isArray(parsedItems)) {
            items = parsedItems as ReceiptItemDto[];
          }
        } catch {
          items = [];
        }
      }
      if (items.length === 0) {
        items =
          itemsByReceiptKey.get(`${homeId}:${receiptId}`) ??
          itemsByReceiptKey.get(String(receiptId)) ??
          [];
      }
    }

    out.push({
      receiptId,
      homeId,
      storeName: String(pickField<string>(source, 'storeName', 'store_name') ?? 'Lider'),
      branchName: String(pickField<string>(source, 'branchName', 'branch_name') ?? ''),
      folioNumber: String(pickField<string>(source, 'folioNumber', 'folio_number') ?? ''),
      purchaseDateText: String(pickField<string>(source, 'purchaseDateText', 'purchase_date_text') ?? ''),
      buyerUserId: String(pickField<string>(source, 'buyerUserId', 'buyer_user_id') ?? ''),
      realTotalClp: Number(pickField<number>(source, 'realTotalClp', 'real_total_clp') ?? 0),
      globalDiscountClp: Number(pickField<number>(source, 'globalDiscountClp', 'global_discount_clp') ?? 0),
      items,
      updatedAtMillis: Number(pickField<number>(source, 'updatedAtMillis', 'updated_at_millis') ?? 0),
    });
  }
  return out;
}

function readPricesFromMihogarTables(
  db: DatabaseSync,
  homeIdFilter?: string | null,
): PriceRecordDto[] {
  if (!tableExists(db, 'mihogar_price_records')) return [];
  const cols = getTableColumns(db, 'mihogar_price_records');
  const rows = db.prepare(`SELECT * FROM mihogar_price_records`).all() as Array<Record<string, unknown>>;

  const out: PriceRecordDto[] = [];
  for (const row of rows) {
    let source = row;
    const rawJson = cols.has('raw_json') || cols.has('payload_json')
      ? pickField<string>(row, 'raw_json', 'payload_json')
      : undefined;
    if (rawJson) {
      try {
        source = { ...row, ...(JSON.parse(rawJson) as Record<string, unknown>) };
      } catch {
        // fallback
      }
    }

    const isDeleted = Boolean(pickField<number | boolean>(source, 'isDeleted', 'is_deleted') ?? false);
    if (isDeleted) continue;

    const homeId = String(pickField<string>(source, 'homeId', 'home_id') ?? 'home_default');
    if (homeIdFilter && homeId !== homeIdFilter) continue;

    const normalRaw = pickField<number | null>(source, 'normalPriceClp', 'normal_price_clp');
    const promoQtyRaw = pickField<number | null>(source, 'promoMinQty', 'promo_min_qty');
    const promoBundleRaw = pickField<number | null>(source, 'promoBundlePriceClp', 'promo_bundle_price_clp');

    out.push({
      recordId: Number(pickField<number>(source, 'recordId', 'record_id') ?? 0),
      homeId,
      barcodeEan: pickField<string | null>(source, 'barcodeEan', 'barcode_ean') ?? null,
      productName: String(pickField<string>(source, 'productName', 'product_name') ?? ''),
      storeName: String(pickField<string>(source, 'storeName', 'store_name') ?? 'Lider'),
      capturedPriceClp: Number(pickField<number>(source, 'capturedPriceClp', 'captured_price_clp') ?? 0),
      normalPriceClp: normalRaw !== null && normalRaw !== undefined ? Number(normalRaw) : null,
      promoMinQty: promoQtyRaw !== null && promoQtyRaw !== undefined ? Number(promoQtyRaw) : null,
      promoBundlePriceClp:
        promoBundleRaw !== null && promoBundleRaw !== undefined ? Number(promoBundleRaw) : null,
      unitMeasurePriceText:
        pickField<string | null>(source, 'unitMeasurePriceText', 'unit_measure_price_text') ?? null,
      isOffer: Boolean(pickField<number | boolean>(source, 'isOffer', 'is_offer') ?? false),
      offerValidityText:
        pickField<string | null>(source, 'offerValidityText', 'offer_validity_text') ?? null,
      capturedByUserId: String(
        pickField<string>(source, 'capturedByUserId', 'captured_by_user_id') ?? '',
      ),
      recordedDateText: String(pickField<string>(source, 'recordedDateText', 'recorded_date_text') ?? ''),
      recordedAtMillis: Number(pickField<number>(source, 'recordedAtMillis', 'recorded_at_millis') ?? 0),
    });
  }
  return out;
}

function sanitizeReceiptItems(receipt: PastReceiptDto): {
  visibleItems: FinanceImportedReceiptItem[];
  effectiveTotalClp: number;
} {
  const rawItems = Array.isArray(receipt.items) ? receipt.items : [];
  if (rawItems.length === 0) {
    return {
      visibleItems: [],
      effectiveTotalClp: Math.max(0, Math.round(Number(receipt.realTotalClp) || 0)),
    };
  }

  let sawPrivacyFilter = false;
  let visibleSubtotalSum = 0;
  const visibleItems: FinanceImportedReceiptItem[] = [];

  for (const item of rawItems) {
    const mode = String(item.visibilityMode || 'PUBLIC').toUpperCase();
    if (mode === 'HIDDEN') {
      sawPrivacyFilter = true;
      continue;
    }

    const quantity = Math.max(1, Math.round(Number(item.quantity) || 1));
    if (mode === 'CAMOUFLAGED') {
      sawPrivacyFilter = true;
      const maskedName = item.apparentItemName?.trim() || 'Artículo de hogar';
      const maskedPrice =
        item.apparentUnitPriceClp !== null && item.apparentUnitPriceClp !== undefined
          ? Math.round(Number(item.apparentUnitPriceClp))
          : Math.round(Number(item.realUnitPriceClp) || 0);
      visibleSubtotalSum += Math.max(0, maskedPrice * quantity);
      visibleItems.push({
        receiptItemId: Number(item.receiptItemId) || 0,
        barcodeEan: item.barcodeEan ?? null,
        itemName: maskedName,
        quantity,
        unitPriceClp: maskedPrice,
        discountClp: 0,
        visibilityMode: 'CAMOUFLAGED',
      });
    } else {
      const unitPriceClp = Math.round(Number(item.realUnitPriceClp) || 0);
      const discountClp = Math.max(0, Math.round(Number(item.discountClp) || 0));
      visibleSubtotalSum += Math.max(0, unitPriceClp * quantity - discountClp);
      visibleItems.push({
        receiptItemId: Number(item.receiptItemId) || 0,
        barcodeEan: item.barcodeEan ?? null,
        itemName: String(item.realItemName || ''),
        quantity,
        unitPriceClp,
        discountClp,
        visibilityMode: 'PUBLIC',
      });
    }
  }

  const globalDiscountClp = Math.max(0, Math.round(Number(receipt.globalDiscountClp) || 0));
  const computedVisibleTotal = Math.max(0, visibleSubtotalSum - globalDiscountClp);

  if (sawPrivacyFilter) {
    return {
      visibleItems,
      effectiveTotalClp: visibleItems.length === 0 ? 0 : computedVisibleTotal,
    };
  }

  const declaredTotal = Math.round(Number(receipt.realTotalClp) || 0);
  return {
    visibleItems,
    effectiveTotalClp: declaredTotal > 0 ? declaredTotal : computedVisibleTotal,
  };
}

export function importMihogarFinance(
  db: DatabaseSync,
  input: ImportMihogarFinanceInput,
): MihogarReceiptImportResult {
  const nowMs = Date.now();
  const category = (input.category ?? 'Groceries').trim() || 'Groceries';
  const createTransactions = input.createTransactions !== false;
  const accountId = input.accountId?.trim() || null;

  const incomingReceipts = Array.isArray(input.pastReceipts)
    ? input.pastReceipts
    : readReceiptsFromMihogarTables(db, input.homeId);

  const incomingPrices = Array.isArray(input.priceRecords)
    ? input.priceRecords
    : readPricesFromMihogarTables(db, input.homeId);

  const receiptIdFilter = Array.isArray(input.receiptIds)
    ? new Set(input.receiptIds.map((id) => String(id)))
    : null;

  const filteredReceipts = receiptIdFilter
    ? incomingReceipts.filter((r) => receiptIdFilter.has(String(r.receiptId)))
    : incomingReceipts;

  let importedReceipts = 0;
  let importedTransactions = 0;
  let importedPriceRecords = 0;
  let skippedDuplicates = 0;
  const importedReceiptIds: string[] = [];
  const importedTransactionIds: string[] = [];

  db.exec('BEGIN IMMEDIATE');
  try {
    let targetAccount: {
      id: string;
      currency: string;
      balance: number;
      exchange_rate: number | null;
    } | null = null;
    let accountFxRate = 1;

    if (accountId) {
      const accRow = db
        .prepare(`SELECT id, currency, balance, exchange_rate FROM finance_accounts WHERE id = ?`)
        .get(accountId) as
        | { id: string; currency: string; balance: number; exchange_rate: number | null }
        | undefined;
      if (!accRow) {
        throw new FinanceDomainError(404, 'NOT_FOUND', `Account not found: ${accountId}`);
      }
      targetAccount = accRow;
      if (accRow.exchange_rate && accRow.exchange_rate > 0) {
        accountFxRate = accRow.exchange_rate;
      } else if (accRow.currency !== 'CLP') {
        const fxRow = db
          .prepare(`SELECT rate_to_clp FROM finance_fx_rates WHERE currency = ?`)
          .get(accRow.currency) as { rate_to_clp: number } | undefined;
        accountFxRate = fxRow?.rate_to_clp && fxRow.rate_to_clp > 0 ? fxRow.rate_to_clp : 1;
      }
    }

    const checkDupByHomeReceipt = db.prepare(
      `SELECT id FROM finance_imported_receipts WHERE home_id = ? AND receipt_id = ?`,
    );
    const checkDupByStoreFolio = db.prepare(
      `SELECT id FROM finance_imported_receipts WHERE store_name = ? AND folio_number = ? AND folio_number <> ''`,
    );
    const insertReceiptStmt = db.prepare(`
      INSERT INTO finance_imported_receipts (
        id, home_id, receipt_id, store_name, branch_name, folio_number,
        purchase_date_text, occurred_at_iso, real_total_clp, global_discount_clp,
        account_id, transaction_id, visible_items_json, imported_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertTxStmt = db.prepare(`
      INSERT INTO finance_transactions (
        id, account_id, target_account_id, type, amount, currency,
        amount_clp, fx_rate_to_clp, category, description, occurred_at_iso,
        source_ref, created_at_ms
      ) VALUES (?, ?, NULL, 'expense', ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const updateAccountStmt = db.prepare(`
      UPDATE finance_accounts
      SET balance = ?, balance_clp = ?, updated_at_ms = ?
      WHERE id = ?
    `);

    for (const receipt of filteredReceipts) {
      const homeId = (receipt.homeId || input.homeId || 'home_default').trim();
      const receiptId = Number(receipt.receiptId);
      const storeName = (receipt.storeName || 'Lider').trim();
      const branchName = (receipt.branchName || '').trim();
      const folioNumber = (receipt.folioNumber || '').trim();

      const dup1 = checkDupByHomeReceipt.get(homeId, receiptId);
      const dup2 = folioNumber ? checkDupByStoreFolio.get(storeName, folioNumber) : undefined;
      if (dup1 || dup2) {
        skippedDuplicates += 1;
        continue;
      }

      const { visibleItems, effectiveTotalClp } = sanitizeReceiptItems(receipt);
      const occurredAtIso = normalizeMihogarDateToIso(
        receipt.purchaseDateText,
        receipt.updatedAtMillis,
      );

      let txId: string | null = null;
      if (targetAccount && createTransactions && effectiveTotalClp > 0) {
        txId = crypto.randomUUID();
        const itemPreview = visibleItems
          .map((i) => i.itemName)
          .filter(Boolean)
          .slice(0, 4)
          .join(', ');
        const folioLabel = folioNumber ? ` #${folioNumber}` : '';
        const itemsLabel = itemPreview ? ` (${itemPreview})` : '';
        const description = `MiHogar Receipt: ${storeName}${folioLabel}${itemsLabel}`;
        const sourceRef = `mihogar:receipt:${homeId}:${receiptId}`;

        const txAmountInAccountCurrency =
          targetAccount.currency === 'CLP'
            ? effectiveTotalClp
            : Number((effectiveTotalClp / accountFxRate).toFixed(4));

        insertTxStmt.run(
          txId,
          targetAccount.id,
          effectiveTotalClp,
          'CLP',
          effectiveTotalClp,
          1,
          category,
          description,
          occurredAtIso,
          sourceRef,
          nowMs,
        );

        const nextBalance =
          targetAccount.currency === 'CLP'
            ? Math.round(targetAccount.balance - txAmountInAccountCurrency)
            : Number((targetAccount.balance - txAmountInAccountCurrency).toFixed(4));
        const nextBalanceClp = Math.round(nextBalance * accountFxRate);
        targetAccount.balance = nextBalance;
        updateAccountStmt.run(nextBalance, nextBalanceClp, nowMs, targetAccount.id);

        importedTransactions += 1;
        importedTransactionIds.push(txId);
      }

      const importedId = crypto.randomUUID();
      insertReceiptStmt.run(
        importedId,
        homeId,
        receiptId,
        storeName,
        branchName,
        folioNumber,
        receipt.purchaseDateText || '',
        occurredAtIso,
        effectiveTotalClp,
        Math.max(0, Math.round(Number(receipt.globalDiscountClp) || 0)),
        targetAccount ? targetAccount.id : null,
        txId,
        JSON.stringify(visibleItems),
        nowMs,
      );

      importedReceipts += 1;
      importedReceiptIds.push(importedId);
    }

    const checkDupPriceByRecord = db.prepare(
      `SELECT id FROM finance_price_records WHERE home_id = ? AND record_id = ?`,
    );
    const checkDupPriceByFields = db.prepare(`
      SELECT id FROM finance_price_records
      WHERE store_name = ? AND COALESCE(barcode_ean, '') = ? AND product_name = ?
        AND captured_price_clp = ? AND recorded_at_millis = ?
    `);
    const insertPriceStmt = db.prepare(`
      INSERT INTO finance_price_records (
        id, home_id, record_id, barcode_ean, product_name, store_name,
        captured_price_clp, normal_price_clp, promo_min_qty, promo_bundle_price_clp,
        unit_measure_price_text, is_offer, offer_validity_text,
        recorded_date_text, recorded_at_millis, imported_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const rec of incomingPrices) {
      const homeId = (rec.homeId || input.homeId || 'home_default').trim();
      const recordId = Number(rec.recordId);
      const barcodeEan = rec.barcodeEan?.trim() || null;
      const productName = (rec.productName || '').trim();
      const storeName = (rec.storeName || 'Lider').trim();
      const capturedPriceClp = Math.round(Number(rec.capturedPriceClp) || 0);
      const recordedAtMillis = Math.round(Number(rec.recordedAtMillis) || 0);

      const dup1 = checkDupPriceByRecord.get(homeId, recordId);
      const dup2 = checkDupPriceByFields.get(
        storeName,
        barcodeEan ?? '',
        productName,
        capturedPriceClp,
        recordedAtMillis,
      );
      if (dup1 || dup2) {
        skippedDuplicates += 1;
        continue;
      }

      insertPriceStmt.run(
        crypto.randomUUID(),
        homeId,
        recordId,
        barcodeEan,
        productName,
        storeName,
        capturedPriceClp,
        rec.normalPriceClp !== null && rec.normalPriceClp !== undefined
          ? Math.round(Number(rec.normalPriceClp))
          : null,
        rec.promoMinQty !== null && rec.promoMinQty !== undefined
          ? Math.round(Number(rec.promoMinQty))
          : null,
        rec.promoBundlePriceClp !== null && rec.promoBundlePriceClp !== undefined
          ? Math.round(Number(rec.promoBundlePriceClp))
          : null,
        rec.unitMeasurePriceText ?? null,
        rec.isOffer ? 1 : 0,
        rec.offerValidityText ?? null,
        rec.recordedDateText || '',
        recordedAtMillis,
        nowMs,
      );
      importedPriceRecords += 1;
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return {
    importedReceipts,
    importedTransactions,
    importedPriceRecords,
    skippedDuplicates,
    importedReceiptIds,
    importedTransactionIds,
  };
}

export function listImportedReceipts(db: DatabaseSync): FinanceImportedReceipt[] {
  const rows = db
    .prepare(
      `SELECT id, home_id, receipt_id, store_name, branch_name, folio_number,
              purchase_date_text, occurred_at_iso, real_total_clp, global_discount_clp,
              account_id, transaction_id, visible_items_json, imported_at_ms
       FROM finance_imported_receipts
       ORDER BY occurred_at_iso DESC, imported_at_ms DESC`,
    )
    .all() as Array<{
    id: string;
    home_id: string;
    receipt_id: number;
    store_name: string;
    branch_name: string;
    folio_number: string;
    purchase_date_text: string;
    occurred_at_iso: string;
    real_total_clp: number;
    global_discount_clp: number;
    account_id: string | null;
    transaction_id: string | null;
    visible_items_json: string;
    imported_at_ms: number;
  }>;

  return rows.map((r) => {
    let items: FinanceImportedReceiptItem[] = [];
    try {
      items = JSON.parse(r.visible_items_json || '[]') as FinanceImportedReceiptItem[];
    } catch {
      items = [];
    }
    return {
      id: r.id,
      homeId: r.home_id,
      receiptId: Number(r.receipt_id),
      storeName: r.store_name,
      branchName: r.branch_name,
      folioNumber: r.folio_number,
      purchaseDateText: r.purchase_date_text,
      occurredAtIso: r.occurred_at_iso,
      realTotalClp: Number(r.real_total_clp),
      globalDiscountClp: Number(r.global_discount_clp),
      accountId: r.account_id,
      transactionId: r.transaction_id,
      items,
      importedAtMs: Number(r.imported_at_ms),
    };
  });
}

export function listPriceRecords(
  db: DatabaseSync,
  filters?: { barcodeEan?: string; storeName?: string; q?: string },
): FinancePriceRecord[] {
  const clauses: string[] = [];
  const params: Array<string> = [];

  if (filters?.barcodeEan) {
    clauses.push(`barcode_ean = ?`);
    params.push(filters.barcodeEan.trim());
  }
  if (filters?.storeName) {
    clauses.push(`LOWER(store_name) = LOWER(?)`);
    params.push(filters.storeName.trim());
  }
  if (filters?.q) {
    clauses.push(`(LOWER(product_name) LIKE LOWER(?) OR COALESCE(barcode_ean, '') LIKE ?)`);
    const like = `%${filters.q.trim()}%`;
    params.push(like, like);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `SELECT id, home_id, record_id, barcode_ean, product_name, store_name,
              captured_price_clp, normal_price_clp, promo_min_qty, promo_bundle_price_clp,
              unit_measure_price_text, is_offer, offer_validity_text,
              recorded_date_text, recorded_at_millis, imported_at_ms
       FROM finance_price_records
       ${where}
       ORDER BY recorded_at_millis DESC, imported_at_ms DESC`,
    )
    .all(...params) as Array<{
    id: string;
    home_id: string;
    record_id: number;
    barcode_ean: string | null;
    product_name: string;
    store_name: string;
    captured_price_clp: number;
    normal_price_clp: number | null;
    promo_min_qty: number | null;
    promo_bundle_price_clp: number | null;
    unit_measure_price_text: string | null;
    is_offer: number;
    offer_validity_text: string | null;
    recorded_date_text: string;
    recorded_at_millis: number;
    imported_at_ms: number;
  }>;

  return rows.map((r) => ({
    id: r.id,
    homeId: r.home_id,
    recordId: Number(r.record_id),
    barcodeEan: r.barcode_ean,
    productName: r.product_name,
    storeName: r.store_name,
    capturedPriceClp: Number(r.captured_price_clp),
    normalPriceClp: r.normal_price_clp !== null ? Number(r.normal_price_clp) : null,
    promoMinQty: r.promo_min_qty !== null ? Number(r.promo_min_qty) : null,
    promoBundlePriceClp: r.promo_bundle_price_clp !== null ? Number(r.promo_bundle_price_clp) : null,
    unitMeasurePriceText: r.unit_measure_price_text,
    isOffer: Boolean(r.is_offer),
    offerValidityText: r.offer_validity_text,
    recordedDateText: r.recorded_date_text,
    recordedAtMillis: Number(r.recorded_at_millis),
    importedAtMs: Number(r.imported_at_ms),
  }));
}
