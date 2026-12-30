// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ reads: [] as unknown[][] }));

vi.mock('@evtivity/database', async (importOriginal) => {
  const chain: Record<string, unknown> = {};
  for (const method of ['from', 'leftJoin']) chain[method] = () => chain;
  chain['where'] = () => Promise.resolve(h.reads.shift() ?? []);
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    db: { select: () => chain },
  };
});

import { siteUnmanagedLoads } from '../lib/load-management-site-view.js';

const load = (id: number, on: { panelId?: string; circuitId?: string }) => ({
  id,
  name: `Load ${String(id)}`,
  estimatedDrawKw: '1.5',
  panelId: on.panelId ?? null,
  circuitId: on.circuitId ?? null,
});

describe('the unmanaged loads of a site', () => {
  it('keep their order when the database gives a changed one last', async () => {
    // The loads on panels, then the ones on circuits.
    h.reads = [
      [load(4, { panelId: 'p' }), load(1, { panelId: 'p' })],
      [load(3, { circuitId: 'c' }), load(2, { circuitId: 'c' })],
    ];
    expect((await siteUnmanagedLoads('sit_1')).map((row) => row.id)).toEqual([1, 2, 3, 4]);
  });
});
