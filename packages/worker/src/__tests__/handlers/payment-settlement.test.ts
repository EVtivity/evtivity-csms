// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Logger } from 'pino';

const m = vi.hoisted(() => ({
  run: vi.fn(),
  notices: vi.fn(),
  lowCredit: vi.fn(),
  guest: vi.fn(),
  attention: vi.fn(),
  fee: vi.fn(),
}));
vi.mock('@evtivity/payments', () => ({
  PAYMENT_SETTLEMENT_JOB: 'payment-settlement',
  runPaymentSettlement: m.run,
  dispatchPaymentWebhookNotices: m.notices,
  dispatchPrepaidLowCreditNotice: m.lowCredit,
  handleGuestSessionEvent: m.guest,
  notifyPaymentAttention: m.attention,
}));
vi.mock('@evtivity/services/reservation-cancel', () => ({ storeLateCancellationFee: m.fee }));
vi.mock('@evtivity/lib/pubsub-instance', () => ({ getPubSub: () => 'pubsub' }));
vi.mock('../../lib/config.js', () => ({ config: { CSMS_URL: 'https://csms.test' } }));
vi.mock('../../lib/payments.js', () => ({
  paymentContext: (_log: unknown, label: string) => ({ label }),
  guestEventDeps: () => ({ guest: true }),
  PAYMENT_TEMPLATES_DIRS: ['/t'],
}));

import { paymentSettlementHandler } from '../../handlers/payment-settlement.js';

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const deps = {
  templatesDirs: ['/t'],
  csmsUrl: 'https://csms.test',
  pubsub: 'pubsub',
  logger: log,
};
const NOTHING = {
  settled: 0,
  open: 0,
  sessions: 0,
  prepaidDebits: [],
  guestSessionIds: [],
  cancellationFees: [],
  notices: [],
  attention: {
    unknown: [],
    left: [],
    failed: [],
    found: [],
    invoiced: [],
    returned: [],
    terminals: [],
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  m.run.mockResolvedValue(NOTHING);
});

describe('paymentSettlementHandler', () => {
  it('runs as its own actor and says so quietly when nothing is open', async () => {
    await paymentSettlementHandler(log as unknown as Logger);
    expect(m.run).toHaveBeenCalledWith(
      { label: 'payment-settlement' },
      { finishGuest: expect.any(Function) as unknown },
    );
    expect(log.info).toHaveBeenCalledOnce();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('tells drivers, guests and operators, and one failure does not stop the others', async () => {
    const debit = { mode: 'prepaid', tokenId: 't1' };
    m.run.mockResolvedValue({
      ...NOTHING,
      open: 1,
      prepaidDebits: [debit, debit],
      cancellationFees: [
        { reservationId: 'r1', grossCents: 5 },
        { reservationId: 'r2', grossCents: 5 },
      ],
      notices: ['n'],
      attention: {
        unknown: [3],
        left: [],
        failed: [],
        found: [],
        invoiced: [],
        returned: [],
        terminals: [],
      },
    });
    for (const fn of [m.lowCredit, m.fee]) fn.mockRejectedValueOnce(new Error('down'));
    await paymentSettlementHandler(log as unknown as Logger);
    expect(m.notices).toHaveBeenCalledWith(['n'], deps);
    expect(m.lowCredit).toHaveBeenCalledTimes(2);
    // The run finishes the guests itself, within its time limit.
    const [, options] = m.run.mock.calls[0] as [
      unknown,
      { finishGuest: (id: string) => Promise<void> },
    ];
    expect(m.guest).not.toHaveBeenCalled();
    await options.finishGuest('s2');
    expect(m.guest).toHaveBeenLastCalledWith(
      { type: 'TransactionEnded', sessionId: 's2' },
      { guest: true },
    );
    expect(m.fee).toHaveBeenCalledTimes(2);
    expect(m.attention).toHaveBeenCalledWith(
      {
        unknown: [3],
        left: [],
        failed: [],
        found: [],
        invoiced: [],
        returned: [],
        terminals: [],
        differences: 0,
      },
      deps,
    );
    expect(log.warn).toHaveBeenCalledTimes(3);
  });
});
