// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  acceptedLimit,
  awaitsFollowReading,
  cutAwaitsFollowReading,
  followReadingDue,
  followReadingDueAfter,
  limitCleared,
  limitInBackoff,
  limitMightKw,
  limitPartKw,
  refusalBackoffMs,
  limitTransition,
  parseLimitRecord,
  UNKNOWN_LIMIT,
  type LimitRecord,
} from '../load-limit-state.js';

describe('limitTransition', () => {
  const sent = limitTransition(acceptedLimit(5), { type: 'send', commandId: 'c1', kw: 11 });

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

  it('keeps the station bounded when a cut times out behind a later send (owner decision 2026-12-07)', () => {
    const cut = limitTransition(acceptedLimit(11), { type: 'send', commandId: 'c1', kw: 5 });
    const resent = limitTransition(cut, { type: 'send', commandId: 'c2', kw: 5 });
    expect(resent.cutUnanswered).toBe(true);
    expect(limitMightKw(resent)).toBe(11);
    const lost = limitTransition(resent, { type: 'timeout', commandId: 'c1' });
    expect(lost.state).toBe('awaiting');
    // The station holds the cut or what it held before: never unbound for a lost reply.
    expect(limitMightKw(lost)).toBe(11);
    const answered = limitTransition(lost, { type: 'accepted', commandId: 'c2' });
    expect(limitMightKw(answered)).toBe(5);
    expect(answered.cutUnanswered).toBeUndefined();
    // An answer to the later send settles the earlier cut: its timeout then changes nothing.
    const settled = limitTransition(
      limitTransition(resent, { type: 'accepted', commandId: 'c2' }),
      { type: 'timeout', commandId: 'c1' },
    );
    expect(limitMightKw(settled)).toBe(5);
    // A raise that was never answered and was followed by a newer limit stays at the higher of sent and held.
    const raise = limitTransition(acceptedLimit(11), { type: 'send', commandId: 'r1', kw: 15 });
    const behind = limitTransition(raise, { type: 'send', commandId: 'r2', kw: 15 });
    expect(behind.cutUnanswered).toBeUndefined();
    expect(limitMightKw(limitTransition(behind, { type: 'timeout', commandId: 'r1' }))).toBe(15);
    // The flag is stored and read back.
    expect(parseLimitRecord(JSON.parse(JSON.stringify(resent))).cutUnanswered).toBe(true);
  });

  it('keeps the highest limit after a lost raise and after an unanswered cut', () => {
    expect(limitMightKw(limitTransition(sent, { type: 'timeout', commandId: 'c1' }))).toBe(11);
    // A cut never answered counts at what the station held before (owner decision
    // 2026-12-07, replacing the 2026-11-30 rule of no bound): it holds one of the two.
    const cut = limitTransition(acceptedLimit(11), { type: 'send', commandId: 'c2', kw: 5 });
    expect(limitMightKw(limitTransition(cut, { type: 'timeout', commandId: 'c2' }))).toBe(11);
    // A cut from no known limit stays unbound.
    const fromUnknown = limitTransition(UNKNOWN_LIMIT, { type: 'send', commandId: 'c3', kw: 5 });
    expect(
      limitMightKw(limitTransition(fromUnknown, { type: 'timeout', commandId: 'c3' })),
    ).toBeNull();
    // A late Accepted of the lost command still confirms it.
    const lost = limitTransition(sent, { type: 'timeout', commandId: 'c1' });
    expect(limitTransition(lost, { type: 'accepted', commandId: 'c1' }).state).toBe('accepted');
  });

  it('counts a clear as no bound until it is accepted, and an accepted clear as holding nothing', () => {
    const clear = limitTransition(acceptedLimit(11), { type: 'send', commandId: 'x1' });
    expect(clear.sentKw).toBeUndefined();
    expect(limitMightKw(clear)).toBeNull();
    expect(limitMightKw(limitTransition(clear, { type: 'timeout', commandId: 'x1' }))).toBeNull();
    const refused = limitTransition(clear, { type: 'rejected', commandId: 'x1', atMs: 0 });
    expect(refused).toMatchObject({ state: 'refused', refusals: 1 });
    const cleared = limitTransition(clear, { type: 'accepted', commandId: 'x1' });
    expect(limitCleared(cleared)).toBe(true);
    expect(limitMightKw(cleared)).toBeNull();
    expect(limitCleared(acceptedLimit(0))).toBe(false);
  });

  it('counts a refusing, booted or cleared station as unlimited', () => {
    expect(
      limitMightKw(limitTransition(sent, { type: 'rejected', commandId: 'c1', atMs: 0 })),
    ).toBeNull();
    expect(limitTransition(sent, { type: 'boot' })).toEqual(UNKNOWN_LIMIT);
    expect(limitTransition(sent, { type: 'cleared' })).toEqual(UNKNOWN_LIMIT);
    const held = limitTransition(sent, { type: 'accepted', commandId: 'c1' });
    expect(limitTransition(held, { type: 'cleared', answered: true })).toEqual(UNKNOWN_LIMIT);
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
    expect(limitTransition(refused, { type: 'boot' })).toEqual(UNKNOWN_LIMIT);
    const cleared = limitTransition(refused, { type: 'cleared' });
    expect(cleared.state).toBe('unknown');
    expect(limitInBackoff(cleared, 1)).toBe(true);
    expect(parseLimitRecord(refused)).toEqual(refused);
  });

  it('keeps the commands of a clear send only while it awaits its answer', () => {
    const clearing = { state: 'awaiting', commandId: 'k2', clearCommandIds: ['k1'], mightKw: null };
    expect(parseLimitRecord(clearing)).toEqual(clearing);
    expect(parseLimitRecord({ ...clearing, clearCommandIds: [1, ''] })).not.toHaveProperty(
      'clearCommandIds',
    );
    const refused = limitTransition(parseLimitRecord(clearing), {
      type: 'rejected',
      commandId: 'k2',
      atMs: 0,
    });
    expect(refused.state).toBe('refused');
    expect(refused).not.toHaveProperty('clearCommandIds');
  });

  it('reads a damaged stored record as unknown', () => {
    expect(parseLimitRecord(null)).toEqual(UNKNOWN_LIMIT);
    // An accepted record without its limit holds no known bound.
    expect(limitMightKw(parseLimitRecord({ state: 'accepted', mightKw: 4 }))).toBeNull();
    expect(parseLimitRecord({ state: 'bogus' })).toEqual(UNKNOWN_LIMIT);
    // Records of an earlier build in a removed state or with a removed list are unknown.
    expect(parseLimitRecord({ state: 'profiled', mightKw: 4 })).toEqual(UNKNOWN_LIMIT);
    expect(parseLimitRecord({ state: 'clearing', mightKw: null, pendingClears: ['x'] })).toEqual(
      UNKNOWN_LIMIT,
    );
    expect(
      parseLimitRecord({
        state: 'awaiting',
        commandId: 'c',
        sentKw: 1,
        mightKw: 2,
        pendingCuts: ['b'],
      }),
    ).toEqual(UNKNOWN_LIMIT);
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
          let record: LimitRecord = start == null ? UNKNOWN_LIMIT : acceptedLimit(start);
          const inbox: Array<{ commandId: string; kw: number }> = [];
          const replies: Array<{ commandId: string; accepted: boolean }> = [];
          let n = 0;
          for (const step of ops) {
            if (step.op === 'send') {
              const commandId = `c${String(++n)}`;
              record = limitTransition(record, { type: 'send', commandId, kw: step.kw });
              if (step.publish) inbox.push({ commandId, kw: step.kw });
              else record = limitTransition(record, { type: 'timeout', commandId });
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

describe('timeout backoff (safety spec I9, review L1)', () => {
  const NOW = 1_800_000_000_000;
  const sent = limitTransition(acceptedLimit(5), { type: 'send', commandId: 'c1', kw: 11 });

  it('backs a timed-out send off like a refusal and keeps it lost at what it may hold', () => {
    const lost = limitTransition(sent, {
      type: 'timeout',
      commandId: 'c1',
      atMs: NOW,
      backoff: true,
    });
    expect(lost).toMatchObject({ state: 'lost', mightKw: 11, refusals: 1 });
    expect(lost.retryAfterMs).toBe(NOW + refusalBackoffMs(1));
    expect(limitInBackoff(lost, NOW + 1)).toBe(true);
  });

  it('backs off a record whose later resend waits behind the call that timed out', () => {
    const lost = limitTransition(sent, { type: 'timeout', commandId: 'c1' });
    expect(lost.retryAfterMs).toBeUndefined();
    const resent = limitTransition(lost, { type: 'send', commandId: 'c2', kw: 11 });
    const late = limitTransition(resent, {
      type: 'timeout',
      commandId: 'c1',
      atMs: NOW,
      backoff: true,
    });
    expect(late).toMatchObject({ state: 'awaiting', commandId: 'c2', refusals: 1 });
    const second = limitTransition(late, {
      type: 'timeout',
      commandId: 'c2',
      atMs: NOW + 30_000,
      backoff: true,
    });
    expect(second).toMatchObject({ state: 'lost', refusals: 2 });
    expect(second.retryAfterMs).toBe(NOW + 30_000 + refusalBackoffMs(2));
  });

  it('leaves an accepted record alone and ends the backoff on an accepted reply', () => {
    const accepted = limitTransition(sent, { type: 'accepted', commandId: 'c1' });
    expect(
      limitTransition(accepted, { type: 'timeout', commandId: 'c0', atMs: NOW, backoff: true }),
    ).toBe(accepted);
    const lost = limitTransition(sent, {
      type: 'timeout',
      commandId: 'c1',
      atMs: NOW,
      backoff: true,
    });
    const again = limitTransition(lost, { type: 'send', commandId: 'c3', kw: 11 });
    const ok = limitTransition(again, { type: 'accepted', commandId: 'c3' });
    expect(ok.refusals).toBeUndefined();
    expect(ok.retryAfterMs).toBeUndefined();
  });
});

describe('EVSE counting rule: the higher of the limit and the latest reading (I13)', () => {
  const accepted = (kw: number, atMs: number): LimitRecord =>
    limitTransition(
      limitTransition(acceptedLimit(11), { type: 'send', commandId: 'c1', kw, evse: true }),
      { type: 'accepted', commandId: 'c1', atMs },
    );

  it('keeps the send time of an accepted EVSE limit, through a store round trip (review M1)', () => {
    const sent = limitTransition(acceptedLimit(11), {
      type: 'send',
      commandId: 'c1',
      kw: 4,
      evse: true,
      atMs: 500,
    });
    const done = limitTransition(sent, { type: 'accepted', commandId: 'c1', atMs: 1_000 });
    expect(done).toMatchObject({ state: 'accepted', sentAtMs: 500, acceptedAtMs: 1_000 });
    expect(parseLimitRecord(JSON.parse(JSON.stringify(done)))).toMatchObject({ sentAtMs: 500 });
  });

  it('counts a cut EVSE at what it held before until a reading after the acceptance', () => {
    const cut = accepted(4, 1_000);
    expect(cut).toMatchObject({
      state: 'accepted',
      sentKw: 4,
      priorLimitKw: 11,
      acceptedAtMs: 1_000,
    });
    expect(limitMightKw(cut)).toBe(11);
    // A reading from before the acceptance proves nothing about the cut.
    const before = limitTransition(cut, {
      type: 'read',
      session: true,
      reading: { kw: 3, atMs: 999 },
      atMs: 50_000,
    });
    expect(limitMightKw(before)).toBe(11);
    const after = limitTransition(cut, {
      type: 'read',
      session: true,
      reading: { kw: 3, atMs: 1_000 },
      atMs: 50_000,
    });
    expect(limitMightKw(after)).toBe(4);
  });

  it('counts a car that ignores the cut at what it held before', () => {
    // A reading above the cut shows the car does not follow it (owner decision 2026-12-02):
    // it counts at the 11 kW it held before, not at its 10.5 kW reading.
    const ignored = limitTransition(accepted(4, 1_000), {
      type: 'read',
      session: true,
      reading: { kw: 10.5, atMs: 6_000 },
      atMs: 50_000,
    });
    expect(limitMightKw(ignored)).toBe(11);
  });

  it('takes a reading above the limit as a car that does not follow it', () => {
    // Cut to 4 kW from 11 kW; a reading after the acceptance at 4.5 kW is within the tolerance.
    const within = limitTransition(accepted(4, 1_000), {
      type: 'read',
      session: true,
      reading: { kw: 4.5, atMs: 6_000 },
      atMs: 50_000,
    });
    expect(limitPartKw(within)).toBe(4);
    // At 9 kW the car keeps what it held before: counted at 11 kW, not at the cut.
    const above = limitTransition(accepted(4, 1_000), {
      type: 'read',
      session: true,
      reading: { kw: 9, atMs: 6_000 },
      atMs: 50_000,
    });
    expect(limitPartKw(above)).toBe(11);
    expect(limitMightKw(above)).toBe(11);
  });

  it('keeps the last reading through a read without a new one, drops it once the session ends', () => {
    const ignored = limitTransition(accepted(4, 1_000), {
      type: 'read',
      session: true,
      reading: { kw: 12.5, atMs: 6_000 },
      atMs: 50_000,
    });
    // The station went offline: the session is still there, no new reading came.
    const offline = limitTransition(ignored, {
      type: 'read',
      session: true,
      reading: null,
      atMs: 60_000,
    });
    // A car drawing 12.5 kW, above even the 11 kW it held before, still counts at that
    // reading with no new one (it is kept), not at the 11 kW.
    expect(limitMightKw(ignored)).toBe(12.5);
    expect(limitMightKw(offline)).toBe(12.5);
    const ended = limitTransition(offline, {
      type: 'read',
      session: false,
      reading: null,
      atMs: 70_000,
    });
    expect(limitMightKw(ended)).toBe(4);
  });

  it('counts a car that follows, then climbs, at the next reading, with no release step', () => {
    let record = accepted(4, 1_000);
    record = limitTransition(record, {
      type: 'read',
      session: true,
      reading: { kw: 4, atMs: 6_000 },
      atMs: 50_000,
    });
    expect(limitMightKw(record)).toBe(4);
    record = limitTransition(record, {
      type: 'read',
      session: true,
      reading: { kw: 9, atMs: 16_000 },
      atMs: 50_000,
    });
    // Climbing above the cut, the car may hold its earlier limit again: counted at 11 kW.
    expect(limitMightKw(record)).toBe(11);
    record = limitTransition(record, {
      type: 'read',
      session: true,
      reading: { kw: 2, atMs: 26_000 },
      atMs: 50_000,
    });
    expect(limitMightKw(record)).toBe(4);
  });

  it('keeps the earlier limit counted while the session runs without readings, until it ends', () => {
    let record = accepted(4, 1_000);
    record = limitTransition(record, { type: 'read', session: true, reading: null, atMs: 50_000 });
    expect(limitMightKw(record)).toBe(11);
    record = limitTransition(record, { type: 'read', session: false, reading: null, atMs: 50_000 });
    expect(record.priorLimitKw).toBeUndefined();
    expect(limitMightKw(record)).toBe(4);
  });

  it('keeps the earlier limit through an idle read until the cut is accepted (seed 1)', () => {
    // A car that plugs in between the read and the acceptance may keep the earlier limit.
    const awaiting = limitTransition(acceptedLimit(11), {
      type: 'send',
      commandId: 'c1',
      kw: 0,
      evse: true,
    });
    const idleRead = limitTransition(awaiting, {
      type: 'read',
      session: false,
      reading: null,
      atMs: 500,
    });
    expect(idleRead.priorLimitKw).toBe(11);
    const cut = limitTransition(idleRead, { type: 'accepted', commandId: 'c1', atMs: 1_000 });
    expect(limitMightKw(cut)).toBe(11);
    // An idle read from before the acceptance keeps it too; one after drops it.
    const early = { type: 'read', session: false, reading: null, atMs: 999 } as const;
    expect(limitTransition(cut, early).priorLimitKw).toBe(11);
    const late = { type: 'read', session: false, reading: null, atMs: 1_000 } as const;
    expect(limitMightKw(limitTransition(cut, late))).toBe(0);
  });

  it('counts a cut from no known limit as unbounded until a reading after the acceptance', () => {
    const cut = limitTransition(
      limitTransition(UNKNOWN_LIMIT, { type: 'send', commandId: 'c1', kw: 4, evse: true }),
      { type: 'accepted', commandId: 'c1', atMs: 1_000 },
    );
    expect(limitMightKw(cut)).toBeNull();
    const read = limitTransition(cut, {
      type: 'read',
      session: true,
      reading: { kw: 4.1, atMs: 2_000 },
      atMs: 50_000,
    });
    expect(limitMightKw(read)).toBe(4.1);
  });

  it('carries what the EVSE held through a chain of sends without a reading', () => {
    const raised = limitTransition(
      limitTransition(accepted(4, 1_000), { type: 'send', commandId: 'c2', kw: 6, evse: true }),
      { type: 'accepted', commandId: 'c2', atMs: 2_000 },
    );
    expect(limitMightKw(raised)).toBe(11);
  });

  it('counts a refresh at the same value as no cut while the car draws above it (review M2)', () => {
    // The car draws a little above its accepted 4 kW (meter overshoot).
    const read = limitTransition(accepted(4, 1_000), {
      type: 'read',
      session: true,
      reading: { kw: 4.3, atMs: 2_000 },
      atMs: 50_000,
    });
    const refresh = limitTransition(read, { type: 'send', commandId: 'c2', kw: 4, evse: true });
    expect(refresh.priorLimitKw).toBe(4);
    const lost = limitTransition(refresh, { type: 'timeout', commandId: 'c2' });
    expect(lost.state).toBe('lost');
    expect(limitMightKw(lost)).toBe(4.3);
    // A real cut of the same record that is not answered keeps the higher of the
    // cut and what the EVSE held before (owner decision 3, 2026-12-07), never null.
    const cut = limitTransition(read, { type: 'send', commandId: 'c3', kw: 3, evse: true });
    const lostCut = limitTransition(cut, { type: 'timeout', commandId: 'c3' });
    expect(limitPartKw(lostCut)).toBe(4);
    expect(limitMightKw(lostCut)).toBe(4.3);
  });

  it('counts a station limit at its accepted limit alone', () => {
    const station = limitTransition(
      limitTransition(acceptedLimit(11), { type: 'send', commandId: 's1', kw: 4 }),
      { type: 'accepted', commandId: 's1', atMs: 1_000 },
    );
    expect(station.priorLimitKw).toBeUndefined();
    expect(limitMightKw(station)).toBe(4);
  });

  it('drops what it held before on a refusal and a boot', () => {
    const awaiting = limitTransition(acceptedLimit(11), {
      type: 'send',
      commandId: 'c1',
      kw: 4,
      evse: true,
    });
    expect(
      limitTransition(awaiting, { type: 'rejected', commandId: 'c1', atMs: 1 }).priorLimitKw,
    ).toBeUndefined();
    expect(limitTransition(accepted(4, 1), { type: 'boot' }).priorLimitKw).toBeUndefined();
  });

  it('returns the same record for a read that changes nothing', () => {
    const record = limitTransition(accepted(4, 1_000), {
      type: 'read',
      session: true,
      reading: { kw: 3, atMs: 2_000 },
      atMs: 50_000,
    });
    expect(
      limitTransition(record, {
        type: 'read',
        session: true,
        reading: { kw: 3, atMs: 2_000 },
        atMs: 50_000,
      }),
    ).toBe(record);
  });

  it('parses the stored fields, an unreadable earlier limit as unbounded', () => {
    const parsed = parseLimitRecord({
      state: 'accepted',
      commandId: 'c1',
      sentKw: 4,
      mightKw: 4,
      acceptedAtMs: 1_000,
      priorLimitKw: 'x',
      reading: { kw: 3, atMs: 500 },
    });
    expect(parsed).toMatchObject({ acceptedAtMs: 1_000, priorLimitKw: null });
    expect(parsed.reading).toEqual({ kw: 3, atMs: 500 });
    expect(limitMightKw(parsed)).toBeNull();
  });
});

describe('late and lost replies keep the last known EVSE bound (issue 76, owner decision 3)', () => {
  const send = (record: LimitRecord, commandId: string, kw: number): LimitRecord =>
    limitTransition(record, { type: 'send', commandId, kw, evse: true });
  const accept = (record: LimitRecord, commandId: string, atMs: number): LimitRecord =>
    limitTransition(record, { type: 'accepted', commandId, atMs });
  const read = (record: LimitRecord, kw: number | null, atMs: number, session = true) =>
    limitTransition(record, {
      type: 'read',
      session,
      reading: kw == null ? null : { kw, atMs },
      atMs,
    });
  // An EVSE at an accepted 7 kW default; idle at 1.5 s, then a car starts and follows it.
  const following = read(
    read(accept(send(acceptedLimit(22), 'c0', 7), 'c0', 1_000), null, 1_500, false),
    6.9,
    2_000,
  );

  it('counts a cut answered after the wait at the higher of sent and held, then at the cut', () => {
    const lost = limitTransition(send(following, 'c1', 4), { type: 'timeout', commandId: 'c1' });
    expect(lost.state).toBe('lost');
    expect(limitPartKw(lost)).toBe(7);
    // The late Accepted settles it like a timely one: the car then follows the cut.
    const late = read(accept(lost, 'c1', 9_000), 3.9, 10_000);
    expect(late.state).toBe('accepted');
    expect(limitPartKw(late)).toBe(4);
  });

  it('keeps the bound when the OCPP server reports the timeout, with the backoff', () => {
    const lost = limitTransition(send(following, 'c1', 4), {
      type: 'timeout',
      commandId: 'c1',
      atMs: 30_000,
      backoff: true,
    });
    expect(limitPartKw(lost)).toBe(7);
    expect(lost.retryAfterMs).toBe(60_000);
  });

  it('keeps the bound when an earlier cut times out behind a later send', () => {
    const resent = send(send(following, 'c1', 4), 'c2', 4);
    expect(resent.cutUnanswered).toBe(true);
    const timedOut = limitTransition(resent, { type: 'timeout', commandId: 'c1' });
    expect(limitPartKw(timedOut)).toBe(7);
  });

  it('never turns a known prior into null through a chain of unanswered sends', () => {
    let record = following;
    for (const [i, kw] of [4, 0, 6, 0, 2].entries()) {
      record = limitTransition(send(record, `c${String(i + 1)}`, kw), {
        type: 'timeout',
        commandId: `c${String(i + 1)}`,
      });
      expect(limitPartKw(record)).toBe(7);
    }
    const next = send(record, 'c9', 3);
    expect(next.priorLimitKw).toBe(7);
    // Accepted, the car (kept at its start default) draws above it: the prior holds.
    const above = read(accept(next, 'c9', 50_000), 6.9, 51_000);
    expect(limitPartKw(above)).toBe(7);
  });

  it('counts a 1.6 car kept at its start default at that default, not unbounded', () => {
    // The session starts under a 10 kW default; later cuts go out, one is lost.
    const idle = read(accept(send(acceptedLimit(22), 'c0', 10), 'c0', 1_000), null, 1_200, false);
    const atStart = read(idle, null, 1_500);
    expect(atStart.sessionStartKw).toBe(10);
    const charging = read(atStart, 9.8, 2_000);
    const cutLost = limitTransition(send(charging, 'c1', 0), { type: 'timeout', commandId: 'c1' });
    const cut = read(accept(send(cutLost, 'c2', 0), 'c2', 3_000), 9.8, 4_000);
    expect(limitPartKw(cut)).toBe(10);
    expect(limitMightKw(cut)).toBe(10);
  });

  it('counts a car above its accepted limit at the session start bound when it is higher', () => {
    const idle = read(accept(send(acceptedLimit(22), 'c0', 16), 'c0', 1_000), null, 1_200, false);
    const atStart = read(idle, null, 1_500);
    // Followed down to 6, then cut to 4: the prior is 6, the car started at 16.
    const at6 = read(accept(send(atStart, 'c1', 6), 'c1', 2_000), 5.9, 3_000);
    const at4 = read(accept(send(at6, 'c2', 4), 'c2', 4_000), 12, 5_000);
    expect(limitPartKw(at4)).toBe(16);
  });

  it('leaves a car above its limit unbounded after a boot during the session', () => {
    const atStart = read(accept(send(acceptedLimit(22), 'c0', 10), 'c0', 1_000), 9.9, 1_500);
    const booted = limitTransition(atStart, { type: 'boot' });
    expect(booted.sessionStartKw).toBeUndefined();
    const afterBoot = read(booted, 9.9, 2_000);
    expect(afterBoot.sessionStartKw).toBeNull();
    const cut = read(accept(send(afterBoot, 'c1', 4), 'c1', 3_000), 9.9, 4_000);
    expect(limitPartKw(cut)).toBeNull();
    // A car that follows the new limit is bounded by it.
    const follows = read(accept(send(afterBoot, 'c2', 4), 'c2', 3_000), 4, 4_000);
    expect(limitPartKw(follows)).toBe(4);
  });

  it('keeps the 2279bc853 rule: a car above an accepted limit with no earlier bound is unbounded', () => {
    const fromUnknown = read(accept(send(UNKNOWN_LIMIT, 'c1', 4), 'c1', 1_000), 9, 2_000);
    expect(limitPartKw(fromUnknown)).toBeNull();
  });

  it('leaves a refused EVSE limit with no bound (the station may have dropped it)', () => {
    const refused = limitTransition(send(following, 'c1', 4), {
      type: 'rejected',
      commandId: 'c1',
      atMs: 5_000,
    });
    expect(limitPartKw(refused)).toBeNull();
  });

  it('bounds a station limit cut that is not answered by the same rule (owner decision 2026-12-07)', () => {
    const cut = limitTransition(acceptedLimit(11), { type: 'send', commandId: 's1', kw: 4 });
    const lost = limitTransition(cut, {
      type: 'timeout',
      commandId: 's1',
      atMs: 30_000,
      backoff: true,
    });
    expect(limitMightKw(lost)).toBe(11);
    // The late Accepted settles it at the cut.
    expect(limitMightKw(limitTransition(lost, { type: 'accepted', commandId: 's1' }))).toBe(4);
  });

  it('drops the session start bound once the session ends, and parses it fail closed', () => {
    const atStart = read(following, 6.9, 3_000);
    expect(atStart.sessionStartKw).toBe(7);
    // A car that may have started before the default was accepted counts what it held before.
    const early = read(accept(send(acceptedLimit(22), 'c0', 7), 'c0', 1_000), 6.9, 2_000);
    expect(early.sessionStartKw).toBe(22);
    expect(read(atStart, null, 4_000, false).sessionStartKw).toBeUndefined();
    expect(parseLimitRecord({ ...atStart, sessionStartKw: 'x' }).sessionStartKw).toBeNull();
    expect(parseLimitRecord({ ...atStart }).sessionStartKw).toBe(7);
  });
});

describe('D5: a car that followed an accepted limit keeps it as its bound (issue 76, cause C)', () => {
  const send = (record: LimitRecord, commandId: string, kw: number): LimitRecord =>
    limitTransition(record, { type: 'send', commandId, kw, evse: true });
  const accept = (record: LimitRecord, commandId: string, atMs: number): LimitRecord =>
    limitTransition(record, { type: 'accepted', commandId, atMs });
  const read = (record: LimitRecord, kw: number | null, atMs: number) =>
    limitTransition(record, {
      type: 'read',
      session: true,
      reading: kw == null ? null : { kw, atMs },
      atMs,
    });
  // A session that ran through a boot: first read while the record was unknown.
  const booted = read(limitTransition(acceptedLimit(22), { type: 'boot' }), 9.9, 1_000);
  const sent8 = accept(send(booted, 'c1', 8.3), 'c1', 2_000);

  it('a session through a boot gets its bound from the first reading that follows', () => {
    expect(booted.sessionStartKw).toBeNull();
    // Accepted, no reading since: still no bound (unchanged, the safe side).
    expect(limitPartKw(sent8)).toBeNull();
    const followed = read(sent8, 8.2, 3_000);
    expect(followed.sessionStartKw).toBe(8.3);
    expect(limitPartKw(followed)).toBe(8.3);
  });

  it('a raise and a resend of the same value after that do not unbind it', () => {
    const followed = read(sent8, 8.2, 3_000);
    const raised = accept(send(followed, 'c2', 16.6), 'c2', 4_000);
    expect(limitPartKw(raised)).toBe(16.6);
    const resent = accept(send(followed, 'c3', 8.3), 'c3', 4_000);
    expect(limitPartKw(resent)).toBe(8.3);
    // A cut not yet followed still counts at what the EVSE held before.
    const cut = accept(send(read(raised, 16.5, 5_000), 'c4', 4.1), 'c4', 6_000);
    expect(limitPartKw(cut)).toBe(16.6);
    // A car that climbs back above its limit counts at its reading.
    const climbed = read(resent, 12, 7_000);
    expect(limitMightKw(climbed)).toBe(12);
  });

  it('a car above its limit, or read before the acceptance, never earns the bound', () => {
    const above = read(sent8, 8.3 + 0.7, 3_000);
    expect(above.sessionStartKw).toBeNull();
    expect(limitPartKw(above)).toBeNull();
    const before = read(sent8, 8.2, 1_999);
    expect(before.sessionStartKw).toBeNull();
    // Within the tolerance it follows.
    expect(read(sent8, 8.3 + 0.69, 3_000).sessionStartKw).toBe(8.3);
  });

  it('a boot drops the bound again, and so does a read with no session', () => {
    const followed = read(sent8, 8.2, 3_000);
    const rebooted = limitTransition(followed, { type: 'boot' });
    expect(rebooted.sessionStartKw).toBeUndefined();
    const again = accept(send(read(rebooted, 8.2, 4_000), 'c5', 8.3), 'c5', 5_000);
    expect(limitPartKw(again)).toBeNull();
    const ended = limitTransition(followed, {
      type: 'read',
      session: false,
      reading: null,
      atMs: 9_000,
    });
    expect(ended.sessionStartKw).toBeUndefined();
  });

  it('keeps the highest limit the car followed when it later follows a lower one', () => {
    const raised = read(
      accept(send(read(sent8, 8.2, 3_000), 'c2', 16.6), 'c2', 4_000),
      16.5,
      5_000,
    );
    expect(raised.sessionStartKw).toBe(16.6);
    const cutFollowed = read(accept(send(raised, 'c3', 4.1), 'c3', 6_000), 4, 7_000);
    expect(cutFollowed.sessionStartKw).toBe(16.6);
    // A later raise not yet followed counts at least at that bound.
    expect(limitPartKw(accept(send(cutFollowed, 'c4', 8.3), 'c4', 8_000))).toBe(16.6);
  });
});

describe('D8: only a draw near the limit, or a drop to it, earns the session bound (review M1)', () => {
  const send = (record: LimitRecord, commandId: string, kw: number): LimitRecord =>
    limitTransition(record, { type: 'send', commandId, kw, evse: true });
  const accept = (record: LimitRecord, commandId: string, atMs: number): LimitRecord =>
    limitTransition(record, { type: 'accepted', commandId, atMs });
  const read = (record: LimitRecord, kw: number, atMs: number) =>
    limitTransition(record, { type: 'read', session: true, reading: { kw, atMs }, atMs });
  const boot = (record: LimitRecord): LimitRecord => limitTransition(record, { type: 'boot' });

  it('a 1.6 car in SuspendedEV that reads 0, then resumes at its start default, never earns a bound', () => {
    // Through a boot, the car suspended: its first read shows 0.
    const suspended = read(boot(acceptedLimit(22)), 0, 1_000);
    const atZero = read(accept(send(suspended, 'c1', 0), 'c1', 2_000), 0, 3_000);
    expect(atZero.sessionStartKw).toBeNull();
    const raised = accept(send(atZero, 'c2', 4.14), 'c2', 4_000);
    // Still counted with no bound: its neighbour's raise waits.
    expect(limitPartKw(raised)).toBeNull();
    // It resumes at its start default, 32 A: no proof either.
    const resumed = read(raised, 22.08, 5_000);
    expect(resumed.sessionStartKw).toBeNull();
    expect(limitPartKw(resumed)).toBeNull();
  });

  it('a reading of 0 under a 6 A limit proves nothing; one near 6 A does', () => {
    const booted = read(boot(acceptedLimit(22)), 4.1, 1_000);
    const at6 = accept(send(booted, 'c1', 4.14), 'c1', 2_000);
    expect(read(at6, 0, 3_000).sessionStartKw).toBeNull();
    expect(read(at6, 4.14 - 0.69, 3_000).sessionStartKw).toBe(4.14);
    expect(read(at6, 4.14 - 0.7, 3_000).sessionStartKw).toBeNull();
  });

  it('a car that drew before and comes down to a 0 A limit earns the bound', () => {
    const drawing = read(boot(acceptedLimit(22)), 9.9, 1_000);
    const atZero = read(accept(send(drawing, 'c1', 0), 'c1', 2_000), 0, 3_000);
    expect(atZero.sessionStartKw).toBe(0);
    // A car that read 0 before as well proves nothing by reading 0 again.
    const idle = read(boot(acceptedLimit(22)), 0.5, 1_000);
    expect(read(accept(send(idle, 'c1', 0), 'c1', 2_000), 0, 3_000).sessionStartKw).toBeNull();
  });
});

describe('D9: an accepted cut not yet followed asks for a reading', () => {
  const send = (record: LimitRecord, commandId: string, kw: number): LimitRecord =>
    limitTransition(record, { type: 'send', commandId, kw, evse: true });
  const accept = (record: LimitRecord, commandId: string, atMs: number): LimitRecord =>
    limitTransition(record, { type: 'accepted', commandId, atMs });
  const read = (record: LimitRecord, kw: number | null, atMs: number, session = true) =>
    limitTransition(record, {
      type: 'read',
      session,
      reading: kw == null || !session ? null : { kw, atMs },
      atMs,
    });
  // A car charging at 16 A (11 kW) whose session has a bound: it followed its limit.
  const charging = read(
    accept(send(read(acceptedLimit(11), 0, 500), 'c1', 11), 'c1', 1_000),
    10.9,
    2_000,
  );
  const cut = accept(send(charging, 'c2', 4.1), 'c2', 3_000);

  it('asks for a cut that still counts at the limit the EVSE held before', () => {
    expect(charging.sessionStartKw).toBe(11);
    expect(limitPartKw(cut)).toBe(11);
    expect(cutAwaitsFollowReading(cut)).toBe(true);
    expect(awaitsFollowReading(cut)).toBe(false);
    expect(followReadingDue(cut, 'c2')).toBe(true);
  });

  it("asks only for the reply of the record's own send", () => {
    expect(followReadingDue(cut, 'c1')).toBe(false);
  });

  it('asks nothing once a reading after the acceptance shows the car follows', () => {
    const followed = read(cut, 4.0, 3_500);
    expect(limitPartKw(followed)).toBe(4.1);
    expect(cutAwaitsFollowReading(followed)).toBe(false);
    // A reading from before the acceptance proves nothing: it still asks.
    expect(cutAwaitsFollowReading(read(cut, 4.0, 2_900))).toBe(true);
  });

  it('asks nothing for a raise or a resend of the same value', () => {
    const raised = accept(send(charging, 'c3', 16.6), 'c3', 3_000);
    expect(cutAwaitsFollowReading(raised)).toBe(false);
    expect(followReadingDue(raised, 'c3')).toBe(false);
    const resent = accept(send(charging, 'c4', 11), 'c4', 3_000);
    expect(cutAwaitsFollowReading(resent)).toBe(false);
  });

  it('asks nothing for an EVSE without a session or a cut not accepted', () => {
    const idle = accept(send(read(charging, null, 2_500, false), 'c5', 0), 'c5', 3_000);
    expect(idle.sessionStartKw).toBeUndefined();
    expect(cutAwaitsFollowReading(idle)).toBe(false);
    expect(cutAwaitsFollowReading(send(charging, 'c6', 4.1))).toBe(false);
    expect(cutAwaitsFollowReading(acceptedLimit(4))).toBe(false);
  });

  it('asks a second time only while no reading since the acceptance proves the cut', () => {
    // The car still draws its old 11 kW: ask again.
    expect(followReadingDueAfter(cut, 'c2', { kw: 10.9, atMs: 3_200 }, 9_000)).toBe(true);
    // It came down to the cut: no second ask.
    expect(followReadingDueAfter(cut, 'c2', { kw: 4.0, atMs: 3_200 }, 9_000)).toBe(false);
    // A reading from before the acceptance, or none: ask again.
    expect(followReadingDueAfter(cut, 'c2', { kw: 4.0, atMs: 2_900 }, 9_000)).toBe(true);
    expect(followReadingDueAfter(cut, 'c2', null, 9_000)).toBe(true);
    // Never for another send's reply, never for an EVSE without a session.
    expect(followReadingDueAfter(cut, 'c1', { kw: 10.9, atMs: 3_200 }, 9_000)).toBe(false);
    const idle = accept(send(read(charging, null, 2_500, false), 'c5', 0), 'c5', 3_000);
    expect(followReadingDueAfter(idle, 'c5', { kw: 3, atMs: 3_200 }, 9_000)).toBe(false);
  });

  it('asks a second time after a boot until a reading earns the session its bound (D6)', () => {
    const booted = read(limitTransition(acceptedLimit(22), { type: 'boot' }), 9.9, 1_000);
    const sent = accept(send(booted, 'c8', 8.3), 'c8', 2_000);
    expect(followReadingDueAfter(sent, 'c8', { kw: 15, atMs: 2_500 }, 9_000)).toBe(true);
    expect(followReadingDueAfter(sent, 'c8', { kw: 8.2, atMs: 2_500 }, 9_000)).toBe(false);
  });

  it('asks for a cut from a limit with no bound', () => {
    const fromUnbound = accept(send(read(UNKNOWN_LIMIT, 10, 500), 'c7', 4.1), 'c7', 1_000);
    expect(fromUnbound.priorLimitKw).toBeNull();
    expect(cutAwaitsFollowReading(fromUnbound)).toBe(true);
  });
});
