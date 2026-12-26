// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => {
  const state = {
    // Queued select results per table, consumed in query order.
    selectQueues: {} as Record<string, unknown[][]>,
    // Rows inserted per table.
    inserted: {} as Record<string, unknown[]>,
    // When set, the invoices insert returns no row.
    failInvoiceInsert: false,
    // Session ids another invoice claimed first: the claim update skips them.
    claimedElsewhere: new Set<string>(),
    // Fee record ids another invoice claimed first.
    feesClaimedElsewhere: new Set<number>(),
    // Fee record ids a void releases.
    releasedFees: [] as number[],
    // Session ids a void releases.
    releasedSessions: [] as string[],
    paymentTermsDays: 30,
    timeZone: 'UTC',
    // Every update: table and set values.
    updates: [] as Array<{ table: string; set: Record<string, unknown> }>,
  };

  // Tables are tagged objects so the db mock can answer per table.
  // Column references read as '<table>.<column>' strings.
  const table = (name: string) => {
    const columns: Record<string, unknown> = { __table: name };
    return new Proxy(columns, {
      get: (target, prop) => (prop in target ? target[prop as string] : `${name}.${String(prop)}`),
    });
  };

  function selectChain() {
    let tableName = '';
    const chain: Record<string, unknown> = {};
    for (const m of ['where', 'orderBy', 'limit', 'innerJoin', 'leftJoin', 'groupBy', 'for']) {
      chain[m] = vi.fn(() => chain);
    }
    chain['from'] = vi.fn((t: { __table: string }) => {
      tableName = t.__table;
      return chain;
    });
    chain['then'] = (
      onFulfilled?: (v: unknown) => unknown,
      onRejected?: (r: unknown) => unknown,
    ) => {
      const result = state.selectQueues[tableName]?.shift() ?? [];
      return Promise.resolve(result).then(onFulfilled, onRejected);
    };
    return chain;
  }

  function insertChain(t: { __table: string }) {
    let rows: Array<Record<string, unknown>> = [];
    const chain: Record<string, unknown> = {};
    chain['values'] = vi.fn((v: Record<string, unknown> | Array<Record<string, unknown>>) => {
      rows = Array.isArray(v) ? v : [v];
      state.inserted[t.__table] = [...(state.inserted[t.__table] ?? []), ...rows];
      return chain;
    });
    chain['returning'] = vi.fn(() => {
      if (t.__table === 'invoices') {
        return Promise.resolve(
          state.failInvoiceInsert ? [] : rows.map((r) => ({ id: 'inv_1', ...r })),
        );
      }
      return Promise.resolve(rows.map((r, i) => ({ id: i + 1, ...r })));
    });
    return chain;
  }

  // The ids of the first inArray condition inside a where clause.
  function inArrayIds(where: unknown): string[] {
    if (where == null || typeof where !== 'object') return [];
    const node = where as { inArray?: string[]; and?: unknown[] };
    if (node.inArray != null) return node.inArray;
    for (const child of node.and ?? []) {
      const ids = inArrayIds(child);
      if (ids.length > 0) return ids;
    }
    return [];
  }

  function updateChain(t: { __table: string }) {
    let whereArg: unknown;
    const chain: Record<string, unknown> = {};
    chain['set'] = vi.fn((v: Record<string, unknown>) => {
      state.updates.push({ table: t.__table, set: v });
      return chain;
    });
    chain['where'] = vi.fn((w: unknown) => {
      whereArg = w;
      return chain;
    });
    chain['returning'] = vi.fn(() => {
      if (t.__table === 'chargingSessions') {
        const ids = inArrayIds(whereArg);
        // The void release has no inArray: it returns the sessions it released.
        if (ids.length === 0) return Promise.resolve(state.releasedSessions.map((id) => ({ id })));
        return Promise.resolve(
          ids.filter((id) => !state.claimedElsewhere.has(id)).map((id) => ({ id })),
        );
      }
      return Promise.resolve(state.selectQueues['update']?.shift() ?? []);
    });
    chain['then'] = (onFulfilled?: (v: unknown) => unknown, onRejected?: (r: unknown) => unknown) =>
      Promise.resolve(undefined).then(onFulfilled, onRejected);
    return chain;
  }

  return { state, table, selectChain, insertChain, updateChain };
});

/** What the payments say when the invoice claims its sessions, as they said when it was built. */
function paid(sessionId: string, status: string, capturedCents: number) {
  return { sessionId, status, capturedCents };
}

function queue(tableName: string, ...results: unknown[][]): void {
  h.state.selectQueues[tableName] = [...(h.state.selectQueues[tableName] ?? []), ...results];
}

const { announceInvoiceChange, announceLedgerChange } = vi.hoisted(() => ({
  announceInvoiceChange: vi.fn(),
  announceLedgerChange: vi.fn(),
}));
vi.mock('@evtivity/database', () => {
  const db = {
    select: vi.fn(() => h.selectChain()),
    insert: vi.fn((t: { __table: string }) => h.insertChain(t)),
    update: vi.fn((t: { __table: string }) => h.updateChain(t)),
    execute: vi.fn(() => Promise.resolve([{ value: '42' }])),
    transaction: vi.fn((cb: (tx: unknown) => unknown) => cb(db)),
  };
  return {
    standingPaymentSql: (alias: string) => `STANDING(${alias})`,
    announceInvoiceChange,
    announceLedgerChange,
    db,
    invoices: h.table('invoices'),
    invoiceLineItems: h.table('invoiceLineItems'),
    chargingSessions: h.table('chargingSessions'),
    drivers: h.table('drivers'),
    fleets: h.table('fleets'),
    paymentRecords: h.table('paymentRecords'),
    getCompanyCurrency: vi.fn(() => Promise.resolve('EUR')),
    getInvoicePaymentTermsDays: vi.fn(() => Promise.resolve(h.state.paymentTermsDays)),
    invoiceSnapshots: h.table('invoiceSnapshots'),
    getSystemTimezone: vi.fn(() => Promise.resolve(h.state.timeZone)),
    allocateInvoiceNumber: vi.fn(() =>
      Promise.resolve({ number: 'INV-202606-0042', seriesId: 'ins_1', period: '', value: 42 }),
    ),
    raiseInvoiceIssueAlert: vi.fn(),
    invoiceNumberTakenError: vi.fn((err: { code?: string }) =>
      err.code === '23505'
        ? Object.assign(new Error('taken'), { code: 'INVOICE_NUMBER_TAKEN' })
        : null,
    ),
  };
});

const templateMocks = vi.hoisted(() => ({
  revision: {
    id: 'ivr_custom',
    templateId: 'ivt_custom',
    revision: 3,
    document: {
      numbering: {
        invoicePattern: 'RE-{SEQ}',
        creditNotePattern: 'GS-{SEQ}',
        reset: 'never',
        startAt: 1,
      },
    },
    letterheadSha256: null,
  },
  resolveTemplateRevision: vi.fn(),
}));
vi.mock('../invoice-template.service.js', () => ({
  resolveTemplateRevision: templateMocks.resolveTemplateRevision.mockImplementation(() =>
    Promise.resolve(templateMocks.revision),
  ),
}));

const guardMocks = vi.hoisted(() => ({ assertInvoiceRulesMet: vi.fn() }));
vi.mock('../invoice-rules-guard.js', () => guardMocks);

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(),
  and: vi.fn((...conditions: unknown[]) => ({ and: conditions })),
  sql: Object.assign(vi.fn(), { raw: vi.fn(), join: vi.fn() }),
  isNull: vi.fn(),
  isNotNull: vi.fn(),
  gte: vi.fn(),
  lt: vi.fn(),
  lte: vi.fn(),
  asc: vi.fn(),
  ne: vi.fn(),
  inArray: vi.fn((_column: unknown, ids: string[]) => ({ inArray: ids })),
}));

vi.mock('@evtivity/payments', () => ({
  claimFeeRecordsForInvoice: vi.fn((_tx: unknown, ids: number[]) =>
    Promise.resolve(ids.filter((id) => !h.state.feesClaimedElsewhere.has(id))),
  ),
  releaseInvoiceFeeRecords: vi.fn(() => Promise.resolve(h.state.releasedFees)),
}));

const snapshotMocks = vi.hoisted(() => ({
  writeIssueSnapshot: vi.fn(() => Promise.resolve({})),
  loadInvoiceSnapshot: vi.fn(() => Promise.resolve(null)),
}));
vi.mock('../invoice-snapshot.js', () => snapshotMocks);
const einvoiceMocks = vi.hoisted(() => ({
  generateIssuedEInvoice: vi.fn(() => Promise.resolve('stored')),
  decidedEInvoiceFormat: (s: { einvoice?: { format: string; reason?: string } | null } | null) =>
    s?.einvoice != null && s.einvoice.reason !== 'not_applicable' ? s.einvoice.format : null,
}));
vi.mock('../einvoice-store.js', () => einvoiceMocks);
// The payment ledger: a paid invoice is inserted issued and moved to paid with its
// provider payment by allocateProviderPayment (integration 217 covers the ledger).
const ledgerMocks = vi.hoisted(() => ({
  SYSTEM_LEDGER_ACTOR: { actor: 'system' },
  allocateProviderPayment: vi.fn(
    (_tx: unknown, invoice: Record<string, unknown>, receivedAt: Date) =>
      Promise.resolve({
        invoice: { ...invoice, status: 'paid', paidAt: receivedAt },
        audit: [],
      }),
  ),
  payInvoiceOutstanding: vi.fn(),
  writeLedgerAudit: vi.fn(() => Promise.resolve()),
}));
vi.mock('../invoice-payment.service.js', () => ledgerMocks);
// The seller is in Germany, so the French bill-to fleets of these tests are cross-border.
vi.mock('../invoice-reverse-charge.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../invoice-reverse-charge.js')>();
  return {
    ...actual,
    reverseChargeAtIssue: vi.fn((_tx: unknown, requested: boolean, buyerCountry: string | null) =>
      Promise.resolve(actual.decideReverseCharge({ requested, buyerCountry, sellerCountry: 'DE' })),
    ),
  };
});

const sessionDetailMocks = vi.hoisted(() => ({
  loadSessionDetails: vi.fn(() => Promise.resolve(new Map())),
}));
vi.mock('../invoice-line-sessions.js', () => sessionDetailMocks);

vi.mock('../company-currency.js', () => ({
  inCompanyCurrency: vi.fn(),
  sessionCurrencySql: vi.fn(),
}));

import {
  calculateSessionCost,
  calculateSplitSessionCost,
  chargedCostBreakdown,
  toSessionCostBreakdown,
} from '@evtivity/lib';
import type { TariffInput, TaxBasis } from '@evtivity/lib';
import { inArray, isNull, sql } from 'drizzle-orm';
import { allocateInvoiceNumber, chargingSessions, db, paymentRecords } from '@evtivity/database';
import { claimFeeRecordsForInvoice, releaseInvoiceFeeRecords } from '@evtivity/payments';
import {
  createSessionInvoice,
  createAggregatedInvoice,
  getInvoice,
  voidInvoice,
  markInvoicePaid,
  isSessionCollected,
  invoiceStatusFor,
  insertInvoice,
} from '../invoice.service.js';

const ENDED = new Date('2026-06-04T11:00:00Z');

/** The SQL fragments the service module built at import, before any mock reset. */
const sqlTextsAtImport = vi
  .mocked(sql)
  .mock.calls.map((call) => (Array.isArray(call[0]) ? call[0].join('?') : ''));

/** The SQL fragments built since the last mock reset. */
function sqlTextsSinceReset(): string[] {
  return vi.mocked(sql).mock.calls.map((call) => (Array.isArray(call[0]) ? call[0].join('?') : ''));
}

function tariff(pricePerKwh: string, taxRate: string, extra: Partial<TariffInput> = {}) {
  return {
    pricePerKwh,
    pricePerMinute: null,
    pricePerSession: null,
    idleFeePricePerMinute: null,
    reservationFeePerMinute: null,
    taxRate,
    ...extra,
  };
}

/** The breakdown session-pricing stores for a single-tariff session, as read back from jsonb. */
function stored(
  t: TariffInput,
  energyWh: number,
  holdingMinutes = 0,
  basis: TaxBasis = 'net',
): unknown {
  return JSON.parse(
    JSON.stringify(
      toSessionCostBreakdown(calculateSessionCost(t, energyWh, 60, 0, 0, holdingMinutes, basis)),
    ),
  ) as unknown;
}

/** The breakdown stored for a split session: 10 kWh at 19%, then 5 kWh at 7%. */
function storedSplit(): unknown {
  return toSessionCostBreakdown(
    calculateSplitSessionCost(
      [
        {
          tariff: tariff('0.30', '0.19'),
          durationMinutes: 30,
          energyDeliveredWh: 10_000,
          idleMinutes: 0,
          isFirstSegment: true,
        },
        {
          tariff: tariff('0.30', '0.07'),
          durationMinutes: 30,
          energyDeliveredWh: 5_000,
          idleMinutes: 0,
          isFirstSegment: false,
        },
      ],
      0,
    ),
  );
}

function session(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'ses_1',
    driverId: 'drv_1',
    energyDeliveredWh: '10000',
    endedAt: ENDED,
    tariffTaxRate: '0.19',
    // 10 kWh at 0.30 net, 19%: 300 + 57.
    costBreakdown: stored(tariff('0.30', '0.19'), 10_000),
    finalCostCents: 357,
    currency: 'EUR',
    status: 'completed',
    ...overrides,
  };
}

type LineRow = {
  description: string;
  totalCents: number;
  taxCents: number;
  taxRate: string;
  metadata: Record<string, unknown>;
  sessionId: string | null;
  paymentRecordId?: number | null;
};

function insertedLines(): LineRow[] {
  return (h.state.inserted['invoiceLineItems'] ?? []) as LineRow[];
}

function insertedInvoice(): Record<string, number | string> {
  return (h.state.inserted['invoices'] ?? [])[0] as Record<string, number | string>;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.state.selectQueues = {};
  h.state.inserted = {};
  h.state.failInvoiceInsert = false;
  h.state.claimedElsewhere = new Set();
  h.state.feesClaimedElsewhere = new Set();
  h.state.releasedFees = [];
  h.state.releasedSessions = [];
  h.state.updates = [];
  h.state.paymentTermsDays = 30;
  h.state.timeZone = 'UTC';
});

function sessionClaims(): Array<Record<string, unknown>> {
  return h.state.updates.filter((u) => u.table === 'chargingSessions').map((u) => u.set);
}

describe('createSessionInvoice', () => {
  it('bills each stored component at its rate and totals the charged amount', async () => {
    // 10 kWh at 0.30 = 300, session fee 100: subtotal 400, tax round(76) = 76.
    queue('chargingSessions', [
      session({
        costBreakdown: stored(tariff('0.30', '0.19', { pricePerSession: '1.00' }), 10_000),
        finalCostCents: 476,
      }),
    ]);

    await createSessionInvoice('ses_1');

    expect(
      insertedLines().map((l) => [l.metadata['kind'], l.totalCents, l.taxCents, l.taxRate]),
    ).toEqual([
      ['energy', 300, 57, '0.19'],
      ['sessionFee', 100, 19, '0.19'],
    ]);
    expect(insertedInvoice()).toMatchObject({
      subtotalCents: 400,
      taxCents: 76,
      totalCents: 476,
      currency: 'EUR',
      driverId: 'drv_1',
    });
  });

  it('writes the snapshot in the issue transaction and copies the session details onto the lines', async () => {
    const details = {
      siteName: 'Depot',
      stationName: 'CS-1',
      unitName: null,
      evseId: 1,
      connectorId: 1,
      tokenLabel: 'Fleet card 7',
      driverName: 'Jana Weber',
      startedAt: '2026-06-01T08:00:00.000Z',
      endedAt: '2026-06-01T09:00:00.000Z',
      durationSeconds: 3600,
      energyWh: 10000,
      pricePerKwh: '0.30',
      transactionId: 'tx-1',
      tariffId: 'trf_1',
      tariffName: 'Standard',
      components: { energy: 300, idleFee: 40 },
    };
    sessionDetailMocks.loadSessionDetails.mockResolvedValueOnce(new Map([['ses_1', details]]));
    queue('chargingSessions', [session()]);

    await createSessionInvoice('ses_1');

    expect(insertedLines()[0]?.metadata['session']).toEqual(details);
    expect(snapshotMocks.writeIssueSnapshot).toHaveBeenCalledTimes(1);
    expect(snapshotMocks.writeIssueSnapshot).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        driverId: 'drv_1',
        sessionIds: ['ses_1'],
        status: 'issued',
        revision: templateMocks.revision,
      }),
    );
  });

  it('checks the invoice rules on the revision, the snapshot and the new invoice', async () => {
    snapshotMocks.writeIssueSnapshot.mockResolvedValueOnce({
      language: 'de',
      seller: { country: 'DE' },
    });
    queue('chargingSessions', [session()]);

    const { invoice, lineItems } = await createSessionInvoice('ses_1');

    expect(guardMocks.assertInvoiceRulesMet).toHaveBeenCalledTimes(1);
    expect(guardMocks.assertInvoiceRulesMet).toHaveBeenCalledWith({
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      templateRevisionId: 'ivr_custom',
      document: templateMocks.revision.document,
      snapshot: { language: 'de', seller: { country: 'DE' } },
      invoice,
      lines: lineItems,
    });
  });

  it('fails the invoice when the template misses a required rules item', async () => {
    guardMocks.assertInvoiceRulesMet.mockImplementationOnce(() => {
      throw new Error('rules missing');
    });
    queue('chargingSessions', [session()]);

    await expect(createSessionInvoice('ses_1')).rejects.toThrow('rules missing');
  });

  it('fails the invoice when the snapshot cannot be written', async () => {
    snapshotMocks.writeIssueSnapshot.mockRejectedValueOnce(new Error('settings read failed'));
    queue('chargingSessions', [session()]);

    await expect(createSessionInvoice('ses_1')).rejects.toThrow('settings read failed');
  });

  it('no longer adds a separate tax line item', async () => {
    queue('chargingSessions', [session()]);

    await createSessionInvoice('ses_1');

    expect(insertedLines().map((l) => l.description)).toEqual(['Energy charge']);
  });

  it('bills the stored reservation holding fee', async () => {
    // Held 10 minutes at 0.10: 100 net, 19 tax.
    queue('chargingSessions', [
      session({
        costBreakdown: stored(
          tariff('0.30', '0.19', { reservationFeePerMinute: '0.10' }),
          10_000,
          10,
        ),
        finalCostCents: 357 + 119,
      }),
    ]);

    await createSessionInvoice('ses_1');

    expect(insertedLines().map((l) => [l.metadata['kind'], l.totalCents, l.taxCents])).toEqual([
      ['energy', 300, 57],
      ['reservationFee', 100, 19],
    ]);
    expect(insertedInvoice()['totalCents']).toBe(476);
  });

  it('itemizes a split session per segment at each segment rate', async () => {
    // Segment 1: 10 kWh at 0.30, 19% -> 300 + 57. Segment 2: 5 kWh at 0.30, 7% -> 150 + 11.
    queue('chargingSessions', [session({ costBreakdown: storedSplit(), finalCostCents: 518 })]);

    await createSessionInvoice('ses_1');

    expect(
      insertedLines().map((l) => [l.description, l.metadata, l.totalCents, l.taxCents, l.taxRate]),
    ).toEqual([
      ['Segment 1 energy charge', { kind: 'energy', segment: 1 }, 300, 57, '0.19'],
      ['Segment 2 energy charge', { kind: 'energy', segment: 2 }, 150, 11, '0.07'],
    ]);
    expect(insertedInvoice()).toMatchObject({ subtotalCents: 450, taxCents: 68, totalCents: 518 });
  });

  it('bills a split session with one rate at the tax the session charged for that rate', async () => {
    // Three segments of 1 kWh at 0.33, 19%: 33 net each. Tax rounded once on
    // 99: 18.81 -> 19 (per segment it was 6 + 6 + 6 = 18). The lines carry
    // the session's shares of it: 6.27 each, so 7, 6, 6.
    const segment = (first: boolean) => ({
      tariff: tariff('0.33', '0.19'),
      durationMinutes: 20,
      energyDeliveredWh: 1_000,
      idleMinutes: 0,
      isFirstSegment: first,
    });
    const breakdown = toSessionCostBreakdown(
      calculateSplitSessionCost([segment(true), segment(false), segment(false)], 0),
    );
    expect(breakdown.taxLines).toEqual([{ taxRate: 0.19, netCents: 99, taxCents: 19 }]);
    queue('chargingSessions', [session({ costBreakdown: breakdown, finalCostCents: 118 })]);

    await createSessionInvoice('ses_1');

    expect(insertedLines().map((l) => [l.metadata['segment'], l.totalCents, l.taxCents])).toEqual([
      [1, 33, 7],
      [2, 33, 6],
      [3, 33, 6],
    ]);
    expect(insertedInvoice()).toMatchObject({ subtotalCents: 99, taxCents: 19, totalCents: 118 });
  });

  it('prints gross-basis lines whose net plus tax is each gross amount charged', async () => {
    // Gross prices: 10 kWh at 0.357 = 357, session fee 1.19 = 119. 476 gross, 400 net.
    queue('chargingSessions', [
      session({
        costBreakdown: stored(
          tariff('0.357', '0.19', { pricePerSession: '1.19' }),
          10_000,
          0,
          'gross',
        ),
        finalCostCents: 476,
      }),
    ]);

    await createSessionInvoice('ses_1');

    expect(
      insertedLines().map((l) => [l.metadata['kind'], l.totalCents + l.taxCents, l.taxCents]),
    ).toEqual([
      ['energy', 357, 57],
      ['sessionFee', 119, 19],
    ]);
    expect(insertedInvoice()).toMatchObject({ subtotalCents: 400, taxCents: 76, totalCents: 476 });
  });

  it('writes one line per rate for a breakdown without components (backfilled sessions)', async () => {
    queue('chargingSessions', [
      session({ costBreakdown: chargedCostBreakdown(400, 0.19, 'net'), finalCostCents: 400 }),
    ]);

    await createSessionInvoice('ses_1');

    expect(insertedLines()).toHaveLength(1);
    expect(insertedLines()[0]).toMatchObject({
      totalCents: 336,
      taxCents: 64,
      taxRate: '0.19',
      metadata: { kind: 'session', sessionDate: '2026-06-04', energyWh: 10_000 },
    });
    expect(insertedInvoice()).toMatchObject({ subtotalCents: 336, taxCents: 64, totalCents: 400 });
  });

  it('splits the charged amount at the snapshot rate when no breakdown is stored for it', async () => {
    // The stored breakdown is for 357, the session was charged 400.
    queue('chargingSessions', [session({ finalCostCents: 400 })]);

    await createSessionInvoice('ses_1');

    expect(insertedLines().map((l) => [l.taxRate, l.totalCents, l.taxCents])).toEqual([
      ['0.19', 336, 64],
    ]);
    expect(insertedInvoice()['totalCents']).toBe(400);
  });

  it('bills a session without a tariff as one untaxed line', async () => {
    queue('chargingSessions', [
      session({
        tariffTaxRate: null,
        costBreakdown: chargedCostBreakdown(1500, 0, 'net'),
        finalCostCents: 1500,
      }),
    ]);

    await createSessionInvoice('ses_1');

    expect(insertedLines()).toHaveLength(1);
    expect(insertedLines()[0]).toMatchObject({ totalCents: 1500, taxCents: 0, taxRate: '0' });
    expect(insertedInvoice()).toMatchObject({ subtotalCents: 1500, taxCents: 0, totalCents: 1500 });
  });

  it('keeps one zero line for a session charged nothing', async () => {
    queue('chargingSessions', [
      session({
        energyDeliveredWh: '0',
        costBreakdown: chargedCostBreakdown(0, 0.19, 'net'),
        finalCostCents: 0,
      }),
    ]);

    await createSessionInvoice('ses_1');

    expect(insertedLines()).toHaveLength(1);
    expect(insertedLines()[0]).toMatchObject({ totalCents: 0, taxCents: 0 });
  });

  it('is paid when the session was captured for its final cost', async () => {
    queue('chargingSessions', [session({ paymentStatus: 'captured', paymentCapturedCents: 357 })]);
    queue('paymentRecords', [paid('ses_1', 'captured', 357)]);

    await createSessionInvoice('ses_1');

    expect(insertedInvoice()['status']).toBe('issued');
    expect(ledgerMocks.allocateProviderPayment).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      insertedInvoice()['issuedAt'],
    );
  });

  it('is built again when the payment went through while it was made', async () => {
    queue(
      'chargingSessions',
      [session({ paymentStatus: 'pre_authorized', paymentCapturedCents: null })],
      // The lock of the session.
      [],
      [session({ paymentStatus: 'captured', paymentCapturedCents: 357 })],
    );
    queue('paymentRecords', [paid('ses_1', 'captured', 357)], [paid('ses_1', 'captured', 357)]);

    await createSessionInvoice('ses_1');

    // Paid by the credit card: nothing is asked for a second time.
    expect(ledgerMocks.allocateProviderPayment).toHaveBeenCalledTimes(1);
  });

  it('asks to try again when the payments change every time', async () => {
    const read = session({ paymentStatus: 'pre_authorized', paymentCapturedCents: null });
    queue('chargingSessions', [read], [], [read], [], [read], []);
    const now = [paid('ses_1', 'captured', 357)];
    queue('paymentRecords', now, now, now);

    await expect(createSessionInvoice('ses_1')).rejects.toMatchObject({
      statusCode: 409,
      code: 'INVOICE_PAYMENTS_CHANGED',
      message: 'The payments of these sessions just changed. Try again.',
    });
    expect(ledgerMocks.allocateProviderPayment).not.toHaveBeenCalled();
  });

  it('is issued when the session has no payment record', async () => {
    queue('chargingSessions', [session({ paymentStatus: null, paymentCapturedCents: null })]);

    await createSessionInvoice('ses_1');

    expect(insertedInvoice()['status']).toBe('issued');
    expect(ledgerMocks.allocateProviderPayment).not.toHaveBeenCalled();
  });

  it('throws when the session is not found', async () => {
    queue('chargingSessions', []);
    await expect(createSessionInvoice('missing')).rejects.toMatchObject({
      message: 'Session not found',
      statusCode: 404,
      code: 'SESSION_NOT_FOUND',
    });
  });

  it('throws when the session is not completed', async () => {
    queue('chargingSessions', [session({ status: 'active' })]);
    await expect(createSessionInvoice('ses_1')).rejects.toMatchObject({
      message: 'Session is not completed',
      statusCode: 400,
      code: 'INVOICE_CREATION_FAILED',
    });
  });

  it('throws for a session billed to a fleet account (the fleet invoice bills it)', async () => {
    queue('chargingSessions', [session({ billingMode: 'account' })]);
    await expect(createSessionInvoice('ses_1')).rejects.toThrow(
      'Session is billed to a fleet account',
    );
    expect(insertedLines()).toEqual([]);
  });

  it('invoices an account session with a payment record (paid by card)', async () => {
    queue('chargingSessions', [
      session({ billingMode: 'account', paymentStatus: 'captured', paymentCapturedCents: 1190 }),
    ]);
    queue('paymentRecords', [paid('ses_1', 'captured', 1190)]);
    await expect(createSessionInvoice('ses_1')).resolves.toBeDefined();
  });

  it('throws when a completed session has no final cost', async () => {
    queue('chargingSessions', [session({ finalCostCents: null })]);
    await expect(createSessionInvoice('ses_1')).rejects.toThrow('no finalCostCents');
  });

  it('throws when the session is already invoiced', async () => {
    queue('chargingSessions', [session({ invoiceId: 'inv_0' })]);
    await expect(createSessionInvoice('ses_1')).rejects.toMatchObject({
      message: 'Session is already invoiced',
      statusCode: 409,
      code: 'SESSION_ALREADY_INVOICED',
    });
    expect(h.state.inserted['invoices']).toBeUndefined();
  });

  it('decides by the invoice_id claim alone, with no line-item guard', async () => {
    queue('chargingSessions', [session({ invoiceId: null })]);

    await createSessionInvoice('ses_1');

    expect(sessionClaims()).toEqual([{ invoiceId: 'inv_1' }]);
    const texts = [...sqlTextsAtImport, ...sqlTextsSinceReset()];
    expect(texts.some((text) => text.includes('invoice_line_items'))).toBe(false);
  });

  it('claims the session for the invoice in the invoice transaction', async () => {
    queue('chargingSessions', [session()]);

    await createSessionInvoice('ses_1');

    expect(sessionClaims()).toEqual([{ invoiceId: 'inv_1' }]);
  });

  it('allocates the invoice number inside the invoice transaction', async () => {
    queue('chargingSessions', [session()]);

    await createSessionInvoice('ses_1');

    // The counter update runs in the transaction, so a rollback returns the number.
    const transactionStart = vi.mocked(db.transaction).mock.invocationCallOrder[0] ?? 0;
    const allocation = vi.mocked(allocateInvoiceNumber).mock.invocationCallOrder[0] ?? 0;
    expect(vi.mocked(allocateInvoiceNumber).mock.calls[0]?.[1]).toEqual({
      kind: 'invoice',
      numbering: templateMocks.revision.document.numbering,
      issuedAt: expect.any(Date),
      templateRevisionId: templateMocks.revision.id,
    });
    expect(allocation).toBeGreaterThan(transactionStart);
    expect(insertedInvoice()['invoiceNumber']).toBe('INV-202606-0042');
  });

  it("numbers with the numbering of the driver's template revision, read once", async () => {
    queue('chargingSessions', [session()]);

    await createSessionInvoice('ses_1');

    expect(templateMocks.resolveTemplateRevision).toHaveBeenCalledTimes(1);
    expect(templateMocks.resolveTemplateRevision).toHaveBeenCalledWith(expect.anything(), {
      kind: 'driver',
      driverId: 'drv_1',
    });
    const resolved = templateMocks.resolveTemplateRevision.mock.invocationCallOrder[0] ?? 0;
    const allocation = vi.mocked(allocateInvoiceNumber).mock.invocationCallOrder[0] ?? 0;
    expect(resolved).toBeLessThan(allocation);
  });

  it('rolls back when a concurrent invoice claimed the session first', async () => {
    h.state.claimedElsewhere.add('ses_1');
    queue('chargingSessions', [session()]);

    await expect(createSessionInvoice('ses_1')).rejects.toThrow('Session is already invoiced');
    expect(h.state.inserted['invoiceLineItems']).toBeUndefined();
  });

  it('is due after the payment terms setting', async () => {
    h.state.paymentTermsDays = 14;
    queue('chargingSessions', [session()]);

    await createSessionInvoice('ses_1');

    const invoice = h.state.inserted['invoices']?.[0] as { issuedAt: Date; dueAt: Date };
    expect(invoice.dueAt.getTime() - invoice.issuedAt.getTime()).toBe(14 * 24 * 60 * 60 * 1000);
  });

  it('is due on issue with payment terms of 0 days', async () => {
    h.state.paymentTermsDays = 0;
    queue('chargingSessions', [session()]);

    await createSessionInvoice('ses_1');

    const invoice = h.state.inserted['invoices']?.[0] as { issuedAt: Date; dueAt: Date };
    expect(invoice.dueAt).toEqual(invoice.issuedAt);
  });

  it('throws when the invoice insert returns no row', async () => {
    h.state.failInvoiceInsert = true;
    queue('chargingSessions', [session()]);
    await expect(createSessionInvoice('ses_1')).rejects.toThrow('Failed to create invoice');
  });
});

describe('createAggregatedInvoice', () => {
  const start = new Date('2026-06-01T00:00:00Z');
  const end = new Date('2026-06-30T23:59:59Z');

  it('splits each session by its stored tax lines and totals what the driver was charged', async () => {
    queue('chargingSessions', [
      session({
        id: 'ses_a',
        costBreakdown: chargedCostBreakdown(1190, 0.19, 'net'),
        finalCostCents: 1190,
      }),
      session({ id: 'ses_b', costBreakdown: storedSplit(), finalCostCents: 518 }),
      session({
        id: 'ses_c',
        tariffTaxRate: '0',
        costBreakdown: chargedCostBreakdown(250, 0, 'net'),
        finalCostCents: 250,
      }),
    ]);

    await createAggregatedInvoice('drv_1', { startsAt: start, lastInstant: end });

    expect(insertedLines().map((l) => [l.sessionId, l.taxRate, l.totalCents, l.taxCents])).toEqual([
      ['ses_a', '0.19', 1000, 190],
      ['ses_b', '0.07', 150, 11],
      ['ses_b', '0.19', 300, 57],
      ['ses_c', '0', 250, 0],
    ]);
    expect(insertedLines()[0]?.metadata).toEqual({
      kind: 'session',
      sessionDate: '2026-06-04',
      energyWh: 10_000,
    });
    expect(insertedInvoice()).toMatchObject({
      subtotalCents: 1700,
      taxCents: 258,
      totalCents: 1958,
      currency: 'EUR',
    });
  });

  it('claims every session on the invoice once', async () => {
    queue('chargingSessions', [
      session({
        id: 'ses_a',
        costBreakdown: chargedCostBreakdown(1190, 0.19, 'net'),
        finalCostCents: 1190,
      }),
      session({ id: 'ses_b', costBreakdown: storedSplit(), finalCostCents: 518 }),
    ]);

    await createAggregatedInvoice('drv_1', { startsAt: start, lastInstant: end });

    expect(sessionClaims()).toEqual([{ invoiceId: 'inv_1' }]);
    const claimUpdate = vi.mocked(inArray).mock.calls.at(-1);
    expect(claimUpdate?.[1]).toEqual(['ses_a', 'ses_b']);
  });

  it('rolls back when a concurrent invoice claimed one of the sessions', async () => {
    h.state.claimedElsewhere.add('ses_b');
    queue('chargingSessions', [
      session({
        id: 'ses_a',
        costBreakdown: chargedCostBreakdown(1190, 0.19, 'net'),
        finalCostCents: 1190,
      }),
      session({ id: 'ses_b', costBreakdown: storedSplit(), finalCostCents: 518 }),
    ]);

    await expect(
      createAggregatedInvoice('drv_1', { startsAt: start, lastInstant: end }),
    ).rejects.toThrow('Session is already invoiced');
    expect(h.state.inserted['invoiceLineItems']).toBeUndefined();
  });

  it('selects only sessions no invoice has claimed', async () => {
    queue('chargingSessions', [session()]);

    await createAggregatedInvoice('drv_1', { startsAt: start, lastInstant: end });

    expect(vi.mocked(isNull)).toHaveBeenCalledWith(chargingSessions.invoiceId);
  });

  it('claims the reservation fee charges on the invoice', async () => {
    queue('chargingSessions', []);
    queue('paymentRecords', [
      {
        id: 9,
        chargeType: 'reservation_no_show',
        capturedAmountCents: 119,
        taxRate: '0.19',
        createdAt: new Date('2026-06-05T10:00:00Z'),
      },
    ]);

    await createAggregatedInvoice('drv_1', { startsAt: start, lastInstant: end });

    expect(vi.mocked(claimFeeRecordsForInvoice)).toHaveBeenCalledWith(
      expect.anything(),
      [9],
      'inv_1',
    );
    expect(vi.mocked(isNull)).toHaveBeenCalledWith(paymentRecords.invoiceId);
  });

  it('rolls back when a concurrent invoice claimed a reservation fee charge', async () => {
    h.state.feesClaimedElsewhere.add(9);
    queue('chargingSessions', []);
    queue('paymentRecords', [
      {
        id: 9,
        chargeType: 'reservation_no_show',
        capturedAmountCents: 119,
        taxRate: '0.19',
        createdAt: new Date('2026-06-05T10:00:00Z'),
      },
    ]);

    await expect(
      createAggregatedInvoice('drv_1', { startsAt: start, lastInstant: end }),
    ).rejects.toThrow('Reservation fee is already invoiced');
    expect(h.state.inserted['invoiceLineItems']).toBeUndefined();
  });

  it('claims nothing for an invoice of reservation fees alone', async () => {
    queue('chargingSessions', []);
    queue('paymentRecords', [
      {
        id: 9,
        chargeType: 'reservation_cancellation',
        capturedAmountCents: 119,
        taxRate: '0.19',
        createdAt: new Date('2026-06-05T10:00:00Z'),
      },
    ]);

    await createAggregatedInvoice('drv_1', { startsAt: start, lastInstant: end });

    expect(sessionClaims()).toEqual([]);
  });

  it('keeps a zero line for a session charged nothing so it counts as invoiced', async () => {
    queue('chargingSessions', [
      session({ costBreakdown: chargedCostBreakdown(0, 0.19, 'net'), finalCostCents: 0 }),
    ]);

    await createAggregatedInvoice('drv_1', { startsAt: start, lastInstant: end });

    expect(insertedLines()).toHaveLength(1);
    expect(insertedInvoice()['totalCents']).toBe(0);
  });

  it('adds one line per reservation fee charged, at the rate it was taxed at', async () => {
    queue('chargingSessions', [session({ id: 'ses_a', finalCostCents: 1190 })]);
    queue('sessionTariffSegments', []);
    queue('paymentRecords', [
      {
        id: 7,
        chargeType: 'reservation_cancellation',
        capturedAmountCents: 595,
        taxRate: '0.19',
        createdAt: new Date('2026-06-05T08:00:00Z'),
      },
      {
        id: 8,
        chargeType: 'reservation_no_show',
        capturedAmountCents: 300,
        taxRate: '0',
        createdAt: new Date('2026-06-06T08:00:00Z'),
      },
    ]);

    await createAggregatedInvoice('drv_1', { startsAt: start, lastInstant: end });

    expect(
      insertedLines().map((l) => [
        l.sessionId,
        l.paymentRecordId,
        l.taxRate,
        l.totalCents,
        l.taxCents,
      ]),
    ).toEqual([
      ['ses_a', null, '0.19', 1000, 190],
      [null, 7, '0.19', 500, 95],
      [null, 8, '0', 300, 0],
    ]);
    expect(insertedLines()[1]?.metadata).toEqual({
      kind: 'cancellationFee',
      chargeDate: '2026-06-05',
    });
    expect(insertedLines()[2]?.metadata).toEqual({ kind: 'noShowFee', chargeDate: '2026-06-06' });
    expect(insertedInvoice()).toMatchObject({
      subtotalCents: 1800,
      taxCents: 285,
      totalCents: 2085,
    });
  });

  it('invoices reservation fees without sessions', async () => {
    queue('chargingSessions', []);
    queue('paymentRecords', [
      {
        id: 9,
        chargeType: 'reservation_cancellation',
        capturedAmountCents: 595,
        taxRate: '0.19',
        createdAt: new Date('2026-06-05T08:00:00Z'),
      },
    ]);

    await createAggregatedInvoice('drv_1', { startsAt: start, lastInstant: end });

    expect(insertedInvoice()).toMatchObject({ totalCents: 595, taxCents: 95 });
  });

  it('is paid when every session was captured and fees are captured charges', async () => {
    queue('chargingSessions', [
      session({ id: 'ses_a', paymentStatus: 'captured', paymentCapturedCents: 357 }),
      session({ id: 'ses_b', paymentStatus: 'partially_refunded', paymentCapturedCents: 400 }),
    ]);
    queue('paymentRecords', [
      {
        id: 7,
        chargeType: 'reservation_cancellation',
        capturedAmountCents: 595,
        taxRate: '0.19',
        createdAt: new Date('2026-06-05T08:00:00Z'),
      },
    ]);
    queue('paymentRecords', [
      paid('ses_a', 'captured', 357),
      paid('ses_b', 'partially_refunded', 400),
    ]);

    await createAggregatedInvoice('drv_1', { startsAt: start, lastInstant: end });

    expect(insertedInvoice()['status']).toBe('issued');
    expect(ledgerMocks.allocateProviderPayment).toHaveBeenCalledTimes(1);
  });

  it('is issued when one session was not collected', async () => {
    queue('chargingSessions', [
      session({ id: 'ses_a', paymentStatus: 'captured', paymentCapturedCents: 357 }),
      session({ id: 'ses_b', paymentStatus: null, paymentCapturedCents: null }),
    ]);
    queue('paymentRecords', [], [paid('ses_a', 'captured', 357)]);

    await createAggregatedInvoice('drv_1', { startsAt: start, lastInstant: end });

    expect(insertedInvoice()['status']).toBe('issued');
    expect(ledgerMocks.allocateProviderPayment).not.toHaveBeenCalled();
  });

  it('is paid for reservation fees alone', async () => {
    queue('chargingSessions', []);
    queue('paymentRecords', [
      {
        id: 9,
        chargeType: 'reservation_no_show',
        capturedAmountCents: 300,
        taxRate: '0',
        createdAt: new Date('2026-06-05T08:00:00Z'),
      },
    ]);

    await createAggregatedInvoice('drv_1', { startsAt: start, lastInstant: end });

    expect(insertedInvoice()['status']).toBe('issued');
    expect(ledgerMocks.allocateProviderPayment).toHaveBeenCalledTimes(1);
  });

  it('throws INVOICE_NO_SESSIONS when nothing is left to invoice', async () => {
    queue('chargingSessions', []);
    await expect(
      createAggregatedInvoice('drv_1', { startsAt: start, lastInstant: end }),
    ).rejects.toMatchObject({
      code: 'INVOICE_NO_SESSIONS',
      statusCode: 400,
    });
  });

  it('throws when the invoice insert returns no row', async () => {
    h.state.failInvoiceInsert = true;
    queue('chargingSessions', [session()]);
    await expect(
      createAggregatedInvoice('drv_1', { startsAt: start, lastInstant: end }),
    ).rejects.toThrow('Failed to create invoice');
  });
});

describe('invoiceStatusFor', () => {
  it('counts a captured, partially refunded or refunded charge covering the cost as collected', () => {
    for (const paymentStatus of ['captured', 'partially_refunded', 'refunded']) {
      expect(
        isSessionCollected({ finalCostCents: 500, paymentStatus, paymentCapturedCents: 500 }),
      ).toBe(true);
    }
  });

  it('does not count a shortfall, a failed or pending payment, or no payment record', () => {
    expect(
      isSessionCollected({
        finalCostCents: 500,
        paymentStatus: 'captured',
        paymentCapturedCents: 400,
      }),
    ).toBe(false);
    for (const paymentStatus of ['failed', 'pending', 'pre_authorized', 'cancelled']) {
      expect(
        isSessionCollected({ finalCostCents: 500, paymentStatus, paymentCapturedCents: 500 }),
      ).toBe(false);
    }
    expect(isSessionCollected({ finalCostCents: 500 })).toBe(false);
  });

  it('counts a session that cost nothing as collected', () => {
    expect(isSessionCollected({ finalCostCents: 0 })).toBe(true);
  });

  it('is paid only when every session was collected', () => {
    const paid = { finalCostCents: 500, paymentStatus: 'captured', paymentCapturedCents: 500 };
    expect(invoiceStatusFor([])).toBe('paid');
    expect(invoiceStatusFor([paid, paid])).toBe('paid');
    expect(invoiceStatusFor([paid, { finalCostCents: 500 }])).toBe('issued');
  });
});

describe('getInvoice', () => {
  const invoice = { id: 'inv_1', driverId: 'drv_1', status: 'issued' };

  it('returns line items, the driver with language, and the tax breakdown per rate', async () => {
    queue('invoices', [invoice]);
    queue('invoiceLineItems', [
      { id: 1, totalCents: 300, taxCents: 57, taxRate: '0.19' },
      { id: 2, totalCents: 150, taxCents: 11, taxRate: '0.07' },
      { id: 3, totalCents: 100, taxCents: 19, taxRate: '0.1900' },
    ]);
    queue('drivers', [
      { id: 'drv_1', firstName: 'Ana', lastName: 'Diaz', email: 'a@x.test', language: 'de' },
    ]);

    const result = await getInvoice('inv_1');

    expect(result?.driver?.language).toBe('de');
    expect(result?.lineItems).toHaveLength(3);
    expect(result?.taxBreakdown).toEqual([
      { taxRate: 0.07, netCents: 150, taxCents: 11, grossCents: 161 },
      { taxRate: 0.19, netCents: 400, taxCents: 76, grossCents: 476 },
    ]);
  });

  it('returns a null driver without a driverId', async () => {
    queue('invoices', [{ ...invoice, driverId: null }]);
    queue('invoiceLineItems', []);
    const result = await getInvoice('inv_1');
    expect(result?.driver).toBeNull();
    expect(result?.taxBreakdown).toEqual([]);
  });

  it('returns null when the invoice does not exist', async () => {
    queue('invoices', []);
    expect(await getInvoice('missing')).toBeNull();
  });

  it('returns the credited invoice of a credit note', async () => {
    const credited = {
      id: 'inv_0',
      invoiceNumber: 'INV-202606-0041',
      issuedAt: null,
      paidAt: null,
    };
    queue(
      'invoices',
      [{ ...invoice, id: 'cn_1', kind: 'credit_note', creditedInvoiceId: 'inv_0' }],
      [credited],
    );
    queue('invoiceLineItems', []);

    const result = await getInvoice('cn_1');

    expect(result?.creditedInvoice).toEqual(credited);
    expect(result?.creditNote).toBeNull();
  });

  it('returns the credit note of a credited invoice', async () => {
    const note = { id: 'cn_1', invoiceNumber: 'CN-202606-0001', issuedAt: null, paidAt: null };
    queue('invoices', [{ ...invoice, status: 'credited', creditedInvoiceId: null }], [note]);
    queue('invoiceLineItems', []);

    const result = await getInvoice('inv_1');

    expect(result?.creditNote).toEqual(note);
    expect(result?.creditedInvoice).toBeNull();
  });

  it('returns the fleet of a fleet invoice, or null when the fleet is gone', async () => {
    queue('invoices', [{ ...invoice, driverId: null, fleetId: 'flt_1' }]);
    queue('invoiceLineItems', []);
    queue('fleets', [{ id: 'flt_1', name: 'Acme Logistics' }]);
    expect((await getInvoice('inv_1'))?.fleet).toEqual({ id: 'flt_1', name: 'Acme Logistics' });

    queue('invoices', [{ ...invoice, driverId: null, fleetId: 'flt_gone' }]);
    queue('invoiceLineItems', []);
    queue('fleets', []);
    expect((await getInvoice('inv_1'))?.fleet).toBeNull();
  });
});

describe('insertInvoice', () => {
  it('refuses lines that do not add up to the charged amount, before any write', async () => {
    await expect(
      insertInvoice({
        driverId: 'drv_1',
        currency: 'EUR',
        lines: [
          {
            sessionId: 'ses_1',
            description: 'Charging session',
            metadata: { kind: 'session' },
            taxRate: 0.19,
            netCents: 100,
            taxCents: 19,
          },
        ],
        chargedCents: 120,
        status: 'issued',
      } as never),
    ).rejects.toThrow('Invoice lines total 119 but the sessions were charged 120');
    expect(db.transaction).not.toHaveBeenCalled();
  });

  const fleetHeader = {
    fleetId: 'flt_1',
    periodStart: '2026-05-01',
    periodEnd: '2026-05-31',
    billTo: { name: 'Northwind', country: 'FR', taxId: 'FR40303265045' },
    language: 'en',
    reverseCharge: true,
    einvoice: { buyerReference: 'PO-7', buyerEmail: 'ap@nw.example' },
  };
  const line = (taxRate: number, taxCents: number) => ({
    sessionId: null,
    description: 'Charging session',
    metadata: { kind: 'session' as const },
    taxRate,
    netCents: 100,
    taxCents,
  });

  it('bills every line of a reverse charge fleet invoice at 0 % on its net (OD-14)', async () => {
    await insertInvoice({
      driverId: null,
      currency: 'EUR',
      lines: [line(0, 0), line(0.19, 19)],
      chargedCents: 219,
      status: 'issued',
      fleet: fleetHeader,
    });
    expect(insertedInvoice()).toMatchObject({
      subtotalCents: 200,
      taxCents: 0,
      totalCents: 200,
    });
    expect(insertedLines().map((r) => [r.totalCents, r.taxCents, r.taxRate])).toEqual([
      [100, 0, '0'],
      [100, 0, '0'],
    ]);
  });

  it('keeps the discounted net and empties the list tax of a reverse charge line', async () => {
    const rule = { kind: 'percent' as const, percent: '10', label: 'Fleet' };
    await insertInvoice({
      driverId: null,
      currency: 'EUR',
      lines: [
        {
          ...line(0.19, 17),
          netCents: 90,
          discount: { listNetCents: 100, listTaxCents: 19, discountCents: 10, rule },
        },
      ],
      chargedCents: 119,
      status: 'issued',
      fleet: fleetHeader,
    });
    expect(insertedLines()[0]).toMatchObject({
      unitPriceCents: 90,
      totalCents: 90,
      taxCents: 0,
      taxRate: '0',
      listNetCents: 100,
      listTaxCents: 0,
      discountCents: 10,
    });
    expect(insertedInvoice()).toMatchObject({ taxCents: 0, totalCents: 90 });
  });

  it('still refuses reverse charge lines that do not add up to the charged amount', async () => {
    await expect(
      insertInvoice({
        driverId: null,
        currency: 'EUR',
        lines: [line(0.19, 19)],
        chargedCents: 100,
        status: 'issued',
        fleet: fleetHeader,
      }),
    ).rejects.toThrow('Invoice lines total 119 but the sessions were charged 100');
  });

  it('keeps the tax of a fleet invoice without reverse charge', async () => {
    await insertInvoice({
      driverId: null,
      currency: 'EUR',
      lines: [line(0.19, 19)],
      chargedCents: 119,
      status: 'issued',
      fleet: { ...fleetHeader, reverseCharge: false },
    });
    expect(insertedInvoice()).toMatchObject({ taxCents: 19, totalCents: 119 });
    expect(insertedLines()[0]).toMatchObject({
      taxCents: 19,
      taxRate: '0.19',
    });
  });

  // No domestic reverse charge.
  it('bills VAT and raises the operator alert when the bill-to country is the seller country', async () => {
    const { raiseInvoiceIssueAlert } = await import('@evtivity/database');
    await insertInvoice({
      driverId: null,
      currency: 'EUR',
      lines: [line(0.19, 19)],
      chargedCents: 119,
      status: 'issued',
      fleet: { ...fleetHeader, billTo: { ...fleetHeader.billTo, country: 'Germany' } },
    });
    expect(insertedInvoice()).toMatchObject({ taxCents: 19, totalCents: 119 });
    expect(insertedLines()[0]).toMatchObject({ taxCents: 19, taxRate: '0.19' });
    expect(vi.mocked(raiseInvoiceIssueAlert)).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'reverse_charge_not_applied',
        details: expect.objectContaining({ refusal: 'same_country', buyerCountry: 'DE' }),
      }),
    );
  });

  it('passes reverse charge and the e-invoice choice of a fleet invoice to the snapshot', async () => {
    await insertInvoice({
      driverId: null,
      currency: 'EUR',
      lines: [line(0, 0)],
      chargedCents: 100,
      status: 'issued',
      fleet: fleetHeader,
    });
    expect(snapshotMocks.writeIssueSnapshot).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        fleet: expect.objectContaining({
          business: true,
          reverseCharge: true,
          einvoice: fleetHeader.einvoice,
        }),
      }),
    );
  });

  it('makes the e-invoice of a driver invoice the issue decided on, after the commit (OD-16)', async () => {
    snapshotMocks.writeIssueSnapshot.mockResolvedValueOnce({
      einvoice: { format: 'zugferd', reason: 'choice', buyerReference: null, buyerEmail: null },
    });
    const result = await insertInvoice({
      driverId: 'drv_1',
      currency: 'EUR',
      lines: [line(0.19, 19)],
      chargedCents: 119,
      status: 'issued',
    });
    expect(einvoiceMocks.generateIssuedEInvoice).toHaveBeenCalledWith(result.invoice.id);
  });

  it('makes no e-invoice when the default did not apply to the invoice (not_applicable)', async () => {
    snapshotMocks.writeIssueSnapshot.mockResolvedValueOnce({
      einvoice: {
        format: 'zugferd',
        reason: 'not_applicable',
        notApplicable: 'buyer_country',
        buyerReference: null,
        buyerEmail: null,
      },
    });
    await insertInvoice({
      driverId: 'drv_1',
      currency: 'EUR',
      lines: [line(0.19, 19)],
      chargedCents: 119,
      status: 'issued',
    });
    expect(einvoiceMocks.generateIssuedEInvoice).not.toHaveBeenCalled();
  });

  it('makes no e-invoice for a driver invoice without one', async () => {
    await insertInvoice({
      driverId: 'drv_1',
      currency: 'EUR',
      lines: [line(0.19, 19)],
      chargedCents: 119,
      status: 'issued',
    });
    expect(einvoiceMocks.generateIssuedEInvoice).not.toHaveBeenCalled();
  });

  it('never applies the fleet reverse charge or e-invoice choice to a member invoice', async () => {
    await insertInvoice({
      driverId: 'drv_1',
      currency: 'EUR',
      lines: [line(0.19, 19)],
      chargedCents: 119,
      status: 'issued',
      fleet: { ...fleetHeader, memberBilled: true },
    });
    expect(snapshotMocks.writeIssueSnapshot).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        fleet: expect.objectContaining({ business: false, reverseCharge: false, einvoice: null }),
      }),
    );
  });
});

describe('voidInvoice', () => {
  it('sets a draft to void and releases its sessions and fee charges', async () => {
    h.state.releasedSessions = ['ses_a', 'ses_b'];
    h.state.releasedFees = [9];
    queue('invoices', [{ id: 'inv_1', status: 'draft' }]);
    queue('update', [{ id: 'inv_1', status: 'void' }]);

    const result = await voidInvoice('inv_1');

    expect(result?.before.status).toBe('draft');
    expect(result?.invoice.status).toBe('void');
    expect(sessionClaims()).toEqual([{ invoiceId: null }]);
    expect(result?.releasedSessionIds).toEqual(['ses_a', 'ses_b']);
    expect(result?.releasedFeeRecordIds).toEqual([9]);
    expect(vi.mocked(releaseInvoiceFeeRecords)).toHaveBeenCalledWith(expect.anything(), 'inv_1');
    // Written in the void transaction: the client's begin holds it until the commit.
    expect(announceInvoiceChange).toHaveBeenCalledTimes(1);
  });

  it('returns the invoice unchanged and releases nothing when already void', async () => {
    queue('invoices', [{ id: 'inv_1', status: 'void' }]);

    const result = await voidInvoice('inv_1');

    expect(result?.invoice.status).toBe('void');
    expect(result?.before).toBe(result?.invoice);
    expect(sessionClaims()).toEqual([]);
    expect(result?.releasedSessionIds).toEqual([]);
    expect(vi.mocked(releaseInvoiceFeeRecords)).not.toHaveBeenCalled();
    expect(announceInvoiceChange).not.toHaveBeenCalled();
  });

  it('refuses with INVOICE_NOT_VOIDABLE and releases nothing when the guarded update misses', async () => {
    queue('invoices', [{ id: 'inv_1', status: 'draft' }]);
    queue('update', []);

    await expect(voidInvoice('inv_1')).rejects.toMatchObject({
      statusCode: 409,
      code: 'INVOICE_NOT_VOIDABLE',
    });
    expect(sessionClaims()).toEqual([]);
  });

  it.each(['issued', 'paid', 'credited'])(
    'refuses an %s invoice with INVOICE_NOT_VOIDABLE and changes nothing',
    async (status) => {
      queue('invoices', [{ id: 'inv_1', status }]);

      await expect(voidInvoice('inv_1')).rejects.toMatchObject({
        statusCode: 409,
        code: 'INVOICE_NOT_VOIDABLE',
      });
      expect(h.state.updates).toEqual([]);
      expect(vi.mocked(releaseInvoiceFeeRecords)).not.toHaveBeenCalled();
    },
  );

  it('returns null when the invoice does not exist', async () => {
    queue('invoices', []);
    expect(await voidInvoice('missing')).toBeNull();
  });
});

describe('markInvoicePaid', () => {
  const paidAt = new Date('2026-07-10T09:00:00Z');
  const actor = { actor: 'operator' as const, actorUserId: 'usr_1' };

  // The ledger locks the invoice and runs the refusal check on the locked row.
  function ledgerSees(before: Record<string, unknown> | null): void {
    ledgerMocks.payInvoiceOutstanding.mockImplementation(
      (_id: string, _input: unknown, assertPayable: (row: unknown) => void) => {
        if (before == null) return Promise.resolve(null);
        assertPayable(before);
        return Promise.resolve({ before, invoice: { ...before, status: 'paid' }, payment: {} });
      },
    );
  }

  it('records the outstanding amount through the payment ledger as the actor', async () => {
    ledgerSees({ id: 'inv_1', kind: 'invoice', status: 'issued', issuedAt: null });

    const result = await markInvoicePaid('inv_1', { paidAt, reference: 'TX-1' }, actor);

    expect(result?.before.status).toBe('issued');
    expect(result?.invoice.status).toBe('paid');
    expect(ledgerMocks.payInvoiceOutstanding).toHaveBeenCalledWith(
      'inv_1',
      { paidAt, reference: 'TX-1' },
      expect.any(Function),
      actor,
      expect.anything(),
    );
    expect(h.state.updates).toEqual([]);
  });

  it('passes the method when one is given', async () => {
    ledgerSees({ id: 'inv_1', kind: 'invoice', status: 'issued', issuedAt: null });
    await markInvoicePaid('inv_1', { paidAt, reference: null, method: 'cash' });
    expect(ledgerMocks.payInvoiceOutstanding).toHaveBeenCalledWith(
      'inv_1',
      { paidAt, reference: null, method: 'cash' },
      expect.any(Function),
      expect.objectContaining({ actor: 'system' }),
      expect.anything(),
    );
  });

  it('refuses a payment date before the invoice was issued', async () => {
    ledgerSees({
      id: 'inv_1',
      kind: 'invoice',
      status: 'issued',
      issuedAt: new Date('2026-07-11T00:00:00Z'),
    });

    await expect(markInvoicePaid('inv_1', { paidAt, reference: null })).rejects.toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
    });
  });

  it('refuses a paid invoice with INVOICE_ALREADY_PAID', async () => {
    ledgerSees({ id: 'inv_1', kind: 'invoice', status: 'paid' });

    await expect(markInvoicePaid('inv_1', { paidAt, reference: null })).rejects.toMatchObject({
      statusCode: 409,
      code: 'INVOICE_ALREADY_PAID',
    });
  });

  it('refuses a credit note with INVOICE_IS_CREDIT_NOTE', async () => {
    ledgerSees({ id: 'cn_1', status: 'issued', kind: 'credit_note' });

    await expect(markInvoicePaid('cn_1', { paidAt, reference: null })).rejects.toMatchObject({
      statusCode: 409,
      code: 'INVOICE_IS_CREDIT_NOTE',
    });
  });

  it.each(['credited', 'void', 'draft'])(
    'refuses a %s invoice with INVOICE_NOT_ISSUED',
    async (status) => {
      ledgerSees({ id: 'inv_1', status, kind: 'invoice' });

      await expect(markInvoicePaid('inv_1', { paidAt, reference: null })).rejects.toMatchObject({
        statusCode: 409,
        code: 'INVOICE_NOT_ISSUED',
      });
    },
  );

  it('returns null when the invoice does not exist', async () => {
    ledgerSees(null);
    expect(await markInvoicePaid('missing', { paidAt, reference: null })).toBeNull();
  });
});
