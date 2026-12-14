import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { financeModule } from '../index';
import { FinanceDashboard } from '../FinanceDashboard';
import { formatClp } from '../format';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Adstratica Finance Module (M4)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('preserves financeModule manifest and Go to Personal Finance command', () => {
    expect(financeModule.id).toBe('finance');
    expect(financeModule.label).toBe('Finance');
    expect(financeModule.route).toBe('/finance');
    expect(financeModule.order).toBe(5);
    const navSpy = vi.fn();
    const cmd = financeModule.commands.find((c) => c.label === 'Go to Personal Finance');
    expect(cmd).toBeDefined();
    cmd?.action(navSpy);
    expect(navSpy).toHaveBeenCalledWith('/finance');
  });

  it('formats CLP amounts in es-CL style including negatives', () => {
    expect(formatClp(550000)).toBe('$550.000');
    expect(formatClp(-130000)).toBe('-$130.000');
    expect(formatClp(0)).toBe('$0');
  });

  it('renders total, accounts, deadlines, budgets, forecast chart, and MiHogar receipts/prices on initial load and marks deadline done', async () => {
    let isPaid = false;
    let totalClp = 550000;
    let clpBalance = 455000;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';

      if (url.endsWith('/api/v1/finance/accounts')) {
        return jsonResponse({
          totalAvailableClp: totalClp,
          fxRatesToClp: { CLP: 1, USD: 950, EUR: 1020 },
          accounts: [
            {
              id: 'acc-clp',
              name: 'Cuenta Rut',
              type: 'checking',
              currency: 'CLP',
              balance: clpBalance,
              balanceClp: clpBalance,
              includeInTotal: true,
              institution: null,
              notes: null,
              updatedAtMs: 1,
            },
            {
              id: 'acc-usd',
              name: 'USD Savings',
              type: 'savings',
              currency: 'USD',
              balance: 100,
              balanceClp: 95000,
              exchangeRate: 950,
              includeInTotal: true,
              institution: null,
              notes: null,
              updatedAtMs: 1,
            },
          ],
        });
      }

      if (url.endsWith('/api/v1/finance/transactions')) {
        return jsonResponse({ transactions: [] });
      }

      if (url.endsWith('/api/v1/finance/deadlines')) {
        return jsonResponse({
          deadlines: [
            {
              id: 'dl-1',
              title: 'Rent Payment',
              amount: 120000,
              currency: 'CLP',
              amountClp: 120000,
              dueDateIso: '2026-12-05',
              accountId: 'acc-clp',
              category: 'Housing',
              isPaid,
              paidAtMs: isPaid ? 1000 : null,
              transactionId: isPaid ? 'tx-dl' : null,
              notes: null,
              createdAtMs: 1,
            },
          ],
        });
      }

      if (url.endsWith('/api/v1/finance/deadlines/dl-1/mark-done') && method === 'POST') {
        isPaid = true;
        clpBalance -= 120000;
        totalClp -= 120000;
        return jsonResponse({
          id: 'dl-1',
          isPaid: true,
        });
      }

      if (url.endsWith('/api/v1/finance/recurring')) {
        return jsonResponse({ recurringRules: [], rules: [] });
      }

      if (url.endsWith('/api/v1/finance/budgets')) {
        return jsonResponse({
          budgets: [
            {
              id: 'b-1',
              category: 'Food',
              monthIso: '2026-11',
              limitClp: 40000,
              spentClp: 60000,
              percentUsed: 150,
              isOverBudget: true,
              notes: null,
            },
          ],
        });
      }

      if (url.includes('/api/v1/finance/forecast')) {
        return jsonResponse({
          startingBalanceClp: totalClp,
          startBalanceClp: totalClp,
          currentTotalClp: totalClp,
          days: 30,
          points: [
            {
              dateIso: '2026-11-29',
              projectedTotalClp: totalClp,
              projectedBalanceClp: totalClp,
              deltaClp: 0,
              events: [],
            },
            {
              dateIso: '2026-12-05',
              projectedTotalClp: 430000,
              projectedBalanceClp: 430000,
              deltaClp: -120000,
              events: ['Deadline: Rent Payment (-$120.000)'],
            },
          ],
          timeline: [],
        });
      }

      if (url.endsWith('/api/v1/finance/receipts')) {
        return jsonResponse({
          receipts: [
            {
              id: 'rc-1',
              homeId: 'h1',
              receiptId: 10,
              storeName: 'Lider',
              branchName: 'Providencia',
              folioNumber: 'F-123',
              purchaseDateText: '20/11/2026',
              occurredAtIso: '2026-11-20',
              realTotalClp: 4900,
              globalDiscountClp: 0,
              accountId: 'acc-clp',
              transactionId: 'tx-1',
              items: [
                {
                  receiptItemId: 1,
                  barcodeEan: null,
                  itemName: 'Pan Integral',
                  quantity: 1,
                  unitPriceClp: 2500,
                  discountClp: 0,
                  visibilityMode: 'PUBLIC',
                },
              ],
              importedAtMs: 1,
            },
          ],
        });
      }

      if (url.endsWith('/api/v1/finance/prices')) {
        return jsonResponse({
          priceRecords: [
            {
              id: 'pr-1',
              homeId: 'h1',
              recordId: 1,
              barcodeEan: '7801234567890',
              productName: 'Leche Descremada 1L',
              storeName: 'Lider',
              capturedPriceClp: 1090,
              normalPriceClp: 1290,
              promoMinQty: null,
              promoBundlePriceClp: null,
              unitMeasurePriceText: null,
              isOffer: true,
              offerValidityText: null,
              recordedDateText: '20/11/2026',
              recordedAtMillis: 1,
              importedAtMs: 1,
            },
          ],
        });
      }

      return jsonResponse({});
    });

    vi.stubGlobal('fetch', fetchMock);

    render(<FinanceDashboard />);

    const totalEl = await screen.findByTestId('finance-total-available');
    expect(totalEl).toHaveTextContent('$550.000');

    expect(screen.getByTestId('finance-account-acc-clp')).toHaveTextContent('$455.000');
    expect(screen.getByTestId('finance-account-acc-usd')).toHaveTextContent('100 USD');
    expect(screen.getByTestId('finance-account-acc-usd')).toHaveTextContent('$95.000');

    const dlRow = screen.getByTestId('finance-deadline-dl-1');
    expect(dlRow).toHaveTextContent('Rent Payment');
    expect(dlRow).toHaveTextContent('$120.000');

    expect(screen.getByText('Food')).toBeInTheDocument();
    expect(screen.getByText('150%')).toBeInTheDocument();
    expect(screen.getByTestId('finance-forecast-chart')).toBeInTheDocument();
    expect(screen.getByText(/Leche Descremada 1L/)).toBeInTheDocument();
    expect(screen.getByText(/7801234567890/)).toBeInTheDocument();
    expect(screen.getByText(/Pan Integral/)).toBeInTheDocument();

    // Mark deadline done
    const markBtn = screen.getByRole('button', { name: /Mark Rent Payment done/i });
    fireEvent.click(markBtn);

    await waitFor(() => {
      expect(screen.getByTestId('finance-total-available')).toHaveTextContent('$430.000');
    });
    expect(screen.getByTestId('finance-deadline-dl-1')).toHaveTextContent('Paid');
  });

  it('displays error banner when API returns failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: 'Database unavailable', code: 'INTERNAL_ERROR' }, 500)),
    );

    render(<FinanceDashboard />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Database unavailable');
  });

  it('reconciles stale selected accountId across all forms and Sync MiHogar Receipts when selected account is deleted', async () => {
    let accountsList = [
      {
        id: 'acc-1',
        name: 'Primary Checking',
        type: 'checking',
        currency: 'CLP',
        balance: 200000,
        balanceClp: 200000,
        includeInTotal: true,
        institution: null,
        notes: null,
        updatedAtMs: 1,
      },
      {
        id: 'acc-2',
        name: 'Secondary Savings',
        type: 'savings',
        currency: 'CLP',
        balance: 100000,
        balanceClp: 100000,
        includeInTotal: true,
        institution: null,
        notes: null,
        updatedAtMs: 1,
      },
    ];

    const txPayloads: Array<Record<string, unknown>> = [];
    const importPayloads: Array<Record<string, unknown>> = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';

      if (url.endsWith('/api/v1/finance/accounts') && method === 'GET') {
        return jsonResponse({
          totalAvailableClp: accountsList.reduce((sum, a) => sum + a.balanceClp, 0),
          fxRatesToClp: { CLP: 1, USD: 950, EUR: 1020 },
          accounts: accountsList,
        });
      }
      if (url.startsWith('/api/v1/finance/accounts/') && method === 'DELETE') {
        const delId = url.split('/').pop();
        accountsList = accountsList.filter((a) => a.id !== delId);
        return jsonResponse({ deleted: true, id: delId });
      }
      if (url.endsWith('/api/v1/finance/transactions') && method === 'POST') {
        txPayloads.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        return jsonResponse({ id: 'tx-new' }, 201);
      }
      if (url.endsWith('/api/v1/finance/import/mihogar') && method === 'POST') {
        importPayloads.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        return jsonResponse({
          importedReceipts: 0,
          importedTransactions: 0,
          importedPriceRecords: 0,
          skippedDuplicates: 0,
        });
      }
      if (url.endsWith('/api/v1/finance/transactions')) return jsonResponse({ transactions: [] });
      if (url.endsWith('/api/v1/finance/deadlines')) return jsonResponse({ deadlines: [] });
      if (url.endsWith('/api/v1/finance/recurring')) return jsonResponse({ recurringRules: [], rules: [] });
      if (url.endsWith('/api/v1/finance/budgets')) return jsonResponse({ budgets: [] });
      if (url.includes('/api/v1/finance/forecast')) {
        return jsonResponse({
          startingBalanceClp: 0,
          startBalanceClp: 0,
          currentTotalClp: 0,
          days: 30,
          points: [],
          timeline: [],
        });
      }
      if (url.endsWith('/api/v1/finance/receipts')) return jsonResponse({ receipts: [] });
      if (url.endsWith('/api/v1/finance/prices')) return jsonResponse({ priceRecords: [] });
      return jsonResponse({});
    });

    vi.stubGlobal('fetch', fetchMock);
    render(<FinanceDashboard />);

    await screen.findByTestId('finance-account-acc-1');

    // Select acc-1 in Deadline & Import forms explicitly
    fireEvent.click(screen.getByRole('button', { name: /Deadline/i }));
    fireEvent.change(screen.getByLabelText('Deadline Account'), { target: { value: 'acc-1' } });
    fireEvent.click(screen.getByRole('button', { name: /Import MiHogar/i }));
    fireEvent.change(screen.getByLabelText('Import Target Account'), { target: { value: 'acc-1' } });

    // Delete acc-1 while selected
    fireEvent.click(screen.getByRole('button', { name: 'Delete account Primary Checking' }));
    await waitFor(() => {
      expect(screen.queryByTestId('finance-account-acc-1')).not.toBeInTheDocument();
    });

    // Optional selectors reset to '' and Sync MiHogar Receipts omits deleted accountId
    expect((screen.getByLabelText('Import Target Account') as HTMLSelectElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Sync MiHogar Receipts' }));
    await waitFor(() => {
      expect(importPayloads.length).toBe(1);
    });
    expect(importPayloads[0].accountId).toBeUndefined();

    // Deadline selector reset to ''
    fireEvent.click(screen.getByRole('button', { name: /Deadline/i }));
    expect((screen.getByLabelText('Deadline Account') as HTMLSelectElement).value).toBe('');

    // Recurring & Transaction source selectors reconciled to 'acc-2'
    fireEvent.click(screen.getByRole('button', { name: /^Recurring$/i }));
    expect((screen.getByLabelText('Recurring Account') as HTMLSelectElement).value).toBe('acc-2');

    fireEvent.click(screen.getByRole('button', { name: /Transaction/i }));
    expect((screen.getByLabelText('Source Account') as HTMLSelectElement).value).toBe('acc-2');

    fireEvent.change(screen.getByLabelText('Transaction Amount'), { target: { value: '5000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record Transaction' }));
    await waitFor(() => {
      expect(txPayloads.length).toBe(1);
    });
    expect(txPayloads[0].accountId).toBe('acc-2');
  });

  it('reconciles transfer target account on deletion and avoids source===target', async () => {
    let accountsList = [
      {
        id: 'acc-1',
        name: 'Account One',
        type: 'checking',
        currency: 'CLP',
        balance: 100000,
        balanceClp: 100000,
        includeInTotal: true,
        institution: null,
        notes: null,
        updatedAtMs: 1,
      },
      {
        id: 'acc-2',
        name: 'Account Two',
        type: 'savings',
        currency: 'CLP',
        balance: 100000,
        balanceClp: 100000,
        includeInTotal: true,
        institution: null,
        notes: null,
        updatedAtMs: 1,
      },
      {
        id: 'acc-3',
        name: 'Account Three',
        type: 'cash',
        currency: 'CLP',
        balance: 50000,
        balanceClp: 50000,
        includeInTotal: true,
        institution: null,
        notes: null,
        updatedAtMs: 1,
      },
    ];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/api/v1/finance/accounts') && method === 'GET') {
          return jsonResponse({
            totalAvailableClp: accountsList.reduce((sum, a) => sum + a.balanceClp, 0),
            fxRatesToClp: { CLP: 1 },
            accounts: accountsList,
          });
        }
        if (url.startsWith('/api/v1/finance/accounts/') && method === 'DELETE') {
          const delId = url.split('/').pop();
          accountsList = accountsList.filter((a) => a.id !== delId);
          return jsonResponse({ deleted: true, id: delId });
        }
        if (url.endsWith('/api/v1/finance/transactions')) return jsonResponse({ transactions: [] });
        if (url.endsWith('/api/v1/finance/deadlines')) return jsonResponse({ deadlines: [] });
        if (url.endsWith('/api/v1/finance/recurring')) return jsonResponse({ recurringRules: [], rules: [] });
        if (url.endsWith('/api/v1/finance/budgets')) return jsonResponse({ budgets: [] });
        if (url.includes('/api/v1/finance/forecast')) {
          return jsonResponse({
            startingBalanceClp: 0,
            startBalanceClp: 0,
            currentTotalClp: 0,
            days: 30,
            points: [],
            timeline: [],
          });
        }
        if (url.endsWith('/api/v1/finance/receipts')) return jsonResponse({ receipts: [] });
        if (url.endsWith('/api/v1/finance/prices')) return jsonResponse({ priceRecords: [] });
        return jsonResponse({});
      }),
    );

    render(<FinanceDashboard />);
    await screen.findByTestId('finance-account-acc-1');

    fireEvent.click(screen.getByRole('button', { name: /Transaction/i }));
    fireEvent.change(screen.getByLabelText('Transaction Type'), { target: { value: 'transfer' } });

    expect((screen.getByLabelText('Source Account') as HTMLSelectElement).value).toBe('acc-1');
    expect((screen.getByLabelText('Target Account') as HTMLSelectElement).value).toBe('acc-2');

    // Delete acc-2 (selected as target) while 3 accounts exist -> reconciles to acc-3 (distinct from acc-1)
    fireEvent.click(screen.getByRole('button', { name: 'Delete account Account Two' }));
    await waitFor(() => {
      expect(screen.queryByTestId('finance-account-acc-2')).not.toBeInTheDocument();
    });
    expect((screen.getByLabelText('Source Account') as HTMLSelectElement).value).toBe('acc-1');
    expect((screen.getByLabelText('Target Account') as HTMLSelectElement).value).toBe('acc-3');

    // Now delete acc-1 (only acc-3 remains) -> Source becomes acc-3, Target resets to ''
    fireEvent.click(screen.getByRole('button', { name: 'Delete account Account One' }));
    await waitFor(() => {
      expect(screen.queryByTestId('finance-account-acc-1')).not.toBeInTheDocument();
    });
    expect((screen.getByLabelText('Source Account') as HTMLSelectElement).value).toBe('acc-3');
    expect((screen.getByLabelText('Target Account') as HTMLSelectElement).value).toBe('');
  });

  it('preserves empty optional selections across refresh and resets all selectors when sole account is deleted', async () => {
    let accountsList = [
      {
        id: 'acc-only',
        name: 'Sole Account',
        type: 'checking',
        currency: 'CLP',
        balance: 50000,
        balanceClp: 50000,
        includeInTotal: true,
        institution: null,
        notes: null,
        updatedAtMs: 1,
      },
    ];
    const importPayloads: Array<Record<string, unknown>> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/api/v1/finance/accounts') && method === 'GET') {
          return jsonResponse({
            totalAvailableClp: accountsList.reduce((sum, a) => sum + a.balanceClp, 0),
            fxRatesToClp: { CLP: 1 },
            accounts: accountsList,
          });
        }
        if (url.startsWith('/api/v1/finance/accounts/') && method === 'DELETE') {
          const delId = url.split('/').pop();
          accountsList = accountsList.filter((a) => a.id !== delId);
          return jsonResponse({ deleted: true, id: delId });
        }
        if (url.endsWith('/api/v1/finance/import/mihogar') && method === 'POST') {
          importPayloads.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
          return jsonResponse({
            importedReceipts: 0,
            importedTransactions: 0,
            importedPriceRecords: 0,
            skippedDuplicates: 0,
          });
        }
        if (url.endsWith('/api/v1/finance/transactions')) return jsonResponse({ transactions: [] });
        if (url.endsWith('/api/v1/finance/deadlines')) return jsonResponse({ deadlines: [] });
        if (url.endsWith('/api/v1/finance/recurring')) return jsonResponse({ recurringRules: [], rules: [] });
        if (url.endsWith('/api/v1/finance/budgets')) return jsonResponse({ budgets: [] });
        if (url.includes('/api/v1/finance/forecast')) {
          return jsonResponse({
            startingBalanceClp: 0,
            startBalanceClp: 0,
            currentTotalClp: 0,
            days: 30,
            points: [],
            timeline: [],
          });
        }
        if (url.endsWith('/api/v1/finance/receipts')) return jsonResponse({ receipts: [] });
        if (url.endsWith('/api/v1/finance/prices')) return jsonResponse({ priceRecords: [] });
        return jsonResponse({});
      }),
    );

    render(<FinanceDashboard />);
    await screen.findByTestId('finance-account-acc-only');

    // Optional selectors default to '' and stay '' after refresh
    fireEvent.click(screen.getByRole('button', { name: /Deadline/i }));
    expect((screen.getByLabelText('Deadline Account') as HTMLSelectElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh finance data' }));
    await waitFor(() => {
      expect(screen.getByTestId('finance-total-available')).toHaveTextContent('$50.000');
    });
    expect((screen.getByLabelText('Deadline Account') as HTMLSelectElement).value).toBe('');

    // Delete sole account -> all selectors reset to '' and total is $0
    fireEvent.click(screen.getByRole('button', { name: 'Delete account Sole Account' }));
    await waitFor(() => {
      expect(screen.getByTestId('finance-total-available')).toHaveTextContent('$0');
    });

    fireEvent.click(screen.getByRole('button', { name: /^Transaction$/i }));
    expect((screen.getByLabelText('Source Account') as HTMLSelectElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: /^Recurring$/i }));
    expect((screen.getByLabelText('Recurring Account') as HTMLSelectElement).value).toBe('');

    fireEvent.click(screen.getByRole('button', { name: 'Sync MiHogar Receipts' }));
    await waitFor(() => {
      expect(importPayloads.length).toBe(1);
    });
    expect(importPayloads[0].accountId).toBeUndefined();
  });
});
