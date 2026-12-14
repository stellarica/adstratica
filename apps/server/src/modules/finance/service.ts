import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  CreateFinanceAccountInput,
  CreateFinanceBudgetInput,
  CreateFinanceDeadlineInput,
  CreateFinanceRecurringRuleInput,
  CreateFinanceTransactionInput,
  FinanceAccount,
  FinanceAccountType,
  FinanceBudget,
  FinanceDashboardSummary,
  FinanceDeadline,
  FinanceForecastResponse,
  FinanceRecurringRule,
  FinanceTransaction,
  UpdateFinanceAccountInput,
  UpdateFinanceBudgetInput,
  UpdateFinanceDeadlineInput,
  UpdateFinanceRecurringRuleInput,
} from '@adstratica/shared';
import {
  advanceRecurringDateIso,
  computeFinanceForecast,
  currentMonthIsoUtc,
  isValidIsoDate,
  parseIsoDateParts,
  todayIsoUtc,
} from './forecast.js';
import { FinanceDomainError } from './mihogarImport.js';

const ACCOUNT_TYPES = new Set<FinanceAccountType>([
  'checking',
  'cash',
  'savings',
  'credit',
  'investment',
  'other',
]);

const ISO_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function normalizeIsoDateInput(value: string | undefined, fallback: string): string {
  if (!value || !value.trim()) return fallback;
  const trimmed = value.trim();
  const datePart = trimmed.length > 10 && trimmed[10] === 'T' ? trimmed.slice(0, 10) : trimmed;
  if (!isValidIsoDate(datePart)) {
    throw new FinanceDomainError(400, 'VALIDATION_ERROR', `Invalid ISO date: ${value}`);
  }
  return datePart;
}

function assertPositiveFinite(value: unknown, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new FinanceDomainError(
      400,
      'VALIDATION_ERROR',
      `${fieldName} must be a finite number greater than 0`,
    );
  }
  return value;
}

function assertFiniteNumber(value: unknown, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new FinanceDomainError(400, 'VALIDATION_ERROR', `${fieldName} must be a finite number`);
  }
  return value;
}

function normalizeCurrency(currency?: string): string {
  const cleaned = (currency ?? 'CLP').trim().toUpperCase();
  if (!cleaned || cleaned.length > 12) {
    throw new FinanceDomainError(400, 'VALIDATION_ERROR', 'Invalid currency code');
  }
  return cleaned;
}

export function getFxRatesMap(db: DatabaseSync): Record<string, number> {
  const rows = db
    .prepare(`SELECT currency, rate_to_clp FROM finance_fx_rates ORDER BY currency ASC`)
    .all() as Array<{ currency: string; rate_to_clp: number }>;
  const map: Record<string, number> = { CLP: 1 };
  for (const r of rows) {
    map[r.currency] = Number(r.rate_to_clp);
  }
  return map;
}

function resolveFxRate(
  db: DatabaseSync,
  currency: string,
  explicitRate?: number,
  accountFallbackRate?: number | null,
): number {
  if (explicitRate !== undefined) {
    return assertPositiveFinite(explicitRate, 'exchangeRate');
  }
  if (currency === 'CLP') return 1;
  if (accountFallbackRate !== undefined && accountFallbackRate !== null && accountFallbackRate > 0) {
    return accountFallbackRate;
  }
  const row = db
    .prepare(`SELECT rate_to_clp FROM finance_fx_rates WHERE currency = ?`)
    .get(currency) as { rate_to_clp: number } | undefined;
  if (row && Number(row.rate_to_clp) > 0) {
    return Number(row.rate_to_clp);
  }
  throw new FinanceDomainError(
    400,
    'VALIDATION_ERROR',
    `No FX rate configured for currency ${currency}; provide exchangeRate`,
  );
}

interface AccountRow {
  id: string;
  name: string;
  type: string;
  currency: string;
  balance: number;
  balance_clp: number;
  exchange_rate: number | null;
  include_in_total: number;
  institution: string | null;
  notes: string | null;
  updated_at_ms: number;
}

function mapAccountRow(row: AccountRow, fxRates: Record<string, number>): FinanceAccount {
  const effectiveRate =
    row.exchange_rate !== null && row.exchange_rate > 0
      ? Number(row.exchange_rate)
      : (fxRates[row.currency] ?? 1);
  return {
    id: row.id,
    name: row.name,
    type: (ACCOUNT_TYPES.has(row.type as FinanceAccountType)
      ? row.type
      : 'other') as FinanceAccountType,
    currency: row.currency,
    balance: Number(row.balance),
    balanceClp: Math.round(Number(row.balance_clp)),
    includeInTotal: Boolean(row.include_in_total),
    institution: row.institution,
    notes: row.notes,
    updatedAtMs: Number(row.updated_at_ms),
    exchangeRate: effectiveRate,
    fxRateToClp: effectiveRate,
  };
}

export function listAccounts(db: DatabaseSync): {
  totalAvailableClp: number;
  accounts: FinanceAccount[];
  fxRatesToClp: Record<string, number>;
} {
  const fxRatesToClp = getFxRatesMap(db);
  const rows = db
    .prepare(
      `SELECT id, name, type, currency, balance, balance_clp, exchange_rate,
              include_in_total, institution, notes, updated_at_ms
       FROM finance_accounts
       ORDER BY updated_at_ms DESC, name ASC`,
    )
    .all() as unknown as AccountRow[];

  const accounts = rows.map((r) => mapAccountRow(r, fxRatesToClp));
  const totalAvailableClp = accounts
    .filter((a) => a.includeInTotal)
    .reduce((sum, a) => sum + a.balanceClp, 0);

  return { totalAvailableClp, accounts, fxRatesToClp };
}

export function createAccount(db: DatabaseSync, input: CreateFinanceAccountInput): FinanceAccount {
  const name = input.name?.trim();
  if (!name) {
    throw new FinanceDomainError(400, 'VALIDATION_ERROR', 'Account name is required');
  }
  const type = (input.type ?? 'checking') as FinanceAccountType;
  if (!ACCOUNT_TYPES.has(type)) {
    throw new FinanceDomainError(400, 'VALIDATION_ERROR', `Invalid account type: ${type}`);
  }
  const currency = normalizeCurrency(input.currency);
  const explicitRate = input.exchangeRate ?? input.fxRateToClp;
  if (explicitRate !== undefined) {
    assertPositiveFinite(explicitRate, 'exchangeRate');
  }

  const fxRate = resolveFxRate(db, currency, explicitRate);
  if (input.balance !== undefined) assertFiniteNumber(input.balance, 'balance');
  if (input.balanceClp !== undefined) assertFiniteNumber(input.balanceClp, 'balanceClp');

  let balance = 0;
  let balanceClp = 0;
  if (input.balance !== undefined) {
    balance = currency === 'CLP' ? Math.round(input.balance) : Number(input.balance);
    balanceClp = Math.round(balance * fxRate);
  } else if (input.balanceClp !== undefined) {
    balanceClp = Math.round(input.balanceClp);
    balance = currency === 'CLP' ? balanceClp : Number((balanceClp / fxRate).toFixed(4));
  }

  const nowMs = Date.now();
  const id = crypto.randomUUID();
  const includeInTotal = input.includeInTotal !== false ? 1 : 0;

  db.exec('BEGIN IMMEDIATE');
  try {
    if (explicitRate !== undefined && currency !== 'CLP') {
      db.prepare(
        `INSERT INTO finance_fx_rates (currency, rate_to_clp, updated_at_ms)
         VALUES (?, ?, ?)
         ON CONFLICT(currency) DO UPDATE SET rate_to_clp = excluded.rate_to_clp, updated_at_ms = excluded.updated_at_ms`,
      ).run(currency, fxRate, nowMs);
    }

    db.prepare(
      `INSERT INTO finance_accounts (
        id, name, type, currency, balance, balance_clp, exchange_rate,
        include_in_total, institution, notes, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      name,
      type,
      currency,
      balance,
      balanceClp,
      fxRate,
      includeInTotal,
      input.institution ?? null,
      input.notes ?? null,
      nowMs,
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const fxRates = getFxRatesMap(db);
  const row = db
    .prepare(
      `SELECT id, name, type, currency, balance, balance_clp, exchange_rate,
              include_in_total, institution, notes, updated_at_ms
       FROM finance_accounts WHERE id = ?`,
    )
    .get(id) as unknown as AccountRow;
  return mapAccountRow(row, fxRates);
}

export function updateAccount(
  db: DatabaseSync,
  id: string,
  input: UpdateFinanceAccountInput,
): FinanceAccount {
  const existing = db
    .prepare(
      `SELECT id, name, type, currency, balance, balance_clp, exchange_rate,
              include_in_total, institution, notes, updated_at_ms
       FROM finance_accounts WHERE id = ?`,
    )
    .get(id) as unknown as AccountRow | undefined;
  if (!existing) {
    throw new FinanceDomainError(404, 'NOT_FOUND', `Account not found: ${id}`);
  }

  const name = input.name !== undefined ? input.name.trim() : existing.name;
  if (!name) {
    throw new FinanceDomainError(400, 'VALIDATION_ERROR', 'Account name cannot be empty');
  }
  const type = (input.type ?? existing.type) as FinanceAccountType;
  if (!ACCOUNT_TYPES.has(type)) {
    throw new FinanceDomainError(400, 'VALIDATION_ERROR', `Invalid account type: ${type}`);
  }
  const currency = input.currency !== undefined ? normalizeCurrency(input.currency) : existing.currency;
  const explicitRate = input.exchangeRate ?? input.fxRateToClp;
  if (explicitRate !== undefined) {
    assertPositiveFinite(explicitRate, 'exchangeRate');
  }
  const fxRate = resolveFxRate(
    db,
    currency,
    explicitRate,
    currency === existing.currency ? existing.exchange_rate : null,
  );

  if (input.balance !== undefined) assertFiniteNumber(input.balance, 'balance');
  if (input.balanceClp !== undefined) assertFiniteNumber(input.balanceClp, 'balanceClp');

  let balance = Number(existing.balance);
  let balanceClp = Math.round(Number(existing.balance_clp));
  if (input.balance !== undefined) {
    balance = currency === 'CLP' ? Math.round(input.balance) : Number(input.balance);
    balanceClp = Math.round(balance * fxRate);
  } else if (input.balanceClp !== undefined) {
    balanceClp = Math.round(input.balanceClp);
    balance = currency === 'CLP' ? balanceClp : Number((balanceClp / fxRate).toFixed(4));
  } else if (explicitRate !== undefined || input.currency !== undefined) {
    balanceClp = Math.round(balance * fxRate);
  }

  const includeInTotal =
    input.includeInTotal !== undefined
      ? input.includeInTotal
        ? 1
        : 0
      : existing.include_in_total;
  const institution = input.institution !== undefined ? input.institution : existing.institution;
  const notes = input.notes !== undefined ? input.notes : existing.notes;
  const nowMs = Date.now();

  db.prepare(
    `UPDATE finance_accounts
     SET name = ?, type = ?, currency = ?, balance = ?, balance_clp = ?,
         exchange_rate = ?, include_in_total = ?, institution = ?, notes = ?, updated_at_ms = ?
     WHERE id = ?`,
  ).run(name, type, currency, balance, balanceClp, fxRate, includeInTotal, institution, notes, nowMs, id);

  const fxRates = getFxRatesMap(db);
  const updated = db
    .prepare(
      `SELECT id, name, type, currency, balance, balance_clp, exchange_rate,
              include_in_total, institution, notes, updated_at_ms
       FROM finance_accounts WHERE id = ?`,
    )
    .get(id) as unknown as AccountRow;
  return mapAccountRow(updated, fxRates);
}

export function deleteAccount(db: DatabaseSync, id: string): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db.prepare(`SELECT id FROM finance_accounts WHERE id = ?`).get(id);
    if (!existing) {
      throw new FinanceDomainError(404, 'NOT_FOUND', `Account not found: ${id}`);
    }
    db.prepare(`DELETE FROM finance_deadlines WHERE account_id = ?`).run(id);
    db.prepare(
      `UPDATE finance_imported_receipts
       SET account_id = NULL, transaction_id = NULL
       WHERE account_id = ?`,
    ).run(id);
    db.prepare(`DELETE FROM finance_accounts WHERE id = ?`).run(id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function updateFxRates(
  db: DatabaseSync,
  updates: Record<string, number>,
): Record<string, number> {
  const entries = Object.entries(updates);
  if (entries.length === 0) {
    throw new FinanceDomainError(400, 'VALIDATION_ERROR', 'At least one currency rate is required');
  }
  const nowMs = Date.now();

  db.exec('BEGIN IMMEDIATE');
  try {
    const upsertFx = db.prepare(`
      INSERT INTO finance_fx_rates (currency, rate_to_clp, updated_at_ms)
      VALUES (?, ?, ?)
      ON CONFLICT(currency) DO UPDATE SET rate_to_clp = excluded.rate_to_clp, updated_at_ms = excluded.updated_at_ms
    `);
    const updateAcc = db.prepare(`
      UPDATE finance_accounts
      SET exchange_rate = ?, balance_clp = CAST(ROUND(balance * ?) AS INTEGER), updated_at_ms = ?
      WHERE currency = ?
    `);

    for (const [rawCurrency, rawRate] of entries) {
      const currency = normalizeCurrency(rawCurrency);
      const rate = assertPositiveFinite(rawRate, `rateToClp(${currency})`);
      if (currency === 'CLP' && rate !== 1) {
        throw new FinanceDomainError(400, 'VALIDATION_ERROR', 'CLP base rate must remain 1');
      }
      upsertFx.run(currency, rate, nowMs);
      updateAcc.run(rate, rate, nowMs, currency);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return getFxRatesMap(db);
}

interface TransactionRow {
  id: string;
  account_id: string;
  target_account_id: string | null;
  type: string;
  amount: number;
  currency: string;
  amount_clp: number;
  fx_rate_to_clp: number;
  category: string;
  description: string;
  occurred_at_iso: string;
  source_ref: string | null;
  created_at_ms: number;
}

function mapTransactionRow(row: TransactionRow): FinanceTransaction {
  return {
    id: row.id,
    accountId: row.account_id,
    targetAccountId: row.target_account_id,
    type: row.type as FinanceTransaction['type'],
    amount: Number(row.amount),
    currency: row.currency,
    amountClp: Math.round(Number(row.amount_clp)),
    fxRateToClp: Number(row.fx_rate_to_clp),
    category: row.category,
    description: row.description,
    occurredAtIso: row.occurred_at_iso,
    sourceRef: row.source_ref,
    createdAtMs: Number(row.created_at_ms),
  };
}

export function listTransactions(
  db: DatabaseSync,
  filters?: { accountId?: string; type?: string; category?: string; from?: string; to?: string; limit?: number },
): FinanceTransaction[] {
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (filters?.accountId) {
    clauses.push(`(account_id = ? OR target_account_id = ?)`);
    params.push(filters.accountId, filters.accountId);
  }
  if (filters?.type) {
    clauses.push(`type = ?`);
    params.push(filters.type);
  }
  if (filters?.category) {
    clauses.push(`LOWER(category) = LOWER(?)`);
    params.push(filters.category);
  }
  if (filters?.from) {
    clauses.push(`occurred_at_iso >= ?`);
    params.push(filters.from);
  }
  if (filters?.to) {
    clauses.push(`occurred_at_iso <= ?`);
    params.push(filters.to);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const limitSql =
    filters?.limit && Number.isFinite(filters.limit) && filters.limit > 0
      ? `LIMIT ${Math.min(500, Math.trunc(filters.limit))}`
      : '';

  const rows = db
    .prepare(
      `SELECT id, account_id, target_account_id, type, amount, currency, amount_clp,
              fx_rate_to_clp, category, description, occurred_at_iso, source_ref, created_at_ms
       FROM finance_transactions
       ${where}
       ORDER BY occurred_at_iso DESC, created_at_ms DESC
       ${limitSql}`,
    )
    .all(...params) as unknown as TransactionRow[];

  return rows.map(mapTransactionRow);
}

export function createTransaction(
  db: DatabaseSync,
  input: CreateFinanceTransactionInput,
): FinanceTransaction {
  const type = input.type;
  if (type !== 'income' && type !== 'expense' && type !== 'transfer') {
    throw new FinanceDomainError(400, 'VALIDATION_ERROR', `Invalid transaction type: ${String(type)}`);
  }
  const amount = assertPositiveFinite(input.amount, 'amount');
  const accountId = input.accountId?.trim();
  if (!accountId) {
    throw new FinanceDomainError(400, 'VALIDATION_ERROR', 'accountId is required');
  }

  const targetAccountId = (input.targetAccountId ?? input.toAccountId ?? null)?.trim() || null;
  if (type === 'transfer') {
    if (!targetAccountId) {
      throw new FinanceDomainError(
        400,
        'VALIDATION_ERROR',
        'targetAccountId (or toAccountId) is required for transfer transactions',
      );
    }
    if (targetAccountId === accountId) {
      throw new FinanceDomainError(
        400,
        'VALIDATION_ERROR',
        'Cannot transfer to the same account',
      );
    }
  }

  const occurredAtIso = normalizeIsoDateInput(input.occurredAtIso, todayIsoUtc());
  const category = (input.category ?? (type === 'transfer' ? 'Transfer' : 'General')).trim() || 'General';
  const description = (input.description ?? '').trim();
  const explicitRate = input.exchangeRate ?? input.fxRateToClp;
  if (explicitRate !== undefined) {
    assertPositiveFinite(explicitRate, 'exchangeRate');
  }

  const nowMs = Date.now();
  const id = crypto.randomUUID();

  db.exec('BEGIN IMMEDIATE');
  try {
    const sourceAcc = db
      .prepare(`SELECT id, currency, balance, exchange_rate FROM finance_accounts WHERE id = ?`)
      .get(accountId) as
      | { id: string; currency: string; balance: number; exchange_rate: number | null }
      | undefined;
    if (!sourceAcc) {
      throw new FinanceDomainError(404, 'NOT_FOUND', `Source account not found: ${accountId}`);
    }

    let targetAcc: { id: string; currency: string; balance: number; exchange_rate: number | null } | undefined;
    if (type === 'transfer' && targetAccountId) {
      targetAcc = db
        .prepare(`SELECT id, currency, balance, exchange_rate FROM finance_accounts WHERE id = ?`)
        .get(targetAccountId) as
        | { id: string; currency: string; balance: number; exchange_rate: number | null }
        | undefined;
      if (!targetAcc) {
        throw new FinanceDomainError(
          404,
          'NOT_FOUND',
          `Target account not found: ${targetAccountId}`,
        );
      }
    }

    const txCurrency = input.currency ? normalizeCurrency(input.currency) : sourceAcc.currency;
    const sourceFxRate = resolveFxRate(db, sourceAcc.currency, undefined, sourceAcc.exchange_rate);
    const txFxRate =
      txCurrency === sourceAcc.currency
        ? resolveFxRate(db, txCurrency, explicitRate, sourceAcc.exchange_rate)
        : resolveFxRate(db, txCurrency, explicitRate);

    const amountClp = Math.round(amount * txFxRate);
    const amountInSource =
      txCurrency === sourceAcc.currency ? amount : Number((amountClp / sourceFxRate).toFixed(4));

    const nextSourceRaw =
      type === 'income' ? sourceAcc.balance + amountInSource : sourceAcc.balance - amountInSource;
    const nextSourceBalance =
      sourceAcc.currency === 'CLP' ? Math.round(nextSourceRaw) : Number(nextSourceRaw.toFixed(4));
    const nextSourceBalanceClp = Math.round(nextSourceBalance * sourceFxRate);

    db.prepare(
      `UPDATE finance_accounts
       SET balance = ?, balance_clp = ?, updated_at_ms = ?
       WHERE id = ?`,
    ).run(nextSourceBalance, nextSourceBalanceClp, nowMs, sourceAcc.id);

    if (type === 'transfer' && targetAcc) {
      const targetFxRate = resolveFxRate(db, targetAcc.currency, undefined, targetAcc.exchange_rate);
      const amountInTarget =
        txCurrency === targetAcc.currency ? amount : Number((amountClp / targetFxRate).toFixed(4));
      const nextTargetRaw = targetAcc.balance + amountInTarget;
      const nextTargetBalance =
        targetAcc.currency === 'CLP' ? Math.round(nextTargetRaw) : Number(nextTargetRaw.toFixed(4));
      const nextTargetBalanceClp = Math.round(nextTargetBalance * targetFxRate);

      db.prepare(
        `UPDATE finance_accounts
         SET balance = ?, balance_clp = ?, updated_at_ms = ?
         WHERE id = ?`,
      ).run(nextTargetBalance, nextTargetBalanceClp, nowMs, targetAcc.id);
    }

    db.prepare(
      `INSERT INTO finance_transactions (
        id, account_id, target_account_id, type, amount, currency, amount_clp,
        fx_rate_to_clp, category, description, occurred_at_iso, source_ref, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      sourceAcc.id,
      type === 'transfer' ? targetAccountId : null,
      type,
      txCurrency === 'CLP' ? Math.round(amount) : amount,
      txCurrency,
      amountClp,
      txFxRate,
      category,
      description,
      occurredAtIso,
      input.sourceRef ?? null,
      nowMs,
    );

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const inserted = db
    .prepare(
      `SELECT id, account_id, target_account_id, type, amount, currency, amount_clp,
              fx_rate_to_clp, category, description, occurred_at_iso, source_ref, created_at_ms
       FROM finance_transactions WHERE id = ?`,
    )
    .get(id) as unknown as TransactionRow;
  return mapTransactionRow(inserted);
}

export function deleteTransaction(db: DatabaseSync, id: string): void {
  const nowMs = Date.now();
  db.exec('BEGIN IMMEDIATE');
  try {
    const tx = db
      .prepare(
        `SELECT id, account_id, target_account_id, type, amount, currency, amount_clp
         FROM finance_transactions WHERE id = ?`,
      )
      .get(id) as
      | {
          id: string;
          account_id: string;
          target_account_id: string | null;
          type: string;
          amount: number;
          currency: string;
          amount_clp: number;
        }
      | undefined;

    if (!tx) {
      throw new FinanceDomainError(404, 'NOT_FOUND', `Transaction not found: ${id}`);
    }

    const sourceAcc = db
      .prepare(`SELECT id, currency, balance, exchange_rate FROM finance_accounts WHERE id = ?`)
      .get(tx.account_id) as
      | { id: string; currency: string; balance: number; exchange_rate: number | null }
      | undefined;

    if (sourceAcc) {
      const sourceFx = resolveFxRate(db, sourceAcc.currency, undefined, sourceAcc.exchange_rate);
      const deltaSource =
        tx.currency === sourceAcc.currency ? tx.amount : Number((tx.amount_clp / sourceFx).toFixed(4));
      const nextRaw =
        tx.type === 'income' ? sourceAcc.balance - deltaSource : sourceAcc.balance + deltaSource;
      const nextBal =
        sourceAcc.currency === 'CLP' ? Math.round(nextRaw) : Number(nextRaw.toFixed(4));
      db.prepare(
        `UPDATE finance_accounts SET balance = ?, balance_clp = ?, updated_at_ms = ? WHERE id = ?`,
      ).run(nextBal, Math.round(nextBal * sourceFx), nowMs, sourceAcc.id);
    }

    if (tx.type === 'transfer' && tx.target_account_id) {
      const targetAcc = db
        .prepare(`SELECT id, currency, balance, exchange_rate FROM finance_accounts WHERE id = ?`)
        .get(tx.target_account_id) as
        | { id: string; currency: string; balance: number; exchange_rate: number | null }
        | undefined;
      if (targetAcc) {
        const targetFx = resolveFxRate(db, targetAcc.currency, undefined, targetAcc.exchange_rate);
        const deltaTarget =
          tx.currency === targetAcc.currency ? tx.amount : Number((tx.amount_clp / targetFx).toFixed(4));
        const nextRaw = targetAcc.balance - deltaTarget;
        const nextBal =
          targetAcc.currency === 'CLP' ? Math.round(nextRaw) : Number(nextRaw.toFixed(4));
        db.prepare(
          `UPDATE finance_accounts SET balance = ?, balance_clp = ?, updated_at_ms = ? WHERE id = ?`,
        ).run(nextBal, Math.round(nextBal * targetFx), nowMs, targetAcc.id);
      }
    }

    db.prepare(
      `UPDATE finance_deadlines
       SET is_paid = 0, paid_at_ms = NULL, transaction_id = NULL
       WHERE transaction_id = ?`,
    ).run(id);
    db.prepare(
      `UPDATE finance_imported_receipts
       SET transaction_id = NULL
       WHERE transaction_id = ?`,
    ).run(id);
    db.prepare(`DELETE FROM finance_transactions WHERE id = ?`).run(id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

interface DeadlineRow {
  id: string;
  title: string;
  amount: number;
  currency: string;
  amount_clp: number;
  fx_rate_to_clp: number | null;
  due_date_iso: string;
  account_id: string;
  category: string;
  is_paid: number;
  paid_at_ms: number | null;
  transaction_id: string | null;
  notes: string | null;
  created_at_ms: number;
}

function getDeadlineFallbackFxRate(dl: DeadlineRow): number | null {
  if (dl.currency === 'CLP') return 1;
  if (
    dl.fx_rate_to_clp !== null &&
    dl.fx_rate_to_clp !== undefined &&
    Number(dl.fx_rate_to_clp) > 0
  ) {
    return Number(dl.fx_rate_to_clp);
  }
  if (Number(dl.amount) > 0 && Number(dl.amount_clp) > 0) {
    return Number(dl.amount_clp) / Number(dl.amount);
  }
  return null;
}

function mapDeadlineRow(row: DeadlineRow): FinanceDeadline {
  return {
    id: row.id,
    title: row.title,
    amount: Number(row.amount),
    currency: row.currency,
    amountClp: Math.round(Number(row.amount_clp)),
    dueDateIso: row.due_date_iso,
    accountId: row.account_id,
    category: row.category,
    isPaid: Boolean(row.is_paid),
    paidAtMs: row.paid_at_ms !== null ? Number(row.paid_at_ms) : null,
    transactionId: row.transaction_id,
    notes: row.notes,
    createdAtMs: Number(row.created_at_ms),
  };
}

export function listDeadlines(
  db: DatabaseSync,
  filters?: { isPaid?: boolean; from?: string; to?: string },
): FinanceDeadline[] {
  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (filters?.isPaid !== undefined) {
    clauses.push(`is_paid = ?`);
    params.push(filters.isPaid ? 1 : 0);
  }
  if (filters?.from) {
    clauses.push(`due_date_iso >= ?`);
    params.push(filters.from);
  }
  if (filters?.to) {
    clauses.push(`due_date_iso <= ?`);
    params.push(filters.to);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `SELECT id, title, amount, currency, amount_clp, fx_rate_to_clp, due_date_iso, account_id,
              category, is_paid, paid_at_ms, transaction_id, notes, created_at_ms
       FROM finance_deadlines
       ${where}
       ORDER BY is_paid ASC, due_date_iso ASC, created_at_ms ASC`,
    )
    .all(...params) as unknown as DeadlineRow[];

  return rows.map(mapDeadlineRow);
}

export function createDeadline(
  db: DatabaseSync,
  input: CreateFinanceDeadlineInput & { fxRateToClp?: number },
): FinanceDeadline {
  const title = input.title?.trim();
  if (!title) {
    throw new FinanceDomainError(400, 'VALIDATION_ERROR', 'Deadline title is required');
  }
  const dueDateIso = normalizeIsoDateInput(input.dueDateIso, '');
  if (!dueDateIso) {
    throw new FinanceDomainError(400, 'VALIDATION_ERROR', 'dueDateIso is required (YYYY-MM-DD)');
  }

  const currency = normalizeCurrency(input.currency);
  const explicitRate = input.exchangeRate ?? input.fxRateToClp;
  if (explicitRate !== undefined) {
    assertPositiveFinite(explicitRate, 'exchangeRate');
  }
  const fxRate = resolveFxRate(db, currency, explicitRate);

  let amount: number;
  let amountClp: number;
  if (input.amount !== undefined) {
    amount = assertPositiveFinite(input.amount, 'amount');
    amountClp =
      input.amountClp !== undefined
        ? Math.round(assertPositiveFinite(input.amountClp, 'amountClp'))
        : Math.round(amount * fxRate);
  } else if (input.amountClp !== undefined) {
    amountClp = Math.round(assertPositiveFinite(input.amountClp, 'amountClp'));
    amount = currency === 'CLP' ? amountClp : Number((amountClp / fxRate).toFixed(4));
  } else {
    throw new FinanceDomainError(400, 'VALIDATION_ERROR', 'amount or amountClp is required');
  }

  const storedFxRate =
    explicitRate !== undefined
      ? fxRate
      : input.amount !== undefined && input.amountClp !== undefined && currency !== 'CLP'
        ? amountClp / amount
        : fxRate;

  const accountId = input.accountId?.trim() || '';
  if (accountId) {
    const acc = db.prepare(`SELECT id FROM finance_accounts WHERE id = ?`).get(accountId);
    if (!acc) {
      throw new FinanceDomainError(404, 'NOT_FOUND', `Account not found: ${accountId}`);
    }
  }

  const id = crypto.randomUUID();
  const nowMs = Date.now();
  const category = (input.category ?? 'Bills').trim() || 'Bills';

  db.prepare(
    `INSERT INTO finance_deadlines (
      id, title, amount, currency, amount_clp, fx_rate_to_clp, due_date_iso, account_id,
      category, is_paid, paid_at_ms, transaction_id, notes, created_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?)`,
  ).run(
    id,
    title,
    currency === 'CLP' ? Math.round(amount) : amount,
    currency,
    amountClp,
    storedFxRate,
    dueDateIso,
    accountId,
    category,
    input.notes ?? null,
    nowMs,
  );

  const row = db
    .prepare(
      `SELECT id, title, amount, currency, amount_clp, fx_rate_to_clp, due_date_iso, account_id,
              category, is_paid, paid_at_ms, transaction_id, notes, created_at_ms
       FROM finance_deadlines WHERE id = ?`,
    )
    .get(id) as unknown as DeadlineRow;
  return mapDeadlineRow(row);
}

export function updateDeadline(
  db: DatabaseSync,
  id: string,
  input: UpdateFinanceDeadlineInput & { exchangeRate?: number; fxRateToClp?: number },
): FinanceDeadline {
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db
      .prepare(
        `SELECT id, title, amount, currency, amount_clp, fx_rate_to_clp, due_date_iso, account_id,
                category, is_paid, paid_at_ms, transaction_id, notes, created_at_ms
         FROM finance_deadlines WHERE id = ?`,
      )
      .get(id) as unknown as DeadlineRow | undefined;
    if (!existing) {
      throw new FinanceDomainError(404, 'NOT_FOUND', `Deadline not found: ${id}`);
    }

    const title = input.title !== undefined ? input.title.trim() : existing.title;
    if (!title) {
      throw new FinanceDomainError(400, 'VALIDATION_ERROR', 'Deadline title cannot be empty');
    }
    const dueDateIso =
      input.dueDateIso !== undefined
        ? normalizeIsoDateInput(input.dueDateIso, existing.due_date_iso)
        : existing.due_date_iso;
    const currency = input.currency !== undefined ? normalizeCurrency(input.currency) : existing.currency;
    const explicitRate = input.exchangeRate ?? input.fxRateToClp;
    if (explicitRate !== undefined) {
      assertPositiveFinite(explicitRate, 'exchangeRate');
    }

    if (existing.is_paid !== 0) {
      const changingAmount =
        input.amount !== undefined && Number(input.amount) !== Number(existing.amount);
      const changingAmountClp =
        input.amountClp !== undefined &&
        Math.round(Number(input.amountClp)) !== Math.round(Number(existing.amount_clp));
      const changingCurrency = currency !== existing.currency;
      const changingAccount =
        input.accountId !== undefined && input.accountId.trim() !== existing.account_id;
      const currentRate = getDeadlineFallbackFxRate(existing);
      const changingExchangeRate =
        explicitRate !== undefined && (currentRate === null || explicitRate !== currentRate);

      if (
        changingAmount ||
        changingAmountClp ||
        changingCurrency ||
        changingAccount ||
        changingExchangeRate
      ) {
        throw new FinanceDomainError(
          409,
          'ALREADY_PAID',
          'Cannot modify amount, currency, or account of a paid deadline',
        );
      }
    }

    let amount = Number(existing.amount);
    let amountClp = Math.round(Number(existing.amount_clp));
    let storedFxRate = existing.fx_rate_to_clp;

    if (existing.is_paid === 0) {
      const isChangingCurrency = currency !== existing.currency;
      const needsFxResolution =
        isChangingCurrency ||
        input.amount !== undefined ||
        input.amountClp !== undefined ||
        explicitRate !== undefined;

      if (needsFxResolution) {
        const fallbackRate = !isChangingCurrency ? getDeadlineFallbackFxRate(existing) : null;
        const fxRate = resolveFxRate(db, currency, explicitRate, fallbackRate);

        if (input.amount !== undefined) {
          amount = assertPositiveFinite(input.amount, 'amount');
          if (currency === 'CLP') amount = Math.round(amount);
          amountClp =
            input.amountClp !== undefined
              ? Math.round(assertPositiveFinite(input.amountClp, 'amountClp'))
              : Math.round(amount * fxRate);
        } else if (input.amountClp !== undefined) {
          amountClp = Math.round(assertPositiveFinite(input.amountClp, 'amountClp'));
          amount = currency === 'CLP' ? amountClp : Number((amountClp / fxRate).toFixed(4));
        } else {
          if (currency === 'CLP') amount = Math.round(amount);
          amountClp = Math.round(amount * fxRate);
        }

        storedFxRate =
          explicitRate !== undefined
            ? fxRate
            : input.amount !== undefined && input.amountClp !== undefined && currency !== 'CLP'
              ? amountClp / amount
              : fxRate;
      }
    }

    const accountId =
      existing.is_paid !== 0
        ? existing.account_id
        : input.accountId !== undefined
          ? input.accountId.trim()
          : existing.account_id;
    if (existing.is_paid === 0 && accountId) {
      const acc = db.prepare(`SELECT id FROM finance_accounts WHERE id = ?`).get(accountId);
      if (!acc) {
        throw new FinanceDomainError(404, 'NOT_FOUND', `Account not found: ${accountId}`);
      }
    }
    const category =
      input.category !== undefined ? input.category.trim() || 'Bills' : existing.category;
    const notes = input.notes !== undefined ? input.notes : existing.notes;

    db.prepare(
      `UPDATE finance_deadlines
       SET title = ?, amount = ?, currency = ?, amount_clp = ?, fx_rate_to_clp = ?,
           due_date_iso = ?, account_id = ?, category = ?, notes = ?
       WHERE id = ?`,
    ).run(
      title,
      amount,
      currency,
      amountClp,
      storedFxRate,
      dueDateIso,
      accountId,
      category,
      notes,
      id,
    );

    db.exec('COMMIT');

    const row = db
      .prepare(
        `SELECT id, title, amount, currency, amount_clp, fx_rate_to_clp, due_date_iso, account_id,
                category, is_paid, paid_at_ms, transaction_id, notes, created_at_ms
         FROM finance_deadlines WHERE id = ?`,
      )
      .get(id) as unknown as DeadlineRow;
    return mapDeadlineRow(row);
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function deleteDeadline(db: DatabaseSync, id: string): void {
  const res = db.prepare(`DELETE FROM finance_deadlines WHERE id = ?`).run(id);
  if (res.changes === 0) {
    throw new FinanceDomainError(404, 'NOT_FOUND', `Deadline not found: ${id}`);
  }
}

export function markDoneDeadline(
  db: DatabaseSync,
  id: string,
  accountIdOverride?: string,
  explicitExchangeRate?: number,
): { deadline: FinanceDeadline; transaction: FinanceTransaction; account: FinanceAccount } {
  const nowMs = Date.now();
  const txId = crypto.randomUUID();
  const todayIso = todayIsoUtc(nowMs);
  if (explicitExchangeRate !== undefined) {
    assertPositiveFinite(explicitExchangeRate, 'exchangeRate');
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    const dl = db
      .prepare(
        `SELECT id, title, amount, currency, amount_clp, fx_rate_to_clp, due_date_iso, account_id,
                category, is_paid, paid_at_ms, transaction_id, notes, created_at_ms
         FROM finance_deadlines WHERE id = ?`,
      )
      .get(id) as unknown as DeadlineRow | undefined;

    if (!dl) {
      throw new FinanceDomainError(404, 'NOT_FOUND', `Deadline not found: ${id}`);
    }
    if (dl.is_paid !== 0) {
      throw new FinanceDomainError(409, 'ALREADY_PAID', 'Deadline is already paid');
    }

    const targetAccountId = accountIdOverride?.trim() || dl.account_id;
    if (!targetAccountId) {
      throw new FinanceDomainError(
        400,
        'VALIDATION_ERROR',
        'accountId is required to mark deadline as done',
      );
    }

    const acc = db
      .prepare(
        `SELECT id, name, type, currency, balance, balance_clp, exchange_rate,
                include_in_total, institution, notes, updated_at_ms
         FROM finance_accounts WHERE id = ?`,
      )
      .get(targetAccountId) as unknown as AccountRow | undefined;
    if (!acc) {
      throw new FinanceDomainError(404, 'NOT_FOUND', `Account not found: ${targetAccountId}`);
    }

    const accFxRate = resolveFxRate(db, acc.currency, undefined, acc.exchange_rate);
    const dlFallbackRate = getDeadlineFallbackFxRate(dl);
    const dlFxRate =
      dl.currency === acc.currency
        ? (explicitExchangeRate ?? dlFallbackRate ?? accFxRate)
        : resolveFxRate(db, dl.currency, explicitExchangeRate, dlFallbackRate);
    const amountClp =
      explicitExchangeRate !== undefined && dl.currency !== 'CLP'
        ? Math.round(Number(dl.amount) * dlFxRate)
        : Math.round(Number(dl.amount_clp));
    const deductInAccCurrency =
      dl.currency === acc.currency ? Number(dl.amount) : Number((amountClp / accFxRate).toFixed(4));

    const updateRes = db
      .prepare(
        `UPDATE finance_deadlines
         SET is_paid = 1, paid_at_ms = ?, transaction_id = ?, account_id = ?,
             amount_clp = ?, fx_rate_to_clp = COALESCE(?, fx_rate_to_clp)
         WHERE id = ? AND is_paid = 0`,
      )
      .run(nowMs, txId, acc.id, amountClp, dlFxRate, dl.id);

    if (updateRes.changes === 0) {
      throw new FinanceDomainError(409, 'ALREADY_PAID', 'Deadline is already paid');
    }

    const nextRaw = acc.balance - deductInAccCurrency;
    const nextBalance =
      acc.currency === 'CLP' ? Math.round(nextRaw) : Number(nextRaw.toFixed(4));
    const nextBalanceClp = Math.round(nextBalance * accFxRate);

    db.prepare(
      `UPDATE finance_accounts SET balance = ?, balance_clp = ?, updated_at_ms = ? WHERE id = ?`,
    ).run(nextBalance, nextBalanceClp, nowMs, acc.id);

    db.prepare(
      `INSERT INTO finance_transactions (
        id, account_id, target_account_id, type, amount, currency, amount_clp,
        fx_rate_to_clp, category, description, occurred_at_iso, source_ref, created_at_ms
      ) VALUES (?, ?, NULL, 'expense', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      txId,
      acc.id,
      Number(dl.amount),
      dl.currency,
      amountClp,
      dlFxRate,
      dl.category || 'Bills',
      `Deadline Paid: ${dl.title}`,
      todayIso,
      `deadline:${dl.id}`,
      nowMs,
    );

    db.exec('COMMIT');

    const fxRates = getFxRatesMap(db);
    const updatedDl = db
      .prepare(
        `SELECT id, title, amount, currency, amount_clp, fx_rate_to_clp, due_date_iso, account_id,
                category, is_paid, paid_at_ms, transaction_id, notes, created_at_ms
         FROM finance_deadlines WHERE id = ?`,
      )
      .get(dl.id) as unknown as DeadlineRow;
    const updatedTx = db
      .prepare(
        `SELECT id, account_id, target_account_id, type, amount, currency, amount_clp,
                fx_rate_to_clp, category, description, occurred_at_iso, source_ref, created_at_ms
         FROM finance_transactions WHERE id = ?`,
      )
      .get(txId) as unknown as TransactionRow;
    const updatedAcc = db
      .prepare(
        `SELECT id, name, type, currency, balance, balance_clp, exchange_rate,
                include_in_total, institution, notes, updated_at_ms
         FROM finance_accounts WHERE id = ?`,
      )
      .get(acc.id) as unknown as AccountRow;

    return {
      deadline: mapDeadlineRow(updatedDl),
      transaction: mapTransactionRow(updatedTx),
      account: mapAccountRow(updatedAcc, fxRates),
    };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

interface RecurringRow {
  id: string;
  title: string;
  type: string;
  amount: number;
  currency: string;
  amount_clp: number;
  account_id: string;
  category: string;
  interval_unit: string;
  interval_count: number;
  anchor_day: number | null;
  next_run_date_iso: string;
  last_run_date_iso: string | null;
  is_active: number;
  created_at_ms: number;
}

function resolveAnchorDay(anchorDayInput: number | undefined, fallbackDateIso: string): number {
  if (anchorDayInput !== undefined) {
    if (!Number.isInteger(anchorDayInput) || anchorDayInput < 1 || anchorDayInput > 31) {
      throw new FinanceDomainError(
        400,
        'VALIDATION_ERROR',
        'anchorDay must be an integer between 1 and 31',
      );
    }
    return anchorDayInput;
  }
  const parts = parseIsoDateParts(fallbackDateIso);
  if (!parts) {
    throw new FinanceDomainError(400, 'VALIDATION_ERROR', `Invalid ISO date: ${fallbackDateIso}`);
  }
  return parts.day;
}

function mapRecurringRow(row: RecurringRow): FinanceRecurringRule {
  const unit = row.interval_unit as FinanceRecurringRule['intervalUnit'];
  const count = Number(row.interval_count);
  const frequency = unit === 'weekly' && count === 2 ? 'biweekly' : unit;
  const anchorDay =
    row.anchor_day !== null && row.anchor_day !== undefined
      ? Number(row.anchor_day)
      : (parseIsoDateParts(row.next_run_date_iso)?.day ?? undefined);
  return {
    id: row.id,
    title: row.title,
    type: row.type as 'income' | 'expense',
    amount: Number(row.amount),
    currency: row.currency,
    amountClp: Math.round(Number(row.amount_clp)),
    accountId: row.account_id,
    category: row.category,
    intervalUnit: unit,
    intervalCount: count,
    anchorDay,
    nextRunDateIso: row.next_run_date_iso,
    isActive: Boolean(row.is_active),
    createdAtMs: Number(row.created_at_ms),
    frequency,
    nextDueDateIso: row.next_run_date_iso,
    lastRunDateIso: row.last_run_date_iso,
  };
}

function normalizeRecurrenceSchedule(
  frequency?: string,
  intervalUnit?: string,
  intervalCount?: number,
): { intervalUnit: FinanceRecurringRule['intervalUnit']; intervalCount: number } {
  let unit = intervalUnit;
  let count = intervalCount ?? 1;

  if (frequency) {
    const f = frequency.trim().toLowerCase();
    if (f === 'biweekly') {
      unit = 'weekly';
      count = 2;
    } else if (f === 'daily' || f === 'weekly' || f === 'monthly' || f === 'yearly') {
      unit = f;
    } else if (f === 'custom') {
      unit = unit ?? 'daily';
    } else {
      throw new FinanceDomainError(400, 'VALIDATION_ERROR', `Invalid recurring frequency: ${frequency}`);
    }
  }

  const finalUnit = (unit ?? 'monthly').trim().toLowerCase();
  if (
    finalUnit !== 'daily' &&
    finalUnit !== 'weekly' &&
    finalUnit !== 'monthly' &&
    finalUnit !== 'yearly'
  ) {
    throw new FinanceDomainError(400, 'VALIDATION_ERROR', `Invalid intervalUnit: ${finalUnit}`);
  }
  if (!Number.isFinite(count) || count < 1) {
    throw new FinanceDomainError(400, 'VALIDATION_ERROR', 'intervalCount must be >= 1');
  }
  return {
    intervalUnit: finalUnit,
    intervalCount: Math.trunc(count),
  };
}

export function listRecurringRules(db: DatabaseSync): FinanceRecurringRule[] {
  const rows = db
    .prepare(
      `SELECT id, title, type, amount, currency, amount_clp, account_id, category,
              interval_unit, interval_count, anchor_day, next_run_date_iso, last_run_date_iso,
              is_active, created_at_ms
       FROM finance_recurring_rules
       ORDER BY is_active DESC, next_run_date_iso ASC, created_at_ms ASC`,
    )
    .all() as unknown as RecurringRow[];
  return rows.map(mapRecurringRow);
}

export function createRecurringRule(
  db: DatabaseSync,
  input: CreateFinanceRecurringRuleInput,
): FinanceRecurringRule {
  const title = input.title?.trim();
  if (!title) {
    throw new FinanceDomainError(400, 'VALIDATION_ERROR', 'Recurring rule title is required');
  }
  if (input.type !== 'income' && input.type !== 'expense') {
    throw new FinanceDomainError(400, 'VALIDATION_ERROR', 'Recurring rule type must be income or expense');
  }
  const accountId = input.accountId?.trim();
  if (!accountId) {
    throw new FinanceDomainError(400, 'VALIDATION_ERROR', 'accountId is required');
  }
  const acc = db
    .prepare(`SELECT id, currency, exchange_rate FROM finance_accounts WHERE id = ?`)
    .get(accountId) as { id: string; currency: string; exchange_rate: number | null } | undefined;
  if (!acc) {
    throw new FinanceDomainError(404, 'NOT_FOUND', `Account not found: ${accountId}`);
  }

  const currency = input.currency ? normalizeCurrency(input.currency) : acc.currency;
  const fxRate = resolveFxRate(
    db,
    currency,
    undefined,
    currency === acc.currency ? acc.exchange_rate : null,
  );

  let amount: number;
  let amountClp: number;
  if (input.amount !== undefined) {
    amount = assertPositiveFinite(input.amount, 'amount');
    amountClp =
      input.amountClp !== undefined
        ? Math.round(assertPositiveFinite(input.amountClp, 'amountClp'))
        : Math.round(amount * fxRate);
  } else if (input.amountClp !== undefined) {
    amountClp = Math.round(assertPositiveFinite(input.amountClp, 'amountClp'));
    amount = currency === 'CLP' ? amountClp : Number((amountClp / fxRate).toFixed(4));
  } else {
    throw new FinanceDomainError(400, 'VALIDATION_ERROR', 'amount or amountClp is required');
  }

  const { intervalUnit, intervalCount } = normalizeRecurrenceSchedule(
    input.frequency,
    input.intervalUnit,
    input.intervalCount,
  );
  const nextRunDateIso = normalizeIsoDateInput(
    input.nextRunDateIso ?? input.nextDueDateIso,
    todayIsoUtc(),
  );
  const anchorDay = resolveAnchorDay(input.anchorDay, nextRunDateIso);
  const category = (input.category ?? 'General').trim() || 'General';
  const isActive = input.isActive !== false ? 1 : 0;
  const id = crypto.randomUUID();
  const nowMs = Date.now();

  db.prepare(
    `INSERT INTO finance_recurring_rules (
      id, title, type, amount, currency, amount_clp, account_id, category,
      interval_unit, interval_count, anchor_day, next_run_date_iso, last_run_date_iso, is_active, created_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
  ).run(
    id,
    title,
    input.type,
    currency === 'CLP' ? Math.round(amount) : amount,
    currency,
    amountClp,
    accountId,
    category,
    intervalUnit,
    intervalCount,
    anchorDay,
    nextRunDateIso,
    isActive,
    nowMs,
  );

  const row = db
    .prepare(
      `SELECT id, title, type, amount, currency, amount_clp, account_id, category,
              interval_unit, interval_count, anchor_day, next_run_date_iso, last_run_date_iso,
              is_active, created_at_ms
       FROM finance_recurring_rules WHERE id = ?`,
    )
    .get(id) as unknown as RecurringRow;
  return mapRecurringRow(row);
}

export function updateRecurringRule(
  db: DatabaseSync,
  id: string,
  input: UpdateFinanceRecurringRuleInput,
): FinanceRecurringRule {
  const existing = db
    .prepare(
      `SELECT id, title, type, amount, currency, amount_clp, account_id, category,
              interval_unit, interval_count, anchor_day, next_run_date_iso, last_run_date_iso,
              is_active, created_at_ms
       FROM finance_recurring_rules WHERE id = ?`,
    )
    .get(id) as unknown as RecurringRow | undefined;
  if (!existing) {
    throw new FinanceDomainError(404, 'NOT_FOUND', `Recurring rule not found: ${id}`);
  }

  const title = input.title !== undefined ? input.title.trim() : existing.title;
  if (!title) {
    throw new FinanceDomainError(400, 'VALIDATION_ERROR', 'Title cannot be empty');
  }
  const type = input.type ?? (existing.type as 'income' | 'expense');
  const accountId = input.accountId !== undefined ? input.accountId.trim() : existing.account_id;
  const acc = db
    .prepare(`SELECT id, currency, exchange_rate FROM finance_accounts WHERE id = ?`)
    .get(accountId) as { id: string; currency: string; exchange_rate: number | null } | undefined;
  if (!acc) {
    throw new FinanceDomainError(404, 'NOT_FOUND', `Account not found: ${accountId}`);
  }

  const currency = input.currency !== undefined ? normalizeCurrency(input.currency) : existing.currency;
  const fxRate = resolveFxRate(db, currency, undefined, currency === acc.currency ? acc.exchange_rate : null);

  let amount = Number(existing.amount);
  let amountClp = Math.round(Number(existing.amount_clp));
  if (input.amount !== undefined) {
    amount = assertPositiveFinite(input.amount, 'amount');
    amountClp =
      input.amountClp !== undefined
        ? Math.round(assertPositiveFinite(input.amountClp, 'amountClp'))
        : Math.round(amount * fxRate);
  } else if (input.amountClp !== undefined) {
    amountClp = Math.round(assertPositiveFinite(input.amountClp, 'amountClp'));
    amount = currency === 'CLP' ? amountClp : Number((amountClp / fxRate).toFixed(4));
  }

  const { intervalUnit, intervalCount } =
    input.frequency !== undefined || input.intervalUnit !== undefined || input.intervalCount !== undefined
      ? normalizeRecurrenceSchedule(
          input.frequency,
          input.intervalUnit ?? existing.interval_unit,
          input.intervalCount ?? existing.interval_count,
        )
      : {
          intervalUnit: existing.interval_unit as FinanceRecurringRule['intervalUnit'],
          intervalCount: existing.interval_count,
        };

  const nextRunDateIso =
    input.nextRunDateIso !== undefined || input.nextDueDateIso !== undefined
      ? normalizeIsoDateInput(input.nextRunDateIso ?? input.nextDueDateIso, existing.next_run_date_iso)
      : existing.next_run_date_iso;
  const anchorDay =
    input.anchorDay !== undefined
      ? resolveAnchorDay(input.anchorDay, nextRunDateIso)
      : input.nextRunDateIso !== undefined || input.nextDueDateIso !== undefined
        ? parseIsoDateParts(nextRunDateIso)!.day
        : (existing.anchor_day ?? parseIsoDateParts(nextRunDateIso)!.day);
  const category = input.category !== undefined ? input.category.trim() || 'General' : existing.category;
  const isActive =
    input.isActive !== undefined ? (input.isActive ? 1 : 0) : existing.is_active;

  db.prepare(
    `UPDATE finance_recurring_rules
     SET title = ?, type = ?, amount = ?, currency = ?, amount_clp = ?, account_id = ?,
         category = ?, interval_unit = ?, interval_count = ?, anchor_day = ?,
         next_run_date_iso = ?, is_active = ?
     WHERE id = ?`,
  ).run(
    title,
    type,
    amount,
    currency,
    amountClp,
    accountId,
    category,
    intervalUnit,
    intervalCount,
    anchorDay,
    nextRunDateIso,
    isActive,
    id,
  );

  const row = db
    .prepare(
      `SELECT id, title, type, amount, currency, amount_clp, account_id, category,
              interval_unit, interval_count, anchor_day, next_run_date_iso, last_run_date_iso,
              is_active, created_at_ms
       FROM finance_recurring_rules WHERE id = ?`,
    )
    .get(id) as unknown as RecurringRow;
  return mapRecurringRow(row);
}

export function deleteRecurringRule(db: DatabaseSync, id: string): void {
  const res = db.prepare(`DELETE FROM finance_recurring_rules WHERE id = ?`).run(id);
  if (res.changes === 0) {
    throw new FinanceDomainError(404, 'NOT_FOUND', `Recurring rule not found: ${id}`);
  }
}

function executeRecurringRuleInTx(
  db: DatabaseSync,
  id: string,
  opts?: { requireDueOnOrBeforeIso?: string; nowMs?: number },
): { ruleId: string; transactionId: string; accountId: string } | null {
  const nowMs = opts?.nowMs ?? Date.now();
  const todayIso = todayIsoUtc(nowMs);
  const txId = crypto.randomUUID();

  const rule = db
    .prepare(
      `SELECT id, title, type, amount, currency, amount_clp, account_id, category,
              interval_unit, interval_count, anchor_day, next_run_date_iso, last_run_date_iso,
              is_active, created_at_ms
       FROM finance_recurring_rules WHERE id = ?`,
    )
    .get(id) as unknown as RecurringRow | undefined;
  if (!rule) {
    throw new FinanceDomainError(404, 'NOT_FOUND', `Recurring rule not found: ${id}`);
  }

  if (
    opts?.requireDueOnOrBeforeIso &&
    (rule.is_active !== 1 || rule.next_run_date_iso > opts.requireDueOnOrBeforeIso)
  ) {
    return null;
  }

  const acc = db
    .prepare(
      `SELECT id, name, type, currency, balance, balance_clp, exchange_rate,
              include_in_total, institution, notes, updated_at_ms
       FROM finance_accounts WHERE id = ?`,
    )
    .get(rule.account_id) as unknown as AccountRow | undefined;
  if (!acc) {
    throw new FinanceDomainError(404, 'NOT_FOUND', `Account not found: ${rule.account_id}`);
  }

  const accFxRate = resolveFxRate(db, acc.currency, undefined, acc.exchange_rate);
  const ruleFxRate =
    rule.currency === acc.currency ? accFxRate : resolveFxRate(db, rule.currency);
  const amountClp = Math.round(Number(rule.amount_clp));
  const deltaInAcc =
    rule.currency === acc.currency ? Number(rule.amount) : Number((amountClp / accFxRate).toFixed(4));

  const nextRaw = rule.type === 'income' ? acc.balance + deltaInAcc : acc.balance - deltaInAcc;
  const nextBal = acc.currency === 'CLP' ? Math.round(nextRaw) : Number(nextRaw.toFixed(4));

  db.prepare(
    `UPDATE finance_accounts SET balance = ?, balance_clp = ?, updated_at_ms = ? WHERE id = ?`,
  ).run(nextBal, Math.round(nextBal * accFxRate), nowMs, acc.id);

  db.prepare(
    `INSERT INTO finance_transactions (
      id, account_id, target_account_id, type, amount, currency, amount_clp,
      fx_rate_to_clp, category, description, occurred_at_iso, source_ref, created_at_ms
    ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    txId,
    acc.id,
    rule.type,
    Number(rule.amount),
    rule.currency,
    amountClp,
    ruleFxRate,
    rule.category || 'General',
    `Recurring: ${rule.title}`,
    todayIso,
    `recurring:${rule.id}:${todayIso}`,
    nowMs,
  );

  const anchorDay = rule.anchor_day ?? parseIsoDateParts(rule.next_run_date_iso)?.day;
  const nextRunDateIso = advanceRecurringDateIso(
    rule.next_run_date_iso,
    rule.interval_unit as FinanceRecurringRule['intervalUnit'],
    rule.interval_count,
    anchorDay,
  );

  db.prepare(
    `UPDATE finance_recurring_rules
     SET next_run_date_iso = ?, last_run_date_iso = ?, anchor_day = COALESCE(anchor_day, ?)
     WHERE id = ?`,
  ).run(nextRunDateIso, todayIso, anchorDay ?? null, rule.id);

  return { ruleId: rule.id, transactionId: txId, accountId: acc.id };
}

export function runRecurringRuleNow(
  db: DatabaseSync,
  id: string,
): { rule: FinanceRecurringRule; transaction: FinanceTransaction; account: FinanceAccount } {
  const nowMs = Date.now();
  let executed: { ruleId: string; transactionId: string; accountId: string } | null = null;

  db.exec('BEGIN IMMEDIATE');
  try {
    executed = executeRecurringRuleInTx(db, id, { nowMs });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  if (!executed) {
    throw new FinanceDomainError(404, 'NOT_FOUND', `Recurring rule not found: ${id}`);
  }

  const fxRates = getFxRatesMap(db);
  const updatedRule = db
    .prepare(
      `SELECT id, title, type, amount, currency, amount_clp, account_id, category,
              interval_unit, interval_count, anchor_day, next_run_date_iso, last_run_date_iso,
              is_active, created_at_ms
       FROM finance_recurring_rules WHERE id = ?`,
    )
    .get(executed.ruleId) as unknown as RecurringRow;
  const updatedTx = db
    .prepare(
      `SELECT id, account_id, target_account_id, type, amount, currency, amount_clp,
              fx_rate_to_clp, category, description, occurred_at_iso, source_ref, created_at_ms
       FROM finance_transactions WHERE id = ?`,
    )
    .get(executed.transactionId) as unknown as TransactionRow;
  const updatedAcc = db
    .prepare(
      `SELECT id, name, type, currency, balance, balance_clp, exchange_rate,
              include_in_total, institution, notes, updated_at_ms
       FROM finance_accounts WHERE id = ?`,
    )
    .get(executed.accountId) as unknown as AccountRow;

  return {
    rule: mapRecurringRow(updatedRule),
    transaction: mapTransactionRow(updatedTx),
    account: mapAccountRow(updatedAcc, fxRates),
  };
}

export function processDueRecurringRules(db: DatabaseSync): {
  processedCount: number;
  transactions: FinanceTransaction[];
} {
  const nowMs = Date.now();
  const todayIso = todayIsoUtc(nowMs);
  const createdTxIds: string[] = [];

  db.exec('BEGIN IMMEDIATE');
  try {
    const dueRows = db
      .prepare(
        `SELECT id FROM finance_recurring_rules
         WHERE is_active = 1 AND next_run_date_iso <= ?
         ORDER BY next_run_date_iso ASC, created_at_ms ASC`,
      )
      .all(todayIso) as Array<{ id: string }>;

    for (const row of dueRows) {
      const res = executeRecurringRuleInTx(db, row.id, {
        requireDueOnOrBeforeIso: todayIso,
        nowMs,
      });
      if (res) {
        createdTxIds.push(res.transactionId);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const selectTx = db.prepare(
    `SELECT id, account_id, target_account_id, type, amount, currency, amount_clp,
            fx_rate_to_clp, category, description, occurred_at_iso, source_ref, created_at_ms
     FROM finance_transactions WHERE id = ?`,
  );
  const transactions: FinanceTransaction[] = [];
  for (const txId of createdTxIds) {
    const txRow = selectTx.get(txId) as unknown as TransactionRow | undefined;
    if (txRow) {
      transactions.push(mapTransactionRow(txRow));
    }
  }
  return { processedCount: transactions.length, transactions };
}

interface BudgetRow {
  id: string;
  category: string;
  month_iso: string;
  limit_clp: number;
  alert_threshold_pct: number;
  notes: string | null;
  created_at_ms: number;
}

function hydrateBudget(db: DatabaseSync, row: BudgetRow): FinanceBudget {
  const spentRow = db
    .prepare(
      `SELECT COALESCE(SUM(amount_clp), 0) AS total_spent
       FROM finance_transactions
       WHERE type = 'expense'
         AND LOWER(category) = LOWER(?)
         AND substr(occurred_at_iso, 1, 7) = ?`,
    )
    .get(row.category, row.month_iso) as { total_spent: number };

  const limitClp = Math.round(Number(row.limit_clp));
  const spentClp = Math.round(Number(spentRow.total_spent));
  const remainingClp = limitClp - spentClp;
  const percentUsed = limitClp > 0 ? Math.round((spentClp / limitClp) * 100) : 0;
  const alertThresholdPct = Number(row.alert_threshold_pct) || 80;

  return {
    id: row.id,
    category: row.category,
    monthIso: row.month_iso,
    month: row.month_iso,
    limitClp,
    spentClp,
    remainingClp,
    percentUsed,
    alertThresholdPct,
    isOverBudget: spentClp > limitClp,
    isAlertTriggered: percentUsed >= alertThresholdPct,
    notes: row.notes,
  };
}

export function listBudgets(db: DatabaseSync, monthIso?: string): FinanceBudget[] {
  const clauses: string[] = [];
  const params: string[] = [];
  if (monthIso?.trim()) {
    clauses.push(`month_iso = ?`);
    params.push(monthIso.trim());
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `SELECT id, category, month_iso, limit_clp, alert_threshold_pct, notes, created_at_ms
       FROM finance_budgets
       ${where}
       ORDER BY month_iso DESC, category ASC`,
    )
    .all(...params) as unknown as BudgetRow[];
  return rows.map((r) => hydrateBudget(db, r));
}

function resolveBudgetMonthIso(
  monthIsoInput: string | undefined,
  monthInput: string | undefined,
  periodInput: string | undefined,
  fallbackMonthIso: string,
): string {
  const trimmedPeriod = periodInput?.trim();
  let periodAsMonth: string | undefined;
  if (trimmedPeriod) {
    if (ISO_MONTH_RE.test(trimmedPeriod)) {
      periodAsMonth = trimmedPeriod;
    } else if (trimmedPeriod.toLowerCase() !== 'monthly') {
      throw new FinanceDomainError(
        400,
        'VALIDATION_ERROR',
        `Invalid budget period (expected YYYY-MM or 'monthly'): ${trimmedPeriod}`,
      );
    }
  }
  const rawMonth = monthIsoInput ?? monthInput ?? periodAsMonth;
  const monthIso = rawMonth?.trim() ? rawMonth.trim() : fallbackMonthIso;
  if (!ISO_MONTH_RE.test(monthIso)) {
    throw new FinanceDomainError(
      400,
      'VALIDATION_ERROR',
      `Invalid month format (expected YYYY-MM): ${monthIso}`,
    );
  }
  return monthIso;
}

export function createBudget(db: DatabaseSync, input: CreateFinanceBudgetInput): FinanceBudget {
  const category = input.category?.trim();
  if (!category) {
    throw new FinanceDomainError(400, 'VALIDATION_ERROR', 'Budget category is required');
  }
  const monthIso = resolveBudgetMonthIso(
    input.monthIso,
    input.month,
    input.period,
    currentMonthIsoUtc(),
  );
  const limitClp = Math.round(assertPositiveFinite(input.limitClp, 'limitClp'));
  const alertThresholdPct =
    input.alertThresholdPct !== undefined
      ? Math.max(1, Math.min(100, Math.round(assertPositiveFinite(input.alertThresholdPct, 'alertThresholdPct'))))
      : 80;

  let id = '';
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db
      .prepare(`SELECT id FROM finance_budgets WHERE LOWER(category) = LOWER(?) AND month_iso = ?`)
      .get(category, monthIso) as { id: string } | undefined;

    if (existing) {
      id = existing.id;
      db.prepare(
        `UPDATE finance_budgets
         SET category = ?, limit_clp = ?, alert_threshold_pct = ?, notes = COALESCE(?, notes)
         WHERE id = ?`,
      ).run(category, limitClp, alertThresholdPct, input.notes ?? null, id);
    } else {
      id = crypto.randomUUID();
      db.prepare(
        `INSERT INTO finance_budgets (
          id, category, month_iso, limit_clp, alert_threshold_pct, notes, created_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, category, monthIso, limitClp, alertThresholdPct, input.notes ?? null, Date.now());
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const row = db
    .prepare(
      `SELECT id, category, month_iso, limit_clp, alert_threshold_pct, notes, created_at_ms
       FROM finance_budgets WHERE id = ?`,
    )
    .get(id) as unknown as BudgetRow;
  return hydrateBudget(db, row);
}

export function updateBudget(
  db: DatabaseSync,
  id: string,
  input: UpdateFinanceBudgetInput,
): FinanceBudget {
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db
      .prepare(
        `SELECT id, category, month_iso, limit_clp, alert_threshold_pct, notes, created_at_ms
         FROM finance_budgets WHERE id = ?`,
      )
      .get(id) as unknown as BudgetRow | undefined;
    if (!existing) {
      throw new FinanceDomainError(404, 'NOT_FOUND', `Budget not found: ${id}`);
    }

    const category = input.category !== undefined ? input.category.trim() : existing.category;
    if (!category) {
      throw new FinanceDomainError(400, 'VALIDATION_ERROR', 'Budget category cannot be empty');
    }
    const monthIso = resolveBudgetMonthIso(
      input.monthIso,
      input.month,
      input.period,
      existing.month_iso,
    );
    const limitClp =
      input.limitClp !== undefined
        ? Math.round(assertPositiveFinite(input.limitClp, 'limitClp'))
        : existing.limit_clp;
    const alertThresholdPct =
      input.alertThresholdPct !== undefined
        ? Math.max(1, Math.min(100, Math.round(assertPositiveFinite(input.alertThresholdPct, 'alertThresholdPct'))))
        : existing.alert_threshold_pct;
    const notes = input.notes !== undefined ? input.notes : existing.notes;

    const conflict = db
      .prepare(
        `SELECT id FROM finance_budgets
         WHERE LOWER(category) = LOWER(?) AND month_iso = ? AND id <> ?`,
      )
      .get(category, monthIso, id) as { id: string } | undefined;
    if (conflict) {
      throw new FinanceDomainError(
        409,
        'CONFLICT',
        `Budget already exists for ${category} in ${monthIso}`,
      );
    }

    db.prepare(
      `UPDATE finance_budgets
       SET category = ?, month_iso = ?, limit_clp = ?, alert_threshold_pct = ?, notes = ?
       WHERE id = ?`,
    ).run(category, monthIso, limitClp, alertThresholdPct, notes, id);

    db.exec('COMMIT');

    const updated = db
      .prepare(
        `SELECT id, category, month_iso, limit_clp, alert_threshold_pct, notes, created_at_ms
         FROM finance_budgets WHERE id = ?`,
      )
      .get(id) as unknown as BudgetRow;
    return hydrateBudget(db, updated);
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function deleteBudget(db: DatabaseSync, id: string): void {
  const res = db.prepare(`DELETE FROM finance_budgets WHERE id = ?`).run(id);
  if (res.changes === 0) {
    throw new FinanceDomainError(404, 'NOT_FOUND', `Budget not found: ${id}`);
  }
}

export function getDashboardSummary(db: DatabaseSync): FinanceDashboardSummary {
  const { totalAvailableClp, accounts, fxRatesToClp } = listAccounts(db);
  const upcomingDeadlines = listDeadlines(db, { isPaid: false });
  return {
    totalAvailableClp,
    accounts,
    upcomingDeadlines,
    fxRatesToClp,
  };
}

export function getForecast(db: DatabaseSync, daysRaw?: number): FinanceForecastResponse {
  const days = daysRaw ?? 30;
  if (!Number.isFinite(days) || days < 1 || days > 365) {
    throw new FinanceDomainError(
      400,
      'VALIDATION_ERROR',
      'Forecast days must be between 1 and 365',
    );
  }
  const { totalAvailableClp, accounts } = listAccounts(db);
  const includedAccountIds = new Set(
    accounts.filter((a) => a.includeInTotal).map((a) => a.id),
  );
  const recurringRules = listRecurringRules(db);
  const unpaidDeadlines = listDeadlines(db, { isPaid: false });

  return computeFinanceForecast({
    startingBalanceClp: totalAvailableClp,
    days,
    recurringRules,
    unpaidDeadlines,
    includedAccountIds,
  });
}
