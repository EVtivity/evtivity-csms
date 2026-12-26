// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';
import { OcpiHttpError, type OcpiClient } from '../lib/ocpi-client.js';
import { CDR_DIFFERS_AT_PARTNER, deliverCdr } from '../services/cdr-delivery.js';
import type { OcpiCdr } from '../types/ocpi.js';

const cdr = {
  id: 'CR-1',
  currency: 'EUR',
  credit: true,
  credit_reference_id: 'CDR-1',
  total_energy: 10,
  total_cost: { excl_vat: -4, incl_vat: -4.76 },
} as unknown as OcpiCdr;

function deliver(post: unknown, get: unknown = new Error('no GET')) {
  const answer = (value: unknown) =>
    vi.fn(() => (value instanceof Error ? Promise.reject(value) : Promise.resolve(value)));
  const client = { post: answer(post), get: answer(get) };
  return {
    client,
    result: deliverCdr(client as unknown as OcpiClient, 'https://p.example/cdrs/', cdr),
  };
}
const refusal = (status_code: number, status_message = 'no') => ({ status_code, status_message });
const has = (over: Record<string, unknown> = {}) => ({
  status_code: 1000,
  data: { ...cdr, ...over },
});

describe('deliverCdr', () => {
  it('accepts 1000 without asking back', async () => {
    const { client, result } = deliver({ status_code: 1000 });
    expect(await result).toEqual({ outcome: 'accepted' });
    expect(client.get).not.toHaveBeenCalled();
  });

  it('counts "already exists" as accepted when the partner has our content', async () => {
    const { client, result } = deliver(
      refusal(2000, 'CDR already exists'),
      has({ total_cost: { excl_vat: -4 } }),
    );
    expect(await result).toEqual({ outcome: 'accepted' });
    expect(client.get).toHaveBeenCalledWith('https://p.example/cdrs/CR-1');
  });

  it.each([{ total_cost: { excl_vat: 4 } }, { credit: false }, { credit_reference_id: 'X' }])(
    'shows other content under our ID to the operator: %o',
    async (over) => {
      expect(await deliver(refusal(2000, 'CDR already exists'), has(over)).result).toEqual({
        outcome: 'unknown',
        error: CDR_DIFFERS_AT_PARTNER,
      });
    },
  );

  it.each([
    ['2xxx', refusal(2001, 'Invalid'), 'refused'],
    ['3xxx', refusal(3000), 'unknown'],
    ['a duplicate without an answer to the GET', refusal(2000, 'already exists'), 'unknown'],
    ['HTTP 404', new OcpiHttpError('404', 404), 'refused'],
    ['HTTP 409', new OcpiHttpError('409', 409), 'unknown'],
    ['HTTP 502', new OcpiHttpError('502', 502), 'unknown'],
    ['a timeout', new Error('aborted'), 'unknown'],
    [
      'a refused connection',
      new Error('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ECONNREFUSED' }) }),
      'refused',
    ],
  ])('reads %s', async (_name, post, outcome) => {
    expect(await deliver(post).result).toMatchObject({ outcome });
  });
});
