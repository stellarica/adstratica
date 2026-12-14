import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import type { FinanceDeadline, FinanceRecurringRule } from '@adstratica/shared';
import {
  addDaysIso,
  advanceRecurringDateIso,
  computeFinanceForecast,
} from '../../../apps/server/dist/modules/finance/forecast.js';
import { initFinanceSchema } from '../../../apps/server/dist/modules/finance/schema.js';

test('advanceRecurringDateIso handles UTC month-end clamping and leap years', () => {
  assert.equal(addDaysIso('2026-01-30', 3), '2026-02-02');
  assert.equal(advanceRecurringDateIso('2026-01-31', 'monthly', 1), '2026-02-28');
  assert.equal(advanceRecurringDateIso('2024-01-31', 'monthly', 1), '2024-02-29');
  assert.equal(advanceRecurringDateIso('2026-02-28', 'monthly', 1, 31), '2026-03-31');
  assert.equal(advanceRecurringDateIso('2024-02-29', 'yearly', 1), '2025-02-28');
  assert.equal(advanceRecurringDateIso('2026-11-01', 'weekly', 2), '2026-11-15');
});

test('computeFinanceForecast projects recurring inflows/outflows and unpaid deadlines deterministically', () => {
  const recurringRules: FinanceRecurringRule[] = [
    {
      id: 'r1',
      title: 'Salary',
      type: 'income',
      amount: 100000,
      currency: 'CLP',
      amountClp: 100000,
      accountId: 'acc1',
      category: 'Income',
      intervalUnit: 'weekly',
      intervalCount: 2,
      nextRunDateIso: '2026-11-10',
      isActive: true,
      createdAtMs: 1,
    },
    {
      id: 'r2',
      title: 'Inactive Sub',
      type: 'expense',
      amount: 50000,
      currency: 'CLP',
      amountClp: 50000,
      accountId: 'acc1',
      category: 'Subs',
      intervalUnit: 'daily',
      intervalCount: 1,
      nextRunDateIso: '2026-11-10',
      isActive: false,
      createdAtMs: 1,
    },
    {
      id: 'r3',
      title: 'Excluded Account Expense',
      type: 'expense',
      amount: 20000,
      currency: 'CLP',
      amountClp: 20000,
      accountId: 'acc_excluded',
      category: 'Other',
      intervalUnit: 'daily',
      intervalCount: 1,
      nextRunDateIso: '2026-11-10',
      isActive: true,
      createdAtMs: 1,
    },
  ];

  const unpaidDeadlines: FinanceDeadline[] = [
    {
      id: 'd1',
      title: 'Internet',
      amount: 30000,
      currency: 'CLP',
      amountClp: 30000,
      dueDateIso: '2026-11-12',
      accountId: 'acc1',
      category: 'Bills',
      isPaid: false,
      paidAtMs: null,
      transactionId: null,
      notes: null,
      createdAtMs: 1,
    },
    {
      id: 'd2',
      title: 'Already Paid',
      amount: 99000,
      currency: 'CLP',
      amountClp: 99000,
      dueDateIso: '2026-11-12',
      accountId: 'acc1',
      category: 'Bills',
      isPaid: true,
      paidAtMs: 100,
      transactionId: 'tx1',
      notes: null,
      createdAtMs: 1,
    },
  ];

  const res = computeFinanceForecast({
    startingBalanceClp: 50000,
    startDateIso: '2026-11-10',
    days: 20,
    recurringRules,
    unpaidDeadlines,
    includedAccountIds: new Set(['acc1']),
  });

  assert.equal(res.startingBalanceClp, 50000);
  assert.equal(res.points.length, 21);

  // Day 0 (2026-11-10): +100,000 => 150,000
  assert.equal(res.points[0].projectedTotalClp, 150000);
  assert.equal(res.points[0].projectedBalanceClp, 150000);
  assert.equal(res.points[0].deltaClp, 100000);

  // Day 2 (2026-11-12): -30,000 deadline => 120,000 (paid d2 ignored)
  assert.equal(res.points[2].dateIso, '2026-11-12');
  assert.equal(res.points[2].projectedTotalClp, 120000);

  // Day 14 (2026-11-24): biweekly salary +100,000 => 220,000
  assert.equal(res.points[14].dateIso, '2026-11-24');
  assert.equal(res.points[14].projectedTotalClp, 220000);

  assert.equal(res.points[20].projectedTotalClp, 220000);
});

test('computeFinanceForecast uses rule.anchorDay across clamped month-end dates', () => {
  const res = computeFinanceForecast({
    startingBalanceClp: 100000,
    startDateIso: '2026-02-28',
    days: 35,
    recurringRules: [
      {
        id: 'r-anchor',
        title: 'Month-End Rent',
        type: 'expense',
        amount: 50000,
        currency: 'CLP',
        amountClp: 50000,
        accountId: 'acc1',
        category: 'Housing',
        intervalUnit: 'monthly',
        intervalCount: 1,
        anchorDay: 31,
        nextRunDateIso: '2026-02-28',
        isActive: true,
        createdAtMs: 1,
      },
    ],
    unpaidDeadlines: [],
  });

  // 2026-02-28 (day 0): -50,000 => 50,000
  assert.equal(res.points[0].dateIso, '2026-02-28');
  assert.equal(res.points[0].projectedTotalClp, 50000);

  // 2026-03-28 (day 28) should NOT trigger
  const mar28 = res.points.find((p) => p.dateIso === '2026-03-28');
  assert.equal(mar28?.deltaClp, 0);

  // 2026-03-31 (day 31) MUST trigger via anchorDay = 31 => 0
  const mar31 = res.points.find((p) => p.dateIso === '2026-03-31');
  assert.equal(mar31?.deltaClp, -50000);
  assert.equal(mar31?.projectedTotalClp, 0);
});

test('initFinanceSchema migrates legacy finance_recurring_rules without anchor_day and backfills from next_run_date_iso', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE finance_accounts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT NOT NULL DEFAULT 'checking',
        currency TEXT NOT NULL DEFAULT 'CLP',
        balance REAL NOT NULL DEFAULT 0,
        balance_clp INTEGER NOT NULL DEFAULT 0,
        exchange_rate REAL,
        include_in_total INTEGER NOT NULL DEFAULT 1,
        institution TEXT,
        notes TEXT,
        updated_at_ms INTEGER NOT NULL
      );
      CREATE TABLE finance_recurring_rules (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        type TEXT NOT NULL,
        amount REAL NOT NULL,
        currency TEXT NOT NULL DEFAULT 'CLP',
        amount_clp INTEGER NOT NULL,
        account_id TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'General',
        interval_unit TEXT NOT NULL,
        interval_count INTEGER NOT NULL DEFAULT 1,
        next_run_date_iso TEXT NOT NULL,
        last_run_date_iso TEXT,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at_ms INTEGER NOT NULL
      );
      INSERT INTO finance_accounts (id, name, updated_at_ms) VALUES ('acc1', 'Main', 1);
      INSERT INTO finance_recurring_rules (
        id, title, type, amount, currency, amount_clp, account_id, category,
        interval_unit, interval_count, next_run_date_iso, last_run_date_iso, is_active, created_at_ms
      ) VALUES (
        'rec-legacy', 'Legacy Bill', 'expense', 10000, 'CLP', 10000, 'acc1', 'Bills',
        'monthly', 1, '2026-01-31', NULL, 1, 1
      );
    `);

    initFinanceSchema(db);

    const cols = db.prepare(`PRAGMA table_info(finance_recurring_rules)`).all() as Array<{ name: string }>;
    assert.ok(cols.some((c) => c.name === 'anchor_day'));

    const row = db
      .prepare(`SELECT anchor_day FROM finance_recurring_rules WHERE id = 'rec-legacy'`)
      .get() as { anchor_day: number };
    assert.equal(row.anchor_day, 31);
  } finally {
    db.close();
  }
});

test('computeFinanceForecast projects daily, weekly, monthly, and yearly rules > 2500 days overdue', () => {
  const res = computeFinanceForecast({
    startingBalanceClp: 100000,
    startDateIso: '2026-12-01',
    days: 5,
    recurringRules: [
      {
        id: 'daily-overdue',
        title: 'Daily Coffee',
        type: 'expense',
        amount: 2000,
        currency: 'CLP',
        amountClp: 2000,
        accountId: 'acc1',
        category: 'Food',
        intervalUnit: 'daily',
        intervalCount: 1,
        nextRunDateIso: '2018-01-01',
        isActive: true,
        createdAtMs: 1,
      },
      {
        id: 'weekly-overdue',
        title: 'Weekly Allowance',
        type: 'income',
        amount: 10000,
        currency: 'CLP',
        amountClp: 10000,
        accountId: 'acc1',
        category: 'Income',
        intervalUnit: 'weekly',
        intervalCount: 1,
        nextRunDateIso: '2018-12-04', // Tuesday; 2026-12-01 is Tuesday
        isActive: true,
        createdAtMs: 1,
      },
      {
        id: 'monthly-overdue-anchor',
        title: 'Ancient Monthly Anchor',
        type: 'expense',
        amount: 5000,
        currency: 'CLP',
        amountClp: 5000,
        accountId: 'acc1',
        category: 'Bills',
        intervalUnit: 'monthly',
        intervalCount: 1,
        anchorDay: 31,
        nextRunDateIso: '1920-01-31',
        isActive: true,
        createdAtMs: 1,
      },
      {
        id: 'yearly-overdue',
        title: 'Decade-Old Yearly',
        type: 'income',
        amount: 50000,
        currency: 'CLP',
        amountClp: 50000,
        accountId: 'acc1',
        category: 'Bonus',
        intervalUnit: 'yearly',
        intervalCount: 1,
        nextRunDateIso: '1920-12-03',
        isActive: true,
        createdAtMs: 1,
      },
    ],
    unpaidDeadlines: [],
  });

  // 2026-12-01 (day 0): -2000 (daily) + 10000 (weekly) = +8000 => 108,000
  assert.equal(res.points[0].dateIso, '2026-12-01');
  assert.equal(res.points[0].deltaClp, 8000);
  assert.equal(res.points[0].projectedTotalClp, 108000);

  // 2026-12-02 (day 1): -2000 (daily) => 106,000
  assert.equal(res.points[1].deltaClp, -2000);
  assert.equal(res.points[1].projectedTotalClp, 106000);

  // 2026-12-03 (day 2): -2000 (daily) + 50000 (yearly) = +48,000 => 154,000
  assert.equal(res.points[2].deltaClp, 48000);
  assert.equal(res.points[2].projectedTotalClp, 154000);

  // 2026-12-06 (day 5): 3 more daily expenses (-6000) => 148,000
  assert.equal(res.points[5].dateIso, '2026-12-06');
  assert.equal(res.points[5].projectedTotalClp, 148000);
});

test('initFinanceSchema migrates legacy finance_deadlines without fx_rate_to_clp', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE finance_deadlines (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        amount REAL NOT NULL,
        currency TEXT NOT NULL DEFAULT 'CLP',
        amount_clp INTEGER NOT NULL,
        due_date_iso TEXT NOT NULL,
        account_id TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT 'Bills',
        is_paid INTEGER NOT NULL DEFAULT 0,
        paid_at_ms INTEGER,
        transaction_id TEXT,
        notes TEXT,
        created_at_ms INTEGER NOT NULL
      );
      INSERT INTO finance_deadlines (
        id, title, amount, currency, amount_clp, due_date_iso, created_at_ms
      ) VALUES (
        'dl-legacy', 'Legacy BRL', 100, 'BRL', 18000, '2026-12-20', 1
      );
    `);

    initFinanceSchema(db);

    const cols = db.prepare(`PRAGMA table_info(finance_deadlines)`).all() as Array<{ name: string }>;
    assert.ok(cols.some((c) => c.name === 'fx_rate_to_clp'));

    const row = db
      .prepare(`SELECT fx_rate_to_clp FROM finance_deadlines WHERE id = 'dl-legacy'`)
      .get() as { fx_rate_to_clp: number };
    assert.equal(row.fx_rate_to_clp, 180);
  } finally {
    db.close();
  }
});
