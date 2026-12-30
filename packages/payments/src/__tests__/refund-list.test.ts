// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { refundableCents } from '@evtivity/lib/payment-refundable';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { OpenRefundCall, ProviderRefundEntry } from '@evtivity/database';
import {
  mergeRefunds,
  openAfterRefunds,
  refundList,
  refundTotals,
  succeededCents,
  toldRefunds,
} from '../refund-list.js';
import type { RefundRecord, ReportedRefund } from '../refund-list.js';

const AT = '2026-12-01T10:00:00.000Z';

function entry(
  refundId: string,
  amountCents: number,
  state: ProviderRefundEntry['state'] = 'succeeded',
  paymentId = 'hold',
): ProviderRefundEntry {
  return { refundId, paymentId, amountCents, state, requestedAt: AT };
}

function record(overrides: Partial<RefundRecord> = {}): RefundRecord {
  return {
    id: 7,
    status: 'captured',
    providerPaymentId: 'hold',
    capturedAmountCents: 4000,
    refundedAmountCents: 0,
    preAuthAmountCents: 4000,
    metadata: null,
    providerRefunds: [],
    openCall: null,
    updatedAt: new Date(AT),
    ...overrides,
  };
}

/** Hold 2000, top-ups 600 and 400. */
const WITH_TOP_UPS = {
  capturedAmountCents: 3000,
  preAuthAmountCents: 2000,
  metadata: {
    topUps: [
      { paymentId: 't1', amountCents: 600, refundedCents: 0 },
      { paymentId: 't2', amountCents: 400, refundedCents: 0 },
    ],
  },
};

const report = (
  refundId: string,
  state: ReportedRefund['state'],
  amountCents = 1000,
): ReportedRefund => ({ refundId, paymentId: 'hold', amountCents, state });

describe('mergeRefunds', () => {
  it('adds a refund once, however often it is reported', () => {
    const row = record();
    const first = mergeRefunds(row, { refunds: [report('r1', 'succeeded')] });
    expect(first.changes).toMatchObject([{ from: null, entry: { refundId: 'r1' } }]);
    const again = mergeRefunds(record({ providerRefunds: first.list }), {
      refunds: [report('r1', 'succeeded'), report('r1', 'succeeded')],
    });
    expect(again).toEqual({ list: first.list, changes: [] });
  });

  const states = ['pending', 'succeeded', 'failed'] as const;
  it.each(states.flatMap((from) => states.map((to) => [from, to] as const)))(
    'a %s refund that is reported as %s only moves forward',
    (from, to) => {
      const { list, changes } = mergeRefunds(
        record({ providerRefunds: [entry('r1', 1000, from)] }),
        { refunds: [report('r1', to)] },
      );
      const forward = states.indexOf(to) > states.indexOf(from);
      expect(list).toMatchObject([{ refundId: 'r1', state: forward ? to : from }]);
      expect(changes).toHaveLength(forward ? 1 : 0);
      if (forward) expect(changes[0]?.from).toBe(from);
    },
  );

  it('marks a refund that failed after it was done for the operators, and no other', () => {
    const list = [entry('done', 1000), entry('waiting', 500, 'pending')];
    const merged = mergeRefunds(record({ providerRefunds: list }), {
      refunds: [report('done', 'failed'), report('waiting', 'failed'), report('new', 'failed')],
    });
    expect(merged.list.map((r) => [r.refundId, r.cameBack])).toEqual([
      ['done', 'to_tell'],
      ['waiting', undefined],
      ['new', undefined],
    ]);
    // The events of one refund in the wrong order say the same.
    const late = mergeRefunds(record({ providerRefunds: merged.list }), {
      refunds: [report('waiting', 'succeeded')],
    });
    expect(late.list[1]).toMatchObject({ state: 'failed', cameBack: 'to_tell' });
    // Told once, however often it is reported again.
    const told = toldRefunds(merged.list);
    expect(told[0]?.cameBack).toBe('told');
    const again = mergeRefunds(record({ providerRefunds: told }), {
      refunds: [report('done', 'succeeded'), report('done', 'failed')],
    });
    expect(again).toEqual({ list: told, changes: [] });
  });

  it('learns that a listed refund is ours, and keeps its key', () => {
    const { list, changes } = mergeRefunds(record({ providerRefunds: [entry('r1', 1000)] }), {
      refunds: [{ ...report('r1', 'pending'), key: 'k1' }],
    });
    expect(list).toMatchObject([{ state: 'succeeded', key: 'k1' }]);
    expect(changes).toEqual([]);
    const later = mergeRefunds(record({ providerRefunds: list }), {
      refunds: [report('r1', 'failed')],
    });
    expect(later.list).toMatchObject([{ state: 'failed', key: 'k1' }]);
  });
});

describe('an amount refunded by an earlier release', () => {
  it('is one entry per charge, with what the list does not explain', () => {
    const row = record({
      ...WITH_TOP_UPS,
      refundedAmountCents: 2300,
      metadata: {
        topUps: [
          { paymentId: 't1', amountCents: 600, refundedCents: 300 },
          { paymentId: 't2', amountCents: 400, refundedCents: 0 },
        ],
      },
      providerRefunds: [entry('r1', 500), entry('r2', 700, 'pending')],
    });
    expect(refundList(row)).toMatchObject([
      { kind: 'earlier', paymentId: 'hold', amountCents: 1500, settledAt: AT },
      { kind: 'earlier', paymentId: 't1', amountCents: 300 },
      { refundId: 'r1' },
      { refundId: 'r2' },
    ]);
  });

  it('is not made when the list explains the amount, also a capped one', () => {
    const list = [entry('r1', 3000), entry('r2', 3000)];
    const row = record({ status: 'refunded', refundedAmountCents: 4000, providerRefunds: list });
    expect(refundList(row)).toBe(list);
  });

  it('is replaced once the refunds of its charge are read, never counted beside them', () => {
    const row = record({ status: 'partially_refunded', refundedAmountCents: 1000 });
    const kept = mergeRefunds(row, { refunds: [report('r2', 'succeeded', 500)] });
    expect(refundTotals(row, kept.list).refundedAmountCents).toBe(1500);

    const after = record({
      status: 'partially_refunded',
      refundedAmountCents: 1500,
      providerRefunds: kept.list,
    });
    const read = mergeRefunds(after, {
      refunds: [report('r1', 'succeeded'), report('r2', 'succeeded', 500)],
      allOf: ['hold'],
    });
    expect(read.list.map((r) => r.refundId).sort()).toEqual(['r1', 'r2']);
    expect(refundTotals(after, read.list).refundedAmountCents).toBe(1500);
    // Reading another charge replaces nothing.
    expect(mergeRefunds(after, { refunds: [], allOf: ['t1'] }).list).toEqual(kept.list);
  });
});

describe('refundTotals', () => {
  it.each([
    [[], 'captured', 0],
    [[entry('r1', 1000, 'pending'), entry('r2', 500, 'failed')], 'captured', 0],
    [[entry('r1', 1000), entry('r2', 500, 'pending')], 'partially_refunded', 1000],
    [[entry('r1', 3000), entry('r2', 1000)], 'refunded', 4000],
    [[entry('r1', 3000), entry('r2', 3000)], 'refunded', 4000],
  ] as const)('counts what succeeded, up to the captured amount (%#)', (list, status, cents) => {
    for (const from of ['captured', 'partially_refunded', 'refunded'] as const) {
      expect(refundTotals(record({ status: from }), list)).toEqual({
        status,
        refundedAmountCents: cents,
        topUps: [],
      });
    }
  });

  it('counts per charge, each up to what it took', () => {
    const list = [
      // More than the hold took.
      entry('r1', 2500),
      entry('r2', 900, 'succeeded', 't1'),
      entry('r3', 100, 'succeeded', 't2'),
    ];
    expect(refundTotals(record(WITH_TOP_UPS), list)).toEqual({
      status: 'partially_refunded',
      refundedAmountCents: 2700,
      topUps: [
        { paymentId: 't1', amountCents: 600, refundedCents: 600 },
        { paymentId: 't2', amountCents: 400, refundedCents: 100 },
      ],
    });
  });

  it.each(['pre_authorized', 'failed', 'cancelled', 'pending'] as const)(
    'leaves a %s payment alone: nothing was taken',
    (status) => {
      expect(refundTotals(record({ status }), [entry('r1', 1000)])).toMatchObject({
        status,
        refundedAmountCents: 0,
      });
    },
  );
});

describe('openAfterRefunds', () => {
  const piece = (key: string, amountCents: number) => ({
    paymentId: 'hold',
    kind: 'hold' as const,
    amountCents,
    key,
  });
  const open: OpenRefundCall = {
    operation: 'refund',
    key: 'k1',
    requestedAt: AT,
    triedAt: AT,
    request: {
      amountCents: 700,
      merchantReference: '',
      pieces: [piece('k1', 500), piece('k2', 200)],
      actorUserId: null,
      actionReason: null,
    },
  };

  it('closes the piece whose key is listed, in any state', () => {
    for (const state of ['pending', 'succeeded', 'failed'] as const) {
      const left = openAfterRefunds(open, [{ ...entry('r1', 500, state), key: 'k1' }], 'captured');
      expect(left).toMatchObject({
        key: 'k2',
        request: { amountCents: 200, pieces: [{ key: 'k2' }] },
      });
      const both = [
        { ...entry('r1', 500, state), key: 'k1' },
        { ...entry('r2', 200), key: 'k2' },
      ];
      expect(openAfterRefunds(open, both, 'refunded')).toBeNull();
    }
  });

  it('takes no amount for a proof', () => {
    const others = [entry('r1', 500), entry('r2', 700), entry('r3', 4000)];
    expect(openAfterRefunds(open, others, 'refunded')).toBe(open);
  });

  it('ends one nobody can answer once everything is refunded', () => {
    const stopped = { ...open, stoppedAt: AT };
    expect(openAfterRefunds(stopped, [], 'partially_refunded')).toBe(stopped);
    expect(openAfterRefunds(stopped, [], 'refunded')).toBeNull();
  });

  it('counts the open refund, the pending and the done ones out of the room', () => {
    const row = record({
      refundedAmountCents: 1000,
      providerRefunds: [entry('r1', 1000), entry('r2', 300, 'pending'), entry('r3', 900, 'failed')],
      openCall: open,
    });
    expect(refundableCents(row)).toBe(2000);
    expect(refundableCents({ ...row, openCall: null })).toBe(2700);
    expect(refundableCents({ ...row, openCall: { ...open, stoppedAt: AT } })).toBe(2700);
    expect(succeededCents(row)).toBe(1000);
  });
});

describe('only recordRefunds writes what follows from the refunds', () => {
  const root = join(import.meta.dirname, '../../..');
  const WRITER = /\b(update|insert)\(paymentRecords\)|(UPDATE|INSERT INTO) "?payment_records/;
  // A write: a drizzle property that is no column read, an SQL assignment, or an insert list.
  const WRITES =
    /\b(refundedAmountCents|providerRefunds): (?!z\b|number|paymentRecords\.|(locked|row|record)\.)|\b(refunded_amount_cents|provider_refunds)"?( = |,)/;

  function sources(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const path = join(dir, e.name);
      if (e.isDirectory()) {
        return /^(__tests__|__integration__|node_modules|dist|testing|i18n)$/.test(e.name)
          ? []
          : sources(path);
      }
      return e.name.endsWith('.ts') ? [path] : [];
    });
  }

  it('in no other file', () => {
    const writers = ['api', 'payments', 'worker', 'services', 'ocpp', 'database']
      .flatMap((name) => sources(join(root, name, 'src')))
      .filter((path) => {
        const code = readFileSync(path, 'utf8');
        return WRITER.test(code) && WRITES.test(code);
      })
      .map((path) => path.slice(root.length + 1));
    expect(writers).toEqual([
      'payments/src/payment-records.ts',
      // Demo data, inserted with the record.
      'database/src/seed-demo-features.ts',
      'database/src/seed.ts',
    ]);
  });

  it('and the request ids of refunds only in refund-requests.ts', () => {
    const users = ['api', 'payments', 'worker', 'services', 'ocpp', 'database']
      .flatMap((name) => sources(join(root, name, 'src')))
      .filter((path) =>
        /paymentRefundRequests|payment_refund_requests/.test(readFileSync(path, 'utf8')),
      )
      .map((path) => path.slice(root.length + 1));
    expect(users).toEqual(['payments/src/refund-requests.ts', 'database/src/schema/payments.ts']);
  });

  it('nowhere else in payment-records.ts', () => {
    const code = readFileSync(join(import.meta.dirname, '../payment-records.ts'), 'utf8');
    const start = code.indexOf('export async function recordRefunds(');
    const end = code.indexOf('\n}\n', start);
    expect(WRITES.test(code.slice(start, end))).toBe(true);
    expect(WRITES.exec(code.slice(0, start) + code.slice(end))).toBeNull();
  });
});
