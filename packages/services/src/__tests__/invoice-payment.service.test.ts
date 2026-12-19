// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

// Argument checks only: each refusal happens before any database call. The ledger's
// locking, sums and refusals under load are covered by integration 217.
const { transaction, select } = vi.hoisted(() => ({ transaction: vi.fn(), select: vi.fn() }));

const { announceInvoiceChange, announceLedgerChange } = vi.hoisted(() => ({
  announceInvoiceChange: vi.fn(),
  announceLedgerChange: vi.fn(),
}));
vi.mock('@evtivity/database', () => ({
  announceInvoiceChange,
  announceLedgerChange,
  db: { transaction, select },
  invoices: {},
  invoiceAuditLog: {},
  receivedPayments: {},
  receivedPaymentAllocations: {},
  receivedPaymentAuditLog: {},
  writeAudit: vi.fn(),
}));

import {
  InvoicePaymentError,
  allocatePayment,
  recordPayment,
  recordRefund,
  releaseAllocation,
  reversePayment,
  SYSTEM_LEDGER_ACTOR,
} from '../invoice-payment.service.js';
import type { RecordPaymentInput } from '../invoice-payment.service.js';

const VALID: RecordPaymentInput = {
  amountCents: 1000,
  currency: 'EUR',
  receivedAt: new Date('2026-12-01T10:00:00Z'),
  method: 'bank_transfer',
};

async function refusal(promise: Promise<unknown>): Promise<{ code: string; status: number }> {
  try {
    await promise;
  } catch (err: unknown) {
    expect(err).toBeInstanceOf(InvoicePaymentError);
    const e = err as InvoicePaymentError;
    return { code: e.code, status: e.statusCode };
  }
  throw new Error('expected a refusal');
}

const VALIDATION = { code: 'VALIDATION_ERROR', status: 400 };

beforeEach(() => {
  transaction.mockRejectedValue(new Error('no transaction expected'));
  select.mockImplementation(() => {
    throw new Error('no select expected');
  });
});

describe('recordPayment argument checks', () => {
  it.each([
    ['a zero amount', { amountCents: 0 }],
    ['a negative amount', { amountCents: -5 }],
    ['a fraction of a cent', { amountCents: 10.5 }],
    ['an amount above the integer column', { amountCents: 2_147_483_648 }],
    ['a lower-case currency', { currency: 'eur' }],
    ['a two-letter currency', { currency: 'EU' }],
    ['an invalid date', { receivedAt: new Date('nope') }],
    ['the provider method', { method: 'provider' }],
    ['an unknown method', { method: 'cheque' }],
    ['a reference above 200 characters', { reference: 'x'.repeat(201) }],
    ['a note above 500 characters', { note: 'x'.repeat(501) }],
    ['an allocation of zero', { allocations: [{ invoiceId: 'inv_1', amountCents: 0 }] }],
    [
      'one invoice twice',
      {
        allocations: [
          { invoiceId: 'inv_1', amountCents: 100 },
          { invoiceId: 'inv_1', amountCents: 200 },
        ],
      },
    ],
  ])('refuses %s', async (_label, overrides) => {
    const input = { ...VALID, ...overrides } as RecordPaymentInput;
    expect(await refusal(recordPayment(input, SYSTEM_LEDGER_ACTOR))).toEqual(VALIDATION);
    expect(transaction).not.toHaveBeenCalled();
  });
});

describe('other operations argument checks', () => {
  it('refuses an allocation call without allocations', async () => {
    expect(await refusal(allocatePayment('rpy_1', [], SYSTEM_LEDGER_ACTOR))).toEqual(VALIDATION);
  });

  it('refuses a reversal and a release without a reason', async () => {
    expect(await refusal(reversePayment('rpy_1', '  ', SYSTEM_LEDGER_ACTOR))).toEqual(VALIDATION);
    expect(await refusal(releaseAllocation('rpy_1', 1, '', SYSTEM_LEDGER_ACTOR))).toEqual(
      VALIDATION,
    );
    expect(await refusal(reversePayment('rpy_1', 'x'.repeat(501), SYSTEM_LEDGER_ACTOR))).toEqual(
      VALIDATION,
    );
  });

  it('refuses a refund of zero or with an invalid date', async () => {
    const at = new Date('2026-12-02T00:00:00Z');
    expect(
      await refusal(recordRefund('rpy_1', { amountCents: 0, refundedAt: at }, SYSTEM_LEDGER_ACTOR)),
    ).toEqual(VALIDATION);
    expect(
      await refusal(
        recordRefund('rpy_1', { amountCents: 10, refundedAt: new Date('x') }, SYSTEM_LEDGER_ACTOR),
      ),
    ).toEqual(VALIDATION);
    expect(transaction).not.toHaveBeenCalled();
  });
});
