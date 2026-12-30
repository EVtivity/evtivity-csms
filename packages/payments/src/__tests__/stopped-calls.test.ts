// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The history of a payment request nobody could answer, once an operator says what happened: one
// note, stored after the commit. What the answers change is in `273-payment-simulation`.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const results: unknown[][] = [];
  const events: string[] = [];
  // Every statement answers with the next result, whatever it asks.
  const statement = (): unknown =>
    new Proxy(() => undefined, {
      get: (_target, key) =>
        key === 'then'
          ? (resolve: (rows: unknown) => void) => {
              resolve(results.shift() ?? []);
            }
          : statement,
      apply: statement,
    });
  const db = {
    select: statement,
    update: statement,
    execute: () => Promise.resolve([]),
    transaction: async (run: (tx: unknown) => Promise<unknown>) => {
      const result = await run(db);
      events.push('commit');
      return result;
    },
  };
  const writeAudit = vi.fn((_table: unknown, row: { action: string }) => {
    events.push(row.action);
    return Promise.resolve();
  });
  return { results, events, db, writeAudit };
});

vi.mock('@evtivity/database', async (original) => ({
  ...(await original<typeof import('@evtivity/database')>()),
  db: h.db,
  writeAudit: h.writeAudit,
}));

import type { PaymentContext } from '../context.js';
import { settleStoppedCall } from '../stopped-calls.js';

const ASKED = '2026-12-29T10:00:00.000Z';
const record = {
  id: 9,
  sessionId: null,
  provider: 'adyen',
  providerPaymentId: 'PSP1',
  status: 'pre_authorized',
  chargeType: 'session',
  preAuthAmountCents: 2000,
  capturedAmountCents: null,
  providerRefunds: [],
  metadata: null,
  openCall: {
    operation: 'capture',
    key: 'cap_9',
    requestedAt: ASKED,
    stoppedAt: ASKED,
    request: { amountCents: 1500 },
    next: null,
  },
};
const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const ctx = {
  logger,
  actor: { actor: 'operator', actorUserId: 'usr_1' },
} as unknown as PaymentContext;
const settle = (answer: Parameters<typeof settleStoppedCall>[0]['answer']) =>
  settleStoppedCall({ recordId: 9, requestedAt: ASKED, answer, actorUserId: 'usr_1' }, ctx);

describe('settleStoppedCall: the note of the answer', () => {
  beforeEach(() => {
    h.results.length = 0;
    h.events.length = 0;
    h.writeAudit.mockClear();
  });

  it('taken: names the amount and the reference, after the commit', async () => {
    const captured = { failureReason: null, openCall: null, refunds: [] };
    // The record, no payment with the reference, the answer, the next top-up, the capture, the record.
    h.results.push([record], [], [], [], [captured], [record]);
    const settled = await settle({ taken: true, amountCents: 1400, reference: 'PSP2' });
    expect(settled).toMatchObject({ status: 'settled', operation: 'capture' });
    expect(h.events).toEqual(['commit', 'captured']);
    expect(h.writeAudit.mock.calls[0]?.[1]).toMatchObject({
      entityId: '9',
      actor: 'operator',
      actorUserId: 'usr_1',
      after: { status: 'captured', capturedAmountCents: 1400 },
      notes: 'Taken, an operator found at the payment provider: 1400c, reference PSP2',
      at: expect.any(Date),
    });
  });

  it('not taken: says who closed the request, after the commit', async () => {
    // The record, the hold left to the operator, the answer, the record.
    h.results.push([record], [record], [], [record]);
    expect(await settle({ taken: false })).toMatchObject({ status: 'settled' });
    expect(h.events).toEqual(['commit', 'pre_authorized']);
    expect(h.writeAudit.mock.calls[0]?.[1]).toMatchObject({
      actorUserId: 'usr_1',
      before: { status: 'pre_authorized', openRequest: 'capture' },
      after: { status: 'pre_authorized', openRequest: null },
      notes: 'Not taken, an operator found at the payment provider (capture of 1500c, key cap_9)',
      at: expect.any(Date),
    });
  });
});
