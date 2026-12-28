// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { sessionChargeTax } from '@evtivity/lib';

const m = vi.hoisted(() => {
  const selectQueue: unknown[][] = [];
  /** The strengths of the row locks the selects asked for (`.for('update')`). */
  const rowLocks: string[] = [];
  const executeQueue: unknown[][] = [];
  const executed: unknown[] = [];
  const updates: Array<{ table: unknown; values: Record<string, unknown>; where?: unknown }> = [];
  const updateReturns: unknown[][] = [];
  const inserts: Array<{ table: unknown; values: Record<string, unknown> }> = [];
  const deletes: unknown[] = [];
  const deletedRows: unknown[] = [];
  const failures = { insert: null as Error | null, updates: [] as Array<Error | null> };

  function selectChain(): Record<string, unknown> {
    const chain: Record<string, unknown> = {};
    for (const method of ['from', 'where', 'innerJoin', 'leftJoin', 'limit', 'orderBy']) {
      chain[method] = () => chain;
    }
    chain['for'] = (strength: string) => {
      rowLocks.push(strength);
      return chain;
    };
    chain['then'] = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(selectQueue.shift() ?? []).then(resolve, reject);
    return chain;
  }

  const db = {
    select: vi.fn(() => selectChain()),
    execute: vi.fn((query: unknown) => {
      executed.push(query);
      return Promise.resolve(executeQueue.shift() ?? []);
    }),
    update: vi.fn((table: unknown) => ({
      set: (values: Record<string, unknown>) => ({
        where: (where: unknown) => {
          updates.push({ table, values, where });
          const err = failures.updates.shift() ?? null;
          const done = err != null ? Promise.reject(err) : Promise.resolve();
          return {
            then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
              done.then(resolve, reject),
            returning: () => done.then(() => updateReturns.shift() ?? [{ id: 21 }]),
          };
        },
      }),
    })),
    insert: vi.fn((table: unknown) => ({
      values: (values: Record<string, unknown>) => {
        inserts.push({ table, values });
        return failures.insert != null ? Promise.reject(failures.insert) : Promise.resolve();
      },
    })),
    delete: vi.fn((table: unknown) => ({
      where: () => {
        deletes.push(table);
        return { returning: () => Promise.resolve(deletedRows.splice(0)) };
      },
    })),
  };

  return {
    selectQueue,
    rowLocks,
    executeQueue,
    executed,
    updates,
    updateReturns,
    inserts,
    deletes,
    deletedRows,
    failures,
    db,
    getCompanyCurrency: vi.fn(),
    getPlatformFeePercent: vi.fn(),
    dispatchSystemNotification: vi.fn(),
    findSessionRecord: vi.fn(),
    markCaptured: vi.fn(),
    markCancelled: vi.fn(),
    markHoldFailed: vi.fn(),
    recordGuestHold: vi.fn(),
    openPaymentCall: vi.fn(),
    findRecord: vi.fn(),
    markTopUpCharged: vi.fn(),
    markTopUpDeclined: vi.fn(),
    dropOpenCall: vi.fn(),
    stopOpenCall: vi.fn(),
    claimOpenCall: vi.fn(),
    holdTerms: vi.fn(),
    sessionFeeGrossCents: vi.fn(),
    reservationAccess: vi.fn(),
  };
});

const legal = vi.hoisted(() => {
  class LegalAcceptanceRequiredError extends Error {
    constructor(readonly owed: unknown[]) {
      super('legal');
    }
  }
  return { LegalAcceptanceRequiredError, record: vi.fn() };
});

vi.mock('@evtivity/database', () => ({
  db: {
    ...m.db,
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(m.db),
  },
  guestLegalAcceptanceRecord: legal.record,
  LegalAcceptanceRequiredError: legal.LegalAcceptanceRequiredError,
  client: { __client: true },
  pgConstraintName: (err: { constraint?: string }) => err.constraint,
  getCompanyCurrency: m.getCompanyCurrency,
  getPlatformFeePercent: m.getPlatformFeePercent,
  guestSessions: { __table: 'guest_sessions', provider: 'gs.provider' },
  chargingSessions: { __table: 'charging_sessions' },
  chargingStations: { __table: 'charging_stations' },
  sites: { __table: 'sites' },
  sessionFeeGrossCents: m.sessionFeeGrossCents,
}));

vi.mock('drizzle-orm', () => ({
  and: (...args: unknown[]) => ({ and: args }),
  eq: (a: unknown, b: unknown) => ({ eq: [a, b] }),
  lte: (a: unknown, b: unknown) => ({ lte: [a, b] }),
  ne: (a: unknown, b: unknown) => ({ ne: [a, b] }),
  sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({
    sql: strings.join('?'),
    values,
  }),
}));

vi.mock('@evtivity/lib', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchSystemNotification: m.dispatchSystemNotification,
}));

vi.mock('../reservation-access.js', () => ({ reservationAccess: m.reservationAccess }));

vi.mock('../payment-records.js', () => ({
  findSessionRecord: m.findSessionRecord,
  markCaptured: m.markCaptured,
  markCancelled: m.markCancelled,
  markHoldFailed: m.markHoldFailed,
  recordGuestHold: m.recordGuestHold,
  openPaymentCall: m.openPaymentCall,
  findRecord: m.findRecord,
  markTopUpCharged: m.markTopUpCharged,
  markTopUpDeclined: m.markTopUpDeclined,
  dropOpenCall: m.dropOpenCall,
  stopOpenCall: m.stopOpenCall,
  claimOpenCall: m.claimOpenCall,
}));

vi.mock('../session-payments.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../session-payments.js')>()),
  holdTerms: m.holdTerms,
}));

import { wireRecordState } from './helpers/record-state.js';
import {
  attachGuestAuthorisation,
  authorizeGuestHold,
  claimGuestStart,
  continueGuestHold,
  expireGuestSessions,
  failExhaustedGuestCapture,
  failGuestSessionOfFaultedSession,
  guestHoldTerms,
  handleGuestSessionEvent,
  linkGuestSessionToCharging,
  linkStartedGuestSession,
  rollbackGuestStart,
  sendGuestReceiptForSession,
} from '../guest-payments.js';
import type { GuestEventDeps, GuestHoldInput } from '../guest-payments.js';
import { PaymentDeclinedError, PaymentProviderNotConfiguredError } from '../errors.js';
import type { PaymentProviderRegistry } from '../registry.js';

const provider: {
  id: string;
  capabilities: { stateLookup: boolean };
  authorizeHold: ReturnType<typeof vi.fn>;
  continueHold: ReturnType<typeof vi.fn>;
  capture: ReturnType<typeof vi.fn>;
  cancelHold: ReturnType<typeof vi.fn>;
  minimumChargeCents?: (currency: string) => number | null;
} = {
  id: 'stripe',
  capabilities: { stateLookup: false },
  authorizeHold: vi.fn(),
  continueHold: vi.fn(),
  capture: vi.fn(),
  cancelHold: vi.fn(),
};
const registry = {
  getPaymentProvider: vi.fn(),
  getActivePaymentProvider: vi.fn(),
  settings: vi.fn(),
};
const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const deps: GuestEventDeps = {
  registry: registry as unknown as PaymentProviderRegistry,
  logger,
  templatesDirs: ['/templates'],
};

const TERMS = {
  preAuthAmountCents: 5000,
  sitePaymentConfigId: 3,
  payoutAccountId: 'acct_site',
  payoutBlocked: false,
};

function guestTable(): unknown {
  return { __table: 'guest_sessions', provider: 'gs.provider' };
}

/** The guest session updates (the receipt claim updates charging_sessions). */
function guestUpdates(): typeof m.updates {
  return m.updates.filter((u) => (u.table as { __table?: string }).__table === 'guest_sessions');
}

/** The receipt claims (`receipt_notified_at` on charging_sessions). */
function receiptClaims(): typeof m.updates {
  return m.updates.filter((u) => 'receiptNotifiedAt' in u.values);
}

function record(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 11,
    status: 'pre_authorized',
    provider: 'stripe',
    providerPaymentId: 'pi_1',
    preAuthAmountCents: 5000,
    currency: 'EUR',
    ...overrides,
  };
}

function finalizeGuest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 21,
    guestEmail: 'guest@example.com',
    stationOcppId: 'CS-1',
    status: 'charging',
    ...overrides,
  };
}

function chargedSession(finalCostCents: number | null): Record<string, unknown> {
  return { finalCostCents, tariffTaxRate: null, costBreakdown: null, siteId: 'site_1' };
}

function receiptSession(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    transactionId: 'tx-guest',
    energyDeliveredWh: '12000',
    finalCostCents: 800,
    netCents: 800,
    taxCents: 0,
    costBreakdown: null,
    currency: 'EUR',
    startedAt: '2026-01-01T10:00:00Z',
    endedAt: '2026-01-01T10:30:00Z',
    ...overrides,
  };
}

beforeEach(() => {
  delete provider.minimumChargeCents;
  m.selectQueue.length = 0;
  m.reservationAccess.mockReset().mockResolvedValue({ refusal: null, own: null });
  m.executeQueue.length = 0;
  m.executed.length = 0;
  m.updates.length = 0;
  m.updateReturns.length = 0;
  m.inserts.length = 0;
  m.deletes.length = 0;
  m.deletedRows.length = 0;
  m.failures.insert = null;
  m.failures.updates = [];
  m.getCompanyCurrency.mockResolvedValue('EUR');
  m.getPlatformFeePercent.mockResolvedValue(10);
  m.dispatchSystemNotification.mockResolvedValue(undefined);
  m.findSessionRecord.mockResolvedValue(null);
  wireRecordState(m);
  m.recordGuestHold.mockResolvedValue(11);
  m.holdTerms.mockResolvedValue(TERMS);
  provider.authorizeHold.mockResolvedValue({
    status: 'authorized',
    paymentId: 'pi_new',
    authorizedCents: 5000,
  });
  provider.capture.mockResolvedValue({ capturedCents: 0, applicationFeeCents: 0 });
  provider.cancelHold.mockResolvedValue({ status: 'succeeded' });
  registry.getPaymentProvider.mockResolvedValue(provider);
  registry.getActivePaymentProvider.mockResolvedValue(provider);
});

describe('handleGuestSessionEvent: TransactionStarted', () => {
  function heldGuest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id: 21,
      stationOcppId: 'CS-1',
      provider: 'stripe',
      providerPaymentId: 'pi_1',
      preAuthAmountCents: 5000,
      ...overrides,
    };
  }

  it('links the guest session of the station and records its hold in the session currency', async () => {
    m.selectQueue.push([{ stationOcppId: 'CS-1' }], [{ siteId: 'site_1' }], [{ currency: 'GBP' }]);
    m.updateReturns.push([heldGuest()]);

    await handleGuestSessionEvent(
      { type: 'TransactionStarted', sessionId: 'ses_1', idToken: { idToken: 'tok_1' } },
      deps,
    );

    expect(m.updates).toHaveLength(1);
    expect(m.updates[0]?.table).toEqual(guestTable());
    expect(m.updates[0]?.values).toMatchObject({ chargingSessionId: 'ses_1', status: 'charging' });
    // The token matches only a guest checkout of the session's station (G6),
    // still waiting or already linked to this session (G1 backstop).
    const where = JSON.stringify(m.updates[0]?.where);
    expect(where).toContain('"tok_1"');
    expect(where).toContain('"CS-1"');
    expect(where).toContain("IN ('payment_authorized', 'charging')");
    expect(m.holdTerms).toHaveBeenCalledWith(deps, 'site_1');
    expect(m.recordGuestHold).toHaveBeenCalledWith(
      {
        sessionId: 'ses_1',
        sitePaymentConfigId: 3,
        provider: 'stripe',
        paymentId: 'pi_1',
        currency: 'GBP',
        preAuthAmountCents: 5000,
      },
      deps,
    );
    expect(m.getCompanyCurrency).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      { guestSessionId: 21, chargingSessionId: 'ses_1' },
      'Linked guest session to charging session',
    );
  });

  it('falls back to no site and the company currency when station and session are missing', async () => {
    m.selectQueue.push([{ stationOcppId: 'CS-1' }], [], []);
    m.updateReturns.push([heldGuest({ preAuthAmountCents: null })]);

    await handleGuestSessionEvent(
      { type: 'TransactionStarted', sessionId: 'ses_1', idToken: { idToken: 'tok_1' } },
      deps,
    );

    expect(m.holdTerms).toHaveBeenCalledWith(deps, null);
    expect(m.recordGuestHold).toHaveBeenCalledWith(
      expect.objectContaining({ currency: 'EUR', preAuthAmountCents: null }),
      deps,
    );
  });

  it('links a guest session without a hold and records no payment', async () => {
    m.selectQueue.push([{ stationOcppId: 'CS-1' }]);
    m.updateReturns.push([heldGuest({ provider: null, providerPaymentId: null })]);

    await handleGuestSessionEvent(
      { type: 'TransactionStarted', sessionId: 'ses_1', idToken: { idToken: 'tok_1' } },
      deps,
    );

    expect(m.updates).toHaveLength(1);
    expect(m.recordGuestHold).not.toHaveBeenCalled();
  });

  it('logs and records no payment for a hold without a provider', async () => {
    m.selectQueue.push([{ stationOcppId: 'CS-1' }]);
    m.updateReturns.push([heldGuest({ provider: null })]);

    await handleGuestSessionEvent(
      { type: 'TransactionStarted', sessionId: 'ses_1', idToken: { idToken: 'tok_1' } },
      deps,
    );

    expect(m.updates).toHaveLength(1);
    expect(m.recordGuestHold).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      { guestSessionId: 21, paymentId: 'pi_1' },
      'Guest hold has no provider; its payment record was not written',
    );
  });

  it('records nothing when no guest checkout of the station matches the token', async () => {
    m.selectQueue.push([{ stationOcppId: 'CS-1' }]);
    m.updateReturns.push([]);

    await handleGuestSessionEvent(
      { type: 'TransactionStarted', sessionId: 'ses_1', idToken: { idToken: 'tok_x' } },
      deps,
    );

    expect(m.recordGuestHold).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalledWith(
      expect.anything(),
      'Linked guest session to charging session',
    );
  });

  it('links nothing when the charging session is unknown', async () => {
    m.selectQueue.push([]);

    await handleGuestSessionEvent(
      { type: 'TransactionStarted', sessionId: 'ses_gone', idToken: { idToken: 'tok_1' } },
      deps,
    );

    expect(m.updates).toHaveLength(0);
  });

  it('does not link when the event has no sessionId', async () => {
    await handleGuestSessionEvent(
      { type: 'TransactionStarted', idToken: { idToken: 'tok_1' } },
      deps,
    );

    expect(m.db.select).not.toHaveBeenCalled();
    expect(m.updates).toHaveLength(0);
  });

  it('ignores a TransactionStarted without an idToken', async () => {
    await handleGuestSessionEvent({ type: 'TransactionStarted', sessionId: 'ses_1' }, deps);

    expect(m.db.select).not.toHaveBeenCalled();
  });
});

describe('linkGuestSessionToCharging (eager link at the start, finding G1)', () => {
  it('returns the guest and its new record', async () => {
    m.selectQueue.push([{ siteId: 'site_1' }], [{ currency: 'EUR' }]);
    m.updateReturns.push([
      {
        id: 21,
        stationOcppId: 'CS-1',
        provider: 'stripe',
        providerPaymentId: 'pi_1',
        preAuthAmountCents: 5000,
      },
    ]);

    expect(
      await linkGuestSessionToCharging(
        { token: 'tok_1', stationOcppId: 'CS-1', sessionId: 'ses_1' },
        deps,
      ),
    ).toEqual({ guestSessionId: 21, paymentRecordId: 11 });
  });

  it('repeats safely: a record the other link wrote is returned, not written again', async () => {
    m.selectQueue.push([{ siteId: 'site_1' }], [{ currency: 'EUR' }]);
    m.updateReturns.push([
      {
        id: 21,
        stationOcppId: 'CS-1',
        provider: 'stripe',
        providerPaymentId: 'pi_1',
        preAuthAmountCents: 5000,
      },
    ]);
    m.recordGuestHold.mockResolvedValueOnce(null);
    m.findSessionRecord.mockResolvedValueOnce(record({ id: 77 }));

    expect(
      await linkGuestSessionToCharging(
        { token: 'tok_1', stationOcppId: 'CS-1', sessionId: 'ses_1' },
        deps,
      ),
    ).toEqual({ guestSessionId: 21, paymentRecordId: 77 });
  });

  it('returns null when no guest checkout matches', async () => {
    m.updateReturns.push([]);

    expect(
      await linkGuestSessionToCharging(
        { token: 'tok_x', stationOcppId: 'CS-1', sessionId: 'ses_1' },
        deps,
      ),
    ).toBeNull();
    expect(m.recordGuestHold).not.toHaveBeenCalled();
  });
});

describe('linkStartedGuestSession (finding G2)', () => {
  it('links the guest to the session of the transaction that carries its token', async () => {
    m.executeQueue.push([
      { session_id: 'ses_started', session_token: 'tok_1', station_ocpp_id: 'CS-1' },
    ]);
    m.updateReturns.push([{ id: 21, stationOcppId: 'CS-1', providerPaymentId: null }]);

    expect(await linkStartedGuestSession(21, deps)).toEqual({
      guestSessionId: 21,
      paymentRecordId: null,
    });
    expect(guestUpdates()[0]?.values).toMatchObject({
      chargingSessionId: 'ses_started',
      status: 'charging',
    });
    expect(logger.warn).toHaveBeenCalledWith(
      { guestSessionId: 21, chargingSessionId: 'ses_started' },
      'Guest transaction started but was not linked; linking it instead of releasing the hold',
    );
  });

  it('returns null when no transaction carries the token', async () => {
    expect(await linkStartedGuestSession(21, deps)).toBeNull();
    expect(m.updates).toHaveLength(0);
  });

  it('only looks at a guest that is not linked yet, so a linked one logs no warning', async () => {
    expect(await linkStartedGuestSession(21, deps)).toBeNull();

    const query = JSON.stringify(m.executed[0]);
    expect(query).toContain('guest_sessions.charging_session_id IS NULL');
    expect(query).toContain("guest_sessions.status = 'payment_authorized'");
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe('failGuestSessionOfFaultedSession (finding G5)', () => {
  it('fails a guest session still charging on the faulted session', async () => {
    m.updateReturns.push([{ id: 21 }]);

    expect(await failGuestSessionOfFaultedSession('ses_1', deps)).toBe(true);
    expect(guestUpdates()[0]?.values).toMatchObject({ status: 'failed' });
    // Sticky (P5): only from payment_authorized or charging.
    expect(JSON.stringify(guestUpdates()[0]?.where)).toContain(
      "IN ('payment_authorized', 'charging')",
    );
  });

  it('returns false when no open guest session belongs to the session', async () => {
    m.updateReturns.push([]);

    expect(await failGuestSessionOfFaultedSession('ses_1', deps)).toBe(false);
  });

  it('logs at warn and returns false on a database error (fail-open)', async () => {
    m.failures.updates = [new Error('db down')];

    expect(await failGuestSessionOfFaultedSession('ses_1', deps)).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ chargingSessionId: 'ses_1' }),
      'Failed to fail the guest session of a faulted charging session',
    );
  });
});

describe('handleGuestSessionEvent: TransactionEnded', () => {
  async function end(): Promise<void> {
    await handleGuestSessionEvent({ type: 'TransactionEnded', sessionId: 'ses_1' }, deps);
  }

  it('releases the hold of a cost below the provider minimum, without a receipt', async () => {
    provider.minimumChargeCents = () => 50;
    m.findSessionRecord.mockResolvedValue(record());
    m.selectQueue.push([finalizeGuest()], [chargedSession(22)]);

    await end();

    expect(provider.capture).not.toHaveBeenCalled();
    expect(provider.cancelHold).toHaveBeenCalledWith({
      paymentId: 'pi_1',
      merchantReference: 'sess_ses_1',
      idempotencyKey: 'cancel_pi_1',
    });
    expect(m.markCancelled).toHaveBeenCalledWith(
      11,
      {
        pendingRef: null,
        failureReason:
          'Capture below the provider minimum charge (50c EUR); 22c not collectable, hold released',
      },
      deps,
    );
    expect(m.markHoldFailed).not.toHaveBeenCalled();
    expect(m.updates.at(-1)?.values).toMatchObject({ status: 'completed' });
    expect(m.dispatchSystemNotification).not.toHaveBeenCalled();
  });

  it('captures a cost at exactly the provider minimum', async () => {
    provider.minimumChargeCents = () => 800;
    m.findSessionRecord.mockResolvedValue(record());
    m.selectQueue.push([finalizeGuest()], [chargedSession(800)], [receiptSession()]);

    await end();

    expect(provider.capture).toHaveBeenCalledWith(expect.objectContaining({ amountCents: 800 }));
    expect(provider.cancelHold).not.toHaveBeenCalled();
  });

  it("sends the receipt in the guest's checkout language", async () => {
    m.findSessionRecord.mockResolvedValue(record());
    m.selectQueue.push(
      [finalizeGuest({ language: 'zh' })],
      [chargedSession(800)],
      [receiptSession()],
    );

    await end();

    expect(m.dispatchSystemNotification).toHaveBeenCalledWith(
      { __client: true },
      'session.Receipt',
      { email: 'guest@example.com', language: 'zh' },
      expect.anything(),
      expect.anything(),
    );
  });

  it('captures a cost below the hold and sends the receipt', async () => {
    m.findSessionRecord.mockResolvedValue(record());
    m.selectQueue.push([finalizeGuest()], [chargedSession(800)], [receiptSession()]);

    await end();

    expect(registry.getPaymentProvider).toHaveBeenCalledWith('stripe');
    expect(provider.capture).toHaveBeenCalledWith({
      paymentId: 'pi_1',
      amountCents: 800,
      currency: 'EUR',
      merchantReference: 'sess_ses_1',
      payoutAccountId: null,
      feeTax: sessionChargeTax({ finalCostCents: 800, tariffTaxRate: null, costBreakdown: null }),
      platformFeePercent: 10,
      idempotencyKey: 'capture_pi_1',
    });
    expect(m.getPlatformFeePercent).toHaveBeenCalledWith('site_1');
    expect(m.markCaptured).toHaveBeenCalledWith(
      11,
      {
        capturedCents: 800,
        failureReason: null,
        pendingRef: null,
      },
      deps,
    );
    expect(guestUpdates().at(-1)?.values).toMatchObject({ status: 'completed' });
    expect(receiptClaims()).toHaveLength(1);
    expect(m.dispatchSystemNotification).toHaveBeenCalledWith(
      { __client: true },
      'session.Receipt',
      { email: 'guest@example.com' },
      expect.objectContaining({
        stationId: 'CS-1',
        energyDeliveredWh: 12000,
        transactionId: 'tx-guest',
        finalCostCents: 800,
        currency: 'EUR',
        costIncludesTax: false,
        partiallyPaid: false,
        durationMinutes: 30,
        startedAt: '2026-01-01T10:00:00.000Z',
        endedAt: '2026-01-01T10:30:00.000Z',
      }),
      ['/templates'],
    );
  });

  it('captures at most the hold and records the uncollected rest as a guest shortfall (TC-T3-33)', async () => {
    m.findSessionRecord
      .mockResolvedValueOnce(record({ preAuthAmountCents: 5000 }))
      // The receipt reads the record as the capture left it.
      .mockResolvedValueOnce(
        record({ preAuthAmountCents: 5000, status: 'captured', capturedAmountCents: 5000 }),
      );
    m.selectQueue.push(
      [finalizeGuest()],
      [chargedSession(6000)],
      [receiptSession({ finalCostCents: 6000, netCents: 5042, taxCents: 958 })],
    );

    await end();

    expect(provider.capture).toHaveBeenCalledWith(
      expect.objectContaining({ amountCents: 5000, idempotencyKey: 'capture_pi_1' }),
    );
    const captured = (await m.findRecord(11)) as { failureReason: string };
    expect(captured).toMatchObject({ status: 'captured', capturedAmountCents: 5000 });
    expect(captured.failureReason).toMatch(
      /^Guest shortfall: hold 5000c captured, 1000c uncollected/,
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ finalCost: 6000, holdCents: 5000, shortfallCents: 1000 }),
      'Guest session cost exceeds the hold; capturing the hold, shortfall uncollected',
    );
    expect(m.dispatchSystemNotification).toHaveBeenCalledWith(
      expect.anything(),
      'session.Receipt',
      { email: 'guest@example.com' },
      expect.objectContaining({
        finalCostCents: 6000,
        costIncludesTax: true,
        taxCents: 958,
        partiallyPaid: true,
        chargedCents: 5000,
        unpaidCents: 1000,
      }),
      ['/templates'],
    );
  });

  it('captures a cost billed at the hold without a shortfall and logs the tariff price above it', async () => {
    m.findSessionRecord.mockResolvedValue(record({ preAuthAmountCents: 265 }));
    m.selectQueue.push(
      [finalizeGuest()],
      [
        {
          ...chargedSession(265),
          costBreakdown: {
            basis: 'net',
            netCents: 247,
            taxCents: 18,
            grossCents: 265,
            taxLines: [{ taxRate: 0.0725, netCents: 247, taxCents: 18 }],
            components: null,
            pricedGrossCents: 266,
          },
        },
      ],
      [receiptSession()],
    );

    await end();

    expect(provider.capture).toHaveBeenCalledWith(expect.objectContaining({ amountCents: 265 }));
    expect(m.markCaptured).toHaveBeenCalledWith(
      11,
      {
        capturedCents: 265,
        failureReason: null,
        pendingRef: null,
      },
      deps,
    );
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ amountCents: 265, pricedCents: 266 }),
      'Capturing the guest payment at the hold; the tariff price above it is not billed',
    );
  });

  it('captures the full cost when the record has no hold amount', async () => {
    m.findSessionRecord.mockResolvedValue(record({ preAuthAmountCents: null }));
    m.selectQueue.push([finalizeGuest()], [chargedSession(9000)], [receiptSession()]);

    await end();

    expect(provider.capture).toHaveBeenCalledWith(expect.objectContaining({ amountCents: 9000 }));
    expect(m.markCaptured).toHaveBeenCalledWith(
      11,
      {
        capturedCents: 9000,
        failureReason: null,
        pendingRef: null,
      },
      deps,
    );
  });

  it('cancels the hold at a cost of 0', async () => {
    m.findSessionRecord.mockResolvedValue(record());
    m.selectQueue.push([finalizeGuest()], [chargedSession(null)], [receiptSession()]);

    await end();

    expect(provider.capture).not.toHaveBeenCalled();
    expect(provider.cancelHold).toHaveBeenCalledWith({
      paymentId: 'pi_1',
      merchantReference: 'sess_ses_1',
      idempotencyKey: 'cancel_pi_1',
    });
    expect(m.markCancelled).toHaveBeenCalledWith(
      11,
      { pendingRef: null, failureReason: null },
      deps,
    );
    expect(guestUpdates().at(-1)?.values).toMatchObject({ status: 'completed' });
  });

  // Finding JB-3: an async capture is final only once the provider confirms
  // it, so the receipt waits for the confirming webhook.
  it('sends no receipt while the provider has not confirmed the capture', async () => {
    m.findSessionRecord.mockResolvedValue(record());
    m.selectQueue.push([finalizeGuest()], [chargedSession(800)]);
    provider.capture.mockResolvedValueOnce({ state: 'pending', operationRef: 'op_1' });

    await end();

    expect(m.markCaptured).toHaveBeenCalledWith(
      11,
      {
        capturedCents: 800,
        failureReason: null,
        pendingRef: 'op_1',
      },
      deps,
    );
    expect(guestUpdates().at(-1)?.values).toMatchObject({ status: 'completed' });
    expect(receiptClaims()).toHaveLength(0);
    expect(m.dispatchSystemNotification).not.toHaveBeenCalled();
  });

  it('sends no receipt on a retry while the recorded capture is still pending', async () => {
    m.findSessionRecord.mockResolvedValue(
      record({ status: 'captured', pendingOperation: 'capture' }),
    );
    m.selectQueue.push([finalizeGuest()]);

    await end();

    expect(guestUpdates()[0]?.values).toMatchObject({ status: 'completed' });
    expect(receiptClaims()).toHaveLength(0);
    expect(m.dispatchSystemNotification).not.toHaveBeenCalled();
  });

  it('sends no second receipt when the receipt was claimed already', async () => {
    m.findSessionRecord.mockResolvedValue(record({ status: 'captured' }));
    m.selectQueue.push([finalizeGuest()]);
    m.updateReturns.push([]);

    await end();

    expect(receiptClaims()).toHaveLength(1);
    expect(m.dispatchSystemNotification).not.toHaveBeenCalled();
  });

  // Finding J7: a retry after a failed capture skipped the failed record and
  // succeeded, so the guest session stayed `charging` and the hold stayed open.
  it('fails the guest session and releases the hold of a record a failed capture left', async () => {
    m.findSessionRecord.mockResolvedValue(record({ status: 'failed' }));
    m.selectQueue.push([finalizeGuest()]);

    await end();

    expect(provider.capture).not.toHaveBeenCalled();
    expect(m.updates).toHaveLength(1);
    expect(m.updates[0]?.table).toEqual(guestTable());
    expect(m.updates[0]?.values).toMatchObject({ status: 'failed' });
    expect(m.markHoldFailed).not.toHaveBeenCalled();
    expect(provider.cancelHold).toHaveBeenCalledWith({
      paymentId: 'pi_1',
      merchantReference: 'sess_ses_1',
      idempotencyKey: 'cancel_pi_1',
    });
  });

  it.each(['captured', 'cancelled'])('skips a record already %s', async (status) => {
    m.findSessionRecord.mockResolvedValue(record({ status }));
    m.selectQueue.push([finalizeGuest({ status: 'completed' })]);

    await end();

    expect(provider.capture).not.toHaveBeenCalled();
    expect(provider.cancelHold).not.toHaveBeenCalled();
    expect(m.updates).toHaveLength(0);
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ paymentRecordId: 11, status }),
      'Skipping guest payment finalization, already terminal',
    );
  });

  // A retry after the capture was recorded but completing the guest session
  // failed: the record is captured, the guest session still charging.
  it('completes the guest session and sends the receipt of a capture recorded earlier', async () => {
    m.findSessionRecord.mockResolvedValue(record({ status: 'captured' }));
    m.selectQueue.push([finalizeGuest()], [receiptSession()]);

    await end();

    expect(provider.capture).not.toHaveBeenCalled();
    expect(provider.cancelHold).not.toHaveBeenCalled();
    expect(guestUpdates()).toHaveLength(1);
    expect(guestUpdates()[0]?.values).toMatchObject({ status: 'completed' });
    expect(receiptClaims()).toHaveLength(1);
    expect(m.dispatchSystemNotification).toHaveBeenCalledTimes(1);
  });

  it('completes the guest session of a below-minimum release recorded earlier, without a receipt', async () => {
    m.findSessionRecord.mockResolvedValue(
      record({ status: 'cancelled', failureReason: 'Capture below the provider minimum charge' }),
    );
    m.selectQueue.push([finalizeGuest()]);

    await end();

    expect(provider.cancelHold).not.toHaveBeenCalled();
    expect(m.updates[0]?.values).toMatchObject({ status: 'completed' });
    expect(m.dispatchSystemNotification).not.toHaveBeenCalled();
  });

  it('completes a free session without a record and sends the receipt', async () => {
    m.findSessionRecord.mockResolvedValue(null);
    m.selectQueue.push(
      [finalizeGuest()],
      // A session without a hold that cost nothing (no shortfall).
      [{ finalCostCents: 0 }],
      [receiptSession({ finalCostCents: 0 })],
    );

    await end();

    expect(registry.getPaymentProvider).not.toHaveBeenCalled();
    expect(guestUpdates()).toHaveLength(1);
    expect(guestUpdates()[0]?.values).toMatchObject({ status: 'completed' });
    expect(receiptClaims()).toHaveLength(1);
    expect(m.dispatchSystemNotification).toHaveBeenCalledTimes(1);
  });

  it('completes a session whose record has no payment id', async () => {
    m.findSessionRecord.mockResolvedValue(record({ providerPaymentId: null }));
    m.selectQueue.push(
      [finalizeGuest()],
      // A session without a hold that cost nothing (no shortfall).
      [{ finalCostCents: 0 }],
      [receiptSession()],
    );

    await end();

    expect(provider.capture).not.toHaveBeenCalled();
    expect(m.updates[0]?.values).toMatchObject({ status: 'completed' });
  });

  it('keeps the payment open when the pinned provider is not configured', async () => {
    m.findSessionRecord.mockResolvedValue(record());
    m.selectQueue.push([finalizeGuest()], [chargedSession(800)]);
    registry.getPaymentProvider.mockRejectedValue(new PaymentProviderNotConfiguredError('stripe'));

    // The hold is not collected, so the guest session is not completed.
    await expect(end()).rejects.toThrow('Payment provider stripe is not configured');

    expect(provider.capture).not.toHaveBeenCalled();
    expect(m.updates).toHaveLength(0);
    expect(m.dispatchSystemNotification).not.toHaveBeenCalled();
  });

  it('rethrows any other provider lookup error', async () => {
    m.findSessionRecord.mockResolvedValue(record());
    m.selectQueue.push([finalizeGuest()], [chargedSession(800)]);
    registry.getPaymentProvider.mockRejectedValue(new Error('registry down'));

    await expect(end()).rejects.toThrow('registry down');
    expect(m.updates).toHaveLength(0);
  });

  it('finishes a simulated hold with the simulated provider', async () => {
    m.findSessionRecord.mockResolvedValue(
      record({ provider: 'simulated', providerPaymentId: 'pi_sim_1' }),
    );
    m.selectQueue.push([finalizeGuest()], [chargedSession(800)], [receiptSession()]);

    await end();

    expect(registry.getPaymentProvider).toHaveBeenCalledWith('simulated');
  });

  // Finding J7: a transient error must leave the hold open, so the BullMQ
  // retry captures again with the same idempotency key (P7).
  it('leaves the record pre_authorized and rethrows on a transient capture error', async () => {
    m.findSessionRecord.mockResolvedValue(record());
    m.selectQueue.push([finalizeGuest()], [chargedSession(800)]);
    provider.capture.mockRejectedValue(new Error('provider 503'));

    await expect(end()).rejects.toThrow('provider 503');

    expect(m.markHoldFailed).not.toHaveBeenCalled();
    expect(m.markCaptured).not.toHaveBeenCalled();
    expect(provider.cancelHold).not.toHaveBeenCalled();
    expect(m.updates).toHaveLength(0);
    expect(m.dispatchSystemNotification).not.toHaveBeenCalled();
  });

  it('rethrows a non-Error throw without failing the record', async () => {
    m.findSessionRecord.mockResolvedValue(record());
    m.selectQueue.push([finalizeGuest()], [chargedSession(800)]);
    provider.capture.mockRejectedValue('weird');

    await expect(end()).rejects.toThrow('The payment provider did not answer');
    expect(m.markHoldFailed).not.toHaveBeenCalled();
  });

  it('asks an open capture again on a retry, with the stored request', async () => {
    m.findSessionRecord.mockResolvedValue(
      record({
        openCall: {
          operation: 'capture',
          key: 'capture_pi_1',
          requestedAt: new Date().toISOString(),
          triedAt: new Date().toISOString(),
          request: {
            amountCents: 700,
            merchantReference: 'sess_ses_1',
            feeTax: 0,
            platformFeePercent: 10,
          },
          authorizedCents: null,
          failureReason: null,
          onRefusal: 'fail',
          next: null,
        },
      }),
    );
    m.findRecord.mockResolvedValue(record({ status: 'captured', capturedAmountCents: 700 }));
    m.selectQueue.push([finalizeGuest()], [chargedSession(800)], [receiptSession()]);

    await end();

    expect(m.openPaymentCall).not.toHaveBeenCalled();
    expect(provider.capture).toHaveBeenCalledWith(
      expect.objectContaining({ amountCents: 700, idempotencyKey: 'capture_pi_1' }),
    );
    expect(guestUpdates().at(-1)?.values).toMatchObject({ status: 'completed' });
  });

  it('rethrows when recording a successful capture fails, and never cancels the hold', async () => {
    m.findSessionRecord.mockResolvedValue(record());
    m.selectQueue.push([finalizeGuest()], [chargedSession(800)]);
    m.markCaptured.mockRejectedValueOnce(new Error('db down'));

    await expect(end()).rejects.toThrow('db down');

    expect(provider.capture).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: 'capture_pi_1' }),
    );
    expect(m.markHoldFailed).not.toHaveBeenCalled();
    expect(provider.cancelHold).not.toHaveBeenCalled();
    expect(m.updates).toHaveLength(0);
  });

  it('fails the record and the guest session and releases the hold on a decline', async () => {
    m.findSessionRecord.mockResolvedValue(record());
    m.selectQueue.push([finalizeGuest()], [chargedSession(800)]);
    provider.capture.mockRejectedValue(
      new PaymentDeclinedError('Card declined', { code: 'card_declined' }),
    );

    await end();

    expect(m.markHoldFailed).toHaveBeenCalledWith(11, 'Card declined', deps);
    expect(m.markCaptured).not.toHaveBeenCalled();
    expect(m.updates).toHaveLength(1);
    expect(m.updates[0]?.table).toEqual(guestTable());
    expect(m.updates[0]?.values).toMatchObject({ status: 'failed' });
    expect(provider.cancelHold).toHaveBeenCalledWith({
      paymentId: 'pi_1',
      merchantReference: 'sess_ses_1',
      idempotencyKey: 'cancel_pi_1',
    });
    expect(m.dispatchSystemNotification).not.toHaveBeenCalled();
  });

  it('returns when the charging session row is missing', async () => {
    m.findSessionRecord.mockResolvedValue(record());
    m.selectQueue.push([finalizeGuest()], []);

    await end();

    expect(registry.getPaymentProvider).not.toHaveBeenCalled();
    expect(m.updates).toHaveLength(0);
  });

  it('is a no-op when no guest session is linked or carries the token', async () => {
    m.selectQueue.push([]);

    await end();

    // It looked for a guest whose token the transaction carries (G1).
    expect(m.executed).toHaveLength(1);
    expect(m.findSessionRecord).not.toHaveBeenCalled();
  });

  it('links a guest the link job never reached, then captures its hold (finding G1)', async () => {
    m.executeQueue.push([{ session_token: 'tok_1', station_ocpp_id: 'CS-1' }]);
    m.updateReturns.push([
      {
        id: 21,
        stationOcppId: 'CS-1',
        provider: 'stripe',
        providerPaymentId: 'pi_1',
        preAuthAmountCents: 5000,
      },
    ]);
    m.selectQueue.push(
      [], // no guest linked to the session yet
      [{ siteId: 'site_1' }], // hold record: the station's site
      [{ currency: 'EUR' }], // hold record: the session currency
      [finalizeGuest({ provider: 'stripe', providerPaymentId: 'pi_1' })], // linked now
      [chargedSession(800)],
      [receiptSession()],
    );
    m.findSessionRecord.mockResolvedValue(record());

    await end();

    expect(guestUpdates()[0]?.values).toMatchObject({
      chargingSessionId: 'ses_1',
      status: 'charging',
    });
    expect(m.recordGuestHold).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'ses_1', paymentId: 'pi_1' }),
      deps,
    );
    expect(provider.capture).toHaveBeenCalledWith(
      expect.objectContaining({ paymentId: 'pi_1', amountCents: 800 }),
    );
    expect(guestUpdates().at(-1)?.values).toMatchObject({ status: 'completed' });
  });

  it('writes a missing hold record before finalizing, never treating a held guest as free (finding G1)', async () => {
    m.findSessionRecord.mockResolvedValueOnce(null).mockResolvedValue(record());
    m.selectQueue.push(
      [finalizeGuest({ provider: 'stripe', providerPaymentId: 'pi_1', preAuthAmountCents: 5000 })],
      [{ siteId: 'site_1' }],
      [{ currency: 'EUR' }],
      [chargedSession(0)],
      [receiptSession({ finalCostCents: 0 })],
    );

    await end();

    expect(m.recordGuestHold).toHaveBeenCalledWith(
      {
        sessionId: 'ses_1',
        sitePaymentConfigId: 3,
        provider: 'stripe',
        paymentId: 'pi_1',
        currency: 'EUR',
        preAuthAmountCents: 5000,
      },
      deps,
    );
    // A cost of 0 releases the hold instead of leaving it open.
    expect(provider.cancelHold).toHaveBeenCalledWith(
      expect.objectContaining({ paymentId: 'pi_1', idempotencyKey: 'cancel_pi_1' }),
    );
    expect(logger.info).not.toHaveBeenCalledWith(
      { guestSessionId: 21 },
      'Free guest session completed',
    );
  });

  it('records a shortfall instead of a free completion for a cost without a hold', async () => {
    m.findSessionRecord.mockResolvedValue(null);
    m.selectQueue.push([finalizeGuest()], [{ finalCostCents: 450 }]);

    await end();

    expect(logger.error).toHaveBeenCalledWith(
      { guestSessionId: 21, chargingSessionId: 'ses_1', shortfallCents: 450 },
      'Guest shortfall: the session ended with a cost and no card hold; uncollected',
    );
    expect(guestUpdates().at(-1)?.values).toMatchObject({ status: 'failed' });
    expect(logger.info).not.toHaveBeenCalledWith(
      { guestSessionId: 21 },
      'Free guest session completed',
    );
    expect(m.dispatchSystemNotification).not.toHaveBeenCalled();
  });

  it('completes a payment terminal session with a cost: the terminal settles it, no shortfall', async () => {
    m.findSessionRecord.mockResolvedValue(null);
    m.selectQueue.push([finalizeGuest({ paymentTerminal: true })], [{ finalCostCents: 450 }]);

    await end();

    expect(logger.error).not.toHaveBeenCalled();
    expect(guestUpdates().at(-1)?.values).toMatchObject({ status: 'completed' });
    expect(logger.info).toHaveBeenCalledWith(
      { guestSessionId: 21 },
      'Payment terminal guest session completed',
    );
  });

  it('sends no receipt to a guest without an email', async () => {
    m.findSessionRecord.mockResolvedValue(null);
    m.selectQueue.push([{ ...finalizeGuest(), guestEmail: '' }]);

    await end();

    expect(m.dispatchSystemNotification).not.toHaveBeenCalled();
  });

  it('skips the receipt when the charging session is missing at receipt time', async () => {
    m.findSessionRecord.mockResolvedValue(null);
    m.selectQueue.push([finalizeGuest()], []);

    await end();

    expect(m.dispatchSystemNotification).not.toHaveBeenCalled();
  });

  it('formats a taxed receipt and defaults missing values', async () => {
    m.findSessionRecord.mockResolvedValue(null);
    m.selectQueue.push(
      [finalizeGuest()],
      // A session without a hold that cost nothing (no shortfall).
      [{ finalCostCents: 0 }],
      [
        receiptSession({
          energyDeliveredWh: null,
          finalCostCents: 1190,
          netCents: 1000,
          taxCents: 190,
          startedAt: null,
          endedAt: null,
        }),
      ],
    );

    await end();

    expect(m.dispatchSystemNotification).toHaveBeenCalledWith(
      expect.anything(),
      'session.Receipt',
      expect.anything(),
      // TC-T3-33: the label comes from the stored tax.
      expect.objectContaining({
        energyDeliveredWh: 0,
        finalCostCents: 1190,
        costIncludesTax: true,
        taxCents: 190,
        durationMinutes: 0,
      }),
      ['/templates'],
    );
  });

  it('logs and swallows a receipt notification failure', async () => {
    m.findSessionRecord.mockResolvedValue(null);
    m.selectQueue.push(
      [finalizeGuest()],
      // A session without a hold that cost nothing (no shortfall).
      [{ finalCostCents: 0 }],
      [receiptSession()],
    );
    m.dispatchSystemNotification.mockRejectedValue(new Error('smtp down'));

    await expect(end()).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ guestSessionId: 21 }),
      'Failed to send guest receipt notification',
    );
  });

  it('ignores an unrelated event type', async () => {
    await handleGuestSessionEvent({ type: 'StatusNotification', sessionId: 'ses_1' }, deps);

    expect(m.db.select).not.toHaveBeenCalled();
  });
});

describe('guestHoldTerms', () => {
  it('holds the session fee plus the configured hold when the hold is below the fee', async () => {
    m.holdTerms.mockResolvedValue({ ...TERMS, preAuthAmountCents: 50 });
    m.selectQueue.push([{ id: 'sta_1' }]);
    m.sessionFeeGrossCents.mockResolvedValue(217);
    expect(await guestHoldTerms(deps, 'site_1', 'CS-1')).toEqual({
      ...TERMS,
      preAuthAmountCents: 267,
      sessionFeeCents: 217,
    });
    expect(m.sessionFeeGrossCents).toHaveBeenCalledWith(
      { stationUuid: 'sta_1', driverUuid: null },
      { __client: true },
    );
  });

  it('keeps a hold that covers the session fee', async () => {
    m.selectQueue.push([{ id: 'sta_1' }]);
    m.sessionFeeGrossCents.mockResolvedValue(217);
    expect(await guestHoldTerms(deps, 'site_1', 'CS-1')).toEqual({
      ...TERMS,
      sessionFeeCents: 217,
    });
  });

  it('keeps the hold for an unknown station', async () => {
    m.selectQueue.push([]);
    expect(await guestHoldTerms(deps, 'site_1', 'CS-X')).toEqual({ ...TERMS, sessionFeeCents: 0 });
    expect(m.sessionFeeGrossCents).not.toHaveBeenCalled();
  });
});

describe('authorizeGuestHold', () => {
  const input: GuestHoldInput = {
    sessionToken: 'tok_1',
    stationOcppId: 'CS-1',
    evseId: 1,
    siteId: 'site_1',
    methodPayload: 'pm_card',
    guestEmail: 'guest@example.com',
    maxCostCents: 9000,
    maxEnergyWh: 20000,
    maxTimeSeconds: 3600,
    expiresAt: new Date('2026-01-01T11:00:00Z'),
  };

  it('returns not_configured when payments are off', async () => {
    registry.getActivePaymentProvider.mockResolvedValue(null);

    expect(await authorizeGuestHold(input, deps)).toEqual({ outcome: 'not_configured' });
    expect(provider.authorizeHold).not.toHaveBeenCalled();
  });

  it('returns not_configured when the active provider is not available', async () => {
    registry.getActivePaymentProvider.mockRejectedValue(
      new PaymentProviderNotConfiguredError('adyen'),
    );

    expect(await authorizeGuestHold(input, deps)).toEqual({ outcome: 'not_configured' });
  });

  it('returns not_configured when the selected provider has no credentials', async () => {
    registry.getActivePaymentProvider.mockRejectedValue(
      new PaymentProviderNotConfiguredError('adyen'),
    );

    expect(await authorizeGuestHold(input, deps)).toEqual({ outcome: 'not_configured' });
  });

  it('rethrows an unexpected provider lookup error', async () => {
    registry.getActivePaymentProvider.mockRejectedValue(new Error('settings unreadable'));

    await expect(authorizeGuestHold(input, deps)).rejects.toThrow('settings unreadable');
  });

  it('declines before any provider call when the payout account is not ready', async () => {
    m.holdTerms.mockResolvedValue({ ...TERMS, payoutAccountId: null, payoutBlocked: true });

    expect(await authorizeGuestHold(input, deps)).toEqual({
      outcome: 'declined',
      reason: 'This site cannot accept card payments yet',
      code: null,
      holdReleased: true,
    });
    expect(provider.authorizeHold).not.toHaveBeenCalled();
    expect(m.inserts).toHaveLength(0);
  });

  it.each([
    ['the account became ready', null, 'acct_site'],
    ['the account was removed', 'acct_site', null],
    ['the site moved to another account', 'acct_old', 'acct_site'],
  ])('refuses with setup_changed and places no hold when %s', async (_name, expected, current) => {
    m.holdTerms.mockResolvedValue({ ...TERMS, payoutAccountId: current });

    expect(await authorizeGuestHold({ ...input, expectedPayoutAccountId: expected }, deps)).toEqual(
      { outcome: 'setup_changed' },
    );
    expect(provider.authorizeHold).not.toHaveBeenCalled();
    expect(m.inserts).toHaveLength(0);
  });

  it('places the hold when the payout account is the one the form was built for', async () => {
    const result = await authorizeGuestHold(
      { ...input, expectedPayoutAccountId: 'acct_site' },
      deps,
    );

    expect(result.outcome).toBe('authorized');
    expect(provider.authorizeHold).toHaveBeenCalledWith(
      expect.objectContaining({ payoutAccountId: 'acct_site' }),
    );
  });

  it('places the hold, stores the guest session and caps the cost at the hold', async () => {
    const result = await authorizeGuestHold(input, deps);

    expect(result).toEqual({
      outcome: 'authorized',
      paymentId: 'pi_new',
      preAuthAmountCents: 5000,
    });
    expect(m.holdTerms).toHaveBeenCalledWith(deps, 'site_1');
    expect(provider.authorizeHold).toHaveBeenCalledWith({
      method: { kind: 'one_time', payload: 'pm_card' },
      initiator: 'shopper',
      merchantReference: 'guest_tok_1',
      amountCents: 5000,
      currency: 'EUR',
      payoutAccountId: 'acct_site',
      receiptEmail: 'guest@example.com',
      idempotencyKey: 'guest_preauth_tok_1',
    });
    expect(m.inserts).toHaveLength(1);
    expect(m.inserts[0]?.table).toEqual(guestTable());
    expect(m.inserts[0]?.values).toEqual({
      stationOcppId: 'CS-1',
      evseId: 1,
      provider: 'stripe',
      providerPaymentId: 'pi_new',
      guestEmail: 'guest@example.com',
      language: null,
      preAuthAmountCents: 5000,
      status: 'payment_authorized',
      startRequestedAt: expect.any(Date),
      sessionToken: 'tok_1',
      expiresAt: input.expiresAt,
      maxCostCents: 5000,
      maxEnergyWh: 20000,
      maxTimeSeconds: 3600,
      // No legal answers passed: the row stores none.
      legalAcceptances: null,
    });
  });

  it('stores the legal answers checked in the insert transaction (LA-L3)', async () => {
    const record = [{ documentKey: 'terms_of_service', versionId: 'ldv_t1', versionNumber: 1 }];
    legal.record.mockResolvedValueOnce(record);
    const answers = [{ documentKey: 'terms_of_service', versionId: 'ldv_t1' }];
    await authorizeGuestHold({ ...input, legalAnswers: answers }, deps);
    expect(legal.record).toHaveBeenCalledWith(answers, m.db);
    expect(m.inserts[0]?.values['legalAcceptances']).toEqual(record);
  });

  it('cancels the hold and stores nothing when a version was published before the insert (LA-L3)', async () => {
    const owed = [{ key: 'terms_of_service', versionId: 'ldv_t2', versionNumber: 2 }];
    legal.record.mockRejectedValueOnce(new legal.LegalAcceptanceRequiredError(owed));
    const outcome = await authorizeGuestHold(
      { ...input, legalAnswers: [{ documentKey: 'terms_of_service', versionId: 'ldv_t1' }] },
      deps,
    );
    expect(outcome).toEqual({ outcome: 'legal_required', owed, holdReleased: true });
    expect(m.inserts).toHaveLength(0);
    expect(provider.cancelHold).toHaveBeenCalledWith(
      expect.objectContaining({ paymentId: 'pi_new' }),
    );
  });

  it("stores the guest's checkout language on the guest session", async () => {
    await authorizeGuestHold({ ...input, language: 'de' }, deps);

    expect(m.inserts[0]?.values['language']).toBe('de');
  });

  it('keeps a cost limit below the hold and defaults a missing one to the hold', async () => {
    await authorizeGuestHold({ ...input, maxCostCents: 1200 }, deps);
    await authorizeGuestHold({ ...input, maxCostCents: null }, deps);

    expect(m.inserts[0]?.values['maxCostCents']).toBe(1200);
    expect(m.inserts[1]?.values['maxCostCents']).toBe(5000);
  });

  it('returns declined with the provider message', async () => {
    provider.authorizeHold.mockRejectedValue(
      new PaymentDeclinedError('Your card was declined.', { code: 'insufficient_funds' }),
    );

    expect(await authorizeGuestHold(input, deps)).toEqual({
      outcome: 'declined',
      reason: 'Your card was declined.',
      code: 'insufficient_funds',
      holdReleased: true,
    });
    expect(m.inserts).toHaveLength(0);
  });

  it('returns declined with a fallback reason for a non-Error throw', async () => {
    provider.authorizeHold.mockRejectedValue('weird');

    expect(await authorizeGuestHold(input, deps)).toEqual({
      outcome: 'declined',
      reason: 'Payment failed',
      code: null,
      // The provider gave no answer that says so: a hold may be on the card.
      holdReleased: false,
    });
  });

  it('returns not_configured when the provider reports missing credentials on the hold', async () => {
    provider.authorizeHold.mockRejectedValue(new PaymentProviderNotConfiguredError('stripe'));

    expect(await authorizeGuestHold(input, deps)).toEqual({ outcome: 'not_configured' });
  });

  it('cancels a hold that needs authentication and declines it', async () => {
    provider.authorizeHold.mockResolvedValue({
      status: 'action_required',
      paymentId: 'pi_3ds',
      action: { type: 'redirect' },
    });

    expect(await authorizeGuestHold(input, deps)).toEqual({
      outcome: 'declined',
      reason: 'Your card requires authentication.',
      code: 'authentication_required',
      holdReleased: true,
    });
    expect(provider.cancelHold).toHaveBeenCalledWith({
      paymentId: 'pi_3ds',
      merchantReference: 'guest_tok_1',
      idempotencyKey: 'cancel_pi_3ds',
    });
    expect(m.inserts).toHaveLength(0);
  });

  it('declines an action without a payment id and cancels nothing', async () => {
    provider.authorizeHold.mockResolvedValue({
      status: 'action_required',
      paymentId: null,
      action: { type: 'redirect' },
    });

    expect(await authorizeGuestHold(input, deps)).toMatchObject({ outcome: 'declined' });
    expect(provider.cancelHold).not.toHaveBeenCalled();
  });

  it('still declines when cancelling the pending hold fails', async () => {
    provider.authorizeHold.mockResolvedValue({
      status: 'action_required',
      paymentId: 'pi_3ds',
      action: { type: 'redirect' },
    });
    provider.cancelHold.mockRejectedValue(new Error('provider 500'));

    expect(await authorizeGuestHold(input, deps)).toMatchObject({ outcome: 'declined' });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ paymentId: 'pi_3ds' }),
      'Failed to cancel the guest hold',
    );
  });

  it('cancels the hold when the Buffer Time of a reservation began meanwhile', async () => {
    m.reservationAccess.mockResolvedValue({ refusal: 'RESERVATION_BUFFER_ACTIVE', own: null });

    expect(await authorizeGuestHold(input, deps)).toEqual({
      outcome: 'evse_in_use',
      holdReleased: true,
      reservation: 'RESERVATION_BUFFER_ACTIVE',
    });
    // Asked as a guest: nobody's reservation is his, whatever address he typed.
    expect(m.reservationAccess).toHaveBeenCalledWith(expect.anything(), null, expect.anything());
    expect(m.inserts).toHaveLength(0);
    expect(provider.cancelHold).toHaveBeenCalledTimes(1);
  });

  it('cancels the hold and stores nothing when another guest took the EVSE meanwhile', async () => {
    m.executeQueue.push([], [{ '?column?': 1 }]);

    expect(await authorizeGuestHold(input, deps)).toEqual({
      outcome: 'evse_in_use',
      holdReleased: true,
      reservation: null,
    });
    expect(m.inserts).toHaveLength(0);
    expect(provider.cancelHold).toHaveBeenCalledWith({
      paymentId: 'pi_new',
      merchantReference: 'guest_tok_1',
      idempotencyKey: 'cancel_pi_new',
    });
  });

  it('does not cancel a payment that is on another guest session', async () => {
    m.failures.insert = Object.assign(new Error('unique violation'), {
      constraint: 'uq_guest_sessions_provider_payment',
    });
    await expect(authorizeGuestHold(input, deps)).rejects.toThrow('unique violation');
    expect(provider.cancelHold).not.toHaveBeenCalled();
  });

  it('cancels the hold and rethrows when the guest session cannot be stored', async () => {
    m.failures.insert = new Error('unique violation');

    await expect(authorizeGuestHold(input, deps)).rejects.toThrow('unique violation');

    expect(provider.cancelHold).toHaveBeenCalledWith({
      paymentId: 'pi_new',
      merchantReference: 'guest_tok_1',
      idempotencyKey: 'cancel_pi_new',
    });
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ paymentId: 'pi_new', sessionToken: 'tok_1' }),
      'guest_sessions insert failed after the hold; cancelling it',
    );
  });
});

describe('rollbackGuestStart', () => {
  it('deletes the guest session and cancels its hold with the provider of the row', async () => {
    m.deletedRows.push({ provider: 'stripe' });
    await rollbackGuestStart({ sessionToken: 'tok_1', paymentId: 'pi_1' }, deps);

    expect(m.deletes).toEqual([guestTable()]);
    expect(registry.getPaymentProvider).toHaveBeenCalledWith('stripe');
    expect(provider.cancelHold).toHaveBeenCalledWith({
      paymentId: 'pi_1',
      merchantReference: 'guest_tok_1',
      idempotencyKey: 'cancel_pi_1',
    });
  });

  it('only deletes the guest session when there is no hold', async () => {
    await rollbackGuestStart({ sessionToken: 'tok_1', paymentId: null }, deps);

    expect(m.deletes).toHaveLength(1);
    expect(registry.getPaymentProvider).not.toHaveBeenCalled();
  });

  it('warns when the deleted row has no provider', async () => {
    await rollbackGuestStart({ sessionToken: 'tok_1', paymentId: 'pi_1' }, deps);
    expect(registry.getPaymentProvider).not.toHaveBeenCalled();
    expect(provider.cancelHold).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ paymentId: 'pi_1' }),
      'Failed to cancel guest PaymentIntent after start failure',
    );
  });

  it('warns when the hold provider is not available', async () => {
    m.deletedRows.push({ provider: 'stripe' });
    registry.getPaymentProvider.mockRejectedValue(new PaymentProviderNotConfiguredError('stripe'));

    await expect(
      rollbackGuestStart({ sessionToken: 'tok_1', paymentId: 'pi_1' }, deps),
    ).resolves.toBe(false);

    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ paymentId: 'pi_1' }),
      'Failed to cancel guest PaymentIntent after start failure',
    );
  });
});

describe('failExhaustedGuestCapture', () => {
  it('leaves a payment that is still open to the settlement job', async () => {
    m.findSessionRecord.mockResolvedValue(record());

    await failExhaustedGuestCapture('ses_1', 'capture failed', deps);

    // Running out of attempts says nothing about the payment.
    expect(m.updates).toHaveLength(0);
    expect(m.markHoldFailed).not.toHaveBeenCalled();
    expect(provider.cancelHold).not.toHaveBeenCalled();
  });

  it('cancels the hold of a record a failed capture already marked failed', async () => {
    m.findSessionRecord.mockResolvedValue(record({ status: 'failed' }));

    await failExhaustedGuestCapture('ses_1', 'boom', deps);

    expect(m.updates[0]?.values).toMatchObject({ status: 'failed' });
    expect(m.markHoldFailed).not.toHaveBeenCalled();
    expect(provider.cancelHold).toHaveBeenCalledTimes(1);
  });

  it('stops after the guest session when no hold is open', async () => {
    m.findSessionRecord.mockResolvedValue(record({ status: 'captured' }));

    await failExhaustedGuestCapture('ses_1', 'boom', deps);

    expect(m.updates).toHaveLength(1);
    expect(m.markHoldFailed).not.toHaveBeenCalled();
    expect(provider.cancelHold).not.toHaveBeenCalled();
  });

  it('stops after the guest session when there is no record', async () => {
    m.findSessionRecord.mockResolvedValue(null);

    await failExhaustedGuestCapture('ses_1', 'boom', deps);

    expect(m.markHoldFailed).not.toHaveBeenCalled();
  });

  it('fails the guest session but cancels nothing without a payment id', async () => {
    m.findSessionRecord.mockResolvedValue(record({ status: 'failed', providerPaymentId: null }));

    await failExhaustedGuestCapture('ses_1', 'boom', deps);

    expect(m.updates[0]?.values).toMatchObject({ status: 'failed' });
    expect(registry.getPaymentProvider).not.toHaveBeenCalled();
  });

  it('warns when the cancel fails (the hold expires by itself)', async () => {
    m.findSessionRecord.mockResolvedValue(record({ status: 'failed' }));
    provider.cancelHold.mockRejectedValue(new Error('provider 500'));

    await expect(failExhaustedGuestCapture('ses_1', 'boom', deps)).resolves.toBeUndefined();

    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'ses_1', paymentRecordId: 11 }),
      'Failed to cancel the guest hold after the capture failed; it expires by itself',
    );
  });
});

describe('expireGuestSessions', () => {
  it('claims each expired session first, then cancels the hold of each claimed one', async () => {
    m.selectQueue.push([{ id: 1 }, { id: 2 }, { id: 3 }]);
    m.updateReturns.push(
      [{ id: 1, provider: 'stripe', providerPaymentId: 'pi_a', sessionToken: 'tok_a' }],
      [{ id: 2, provider: null, providerPaymentId: null, sessionToken: 'tok_b' }],
      [{ id: 3, provider: 'simulated', providerPaymentId: 'pi_sim_c', sessionToken: 'tok_c' }],
    );

    expect(await expireGuestSessions(deps)).toBe(3);

    expect(provider.cancelHold).toHaveBeenCalledTimes(2);
    expect(provider.cancelHold).toHaveBeenCalledWith({
      paymentId: 'pi_a',
      merchantReference: 'guest_tok_a',
      idempotencyKey: 'cancel_pi_a',
    });
    expect(registry.getPaymentProvider).toHaveBeenCalledWith('simulated');
    expect(m.updates).toHaveLength(3);
    for (const update of m.updates) {
      expect(update.values).toMatchObject({ status: 'expired' });
      // The claim refuses a linked guest or one whose transaction started (P5, G2).
      const where = JSON.stringify(update.where);
      expect(where).toContain('IS NULL');
      expect(where).toContain('NOT EXISTS');
      expect(where).toContain('transaction_events');
    }
  });

  it('returns 0 when nothing expired', async () => {
    m.selectQueue.push([]);

    expect(await expireGuestSessions(deps)).toBe(0);
    expect(m.updates).toHaveLength(0);
  });

  it('links a guest whose transaction started instead of releasing its hold (finding G2)', async () => {
    m.selectQueue.push([{ id: 7 }]);
    m.updateReturns.push(
      [], // the claim refuses it: a transaction carries its token
      [{ id: 7, stationOcppId: 'CS-1', providerPaymentId: null }], // the link
    );
    m.executeQueue.push([
      { session_id: 'ses_started', session_token: 'tok_g', station_ocpp_id: 'CS-1' },
    ]);

    expect(await expireGuestSessions(deps)).toBe(0);

    expect(provider.cancelHold).not.toHaveBeenCalled();
    expect(guestUpdates().at(-1)?.values).toMatchObject({
      chargingSessionId: 'ses_started',
      status: 'charging',
    });
  });

  it('cancels nothing for a row another process claimed or linked meanwhile', async () => {
    m.selectQueue.push([{ id: 8 }]);
    m.updateReturns.push([]);

    expect(await expireGuestSessions(deps)).toBe(0);
    expect(provider.cancelHold).not.toHaveBeenCalled();
  });

  it('keeps the row expired when the cancel fails', async () => {
    m.selectQueue.push([{ id: 4 }]);
    m.updateReturns.push([
      { id: 4, provider: 'stripe', providerPaymentId: 'pi_d', sessionToken: 'tok_d' },
    ]);
    provider.cancelHold.mockRejectedValue(new Error('already cancelled'));

    expect(await expireGuestSessions(deps)).toBe(1);

    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ guestSessionId: 4 }),
      'Failed to cancel the guest hold on expiry; it expires by itself',
    );
    expect(m.updates).toHaveLength(1);
  });

  it('logs and continues when claiming a row fails, without cancelling its hold', async () => {
    m.selectQueue.push([{ id: 5 }, { id: 6 }]);
    m.failures.updates = [new Error('db write failed')];
    m.updateReturns.push([
      { id: 6, provider: null, providerPaymentId: null, sessionToken: 'tok_f' },
    ]);

    expect(await expireGuestSessions(deps)).toBe(1);

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ guestSessionId: 5 }),
      'Failed to mark guest session expired',
    );
    expect(m.updates).toHaveLength(2);
    expect(provider.cancelHold).not.toHaveBeenCalled();
  });
});

describe('guest 3DS round trip (P10a)', () => {
  const browser = { origin: 'https://portal.example', returnUrl: 'https://portal.example/r' };
  const input: GuestHoldInput = {
    sessionToken: 'tok_1',
    stationOcppId: 'CS-1',
    evseId: 1,
    siteId: 'site_1',
    methodPayload: { paymentMethod: { type: 'scheme' } },
    browser,
    guestEmail: 'guest@example.com',
    maxCostCents: null,
    maxEnergyWh: null,
    maxTimeSeconds: null,
    expiresAt: new Date('2099-01-01T00:00:00Z'),
  };
  const action = { provider: 'adyen', data: { type: 'redirect' } };
  const adyen = { ...provider, id: 'adyen' };

  function waiting(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id: 21,
      status: 'pending_payment',
      provider: 'adyen',
      providerPaymentId: null,
      preAuthAmountCents: 5000,
      expiresAt: new Date('2099-01-01T00:00:00Z'),
      ...overrides,
    };
  }

  beforeEach(() => {
    registry.getActivePaymentProvider.mockResolvedValue(adyen);
    registry.getPaymentProvider.mockResolvedValue(adyen);
  });

  it('stores a pending_payment session without Stripe ids and returns the client action', async () => {
    // activeProvider refuses adyen until the guard part lands; the shape is
    // the same for any provider with client actions.
    registry.getActivePaymentProvider.mockResolvedValue(provider);
    provider.authorizeHold.mockResolvedValue({
      status: 'action_required',
      paymentId: null,
      action,
    });

    expect(await authorizeGuestHold(input, deps)).toEqual({ outcome: 'action_required', action });
    expect(provider.authorizeHold).toHaveBeenCalledWith(
      expect.objectContaining({
        method: { kind: 'one_time', payload: input.methodPayload, browser },
        initiator: 'shopper',
        merchantReference: 'guest_tok_1',
      }),
    );
    expect(provider.cancelHold).not.toHaveBeenCalled();
    expect(m.inserts[0]?.values).toMatchObject({
      provider: 'stripe',
      providerPaymentId: null,
      status: 'pending_payment',
      startRequestedAt: null,
    });
  });

  it('continues with the details and authorizes the waiting session', async () => {
    m.selectQueue.push([waiting()]);
    adyen.continueHold.mockResolvedValue({
      status: 'authorized',
      paymentId: 'PSP1',
      authorizedCents: 5000,
    });

    expect(
      await continueGuestHold({ sessionToken: 'tok_1', details: { redirectResult: 'abc' } }, deps),
    ).toEqual({ outcome: 'authorized', paymentId: 'PSP1', preAuthAmountCents: 5000 });
    const call = adyen.continueHold.mock.calls[0]?.[0] as { idempotencyKey: string };
    expect(call).toMatchObject({
      paymentId: null,
      merchantReference: 'guest_tok_1',
      details: { redirectResult: 'abc' },
    });
    expect(call.idempotencyKey).toMatch(/^guest_details_tok_1_[0-9a-f]{24}$/);
    expect(call.idempotencyKey.length).toBeLessThanOrEqual(64);
    expect(m.updates.at(-1)?.values).toMatchObject({
      providerPaymentId: 'PSP1',
      status: 'payment_authorized',
    });
  });

  it('answers a session the webhook already authorized without a provider call', async () => {
    m.selectQueue.push([waiting({ status: 'payment_authorized', providerPaymentId: 'PSP1' })]);
    expect(await continueGuestHold({ sessionToken: 'tok_1', details: {} }, deps)).toEqual({
      outcome: 'authorized',
      paymentId: 'PSP1',
      preAuthAmountCents: 5000,
    });
    expect(adyen.continueHold).not.toHaveBeenCalled();
  });

  it.each([
    ['an unknown token', []],
    ['an expired session', [waiting({ expiresAt: new Date('2000-01-01T00:00:00Z') })]],
    ['a failed session', [waiting({ status: 'failed' })]],
  ])('returns not_pending for %s', async (_label, rows) => {
    m.selectQueue.push(rows);
    expect(await continueGuestHold({ sessionToken: 'tok_1', details: {} }, deps)).toEqual({
      outcome: 'not_pending',
    });
    expect(adyen.continueHold).not.toHaveBeenCalled();
  });

  it('returns another client action and stores a payment id it learns', async () => {
    m.selectQueue.push([waiting()]);
    adyen.continueHold.mockResolvedValue({ status: 'action_required', paymentId: 'PSP1', action });
    expect(await continueGuestHold({ sessionToken: 'tok_1', details: {} }, deps)).toEqual({
      outcome: 'action_required',
      action,
    });
    expect(m.updates.at(-1)?.values).toMatchObject({ providerPaymentId: 'PSP1' });
  });

  it('fails the session on a refusal', async () => {
    m.selectQueue.push([waiting()]);
    adyen.continueHold.mockRejectedValue(new PaymentDeclinedError('Refused'));
    expect(await continueGuestHold({ sessionToken: 'tok_1', details: {} }, deps)).toEqual({
      outcome: 'declined',
      reason: 'Refused',
      code: null,
      holdReleased: true,
    });
    expect(m.updates.at(-1)?.values).toMatchObject({ status: 'failed' });
  });

  it('cancels a hold authorized after the session stopped waiting', async () => {
    m.selectQueue.push([waiting()]);
    m.updateReturns.push([]);
    adyen.continueHold.mockResolvedValue({
      status: 'authorized',
      paymentId: 'PSP1',
      authorizedCents: 5000,
    });
    expect(await continueGuestHold({ sessionToken: 'tok_1', details: {} }, deps)).toEqual({
      outcome: 'closed',
      holdReleased: true,
    });
    expect(adyen.cancelHold).toHaveBeenCalledWith({
      paymentId: 'PSP1',
      merchantReference: 'guest_tok_1',
      idempotencyKey: 'cancel_PSP1',
    });
  });

  it('returns not_configured when the pinned provider is gone', async () => {
    m.selectQueue.push([waiting()]);
    registry.getPaymentProvider.mockRejectedValue(new PaymentProviderNotConfiguredError('adyen'));
    expect(await continueGuestHold({ sessionToken: 'tok_1', details: {} }, deps)).toEqual({
      outcome: 'not_configured',
    });
  });

  describe('attachGuestAuthorisation (O4)', () => {
    const attach = { provider: 'adyen', sessionToken: 'tok_1', paymentId: 'PSP1' };

    it('attaches the authorisation to a waiting session', async () => {
      m.selectQueue.push([{ id: 21, provider: 'adyen', providerPaymentId: null }]);
      expect(await attachGuestAuthorisation(attach)).toBe('attached');
      expect(m.updates.at(-1)?.values).toMatchObject({
        providerPaymentId: 'PSP1',
        status: 'payment_authorized',
      });
    });

    it('reports a session that already holds the payment', async () => {
      m.selectQueue.push([{ id: 21, provider: 'adyen', providerPaymentId: 'PSP1' }]);
      m.updateReturns.push([]);
      expect(await attachGuestAuthorisation(attach)).toBe('already_attached');
    });

    it('reports an orphan when the session no longer waits or holds another payment', async () => {
      m.selectQueue.push([{ id: 21, provider: 'adyen', providerPaymentId: 'OTHER' }]);
      m.updateReturns.push([]);
      expect(await attachGuestAuthorisation(attach)).toBe('orphan');
    });

    it('reports a missing session', async () => {
      m.selectQueue.push([]);
      expect(await attachGuestAuthorisation(attach)).toBe('missing');
      expect(m.updates).toHaveLength(0);
    });
  });

  it('records pending captures and cancels at guest finalization', async () => {
    m.findSessionRecord.mockResolvedValue(record());
    provider.capture.mockResolvedValue({ state: 'pending', operationRef: 'CAP1' });
    registry.getPaymentProvider.mockResolvedValue(provider);
    m.selectQueue.push([finalizeGuest()], [chargedSession(800)], [receiptSession()]);
    await handleGuestSessionEvent({ type: 'TransactionEnded', sessionId: 'ses_1' }, deps);
    expect(m.markCaptured).toHaveBeenCalledWith(
      11,
      {
        capturedCents: 800,
        failureReason: null,
        pendingRef: 'CAP1',
      },
      deps,
    );

    provider.cancelHold.mockResolvedValue({ state: 'pending', operationRef: 'CXL1' });
    m.selectQueue.push([finalizeGuest()], [chargedSession(0)], [receiptSession()]);
    await handleGuestSessionEvent({ type: 'TransactionEnded', sessionId: 'ses_1' }, deps);
    expect(m.markCancelled).toHaveBeenCalledWith(
      11,
      { pendingRef: 'CXL1', failureReason: null },
      deps,
    );
  });
});

describe('claimGuestStart (P10 Part B)', () => {
  const PLACE = [{ stationOcppId: 'CS-1', evseId: 2 }];

  it('claims the start of an authorized session once, under the lock of the EVSE', async () => {
    m.selectQueue.push(PLACE, [{ paymentId: 'PSP1' }]);
    m.rowLocks.length = 0;

    expect(await claimGuestStart('tok_1')).toEqual({
      claim: 'claimed',
      stationOcppId: 'CS-1',
      evseId: 2,
      paymentId: 'PSP1',
    });
    // The row is locked too: the expiry job cannot fail it before the claim is written.
    expect(m.rowLocks).toEqual(['update']);
    const [lock, taken] = m.executed.map((query) => JSON.stringify(query));
    expect(lock).toContain('pg_advisory_xact_lock');
    expect(lock).toContain('evtivity:evse-start:CS-1:2');
    expect(taken).toContain('tok_1');
    const update = m.updates.at(-1);
    expect(update?.values).toEqual({
      startRequestedAt: expect.any(Date),
      updatedAt: expect.any(Date),
    });
    expect(JSON.stringify(update?.where)).toContain('payment_authorized');
    expect(JSON.stringify(update?.where)).toContain('IS NULL');
  });

  it('fails the session when another guest has the EVSE, so no later request starts it', async () => {
    m.selectQueue.push(PLACE, [{ paymentId: 'PSP1' }]);
    m.executeQueue.push([], [{ '?column?': 1 }]);

    expect(await claimGuestStart('tok_1')).toEqual({
      claim: 'evse_in_use',
      paymentId: 'PSP1',
      reservation: null,
    });
    expect(m.updates.at(-1)?.values).toMatchObject({ status: 'failed' });
  });

  it('fails the session when a reservation began while the bank checked the card', async () => {
    m.selectQueue.push(PLACE, [{ paymentId: 'PSP1' }]);
    m.reservationAccess.mockResolvedValue({ refusal: 'CONNECTOR_RESERVED', own: null });

    expect(await claimGuestStart('tok_1')).toEqual({
      claim: 'evse_in_use',
      paymentId: 'PSP1',
      reservation: 'CONNECTOR_RESERVED',
    });
    expect(m.updates).toHaveLength(1);
    expect(m.updates[0]?.values).toMatchObject({ status: 'failed' });
  });

  it('reports a start another request already sent, without asking for the EVSE', async () => {
    m.selectQueue.push(PLACE, [], [{ startRequestedAt: new Date() }]);

    expect(await claimGuestStart('tok_1')).toEqual({ claim: 'already_requested' });
    expect(m.executed).toHaveLength(1);
    expect(m.updates).toHaveLength(0);
  });

  it('reports a session that cannot be started (unknown, waiting, expired)', async () => {
    m.selectQueue.push([], PLACE, [], [{ startRequestedAt: null }]);

    expect(await claimGuestStart('tok_1')).toEqual({ claim: 'not_startable' });
    expect(await claimGuestStart('tok_1')).toEqual({ claim: 'not_startable' });
  });
});

describe('sendGuestReceiptForSession (finding JB-3)', () => {
  it('sends the guest receipt once the provider confirmed the capture', async () => {
    m.selectQueue.push([finalizeGuest()], [receiptSession()]);

    await sendGuestReceiptForSession('ses_1', deps);

    expect(receiptClaims()).toHaveLength(1);
    expect(m.dispatchSystemNotification).toHaveBeenCalledWith(
      { __client: true },
      'session.Receipt',
      { email: 'guest@example.com' },
      expect.objectContaining({ stationId: 'CS-1', finalCostCents: 800 }),
      ['/templates'],
    );
  });

  it('does nothing for a session without a guest session', async () => {
    await sendGuestReceiptForSession('ses_1', deps);

    expect(m.updates).toHaveLength(0);
    expect(m.dispatchSystemNotification).not.toHaveBeenCalled();
  });
});
