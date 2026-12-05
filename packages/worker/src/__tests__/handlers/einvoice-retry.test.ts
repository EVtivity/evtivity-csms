// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';

const retry = vi.hoisted(() => vi.fn(() => Promise.resolve({ stored: 2, failed: 1, skipped: 3 })));
const prune = vi.hoisted(() => vi.fn(() => Promise.resolve(4)));
vi.mock('@evtivity/services/einvoice-store', () => ({ retryMissingEInvoices: retry }));
vi.mock('@evtivity/database', () => ({ pruneInvoiceIssueAlerts: prune }));

import { einvoiceRetryHandler } from '../../handlers/einvoice-retry.js';

describe('einvoice-retry', () => {
  it('retries the missing e-invoices, prunes old issue alerts and logs the counts', async () => {
    const log = { info: vi.fn(), warn: vi.fn() };
    await einvoiceRetryHandler(log as never);
    expect(retry).toHaveBeenCalledWith(500, log);
    expect(prune).toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledWith(
      { stored: 2, failed: 1, skipped: 3, alertsPruned: 4 },
      'einvoice-retry: completed',
    );
  });

  it('still completes when the prune fails', async () => {
    prune.mockRejectedValueOnce(new Error('database down'));
    const log = { info: vi.fn(), warn: vi.fn() };
    await einvoiceRetryHandler(log as never);
    expect(log.warn).toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledWith(
      expect.objectContaining({ alertsPruned: 0 }),
      'einvoice-retry: completed',
    );
  });
});
