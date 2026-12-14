import type { DatabaseSync } from 'node:sqlite';

export function initFinanceSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS finance_fx_rates (
      currency TEXT PRIMARY KEY,
      rate_to_clp REAL NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    INSERT OR IGNORE INTO finance_fx_rates (currency, rate_to_clp, updated_at_ms) VALUES
      ('CLP', 1, 0),
      ('USD', 950, 0),
      ('EUR', 1020, 0);

    CREATE TABLE IF NOT EXISTS finance_accounts (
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

    CREATE TABLE IF NOT EXISTS finance_transactions (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      target_account_id TEXT,
      type TEXT NOT NULL,
      amount REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'CLP',
      amount_clp INTEGER NOT NULL,
      fx_rate_to_clp REAL NOT NULL DEFAULT 1,
      category TEXT NOT NULL DEFAULT 'General',
      description TEXT NOT NULL DEFAULT '',
      occurred_at_iso TEXT NOT NULL,
      source_ref TEXT,
      created_at_ms INTEGER NOT NULL,
      FOREIGN KEY (account_id) REFERENCES finance_accounts(id) ON DELETE CASCADE,
      FOREIGN KEY (target_account_id) REFERENCES finance_accounts(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_finance_tx_account_date
      ON finance_transactions (account_id, occurred_at_iso DESC);
    CREATE INDEX IF NOT EXISTS idx_finance_tx_category_date
      ON finance_transactions (category, occurred_at_iso DESC);
    CREATE INDEX IF NOT EXISTS idx_finance_tx_source_ref
      ON finance_transactions (source_ref);

    CREATE TABLE IF NOT EXISTS finance_deadlines (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      amount REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'CLP',
      amount_clp INTEGER NOT NULL,
      fx_rate_to_clp REAL,
      due_date_iso TEXT NOT NULL,
      account_id TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'Bills',
      is_paid INTEGER NOT NULL DEFAULT 0,
      paid_at_ms INTEGER,
      transaction_id TEXT,
      notes TEXT,
      created_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_finance_deadlines_due_paid
      ON finance_deadlines (due_date_iso ASC, is_paid ASC);

    CREATE TABLE IF NOT EXISTS finance_recurring_rules (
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
      anchor_day INTEGER,
      next_run_date_iso TEXT NOT NULL,
      last_run_date_iso TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at_ms INTEGER NOT NULL,
      FOREIGN KEY (account_id) REFERENCES finance_accounts(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_finance_recurring_next_active
      ON finance_recurring_rules (is_active, next_run_date_iso ASC);

    CREATE TABLE IF NOT EXISTS finance_budgets (
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      month_iso TEXT NOT NULL,
      limit_clp INTEGER NOT NULL,
      alert_threshold_pct INTEGER NOT NULL DEFAULT 80,
      notes TEXT,
      created_at_ms INTEGER NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_finance_budgets_category_month
      ON finance_budgets (LOWER(category), month_iso);

    CREATE TABLE IF NOT EXISTS finance_imported_receipts (
      id TEXT PRIMARY KEY,
      home_id TEXT NOT NULL,
      receipt_id INTEGER NOT NULL,
      store_name TEXT NOT NULL,
      branch_name TEXT NOT NULL DEFAULT '',
      folio_number TEXT NOT NULL DEFAULT '',
      purchase_date_text TEXT NOT NULL DEFAULT '',
      occurred_at_iso TEXT NOT NULL,
      real_total_clp INTEGER NOT NULL,
      global_discount_clp INTEGER NOT NULL DEFAULT 0,
      account_id TEXT,
      transaction_id TEXT,
      visible_items_json TEXT NOT NULL DEFAULT '[]',
      imported_at_ms INTEGER NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_finance_receipt_home_id
      ON finance_imported_receipts (home_id, receipt_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_finance_receipt_store_folio
      ON finance_imported_receipts (store_name, folio_number)
      WHERE folio_number <> '';

    CREATE TABLE IF NOT EXISTS finance_price_records (
      id TEXT PRIMARY KEY,
      home_id TEXT NOT NULL,
      record_id INTEGER NOT NULL,
      barcode_ean TEXT,
      product_name TEXT NOT NULL,
      store_name TEXT NOT NULL,
      captured_price_clp INTEGER NOT NULL,
      normal_price_clp INTEGER,
      promo_min_qty INTEGER,
      promo_bundle_price_clp INTEGER,
      unit_measure_price_text TEXT,
      is_offer INTEGER NOT NULL DEFAULT 0,
      offer_validity_text TEXT,
      recorded_date_text TEXT NOT NULL DEFAULT '',
      recorded_at_millis INTEGER NOT NULL,
      imported_at_ms INTEGER NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_finance_price_home_record
      ON finance_price_records (home_id, record_id);
  `);

  const recCols = db
    .prepare(`PRAGMA table_info(finance_recurring_rules)`)
    .all() as Array<{ name: string }>;
  if (!recCols.some((c) => c.name === 'anchor_day')) {
    db.exec(`ALTER TABLE finance_recurring_rules ADD COLUMN anchor_day INTEGER;`);
    db.exec(`
      UPDATE finance_recurring_rules
      SET anchor_day = CAST(substr(next_run_date_iso, 9, 2) AS INTEGER)
      WHERE anchor_day IS NULL AND length(next_run_date_iso) >= 10;
    `);
  }

  const dlCols = db
    .prepare(`PRAGMA table_info(finance_deadlines)`)
    .all() as Array<{ name: string }>;
  if (!dlCols.some((c) => c.name === 'fx_rate_to_clp')) {
    db.exec(`ALTER TABLE finance_deadlines ADD COLUMN fx_rate_to_clp REAL;`);
    db.exec(`
      UPDATE finance_deadlines
      SET fx_rate_to_clp = CASE
        WHEN currency = 'CLP' THEN 1
        WHEN amount > 0 THEN CAST(amount_clp AS REAL) / amount
        ELSE NULL
      END
      WHERE fx_rate_to_clp IS NULL;
    `);
  }
}
