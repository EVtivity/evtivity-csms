// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A refused TxProfile keeps its refusal backoff when load management releases
// it (R7): the clear recorded on the retired record keeps the backoff end, and a
// retired record whose clear was accepted is never cleared again.

import { describe, expect, it } from 'vitest';
import { EVSE_LIMIT_REPLY_BOUND_MS, UNKNOWN_LIMIT } from '@evtivity/lib/load-limit-state';
import type { AppliedEvseLimit } from '../evse-limit-profiles.js';
import type { AppliedAllocation } from '../load-limit-records.js';
import { evseLimitInBackoff } from '../load-limit-backoff.js';
import { retiredEvseClearable, withRetiredEvses } from '../load-limit-evse-records.js';

const refused: AppliedEvseLimit = {
  sessionId: 'ses-1',
  transactionId: 'tx-1',
  evseNumber: 1,
  kind: 'ac',
  limitKw: 1.518,
  limitA: 6.6,
  phases: 1,
  rateUnit: 'A',
  limit: {
    state: 'refused',
    commandId: 'tx-send-1',
    sentKw: 1.518,
    mightKw: null,
    refusals: 1,
    retryAfterMs: 50_000,
  },
};

const entry: AppliedAllocation = {
  stationId: 'CS-0',
  stationDbId: 'sta_0',
  allocatedKw: 0,
  limit: UNKNOWN_LIMIT,
};

describe('TxProfile refusal backoff across a release', () => {
  it('keeps the backoff end on the clear the release records', () => {
    const out = withRetiredEvses(entry, [refused], new Map([['tx-1', 'clear-1']]));
    const retired = out.retiredEvses?.[0];
    expect(retired?.limit?.state).toBe('awaiting');
    expect(retired?.limit?.commandId).toBe('clear-1');
    expect(retired?.limit?.refusals).toBe(1);
    expect(retired?.limit?.retryAfterMs).toBe(50_000);
    expect(evseLimitInBackoff(retired, 40_000)).toBe(true);
    expect(evseLimitInBackoff(retired, 50_000)).toBe(false);
  });

  it('records no backoff on a release of a TxProfile that was never refused', () => {
    const accepted: AppliedEvseLimit = {
      ...refused,
      limit: { state: 'accepted', commandId: 'tx-send-1', sentKw: 1.518, mightKw: 1.518 },
    };
    const out = withRetiredEvses(entry, [accepted], new Map([['tx-1', 'clear-1']]));
    expect(out.retiredEvses?.[0]?.limit).not.toHaveProperty('retryAfterMs');
  });

  it('names the unanswered send the release leaves, whose answer alone backs it off (review L2)', () => {
    const inFlight: AppliedEvseLimit = {
      ...refused,
      limit: {
        state: 'awaiting',
        commandId: 'tx-send-2',
        sentKw: 1.518,
        mightKw: 3,
        priorLimitKw: 3,
        sentAtMs: 40_000,
      },
    };
    const [retired] =
      withRetiredEvses(entry, [inFlight], new Map([['tx-1', 'clear-2']])).retiredEvses ?? [];
    expect(retired).toMatchObject({
      answerCommandId: 'tx-send-2',
      answerDueUntilMs: 40_000 + EVSE_LIMIT_REPLY_BOUND_MS,
    });
    const [answered] =
      withRetiredEvses(entry, [refused], new Map([['tx-1', 'clear-1']])).retiredEvses ?? [];
    expect(answered).not.toHaveProperty('answerCommandId');
  });

  it('never clears a retired TxProfile again once its clear was accepted', () => {
    const cleared: AppliedEvseLimit = {
      ...refused,
      cleared: true,
      limit: {
        state: 'accepted',
        commandId: 'clear-1',
        sentKw: 0,
        mightKw: 0,
        refusals: 1,
        retryAfterMs: 50_000,
      },
    };
    expect(retiredEvseClearable(cleared, 60_000)).toBe(false);
    expect(evseLimitInBackoff(cleared, 40_000)).toBe(true);
    // A retired record still waiting for its first clear stays clearable once no backoff runs.
    const waiting: AppliedEvseLimit = {
      ...refused,
      limit: { state: 'lost', commandId: 'clear-1', mightKw: null },
    };
    expect(retiredEvseClearable(waiting, 60_000)).toBe(true);
  });
});
