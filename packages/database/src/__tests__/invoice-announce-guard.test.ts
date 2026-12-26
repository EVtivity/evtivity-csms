// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The invoice lists, the payment ledger and the terminal payments refresh in
// real time: every write statement of their rows has its own notice in its function.

import { describe, expect, it } from 'vitest';
import { packageSources, unannouncedWrites } from './helpers/write-announce-scan.js';

const EXEMPT = new Set([
  // Demo data, written before any operator watches the lists.
  'database/src/seed.ts',
  'database/src/seed-demo-finance.ts',
  'database/src/seed-fleet-billing.ts',
  // fleet_managers_notified_at: a send claim no list shows.
  'database/src/lib/fleet-managers.ts',
]);

const RULES = [
  {
    write:
      /\.(?:insert|update|delete)\(\s*invoices\s*\)|(?:INSERT INTO|UPDATE|DELETE FROM) invoices\b/,
    notice: 'announceInvoiceChange(',
  },
  {
    write:
      /\.(?:insert|update|delete)\(\s*receivedPayment(?:s|Allocations|Refunds)\s*\)|(?:INSERT INTO|UPDATE|DELETE FROM) received_payment(?:s|_allocations|_refunds)\b/,
    notice: 'announceLedgerChange(',
  },
  {
    write: /\.(?:insert|update)\(\s*paymentTerminalTransactions\s*\)/,
    notice: 'announceTerminalTransactionChange(',
  },
];

describe('invoice and ledger refresh notices', () => {
  it.each(RULES)('every write statement has its own $notice', ({ write, notice }) => {
    const files = packageSources(EXEMPT);
    expect(files.some((file) => write.test(file.text))).toBe(true);
    expect(unannouncedWrites(files, write, notice)).toEqual([]);
  });
});
