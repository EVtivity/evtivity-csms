// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { announceCsmsEvent } = vi.hoisted(() => ({ announceCsmsEvent: vi.fn() }));
vi.mock('@evtivity/lib/csms-event-announcer', () => ({ announceCsmsEvent }));

const { announceInvoiceChange, announceLedgerChange } = await import('../lib/invoice-events.js');

beforeEach(() => announceCsmsEvent.mockClear());

describe('invoice and ledger refresh notices', () => {
  it('carry the event type only, under one coalescing key each', () => {
    announceInvoiceChange();
    announceLedgerChange();
    expect(announceCsmsEvent.mock.calls).toEqual([
      ['invoice.changed', { eventType: 'invoice.changed' }],
      ['ledger.changed', { eventType: 'ledger.changed' }],
    ]);
  });
});
