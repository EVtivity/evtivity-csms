// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  calls: [] as { text: string; values: unknown[] }[],
  raiseUnderLimits: vi.fn(),
}));

vi.mock('@evtivity/database', () => ({
  client: (strings: TemplateStringsArray, ...values: unknown[]) => {
    h.calls.push({ text: strings.join('?'), values });
    return Promise.resolve(h.rows);
  },
  NO_CEILING_CENTS: 100_000_000,
  raiseUnderLimits: h.raiseUnderLimits,
}));

const {
  prepaidSessionCeilingCents,
  accountSessionCeilingCents,
  markCeilingSent,
  takeChangedCeiling,
  raiseCeilingAtCostLimit,
} = await import('../../handlers/prepaid-session-limit.js');

describe('prepaidSessionCeilingCents', () => {
  beforeEach(() => {
    h.rows = [];
    h.calls = [];
  });

  it('returns the ceiling of the session linked to the token', async () => {
    h.rows = [{ cost_ceiling_cents: 600 }];
    await expect(prepaidSessionCeilingCents('CS-1', 'tx-1', 'tok-1')).resolves.toBe(600);
    expect(h.calls[0]?.values).toEqual(['CS-1', 'tx-1', 'tok-1']);
    expect(h.calls[0]?.text).toContain('cs.token_id =');
  });

  it('returns 0 for a session without credit', async () => {
    h.rows = [{ cost_ceiling_cents: '0' }];
    await expect(prepaidSessionCeilingCents('CS-1', 'tx-1', 'tok-1')).resolves.toBe(0);
  });

  it('returns null when the session is not linked or has no ceiling', async () => {
    await expect(prepaidSessionCeilingCents('CS-1', 'tx-1', 'tok-1')).resolves.toBeNull();
    h.rows = [{ cost_ceiling_cents: null }];
    await expect(prepaidSessionCeilingCents('CS-1', 'tx-1', 'tok-1')).resolves.toBeNull();
  });
});

describe('accountSessionCeilingCents', () => {
  beforeEach(() => {
    h.rows = [];
    h.calls = [];
  });

  it('returns the ceiling the gate reserved for the account session', async () => {
    h.rows = [{ cost_ceiling_cents: '1200' }];
    await expect(accountSessionCeilingCents('CS-1', 'tx-1')).resolves.toBe(1200);
    expect(h.calls[0]?.values).toEqual(['CS-1', 'tx-1']);
    expect(h.calls[0]?.text).toContain("cs.billing_mode = 'account'");
  });

  it('returns null for a session not billed on account or without a ceiling', async () => {
    await expect(accountSessionCeilingCents('CS-1', 'tx-1')).resolves.toBeNull();
    h.rows = [{ cost_ceiling_cents: null }];
    await expect(accountSessionCeilingCents('CS-1', 'tx-1')).resolves.toBeNull();
  });
});

describe('account ceiling sends (E16.FR.02)', () => {
  beforeEach(() => {
    h.rows = [];
    h.calls = [];
    h.raiseUnderLimits.mockReset();
  });

  it('records the sent ceiling of a session with a payment stamp only', async () => {
    await markCeilingSent('CS-1', 'tx-1', 900);
    expect(h.calls[0]?.values).toEqual([900, 'CS-1', 'tx-1']);
    expect(h.calls[0]?.text).toContain('cs.billing_mode IS NOT NULL');
  });

  it('claims a changed ceiling once, in the statement that reads it', async () => {
    const at = '2026-12-24T10:00:00Z';
    h.rows = [{ cost_ceiling_cents: '1500' }];
    await expect(takeChangedCeiling('CS-1', 'tx-1', at)).resolves.toBe(1500);
    expect(h.calls[0]?.text).toContain('SET cost_ceiling_sent_cents = cs.cost_ceiling_cents');
    expect(h.calls[0]?.text).toContain('cs.stopped_reason IS NULL');
    // Taken off: the station gets a limit no session reaches (E16.FR.17).
    h.rows = [{ cost_ceiling_cents: null }];
    await expect(takeChangedCeiling('CS-1', 'tx-1', at)).resolves.toBe(100_000_000);
    // Only a ceiling the station was not sent yet is claimed.
    expect(h.calls[0]?.text).toContain('AND cs.cost_ceiling_cents IS DISTINCT FROM old.sent');
    h.rows = [];
    await expect(takeChangedCeiling('CS-1', 'tx-1', at)).resolves.toBeNull();
  });
});

describe('raiseCeilingAtCostLimit (E16.FR.05)', () => {
  beforeEach(() => {
    h.rows = [];
    h.calls = [];
    h.raiseUnderLimits.mockReset();
  });

  it('raises nothing for a session that is not a running one with a payment stamp', async () => {
    await expect(raiseCeilingAtCostLimit('CS-1', 'tx-1', 300)).resolves.toBe(false);
    expect(h.raiseUnderLimits).not.toHaveBeenCalled();
  });

  it.each([
    [{ raised: true, stopFor: null }, true],
    [{ raised: false, stopFor: 'fleet_credit' }, false],
    [null, false],
  ])('answers what the limits decide: %j', async (decided, raised) => {
    h.rows = [{ id: 'ses_1' }];
    h.raiseUnderLimits.mockResolvedValueOnce(decided);
    await expect(raiseCeilingAtCostLimit('CS-1', 'tx-1', 300)).resolves.toBe(raised);
    expect(h.raiseUnderLimits).toHaveBeenCalledWith(expect.anything(), 'ses_1', 300);
  });
});
