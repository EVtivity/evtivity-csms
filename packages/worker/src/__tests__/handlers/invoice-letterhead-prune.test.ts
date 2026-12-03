// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';

const prune = vi.hoisted(() => vi.fn(() => Promise.resolve(['a'.repeat(64)])));
vi.mock('@evtivity/database', () => ({ client: 'client', pruneUnreferencedLetterheads: prune }));

import { invoiceLetterheadPruneHandler } from '../../handlers/invoice-letterhead-prune.js';

describe('invoice-letterhead-prune', () => {
  it('prunes through the database writer and logs what it deleted', async () => {
    const log = { info: vi.fn() };
    await invoiceLetterheadPruneHandler(log as never);
    expect(prune).toHaveBeenCalledWith('client');
    expect(log.info).toHaveBeenCalledWith(
      { deleted: 1, sha256: ['a'.repeat(64)] },
      'invoice-letterhead-prune: completed',
    );
  });
});
