// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { state, writeAuditMock } = vi.hoisted(() => ({
  state: {
    selectResults: [] as unknown[][],
    updates: [] as Record<string, unknown>[],
    locked: 0,
  },
  writeAuditMock: vi.fn(() => Promise.resolve(undefined)),
}));

vi.mock('@evtivity/database', () => {
  const selectChain: Record<string, unknown> = {};
  for (const m of ['from', 'where']) selectChain[m] = () => selectChain;
  selectChain['for'] = () => {
    state.locked += 1;
    return selectChain;
  };
  selectChain['then'] = (resolve: (v: unknown) => void) => {
    resolve(state.selectResults.shift() ?? []);
  };
  const updateChain = {
    set: (v: Record<string, unknown>) => {
      state.updates.push(v);
      return updateChain;
    },
    where: () => Promise.resolve(undefined),
  };
  const db = {
    select: () => selectChain,
    update: () => updateChain,
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
  };
  return { db, drivers: {}, driverAuditLog: {}, writeAudit: writeAuditMock };
});

import { setDriverEInvoiceOptIn } from '../services/driver-einvoice.service.js';

const ctx = {
  actor: {
    actor: 'driver' as const,
    actorUserId: null,
    actorDriverId: 'drv_1',
    actorApiKeyId: null,
    actorLabel: null,
  },
  log: { warn: vi.fn() },
};

beforeEach(() => {
  state.selectResults = [];
  state.updates = [];
  state.locked = 0;
  writeAuditMock.mockClear();
});

describe('setDriverEInvoiceOptIn (OD-16)', () => {
  it('writes and audits an opt-in under the driver row lock', async () => {
    state.selectResults = [[{ einvoiceOptIn: false, erasedAt: null }]];
    const result = await setDriverEInvoiceOptIn('drv_1', true, ctx);
    expect(result).toEqual({ einvoiceOptIn: true });
    expect(state.locked).toBe(1);
    expect(state.updates).toEqual([expect.objectContaining({ einvoiceOptIn: true })]);
    expect(writeAuditMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        entityId: 'drv_1',
        action: 'updated',
        actor: 'driver',
        before: { einvoiceOptIn: false },
        after: { einvoiceOptIn: true },
      }),
      expect.anything(),
      ctx.log,
    );
  });

  it('writes and audits nothing when the choice does not change', async () => {
    state.selectResults = [[{ einvoiceOptIn: true, erasedAt: null }]];
    expect(await setDriverEInvoiceOptIn('drv_1', true, ctx)).toEqual({ einvoiceOptIn: true });
    expect(state.updates).toEqual([]);
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it('answers 404 for an unknown driver and 409 for an erased one', async () => {
    state.selectResults = [[]];
    await expect(setDriverEInvoiceOptIn('drv_x', true, ctx)).rejects.toMatchObject({
      statusCode: 404,
      code: 'DRIVER_NOT_FOUND',
    });
    state.selectResults = [[{ einvoiceOptIn: false, erasedAt: new Date() }]];
    await expect(setDriverEInvoiceOptIn('drv_1', true, ctx)).rejects.toMatchObject({
      statusCode: 409,
      code: 'DRIVER_ERASED',
    });
    expect(state.updates).toEqual([]);
  });
});
