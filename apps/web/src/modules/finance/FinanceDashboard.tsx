import { useCallback, useEffect, useState } from 'react';
import type {
  FinanceAccount,
  FinanceAccountType,
  FinanceBudget,
  FinanceDeadline,
  FinanceForecastResponse,
  FinanceImportedReceipt,
  FinancePriceRecord,
  FinanceRecurringRule,
  FinanceTransaction,
  FinanceTransactionType,
  PastReceiptDto,
  PriceRecordDto,
} from '@adstratica/shared';
import {
  ArrowLeftRight,
  CalendarClock,
  CheckCircle2,
  Plus,
  Receipt,
  RefreshCw,
  Repeat,
  Trash2,
  Wallet,
} from 'lucide-react';
import { financeApi } from './api';
import { ForecastChart } from './ForecastChart';
import { currentMonthIsoUtc, formatClp, formatCurrencyAmount, todayIsoUtc } from './format';

type ActiveForm =
  | null
  | 'account'
  | 'transaction'
  | 'deadline'
  | 'recurring'
  | 'budget'
  | 'import'
  | 'fx';

export function FinanceDashboard() {
  const [totalAvailableClp, setTotalAvailableClp] = useState<number>(0);
  const [accounts, setAccounts] = useState<FinanceAccount[]>([]);
  const [fxRates, setFxRates] = useState<Record<string, number>>({ CLP: 1, USD: 950, EUR: 1020 });
  const [transactions, setTransactions] = useState<FinanceTransaction[]>([]);
  const [deadlines, setDeadlines] = useState<FinanceDeadline[]>([]);
  const [recurringRules, setRecurringRules] = useState<FinanceRecurringRule[]>([]);
  const [budgets, setBudgets] = useState<FinanceBudget[]>([]);
  const [forecast, setForecast] = useState<FinanceForecastResponse | null>(null);
  const [receipts, setReceipts] = useState<FinanceImportedReceipt[]>([]);
  const [priceRecords, setPriceRecords] = useState<FinancePriceRecord[]>([]);
  const [forecastDays, setForecastDays] = useState<number>(30);

  const [loading, setLoading] = useState<boolean>(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [activeForm, setActiveForm] = useState<ActiveForm>(null);

  // Account form state
  const [accName, setAccName] = useState('');
  const [accType, setAccType] = useState<FinanceAccountType>('checking');
  const [accCurrency, setAccCurrency] = useState('CLP');
  const [accBalance, setAccBalance] = useState('0');
  const [accFxRate, setAccFxRate] = useState('');

  // Transaction form state
  const [txType, setTxType] = useState<FinanceTransactionType>('expense');
  const [txAccountId, setTxAccountId] = useState('');
  const [txTargetAccountId, setTxTargetAccountId] = useState('');
  const [txAmount, setTxAmount] = useState('');
  const [txCategory, setTxCategory] = useState('General');
  const [txDescription, setTxDescription] = useState('');
  const [txDateIso, setTxDateIso] = useState(todayIsoUtc());

  // Deadline form state
  const [dlTitle, setDlTitle] = useState('');
  const [dlAmount, setDlAmount] = useState('');
  const [dlDueDate, setDlDueDate] = useState(todayIsoUtc());
  const [dlAccountId, setDlAccountId] = useState('');
  const [dlCategory, setDlCategory] = useState('Bills');

  // Recurring form state
  const [recTitle, setRecTitle] = useState('');
  const [recType, setRecType] = useState<'income' | 'expense'>('expense');
  const [recAmount, setRecAmount] = useState('');
  const [recAccountId, setRecAccountId] = useState('');
  const [recFrequency, setRecFrequency] = useState<'daily' | 'weekly' | 'biweekly' | 'monthly' | 'yearly'>('monthly');
  const [recNextRun, setRecNextRun] = useState(todayIsoUtc());
  const [recCategory, setRecCategory] = useState('Bills');

  // Budget form state
  const [budCategory, setBudCategory] = useState('Food');
  const [budMonth, setBudMonth] = useState(currentMonthIsoUtc());
  const [budLimit, setBudLimit] = useState('');

  // FX form state
  const [fxCurrency, setFxCurrency] = useState('USD');
  const [fxRateInput, setFxRateInput] = useState('950');

  // MiHogar Import form state
  const [impAccountId, setImpAccountId] = useState('');
  const [impJsonText, setImpJsonText] = useState('');

  const loadAll = useCallback(async (days = forecastDays) => {
    setLoading(true);
    try {
      const [accRes, txRes, dlRes, recRes, budRes, fcRes, rcRes, prRes] = await Promise.all([
        financeApi.getAccounts(),
        financeApi.getTransactions(),
        financeApi.getDeadlines(),
        financeApi.getRecurring(),
        financeApi.getBudgets(),
        financeApi.getForecast(days),
        financeApi.getReceipts(),
        financeApi.getPrices(),
      ]);

      setTotalAvailableClp(accRes.totalAvailableClp);
      setAccounts(accRes.accounts);
      setFxRates(accRes.fxRatesToClp);
      setTransactions(txRes.transactions);
      setDeadlines(dlRes.deadlines);
      setRecurringRules(recRes.recurringRules);
      setBudgets(budRes.budgets);
      setForecast(fcRes);
      setReceipts(rcRes.receipts);
      setPriceRecords(prRes.priceRecords);
      setErrorMsg(null);

      const validIds = new Set(accRes.accounts.map((a) => a.id));
      const firstId = accRes.accounts[0]?.id ?? '';
      const secondId = accRes.accounts[1]?.id ?? '';

      setTxAccountId((prev) => (prev && validIds.has(prev) ? prev : firstId));
      setTxTargetAccountId((prev) => {
        if (accRes.accounts.length < 2) return '';
        return prev && validIds.has(prev) ? prev : secondId;
      });
      setRecAccountId((prev) => (prev && validIds.has(prev) ? prev : firstId));
      setDlAccountId((prev) => (prev === '' || validIds.has(prev) ? prev : ''));
      setImpAccountId((prev) => (prev === '' || validIds.has(prev) ? prev : ''));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load finance data');
    } finally {
      setLoading(false);
    }
  }, [forecastDays]);

  useEffect(() => {
    void loadAll(forecastDays);
  }, [loadAll, forecastDays]);

  useEffect(() => {
    if (accounts.length >= 2 && txAccountId && txTargetAccountId === txAccountId) {
      const alt = accounts.find((a) => a.id !== txAccountId)?.id ?? '';
      if (alt) setTxTargetAccountId(alt);
    }
  }, [accounts, txAccountId, txTargetAccountId]);

  const handleAction = async (key: string, fn: () => Promise<void>) => {
    setBusyAction(key);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await fn();
      await loadAll(forecastDays);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Operation failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateAccount = (e: React.FormEvent) => {
    e.preventDefault();
    void handleAction('create-account', async () => {
      const balance = Number(accBalance);
      const currency = accCurrency.trim().toUpperCase() || 'CLP';
      const exchangeRate = accFxRate.trim() ? Number(accFxRate) : undefined;
      await financeApi.createAccount({
        name: accName.trim(),
        type: accType,
        currency,
        balance,
        ...(exchangeRate !== undefined ? { exchangeRate } : {}),
      });
      setAccName('');
      setAccBalance('0');
      setAccFxRate('');
      setActiveForm(null);
      setStatusMsg('Account created');
    });
  };

  const handleCreateTransaction = (e: React.FormEvent) => {
    e.preventDefault();
    void handleAction('create-tx', async () => {
      if (!txAccountId) {
        throw new Error('Please create or select a source account first');
      }
      if (txType === 'transfer' && !txTargetAccountId) {
        throw new Error('Please select a target account for transfer');
      }
      await financeApi.createTransaction({
        accountId: txAccountId,
        targetAccountId: txType === 'transfer' ? txTargetAccountId || null : null,
        type: txType,
        amount: Number(txAmount),
        category: txCategory.trim() || 'General',
        description: txDescription.trim(),
        occurredAtIso: txDateIso,
      });
      setTxAmount('');
      setTxDescription('');
      setActiveForm(null);
      setStatusMsg('Transaction recorded');
    });
  };

  const handleCreateDeadline = (e: React.FormEvent) => {
    e.preventDefault();
    void handleAction('create-dl', async () => {
      await financeApi.createDeadline({
        title: dlTitle.trim(),
        amountClp: Number(dlAmount),
        dueDateIso: dlDueDate,
        accountId: dlAccountId || undefined,
        category: dlCategory.trim() || 'Bills',
      });
      setDlTitle('');
      setDlAmount('');
      setActiveForm(null);
      setStatusMsg('Payment deadline added');
    });
  };

  const handleMarkDeadlineDone = (dl: FinanceDeadline) => {
    const fallbackAccId =
      dl.accountId && accounts.some((a) => a.id === dl.accountId)
        ? dl.accountId
        : accounts[0]?.id;
    void handleAction(`mark-done-${dl.id}`, async () => {
      await financeApi.markDeadlineDone(dl.id, fallbackAccId);
      setStatusMsg(`Marked "${dl.title}" as paid`);
    });
  };

  const handleCreateRecurring = (e: React.FormEvent) => {
    e.preventDefault();
    void handleAction('create-rec', async () => {
      if (!recAccountId) {
        throw new Error('Please create or select an account first');
      }
      await financeApi.createRecurring({
        title: recTitle.trim(),
        type: recType,
        amountClp: Number(recAmount),
        accountId: recAccountId,
        frequency: recFrequency,
        nextRunDateIso: recNextRun,
        category: recCategory.trim() || 'Bills',
      });
      setRecTitle('');
      setRecAmount('');
      setActiveForm(null);
      setStatusMsg('Recurring payment created');
    });
  };

  const handleCreateBudget = (e: React.FormEvent) => {
    e.preventDefault();
    void handleAction('create-budget', async () => {
      await financeApi.createBudget({
        category: budCategory.trim(),
        monthIso: budMonth.trim() || currentMonthIsoUtc(),
        limitClp: Number(budLimit),
      });
      setBudLimit('');
      setActiveForm(null);
      setStatusMsg('Budget saved');
    });
  };

  const handleUpdateFx = (e: React.FormEvent) => {
    e.preventDefault();
    void handleAction('update-fx', async () => {
      await financeApi.updateFxRate(fxCurrency.trim().toUpperCase(), Number(fxRateInput));
      setActiveForm(null);
      setStatusMsg('FX rate updated');
    });
  };

  const handleImportMihogar = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    void handleAction('import-mihogar', async () => {
      let parsedPayload: {
        pastReceipts?: PastReceiptDto[];
        priceRecords?: PriceRecordDto[];
      } = {};
      if (impJsonText.trim()) {
        const raw = JSON.parse(impJsonText) as {
          pastReceipts?: PastReceiptDto[];
          priceRecords?: PriceRecordDto[];
        };
        parsedPayload = {
          pastReceipts: raw.pastReceipts,
          priceRecords: raw.priceRecords,
        };
      }
      const res = await financeApi.importMihogar({
        accountId: impAccountId || undefined,
        ...parsedPayload,
      });
      setImpJsonText('');
      setActiveForm(null);
      setStatusMsg(
        `Imported ${res.importedReceipts} receipts, ${res.importedPriceRecords} prices (skipped ${res.skippedDuplicates})`,
      );
    });
  };

  const accountNameById = new Map(accounts.map((a) => [a.id, a.name]));

  return (
    <div className="space-y-6">
      {/* Header & Total Available Banner */}
      <section
        className="rounded-xl border p-5"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
              <Wallet className="h-4 w-4" />
              <span>Personal Finance Manager (CLP)</span>
            </div>
            <div className="mt-2 flex items-baseline gap-3">
              <span
                data-testid="finance-total-available"
                className="text-3xl font-bold tracking-tight"
                style={{ color: totalAvailableClp < 0 ? 'var(--danger)' : 'var(--text-primary)' }}
              >
                {formatClp(totalAvailableClp)}
              </span>
              <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                Total Available Money
              </span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
              <span>FX Rates:</span>
              {Object.entries(fxRates)
                .filter(([code]) => code !== 'CLP')
                .map(([code, rate]) => (
                  <span
                    key={code}
                    className="rounded px-2 py-0.5 font-mono"
                    style={{ backgroundColor: 'var(--bg-elevated)' }}
                  >
                    1 {code} = {formatClp(rate)}
                  </span>
                ))}
              <button
                type="button"
                onClick={() => {
                  if (activeForm === 'fx') {
                    setActiveForm(null);
                  } else {
                    const code = fxCurrency.trim().toUpperCase() || 'USD';
                    setFxRateInput(String(fxRates[code] ?? ''));
                    setActiveForm('fx');
                  }
                }}
                className="underline hover:opacity-80"
                style={{ color: 'var(--accent)' }}
              >
                Edit FX
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveForm(activeForm === 'account' ? null : 'account')}
              className="inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium text-white"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              <Plus className="h-3.5 w-3.5" /> Account
            </button>
            <button
              type="button"
              onClick={() => setActiveForm(activeForm === 'transaction' ? null : 'transaction')}
              className="inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-medium"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <ArrowLeftRight className="h-3.5 w-3.5" /> Transaction
            </button>
            <button
              type="button"
              onClick={() => setActiveForm(activeForm === 'deadline' ? null : 'deadline')}
              className="inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-medium"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <CalendarClock className="h-3.5 w-3.5" /> Deadline
            </button>
            <button
              type="button"
              onClick={() => setActiveForm(activeForm === 'recurring' ? null : 'recurring')}
              className="inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-medium"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <Repeat className="h-3.5 w-3.5" /> Recurring
            </button>
            <button
              type="button"
              onClick={() => setActiveForm(activeForm === 'budget' ? null : 'budget')}
              className="inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-medium"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <Plus className="h-3.5 w-3.5" /> Budget
            </button>
            <button
              type="button"
              onClick={() => setActiveForm(activeForm === 'import' ? null : 'import')}
              className="inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-medium"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <Receipt className="h-3.5 w-3.5" /> Import MiHogar
            </button>
            <button
              type="button"
              aria-label="Refresh finance data"
              onClick={() => void loadAll(forecastDays)}
              className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="mt-4 rounded-lg border px-3 py-2 text-xs"
            style={{
              borderColor: 'var(--danger)',
              color: 'var(--danger)',
              backgroundColor: 'var(--bg-elevated)',
            }}
          >
            {errorMsg}
          </div>
        )}
        {statusMsg && (
          <div
            role="status"
            className="mt-4 rounded-lg border px-3 py-2 text-xs"
            style={{
              borderColor: 'var(--success)',
              color: 'var(--success)',
              backgroundColor: 'var(--bg-elevated)',
            }}
          >
            {statusMsg}
          </div>
        )}

        {/* Inline Creation Forms */}
        {activeForm === 'account' && (
          <form onSubmit={handleCreateAccount} className="mt-4 grid gap-3 border-t pt-4 sm:grid-cols-5" style={{ borderColor: 'var(--border-subtle)' }}>
            <input
              aria-label="Account Name"
              placeholder="Account name"
              required
              value={accName}
              onChange={(e) => setAccName(e.target.value)}
              className="rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            />
            <select
              aria-label="Account Type"
              value={accType}
              onChange={(e) => setAccType(e.target.value as FinanceAccountType)}
              className="rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <option value="checking">Checking</option>
              <option value="cash">Cash</option>
              <option value="savings">Savings</option>
              <option value="credit">Credit</option>
              <option value="investment">Investment</option>
              <option value="other">Other</option>
            </select>
            <input
              aria-label="Currency"
              placeholder="Currency (CLP/USD)"
              value={accCurrency}
              onChange={(e) => setAccCurrency(e.target.value)}
              className="rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            />
            <input
              aria-label="Initial Balance"
              type="number"
              step="any"
              placeholder="Balance"
              value={accBalance}
              onChange={(e) => setAccBalance(e.target.value)}
              className="rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            />
            <div className="flex gap-2">
              <input
                aria-label="FX Rate to CLP"
                type="number"
                step="any"
                placeholder="FX (optional)"
                value={accFxRate}
                onChange={(e) => setAccFxRate(e.target.value)}
                className="w-full rounded-lg border px-3 py-1.5 text-sm"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              />
              <button
                type="submit"
                disabled={busyAction === 'create-account'}
                className="rounded-lg px-3 py-1.5 text-xs font-medium text-white"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                Save
              </button>
            </div>
          </form>
        )}

        {activeForm === 'fx' && (
          <form onSubmit={handleUpdateFx} className="mt-4 flex flex-wrap items-center gap-3 border-t pt-4" style={{ borderColor: 'var(--border-subtle)' }}>
            <input
              aria-label="FX Currency Code"
              value={fxCurrency}
              onChange={(e) => setFxCurrency(e.target.value)}
              placeholder="USD"
              className="w-24 rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            />
            <input
              aria-label="Rate to CLP"
              type="number"
              step="any"
              value={fxRateInput}
              onChange={(e) => setFxRateInput(e.target.value)}
              placeholder="950"
              className="w-32 rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            />
            <button
              type="submit"
              disabled={busyAction === 'update-fx'}
              className="rounded-lg px-3 py-1.5 text-xs font-medium text-white"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              Update Rate
            </button>
          </form>
        )}

        {activeForm === 'transaction' && (
          <form onSubmit={handleCreateTransaction} className="mt-4 grid gap-3 border-t pt-4 sm:grid-cols-4" style={{ borderColor: 'var(--border-subtle)' }}>
            <select
              aria-label="Transaction Type"
              value={txType}
              onChange={(e) => setTxType(e.target.value as FinanceTransactionType)}
              className="rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <option value="expense">Expense</option>
              <option value="income">Income</option>
              <option value="transfer">Transfer</option>
            </select>
            <select
              aria-label="Source Account"
              value={txAccountId}
              onChange={(e) => setTxAccountId(e.target.value)}
              className="rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              {accounts.length === 0 && <option value="">No accounts available</option>}
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.currency})
                </option>
              ))}
            </select>
            {txType === 'transfer' && (
              <select
                aria-label="Target Account"
                value={txTargetAccountId}
                onChange={(e) => setTxTargetAccountId(e.target.value)}
                className="rounded-lg border px-3 py-1.5 text-sm"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                {accounts.length < 2 && <option value="">Select target account</option>}
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    To: {a.name} ({a.currency})
                  </option>
                ))}
              </select>
            )}
            <input
              aria-label="Transaction Amount"
              type="number"
              step="any"
              required
              placeholder="Amount"
              value={txAmount}
              onChange={(e) => setTxAmount(e.target.value)}
              className="rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            />
            <input
              aria-label="Category"
              placeholder="Category"
              value={txCategory}
              onChange={(e) => setTxCategory(e.target.value)}
              className="rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            />
            <input
              aria-label="Description"
              placeholder="Description"
              value={txDescription}
              onChange={(e) => setTxDescription(e.target.value)}
              className="rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            />
            <input
              aria-label="Transaction Date"
              type="date"
              value={txDateIso}
              onChange={(e) => setTxDateIso(e.target.value)}
              className="rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            />
            <button
              type="submit"
              disabled={busyAction === 'create-tx'}
              className="rounded-lg px-3 py-1.5 text-xs font-medium text-white"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              Record Transaction
            </button>
          </form>
        )}

        {activeForm === 'deadline' && (
          <form onSubmit={handleCreateDeadline} className="mt-4 grid gap-3 border-t pt-4 sm:grid-cols-5" style={{ borderColor: 'var(--border-subtle)' }}>
            <input
              aria-label="Deadline Title"
              required
              placeholder="Title (e.g. Internet Bill)"
              value={dlTitle}
              onChange={(e) => setDlTitle(e.target.value)}
              className="rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            />
            <input
              aria-label="Deadline Amount CLP"
              type="number"
              required
              placeholder="Amount CLP"
              value={dlAmount}
              onChange={(e) => setDlAmount(e.target.value)}
              className="rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            />
            <input
              aria-label="Due Date"
              type="date"
              required
              value={dlDueDate}
              onChange={(e) => setDlDueDate(e.target.value)}
              className="rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            />
            <select
              aria-label="Deadline Account"
              value={dlAccountId}
              onChange={(e) => setDlAccountId(e.target.value)}
              className="rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <option value="">Unassigned</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            <div className="flex gap-2">
              <input
                aria-label="Deadline Category"
                placeholder="Category"
                value={dlCategory}
                onChange={(e) => setDlCategory(e.target.value)}
                className="w-full rounded-lg border px-3 py-1.5 text-sm"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              />
              <button
                type="submit"
                disabled={busyAction === 'create-dl'}
                className="rounded-lg px-3 py-1.5 text-xs font-medium text-white"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                Add
              </button>
            </div>
          </form>
        )}

        {activeForm === 'recurring' && (
          <form onSubmit={handleCreateRecurring} className="mt-4 grid gap-3 border-t pt-4 sm:grid-cols-6" style={{ borderColor: 'var(--border-subtle)' }}>
            <input
              aria-label="Recurring Title"
              required
              placeholder="Title"
              value={recTitle}
              onChange={(e) => setRecTitle(e.target.value)}
              className="rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            />
            <select
              aria-label="Recurring Type"
              value={recType}
              onChange={(e) => setRecType(e.target.value as 'income' | 'expense')}
              className="rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <option value="expense">Expense</option>
              <option value="income">Income</option>
            </select>
            <input
              aria-label="Recurring Amount CLP"
              type="number"
              required
              placeholder="Amount CLP"
              value={recAmount}
              onChange={(e) => setRecAmount(e.target.value)}
              className="rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            />
            <select
              aria-label="Recurring Account"
              value={recAccountId}
              onChange={(e) => setRecAccountId(e.target.value)}
              className="rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              {accounts.length === 0 && <option value="">No accounts available</option>}
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Frequency"
              value={recFrequency}
              onChange={(e) =>
                setRecFrequency(
                  e.target.value as 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'yearly',
                )
              }
              className="rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <option value="daily">Daily</option>
              <option value="weekly">Weekly</option>
              <option value="biweekly">Biweekly</option>
              <option value="monthly">Monthly</option>
              <option value="yearly">Yearly</option>
            </select>
            <div className="flex gap-2">
              <input
                aria-label="Next Run Date"
                type="date"
                value={recNextRun}
                onChange={(e) => setRecNextRun(e.target.value)}
                className="w-full rounded-lg border px-2 py-1.5 text-sm"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              />
              <button
                type="submit"
                disabled={busyAction === 'create-rec'}
                className="rounded-lg px-3 py-1.5 text-xs font-medium text-white"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                Save
              </button>
            </div>
          </form>
        )}

        {activeForm === 'budget' && (
          <form onSubmit={handleCreateBudget} className="mt-4 grid gap-3 border-t pt-4 sm:grid-cols-4" style={{ borderColor: 'var(--border-subtle)' }}>
            <input
              aria-label="Budget Category"
              required
              placeholder="Category (e.g. Food)"
              value={budCategory}
              onChange={(e) => setBudCategory(e.target.value)}
              className="rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            />
            <input
              aria-label="Budget Month"
              placeholder="YYYY-MM"
              value={budMonth}
              onChange={(e) => setBudMonth(e.target.value)}
              className="rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            />
            <input
              aria-label="Budget Limit CLP"
              type="number"
              required
              placeholder="Limit CLP"
              value={budLimit}
              onChange={(e) => setBudLimit(e.target.value)}
              className="rounded-lg border px-3 py-1.5 text-sm"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            />
            <button
              type="submit"
              disabled={busyAction === 'create-budget'}
              className="rounded-lg px-3 py-1.5 text-xs font-medium text-white"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              Save Budget
            </button>
          </form>
        )}

        {activeForm === 'import' && (
          <form onSubmit={handleImportMihogar} className="mt-4 space-y-3 border-t pt-4" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="flex flex-wrap items-center gap-3">
              <select
                aria-label="Import Target Account"
                value={impAccountId}
                onChange={(e) => setImpAccountId(e.target.value)}
                className="rounded-lg border px-3 py-1.5 text-sm"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="">No account deduction (metadata only)</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    Deduct from: {a.name}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                disabled={busyAction === 'import-mihogar'}
                className="rounded-lg px-3 py-1.5 text-xs font-medium text-white"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                Run MiHogar Import
              </button>
            </div>
            <textarea
              aria-label="Optional MiHogar JSON Payload"
              rows={3}
              placeholder='Optional JSON: {"pastReceipts": [...], "priceRecords": [...]} (leave empty to pull from synced MiHogar tables)'
              value={impJsonText}
              onChange={(e) => setImpJsonText(e.target.value)}
              className="w-full rounded-lg border p-2 font-mono text-xs"
              style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            />
          </form>
        )}
      </section>

      {/* Accounts Grid */}
      <section
        aria-label="Accounts"
        className="rounded-xl border p-5"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Accounts</h3>
          <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {accounts.length} {accounts.length === 1 ? 'account' : 'accounts'}
          </span>
        </div>

        {accounts.length === 0 ? (
          <p className="mt-3 text-sm" style={{ color: 'var(--text-muted)' }}>
            No accounts yet. Add an account to start tracking live CLP and multi-currency balances.
          </p>
        ) : (
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {accounts.map((acc) => (
              <article
                key={acc.id}
                data-testid={`finance-account-${acc.id}`}
                className="rounded-lg border p-4"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h4 className="font-medium">{acc.name}</h4>
                    <div className="text-xs uppercase" style={{ color: 'var(--text-muted)' }}>
                      {acc.type} · {acc.currency}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={`Delete account ${acc.name}`}
                    disabled={busyAction !== null}
                    onClick={() =>
                      void handleAction(`del-acc-${acc.id}`, () =>
                        financeApi.deleteAccount(acc.id).then(() => undefined),
                      )
                    }
                    className="rounded p-1 opacity-70 hover:opacity-100"
                    style={{ color: 'var(--danger)' }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div
                  className="mt-3 text-xl font-bold"
                  style={{ color: acc.balanceClp < 0 ? 'var(--danger)' : 'var(--text-primary)' }}
                >
                  {formatCurrencyAmount(acc.balance, acc.currency)}
                </div>
                {acc.currency !== 'CLP' && (
                  <div className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                    ≈ {formatClp(acc.balanceClp)} CLP (1 {acc.currency} ={' '}
                    {formatClp(acc.exchangeRate ?? acc.fxRateToClp ?? fxRates[acc.currency] ?? 1)})
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </section>

      {/* Deadlines & Budgets Two-Column Row */}
      <div className="grid gap-6 lg:grid-cols-2">
        {/* Payment Deadlines */}
        <section
          aria-label="Payment Deadlines"
          className="rounded-xl border p-5"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold">Payment Deadlines</h3>
            <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {deadlines.filter((d) => !d.isPaid).length} pending
            </span>
          </div>

          {deadlines.length === 0 ? (
            <p className="mt-3 text-sm" style={{ color: 'var(--text-muted)' }}>
              No payment deadlines scheduled.
            </p>
          ) : (
            <ul className="mt-3 space-y-2.5">
              {deadlines.map((dl) => (
                <li
                  key={dl.id}
                  data-testid={`finance-deadline-${dl.id}`}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-medium">{dl.title}</span>
                      {dl.isPaid && (
                        <span
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium"
                          style={{ color: 'var(--success)', backgroundColor: 'var(--bg-surface)' }}
                        >
                          <CheckCircle2 className="h-3 w-3" /> Paid
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                      Due {dl.dueDateIso} · {dl.category}
                      {dl.accountId ? ` · ${accountNameById.get(dl.accountId) ?? dl.accountId}` : ''}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="font-semibold">{formatClp(dl.amountClp)}</span>
                    {!dl.isPaid && (
                      <button
                        type="button"
                        aria-label={`Mark ${dl.title} done`}
                        disabled={busyAction !== null}
                        onClick={() => handleMarkDeadlineDone(dl)}
                        className="rounded-lg px-2.5 py-1 text-xs font-medium text-white"
                        style={{ backgroundColor: 'var(--success)' }}
                      >
                        Mark Done
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={`Delete deadline ${dl.title}`}
                      disabled={busyAction !== null}
                      onClick={() =>
                        void handleAction(`del-dl-${dl.id}`, () =>
                          financeApi.deleteDeadline(dl.id).then(() => undefined),
                        )
                      }
                      className="rounded p-1 opacity-70 hover:opacity-100"
                      style={{ color: 'var(--danger)' }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Budgets */}
        <section
          aria-label="Budgets"
          className="rounded-xl border p-5"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold">Monthly Budgets</h3>
            <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {budgets.length} active
            </span>
          </div>

          {budgets.length === 0 ? (
            <p className="mt-3 text-sm" style={{ color: 'var(--text-muted)' }}>
              No monthly budgets configured.
            </p>
          ) : (
            <ul className="mt-3 space-y-3">
              {budgets.map((b) => {
                const pct =
                  b.percentUsed ?? (b.limitClp > 0 ? Math.round((b.spentClp / b.limitClp) * 100) : 0);
                const over = b.isOverBudget ?? b.spentClp > b.limitClp;
                return (
                  <li
                    key={b.id}
                    className="rounded-lg border p-3"
                    style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <span className="font-medium">{b.category}</span>
                        <span className="ml-2 text-xs" style={{ color: 'var(--text-muted)' }}>
                          {b.monthIso}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span
                          className="rounded px-2 py-0.5 text-xs font-semibold"
                          style={{
                            color: over ? 'var(--danger)' : 'var(--text-primary)',
                            backgroundColor: 'var(--bg-surface)',
                          }}
                        >
                          {pct}%
                        </span>
                        <button
                          type="button"
                          aria-label={`Delete budget ${b.category}`}
                          disabled={busyAction !== null}
                          onClick={() =>
                            void handleAction(`del-bud-${b.id}`, () =>
                              financeApi.deleteBudget(b.id).then(() => undefined),
                            )
                          }
                          className="rounded p-1 opacity-70 hover:opacity-100"
                          style={{ color: 'var(--danger)' }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                    <div className="mt-1 flex justify-between text-xs" style={{ color: 'var(--text-muted)' }}>
                      <span>
                        {formatClp(b.spentClp)} / {formatClp(b.limitClp)}
                      </span>
                      <span>
                        {over
                          ? `Over by ${formatClp(b.spentClp - b.limitClp)}`
                          : `${formatClp(b.limitClp - b.spentClp)} remaining`}
                      </span>
                    </div>
                    <div
                      className="mt-2 h-2 w-full overflow-hidden rounded-full"
                      style={{ backgroundColor: 'var(--bg-surface)' }}
                    >
                      <div
                        className="h-full rounded-full transition-all"
                        style={{
                          width: `${Math.min(100, Math.max(0, pct))}%`,
                          backgroundColor: over ? 'var(--danger)' : 'var(--accent)',
                        }}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      {/* Balance Forecast */}
      <ForecastChart
        forecast={forecast}
        days={forecastDays}
        onChangeDays={(d) => setForecastDays(d)}
      />

      {/* Recurring Rules & Recent Transactions */}
      <div className="grid gap-6 lg:grid-cols-2">
        {/* Recurring Payments */}
        <section
          aria-label="Recurring Payments"
          className="rounded-xl border p-5"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-base font-semibold">Scheduled / Recurring Payments</h3>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  void handleAction('process-due-rec', async () => {
                    const res = await financeApi.processDueRecurring();
                    setStatusMsg(`Processed ${res.processedCount} due recurring payment(s)`);
                  })
                }
                className="rounded border px-2 py-0.5 text-xs"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
              >
                Process Due
              </button>
              <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                {recurringRules.length} rules
              </span>
            </div>
          </div>

          {recurringRules.length === 0 ? (
            <p className="mt-3 text-sm" style={{ color: 'var(--text-muted)' }}>
              No recurring payments configured.
            </p>
          ) : (
            <ul className="mt-3 space-y-2.5">
              {recurringRules.map((rule) => (
                <li
                  key={rule.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <div>
                    <div className="font-medium">
                      {rule.title}{' '}
                      <span className="text-xs uppercase" style={{ color: 'var(--text-muted)' }}>
                        ({rule.frequency ?? rule.intervalUnit})
                      </span>
                    </div>
                    <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      Next: {rule.nextRunDateIso} · {accountNameById.get(rule.accountId) ?? rule.accountId}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className="text-sm font-semibold"
                      style={{ color: rule.type === 'income' ? 'var(--success)' : 'var(--text-primary)' }}
                    >
                      {rule.type === 'income' ? '+' : '-'}
                      {formatClp(rule.amountClp)}
                    </span>
                    <button
                      type="button"
                      aria-label={`Run ${rule.title} now`}
                      disabled={busyAction !== null}
                      onClick={() =>
                        void handleAction(`run-rec-${rule.id}`, () =>
                          financeApi.runRecurringNow(rule.id).then(() => undefined),
                        )
                      }
                      className="rounded border px-2 py-1 text-xs"
                      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-surface)' }}
                    >
                      Run Now
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete recurring ${rule.title}`}
                      disabled={busyAction !== null}
                      onClick={() =>
                        void handleAction(`del-rec-${rule.id}`, () =>
                          financeApi.deleteRecurring(rule.id).then(() => undefined),
                        )
                      }
                      className="rounded p-1 opacity-70 hover:opacity-100"
                      style={{ color: 'var(--danger)' }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Recent Transactions */}
        <section
          aria-label="Transactions"
          className="rounded-xl border p-5"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold">Transactions</h3>
            <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {transactions.length} entries
            </span>
          </div>

          {transactions.length === 0 ? (
            <p className="mt-3 text-sm" style={{ color: 'var(--text-muted)' }}>
              No transactions recorded yet.
            </p>
          ) : (
            <ul className="mt-3 max-h-80 space-y-2 overflow-y-auto pr-1">
              {transactions.map((tx) => (
                <li
                  key={tx.id}
                  className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm"
                  style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium">
                      {tx.description || `${tx.type} (${tx.category})`}
                    </div>
                    <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      {tx.occurredAtIso} · {tx.category} ·{' '}
                      {accountNameById.get(tx.accountId) ?? tx.accountId}
                      {tx.targetAccountId
                        ? ` -> ${accountNameById.get(tx.targetAccountId) ?? tx.targetAccountId}`
                        : ''}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span
                      className="font-semibold"
                      style={{
                        color:
                          tx.type === 'income'
                            ? 'var(--success)'
                            : tx.type === 'expense'
                              ? 'var(--danger)'
                              : 'var(--text-primary)',
                      }}
                    >
                      {tx.type === 'income' ? '+' : tx.type === 'expense' ? '-' : ''}
                      {formatClp(tx.amountClp)}
                    </span>
                    <button
                      type="button"
                      aria-label={`Delete transaction ${tx.id}`}
                      disabled={busyAction !== null}
                      onClick={() =>
                        void handleAction(`del-tx-${tx.id}`, () =>
                          financeApi.deleteTransaction(tx.id).then(() => undefined),
                        )
                      }
                      className="rounded p-1 opacity-70 hover:opacity-100"
                      style={{ color: 'var(--danger)' }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* MiHogar Imported Receipts & Price Tracker */}
      <section
        aria-label="MiHogar Receipts and Price Tracker"
        className="rounded-xl border p-5"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-semibold">MiHogar Imported Receipts & Price Tracker</h3>
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
              Privacy-filtered receipt breakdowns and tracked store prices
            </p>
          </div>
          <button
            type="button"
            onClick={() => handleImportMihogar()}
            disabled={busyAction === 'import-mihogar'}
            className="rounded-lg border px-3 py-1.5 text-xs font-medium"
            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            Sync MiHogar Receipts
          </button>
        </div>

        <div className="mt-4 grid gap-6 lg:grid-cols-2">
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
              Imported Receipts ({receipts.length})
            </h4>
            {receipts.length === 0 ? (
              <p className="mt-2 text-xs" style={{ color: 'var(--text-muted)' }}>
                No MiHogar receipts imported yet.
              </p>
            ) : (
              <ul className="mt-2 space-y-2">
                {receipts.map((rc) => (
                  <li
                    key={rc.id}
                    className="rounded-lg border p-3 text-xs"
                    style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="flex items-center justify-between font-medium">
                      <span>
                        {rc.storeName}
                        {rc.branchName ? ` — ${rc.branchName}` : ''}
                        {rc.folioNumber ? ` (#${rc.folioNumber})` : ''}
                      </span>
                      <span className="font-semibold">{formatClp(rc.realTotalClp)}</span>
                    </div>
                    <div className="mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      Date: {rc.occurredAtIso}
                    </div>
                    {rc.items.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {rc.items.map((item, idx) => (
                          <span
                            key={`${rc.id}-${item.receiptItemId}-${idx}`}
                            className="rounded px-2 py-0.5"
                            style={{ backgroundColor: 'var(--bg-surface)' }}
                          >
                            {item.itemName} ×{item.quantity} ({formatClp(item.unitPriceClp)})
                          </span>
                        ))}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
              Tracked Price Records ({priceRecords.length})
            </h4>
            {priceRecords.length === 0 ? (
              <p className="mt-2 text-xs" style={{ color: 'var(--text-muted)' }}>
                No MiHogar price records imported yet.
              </p>
            ) : (
              <ul className="mt-2 space-y-2">
                {priceRecords.map((pr) => (
                  <li
                    key={pr.id}
                    className="flex items-center justify-between gap-2 rounded-lg border p-3 text-xs"
                    style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div>
                      <div className="font-medium">
                        {pr.productName}{' '}
                        {pr.isOffer && (
                          <span
                            className="ml-1 rounded px-1.5 py-0.5 text-[10px] font-semibold"
                            style={{ color: 'var(--success)', backgroundColor: 'var(--bg-surface)' }}
                          >
                            OFFER
                          </span>
                        )}
                      </div>
                      <div style={{ color: 'var(--text-muted)' }}>
                        {pr.storeName}
                        {pr.barcodeEan ? ` · EAN ${pr.barcodeEan}` : ''}
                        {pr.recordedDateText ? ` · ${pr.recordedDateText}` : ''}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="font-semibold">{formatClp(pr.capturedPriceClp)}</div>
                      {pr.normalPriceClp !== null && pr.normalPriceClp !== pr.capturedPriceClp && (
                        <div className="line-through" style={{ color: 'var(--text-muted)' }}>
                          {formatClp(pr.normalPriceClp)}
                        </div>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
