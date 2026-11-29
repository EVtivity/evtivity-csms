// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  creditClearResolves,
  creditTransition,
  limitInBackoff,
  limitMayBeWatts,
  limitMightKw,
  refusalBackoffMs,
  limitTransition,
  parseLimitRecord,
  profiledLimit,
  UNKNOWN_LIMIT,
  type LimitRecord,
} from '../load-limit-state.js';

const NO_LIMIT_CREDIT: LimitRecord = profiledLimit(0);

describe('limitTransition', () => {
  const sent = limitTransition(profiledLimit(5), { type: 'send', commandId: 'c1', kw: 11 });

  it('carries what the station may hold before a send', () => {
    expect(sent).toEqual({ state: 'awaiting', commandId: 'c1', sentKw: 11, mightKw: 5 });
    expect(limitMightKw(sent)).toBe(11);
  });

  it('accepts only the reply to the current command', () => {
    const cut = limitTransition(sent, { type: 'send', commandId: 'c2', kw: 5 });
    expect(limitMightKw(cut)).toBe(11);
    expect(limitTransition(cut, { type: 'accepted', commandId: 'c1' })).toBe(cut);
    const accepted = limitTransition(cut, { type: 'accepted', commandId: 'c2' });
    expect(accepted.state).toBe('accepted');
    expect(limitMightKw(accepted)).toBe(5);
  });

  it('keeps the highest limit after a timeout and the earlier one after a failed publish', () => {
    expect(limitMightKw(limitTransition(sent, { type: 'timeout', commandId: 'c1' }))).toBe(11);
    expect(limitMightKw(limitTransition(sent, { type: 'unpublished', commandId: 'c1' }))).toBe(5);
    // A late Accepted of the lost command still confirms it.
    const lost = limitTransition(sent, { type: 'timeout', commandId: 'c1' });
    expect(limitTransition(lost, { type: 'accepted', commandId: 'c1' }).state).toBe('accepted');
  });

  it('counts a refusing, booted or cleared station as unlimited', () => {
    expect(
      limitMightKw(limitTransition(sent, { type: 'rejected', commandId: 'c1', atMs: 0 })),
    ).toBeNull();
    // Unknown keeps the value last sent: a lost default goes out again at it (I8).
    expect(limitTransition(sent, { type: 'boot' })).toEqual({ ...UNKNOWN_LIMIT, sentKw: 11 });
    expect(limitTransition(sent, { type: 'cleared' })).toEqual({ ...UNKNOWN_LIMIT, sentKw: 11 });
    const held = limitTransition(sent, { type: 'accepted', commandId: 'c1' });
    expect(limitTransition(held, { type: 'cleared', answered: true })).toEqual({
      ...UNKNOWN_LIMIT,
      sentKw: 11,
    });
    expect(limitMightKw(limitTransition(sent, { type: 'boot' }))).toBeNull();
    // A send from an unlimited station may still be unlimited until it is accepted.
    const fromUnknown = limitTransition(UNKNOWN_LIMIT, { type: 'send', commandId: 'c3', kw: 7 });
    expect(limitMightKw(fromUnknown)).toBeNull();
  });

  it('keeps a send that waits when a clear sent before it is answered', () => {
    // Not a station's answer (a method change): the send may still be removed.
    expect(limitTransition(sent, { type: 'cleared' }).state).toBe('unknown');
    const cleared = limitTransition(sent, { type: 'cleared', answered: true });
    expect(cleared.state).toBe('awaiting');
    expect(limitMightKw(cleared)).toBeNull();
    const refused = limitTransition(cleared, { type: 'rejected', commandId: 'c1', atMs: 1000 });
    expect(refused).toMatchObject({ state: 'refused', refusals: 1, retryAfterMs: 31_000 });
    const accepted = limitTransition(cleared, { type: 'accepted', commandId: 'c1' });
    expect(limitMightKw(accepted)).toBe(11);
  });

  it('backs off a refused limit: 30 s, doubling per refusal in a row, up to 5 minutes', () => {
    expect([1, 2, 3, 4, 5, 6, 20].map(refusalBackoffMs)).toEqual([
      30_000, 60_000, 120_000, 240_000, 300_000, 300_000, 300_000,
    ]);
    let record: LimitRecord = UNKNOWN_LIMIT;
    const retryAfter: number[] = [];
    for (let i = 1; i <= 6; i++) {
      record = limitTransition(record, { type: 'send', commandId: `r${String(i)}`, kw: 7 });
      expect(limitInBackoff(record, 0)).toBe(false);
      record = limitTransition(record, {
        type: 'rejected',
        commandId: `r${String(i)}`,
        atMs: 1_000_000,
      });
      expect(record.refusals).toBe(i);
      retryAfter.push((record.retryAfterMs ?? 0) - 1_000_000);
    }
    expect(retryAfter).toEqual([30_000, 60_000, 120_000, 240_000, 300_000, 300_000]);
    expect(limitInBackoff(record, 1_000_000 + 299_999)).toBe(true);
    expect(limitInBackoff(record, 1_000_000 + 300_000)).toBe(false);
  });

  it('ends the backoff only with an accepted reply or a boot', () => {
    const refused = limitTransition(sent, { type: 'rejected', commandId: 'c1', atMs: 0 });
    // A reply to another command counts nothing.
    expect(limitTransition(refused, { type: 'rejected', commandId: 'cx', atMs: 0 })).toBe(refused);
    const again = limitTransition(refused, { type: 'send', commandId: 'c2', kw: 3 });
    expect(again.refusals).toBe(1);
    expect(limitInBackoff(again, 0)).toBe(false);
    const lost = limitTransition(again, { type: 'timeout', commandId: 'c2' });
    expect(lost.refusals).toBe(1);
    const accepted = limitTransition(lost, { type: 'accepted', commandId: 'c2' });
    expect(accepted.refusals).toBeUndefined();
    expect(accepted.retryAfterMs).toBeUndefined();
    expect(limitTransition(refused, { type: 'boot' })).toEqual({ ...UNKNOWN_LIMIT, sentKw: 11 });
    const cleared = limitTransition(refused, { type: 'cleared' });
    expect(cleared.state).toBe('unknown');
    expect(limitInBackoff(cleared, 1)).toBe(true);
    expect(parseLimitRecord(refused)).toEqual(refused);
  });

  it('starts no backoff for a refusal of what the next send leaves out (a phase choice)', () => {
    const refused = limitTransition(sent, {
      type: 'rejected',
      commandId: 'c1',
      atMs: 0,
      backoff: false,
    });
    expect(refused.state).toBe('refused');
    expect(refused.refusals).toBeUndefined();
    expect(limitInBackoff(refused, 1)).toBe(false);
  });

  it('backs off a refused credit profile, counted at the higher of what it held and sent', () => {
    const credit = creditTransition(profiledLimit(4), { type: 'send', commandId: 'k1', kw: 9 });
    const refused = creditTransition(credit, { type: 'rejected', commandId: 'k1', atMs: 50 });
    expect(refused.state).toBe('lost');
    expect(limitMightKw(refused)).toBe(9);
    expect(refused.refusals).toBe(1);
    expect(limitInBackoff(refused, 50 + 29_999)).toBe(true);
  });

  it('reads a damaged stored record as unknown', () => {
    expect(parseLimitRecord(null)).toEqual(UNKNOWN_LIMIT);
    expect(parseLimitRecord({ state: 'accepted', mightKw: 4 })).toEqual(UNKNOWN_LIMIT);
    expect(parseLimitRecord({ state: 'bogus' })).toEqual(UNKNOWN_LIMIT);
    expect(parseLimitRecord(sent)).toEqual(sent);
  });
});

// An independent station model: it holds what it last applied, applies the
// commands it receives in order, and its replies can be lost, delayed and
// delivered out of order. After every step the record never claims less
// than the station may hold.
describe('limitTransition against a station model (property)', () => {
  type Op =
    | { op: 'send'; kw: number; publish: boolean }
    | { op: 'process'; accept: boolean }
    | { op: 'deliver'; index: number }
    | { op: 'timeout' }
    | { op: 'boot' };
  const opArb: fc.Arbitrary<Op> = fc.oneof(
    fc.record({
      op: fc.constant('send' as const),
      kw: fc.integer({ min: 0, max: 50 }),
      publish: fc.boolean(),
    }),
    fc.record({ op: fc.constant('process' as const), accept: fc.boolean() }),
    fc.record({ op: fc.constant('deliver' as const), index: fc.nat(5) }),
    fc.record({ op: fc.constant('timeout' as const) }),
    fc.record({ op: fc.constant('boot' as const) }),
  );

  it('never under-counts what the station may enforce', () => {
    fc.assert(
      fc.property(
        fc.option(fc.integer({ min: 0, max: 50 }), { nil: null }),
        fc.array(opArb, { maxLength: 40 }),
        (start, ops) => {
          // The station's real limit (null: none of ours) and the record.
          let actual: number | null = start;
          let record: LimitRecord = start == null ? UNKNOWN_LIMIT : profiledLimit(start);
          const inbox: Array<{ commandId: string; kw: number }> = [];
          const replies: Array<{ commandId: string; accepted: boolean }> = [];
          let n = 0;
          for (const step of ops) {
            if (step.op === 'send') {
              const commandId = `c${String(++n)}`;
              record = limitTransition(record, { type: 'send', commandId, kw: step.kw });
              if (step.publish) inbox.push({ commandId, kw: step.kw });
              else record = limitTransition(record, { type: 'unpublished', commandId });
            } else if (step.op === 'process') {
              const command = inbox.shift();
              if (command != null) {
                if (step.accept) actual = command.kw;
                replies.push({ commandId: command.commandId, accepted: step.accept });
              }
            } else if (step.op === 'deliver') {
              const [reply] = replies.splice(step.index % Math.max(1, replies.length), 1);
              if (reply != null) {
                record = limitTransition(record, {
                  ...(reply.accepted
                    ? { type: 'accepted' as const }
                    : { type: 'rejected' as const, atMs: n }),
                  commandId: reply.commandId,
                });
              }
            } else if (step.op === 'timeout') {
              if (record.commandId != null) {
                record = limitTransition(record, { type: 'timeout', commandId: record.commandId });
              }
            } else {
              actual = null;
              inbox.length = 0;
              record = limitTransition(record, { type: 'boot' });
            }
            const might = limitMightKw(record);
            if (might != null && (actual == null || actual > might + 1e-9)) return false;
          }
          return true;
        },
      ),
      { numRuns: 5000, seed: 20261124 },
    );
  });
});

describe('credit clear of an unknown credit profile (B3, review M2, focused review M-B)', () => {
  const NOW = 1_000_000;
  const clear = (commandIds: string[], profileIds: number[] = commandIds.map((_, i) => i + 1)) => ({
    type: 'clear' as const,
    commandIds,
    profileIds,
  });

  it('moves to clearing with every clear pending, unlimited, keeping the count and the sent ids', () => {
    const start: LimitRecord = {
      state: 'unknown',
      mightKw: null,
      refusals: 2,
      retryAfterMs: 5,
      sentProfileIds: [7],
      sentUntil: '2026-11-26T12:00:00.000Z',
    };
    const clearing = creditTransition(start, clear(['k1', 'k2'], [7, 8]));
    expect(clearing).toEqual({
      state: 'clearing',
      mightKw: null,
      pendingClears: ['k1', 'k2'],
      pendingClearIds: [7, 8],
      refusals: 2,
      sentProfileIds: [7],
      sentUntil: '2026-11-26T12:00:00.000Z',
    });
    expect(limitMightKw(clearing)).toBeNull();
    // Only credit records clear: a station limit ignores it, and no id sends nothing.
    expect(limitTransition(UNKNOWN_LIMIT, clear(['k']))).toBe(UNKNOWN_LIMIT);
    expect(creditTransition(start, clear([]))).toBe(start);
    // A clear whose ids do not match its commands is not recorded.
    expect(creditTransition(start, clear(['k1'], []))).toBe(start);
  });

  it('is resolved only once every clear answered Accepted or Unknown, pruning each id cleared', () => {
    const start: LimitRecord = { ...UNKNOWN_LIMIT, sentProfileIds: [7, 8] };
    const clearing = creditTransition(start, clear(['k1', 'k2'], [7, 8]));
    expect(creditClearResolves(clearing, 'k1')).toBe(false);
    const half = creditTransition(clearing, { type: 'accepted', commandId: 'k1' });
    expect(half).toMatchObject({
      state: 'clearing',
      pendingClears: ['k2'],
      pendingClearIds: [8],
      sentProfileIds: [8],
      mightKw: null,
    });
    expect(limitMightKw(half)).toBeNull();
    expect(creditClearResolves(half, 'k2')).toBe(true);
    expect(creditClearResolves(half, 'k1')).toBe(false);
    expect(creditTransition(half, { type: 'accepted', commandId: 'k2' })).toEqual(profiledLimit(0));
    // An answer to another command changes nothing.
    expect(creditTransition(half, { type: 'accepted', commandId: 'k9' })).toBe(half);
  });

  it('keeps every id a station may hold: A accepted, the id moves to B and the B send is lost', () => {
    const a = creditTransition(NO_LIMIT_CREDIT, {
      type: 'send',
      commandId: 'a',
      kw: 5,
      profileId: 11,
    });
    const heldA = creditTransition(a, { type: 'accepted', commandId: 'a' });
    expect(heldA.sentProfileIds).toEqual([11]);
    const b = creditTransition(heldA, { type: 'send', commandId: 'b', kw: 6, profileId: 22 });
    const lostB = creditTransition(b, { type: 'timeout', commandId: 'b' });
    expect(lostB.sentProfileIds).toEqual([11, 22]);
    // A later accepted send of B removes nothing: the station may still hold A.
    const b2 = creditTransition(lostB, { type: 'send', commandId: 'b2', kw: 6, profileId: 22 });
    expect(creditTransition(b2, { type: 'accepted', commandId: 'b2' }).sentProfileIds).toEqual([
      11, 22,
    ]);
    // Both cleared: still counted until both answer.
    const clearing = creditTransition(
      { ...lostB, state: 'unknown', mightKw: null },
      clear(['c1', 'c2'], [11, 22]),
    );
    const one = creditTransition(clearing, { type: 'accepted', commandId: 'c2' });
    expect(limitMightKw(one)).toBeNull();
    expect(one.sentProfileIds).toEqual([11]);
    expect(creditTransition(one, { type: 'accepted', commandId: 'c1' })).toEqual(profiledLimit(0));
  });

  it('goes back to unknown with a doubling backoff when any clear fails, and ignores late answers', () => {
    const first = creditTransition(creditTransition(UNKNOWN_LIMIT, clear(['k1', 'k2'])), {
      type: 'rejected',
      commandId: 'k2',
      atMs: NOW,
    });
    expect(first).toEqual({
      state: 'unknown',
      mightKw: null,
      refusals: 1,
      retryAfterMs: NOW + 30_000,
    });
    expect(limitInBackoff(first, NOW + 29_999)).toBe(true);
    expect(creditClearResolves(first, 'k1')).toBe(false);
    expect(creditTransition(first, { type: 'accepted', commandId: 'k1' })).toBe(first);
    const second = creditTransition(creditTransition(first, clear(['k3'])), {
      type: 'rejected',
      commandId: 'k3',
      atMs: NOW,
    });
    expect(second).toMatchObject({ refusals: 2, retryAfterMs: NOW + 60_000 });
  });

  it('goes back to unknown with no backoff when never published, and to unknown on a boot', () => {
    const clearing = creditTransition(
      { state: 'unknown', mightKw: null, refusals: 1 },
      clear(['k']),
    );
    expect(creditTransition(clearing, { type: 'unpublished', commandId: 'k' })).toEqual({
      state: 'unknown',
      mightKw: null,
      refusals: 1,
    });
    expect(creditTransition(clearing, { type: 'boot' })).toEqual(UNKNOWN_LIMIT);
  });

  it('remembers the profile ids and end a credit was sent with, through every later transition', () => {
    const sent = creditTransition(NO_LIMIT_CREDIT, {
      type: 'send',
      commandId: 's',
      kw: 5,
      profileId: 1_000_000_001,
      until: '2026-11-26T12:00:00.000Z',
    });
    const kept = { sentProfileIds: [1_000_000_001], sentUntil: '2026-11-26T12:00:00.000Z' };
    expect(sent).toMatchObject(kept);
    expect(creditTransition(sent, { type: 'accepted', commandId: 's' })).toMatchObject(kept);
    expect(creditTransition(sent, { type: 'timeout', commandId: 's' })).toMatchObject(kept);
    expect(creditTransition(sent, { type: 'rejected', commandId: 's', atMs: NOW })).toMatchObject(
      kept,
    );
    expect(creditTransition(sent, { type: 'boot' })).toMatchObject(kept);
    expect(creditTransition(sent, clear(['k']))).toMatchObject(kept);
    // A later send without an id keeps the earlier one.
    expect(creditTransition(sent, { type: 'send', commandId: 't', kw: 3 })).toMatchObject(kept);
  });

  it('parses a clearing record only with its pending clears and their ids, and the sent ids', () => {
    expect(
      parseLimitRecord({
        state: 'clearing',
        pendingClears: ['k'],
        pendingClearIds: [9],
        mightKw: null,
        sentProfileIds: [9, 9, 10],
        sentUntil: '2026-11-26T12:00:00.000Z',
      }),
    ).toEqual({
      state: 'clearing',
      pendingClears: ['k'],
      pendingClearIds: [9],
      mightKw: null,
      sentProfileIds: [9, 10],
      sentUntil: '2026-11-26T12:00:00.000Z',
    });
    expect(
      parseLimitRecord({
        state: 'clearing',
        mightKw: null,
        pendingClears: ['k'],
        sentProfileIds: [9],
      }),
    ).toEqual({
      ...UNKNOWN_LIMIT,
      sentProfileIds: [9],
    });
    // A record of an earlier build named one id.
    expect(parseLimitRecord({ state: 'unknown', mightKw: null, sentProfileId: 9 })).toEqual({
      ...UNKNOWN_LIMIT,
      sentProfileIds: [9],
    });
  });
});

describe('clear of a credit replacement the station refused once (cx-1b)', () => {
  const NOW = 1_000_000;
  const sent: LimitRecord = {
    state: 'awaiting',
    commandId: 'c1',
    sentKw: 1,
    mightKw: 18,
    sentProfileIds: [1_000_000_001],
  };
  const refused = creditTransition(sent, { type: 'rejected', commandId: 'c1', atMs: NOW });
  const clearing = creditTransition(refused, {
    type: 'clear',
    commandIds: ['k1'],
    profileIds: [1_000_000_001],
  });

  it('keeps the bound and the backoff of the refused replacement while it clears', () => {
    expect(refused).toMatchObject({ state: 'lost', mightKw: 18, refusals: 1 });
    expect(clearing).toMatchObject({
      state: 'clearing',
      mightKw: 18,
      refusals: 1,
      retryAfterMs: refused.retryAfterMs,
    });
    expect(limitInBackoff(clearing, NOW + 1)).toBe(true);
  });

  it('holds nothing once the clear is accepted, and keeps the backoff of the refusal', () => {
    const done = creditTransition(clearing, { type: 'accepted', commandId: 'k1' });
    expect(limitMightKw(done)).toBe(0);
    expect(done.retryAfterMs).toBe(refused.retryAfterMs);
  });

  it('stays lost at its bound with the backoff of the refusal, and backs the clear off on its own, when the clear is refused', () => {
    const at = NOW + 5_000;
    const again = creditTransition(clearing, { type: 'rejected', commandId: 'k1', atMs: at });
    expect(again).toMatchObject({ state: 'lost', mightKw: 18, refusals: 1, clearRefusals: 1 });
    expect(again.retryAfterMs).toBe(refused.retryAfterMs);
    expect(again.clearRetryAfterMs).toBe(at + refusalBackoffMs(1));
    expect(parseLimitRecord(JSON.parse(JSON.stringify(again)))).toEqual(again);
    // The clear backoff outlives the next send and its refusal, and doubles on the next refused clear.
    const next = creditTransition(again, { type: 'send', commandId: 'c2', kw: 1 });
    expect(next.clearRetryAfterMs).toBe(again.clearRetryAfterMs);
    const refusedAgain = creditTransition(next, {
      type: 'rejected',
      commandId: 'c2',
      atMs: NOW + 30_000,
    });
    expect(refusedAgain.clearRetryAfterMs).toBe(again.clearRetryAfterMs);
    const clearingAgain = creditTransition(refusedAgain, {
      type: 'clear',
      commandIds: ['k2'],
      profileIds: [1_000_000_001],
    });
    const twice = creditTransition(clearingAgain, {
      type: 'rejected',
      commandId: 'k2',
      atMs: NOW + 40_000,
    });
    expect(twice).toMatchObject({
      clearRefusals: 2,
      clearRetryAfterMs: NOW + 40_000 + refusalBackoffMs(2),
    });
    // An accepted credit ends it.
    const accepted = creditTransition(
      creditTransition(twice, { type: 'send', commandId: 'c3', kw: 1 }),
      { type: 'accepted', commandId: 'c3' },
    );
    expect(accepted).not.toHaveProperty('clearRetryAfterMs');
  });

  it('keeps a W credit counted as W while it clears and after a refused clear (seed 3)', () => {
    const w: LimitRecord = { ...sent, mightInW: true };
    const refusedW = creditTransition(w, { type: 'rejected', commandId: 'c1', atMs: NOW });
    const clearingW = creditTransition(refusedW, {
      type: 'clear',
      commandIds: ['k1'],
      profileIds: [1_000_000_001],
    });
    expect(limitMayBeWatts(clearingW)).toBe(true);
    const again = creditTransition(clearingW, { type: 'rejected', commandId: 'k1', atMs: NOW });
    expect(limitMayBeWatts(again)).toBe(true);
    expect(limitMayBeWatts(clearing)).toBe(false);
  });

  it('keeps the bound and the first backoff when the clear is not answered', () => {
    const lost = creditTransition(clearing, { type: 'timeout', commandId: 'k1' });
    expect(lost).toMatchObject({ state: 'lost', mightKw: 18, refusals: 1 });
    expect(lost.retryAfterMs).toBe(refused.retryAfterMs);
  });
});
