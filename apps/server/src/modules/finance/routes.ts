import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { ModuleRouteContext } from '../mihogar/routes.js';
import {
  FinanceDomainError,
  importMihogarFinance,
  listImportedReceipts,
  listPriceRecords,
} from './mihogarImport.js';
import {
  createAccount,
  createBudget,
  createDeadline,
  createRecurringRule,
  createTransaction,
  deleteAccount,
  deleteBudget,
  deleteDeadline,
  deleteRecurringRule,
  deleteTransaction,
  getDashboardSummary,
  getForecast,
  getFxRatesMap,
  listAccounts,
  listBudgets,
  listDeadlines,
  listRecurringRules,
  listTransactions,
  markDoneDeadline,
  processDueRecurringRules,
  runRecurringRuleNow,
  updateAccount,
  updateBudget,
  updateDeadline,
  updateFxRates,
  updateRecurringRule,
} from './service.js';

const accountTypeSchema = z.enum([
  'checking',
  'cash',
  'savings',
  'credit',
  'investment',
  'other',
]);

const createAccountSchema = z.object({
  name: z.string().trim().min(1),
  type: accountTypeSchema.optional(),
  currency: z.string().trim().min(1).max(12).optional(),
  balance: z.number().finite().optional(),
  balanceClp: z.number().finite().optional(),
  exchangeRate: z.number().finite().positive().optional(),
  fxRateToClp: z.number().finite().positive().optional(),
  includeInTotal: z.boolean().optional(),
  institution: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
});

const updateAccountSchema = z.object({
  name: z.string().trim().min(1).optional(),
  type: accountTypeSchema.optional(),
  currency: z.string().trim().min(1).max(12).optional(),
  balance: z.number().finite().optional(),
  balanceClp: z.number().finite().optional(),
  exchangeRate: z.number().finite().positive().optional(),
  fxRateToClp: z.number().finite().positive().optional(),
  includeInTotal: z.boolean().optional(),
  institution: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
});

const updateFxRatesSchema = z.union([
  z.object({
    currency: z.string().trim().min(1).max(12),
    rateToClp: z.number().finite().positive(),
  }),
  z.object({
    rates: z.record(z.string(), z.number().finite().positive()),
  }),
  z.object({
    fxRatesToClp: z.record(z.string(), z.number().finite().positive()),
  }),
]);

const createTransactionSchema = z.object({
  accountId: z.string().trim().min(1),
  targetAccountId: z.string().trim().min(1).nullable().optional(),
  toAccountId: z.string().trim().min(1).nullable().optional(),
  type: z.enum(['income', 'expense', 'transfer']),
  amount: z.number().finite().positive(),
  currency: z.string().trim().min(1).max(12).optional(),
  exchangeRate: z.number().finite().positive().optional(),
  fxRateToClp: z.number().finite().positive().optional(),
  category: z.string().optional(),
  description: z.string().optional(),
  occurredAtIso: z.string().optional(),
  sourceRef: z.string().nullable().optional(),
});

const createDeadlineSchema = z.object({
  title: z.string().trim().min(1),
  amount: z.number().finite().positive().optional(),
  amountClp: z.number().finite().positive().optional(),
  currency: z.string().trim().min(1).max(12).optional(),
  exchangeRate: z.number().finite().positive().optional(),
  fxRateToClp: z.number().finite().positive().optional(),
  dueDateIso: z.string().trim().min(1),
  accountId: z.string().optional(),
  category: z.string().optional(),
  notes: z.string().nullable().optional(),
});

const updateDeadlineSchema = z.object({
  title: z.string().trim().min(1).optional(),
  amount: z.number().finite().positive().optional(),
  amountClp: z.number().finite().positive().optional(),
  currency: z.string().trim().min(1).max(12).optional(),
  exchangeRate: z.number().finite().positive().optional(),
  fxRateToClp: z.number().finite().positive().optional(),
  dueDateIso: z.string().trim().min(1).optional(),
  accountId: z.string().optional(),
  category: z.string().optional(),
  notes: z.string().nullable().optional(),
});

const markDoneSchema = z
  .object({
    accountId: z.string().trim().min(1).optional(),
    exchangeRate: z.number().finite().positive().optional(),
    fxRateToClp: z.number().finite().positive().optional(),
  })
  .optional();

const intervalUnitSchema = z.enum(['daily', 'weekly', 'monthly', 'yearly']);
const frequencySchema = z.enum(['daily', 'weekly', 'biweekly', 'monthly', 'yearly', 'custom']);

const createRecurringSchema = z.object({
  title: z.string().trim().min(1),
  type: z.enum(['income', 'expense']),
  amount: z.number().finite().positive().optional(),
  amountClp: z.number().finite().positive().optional(),
  currency: z.string().trim().min(1).max(12).optional(),
  accountId: z.string().trim().min(1),
  category: z.string().optional(),
  intervalUnit: intervalUnitSchema.optional(),
  intervalCount: z.number().int().min(1).optional(),
  anchorDay: z.number().int().min(1).max(31).optional(),
  frequency: frequencySchema.optional(),
  nextRunDateIso: z.string().optional(),
  nextDueDateIso: z.string().optional(),
  isActive: z.boolean().optional(),
});

const updateRecurringSchema = z.object({
  title: z.string().trim().min(1).optional(),
  type: z.enum(['income', 'expense']).optional(),
  amount: z.number().finite().positive().optional(),
  amountClp: z.number().finite().positive().optional(),
  currency: z.string().trim().min(1).max(12).optional(),
  accountId: z.string().trim().min(1).optional(),
  category: z.string().optional(),
  intervalUnit: intervalUnitSchema.optional(),
  intervalCount: z.number().int().min(1).optional(),
  anchorDay: z.number().int().min(1).max(31).optional(),
  frequency: frequencySchema.optional(),
  nextRunDateIso: z.string().optional(),
  nextDueDateIso: z.string().optional(),
  isActive: z.boolean().optional(),
});

const createBudgetSchema = z.object({
  category: z.string().trim().min(1),
  monthIso: z.string().trim().optional(),
  month: z.string().trim().optional(),
  period: z.string().trim().optional(),
  limitClp: z.number().finite().positive(),
  alertThresholdPct: z.number().finite().min(1).max(100).optional(),
  notes: z.string().nullable().optional(),
});

const updateBudgetSchema = z.object({
  category: z.string().trim().min(1).optional(),
  monthIso: z.string().trim().optional(),
  month: z.string().trim().optional(),
  period: z.string().trim().optional(),
  limitClp: z.number().finite().positive().optional(),
  alertThresholdPct: z.number().finite().min(1).max(100).optional(),
  notes: z.string().nullable().optional(),
});

const receiptItemSchema = z.object({
  receiptItemId: z.number(),
  receiptId: z.number(),
  ownerUserId: z.string().optional().default(''),
  barcodeEan: z.string().nullable().optional().default(null),
  realItemName: z.string(),
  quantity: z.number().optional().default(1),
  realUnitPriceClp: z.number(),
  discountClp: z.number().optional().default(0),
  visibilityMode: z.string().optional().default('PUBLIC'),
  apparentItemName: z.string().nullable().optional().default(null),
  apparentUnitPriceClp: z.number().nullable().optional().default(null),
});

const pastReceiptSchema = z.object({
  receiptId: z.number(),
  homeId: z.string().optional().default('home_default'),
  storeName: z.string().optional().default('Lider'),
  branchName: z.string().optional().default(''),
  folioNumber: z.string().optional().default(''),
  purchaseDateText: z.string().optional().default(''),
  buyerUserId: z.string().optional().default(''),
  realTotalClp: z.number().optional().default(0),
  globalDiscountClp: z.number().optional().default(0),
  items: z.array(receiptItemSchema).optional().default([]),
  updatedAtMillis: z.number().optional().default(0),
});

const priceRecordSchema = z.object({
  recordId: z.number(),
  homeId: z.string().optional().default('home_default'),
  barcodeEan: z.string().nullable().optional().default(null),
  productName: z.string(),
  storeName: z.string().optional().default('Lider'),
  capturedPriceClp: z.number(),
  normalPriceClp: z.number().nullable().optional().default(null),
  promoMinQty: z.number().nullable().optional().default(null),
  promoBundlePriceClp: z.number().nullable().optional().default(null),
  unitMeasurePriceText: z.string().nullable().optional().default(null),
  isOffer: z.boolean().optional().default(false),
  offerValidityText: z.string().nullable().optional().default(null),
  capturedByUserId: z.string().optional().default(''),
  recordedDateText: z.string().optional().default(''),
  recordedAtMillis: z.number().optional().default(0),
});

const importMihogarSchema = z
  .object({
    accountId: z.string().nullable().optional(),
    homeId: z.string().nullable().optional(),
    category: z.string().optional(),
    createTransactions: z.boolean().optional(),
    receiptIds: z.array(z.union([z.number(), z.string()])).optional(),
    pastReceipts: z.array(pastReceiptSchema).optional(),
    priceRecords: z.array(priceRecordSchema).optional(),
  })
  .optional();

function sendValidationError(reply: FastifyReply, err: z.ZodError) {
  const first = err.issues[0];
  const msg = first ? `${first.path.join('.') || 'body'}: ${first.message}` : 'Invalid request payload';
  return reply.code(400).send({ error: msg, code: 'VALIDATION_ERROR' });
}

export async function financeRoutes(
  fastify: FastifyInstance,
  opts: ModuleRouteContext,
): Promise<void> {
  const { db } = opts;

  fastify.setErrorHandler((err, _request, reply) => {
    if (err instanceof FinanceDomainError) {
      return reply.code(err.statusCode).send({ error: err.message, code: err.code });
    }
    throw err;
  });

  fastify.get('/health', async (_request, reply) => {
    return reply.send({ ok: true, module: 'finance', milestone: 'M4' });
  });

  fastify.get('/summary', async (_request, reply) => {
    return reply.send(getDashboardSummary(db));
  });

  fastify.get('/fx-rates', async (_request, reply) => {
    return reply.send({ fxRatesToClp: getFxRatesMap(db) });
  });

  fastify.put('/fx-rates', async (request, reply) => {
    const parsed = updateFxRatesSchema.safeParse(request.body);
    if (!parsed.success) return sendValidationError(reply, parsed.error);

    const data = parsed.data;
    let updates: Record<string, number>;
    if ('currency' in data) {
      updates = { [data.currency]: data.rateToClp };
    } else if ('rates' in data) {
      updates = data.rates;
    } else {
      updates = data.fxRatesToClp;
    }
    const fxRatesToClp = updateFxRates(db, updates);
    return reply.send({ fxRatesToClp });
  });

  // Accounts
  fastify.get('/accounts', async (_request, reply) => {
    return reply.send(listAccounts(db));
  });

  fastify.post('/accounts', async (request, reply) => {
    const parsed = createAccountSchema.safeParse(request.body);
    if (!parsed.success) return sendValidationError(reply, parsed.error);
    const account = createAccount(db, parsed.data);
    return reply.code(201).send({ ...account, account });
  });

  const handleAccountUpdate = async (
    id: string,
    body: unknown,
    reply: FastifyReply,
  ) => {
    const parsed = updateAccountSchema.safeParse(body);
    if (!parsed.success) return sendValidationError(reply, parsed.error);
    const account = updateAccount(db, id, parsed.data);
    return reply.send({ ...account, account });
  };

  fastify.patch<{ Params: { id: string } }>('/accounts/:id', async (request, reply) => {
    return handleAccountUpdate(request.params.id, request.body, reply);
  });

  fastify.put<{ Params: { id: string } }>('/accounts/:id', async (request, reply) => {
    return handleAccountUpdate(request.params.id, request.body, reply);
  });

  fastify.delete<{ Params: { id: string } }>('/accounts/:id', async (request, reply) => {
    deleteAccount(db, request.params.id);
    return reply.send({ deleted: true, id: request.params.id });
  });

  // Transactions
  fastify.get<{
    Querystring: {
      accountId?: string;
      type?: string;
      category?: string;
      from?: string;
      to?: string;
      limit?: string;
    };
  }>('/transactions', async (request, reply) => {
    const limitNum = request.query.limit ? Number(request.query.limit) : undefined;
    const transactions = listTransactions(db, {
      accountId: request.query.accountId,
      type: request.query.type,
      category: request.query.category,
      from: request.query.from,
      to: request.query.to,
      limit: limitNum,
    });
    return reply.send({ transactions });
  });

  fastify.post('/transactions', async (request, reply) => {
    const parsed = createTransactionSchema.safeParse(request.body);
    if (!parsed.success) return sendValidationError(reply, parsed.error);
    const transaction = createTransaction(db, parsed.data);
    return reply.code(201).send({ ...transaction, transaction });
  });

  fastify.delete<{ Params: { id: string } }>('/transactions/:id', async (request, reply) => {
    deleteTransaction(db, request.params.id);
    return reply.send({ deleted: true, id: request.params.id });
  });

  // MiHogar Receipt & Price Record Import
  fastify.post('/import/mihogar', async (request, reply) => {
    const parsed = importMihogarSchema.safeParse(request.body ?? {});
    if (!parsed.success) return sendValidationError(reply, parsed.error);
    const result = importMihogarFinance(db, parsed.data ?? {});
    return reply.send(result);
  });

  fastify.get<{ Querystring: { barcodeEan?: string; storeName?: string; q?: string } }>(
    '/prices',
    async (request, reply) => {
      const priceRecords = listPriceRecords(db, {
        barcodeEan: request.query.barcodeEan,
        storeName: request.query.storeName,
        q: request.query.q,
      });
      return reply.send({ priceRecords });
    },
  );

  fastify.get('/receipts', async (_request, reply) => {
    return reply.send({ receipts: listImportedReceipts(db) });
  });

  // Payment Deadlines
  fastify.get<{ Querystring: { isPaid?: string; from?: string; to?: string } }>(
    '/deadlines',
    async (request, reply) => {
      let isPaid: boolean | undefined;
      if (request.query.isPaid === 'true' || request.query.isPaid === '1') isPaid = true;
      else if (request.query.isPaid === 'false' || request.query.isPaid === '0') isPaid = false;

      const deadlines = listDeadlines(db, {
        isPaid,
        from: request.query.from,
        to: request.query.to,
      });
      return reply.send({ deadlines });
    },
  );

  fastify.post('/deadlines', async (request, reply) => {
    const parsed = createDeadlineSchema.safeParse(request.body);
    if (!parsed.success) return sendValidationError(reply, parsed.error);
    const deadline = createDeadline(db, parsed.data);
    return reply.code(201).send({ ...deadline, deadline });
  });

  const handleDeadlineUpdate = async (
    id: string,
    body: unknown,
    reply: FastifyReply,
  ) => {
    const parsed = updateDeadlineSchema.safeParse(body);
    if (!parsed.success) return sendValidationError(reply, parsed.error);
    const deadline = updateDeadline(db, id, parsed.data);
    return reply.send({ ...deadline, deadline });
  };

  fastify.patch<{ Params: { id: string } }>('/deadlines/:id', async (request, reply) => {
    return handleDeadlineUpdate(request.params.id, request.body, reply);
  });

  fastify.put<{ Params: { id: string } }>('/deadlines/:id', async (request, reply) => {
    return handleDeadlineUpdate(request.params.id, request.body, reply);
  });

  fastify.delete<{ Params: { id: string } }>('/deadlines/:id', async (request, reply) => {
    deleteDeadline(db, request.params.id);
    return reply.send({ deleted: true, id: request.params.id });
  });

  fastify.post<{ Params: { id: string } }>('/deadlines/:id/mark-done', async (request, reply) => {
    const parsed = markDoneSchema.safeParse(request.body ?? undefined);
    if (!parsed.success) return sendValidationError(reply, parsed.error);
    const result = markDoneDeadline(
      db,
      request.params.id,
      parsed.data?.accountId,
      parsed.data?.exchangeRate ?? parsed.data?.fxRateToClp,
    );
    return reply.send({
      ...result.deadline,
      deadline: result.deadline,
      transaction: result.transaction,
      account: result.account,
    });
  });

  // Recurring Payments
  fastify.get('/recurring', async (_request, reply) => {
    const rules = listRecurringRules(db);
    return reply.send({ recurringRules: rules, rules });
  });

  fastify.post('/recurring', async (request, reply) => {
    const parsed = createRecurringSchema.safeParse(request.body);
    if (!parsed.success) return sendValidationError(reply, parsed.error);
    const rule = createRecurringRule(db, parsed.data);
    return reply.code(201).send({ ...rule, rule });
  });

  const handleRecurringUpdate = async (
    id: string,
    body: unknown,
    reply: FastifyReply,
  ) => {
    const parsed = updateRecurringSchema.safeParse(body);
    if (!parsed.success) return sendValidationError(reply, parsed.error);
    const rule = updateRecurringRule(db, id, parsed.data);
    return reply.send({ ...rule, rule });
  };

  fastify.patch<{ Params: { id: string } }>('/recurring/:id', async (request, reply) => {
    return handleRecurringUpdate(request.params.id, request.body, reply);
  });

  fastify.put<{ Params: { id: string } }>('/recurring/:id', async (request, reply) => {
    return handleRecurringUpdate(request.params.id, request.body, reply);
  });

  fastify.delete<{ Params: { id: string } }>('/recurring/:id', async (request, reply) => {
    deleteRecurringRule(db, request.params.id);
    return reply.send({ deleted: true, id: request.params.id });
  });

  fastify.post<{ Params: { id: string } }>('/recurring/:id/run', async (request, reply) => {
    const res = runRecurringRuleNow(db, request.params.id);
    return reply.send(res);
  });

  fastify.post('/recurring/process-due', async (_request, reply) => {
    return reply.send(processDueRecurringRules(db));
  });

  // Budgets
  fastify.get<{ Querystring: { month?: string; monthIso?: string } }>(
    '/budgets',
    async (request, reply) => {
      const budgets = listBudgets(db, request.query.monthIso ?? request.query.month);
      return reply.send({ budgets });
    },
  );

  fastify.post('/budgets', async (request, reply) => {
    const parsed = createBudgetSchema.safeParse(request.body);
    if (!parsed.success) return sendValidationError(reply, parsed.error);
    const budget = createBudget(db, parsed.data);
    return reply.code(201).send({ ...budget, budget });
  });

  fastify.patch<{ Params: { id: string } }>('/budgets/:id', async (request, reply) => {
    const parsed = updateBudgetSchema.safeParse(request.body);
    if (!parsed.success) return sendValidationError(reply, parsed.error);
    const budget = updateBudget(db, request.params.id, parsed.data);
    return reply.send({ ...budget, budget });
  });

  fastify.delete<{ Params: { id: string } }>('/budgets/:id', async (request, reply) => {
    deleteBudget(db, request.params.id);
    return reply.send({ deleted: true, id: request.params.id });
  });

  // Balance Forecasting
  fastify.get<{ Querystring: { days?: string } }>('/forecast', async (request, reply) => {
    let days: number | undefined;
    if (request.query.days !== undefined) {
      const n = Number(request.query.days);
      if (!Number.isInteger(n) || n < 1 || n > 365) {
        return reply.code(400).send({
          error: 'days query parameter must be an integer between 1 and 365',
          code: 'VALIDATION_ERROR',
        });
      }
      days = n;
    }
    return reply.send(getForecast(db, days));
  });
}
