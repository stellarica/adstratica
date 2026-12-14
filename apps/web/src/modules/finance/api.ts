import type {
  CreateFinanceAccountInput,
  CreateFinanceBudgetInput,
  CreateFinanceDeadlineInput,
  CreateFinanceRecurringRuleInput,
  CreateFinanceTransactionInput,
  FinanceAccount,
  FinanceAccountsResponse,
  FinanceBudget,
  FinanceBudgetsResponse,
  FinanceDeadline,
  FinanceDeadlinesResponse,
  FinanceForecastResponse,
  FinanceFxRatesResponse,
  FinancePricesResponse,
  FinanceReceiptsResponse,
  FinanceRecurringResponse,
  FinanceRecurringRule,
  FinanceTransaction,
  FinanceTransactionsResponse,
  ImportMihogarFinanceInput,
  MihogarReceiptImportResult,
  UpdateFinanceAccountInput,
} from '@adstratica/shared';
import { apiFetch } from '../../api/client';

export const financeApi = {
  getAccounts: () => apiFetch<FinanceAccountsResponse>('/api/v1/finance/accounts'),

  createAccount: (input: CreateFinanceAccountInput) =>
    apiFetch<FinanceAccount & { account: FinanceAccount }>('/api/v1/finance/accounts', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateAccount: (id: string, input: UpdateFinanceAccountInput) =>
    apiFetch<FinanceAccount & { account: FinanceAccount }>(`/api/v1/finance/accounts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),

  deleteAccount: (id: string) =>
    apiFetch<{ deleted: boolean; id: string }>(`/api/v1/finance/accounts/${id}`, {
      method: 'DELETE',
    }),

  getFxRates: () => apiFetch<FinanceFxRatesResponse>('/api/v1/finance/fx-rates'),

  updateFxRate: (currency: string, rateToClp: number) =>
    apiFetch<FinanceFxRatesResponse>('/api/v1/finance/fx-rates', {
      method: 'PUT',
      body: JSON.stringify({ currency, rateToClp }),
    }),

  getTransactions: () => apiFetch<FinanceTransactionsResponse>('/api/v1/finance/transactions'),

  createTransaction: (input: CreateFinanceTransactionInput) =>
    apiFetch<FinanceTransaction & { transaction: FinanceTransaction }>(
      '/api/v1/finance/transactions',
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    ),

  deleteTransaction: (id: string) =>
    apiFetch<{ deleted: boolean; id: string }>(`/api/v1/finance/transactions/${id}`, {
      method: 'DELETE',
    }),

  getDeadlines: () => apiFetch<FinanceDeadlinesResponse>('/api/v1/finance/deadlines'),

  createDeadline: (input: CreateFinanceDeadlineInput) =>
    apiFetch<FinanceDeadline & { deadline: FinanceDeadline }>('/api/v1/finance/deadlines', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  markDeadlineDone: (id: string, accountId?: string) =>
    apiFetch<
      FinanceDeadline & {
        deadline: FinanceDeadline;
        transaction: FinanceTransaction;
        account: FinanceAccount;
      }
    >(`/api/v1/finance/deadlines/${id}/mark-done`, {
      method: 'POST',
      body: JSON.stringify(accountId ? { accountId } : {}),
    }),

  deleteDeadline: (id: string) =>
    apiFetch<{ deleted: boolean; id: string }>(`/api/v1/finance/deadlines/${id}`, {
      method: 'DELETE',
    }),

  getRecurring: () => apiFetch<FinanceRecurringResponse>('/api/v1/finance/recurring'),

  createRecurring: (input: CreateFinanceRecurringRuleInput) =>
    apiFetch<FinanceRecurringRule & { rule: FinanceRecurringRule }>('/api/v1/finance/recurring', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  toggleRecurringActive: (id: string, isActive: boolean) =>
    apiFetch<FinanceRecurringRule & { rule: FinanceRecurringRule }>(
      `/api/v1/finance/recurring/${id}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ isActive }),
      },
    ),

  runRecurringNow: (id: string) =>
    apiFetch<{ rule: FinanceRecurringRule; transaction: FinanceTransaction; account: FinanceAccount }>(
      `/api/v1/finance/recurring/${id}/run`,
      { method: 'POST' },
    ),

  processDueRecurring: () =>
    apiFetch<{ processedCount: number; transactions: FinanceTransaction[] }>(
      '/api/v1/finance/recurring/process-due',
      { method: 'POST' },
    ),

  deleteRecurring: (id: string) =>
    apiFetch<{ deleted: boolean; id: string }>(`/api/v1/finance/recurring/${id}`, {
      method: 'DELETE',
    }),

  getBudgets: () => apiFetch<FinanceBudgetsResponse>('/api/v1/finance/budgets'),

  createBudget: (input: CreateFinanceBudgetInput) =>
    apiFetch<FinanceBudget & { budget: FinanceBudget }>('/api/v1/finance/budgets', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  deleteBudget: (id: string) =>
    apiFetch<{ deleted: boolean; id: string }>(`/api/v1/finance/budgets/${id}`, {
      method: 'DELETE',
    }),

  getForecast: (days = 30) =>
    apiFetch<FinanceForecastResponse>(`/api/v1/finance/forecast?days=${days}`),

  getReceipts: () => apiFetch<FinanceReceiptsResponse>('/api/v1/finance/receipts'),

  getPrices: () => apiFetch<FinancePricesResponse>('/api/v1/finance/prices'),

  importMihogar: (input: ImportMihogarFinanceInput) =>
    apiFetch<MihogarReceiptImportResult>('/api/v1/finance/import/mihogar', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
};
