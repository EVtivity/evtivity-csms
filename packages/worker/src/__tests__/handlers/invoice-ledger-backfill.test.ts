// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

const backfill = vi.hoisted(() => vi.fn(() => Promise.resolve(0)));
vi.mock('@evtivity/services/invoice-payment.service', () => ({
  backfillPaidInvoiceLedger: backfill,
}));

import { invoiceLedgerBackfillHandler } from '../../handlers/invoice-ledger-backfill.js';

describe('invoice-ledger-backfill', () => {
  beforeEach(() => {
    backfill.mockClear();
  });

  it('runs the ledger backfill and logs nothing at warn when every paid invoice has its row', async () => {
    const log = { info: vi.fn(), warn: vi.fn() };
    await invoiceLedgerBackfillHandler(log as never);
    expect(backfill).toHaveBeenCalledTimes(1);
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledWith({ covered: 0 }, 'invoice-ledger-backfill: completed');
  });

  it('warns with the count when it covered invoices an older pod marked paid', async () => {
    backfill.mockResolvedValueOnce(2);
    const log = { info: vi.fn(), warn: vi.fn() };
    await invoiceLedgerBackfillHandler(log as never);
    expect(log.warn).toHaveBeenCalledWith(
      { covered: 2 },
      'invoice-ledger-backfill: paid invoices without a ledger row covered',
    );
  });
});
