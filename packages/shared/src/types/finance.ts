import type { PastReceiptDto, PriceRecordDto } from './mihogar.js';

export type CurrencyCode = 'CLP' | 'USD' | 'EUR' | (string & {});
export type FinanceAccountType = 'checking' | 'cash' | 'savings' | 'credit' | 'investment' | 'other';
export type FinanceTransactionType = 'income' | 'expense' | 'transfer';

export interface FinanceAccount {
  id: string;
  name: string;
  type: FinanceAccountType;
  currency: CurrencyCode;
  balance: number;
  balanceClp: number;
  includeInTotal: boolean;
  institution: string | null;
  notes: string | null;
  updatedAtMs: number;
  exchangeRate?: number;
  fxRateToClp?: number;
}

export interface FinanceTransaction {
  id: string;
  accountId: string;
  targetAccountId: string | null;
  type: FinanceTransactionType;
  amount: number;
  currency: CurrencyCode;
  amountClp: number;
  fxRateToClp: number;
  category: string;
  description: string;
  occurredAtIso: string;
  sourceRef: string | null;
  createdAtMs: number;
}

export interface FinanceDeadline {
  id: string;
  title: string;
  amount: number;
  currency: CurrencyCode;
  amountClp: number;
  dueDateIso: string;
  accountId: string;
  category: string;
  isPaid: boolean;
  paidAtMs: number | null;
  transactionId: string | null;
  notes: string | null;
  createdAtMs: number;
}

export interface FinanceRecurringRule {
  id: string;
  title: string;
  type: 'income' | 'expense';
  amount: number;
  currency: CurrencyCode;
  amountClp: number;
  accountId: string;
  category: string;
  intervalUnit: 'daily' | 'weekly' | 'monthly' | 'yearly';
  intervalCount: number;
  anchorDay?: number;
  nextRunDateIso: string;
  isActive: boolean;
  createdAtMs: number;
  frequency?: string;
  nextDueDateIso?: string;
  lastRunDateIso?: string | null;
}

export interface FinanceBudget {
  id: string;
  category: string;
  monthIso: string;
  limitClp: number;
  spentClp: number;
  notes: string | null;
  remainingClp?: number;
  percentUsed?: number;
  alertThresholdPct?: number;
  isOverBudget?: boolean;
  isAlertTriggered?: boolean;
  month?: string;
}

export interface FinanceForecastPoint {
  dateIso: string;
  projectedTotalClp: number;
  projectedBalanceClp?: number;
  deltaClp: number;
  events: string[];
}

export interface FinanceDashboardSummary {
  totalAvailableClp: number;
  accounts: FinanceAccount[];
  upcomingDeadlines: FinanceDeadline[];
  fxRatesToClp: Record<string, number>;
}

export interface MihogarReceiptImportResult {
  importedReceipts: number;
  importedTransactions: number;
  importedPriceRecords: number;
  skippedDuplicates: number;
  importedReceiptIds?: string[];
  importedTransactionIds?: string[];
}

export interface FinanceImportedReceiptItem {
  receiptItemId: number;
  barcodeEan: string | null;
  itemName: string;
  quantity: number;
  unitPriceClp: number;
  discountClp: number;
  visibilityMode: 'PUBLIC' | 'CAMOUFLAGED';
}

export interface FinanceImportedReceipt {
  id: string;
  homeId: string;
  receiptId: number;
  storeName: string;
  branchName: string;
  folioNumber: string;
  purchaseDateText: string;
  occurredAtIso: string;
  realTotalClp: number;
  globalDiscountClp: number;
  accountId: string | null;
  transactionId: string | null;
  items: FinanceImportedReceiptItem[];
  importedAtMs: number;
}

export interface FinancePriceRecord {
  id: string;
  homeId: string;
  recordId: number;
  barcodeEan: string | null;
  productName: string;
  storeName: string;
  capturedPriceClp: number;
  normalPriceClp: number | null;
  promoMinQty: number | null;
  promoBundlePriceClp: number | null;
  unitMeasurePriceText: string | null;
  isOffer: boolean;
  offerValidityText: string | null;
  recordedDateText: string;
  recordedAtMillis: number;
  importedAtMs: number;
}

export interface FinanceForecastResponse {
  startingBalanceClp: number;
  startBalanceClp: number;
  currentTotalClp: number;
  days: number;
  points: FinanceForecastPoint[];
  timeline: FinanceForecastPoint[];
}

export interface FinanceAccountsResponse {
  totalAvailableClp: number;
  accounts: FinanceAccount[];
  fxRatesToClp: Record<string, number>;
}

export interface FinanceTransactionsResponse {
  transactions: FinanceTransaction[];
}

export interface FinanceDeadlinesResponse {
  deadlines: FinanceDeadline[];
}

export interface FinanceRecurringResponse {
  recurringRules: FinanceRecurringRule[];
  rules: FinanceRecurringRule[];
}

export interface FinanceBudgetsResponse {
  budgets: FinanceBudget[];
}

export interface FinancePricesResponse {
  priceRecords: FinancePriceRecord[];
}

export interface FinanceReceiptsResponse {
  receipts: FinanceImportedReceipt[];
}

export interface FinanceFxRatesResponse {
  fxRatesToClp: Record<string, number>;
}

export interface CreateFinanceAccountInput {
  name: string;
  type?: FinanceAccountType;
  currency?: CurrencyCode;
  balance?: number;
  balanceClp?: number;
  exchangeRate?: number;
  fxRateToClp?: number;
  includeInTotal?: boolean;
  institution?: string | null;
  notes?: string | null;
}

export interface UpdateFinanceAccountInput {
  name?: string;
  type?: FinanceAccountType;
  currency?: CurrencyCode;
  balance?: number;
  balanceClp?: number;
  exchangeRate?: number;
  fxRateToClp?: number;
  includeInTotal?: boolean;
  institution?: string | null;
  notes?: string | null;
}

export interface CreateFinanceTransactionInput {
  accountId: string;
  targetAccountId?: string | null;
  toAccountId?: string | null;
  type: FinanceTransactionType;
  amount: number;
  currency?: CurrencyCode;
  exchangeRate?: number;
  fxRateToClp?: number;
  category?: string;
  description?: string;
  occurredAtIso?: string;
  sourceRef?: string | null;
}

export interface CreateFinanceDeadlineInput {
  title: string;
  amount?: number;
  amountClp?: number;
  currency?: CurrencyCode;
  exchangeRate?: number;
  dueDateIso: string;
  accountId?: string;
  category?: string;
  notes?: string | null;
}

export interface UpdateFinanceDeadlineInput {
  title?: string;
  amount?: number;
  amountClp?: number;
  currency?: CurrencyCode;
  dueDateIso?: string;
  accountId?: string;
  category?: string;
  notes?: string | null;
}

export interface CreateFinanceRecurringRuleInput {
  title: string;
  type: 'income' | 'expense';
  amount?: number;
  amountClp?: number;
  currency?: CurrencyCode;
  accountId: string;
  category?: string;
  intervalUnit?: 'daily' | 'weekly' | 'monthly' | 'yearly';
  intervalCount?: number;
  anchorDay?: number;
  frequency?: 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'yearly' | 'custom';
  nextRunDateIso?: string;
  nextDueDateIso?: string;
  isActive?: boolean;
}

export interface UpdateFinanceRecurringRuleInput {
  title?: string;
  type?: 'income' | 'expense';
  amount?: number;
  amountClp?: number;
  currency?: CurrencyCode;
  accountId?: string;
  category?: string;
  intervalUnit?: 'daily' | 'weekly' | 'monthly' | 'yearly';
  intervalCount?: number;
  anchorDay?: number;
  frequency?: 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'yearly' | 'custom';
  nextRunDateIso?: string;
  nextDueDateIso?: string;
  isActive?: boolean;
}

export interface CreateFinanceBudgetInput {
  category: string;
  monthIso?: string;
  month?: string;
  period?: string;
  limitClp: number;
  alertThresholdPct?: number;
  notes?: string | null;
}

export interface UpdateFinanceBudgetInput {
  category?: string;
  monthIso?: string;
  month?: string;
  period?: string;
  limitClp?: number;
  alertThresholdPct?: number;
  notes?: string | null;
}

export interface ImportMihogarFinanceInput {
  accountId?: string | null;
  homeId?: string | null;
  category?: string;
  createTransactions?: boolean;
  receiptIds?: Array<number | string>;
  pastReceipts?: PastReceiptDto[];
  priceRecords?: PriceRecordDto[];
}
